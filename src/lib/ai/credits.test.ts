import test from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import {
  applyAiAllowanceOverride,
  computeLowBalance,
  formatCreditsExhaustedDetails,
  getAiCreditBalance,
  invalidateActivePlansCache,
  nextUtcMidnight,
  refundAiCredit,
  reserveAiCredit,
  resolveAiCreditAllowances,
} from "./credits";

const FREE_PLAN = { name: "free", features: { aiCredits: { dailyAllowance: 5, monthlyAllowance: 150 } } };

function aiPlan(dailyAllowance: number, monthlyAllowance: number) {
  return { plan: { features: { aiCredits: { dailyAllowance, monthlyAllowance } } } };
}

function futureDate(): Date {
  return new Date(Date.now() + 60 * 60 * 1000);
}

function throwingModel(name: string) {
  return new Proxy(
    {},
    {
      get: () => () => {
        throw new Error(`${name} must not be queried`);
      },
    }
  );
}

test("multi-subscription: the highest dailyAllowance across active packs wins, regardless of end date", async () => {
  invalidateActivePlansCache();
  const subscriptions = [aiPlan(5, 150), aiPlan(40, 1200)];
  const fakePrisma = {
    userRole: { findFirst: async () => null },
    subscription: { findMany: async () => subscriptions },
    plan: { findMany: async () => [FREE_PLAN] },
    user: { findUnique: async () => ({ aiDailyAllowanceOverride: null }) },
    aiCreditBalance: {
      findUnique: async () => ({
        dailyAllowance: 40,
        monthlyAllowance: 1200,
        usedToday: 3,
        purchasedCredits: 0,
        resetAt: futureDate(),
      }),
    },
  } as unknown as PrismaClient;

  assert.deepEqual(await resolveAiCreditAllowances(fakePrisma, "user-multi"), {
    dailyAllowance: 40,
    monthlyAllowance: 1200,
  });

  const balance = await getAiCreditBalance(fakePrisma, "user-multi");
  assert.equal(balance.dailyAllowance, 40);
  assert.equal(balance.remainingToday, 37);
  assert.equal(balance.totalAvailable, 37);
  assert.equal(balance.isUnlimited, false);
});

test("multi-subscription: falls back to the free plan when no active pack carries aiCredits", async () => {
  invalidateActivePlansCache();
  const fakePrisma = {
    subscription: { findMany: async () => [{ plan: { features: { unrelated: true } } }] },
    plan: { findMany: async () => [FREE_PLAN] },
    user: { findUnique: async () => ({ aiDailyAllowanceOverride: null }) },
  } as unknown as PrismaClient;

  assert.deepEqual(await resolveAiCreditAllowances(fakePrisma, "user-free"), {
    dailyAllowance: 5,
    monthlyAllowance: 150,
  });
});

test("unrestricted user short-circuits getAiCreditBalance with isUnlimited and no other queries", async () => {
  const fakePrisma = {
    userRole: { findFirst: async () => ({ userId: "admin-1" }) },
    subscription: throwingModel("subscription"),
    plan: throwingModel("plan"),
    user: throwingModel("user"),
    aiCreditBalance: throwingModel("aiCreditBalance"),
  } as unknown as PrismaClient;

  const balance = await getAiCreditBalance(fakePrisma, "admin-1");
  assert.equal(balance.isUnlimited, true);
  assert.equal(balance.dailyAllowance, 0);
  assert.equal(balance.remainingToday, 0);
  assert.equal(balance.totalAvailable, 0);
  assert.equal(balance.monthlyAllowance, 0);
  assert.ok(balance.resetAt.getTime() > Date.now());
  assert.equal(computeLowBalance(balance), false);
});

test("unrestricted reservation reports isUnlimited instead of a 1_000_000 quota", async () => {
  const fakePrisma = {
    userRole: { findFirst: async () => ({ userId: "admin-1" }) },
  } as unknown as PrismaClient;

  const reservation = await reserveAiCredit(fakePrisma, "admin-1");
  assert.equal(reservation.reserved, true);
  assert.equal(reservation.source, "unrestricted");
  assert.equal(reservation.isUnlimited, true);
  assert.equal(reservation.dailyAllowance, 0);
  assert.equal(reservation.remainingToday, 0);
});

