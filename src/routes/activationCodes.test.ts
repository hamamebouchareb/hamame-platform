import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  computeEffectiveStatus,
  createActivationCodeHandlers,
  ISSUE_CODE_SCHEMA,
  LIST_QUERY_SCHEMA,
  normalizeActivationCode,
  REVOKE_BATCH_SCHEMA,
} from "./activationCodes.routes";
import { ApiError } from "../lib/errors";

const FACULTY_ID = "11111111-1111-4111-8111-111111111111";
const YEAR_ID = "22222222-2222-4222-8222-222222222222";
const ADMIN_ID = "33333333-3333-4333-8333-333333333333";
const STUDENT_ID = "44444444-4444-4444-8444-444444444444";
const PREMIUM_PLAN_ID = "55555555-5555-4555-8555-555555555555";

function makeReq(overrides: Partial<Request> = {}): Request {
  return {
    body: {},
    params: {},
    query: {},
    auth: { userId: ADMIN_ID, tokenVersion: 1, roles: ["admin"] },
    ...overrides,
  } as unknown as Request;
}

function makeRes() {
  let statusCode = 0;
  let body: unknown = undefined;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body as Record<string, unknown>,
  };
}

function makeNext() {
  let capturedError: unknown = null;
  const next: NextFunction = (err?: unknown) => {
    if (err) capturedError = err;
  };
  return { next, getError: () => capturedError };
}

type StoredCode = {
  id: string;
  code: string;
  facultyId: string;
  yearId: string;
  issuedBy: string;
  redeemedBy: string | null;
  paymentId: string | null;
  status: string;
  durationDays: number;
  amountDzd: Prisma.Decimal;
  note: string | null;
  batchLabel: string | null;
  expiresAt: Date | null;
  redeemedAt: Date | null;
  createdAt: Date;
  faculty: { name: string; slug: string };
  year: { label: string };
  issuer: { fullName: string };
  redeemer: { fullName: string; email: string } | null;
  payment: { id: string; method: string; status: string } | null;
};

function matchesWhere(row: StoredCode, where: Record<string, unknown> | undefined): boolean {
  if (!where || Object.keys(where).length === 0) return true;
  if (Array.isArray(where.AND)) {
    if (!where.AND.every((clause) => matchesWhere(row, clause as Record<string, unknown>))) return false;
  }
  if (Array.isArray(where.OR)) {
    if (!where.OR.some((clause) => matchesWhere(row, clause as Record<string, unknown>))) return false;
  }
  if (typeof where.id === "string" && row.id !== where.id) return false;
  if (typeof where.code === "string" && row.code !== where.code) return false;
  if (typeof where.status === "string" && row.status !== where.status) return false;
  if (typeof where.facultyId === "string" && row.facultyId !== where.facultyId) return false;
  if (typeof where.yearId === "string" && row.yearId !== where.yearId) return false;
  if (typeof where.batchLabel === "string" && row.batchLabel !== where.batchLabel) return false;
  if (
    where.batchLabel &&
    typeof where.batchLabel === "object" &&
    "not" in where.batchLabel &&
    (where.batchLabel as { not: unknown }).not === null &&
    row.batchLabel === null
  ) {
    return false;
  }
  if (where.expiresAt === null && row.expiresAt !== null) return false;
  if (where.expiresAt && typeof where.expiresAt === "object") {
    const cond = where.expiresAt as { lt?: Date; gte?: Date };
    if (cond.lt && !(row.expiresAt !== null && row.expiresAt < cond.lt)) return false;
    if (cond.gte && !(row.expiresAt !== null && row.expiresAt >= cond.gte)) return false;
  }
  if (where.code && typeof where.code === "object" && "in" in where.code) {
    const list = (where.code as { in: string[] }).in;
    if (!list.includes(row.code)) return false;
  }
  return true;
}

