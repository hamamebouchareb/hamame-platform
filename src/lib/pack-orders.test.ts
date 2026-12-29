import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  ACTIVATION_GRANT_DAYS,
  approvePackOrder,
  formatReferrerRewardNotificationBody,
  grantStrictPackSubscriptionTx,
  isChargilyTerminalFailure,
  redeemActivationCodeGrantTx,
  revokePackOrder,
  revokeUserActiveGrantsTx,
} from "./pack-orders";
import { computePackQuote } from "./pack-pricing";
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
  const activationPaymentLinks: Array<{ id: string; paymentId: string }> = [];
  const packOrdersCreated: Array<Record<string, unknown>> = [];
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
      update: async ({ where, data }: { where: { id: string }; data: { paymentId: string } }) => {
        activationPaymentLinks.push({ id: where.id, paymentId: data.paymentId });
        return {};
      },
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
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { ...data, id: `po-${packOrdersCreated.length + 1}` };
        packOrdersCreated.push(row);
        return row;
      },
    },
  };
  return {
    tx: tx as unknown as Prisma.TransactionClient,
    subs,
    created,
    payments,
    activationPaymentLinks,
    packOrdersCreated,
  };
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

  it("grants custom durationDays (e.g. 90 days) and records exact amountDzd on Payment and audit PackOrder", async () => {
    const { tx, payments, packOrdersCreated } = fakeTx([]);
    const res = await redeemActivationCodeGrantTx(tx, {
      userId: "u1",
      activationCodeId: "code-90d",
      facultyId: "fac-setif",
      yearId: "y1",
      premiumPlanId: PREMIUM_PLAN,
      now: NOW,
      durationDays: 90,
      amountDzd: new Prisma.Decimal(1500),
      auditOrder: { orderRef: "HM-AC-90D", packSlug: "externat-y1" },
    });

    assert.equal(res.grantedDays, 90);
    const expectedEnd = new Date(NOW);
    expectedEnd.setDate(expectedEnd.getDate() + 90);
    assert.equal(res.subscription.currentPeriodEnd.toISOString(), expectedEnd.toISOString());

    assert.equal(payments.length, 1);
    assert.equal(payments[0]!.amountDzd, 1500);

    assert.equal(packOrdersCreated.length, 1);
    assert.equal(packOrdersCreated[0]!.originalPriceDzd, 1500);
    assert.equal(packOrdersCreated[0]!.finalPriceDzd, 1500);
    assert.equal(packOrdersCreated[0]!.duration, "3m");
  });

  it("re-reads the code row when atomic claim fails to report ACTIVATION_CODE_EXPIRED or ACTIVATION_CODE_REVOKED", async () => {
    const makeClaimLostTx = (row: { status: string; expiresAt: Date | null }) =>
      ({
        activationCode: {
          updateMany: async () => ({ count: 0 }),
          findUnique: async () => row,
        },
      }) as unknown as Prisma.TransactionClient;

    await assert.rejects(
      redeem(
        makeClaimLostTx({ status: "active", expiresAt: new Date("2026-11-01T00:00:00.000Z") }),
        "code-exp",
        "fac-setif",
        "y1"
      ),
      (err: unknown) => err instanceof ApiError && err.code === "ACTIVATION_CODE_EXPIRED"
    );

    await assert.rejects(
      redeem(makeClaimLostTx({ status: "revoked", expiresAt: null }), "code-rev", "fac-setif", "y1"),
      (err: unknown) => err instanceof ApiError && err.code === "ACTIVATION_CODE_REVOKED"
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

describe("Payment, Promo, Webhook, Activation & Referral hardening", () => {
  const noNotify = async () => undefined;

  it("1. 100% promo code quote returns finalPriceDzd=0 with promoCodeId and isFree=false (instant-approval eligible)", async () => {
    const fakeClient = {
      pricingSettings: { findUnique: async () => null },
      promoCode: {
        findUnique: async () => ({
          id: "promo-100",
          code: "FREE100",
          isActive: true,
          expiresAt: null,
          maxUses: 10,
          usedCount: 2,
          onePerUser: true,
          allowedPackSlugs: null,
          allowedDurations: null,
          type: "percent",
          discountValue: 100,
        }),
      },
      packOrder: { count: async () => 0 },
    } as unknown as PrismaClient;

    const quote = await computePackQuote(fakeClient, {
      buyerUserId: "u1",
      packSlug: "externat-y1",
      cfg: {
        accessMode: "premium",
        price1MonthDzd: 500,
        price3MonthsDzd: 1200,
        price1YearDzd: 2500,
        isCustomized: false,
      },
      duration: "1y",
      promoCode: "FREE100",
      now: NOW,
    });

    assert.equal(quote.finalPriceDzd, 0);
    assert.equal(quote.discountPercent, 100);
    assert.equal(quote.promoCodeId, "promo-100");
    assert.equal(quote.isFree, false);
  });

  it("2. Chargily approvePackOrder supports idempotentIfApproved and recovers rejected->approved when paymentCaptured=true", async () => {
    // 2a. Already approved returns cleanly when idempotentIfApproved=true
    const approvedOrder = {
      id: "order-approved",
      orderRef: "HM-APPROVED",
      userId: "u1",
      packSlug: "externat-y1",
      facultyId: "fac-setif",
      yearId: "y1",
      duration: "1m",
      paymentMethod: "edahabia_cib",
      finalPriceDzd: 500,
      promoCodeId: null,
      referralUserId: null,
      groupMemberIds: null,
      status: "approved",
      faculty: { id: "fac-setif", name: "Sétif", slug: "fac-setif" },
      year: { id: "y1", label: "Year 1" },
      promoCode: null,
    };
    const prismaApproved = {
      packOrder: { findUnique: async () => approvedOrder },
    } as unknown as PrismaClient;

    const idemResult = await approvePackOrder(
      prismaApproved,
      { orderId: "order-approved", deciderId: null, paymentCaptured: true, idempotentIfApproved: true },
      { notify: noNotify }
    );
    assert.equal(idemResult.alreadyApproved, true);
    assert.equal(idemResult.order.id, "order-approved");

    // 2b. Transiently rejected Chargily order recovers to approved when paymentCaptured=true
    const { tx, created } = fakeTx([]);
    const rejectedOrder = { ...approvedOrder, id: "order-rejected", status: "rejected" };
    const prismaRejected = {
      packOrder: { findUnique: async () => rejectedOrder },
      plan: { findFirst: async () => ({ id: PREMIUM_PLAN }) },
      pricingSettings: { findUnique: async () => null },
      $transaction: async (fn: (t: Prisma.TransactionClient) => Promise<unknown>) => fn(tx),
    } as unknown as PrismaClient;

    const recovered = await approvePackOrder(
      prismaRejected,
      { orderId: "order-rejected", deciderId: null, paymentCaptured: true, idempotentIfApproved: true },
      { notify: noNotify }
    );
    assert.equal(recovered.alreadyApproved, false);
    assert.equal(recovered.grantedCount, 1);
    assert.equal(created.length, 1);
  });

  it("3. Unified redeemActivationCodeGrantTx links paymentId, creates audit PackOrder, and preserves other active packs", async () => {
    const { tx, subs, payments, activationPaymentLinks, packOrdersCreated } = fakeTx([
      paidSub("sub-existing", "fac-oran", "y2", "2027-06-01T00:00:00.000Z"),
    ]);

    const res = await redeemActivationCodeGrantTx(tx, {
      userId: "u1",
      activationCodeId: "code-unified",
      facultyId: "fac-setif",
      yearId: "y1",
      premiumPlanId: PREMIUM_PLAN,
      now: NOW,
      auditOrder: { orderRef: "HM-AC-001", packSlug: "externat-y1" },
    });

    assert.equal(payments.length, 1);
    assert.equal(activationPaymentLinks.length, 1);
    assert.equal(activationPaymentLinks[0]!.id, "code-unified");
    assert.equal(activationPaymentLinks[0]!.paymentId, res.payment.id);
    assert.equal(packOrdersCreated.length, 1);
    assert.equal(res.order?.status, "approved");

    const expectedEnd = new Date(NOW);
    expectedEnd.setDate(expectedEnd.getDate() + ACTIVATION_GRANT_DAYS);
    assert.equal(res.subscription.currentPeriodEnd.toISOString(), expectedEnd.toISOString());

    // Existing pack untouched
    const existing = subs.find((s) => s.id === "sub-existing")!;
    assert.equal(existing.facultyId, "fac-oran");
    assert.equal(existing.yearId, "y2");
  });

  it("4. Referrer notification text accurately reflects daysGranted === 0 vs daysGranted > 0", () => {
    const withDays = formatReferrerRewardNotificationBody({ daysGranted: 15, aiCredits: 20 });
    assert.match(withDays, /\+15 jours ajoutés à votre pack/);
    assert.match(withDays, /\+20 Crédits IA crédités/);

    const withoutDays = formatReferrerRewardNotificationBody({ daysGranted: 0, aiCredits: 20 });
    assert.doesNotMatch(withoutDays, /jours ajoutés/);
    assert.match(withoutDays, /\+20 Crédits IA crédités/);
  });

  it("5. Promo code inactive and maxUses checks are enforced in computePackQuote", async () => {
    const baseCfg = {
      accessMode: "premium" as const,
      price1MonthDzd: 500,
      price3MonthsDzd: 1200,
      price1YearDzd: 2500,
      isCustomized: false,
    };

    const inactiveClient = {
      pricingSettings: { findUnique: async () => null },
      promoCode: {
        findUnique: async () => ({
          id: "p-inactive",
          code: "OFF10",
          isActive: false,
          expiresAt: null,
          maxUses: null,
          usedCount: 0,
          onePerUser: false,
          allowedPackSlugs: null,
          allowedDurations: null,
          type: "percent",
          discountValue: 10,
        }),
      },
    } as unknown as PrismaClient;

    await assert.rejects(
      computePackQuote(inactiveClient, {
        buyerUserId: "u1",
        packSlug: "externat-y1",
        cfg: baseCfg,
        duration: "1m",
        promoCode: "OFF10",
        now: NOW,
      }),
      (err: unknown) => err instanceof ApiError && err.code === "PROMO_CODE_INACTIVE"
    );

    const maxUsesClient = {
      pricingSettings: { findUnique: async () => null },
      promoCode: {
        findUnique: async () => ({
          id: "p-maxed",
          code: "MAXED",
          isActive: true,
          expiresAt: null,
          maxUses: 5,
          usedCount: 5,
          onePerUser: false,
          allowedPackSlugs: null,
          allowedDurations: null,
          type: "percent",
          discountValue: 10,
        }),
      },
    } as unknown as PrismaClient;

    await assert.rejects(
      computePackQuote(maxUsesClient, {
        buyerUserId: "u1",
        packSlug: "externat-y1",
        cfg: baseCfg,
        duration: "1m",
        promoCode: "MAXED",
        now: NOW,
      }),
      (err: unknown) => err instanceof ApiError && err.code === "PROMO_CODE_MAX_USES"
    );
  });
});

describe("Admin revokePackOrder & revokeUserActiveGrantsTx", () => {
  it("revokes an approved pack order, cancels matching subscriptions & userPacks, triggers cache invalidation and notifies users", async () => {
    let orderStatus = "approved";
    let decisionNote: string | null = null;
    const subUpdates: Array<Record<string, unknown>> = [];
    const packUpdates: Array<Record<string, unknown>> = [];
    const invalidatedUsers: string[] = [];
    const notifications: Array<{ userId: string; title: string; body: string }> = [];

    const fakeClient = {
      packOrder: {
        findUnique: async () => ({
          id: "order-1",
          orderRef: "HM-REV-1",
          userId: "student-1",
          packSlug: "externat-y3",
          facultyId: "fac-alger",
          yearId: "y3",
          groupMemberIds: ["student-1", "student-2"],
          status: orderStatus,
          decisionNote,
          faculty: { id: "fac-alger", name: "Alger", slug: "fac-alger" },
          year: { id: "y3", label: "3ème année" },
        }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $executeRaw: async () => 1,
          packOrder: {
            updateMany: async ({
              where,
              data,
            }: {
              where: { status: string };
              data: { status: string; decisionNote: string };
            }) => {
              if (orderStatus !== where.status) return { count: 0 };
              orderStatus = data.status;
              decisionNote = data.decisionNote;
              return { count: 1 };
            },
          },
          subscription: {
            updateMany: async (args: Record<string, unknown>) => {
              subUpdates.push(args);
              return { count: 1 };
            },
          },
          userPack: {
            updateMany: async (args: Record<string, unknown>) => {
              packUpdates.push(args);
              return { count: 1 };
            },
          },
        }),
    } as unknown as PrismaClient;

    const result = await revokePackOrder(
      fakeClient,
      { orderId: "order-1", deciderId: "admin-1", decisionNote: "Remboursement CCP" },
      {
        notify: async (payload) => {
          notifications.push({ userId: payload.userId, title: payload.title, body: payload.body });
        },
        onUsersRevoked: async (uids) => {
          invalidatedUsers.push(...uids);
        },
      }
    );

    assert.equal(orderStatus, "rejected");
    assert.equal(decisionNote, "Révoquée : Remboursement CCP");
    assert.equal(result.revokedSubscriptions, 2);
    assert.equal(result.revokedUserPacks, 2);
    assert.equal(result.affectedUsers, 2);
    assert.deepEqual(invalidatedUsers, ["student-1", "student-2"]);
    assert.equal(subUpdates.length, 2);
    assert.equal(packUpdates.length, 2);
    assert.equal(notifications.length, 2);
    assert.match(notifications[0]!.body, /Remboursement CCP/);
  });

  it("rejects revoking a non-approved order with 409 ORDER_NOT_APPROVED", async () => {
    const fakeClient = {
      packOrder: {
        findUnique: async () => ({
          id: "order-pending",
          orderRef: "HM-PEND",
          userId: "student-1",
          packSlug: "externat-y3",
          facultyId: "fac-alger",
          yearId: "y3",
          groupMemberIds: null,
          status: "pending",
          faculty: null,
          year: null,
        }),
      },
    } as unknown as PrismaClient;

    await assert.rejects(
      revokePackOrder(fakeClient, { orderId: "order-pending", deciderId: "admin-1" }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 409 && err.code === "ORDER_NOT_APPROVED"
    );
  });

  it("revokeUserActiveGrantsTx cancels active paid subscriptions and revokes active paid userPacks", async () => {
    let subCalled = false;
    let packCalled = false;
    const fakeTx = {
      $executeRaw: async () => 1,
      subscription: {
        updateMany: async () => {
          subCalled = true;
          return { count: 2 };
        },
      },
      userPack: {
        updateMany: async () => {
          packCalled = true;
          return { count: 1 };
        },
      },
    } as unknown as Prisma.TransactionClient;

    const res = await revokeUserActiveGrantsTx(fakeTx, { userId: "student-1", now: NOW });
    assert.equal(subCalled, true);
    assert.equal(packCalled, true);
    assert.equal(res.revokedSubscriptions, 2);
    assert.equal(res.revokedUserPacks, 1);
  });
});