test("daily exhaustion falls back to purchased credits and refunds to the exact bucket", async () => {
  const resetAt = futureDate();
  const executed: { sql: string; values: unknown[] }[] = [];
  let reserveRow = { used_today: 5, daily_allowance: 5, purchased_credits: 2, reset_at: resetAt, daily_had_room: false };
  const fakePrisma = {
    userRole: { findFirst: async () => null },
    $queryRaw: async () => [reserveRow],
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      executed.push({ sql: strings.join("?"), values });
      return 1;
    },
  } as unknown as PrismaClient;

  const purchased = await reserveAiCredit(fakePrisma, "student-1");
  assert.equal(purchased.reserved, true);
  assert.equal(purchased.source, "purchased");
  assert.equal(purchased.remainingToday, 0);
  assert.equal(purchased.purchasedCredits, 2);
  assert.equal(purchased.isUnlimited, false);

  await refundAiCredit(fakePrisma, "student-1", purchased);
  assert.equal(executed.length, 1);
  assert.match(executed[0].sql, /"purchased_credits" = "purchased_credits" \+ 1/);
  assert.doesNotMatch(executed[0].sql, /"used_today"/);

  reserveRow = { used_today: 3, daily_allowance: 5, purchased_credits: 2, reset_at: resetAt, daily_had_room: true };
  const daily = await reserveAiCredit(fakePrisma, "student-1");
  assert.equal(daily.source, "daily");
  assert.equal(daily.remainingToday, 2);

  await refundAiCredit(fakePrisma, "student-1", daily);
  assert.equal(executed.length, 2);
  assert.match(executed[1].sql, /"used_today" = GREATEST\("used_today" - 1, 0\)/);
  assert.doesNotMatch(executed[1].sql, /"purchased_credits"/);
  assert.ok(executed[1].values.includes(resetAt), "daily refund is guarded on the observed reset_at");
});

test("dailyAllowance 0 with an expired resetAt reports a future UTC midnight and usedToday 0", async () => {
  const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  const fakePrisma = {
    userRole: { findFirst: async () => null },
    $queryRaw: async () => [],
    aiCreditBalance: {
      findUnique: async () => ({ usedToday: 4, dailyAllowance: 0, purchasedCredits: 0, resetAt: past }),
    },
  } as unknown as PrismaClient;

  const before = new Date();
  const reservation = await reserveAiCredit(fakePrisma, "student-zero");
  assert.equal(reservation.reserved, false);
  assert.equal(reservation.usedToday, 0);
  assert.ok(reservation.resetAt.getTime() > Date.now());
  assert.equal(reservation.resetAt.toISOString(), nextUtcMidnight(before).toISOString());
  assert.equal(reservation.resetAt.getUTCHours(), 0);

  assert.deepEqual(formatCreditsExhaustedDetails(reservation), {
    resetAt: reservation.resetAt.toISOString(),
    dailyAllowance: 0,
    remainingToday: 0,
    purchasedCredits: 0,
  });
});

test("lowBalance respects purchasedCredits and isUnlimited", () => {
  assert.equal(computeLowBalance({ isUnlimited: true, totalAvailable: 0, dailyAllowance: 0 }), false);
  // 20% of 10 = 2: at or below is low.
  assert.equal(computeLowBalance({ isUnlimited: false, totalAvailable: 2, dailyAllowance: 10 }), true);
  assert.equal(computeLowBalance({ isUnlimited: false, totalAvailable: 3, dailyAllowance: 10 }), false);
  // 0 daily left but 5 purchased: not low.
  assert.equal(computeLowBalance({ isUnlimited: false, totalAvailable: 5, dailyAllowance: 10 }), false);
  // Small allowances still flag the last credit (floor of at least 1).
  assert.equal(computeLowBalance({ isUnlimited: false, totalAvailable: 1, dailyAllowance: 3 }), true);
  assert.equal(computeLowBalance({ isUnlimited: false, totalAvailable: 2, dailyAllowance: 3 }), false);
});

test("applyAiAllowanceOverride scales monthlyAllowance to dailyOverride * 30 even when lower than plan monthly allowance", () => {
  const premiumPlan = { dailyAllowance: 80, monthlyAllowance: 2400 };
  assert.deepEqual(applyAiAllowanceOverride(premiumPlan, 25), {
    dailyAllowance: 25,
    monthlyAllowance: 750,
  });
  assert.deepEqual(applyAiAllowanceOverride(premiumPlan, 0), {
    dailyAllowance: 0,
    monthlyAllowance: 0,
  });
  assert.deepEqual(applyAiAllowanceOverride(premiumPlan, 100), {
    dailyAllowance: 100,
    monthlyAllowance: 3000,
  });
  assert.deepEqual(applyAiAllowanceOverride(premiumPlan, null), premiumPlan);
  assert.deepEqual(applyAiAllowanceOverride(premiumPlan, undefined), premiumPlan);
});
