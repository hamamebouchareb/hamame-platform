import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { NextFunction, Request, Response } from "express";
import { Sentry, isSentryEnabled } from "../lib/sentry";

// In-memory sliding-window rate limiter (zero new dependencies — same precedent
// as src/lib/email.ts using plain fetch instead of an SDK).
//
// Why this exists: register / forgot-password / resend-verification each send a
// real Resend email per call, and login is a credential-guessing surface. All
// four were unthrottled, so one abusive IP could burn the Resend quota or
// brute-force passwords. This caps calls per client IP per endpoint.
//
// Deliberate limitations (MVP-appropriate, do not "fix" without a real cause):
// - Per-process memory: Railway runs a single API instance, so one Map is the
//   whole store. Buckets reset on restart/deploy and are NOT shared across
//   instances — revisit only if the API ever scales horizontally (then use
//   Redis or a gateway-level limiter).
// - Client identity is the user id once authenticated, otherwise the IP (see
//   clientIp below). Accepted residual: this is abuse friction + quota
//   protection, not a security boundary; auth itself stays the boundary.
//   Password guessing is also capped per account in src/lib/login-throttle.ts.
// - Responses use the standard { error: { code, message } } shape plus a
//   Retry-After header (seconds). The message is generic on purpose —
//   throttling must not leak whether an account exists (same rule as the
//   forgot-password generic response).
interface Bucket {
  count: number;
  resetAt: number;
}

const MAX_BUCKETS = 5000;
const SENTRY_ALERT_THROTTLE_MS = 10 * 60 * 1000;

function pruneBuckets(buckets: Map<string, Bucket>, now: number): void {
  if (buckets.size <= MAX_BUCKETS) return;
  for (const [k, v] of buckets) {
    if (now >= v.resetAt) buckets.delete(k);
  }
  // Hard capacity bound: if EVERY remaining bucket is still active (high-
  // cardinality flood), the sweep above frees nothing and the map would grow
  // without limit. Map iteration is insertion order, so the first keys are the
  // OLDEST-created buckets — the ones closest to expiry and least likely to be
  // mid-window hot traffic. Evict just enough of them to stay at capacity.
  let overflow = buckets.size - MAX_BUCKETS;
  for (const k of buckets.keys()) {
    if (overflow <= 0) break;
    buckets.delete(k);
    overflow -= 1;
  }
}

export function normalizePathname(originalUrl: string): string {
  const rawPath = originalUrl.split("?")[0] ?? "/";
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    decoded = rawPath;
  }
  const collapsed = decoded.replace(/\/+/g, "/").replace(/\/+$/, "").toLowerCase();
  return collapsed || "/";
}

function hasValidProxySecret(req: Request): boolean {
  const expected = process.env.PROXY_SHARED_SECRET?.trim();
  const provided = req.headers["x-proxy-secret"];
  if (!expected || typeof provided !== "string") return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(provided), digest(expected));
}

/**
 * The student's own IP as vouched for by our Vercel proxy (web/src/proxy.ts), or
 * null. Everyone on hamame.app otherwise reaches Railway from Vercel's address,
 * so only a verified IP says anything about a single student.
 */
export function verifiedClientIp(req: Request): string | null {
  if (!hasValidProxySecret(req)) return null;
  const forwarded = req.headers["x-client-ip"];
  const ip = typeof forwarded === "string" ? forwarded.trim() : "";
  return isIP(ip) ? ip : null;
}

/**
 * Falls back to Express `req.ip`: with `trust proxy` = 1 (src/app.ts) that is the
 * address Railway's edge observed, which callers cannot forge. Headers such as
 * cf-connecting-ip are never trusted: anyone can send them to the Railway URL.
 */
export function clientIp(req: Request): string {
  return verifiedClientIp(req) ?? req.ip ?? req.socket?.remoteAddress ?? "unknown";
}

/** Keyed per user when the route runs after requireAuth, per IP otherwise. */
export function rateLimit(windowMs: number, max: number) {
  const buckets = new Map<string, Bucket>();

  return (req: Request, res: Response, next: NextFunction) => {
    // originalUrl ("/api/auth/register") — unique across routers, unlike the
    // router-relative req.path ("/register" could exist under two mounts).
    const pathname = normalizePathname(req.originalUrl);
    const userId = req.auth?.userId;
    const key = `${userId ? `user:${userId}` : `ip:${clientIp(req).toLowerCase()}`}:${pathname}`;
    const now = Date.now();

    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    // Lazy prune: only sweep when the map grows past a bound, so the common
    // case stays O(1). Expired buckets are also recycled on next hit above.
    pruneBuckets(buckets, now);

    bucket.count += 1;
    if (bucket.count > max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      return res.status(429).json({
        error: { code: "RATE_LIMITED", message: "Too many requests. Please try again later." },
      });
    }
    next();
  };
}

