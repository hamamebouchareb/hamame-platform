import { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { hasUnrestrictedAccess } from "../entitlements";

// BR-6 AI credit governance — the first real user-facing consumer of ai_credit_balances
// (contextual hints, FR-29). Everything here is shared infrastructure: any future AI
// feature (chat, note-maker, answer-locator, audio) consumes the SAME per-user daily
// pool rather than getting its own counter, which is why the allowance keys live under a
// generic `aiCredits` object in plans.features and not under a hint-specific key.
//
// Allowances are ADMIN-CONFIGURABLE CONFIG, not product constants (BR-6, PRD FR-64):
// they are read from plans.features.aiCredits, editable live via
// PUT /api/admin/plans/:id. Nothing in this file hardcodes a tier's limit except the
// last-resort fallback below.

// Used only when the resolved plan has no usable aiCredits config at all — e.g. an admin
// edits features and drops the key, or a user has no subscription and the seeded 'free'
// plan row is missing. Deliberately the conservative free-tier number: a config mistake
// must degrade to "few credits", never to "unlimited".
export const FALLBACK_AI_CREDITS = { dailyAllowance: 5, monthlyAllowance: 150 } as const;

export interface AiCreditAllowances {
  dailyAllowance: number;
  monthlyAllowance: number;
}

// Tolerant on purpose: features is free-form JSONB that predates this feature and is
// admin-editable, so an unrelated shape must never throw — it falls back instead.
const aiCreditsSchema = z.object({
  dailyAllowance: z.number().int().min(0),
  monthlyAllowance: z.number().int().min(0),
});

export function parseAiCreditAllowances(features: Prisma.JsonValue | undefined): AiCreditAllowances | null {
  if (!features || typeof features !== "object" || Array.isArray(features)) {
    return null;
  }
  const parsed = aiCreditsSchema.safeParse((features as Record<string, unknown>).aiCredits);
  return parsed.success ? parsed.data : null;
}

// Resolves the allowances that apply to this user right now: their active subscription's
// plan if they have one, otherwise the seeded 'free' plan (a user with no subscription row
// is implicitly on the free tier — same assumption as GET /api/subscriptions/me).
//
// Sequential awaits, never Promise.all: the Supabase session pooler throws intermittent
// P1001 under ~10+ concurrent Prisma queries (handoff Section 1).
export function applyAiAllowanceOverride(
  planAllowances: AiCreditAllowances,
  dailyOverride: number | null | undefined
): AiCreditAllowances {
  if (typeof dailyOverride === "number" && Number.isInteger(dailyOverride) && dailyOverride >= 0) {
    return {
      dailyAllowance: dailyOverride,
      monthlyAllowance: Math.max(dailyOverride * 30, planAllowances.monthlyAllowance),
    };
  }
  return planAllowances;
}

const ACTIVE_PLANS_TTL_MS = 60_000;

interface CachedActivePlan {
  name: string;
  features: Prisma.JsonValue;
}

let activePlansCache: { at: number; plans: CachedActivePlan[] } | null = null;

export function invalidateActivePlansCache(): void {
  activePlansCache = null;
}

async function getActivePlansCached(client: PrismaClient): Promise<CachedActivePlan[]> {
  const now = Date.now();
  if (activePlansCache && now - activePlansCache.at < ACTIVE_PLANS_TTL_MS) {
    return activePlansCache.plans;
  }
  const plans = await client.plan.findMany({
    where: { isActive: true },
    select: { name: true, features: true },
  });
  activePlansCache = { at: now, plans };
  return plans;
}

// A student can hold several active packs at once (multi-pack subscriptions), so the
// most generous aiCredits config across ALL of them wins — picking the one with the
// latest end date would let a long free/lower pack mask a shorter premium one.
export function pickHighestAiAllowances(
  featureList: readonly (Prisma.JsonValue | undefined)[]
): AiCreditAllowances | null {
  let best: AiCreditAllowances | null = null;
  for (const features of featureList) {
    const allowances = parseAiCreditAllowances(features);
    if (allowances && (!best || allowances.dailyAllowance > best.dailyAllowance)) {
      best = allowances;
    }
  }
  return best;
}

async function resolvePlanAllowances(client: PrismaClient, userId: string, now: Date): Promise<AiCreditAllowances> {
  const subscriptions = await client.subscription.findMany({
    where: { userId, status: "active", currentPeriodEnd: { gt: now } },
    select: { plan: { select: { features: true } } },
  });
  const fromSubscriptions = pickHighestAiAllowances(subscriptions.map((s) => s.plan?.features));
  if (fromSubscriptions) return fromSubscriptions;

  const plans = await getActivePlansCached(client);
  const freePlan = plans.find((p) => p.name === "free");
  return parseAiCreditAllowances(freePlan?.features) ?? { ...FALLBACK_AI_CREDITS };
}

export async function resolveAiCreditAllowances(
  client: PrismaClient,
  userId: string
): Promise<AiCreditAllowances> {
  const planAllowances = await resolvePlanAllowances(client, userId, new Date());
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { aiDailyAllowanceOverride: true },
  });
  return applyAiAllowanceOverride(planAllowances, user?.aiDailyAllowanceOverride);
}

