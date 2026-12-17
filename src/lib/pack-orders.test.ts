import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  ACTIVATION_GRANT_DAYS,
  approvePackOrder,
  grantStrictPackSubscriptionTx,
  isChargilyTerminalFailure,
  redeemActivationCodeGrantTx,
} from "./pack-orders";
import { ApiError } from "./errors";

type FakeSub = {
  id: string;
  userId: string;
  planId: string;
  status: string;
  startedAt: Date;
  currentPeriodEnd: Date;
  facultyId: string | null;
  yearId: string | null;
  plan: { priceDzd: Prisma.Decimal | null };
};

const NOW = new Date("2026-12-01T00:00:00.000Z");
const PREMIUM_PLAN = "plan-premium";

function fakeTx(initial: FakeSub[], promo?: { usedCount: number; maxUses: number | null }) {
  const subs = initial.map((s) => ({ ...s }));
  const created: FakeSub[] = [];
  const payments: Array<Record<string, unknown>> = [];
  const activationClaims: string[] = [];
  const tx = {
    $executeRaw: async () => 0,
    subscription: {
      findMany: async ({ where }: { where: { userId: string } }) =>
        subs
          .filter((s) => s.userId === where.userId && s.status === "active")
          .sort((a, b) => b.currentPeriodEnd.getTime() - a.currentPeriodEnd.getTime()),
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => subs.find((s) => s.id === where.id)!,
      update: async ({ where, data }: { where: { id: string }; data: Partial<FakeSub> }) => {
        const row = subs.find((s) => s.id === where.id)!;
        Object.assign(row, data, { plan: { priceDzd: new Prisma.Decimal(1000) } });
        return row;
      },
      create: async ({ data }: { data: Omit<FakeSub, "id" | "plan"> }) => {
        const row = { ...data, id: `new-${created.length + 1}`, plan: { priceDzd: new Prisma.Decimal(1000) } };
        subs.push(row);
        created.push(row);
        return row;
      },
    },
    payment: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { ...data, id: `pay-${payments.length + 1}` };
        payments.push(row);
        return row;
      },
    },
    activationCode: {
      updateMany: async ({ where }: { where: { id: string } }) => {
        if (activationClaims.includes(where.id)) return { count: 0 };
        activationClaims.push(where.id);
        return { count: 1 };
      },
      update: async () => ({}),
    },
    promoCode: {
      fields: { maxUses: "promo_codes.max_uses" },
      // Mirrors the real conditional claim: maxUses IS NULL OR usedCount < maxUses.
      updateMany: async () => {
        if (!promo) return { count: 0 };
        if (promo.maxUses !== null && promo.usedCount >= promo.maxUses) return { count: 0 };
        promo.usedCount += 1;
        return { count: 1 };
      },
    },
    promoCodeRedemption: { create: async () => ({}) },
    packOrder: {
      updateMany: async () => ({ count: 1 }),
    },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, subs, created, payments };
}

function paidSub(id: string, facultyId: string, yearId: string, end: string): FakeSub {
  return {
    id,
    userId: "u1",
    planId: PREMIUM_PLAN,
    status: "active",
    startedAt: new Date("2026-10-01T00:00:00.000Z"),
    currentPeriodEnd: new Date(end),
    facultyId,
    yearId,
    plan: { priceDzd: new Prisma.Decimal(1000) },
  };
}

const grant = (tx: Prisma.TransactionClient, facultyId: string, yearId: string) =>
  grantStrictPackSubscriptionTx(tx, {
    userId: "u1",
    premiumPlanId: PREMIUM_PLAN,
    facultyId,
    yearId,
    duration: "1m",
    amountDzd: 1000,
    method: "ccp",
    externalRef: "pack_order:TEST",
    now: NOW,
  });

