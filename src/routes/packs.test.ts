import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { createPackOrder, getPackDetail, invalidatePacksCaches, listPacks, quotePack, shouldHideEmptyPack } from "./packs.routes";
import {
  bulkUpsertAdminPackConfigs,
  setFacultyRolloutStatus,
  updateAdminPricingSettings,
} from "./admin.routes";
import { prisma } from "../lib/prisma";
import { ApiError } from "../lib/errors";
import { invalidatePricingSettingsCache, loadPricingSettings } from "../lib/pack-pricing";
import { invalidatePackConfigCache, SLUG_TO_SITTING_FACULTY } from "../lib/pack-scope";
import { getOrLoadCached } from "../lib/response-cache";
import { warmPublicStatsCache } from "./public.routes";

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

test("partial-free Externat Year 1 (10/11 Free, Alger Premium 500/1200/2500 DA) syncs across admin bulk update, catalog, detail, quote, and orders", async () => {
  invalidatePackConfigCache();
  invalidatePacksCaches();
  invalidatePricingSettingsCache();

  const allFaculties = Object.entries(SLUG_TO_SITTING_FACULTY).map(([slug, shortName], idx) => ({
    id: `22222222-2222-4222-8222-${String(idx + 1).padStart(12, "0")}`,
    slug,
    name: `Faculté de Médecine de ${shortName}`,
  }));

  type StoredPackConfig = {
    configKey: string;
    accessMode: string;
    price1MonthDzd: number | null;
    price3MonthsDzd: number | null;
    price1YearDzd: number | null;
  };
  // Start with all 11 faculties Free for externat-y1 to prove admin bulk update invalidates caches immediately.
  const store = new Map<string, StoredPackConfig>([
    [
      "externat-y1",
      {
        configKey: "externat-y1",
        accessMode: "free",
        price1MonthDzd: null,
        price3MonthsDzd: null,
        price1YearDzd: null,
      },
    ],
  ]);

  let createdOrderPayload: Record<string, unknown> | null = null;

  const packOrderStub = {
    count: async () => 0,
    findFirst: async () => null,
    create: async (args: { data: Record<string, unknown> }) => {
      createdOrderPayload = args.data;
      return {
        id: "55555555-5555-4555-8555-555555555555",
        status: "pending",
        createdAt: new Date("2026-12-27T00:00:00Z"),
        ...args.data,
      };
    },
  };

  const txStub = {
    $executeRaw: async () => 0,
    packOrder: packOrderStub,
    packConfig: {
      upsert: async (args: {
        where: { configKey: string };
        create: StoredPackConfig;
        update: Partial<StoredPackConfig>;
      }) => {
        const existing = store.get(args.where.configKey);
        const next: StoredPackConfig = existing
          ? {
              ...existing,
              accessMode: args.update.accessMode ?? existing.accessMode,
              price1MonthDzd:
                args.update.price1MonthDzd !== undefined
                  ? args.update.price1MonthDzd
                  : existing.price1MonthDzd,
              price3MonthsDzd:
                args.update.price3MonthsDzd !== undefined
                  ? args.update.price3MonthsDzd
                  : existing.price3MonthsDzd,
              price1YearDzd:
                args.update.price1YearDzd !== undefined
                  ? args.update.price1YearDzd
                  : existing.price1YearDzd,
            }
          : {
              configKey: args.create.configKey,
              accessMode: args.create.accessMode,
              price1MonthDzd: args.create.price1MonthDzd ?? null,
              price3MonthsDzd: args.create.price3MonthsDzd ?? null,
              price1YearDzd: args.create.price1YearDzd ?? null,
            };
        store.set(next.configKey, next);
        return next;
      },
      updateMany: async (args: {
        where: { configKey: { startsWith: string; notIn?: string[] } };
        data: { accessMode: string };
      }) => {
        let count = 0;
        const excluded = new Set(args.where.configKey.notIn ?? []);
        for (const [key, row] of store.entries()) {
          if (key.startsWith(args.where.configKey.startsWith) && !excluded.has(key)) {
            row.accessMode = args.data.accessMode;
            count += 1;
          }
        }
        return { count };
      },
    },
  };

  await withPrismaStubs(
    {
      $transaction: (async (fn: (tx: typeof txStub) => Promise<unknown>) => fn(txStub)) as unknown as Record<
        string,
        unknown
      >,
      $queryRaw: (async (sqlObj: { strings?: readonly string[] }) => {
        const sqlText = Array.isArray(sqlObj?.strings) ? sqlObj.strings.join(" ") : "";
        if (sqlText.includes("externat_year")) {
          return [
            {
              bucket: "externat_year",
              k1: "Year 1",
              k2: null,
              k3: null,
              total: 1200,
              qcs: 800,
              qcm: 400,
              qroc: 0,
              module_count: 6,
              min_exam_year: 2018,
              max_exam_year: 2025,
              exam_year_count: 8,
            },
            ...allFaculties.map((f) => ({
              bucket: "switcher_ext",
              k1: SLUG_TO_SITTING_FACULTY[f.slug],
              k2: null,
              k3: null,
              total: 1200,
              qcs: 0,
              qcm: 0,
              qroc: 0,
              module_count: 0,
              min_exam_year: null,
              max_exam_year: null,
              exam_year_count: 0,
            })),
          ];
        }
        return [{ kind: "total", k1: null, k2: null, y: null, cnt: 1200 }];
      }) as unknown as Record<string, unknown>,
      faculty: {
        findMany: async () => allFaculties,
        findFirst: async (args: { where: { slug?: string } }) =>
          allFaculties.find((f) => f.slug === args.where.slug) ?? null,
      },
      year: {
        findMany: async () => [{ id: YEAR_ID, label: "Year 1" }],
      },
      packConfig: {
        findMany: async () => Array.from(store.values()),
      },
      pricingSettings: {
        findUnique: async () => null,
      },
      packOrder: packOrderStub,
      user: {
        findUnique: async () => ({ email: "student@example.com", fullName: "Test Student" }),
        findMany: async () => [],
      },
    },
    () =>
      withEnv(
        {
          WALLET_RIP: "00799999001234567890",
          SUPABASE_URL: undefined,
          SUPABASE_SERVICE_ROLE_KEY: undefined,
          R2_ACCOUNT_ID: undefined,
          R2_ACCESS_KEY_ID: undefined,
          R2_SECRET_ACCESS_KEY: undefined,
          R2_RECEIPTS_BUCKET: undefined,
        },
        async () => {
          // 0. Prime caches while all 11 faculties are Free.
          {
            const req = makeReq({
              auth: undefined,
              params: { packKey: "externat-y1" },
              query: { tab: "annales", faculty: "fac-alger" },
            });
            const { res, getStatus, getBody } = makeRes();
            const { next, getError } = makeNext();
            await getPackDetail(req, res, next);
            assert.equal(getError(), null);
            assert.equal(getStatus(), 200);
            const body = getBody() as { pack: { isFree: boolean; accessMode: string } };
            assert.equal(body.pack.isFree, true);
            assert.equal(body.pack.accessMode, "free");
          }

          // 1. Admin bulk update: externat-y1 Free (10/11 faculties) + Alger Premium (500/1200/2500 DA).
          {
            const req = makeReq({
              auth: { userId: USER_ID, tokenVersion: 1, roles: ["super_admin"] },
              body: {
                items: [
                  {
                    configKey: "externat-y1",
                    accessMode: "free",
                    cascadeToChildren: true,
                  },
                  {
                    configKey: "externat-y1:fac-alger",
                    accessMode: "premium",
                    price1MonthDzd: 500,
                    price3MonthsDzd: 1200,
                    price1YearDzd: 2500,
                  },
                ],
              },
            });
            const { res, getStatus } = makeRes();
            const { next, getError } = makeNext();
            await bulkUpsertAdminPackConfigs(req, res, next);
            assert.equal(getError(), null);
            assert.equal(getStatus(), 200);
          }

          // 2. GET /api/packs?faculty=fac-alger -> immediately reflects Alger Premium 500/1200/2500 DA.
          {
            const req = makeReq({
              auth: undefined,
              query: { faculty: "fac-alger" },
            });
            const { res, getStatus, getBody } = makeRes();
            const { next, getError } = makeNext();
            await listPacks(req, res, next);
            assert.equal(getError(), null);
            assert.equal(getStatus(), 200);
            const body = getBody() as {
              packs: Array<{
                packKey: string;
                isFree: boolean;
                isPartialFree: boolean;
                accessMode: string;
                pricing: {
                  durations: Record<"1m" | "3m" | "1y", { originalDzd: number; finalDzd: number }>;
                };
              }>;
            };
            const y1 = body.packs.find((p) => p.packKey === "externat-y1");
            assert.ok(y1, "Expected externat-y1 in catalog");
            assert.equal(y1.isFree, false);
            assert.equal(y1.isPartialFree, false);
            assert.equal(y1.accessMode, "premium");
            assert.equal(y1.pricing.durations["1m"].finalDzd, 500);
            assert.equal(y1.pricing.durations["3m"].finalDzd, 1200);
            assert.equal(y1.pricing.durations["1y"].finalDzd, 2500);
          }

          // 3. GET /api/packs/externat-y1?faculty=fac-alger -> isFree: false & pricing 500/1200/2500 DA.
          {
            const req = makeReq({
              auth: undefined,
              params: { packKey: "externat-y1" },
              query: { tab: "annales", faculty: "fac-alger" },
            });
            const { res, getStatus, getBody } = makeRes();
            const { next, getError } = makeNext();
            await getPackDetail(req, res, next);
            assert.equal(getError(), null);
            assert.equal(getStatus(), 200);
            const body = getBody() as {
              pack: {
                isFree: boolean;
                isPartialFree: boolean;
                accessMode: string;
                pricing: {
                  durations: Record<"1m" | "3m" | "1y", { originalDzd: number; finalDzd: number }>;
                };
              };
            };
            assert.equal(body.pack.isFree, false);
            assert.equal(body.pack.isPartialFree, false);
            assert.equal(body.pack.accessMode, "premium");
            assert.equal(body.pack.pricing.durations["1m"].finalDzd, 500);
            assert.equal(body.pack.pricing.durations["3m"].finalDzd, 1200);
            assert.equal(body.pack.pricing.durations["1y"].finalDzd, 2500);
          }

          // 4. GET /api/packs/externat-y1 (no faculty) -> isFree: false & isPartialFree: true (10/11).
          {
            const req = makeReq({
              auth: undefined,
              params: { packKey: "externat-y1" },
              query: { tab: "annales" },
            });
            const { res, getStatus, getBody } = makeRes();
            const { next, getError } = makeNext();
            await getPackDetail(req, res, next);
            assert.equal(getError(), null);
            assert.equal(getStatus(), 200);
            const body = getBody() as {
              pack: {
                isFree: boolean;
                isPartialFree: boolean;
                accessMode: string;
                freeFacultyCount: number;
                totalFacultyCount: number;
              };
            };
            assert.equal(body.pack.isFree, false);
            assert.equal(body.pack.isPartialFree, true);
            assert.equal(body.pack.accessMode, "premium");
            assert.equal(body.pack.freeFacultyCount, 10);
            assert.equal(body.pack.totalFacultyCount, 11);
          }

          // 5. POST /api/packs/externat-y1/quote with facultySlug="fac-alger" -> isFree: false & 500 DA.
          {
            const req = makeReq({
              params: { packKey: "externat-y1" },
              body: { duration: "1m", facultySlug: "fac-alger" },
            });
            const { res, getStatus, getBody } = makeRes();
            const { next, getError } = makeNext();
            await quotePack(req, res, next);
            assert.equal(getError(), null);
            assert.equal(getStatus(), 200);
            const body = getBody() as { quote: { isFree: boolean; finalPriceDzd: number } };
            assert.equal(body.quote.isFree, false);
            assert.equal(body.quote.finalPriceDzd, 500);
          }

          // 6. POST /api/packs/externat-y1/quote with facultySlug="fac-setif" -> isFree: true & 0 DA.
          {
            const req = makeReq({
              params: { packKey: "externat-y1" },
              body: { duration: "1m", facultySlug: "fac-setif" },
            });
            const { res, getStatus, getBody } = makeRes();
            const { next, getError } = makeNext();
            await quotePack(req, res, next);
            assert.equal(getError(), null);
            assert.equal(getStatus(), 200);
            const body = getBody() as { quote: { isFree: boolean; finalPriceDzd: number } };
            assert.equal(body.quote.isFree, true);
            assert.equal(body.quote.finalPriceDzd, 0);
          }

          // 7. POST /api/packs/externat-y1/orders with facultySlug="fac-alger" -> succeeds (201, 500 DA).
          {
            const req = makeReq({
              params: { packKey: "externat-y1" },
              body: { duration: "1m", facultySlug: "fac-alger", paymentMethod: "baridimob" },
            });
            const { res, getStatus, getBody } = makeRes();
            const { next, getError } = makeNext();
            await createPackOrder(req, res, next);
            assert.equal(getError(), null);
            assert.equal(getStatus(), 201);
            const body = getBody() as { order: { finalPriceDzd: number; packSlug: string } };
            assert.equal(body.order.finalPriceDzd, 500);
            assert.equal(body.order.packSlug, "externat-y1");
            assert.ok(createdOrderPayload, "Expected packOrder.create to be called");
          }
        }
      )
  );
});