export interface AiCreditUpgrade {
  planName: string;
  dailyAllowance: number;
}

// The active plan offering the most daily AI credits above `currentDailyAllowance`,
// or null when no plan beats it (a premium student is never shown an upsell).
// Reads the same admin-editable plans.features.aiCredits as resolveAiCreditAllowances.
export async function findAiCreditUpgrade(
  client: PrismaClient,
  currentDailyAllowance: number
): Promise<AiCreditUpgrade | null> {
  const plans = await getActivePlansCached(client);
  let best: AiCreditUpgrade | null = null;
  for (const plan of plans) {
    const allowances = parseAiCreditAllowances(plan.features);
    if (!allowances || allowances.dailyAllowance <= currentDailyAllowance) continue;
    if (!best || allowances.dailyAllowance > best.dailyAllowance) {
      best = { planName: plan.name, dailyAllowance: allowances.dailyAllowance };
    }
  }
  return best;
}

// Creates the balance row on first AI use and keeps the cached allowance columns in sync
// with the user's current plan (a student who upgrades mid-day gets the premium daily cap
// immediately). Counters are deliberately NOT touched here — only the caps — so an upgrade
// can never be used to wipe today's usage.
export async function ensureAiCreditBalance(
  client: PrismaClient,
  userId: string,
  allowances: AiCreditAllowances
): Promise<void> {
  await client.aiCreditBalance.upsert({
    where: { userId },
    update: { dailyAllowance: allowances.dailyAllowance, monthlyAllowance: allowances.monthlyAllowance },
    create: {
      userId,
      dailyAllowance: allowances.dailyAllowance,
      monthlyAllowance: allowances.monthlyAllowance,
      // Day-granularity in UTC, matching Streak.lastActiveDate's convention.
      resetAt: nextUtcMidnight(new Date()),
    },
  });
}

export function nextUtcMidnight(from: Date): Date {
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + 1));
}

export interface AiCreditReservation {
  reserved: boolean;
  // 'purchased' when the daily allowance was used up and a bought credit paid instead.
  source: "daily" | "purchased" | "unrestricted" | null;
  usedToday: number;
  dailyAllowance: number;
  remainingToday: number;
  purchasedCredits: number;
  // The reset boundary observed at reservation time. Passed back to refundAiCredit so a
  // refund can never cross a day boundary and eat a credit from a fresh day.
  resetAt: Date;
  // Admin/staff bypass. The numeric fields are then 0 and must not be displayed as a quota.
  isUnlimited: boolean;
}

export type AiCreditSource = "daily" | "purchased" | "unrestricted" | "cache";