describe("grantStrictPackSubscriptionTx", () => {
  it("creates a second row instead of overwriting an active pack for a different (faculty, year)", async () => {
    const { tx, subs, created } = fakeTx([paidSub("sub-a", "fac-setif", "y1", "2027-02-01T00:00:00.000Z")]);
    const result = await grant(tx, "fac-alger", "res-alger");

    assert.equal(created.length, 1);
    assert.equal(result.id, "new-1");
    const original = subs.find((s) => s.id === "sub-a")!;
    assert.equal(original.facultyId, "fac-setif");
    assert.equal(original.yearId, "y1");
    assert.equal(original.currentPeriodEnd.toISOString(), "2027-02-01T00:00:00.000Z");
  });

  it("extends the SAME pack from its existing currentPeriodEnd", async () => {
    const { tx, created } = fakeTx([
      paidSub("sub-other", "fac-oran", "y3", "2027-05-01T00:00:00.000Z"),
      paidSub("sub-same", "fac-setif", "y1", "2027-02-01T00:00:00.000Z"),
    ]);
    const result = await grant(tx, "fac-setif", "y1");

    assert.equal(created.length, 0);
    assert.equal(result.id, "sub-same");
    assert.ok(result.currentPeriodEnd > new Date("2027-02-01T00:00:00.000Z"));
  });

  it("converts a free-plan row in place when no other pack is running", async () => {
    const free: FakeSub = {
      ...paidSub("sub-free", "", "", "2126-01-01T00:00:00.000Z"),
      facultyId: null,
      yearId: null,
      plan: { priceDzd: new Prisma.Decimal(0) },
    };
    const { tx, created } = fakeTx([free]);
    const result = await grant(tx, "fac-setif", "y1");

    assert.equal(created.length, 0);
    assert.equal(result.id, "sub-free");
    assert.equal(result.facultyId, "fac-setif");
    assert.equal(result.planId, PREMIUM_PLAN);
  });
});

describe("approvePackOrder with an exhausted promo code", () => {
  function fakePrisma(paymentMethod: "edahabia_cib" | "ccp") {
    const promo = { usedCount: 5, maxUses: 5 };
    const { tx, subs, created } = fakeTx([], promo);
    const order = {
      id: "order-1",
      orderRef: "HMM-TEST",
      userId: "u1",
      packSlug: "externat-y1",
      facultyId: "fac-setif",
      yearId: "y1",
      duration: "1m",
      paymentMethod,
      finalPriceDzd: 900,
      promoCodeId: "promo-1",
      referralUserId: null,
      groupMemberIds: null,
      status: "pending",
      faculty: { id: "fac-setif", name: "Sétif", slug: "fac-setif" },
      year: { id: "y1", label: "Year 1" },
      promoCode: { code: "VERIFY-PROMO" },
    };
    const prisma = {
      packOrder: { findUnique: async () => order },
      plan: { findFirst: async () => ({ id: PREMIUM_PLAN }) },
      pricingSettings: { findUnique: async () => null },
      $transaction: async (fn: (t: Prisma.TransactionClient) => Promise<unknown>) => fn(tx),
    } as unknown as PrismaClient;
    return { prisma, promo, subs, created };
  }
  const noNotify = async () => undefined;

  it("still approves a paid Chargily order and grants the pack, logging a warning", async () => {
    const { prisma, promo, created } = fakePrisma("edahabia_cib");
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (msg: string) => warnings.push(msg);
    try {
      const result = await approvePackOrder(
        prisma,
        { orderId: "order-1", deciderId: null, paymentCaptured: true },
        { notify: noNotify }
      );
      assert.equal(result.grantedCount, 1);
    } finally {
      console.warn = originalWarn;
    }
    assert.equal(created.length, 1);
    assert.equal(created[0]!.facultyId, "fac-setif");
    assert.equal(promo.usedCount, 5);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /order=order-1/);
    assert.match(warnings[0]!, /promoCode=VERIFY-PROMO/);
  });

  it("still rejects a manual transfer order with PROMO_CODE_EXHAUSTED", async () => {
    const { prisma } = fakePrisma("ccp");
    await assert.rejects(
      approvePackOrder(prisma, { orderId: "order-1", deciderId: "admin-1" }, { notify: noNotify }),
      (err: unknown) => err instanceof ApiError && err.code === "PROMO_CODE_EXHAUSTED"
    );
  });

  it("ignores paymentCaptured for non-Chargily orders", async () => {
    const { prisma } = fakePrisma("ccp");
    await assert.rejects(
      approvePackOrder(prisma, { orderId: "order-1", deciderId: null, paymentCaptured: true }, { notify: noNotify }),
      (err: unknown) => err instanceof ApiError && err.code === "PROMO_CODE_EXHAUSTED"
    );
  });
});

