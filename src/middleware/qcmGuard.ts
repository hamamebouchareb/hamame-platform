import { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { Sentry, isSentryEnabled } from "../lib/sentry";
import { clientIp, verifiedClientIp } from "./rateLimit";

// ============================================================================
// Multi-layered QCM Anti-Scraping Protection
//
// Layer A — Scoped Content Block Gate (`requireQcmAccess`):
//   403 QCM_CONTENT_BLOCKED for accounts with `user.qcmBlockedAt !== null`.
//   Strictly scoped to QCM endpoints (login, profile, billing stay accessible).
//
// Layer B — Short-Term Burst Throttle (`limitQcmBurst` / `limitQcmSessionBurst`):
//   Per-user 10-minute sliding window capping both request bursts (25 content
//   reads or 15 session creations) and questions served (5000 / 10 min, the
//   largest session the API accepts). A session counts once per window, so
//   creating then reloading a 500/1000-question session never trips it.
//   Returns 429 QCM_RATE_LIMIT with Retry-After (90–120s).
//
// Layer C — Rolling 24h Volume & Open-vs-Answer Behavioral Check (`evaluateQcmAbuse`):
//   Throttled per user (at most once every 2 min or every 50 served questions).
//   WARNS ONLY (Sentry, or console without Sentry; once per user per 24h) when:
//     - opened24h >= 5000 ("DAILY_VOLUME_THRESHOLD")
//     - opened24h >= 2000 AND answered24h / opened24h < 0.10 ("ABNORMAL_OPEN_TO_ANSWER_RATIO")
//   It never blocks: "opened" counts every question of a created session, so a
//   student starting one large session looks the same as a scraper. Only an admin
//   can set `qcmBlockedAt` (POST /api/admin/users/:id/qcm-block).
//
// Layer D — Multi-Account IP Correlation (Campus-Safe):
//   Tracks distinct userIds per IP hitting 429/403 within 24h (bounded at 5000).
//   When >= 2 accounts from the same IP trigger abuse events in 24h, logs a
//   throttled Sentry warning (`MULTI_ACCOUNT_SCRAPING_IP`) and halves that IP's
//   burst threshold for 1 hour (never permanently banning shared campus IPs).
//   Needs an IP verified by the proxy secret: unverified traffic all arrives from
//   Vercel's address, where two students would throttle everyone.
//
// Admin & super_admin roles are always exempt from all layers.
// ============================================================================

export const QCM_BLOCKED_MESSAGE =
  "L'accès aux QCM est temporairement suspendu pour ce compte suite à une activité inhabituelle. Contactez support@hamame.app.";

export const QCM_RATE_LIMIT_MESSAGE =
  "Trop de requêtes QCM en peu de temps. Veuillez patienter avant de réessayer.";

export const QCM_BURST_WINDOW_MS = 10 * 60 * 1000;
export const QCM_BURST_MAX_CONTENT_REQUESTS = 25;
export const QCM_BURST_MAX_SESSION_CREATES = 15;
export const QCM_BURST_MAX_QUESTIONS = 5000;
export const QCM_DAILY_VOLUME_THRESHOLD = 5000;
export const QCM_RATIO_MIN_OPENED = 2000;
export const QCM_RATIO_MIN_ANSWER_RATE = 0.1;

const MAX_ENTRIES = 5000;
const BLOCK_CACHE_TTL_MS = 30_000;
const EVAL_COOLDOWN_MS = 2 * 60 * 1000;
const EVAL_QUESTIONS_STEP = 50;
const ABUSE_WARNING_THROTTLE_MS = 24 * 60 * 60 * 1000;
const IP_WINDOW_MS = 24 * 60 * 60 * 1000;
const IP_THROTTLE_DURATION_MS = 60 * 60 * 1000;
const IP_ALERT_THROTTLE_MS = 10 * 60 * 1000;

export type QcmAbuseReason = "DAILY_VOLUME_THRESHOLD" | "ABNORMAL_OPEN_TO_ANSWER_RATIO";

export function isAdminRequest(req: Request): boolean {
  const roles = req.auth?.roles;
  return Boolean(roles && (roles.includes("admin") || roles.includes("super_admin")));
}

// ---------------------------------------------------------------------------
// Layer A — Scoped Content Block Gate (30s cache)
// ---------------------------------------------------------------------------

interface QcmBlockCacheEntry {
  at: number;
  blocked: boolean;
  reason: string | null;
}

const qcmBlockCache = new Map<string, QcmBlockCacheEntry>();

export function invalidateQcmBlockCache(userId: string): void {
  qcmBlockCache.delete(userId);
}

export interface QcmAccessDeps {
  fetchUserBlockState?: (userId: string) => Promise<{ qcmBlockedAt: Date | null; qcmBlockedReason: string | null } | null>;
  now?: () => number;
}

async function defaultFetchUserBlockState(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: { qcmBlockedAt: true, qcmBlockedReason: true },
  });
}