// Shared credit fields on every successful AI response, so the client can keep its
// credit badges in sync without another GET /api/ai/credits.
export function serializeReservationCredits(reservation: AiCreditReservation): {
  creditsRemainingToday: number;
  dailyAllowance: number;
  purchasedCredits: number;
  isUnlimited: boolean;
  resetAt: string;
  creditSource: AiCreditSource;
} {
  return {
    creditsRemainingToday: reservation.remainingToday,
    dailyAllowance: reservation.dailyAllowance,
    purchasedCredits: reservation.purchasedCredits,
    isUnlimited: reservation.isUnlimited,
    resetAt: reservation.resetAt.toISOString(),
    creditSource: reservation.source ?? "daily",
  };
}

// The `details` payload of a 429 AI_CREDITS_EXHAUSTED, so clients can render the reset
// countdown without a follow-up GET /api/ai/credits.
export function formatCreditsExhaustedDetails(reservation: AiCreditReservation): {
  resetAt: string;
  dailyAllowance: number;
  remainingToday: 0;
  purchasedCredits: number;
} {
  return {
    resetAt: reservation.resetAt.toISOString(),
    dailyAllowance: reservation.dailyAllowance,
    remainingToday: 0,
    purchasedCredits: reservation.purchasedCredits,
  };
}

interface ReserveRow {
  used_today: number;
  daily_allowance: number;
  purchased_credits: number;
  reset_at: Date;
  daily_had_room: boolean;
}

// RESERVE-THEN-GENERATE: the credit is taken BEFORE the (billable, externally-visible)
// model call, and refunded if that call fails. The inverse order — generate, then debit —
// would hand out free unlimited hints to any client that retries after a debit failure.
//
// One single atomic UPDATE does three things that must not be separable:
//   1. the lazy daily reset (used_today -> 0 once reset_at has passed),
//   2. the allowance check,
//   3. the increment,
// so two concurrent requests on a student's last credit can never both succeed. A
// read-then-write version of this is exactly the race that would allow it.
//
// The daily reset is lazy (on next use) rather than a cron job on purpose: it needs no
// scheduled infrastructure, it can't drift for inactive users, and it is directly
// testable by backdating reset_at.
//
// used_this_month is maintained but NOT enforced in v1 (the confirmed decision is a
// daily 5/30 cap). It resets when the crossed day boundary lands in a new month:
// reset_at - 1 day is by construction the day the counters were last valid for.
//
// Purchased credits are the second source in the SAME statement: when the daily
// allowance has no room, a bought credit is decremented instead (and used_today is
// left alone). All SET expressions read the pre-update row, so `daily_room` below
// is evaluated once against the old values.
export async function reserveAiCredit(client: PrismaClient, userId: string): Promise<AiCreditReservation> {
  if (await hasUnrestrictedAccess(client, userId)) {
    return {
      reserved: true,
      source: "unrestricted",
      usedToday: 0,
      dailyAllowance: 0,
      remainingToday: 0,
      purchasedCredits: 0,
      resetAt: nextUtcMidnight(new Date()),
      isUnlimited: true,
    };
  }

  const rows = await client.$queryRaw<ReserveRow[]>`
    WITH current AS (
      SELECT "user_id",
             ((CASE WHEN "reset_at" <= now() THEN 0 ELSE "used_today" END) < "daily_allowance") AS daily_room
      FROM "ai_credit_balances"
      WHERE "user_id" = ${userId}::uuid
      FOR UPDATE
    )
    UPDATE "ai_credit_balances" b SET
      "used_today" = CASE
          WHEN NOT c.daily_room THEN (CASE WHEN b."reset_at" <= now() THEN 0 ELSE b."used_today" END)
          WHEN b."reset_at" <= now() THEN 1
          ELSE b."used_today" + 1
        END,
      "purchased_credits" = CASE WHEN c.daily_room THEN b."purchased_credits" ELSE b."purchased_credits" - 1 END,
      "used_this_month" = CASE
          WHEN b."reset_at" <= now()
           AND date_trunc('month', b."reset_at" - interval '1 day') <> date_trunc('month', now())
          THEN 1
          ELSE b."used_this_month" + 1
        END,
      "reset_at" = CASE
          WHEN b."reset_at" <= now()
          THEN (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'
          ELSE b."reset_at"
        END
    FROM current c
    WHERE b."user_id" = c."user_id"
      AND (c.daily_room OR b."purchased_credits" > 0)
    RETURNING b."used_today", b."daily_allowance", b."purchased_credits", b."reset_at", c.daily_room AS daily_had_room`;

  const row = rows[0];
  if (row) {
    return {
      reserved: true,
      source: row.daily_had_room ? "daily" : "purchased",
      usedToday: row.used_today,
      dailyAllowance: row.daily_allowance,
      remainingToday: Math.max(row.daily_allowance - row.used_today, 0),
      purchasedCredits: row.purchased_credits,
      resetAt: row.reset_at,
      isUnlimited: false,
    };
  }

  // Zero rows updated means the allowance is exhausted (the row itself is guaranteed to
  // exist — ensureAiCreditBalance runs first). Re-read purely to report an accurate
  // balance and reset time in the 429 response.
  const balance = await client.aiCreditBalance.findUnique({ where: { userId } });
  const now = new Date();
  // With a 0 allowance the UPDATE above matches no row, so the lazy reset never runs and
  // reset_at can sit in the past — report the next real boundary instead of a stale one.
  const staleZeroAllowance = balance !== null && balance.dailyAllowance === 0 && balance.resetAt <= now;
  return {
    reserved: false,
    source: null,
    usedToday: staleZeroAllowance ? 0 : (balance?.usedToday ?? 0),
    dailyAllowance: balance?.dailyAllowance ?? 0,
    remainingToday: 0,
    purchasedCredits: balance?.purchasedCredits ?? 0,
    resetAt: staleZeroAllowance || !balance ? nextUtcMidnight(now) : balance.resetAt,
    isUnlimited: false,
  };
}