describe("redeemActivationCodeGrantTx", () => {
  const redeem = (tx: Prisma.TransactionClient, codeId: string, facultyId: string, yearId: string) =>
    redeemActivationCodeGrantTx(tx, {
      userId: "u1",
      activationCodeId: codeId,
      facultyId,
      yearId,
      premiumPlanId: PREMIUM_PLAN,
      now: NOW,
    });

  it("activates Pack B alongside an active Pack A instead of blocking or overwriting it", async () => {
    const { tx, subs, payments } = fakeTx([paidSub("sub-a", "fac-setif", "y1", "2027-02-01T00:00:00.000Z")]);
    const { subscription, payment } = await redeem(tx, "code-b", "fac-alger", "res-alger");

    assert.notEqual(subscription.id, "sub-a");
    assert.equal(subscription.facultyId, "fac-alger");
    assert.equal(subscription.yearId, "res-alger");
    const expectedEnd = new Date(NOW);
    expectedEnd.setDate(expectedEnd.getDate() + ACTIVATION_GRANT_DAYS);
    assert.equal(subscription.currentPeriodEnd.toISOString(), expectedEnd.toISOString());

    const packA = subs.find((s) => s.id === "sub-a")!;
    assert.equal(packA.facultyId, "fac-setif");
    assert.equal(packA.currentPeriodEnd.toISOString(), "2027-02-01T00:00:00.000Z");
    const live = subs.filter((s) => s.status === "active" && s.currentPeriodEnd > NOW);
    assert.equal(live.length, 2);

    assert.equal(payments.length, 1);
    assert.equal(payment.method, "manual_assisted");
  });

  it("extends an owned pack from its current end date", async () => {
    const { tx, created } = fakeTx([paidSub("sub-a", "fac-setif", "y1", "2027-02-01T00:00:00.000Z")]);
    const { subscription } = await redeem(tx, "code-a", "fac-setif", "y1");

    assert.equal(created.length, 0);
    assert.equal(subscription.id, "sub-a");
    const expectedEnd = new Date("2027-02-01T00:00:00.000Z");
    expectedEnd.setDate(expectedEnd.getDate() + ACTIVATION_GRANT_DAYS);
    assert.equal(subscription.currentPeriodEnd.toISOString(), expectedEnd.toISOString());
  });

  it("keeps the ACTIVATION_CODE_ALREADY_REDEEMED error when the atomic claim is lost", async () => {
    const { tx } = fakeTx([]);
    await redeem(tx, "code-x", "fac-setif", "y1");
    await assert.rejects(
      redeem(tx, "code-x", "fac-setif", "y1"),
      (err: unknown) => err instanceof ApiError && err.code === "ACTIVATION_CODE_ALREADY_REDEEMED"
    );
  });
});

describe("isChargilyTerminalFailure", () => {
  it("flags failed / canceled / expired only", () => {
    assert.equal(isChargilyTerminalFailure("failed"), true);
    assert.equal(isChargilyTerminalFailure("canceled"), true);
    assert.equal(isChargilyTerminalFailure("expired"), true);
    assert.equal(isChargilyTerminalFailure("paid"), false);
    assert.equal(isChargilyTerminalFailure("pending"), false);
    assert.equal(isChargilyTerminalFailure("processing"), false);
  });
});