test("setFacultyRolloutStatus returns 404 for unknown faculty and invalidates packs + public stats caches on update", async () => {
  let publicStatsLoads = 0;
  let packsCacheLoads = 0;

  await withPrismaStubs(
    {
      faculty: {
        findUnique: async (args: { where: { id: string } }) =>
          args.where.id === FACULTY_ID
            ? { id: FACULTY_ID, slug: "fac-alger", name: "Faculté de Médecine d'Alger", rolloutStatus: "beta" }
            : null,
        update: async (args: { where: { id: string }; data: { rolloutStatus: string } }) => ({
          id: args.where.id,
          slug: "fac-alger",
          name: "Faculté de Médecine d'Alger",
          rolloutStatus: args.data.rolloutStatus,
        }),
        findMany: async () => [
          { id: FACULTY_ID, slug: "fac-alger", name: "Faculté de Médecine d'Alger" },
        ],
        count: async () => 1,
      },
      packConfig: {
        findMany: async () => [],
      },
      $queryRaw: (async () => {
        publicStatsLoads += 1;
        return [
          {
            total_questions: 100,
            externat_questions: 80,
            residanat_questions: 20,
            annales_questions: 20,
            explained_questions: 99,
            total_modules: 10,
            total_faculties: 1,
          },
        ];
      }) as unknown as Record<string, unknown>,
    },
    async () => {
      // 1. Unknown faculty ID -> 404 FACULTY_NOT_FOUND
      {
        const req = makeReq({
          auth: { userId: USER_ID, tokenVersion: 1, roles: ["super_admin"] },
          params: { id: "99999999-9999-4999-8999-999999999999" },
          body: { rolloutStatus: "live" },
        });
        const { res } = makeRes();
        const { next, getError } = makeNext();
        await setFacultyRolloutStatus(req, res, next);
        const err = getError();
        assert.ok(err instanceof ApiError);
        assert.equal(err.statusCode, 404);
        assert.equal(err.code, "FACULTY_NOT_FOUND");
      }

      // 2. Prime both packs response cache and public stats cache
      await getOrLoadCached("counts:packs:rollout-test", 60_000, async () => {
        packsCacheLoads += 1;
        return "v1";
      });
      warmPublicStatsCache();
      await new Promise((r) => setTimeout(r, 20));
      const initialPublicLoads = publicStatsLoads;
      assert.equal(packsCacheLoads, 1);
      assert.ok(initialPublicLoads >= 1, "Expected public stats cache to be primed");

      // 3. Flip rollout status -> must invalidate BOTH packs cache and public stats cache
      {
        const req = makeReq({
          auth: { userId: USER_ID, tokenVersion: 1, roles: ["super_admin"] },
          params: { id: FACULTY_ID },
          body: { rolloutStatus: "live" },
        });
        const { res, getStatus, getBody } = makeRes();
        const { next, getError } = makeNext();
        await setFacultyRolloutStatus(req, res, next);
        assert.equal(getError(), null);
        assert.equal(getStatus(), 200);
        const body = getBody() as { faculty: { rolloutStatus: string } };
        assert.equal(body.faculty.rolloutStatus, "live");
      }

      // Verify packs cache was invalidated (loader runs again)
      await getOrLoadCached("counts:packs:rollout-test", 60_000, async () => {
        packsCacheLoads += 1;
        return "v2";
      });
      assert.equal(packsCacheLoads, 2);

      // Verify public stats cache was invalidated (warm triggers a fresh DB load)
      warmPublicStatsCache();
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(
        publicStatsLoads > initialPublicLoads,
        "Expected public stats cache to reload after rolloutStatus update"
      );
    }
  );
});