// Gives the credit back when the work it was reserved for failed (API error, or a hint
// that failed the leak check and was never shown). Guarded on reset_at so a refund
// arriving after midnight is dropped rather than crediting the new day, and floored at 0
// so a double refund can't manufacture credits.
export async function refundAiCredit(
  client: PrismaClient,
  userId: string,
  reservation: AiCreditReservation
): Promise<void> {
  if (reservation.source === "unrestricted") return;
  if (reservation.source === "purchased") {
    // Bought credits never expire, so no day-boundary guard is needed.
    await client.$executeRaw`
      UPDATE "ai_credit_balances" SET
        "purchased_credits" = "purchased_credits" + 1,
        "used_this_month" = GREATEST("used_this_month" - 1, 0)
      WHERE "user_id" = ${userId}::uuid`;
    return;
  }
  await client.$executeRaw`
    UPDATE "ai_credit_balances" SET
      "used_today" = GREATEST("used_today" - 1, 0),
      "used_this_month" = GREATEST("used_this_month" - 1, 0)
    WHERE "user_id" = ${userId}::uuid
      AND "reset_at" = ${reservation.resetAt}`;
}

export interface AiCreditBalanceView {
  dailyAllowance: number;
  usedToday: number;
  remainingToday: number;
  purchasedCredits: number;
  // remainingToday + purchasedCredits — everything the next AI request can draw from.
  totalAvailable: number;
  monthlyAllowance: number;
  resetAt: Date;
  isUnlimited: boolean;
}