export function createRequireQcmAccess(deps: QcmAccessDeps = {}) {
  const fetchState = deps.fetchUserBlockState ?? defaultFetchUserBlockState;
  const getNow = deps.now ?? Date.now;

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (isAdminRequest(req)) return next();
      const userId = req.auth?.userId;
      if (!userId) return next();

      const now = getNow();
      let cached = qcmBlockCache.get(userId);
      if (!cached || now - cached.at >= BLOCK_CACHE_TTL_MS) {
        const row = await fetchState(userId);
        const blocked = Boolean(row?.qcmBlockedAt);
        const reason = row?.qcmBlockedReason ?? null;
        if (qcmBlockCache.size >= MAX_ENTRIES && !qcmBlockCache.has(userId)) {
          qcmBlockCache.clear();
        }
        cached = { at: now, blocked, reason };
        qcmBlockCache.set(userId, cached);
      }

      if (cached.blocked) {
        const blockedIp = verifiedClientIp(req);
        if (blockedIp) recordIpAbuseEvent(blockedIp, userId, now);
        return res.status(403).json({
          error: {
            code: "QCM_CONTENT_BLOCKED",
            message: QCM_BLOCKED_MESSAGE,
          },
        });
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireQcmAccess = createRequireQcmAccess();

// ---------------------------------------------------------------------------
// Layer D — Multi-Account IP Correlation (Campus-Safe)
// ---------------------------------------------------------------------------

interface IpAbuseEntry {
  users: Map<string, number>; // userId -> last abuse timestamp
  throttledUntil: number;
  lastAlertAt: number;
}

const ipAbuseMap = new Map<string, IpAbuseEntry>();

function pruneIpAbuseMap(now: number): void {
  if (ipAbuseMap.size <= MAX_ENTRIES) return;
  for (const [ip, entry] of ipAbuseMap) {
    for (const [uid, ts] of entry.users) {
      if (now - ts >= IP_WINDOW_MS) entry.users.delete(uid);
    }
    if (entry.users.size === 0 && now >= entry.throttledUntil) {
      ipAbuseMap.delete(ip);
    }
  }
  let overflow = ipAbuseMap.size - MAX_ENTRIES;
  for (const key of ipAbuseMap.keys()) {
    if (overflow <= 0) break;
    ipAbuseMap.delete(key);
    overflow -= 1;
  }
}

export interface IpCorrelationResult {
  distinctAccounts: number;
  throttled: boolean;
  alertSent: boolean;
}

export function recordIpAbuseEvent(
  ip: string,
  userId: string,
  now = Date.now(),
  onAlert?: (payload: { ip: string; userIds: string[]; distinctAccounts: number }) => void
): IpCorrelationResult {
  const normIp = ip.trim().toLowerCase() || "unknown";
  let entry = ipAbuseMap.get(normIp);
  if (!entry) {
    entry = { users: new Map(), throttledUntil: 0, lastAlertAt: 0 };
    ipAbuseMap.set(normIp, entry);
  }

  for (const [uid, ts] of entry.users) {
    if (now - ts >= IP_WINDOW_MS) entry.users.delete(uid);
  }
  entry.users.set(userId, now);
  pruneIpAbuseMap(now);

  const distinctAccounts = entry.users.size;
  let alertSent = false;

  if (distinctAccounts >= 2) {
    entry.throttledUntil = Math.max(entry.throttledUntil, now + IP_THROTTLE_DURATION_MS);
    if (entry.lastAlertAt === 0 || now - entry.lastAlertAt >= IP_ALERT_THROTTLE_MS) {
      entry.lastAlertAt = now;
      const userIds = [...entry.users.keys()];
      if (onAlert) {
        onAlert({ ip: normIp, userIds, distinctAccounts });
        alertSent = true;
      } else if (isSentryEnabled()) {
        Sentry.captureMessage("MULTI_ACCOUNT_SCRAPING_IP", {
          level: "warning",
          extra: { ip: normIp, userIds, distinctAccounts },
        });
        alertSent = true;
      }
    }
  }

  return {
    distinctAccounts,
    throttled: entry.throttledUntil > now,
    alertSent,
  };
}

export function isIpBurstHalved(ip: string, now = Date.now()): boolean {
  const normIp = ip.trim().toLowerCase();
  const entry = ipAbuseMap.get(normIp);
  return Boolean(entry && entry.throttledUntil > now);
}

// ---------------------------------------------------------------------------
// Layer B — Short-Term Burst Throttle (10-minute sliding/rolling window)
// ---------------------------------------------------------------------------

interface BurstBucket {
  contentRequests: number;
  sessionCreates: number;
  questionsServed: number;
  countedSessions: Set<string>;
  resetAt: number;
}

const userBurstBuckets = new Map<string, BurstBucket>();

function getOrCreateBurstBucket(key: string, now: number): BurstBucket {
  let bucket = userBurstBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = {
      contentRequests: 0,
      sessionCreates: 0,
      questionsServed: 0,
      countedSessions: new Set(),
      resetAt: now + QCM_BURST_WINDOW_MS,
    };
    userBurstBuckets.set(key, bucket);
  }
  if (userBurstBuckets.size > MAX_ENTRIES) {
    for (const [k, v] of userBurstBuckets) {
      if (now >= v.resetAt) userBurstBuckets.delete(k);
    }
    let overflow = userBurstBuckets.size - MAX_ENTRIES;
    for (const k of userBurstBuckets.keys()) {
      if (overflow <= 0) break;
      userBurstBuckets.delete(k);
      overflow -= 1;
    }
  }
  return bucket;
}

/** With a `sessionId`, that session's questions count only once per window. */
export function recordBurstQuestionsServed(
  userId: string,
  questionCount: number,
  now = Date.now(),
  sessionId?: string
): void {
  if (questionCount <= 0) return;
  const bucket = getOrCreateBurstBucket(`user:${userId}`, now);
  if (sessionId) {
    if (bucket.countedSessions.has(sessionId)) return;
    bucket.countedSessions.add(sessionId);
  }
  bucket.questionsServed += questionCount;
}

export interface BurstLimiterOptions {
  kind: "content" | "session_create";
  maxRequests?: number;
  maxQuestions?: number;
  now?: () => number;
}

export function createQcmBurstLimiter(options: BurstLimiterOptions) {
  const baseMaxRequests =
    options.maxRequests ??
    (options.kind === "session_create" ? QCM_BURST_MAX_SESSION_CREATES : QCM_BURST_MAX_CONTENT_REQUESTS);
  const baseMaxQuestions = options.maxQuestions ?? QCM_BURST_MAX_QUESTIONS;
  const getNow = options.now ?? Date.now;

  return (req: Request, res: Response, next: NextFunction) => {
    if (isAdminRequest(req)) return next();

    const now = getNow();
    const userId = req.auth?.userId;
    const ip = clientIp(req);
    const key = userId ? `user:${userId}` : `ip:${ip.toLowerCase()}`;
    const bucket = getOrCreateBurstBucket(key, now);

    const verifiedIp = verifiedClientIp(req);
    const halved = verifiedIp !== null && isIpBurstHalved(verifiedIp, now);
    const effectiveMaxRequests = halved ? Math.max(1, Math.floor(baseMaxRequests / 2)) : baseMaxRequests;
    const effectiveMaxQuestions = halved ? Math.max(1, Math.floor(baseMaxQuestions / 2)) : baseMaxQuestions;

    if (options.kind === "session_create") {
      bucket.sessionCreates += 1;
    } else {
      bucket.contentRequests += 1;
    }

    const requestCount =
      options.kind === "session_create" ? bucket.sessionCreates : bucket.contentRequests;

    if (requestCount > effectiveMaxRequests || bucket.questionsServed > effectiveMaxQuestions) {
      const remainingSec = Math.ceil((bucket.resetAt - now) / 1000);
      const retryAfter = Math.min(120, Math.max(90, remainingSec));
      res.setHeader("Retry-After", String(retryAfter));

      if (userId && verifiedIp) {
        recordIpAbuseEvent(verifiedIp, userId, now);
      }

      return res.status(429).json({
        error: {
          code: "QCM_RATE_LIMIT",
          message: QCM_RATE_LIMIT_MESSAGE,
          retryAfter,
        },
      });
    }

    next();
  };
}

export const limitQcmBurst = createQcmBurstLimiter({ kind: "content" });
export const limitQcmSessionBurst = createQcmBurstLimiter({ kind: "session_create" });

// ---------------------------------------------------------------------------
// Layer C — Rolling 24h Volume & Open-vs-Answer Behavioral Check
// ---------------------------------------------------------------------------

export function detectQcmAbuseReason(opened24h: number, answered24h: number): QcmAbuseReason | null {
  if (opened24h >= QCM_DAILY_VOLUME_THRESHOLD) {
    return "DAILY_VOLUME_THRESHOLD";
  }
  if (opened24h >= QCM_RATIO_MIN_OPENED && answered24h / opened24h < QCM_RATIO_MIN_ANSWER_RATE) {
    return "ABNORMAL_OPEN_TO_ANSWER_RATIO";
  }
  return null;
}

interface EvalThrottleState {
  lastEvalAt: number;
  pendingQuestions: number;
  lastWarnedAt: number;
}

const evalThrottleMap = new Map<string, EvalThrottleState>();

export interface QcmAbuseWarning {
  userId: string;
  opened24h: number;
  answered24h: number;
  reason: QcmAbuseReason;
}

export interface EvaluateQcmAbuseDeps {
  countUniqueOpened24h?: (userId: string, since: Date) => Promise<number>;
  countUniqueAnswered24h?: (userId: string, since: Date) => Promise<number>;
  reportWarning?: (payload: QcmAbuseWarning) => void;
  now?: () => number;
  force?: boolean;
}

async function defaultCountUniqueOpened24h(userId: string, since: Date): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ cnt: number }>>`
    SELECT COUNT(DISTINCT sq.question_id)::int AS cnt
    FROM session_questions sq
    INNER JOIN study_sessions s ON s.id = sq.session_id
    WHERE s.user_id = ${userId}::uuid
      AND s.started_at >= ${since}
  `;
  return rows[0]?.cnt ?? 0;
}