test("updateAdminPricingSettings invalidates both pricing-settings and packs caches", async () => {
  invalidatePricingSettingsCache();
  let storedDiscount = 20;
  let packsCacheLoads = 0;

  await withPrismaStubs(
    {
      pricingSettings: {
        findUnique: async () => ({
          id: "default",
          groupEnabled: true,
          groupMinSize: 4,
          groupDiscountPercent: storedDiscount,
          referralEnabled: true,
          referralDiscountPercent: 10,
          referralRewardDays: 15,
          referralRewardAiCredits: 20,
        }),
        upsert: async (args: { update: { groupDiscountPercent?: number } }) => {
          if (typeof args.update.groupDiscountPercent === "number") {
            storedDiscount = args.update.groupDiscountPercent;
          }
          return {
            id: "default",
            groupEnabled: true,
            groupMinSize: 4,
            groupDiscountPercent: storedDiscount,
            referralEnabled: true,
            referralDiscountPercent: 10,
            referralRewardDays: 15,
            referralRewardAiCredits: 20,
          };
        },
      },
    },
    async () => {
      // Prime pricing settings cache and packs response cache
      const before = await loadPricingSettings(prisma);
      assert.equal(before.groupDiscountPercent, 20);
      await getOrLoadCached("counts:packs:pricing-settings-test", 60_000, async () => {
        packsCacheLoads += 1;
        return "v1";
      });
      assert.equal(packsCacheLoads, 1);

      // Update pricing settings via admin handler
      const req = makeReq({
        auth: { userId: USER_ID, tokenVersion: 1, roles: ["super_admin"] },
        body: { groupDiscountPercent: 25 },
      });
      const { res, getStatus } = makeRes();
      const { next, getError } = makeNext();
      await updateAdminPricingSettings(req, res, next);
      assert.equal(getError(), null);
      assert.equal(getStatus(), 200);

      // Verify pricing settings cache immediately reflects 25%
      const after = await loadPricingSettings(prisma);
      assert.equal(after.groupDiscountPercent, 25);

      // Verify packs cache was invalidated
      await getOrLoadCached("counts:packs:pricing-settings-test", 60_000, async () => {
        packsCacheLoads += 1;
        return "v2";
      });
      assert.equal(packsCacheLoads, 2);
    }
  );
});