// Per-user anti-scraping rate limiter. Keys on req.auth.userId (falling back to
// clientIp when unauthenticated) so students sharing campus Wi-Fi or Vercel
// proxy IPs never falsely block each other, while a scraper rotating IPs is
// still capped per account. Admin / super_admin accounts are exempt so admin
// testing is never disrupted. Exceeding the cap logs a throttled Sentry warning
// (at most once per user per 10 minutes) when Sentry is initialized.
export function rateLimitByUser(windowMs: number, max: number, label: string) {
  const buckets = new Map<string, Bucket>();
  const lastAlertAt = new Map<string, number>();

  return (req: Request, res: Response, next: NextFunction) => {
    const roles = req.auth?.roles;
    if (roles && (roles.includes("admin") || roles.includes("super_admin"))) {
      return next();
    }

    const userId = req.auth?.userId ?? null;
    const ip = clientIp(req);
    const key = userId ? `user:${userId}:${label}` : `ip:${ip.toLowerCase()}:${label}`;
    const now = Date.now();

    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    pruneBuckets(buckets, now);

    bucket.count += 1;
    if (bucket.count > max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfter));

      const alertKey = userId ?? ip.toLowerCase();
      const prevAlert = lastAlertAt.get(alertKey);
      if (prevAlert === undefined || now - prevAlert >= SENTRY_ALERT_THROTTLE_MS) {
        if (lastAlertAt.size > MAX_BUCKETS) {
          for (const [k, ts] of lastAlertAt) {
            if (now - ts >= SENTRY_ALERT_THROTTLE_MS) lastAlertAt.delete(k);
          }
          if (lastAlertAt.size > MAX_BUCKETS) lastAlertAt.clear();
        }
        lastAlertAt.set(alertKey, now);

        if (isSentryEnabled()) {
          Sentry.captureMessage("SCRAPING_SUSPECTED", {
            level: "warning",
            extra: {
              label,
              userId,
              ip,
              pathname: normalizePathname(req.originalUrl),
              count: bucket.count,
              max,
              windowMs,
            },
          });
        }
      }

      return res.status(429).json({
        error: { code: "RATE_LIMITED", message: "Too many requests. Please try again later." },
      });
    }
    next();
  };
}

// Authenticated-or-not endpoints that send a real email per call (Resend
// quota protection). 5 attempts per 10 minutes per user or IP per endpoint.
export const limitEmailSends = rateLimit(10 * 60 * 1000, 5);

// Password-guessing friction on login. 20 per 10 minutes per user or IP — high enough
// that shared networks (campus NAT) don't trip it in normal use, low enough
// to make online brute force impractical (bcrypt at 10 rounds already makes
// each attempt expensive server-side).
export const limitLogins = rateLimit(10 * 60 * 1000, 20);

// Burst friction on AI generation endpoints (POST /api/ai/*). Complements, never
// replaces, the per-user credit pool: the pool prices normal use per student, this
// caps per-user request BURSTS so a scripted client cannot burn the (free-tier) provider
// quota with concurrent popups. 30 per 10 minutes per user per endpoint.
export const limitAiCalls = rateLimit(10 * 60 * 1000, 30);

// Wallet money surfaces: recharge-code redemption (code-guessing friction) and
// receipt uploads (storage abuse). 10 per 10 minutes per user per endpoint.
export const limitWalletActions = rateLimit(10 * 60 * 1000, 10);

// Question bank browse scraping friction: 120 requests per 10 minutes per user.
export const limitQuestionReads = rateLimit(10 * 60 * 1000, 120);

// Anti-scraping per-user limits on study session creation & reading.
// 60 sessions/hour per user; 60 session detail/results reads per 10 min per user.
export const limitSessionCreates = rateLimitByUser(60 * 60 * 1000, 60, "session_create");
export const limitSessionReads = rateLimitByUser(10 * 60 * 1000, 60, "session_read");

// Search scans several tables per call; social writes notify another student.
export const limitSearches = rateLimitByUser(60 * 1000, 60, "search");
export const limitFriendRequests = rateLimitByUser(60 * 60 * 1000, 30, "friend_request");
export const limitDirectMessages = rateLimitByUser(60 * 1000, 60, "direct_message");