async function defaultCountUniqueAnswered24h(userId: string, since: Date): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ cnt: number }>>`
    SELECT COUNT(DISTINCT sq.question_id)::int AS cnt
    FROM attempts a
    INNER JOIN session_questions sq ON sq.id = a.session_question_id
    INNER JOIN study_sessions s ON s.id = sq.session_id
    WHERE s.user_id = ${userId}::uuid
      AND a.answered_at >= ${since}
  `;
  return rows[0]?.cnt ?? 0;
}

function defaultReportWarning(payload: QcmAbuseWarning): void {
  if (isSentryEnabled()) {
    Sentry.captureMessage("QCM_ABUSE_SUSPECTED", { level: "warning", extra: { ...payload } });
  } else {
    console.warn("[qcm-guard] QCM_ABUSE_SUSPECTED", payload);
  }
}

export interface EvaluateQcmAbuseResult {
  evaluated: boolean;
  flagged: boolean;
  reason: QcmAbuseReason | null;
  opened24h?: number;
  answered24h?: number;
}

export async function evaluateQcmAbuse(
  userId: string,
  servedCount = 0,
  deps: EvaluateQcmAbuseDeps = {},
  sessionId?: string
): Promise<EvaluateQcmAbuseResult> {
  const getNow = deps.now ?? Date.now;
  const now = getNow();

  if (servedCount > 0) {
    recordBurstQuestionsServed(userId, servedCount, now, sessionId);
  }

  let throttle = evalThrottleMap.get(userId);
  if (!throttle) {
    if (evalThrottleMap.size >= MAX_ENTRIES) evalThrottleMap.clear();
    throttle = { lastEvalAt: 0, pendingQuestions: 0, lastWarnedAt: 0 };
    evalThrottleMap.set(userId, throttle);
  }
  throttle.pendingQuestions += Math.max(0, servedCount);

  const dueByTime = throttle.lastEvalAt === 0 || now - throttle.lastEvalAt >= EVAL_COOLDOWN_MS;
  const dueByVolume = throttle.pendingQuestions >= EVAL_QUESTIONS_STEP;

  if (!deps.force && !dueByTime && !dueByVolume) {
    return { evaluated: false, flagged: false, reason: null };
  }

  throttle.lastEvalAt = now;
  throttle.pendingQuestions = 0;

  const since24h = new Date(now - IP_WINDOW_MS);
  const countOpened = deps.countUniqueOpened24h ?? defaultCountUniqueOpened24h;
  const countAnswered = deps.countUniqueAnswered24h ?? defaultCountUniqueAnswered24h;

  // Sequential awaits (Supabase pooler-safe).
  const opened24h = await countOpened(userId, since24h);
  const answered24h = await countAnswered(userId, since24h);

  const reason = detectQcmAbuseReason(opened24h, answered24h);
  if (!reason) {
    return { evaluated: true, flagged: false, reason: null, opened24h, answered24h };
  }

  // Warn only: never write `qcmBlockedAt` and never penalise the user's IP here.
  if (throttle.lastWarnedAt === 0 || now - throttle.lastWarnedAt >= ABUSE_WARNING_THROTTLE_MS) {
    throttle.lastWarnedAt = now;
    (deps.reportWarning ?? defaultReportWarning)({ userId, opened24h, answered24h, reason });
  }

  return { evaluated: true, flagged: true, reason, opened24h, answered24h };
}

/** Fire-and-forget wrapper for route handlers after serving a QCM batch. */
export function triggerQcmAbuseCheck(req: Request, servedCount: number, sessionId?: string): void {
  if (isAdminRequest(req)) return;
  const userId = req.auth?.userId;
  if (!userId) return;
  void evaluateQcmAbuse(userId, servedCount, {}, sessionId).catch(() => {
    // Behavioral check must never disrupt a served response.
  });
}

/** Test-only helper to clear all in-memory maps between unit tests. */
export function resetQcmGuardStateForTests(): void {
  qcmBlockCache.clear();
  userBurstBuckets.clear();
  ipAbuseMap.clear();
  evalThrottleMap.clear();
}
