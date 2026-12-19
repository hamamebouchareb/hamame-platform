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
// - Client identity is the IP, taken as the LAST X-Forwarded-For entry.
//   Railway fronts the API, so req.socket.remoteAddress alone would be the
//   proxy for everyone. Last-entry (not first) is deliberate: with a single
//   trusted proxy hop, the last entry is the IP the proxy itself observed —
//   an attacker cannot spoof it, and cannot frame someone else's bucket by
//   sending a forged XFF (their forgery lands left of the proxy-added entry).
//   Accepted residual: this is abuse friction + quota protection, not a
//   security boundary; auth itself stays the boundary.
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

export function clientIp(req: Request): string {
  const cfIp = req.headers["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp.trim().length > 0) {
    return cfIp.trim();
  }
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    const parts = forwarded
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return req.socket?.remoteAddress ?? "unknown";
}

export function rateLimit(windowMs: number, max: number) {
  const buckets = new Map<string, Bucket>();

  return (req: Request, res: Response, next: NextFunction) => {
    // originalUrl ("/api/auth/register") — unique across routers, unlike the
    // router-relative req.path ("/register" could exist under two mounts).
    const pathname = normalizePathname(req.originalUrl);
    const key = `${clientIp(req).toLowerCase()}:${pathname}`;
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
// quota protection). 5 attempts per 10 minutes per IP per endpoint.
export const limitEmailSends = rateLimit(10 * 60 * 1000, 5);

// Password-guessing friction on login. 20 per 10 minutes per IP — high enough
// that shared networks (campus NAT) don't trip it in normal use, low enough
// to make online brute force impractical (bcrypt at 10 rounds already makes
// each attempt expensive server-side).
export const limitLogins = rateLimit(10 * 60 * 1000, 20);

// Burst friction on AI generation endpoints (POST /api/ai/*). Complements, never
// replaces, the per-user credit pool: the pool prices normal use per student, this
// caps per-IP request BURSTS so a scripted client cannot burn the (free-tier) provider
// quota with concurrent popups. 30 per 10 minutes per IP per endpoint.
export const limitAiCalls = rateLimit(10 * 60 * 1000, 30);

// Wallet money surfaces: recharge-code redemption (code-guessing friction) and
// receipt uploads (storage abuse). 10 per 10 minutes per IP per endpoint.
export const limitWalletActions = rateLimit(10 * 60 * 1000, 10);

// Question bank browse scraping friction: 120 requests per 10 minutes per IP.
export const limitQuestionReads = rateLimit(10 * 60 * 1000, 120);

// Anti-scraping per-user limits on study session creation & reading.
// 20 sessions/hour per user; 60 session detail/results reads per 10 min per user.
export const limitSessionCreates = rateLimitByUser(60 * 60 * 1000, 20, "session_create");
export const limitSessionReads = rateLimitByUser(10 * 60 * 1000, 60, "session_read");
