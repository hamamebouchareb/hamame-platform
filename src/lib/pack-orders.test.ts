import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { grantStrictPackSubscriptionTx, isChargilyTerminalFailure } from "./pack-orders";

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

function fakeTx(initial: FakeSub[]) {
  const subs = initial.map((s) => ({ ...s }));
  const created: FakeSub[] = [];
  const tx = {
    $executeRaw: async () => 0,
    subscription: {
      findMany: async () =>
        [...subs].sort((a, b) => b.currentPeriodEnd.getTime() - a.currentPeriodEnd.getTime()),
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
    payment: { create: async () => ({}) },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, subs, created };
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