describe("activationCodes.routes", () => {
  it("normalizes codes by stripping all whitespace and uppercasing", () => {
    assert.equal(normalizeActivationCode("  ac-1234  5678 \n abcd "), "AC-12345678ABCD");
  });

  it("rejects issue-time invalid faculty (medicine), invalid year label, and past expiresAt", async () => {
    const mockDbForYear = (yearRow: {
      id: string;
      label: string;
      facultyId: string;
      faculty: { slug: string; name: string };
    }) =>
      ({
        year: { findUnique: async () => yearRow },
      }) as unknown as PrismaClient;

    // 1. medicine faculty -> 400 INVALID_YEAR_FOR_PREMIUM
    {
      const handlers = createActivationCodeHandlers(
        mockDbForYear({
          id: YEAR_ID,
          label: "Year 1",
          facultyId: FACULTY_ID,
          faculty: { slug: "medicine", name: "Medicine" },
        })
      );
      const parsed = ISSUE_CODE_SCHEMA.parse({ facultyId: FACULTY_ID, yearId: YEAR_ID });
      const { res } = makeRes();
      const { next, getError } = makeNext();
      await handlers.issueActivationCode(makeReq({ body: parsed }), res, next);
      const err = getError();
      assert.ok(err instanceof ApiError);
      assert.equal(err.statusCode, 400);
      assert.equal(err.code, "INVALID_YEAR_FOR_PREMIUM");
    }

    // 2. invalid year label -> 400 INVALID_YEAR_FOR_PREMIUM
    {
      const handlers = createActivationCodeHandlers(
        mockDbForYear({
          id: YEAR_ID,
          label: "Preparation Speciale",
          facultyId: FACULTY_ID,
          faculty: { slug: "fac-setif", name: "Faculté de Médecine — Sétif" },
        })
      );
      const parsed = ISSUE_CODE_SCHEMA.parse({ facultyId: FACULTY_ID, yearId: YEAR_ID });
      const { res } = makeRes();
      const { next, getError } = makeNext();
      await handlers.issueActivationCode(makeReq({ body: parsed }), res, next);
      const err = getError();
      assert.ok(err instanceof ApiError);
      assert.equal(err.statusCode, 400);
      assert.equal(err.code, "INVALID_YEAR_FOR_PREMIUM");
    }

    // 3. past expiresAt -> 400 INVALID_EXPIRY
    {
      const handlers = createActivationCodeHandlers(
        mockDbForYear({
          id: YEAR_ID,
          label: "Year 3",
          facultyId: FACULTY_ID,
          faculty: { slug: "fac-setif", name: "Faculté de Médecine — Sétif" },
        })
      );
      const parsed = ISSUE_CODE_SCHEMA.parse({
        facultyId: FACULTY_ID,
        yearId: YEAR_ID,
        expiresAt: "2020-01-01T00:00:00.000Z",
      });
      const { res } = makeRes();
      const { next, getError } = makeNext();
      await handlers.issueActivationCode(makeReq({ body: parsed }), res, next);
      const err = getError();
      assert.ok(err instanceof ApiError);
      assert.equal(err.statusCode, 400);
      assert.equal(err.code, "INVALID_EXPIRY");
    }
  });

  it("supports bulk generation (quantity > 1) with custom durationDays, amountDzd, note, and batchLabel", async () => {
    const stored: StoredCode[] = [];
    const db = {
      year: {
        findUnique: async () => ({
          id: YEAR_ID,
          label: "Year 4",
          facultyId: FACULTY_ID,
          faculty: { slug: "fac-setif", name: "Faculté de Médecine — Sétif" },
        }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          activationCode: {
            createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
              data.forEach((d, idx) => {
                stored.push({
                  id: `code-id-${idx + 1}`,
                  code: d.code as string,
                  facultyId: d.facultyId as string,
                  yearId: d.yearId as string,
                  issuedBy: d.issuedBy as string,
                  redeemedBy: null,
                  paymentId: null,
                  status: d.status as string,
                  durationDays: d.durationDays as number,
                  amountDzd: new Prisma.Decimal(d.amountDzd as number),
                  note: (d.note as string | null) ?? null,
                  batchLabel: (d.batchLabel as string | null) ?? null,
                  expiresAt: (d.expiresAt as Date | null) ?? null,
                  redeemedAt: null,
                  createdAt: new Date("2026-12-20T10:00:00.000Z"),
                  faculty: { name: "Faculté de Médecine — Sétif", slug: "fac-setif" },
                  year: { label: "Year 4" },
                  issuer: { fullName: "Admin" },
                  redeemer: null,
                  payment: null,
                });
              });
              return { count: data.length };
            },
            findMany: async ({ where }: { where: Record<string, unknown> }) =>
              stored.filter((r) => matchesWhere(r, where)),
          },
        }),
    } as unknown as PrismaClient;

    const handlers = createActivationCodeHandlers(db);
    const parsed = ISSUE_CODE_SCHEMA.parse({
      facultyId: FACULTY_ID,
      yearId: YEAR_ID,
      quantity: 3,
      durationDays: 90,
      amountDzd: 1500,
      note: "Commande WhatsApp #42",
      batchLabel: "Librairie Sétif",
    });

    const { res, getStatus, getBody } = makeRes();
    const { next, getError } = makeNext();
    await handlers.issueActivationCode(makeReq({ body: parsed }), res, next);

    assert.equal(getError(), null);
    assert.equal(getStatus(), 201);
    const body = getBody();
    const list = body.activationCodes as Array<Record<string, unknown>>;
    assert.equal(list.length, 3);
    assert.equal(new Set(list.map((c) => c.code)).size, 3);
    assert.deepEqual(body.activationCode, list[0]);
    for (const item of list) {
      assert.equal(item.durationDays, 90);
      assert.equal(item.amountDzd, 1500);
      assert.equal(item.note, "Commande WhatsApp #42");
      assert.equal(item.batchLabel, "Librairie Sétif");
      assert.equal(item.effectiveStatus, "active");
    }
  });

  it("filters effective active/expired status accurately and returns summary counts", async () => {
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const rows: StoredCode[] = [
      {
        id: "c-active",
        code: "AC-ACTIVE1",
        facultyId: FACULTY_ID,
        yearId: YEAR_ID,
        issuedBy: ADMIN_ID,
        redeemedBy: null,
        paymentId: null,
        status: "active",
        durationDays: 30,
        amountDzd: new Prisma.Decimal(1000),
        note: null,
        batchLabel: "Batch-A",
        expiresAt: future,
        redeemedAt: null,
        createdAt: new Date("2026-12-19T10:00:00.000Z"),
        faculty: { name: "Sétif", slug: "fac-setif" },
        year: { label: "Year 1" },
        issuer: { fullName: "Admin" },
        redeemer: null,
        payment: null,
      },
      {
        id: "c-active-expired",
        code: "AC-EXPIRED1",
        facultyId: FACULTY_ID,
        yearId: YEAR_ID,
        issuedBy: ADMIN_ID,
        redeemedBy: null,
        paymentId: null,
        status: "active", // still 'active' in DB, but expiresAt < now
        durationDays: 30,
        amountDzd: new Prisma.Decimal(1000),
        note: null,
        batchLabel: "Batch-A",
        expiresAt: past,
        redeemedAt: null,
        createdAt: new Date("2026-12-18T10:00:00.000Z"),
        faculty: { name: "Sétif", slug: "fac-setif" },
        year: { label: "Year 1" },
        issuer: { fullName: "Admin" },
        redeemer: null,
        payment: null,
      },
      {
        id: "c-redeemed",
        code: "AC-REDEEMED1",
        facultyId: FACULTY_ID,
        yearId: YEAR_ID,
        issuedBy: ADMIN_ID,
        redeemedBy: STUDENT_ID,
        paymentId: "pay-1",
        status: "redeemed",
        durationDays: 90,
        amountDzd: new Prisma.Decimal(2500),
        note: "Paid cash",
        batchLabel: "Batch-B",
        expiresAt: null,
        redeemedAt: new Date("2026-12-19T12:00:00.000Z"),
        createdAt: new Date("2026-12-17T10:00:00.000Z"),
        faculty: { name: "Sétif", slug: "fac-setif" },
        year: { label: "Year 1" },
        issuer: { fullName: "Admin" },
        redeemer: { fullName: "Amine", email: "amine@example.com" },
        payment: { id: "pay-1", method: "manual_assisted", status: "succeeded" },
      },
      {
        id: "c-revoked",
        code: "AC-REVOKED1",
        facultyId: FACULTY_ID,
        yearId: YEAR_ID,
        issuedBy: ADMIN_ID,
        redeemedBy: null,
        paymentId: null,
        status: "revoked",
        durationDays: 30,
        amountDzd: new Prisma.Decimal(0),
        note: null,
        batchLabel: null,
        expiresAt: null,
        redeemedAt: null,
        createdAt: new Date("2026-12-16T10:00:00.000Z"),
        faculty: { name: "Sétif", slug: "fac-setif" },
        year: { label: "Year 1" },
        issuer: { fullName: "Admin" },
        redeemer: null,
        payment: null,
      },
    ];

    const db = {
      activationCode: {
        count: async ({ where }: { where?: Record<string, unknown> } = {}) =>
          rows.filter((r) => matchesWhere(r, where)).length,
        findMany: async ({
          where,
          distinct,
        }: {
          where?: Record<string, unknown>;
          distinct?: string[];
        } = {}) => {
          const filtered = rows.filter((r) => matchesWhere(r, where));
          if (distinct?.includes("batchLabel")) {
            const seen = new Set<string>();
            return filtered.filter((r) => {
              if (!r.batchLabel || seen.has(r.batchLabel)) return false;
              seen.add(r.batchLabel);
              return true;
            });
          }
          return filtered;
        },
        aggregate: async ({ where }: { where?: Record<string, unknown> } = {}) => {
          const sum = rows
            .filter((r) => matchesWhere(r, where))
            .reduce((acc, r) => acc + r.amountDzd.toNumber(), 0);
          return { _sum: { amountDzd: new Prisma.Decimal(sum) } };
        },
      },
    } as unknown as PrismaClient;

    const handlers = createActivationCodeHandlers(db);

    // 1. status=active excludes expired row
    {
      const query = LIST_QUERY_SCHEMA.parse({ status: "active" });
      const { res, getBody } = makeRes();
      const { next, getError } = makeNext();
      await handlers.listActivationCodes(makeReq({ query: query as unknown as Request["query"] }), res, next);
      assert.equal(getError(), null);
      const body = getBody();
      const items = body.activationCodes as Array<Record<string, unknown>>;
      assert.equal(items.length, 1);
      assert.equal(items[0]!.code, "AC-ACTIVE1");
      assert.equal(items[0]!.status, "active");

      const summary = body.summary as Record<string, unknown>;
      assert.equal(summary.total, 4);
      assert.equal(summary.active, 1);
      assert.equal(summary.redeemed, 1);
      assert.equal(summary.expired, 1);
      assert.equal(summary.revoked, 1);
      assert.equal(summary.totalRedeemedDzd, 2500);
      assert.deepEqual(summary.batches, ["Batch-A", "Batch-B"]);
    }

    // 2. status=expired includes raw 'active' row with expiresAt < now, normalized to status='expired'
    {
      const query = LIST_QUERY_SCHEMA.parse({ status: "expired" });
      const { res, getBody } = makeRes();
      const { next, getError } = makeNext();
      await handlers.listActivationCodes(makeReq({ query: query as unknown as Request["query"] }), res, next);
      assert.equal(getError(), null);
      const body = getBody();
      const items = body.activationCodes as Array<Record<string, unknown>>;
      assert.equal(items.length, 1);
      assert.equal(items[0]!.code, "AC-EXPIRED1");
      assert.equal(items[0]!.status, "expired");
      assert.equal(items[0]!.rawStatus, "active");
    }

    assert.equal(computeEffectiveStatus("active", past, new Date()), "expired");
    assert.equal(computeEffectiveStatus("active", future, new Date()), "active");
  });

  it("redeems whitespace-tolerant code granting exact durationDays (90d) and recording amountDzd on Payment", async () => {
    const paymentsCreated: Array<Record<string, unknown>> = [];
    const notifications: Array<Record<string, unknown>> = [];
    let createdSub: Record<string, unknown> | null = null;

    const codeRow: StoredCode = {
      id: "code-90",
      code: "AC-AABBCCDD112233445566",
      facultyId: FACULTY_ID,
      yearId: YEAR_ID,
      issuedBy: ADMIN_ID,
      redeemedBy: null,
      paymentId: null,
      status: "active",
      durationDays: 90,
      amountDzd: new Prisma.Decimal(1800),
      note: null,
      batchLabel: "WhatsApp",
      expiresAt: null,
      redeemedAt: null,
      createdAt: new Date("2026-12-19T00:00:00.000Z"),
      faculty: { name: "Faculté de Médecine — Sétif", slug: "fac-setif" },
      year: { label: "Year 2" },
      issuer: { fullName: "Admin" },
      redeemer: null,
      payment: null,
    };

    const db = {
      activationCode: {
        findUnique: async ({ where }: { where: { code?: string; id?: string } }) =>
          where.code === codeRow.code ? codeRow : null,
      },
      plan: {
        findFirst: async () => ({ id: PREMIUM_PLAN_ID, name: "premium", priceDzd: new Prisma.Decimal(1000) }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $executeRaw: async () => 0,
          activationCode: {
            updateMany: async ({ where }: { where: Record<string, unknown> }) => {
              if (!matchesWhere(codeRow, where)) return { count: 0 };
              codeRow.status = "redeemed";
              return { count: 1 };
            },
            update: async () => ({}),
          },
          subscription: {
            findMany: async () => [],
            create: async ({ data }: { data: Record<string, unknown> }) => {
              createdSub = {
                ...data,
                id: "sub-new-1",
                plan: { id: PREMIUM_PLAN_ID, name: "premium", priceDzd: new Prisma.Decimal(1000) },
              };
              return createdSub;
            },
            findUniqueOrThrow: async () => createdSub!,
          },
          payment: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              const row = { ...data, id: "pay-new-1", amountDzd: new Prisma.Decimal(data.amountDzd as number) };
              paymentsCreated.push(row);
              return row;
            },
          },
        }),
    } as unknown as PrismaClient;

    const handlers = createActivationCodeHandlers(db, {
      notify: async (n) => {
        notifications.push(n as unknown as Record<string, unknown>);
      },
    });

    const { res, getStatus, getBody } = makeRes();
    const { next, getError } = makeNext();
    await handlers.redeemActivationCode(
      makeReq({
        auth: { userId: STUDENT_ID, tokenVersion: 1, roles: ["student_free"] },
        body: { code: "  ac-aabb ccdd 1122 3344 5566  " },
      }),
      res,
      next
    );

    assert.equal(getError(), null);
    assert.equal(getStatus(), 200);
    const body = getBody();
    assert.equal(body.grantedDays, 90);
    assert.ok(body.currentPeriodEnd instanceof Date);
    const payment = body.payment as Record<string, unknown>;
    assert.equal(payment.amountDzd, 1800);
    assert.equal(paymentsCreated.length, 1);
    assert.equal(notifications.length, 1);
    assert.match(String(notifications[0]!.body), /90 jours/);
  });

  it("revoke-batch revokes ONLY active non-expired codes in the target batch and leaves redeemed/other batches untouched", async () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 86_400_000);

    const rows: StoredCode[] = [
      {
        id: "1",
        code: "AC-1",
        facultyId: FACULTY_ID,
        yearId: YEAR_ID,
        issuedBy: ADMIN_ID,
        redeemedBy: null,
        paymentId: null,
        status: "active",
        durationDays: 30,
        amountDzd: new Prisma.Decimal(1000),
        note: null,
        batchLabel: "Librairie Sétif",
        expiresAt: future,
        redeemedAt: null,
        createdAt: new Date(),
        faculty: { name: "Sétif", slug: "fac-setif" },
        year: { label: "Year 1" },
        issuer: { fullName: "Admin" },
        redeemer: null,
        payment: null,
      },
      {
        id: "2",
        code: "AC-2",
        facultyId: FACULTY_ID,
        yearId: YEAR_ID,
        issuedBy: ADMIN_ID,
        redeemedBy: STUDENT_ID,
        paymentId: "pay-1",
        status: "redeemed",
        durationDays: 30,
        amountDzd: new Prisma.Decimal(1000),
        note: null,
        batchLabel: "Librairie Sétif",
        expiresAt: future,
        redeemedAt: new Date(),
        createdAt: new Date(),
        faculty: { name: "Sétif", slug: "fac-setif" },
        year: { label: "Year 1" },
        issuer: { fullName: "Admin" },
        redeemer: { fullName: "Sara", email: "sara@example.com" },
        payment: null,
      },
      {
        id: "3",
        code: "AC-3",
        facultyId: FACULTY_ID,
        yearId: YEAR_ID,
        issuedBy: ADMIN_ID,
        redeemedBy: null,
        paymentId: null,
        status: "active",
        durationDays: 30,
        amountDzd: new Prisma.Decimal(1000),
        note: null,
        batchLabel: "Librairie Sétif",
        expiresAt: past, // already expired
        redeemedAt: null,
        createdAt: new Date(),
        faculty: { name: "Sétif", slug: "fac-setif" },
        year: { label: "Year 1" },
        issuer: { fullName: "Admin" },
        redeemer: null,
        payment: null,
      },
      {
        id: "4",
        code: "AC-4",
        facultyId: FACULTY_ID,
        yearId: YEAR_ID,
        issuedBy: ADMIN_ID,
        redeemedBy: null,
        paymentId: null,
        status: "active",
        durationDays: 30,
        amountDzd: new Prisma.Decimal(1000),
        note: null,
        batchLabel: "Other Batch",
        expiresAt: null,
        redeemedAt: null,
        createdAt: new Date(),
        faculty: { name: "Sétif", slug: "fac-setif" },
        year: { label: "Year 1" },
        issuer: { fullName: "Admin" },
        redeemer: null,
        payment: null,
      },
    ];

    const db = {
      activationCode: {
        updateMany: async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: { status: string };
        }) => {
          let count = 0;
          for (const row of rows) {
            if (matchesWhere(row, where)) {
              row.status = data.status;
              count += 1;
            }
          }
          return { count };
        },
      },
    } as unknown as PrismaClient;

    const handlers = createActivationCodeHandlers(db);
    const parsed = REVOKE_BATCH_SCHEMA.parse({ batchLabel: "Librairie Sétif" });
    const { res, getStatus, getBody } = makeRes();
    const { next, getError } = makeNext();

    await handlers.revokeActivationCodeBatch(makeReq({ body: parsed }), res, next);

    assert.equal(getError(), null);
    assert.equal(getStatus(), 200);
    assert.deepEqual(getBody(), { batchLabel: "Librairie Sétif", revokedCount: 1 });
    assert.equal(rows[0]!.status, "revoked"); // active non-expired in target batch -> revoked
    assert.equal(rows[1]!.status, "redeemed"); // redeemed -> untouched
    assert.equal(rows[2]!.status, "active"); // expired -> untouched
    assert.equal(rows[3]!.status, "active"); // other batch -> untouched
  });
});
