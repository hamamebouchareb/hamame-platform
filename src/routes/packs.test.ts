import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { createPackOrder, quotePack, shouldHideEmptyPack } from "./packs.routes";
import { prisma } from "../lib/prisma";
import { ApiError } from "../lib/errors";
import { invalidatePricingSettingsCache } from "../lib/pack-pricing";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const FACULTY_ID = "22222222-2222-4222-8222-222222222222";
const YEAR_ID = "33333333-3333-4333-8333-333333333333";

// Minimal valid 1x1 PNG encoded as base64 (passes sniffReceiptMime)
const TINY_PNG_BASE64 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function makeReq(overrides: Partial<Request> = {}): Request {
  return {
    body: {},
    params: {},
    query: {},
    auth: { userId: USER_ID, tokenVersion: 1, roles: ["student_free"] },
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
    getBody: () => body,
  };
}

function makeNext() {
  let capturedError: unknown = null;
  const next: NextFunction = (err?: unknown) => {
    if (err) capturedError = err;
  };
  return {
    next,
    getError: () => capturedError,
  };
}

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const prev = new Map<string, string | undefined>();
  for (const key of Object.keys(vars)) {
    prev.set(key, process.env[key]);
    const nextVal = vars[key];
    if (nextVal === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = nextVal;
    }
  }
  return fn().finally(() => {
    for (const [key, val] of prev.entries()) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  });
}

async function withPrismaStubs(
  stubs: Record<string, Record<string, unknown>>,
  fn: () => Promise<void>
): Promise<void> {
  const target = prisma as unknown as Record<string, unknown>;
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const [model, stub] of Object.entries(stubs)) {
    prevDescriptors.set(model, Object.getOwnPropertyDescriptor(target, model));
    Object.defineProperty(target, model, {
      value: stub,
      configurable: true,
      writable: true,
    });
  }
  try {
    await fn();
  } finally {
    for (const [model, desc] of prevDescriptors.entries()) {
      if (desc) {
        Object.defineProperty(target, model, desc);
      } else {
        delete target[model];
      }
    }
  }
}

test("quotePack rejects residanat-national with 400 RESIDANAT_FACULTY_REQUIRED", async () => {
  const req = makeReq({
    params: { packKey: "residanat-national" },
    body: { duration: "1m" },
  });
  const { res } = makeRes();
  const { next, getError } = makeNext();

  await quotePack(req, res, next);

  const err = getError();
  assert.ok(err instanceof ApiError);
  assert.equal(err.statusCode, 400);
  assert.equal(err.code, "RESIDANAT_FACULTY_REQUIRED");
  assert.match(err.message, /faculté/i);
});

test("createPackOrder rejects residanat-national with 400 RESIDANAT_FACULTY_REQUIRED", async () => {
  const req = makeReq({
    params: { packKey: "residanat-national" },
    body: { duration: "1m", paymentMethod: "baridimob" },
  });
  const { res } = makeRes();
  const { next, getError } = makeNext();

  await createPackOrder(req, res, next);

  const err = getError();
  assert.ok(err instanceof ApiError);
  assert.equal(err.statusCode, 400);
  assert.equal(err.code, "RESIDANAT_FACULTY_REQUIRED");
  assert.match(err.message, /faculté/i);
});

test("createPackOrder rejects baridimob/ccp without receiptBase64 when receipt storage is configured (400 RECEIPT_REQUIRED)", async () => {
  invalidatePricingSettingsCache();
  await withPrismaStubs(
    {
      faculty: {
        findFirst: async () => ({
          id: FACULTY_ID,
          slug: "fac-alger",
          name: "Faculté de Médecine d'Alger",
        }),
      },
      year: {
        findMany: async () => [{ id: YEAR_ID, label: "Résidanat" }],
      },
      packConfig: {
        findMany: async () => [],
      },
      pricingSettings: {
        findUnique: async () => null,
      },
    },
    () =>
      withEnv(
        {
          WALLET_RIP: "00799999001234567890",
          WALLET_CCP_ACCOUNT: "12345678",
          SUPABASE_URL: "https://example.supabase.co",
          SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
        },
        async () => {
          for (const paymentMethod of ["baridimob", "ccp"] as const) {
            const req = makeReq({
              params: { packKey: "residanat-fac-alger" },
              body: { duration: "1m", paymentMethod },
            });
            const { res } = makeRes();
            const { next, getError } = makeNext();

            await createPackOrder(req, res, next);

            const err = getError();
            assert.ok(err instanceof ApiError, `Expected ApiError for ${paymentMethod}`);
            assert.equal(err.statusCode, 400);
            assert.equal(err.code, "RECEIPT_REQUIRED");
          }
        }
      )
  );
});

test("createPackOrder rejects duplicate pending baridimob/ccp order for same pack and faculty (409 PENDING_ORDER_EXISTS)", async () => {
  invalidatePricingSettingsCache();
  await withPrismaStubs(
    {
      faculty: {
        findFirst: async () => ({
          id: FACULTY_ID,
          slug: "fac-alger",
          name: "Faculté de Médecine d'Alger",
        }),
      },
      year: {
        findMany: async () => [{ id: YEAR_ID, label: "Résidanat" }],
      },
      packConfig: {
        findMany: async () => [],
      },
      pricingSettings: {
        findUnique: async () => null,
      },
      packOrder: {
        findFirst: async () => ({
          id: "44444444-4444-4444-8444-444444444444",
        }),
      },
    },
    () =>
      withEnv(
        {
          WALLET_RIP: "00799999001234567890",
          SUPABASE_URL: "https://example.supabase.co",
          SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
        },
        async () => {
          const req = makeReq({
            params: { packKey: "residanat-fac-alger" },
            body: {
              duration: "1m",
              paymentMethod: "baridimob",
              receiptBase64: TINY_PNG_BASE64,
            },
          });
          const { res } = makeRes();
          const { next, getError } = makeNext();

          await createPackOrder(req, res, next);

          const err = getError();
          assert.ok(err instanceof ApiError);
          assert.equal(err.statusCode, 409);
          assert.equal(err.code, "PENDING_ORDER_EXISTS");
        }
      )
  );
});

test("shouldHideEmptyPack hides 0-QCM unowned packs, keeps >=1-QCM packs, and never hides owned packs", () => {
  assert.equal(shouldHideEmptyPack(0, false), true);
  assert.equal(shouldHideEmptyPack(-1, false), true);
  assert.equal(shouldHideEmptyPack(0, true), false);
  assert.equal(shouldHideEmptyPack(1, false), false);
  assert.equal(shouldHideEmptyPack(1, true), false);
  assert.equal(shouldHideEmptyPack(4030, false), false);
});