function balanceView(row: {
  dailyAllowance: number;
  usedToday: number;
  purchasedCredits: number;
  monthlyAllowance: number;
  resetAt: Date;
}): AiCreditBalanceView {
  const remainingToday = Math.max(row.dailyAllowance - row.usedToday, 0);
  return {
    dailyAllowance: row.dailyAllowance,
    usedToday: row.usedToday,
    remainingToday,
    purchasedCredits: row.purchasedCredits,
    totalAvailable: remainingToday + row.purchasedCredits,
    monthlyAllowance: row.monthlyAllowance,
    resetAt: row.resetAt,
    isUnlimited: false,
  };
}

// Read-only companion for GET /api/ai/credits (Section 4.14 designed this endpoint but
// left it unbuilt). Reuses the same resolve → ensure bootstrap the hints reserve flow
// uses, then applies the SAME lazy daily-reset CASE logic as reserveAiCredit — without
// incrementing — so the numbers a student sees match what the next hint request would
// actually charge against. Deliberately does NOT call reserveAiCredit: that would
// consume a credit just for looking at the balance.
export async function getAiCreditBalance(
  client: PrismaClient,
  userId: string
): Promise<AiCreditBalanceView> {
  const now = new Date();
  if (await hasUnrestrictedAccess(client, userId)) {
    return {
      dailyAllowance: 0,
      usedToday: 0,
      remainingToday: 0,
      purchasedCredits: 0,
      totalAvailable: 0,
      monthlyAllowance: 0,
      resetAt: nextUtcMidnight(now),
      isUnlimited: true,
    };
  }

  const planAllowances = await resolvePlanAllowances(client, userId, now);
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { aiDailyAllowanceOverride: true },
  });
  const existingBalance = await client.aiCreditBalance.findUnique({ where: { userId } });
  const allowances = applyAiAllowanceOverride(planAllowances, user?.aiDailyAllowanceOverride);

  const needsAllowanceSync =
    !existingBalance ||
    existingBalance.dailyAllowance !== allowances.dailyAllowance ||
    existingBalance.monthlyAllowance !== allowances.monthlyAllowance;
  const needsDailyReset = existingBalance !== null && existingBalance.resetAt <= now;

  // Fast path: row exists, allowance caps match, and resetAt is still in the future.
  // Execute zero writes on normal already-current GET /api/ai/credits requests.
  if (!needsAllowanceSync && !needsDailyReset && existingBalance) {
    return balanceView(existingBalance);
  }

  if (needsAllowanceSync) {
    await ensureAiCreditBalance(client, userId, allowances);
  }

  if (needsDailyReset) {
    // Mirrors the reset half of reserveAiCredit's atomic UPDATE (same CASE expressions,
    // same UTC midnight roll), but sets counters to 0 on a crossed boundary rather than
    // to 1. Only executed when resetAt has actually passed.
    await client.$executeRaw`
      UPDATE "ai_credit_balances" SET
        "used_today" = CASE WHEN "reset_at" <= now() THEN 0 ELSE "used_today" END,
        "used_this_month" = CASE
            WHEN "reset_at" <= now()
             AND date_trunc('month', "reset_at" - interval '1 day') <> date_trunc('month', now())
            THEN 0
            ELSE "used_this_month"
          END,
        "reset_at" = CASE
            WHEN "reset_at" <= now()
            THEN (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'
            ELSE "reset_at"
          END
      WHERE "user_id" = ${userId}::uuid
        AND "reset_at" <= now()`;
  }

  const balance = await client.aiCreditBalance.findUniqueOrThrow({ where: { userId } });
  return balanceView(balance);
}

// Server-computed low-balance flag: never for unlimited accounts, and purchased credits
// count toward what is left. Zero remaining is still "low" here; the UI shows its own
// exhausted state on top.
export function computeLowBalance(balance: Pick<AiCreditBalanceView, "isUnlimited" | "totalAvailable" | "dailyAllowance">): boolean {
  if (balance.isUnlimited) return false;
  return balance.totalAvailable <= Math.max(1, Math.floor(balance.dailyAllowance * 0.2));
}
