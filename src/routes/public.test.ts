import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { invalidatePackConfigCache } from "../lib/pack-scope";
import {
  getLandingSummaryHandler,
  invalidatePublicStatsCache,
  type LandingSummaryResponse,
} from "./public.routes";

function makeRes() {
  let statusCode = 0;
  let body: unknown = undefined;
  const headers: Record<string, string> = {};
  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
      return res;
    },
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
    getHeaders: () => headers,
  };
}

async function withPrismaStubs(
  stubs: Record<string, unknown>,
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
      if (desc) Object.defineProperty(target, model, desc);
      else delete target[model];
    }
  }
}

describe("GET /api/public/landing-summary", () => {
  it("returns live stats, packs, DB limits, and caches for 5 minutes", async () => {
    invalidatePublicStatsCache();
    invalidatePackConfigCache();

    let queryRawCalls = 0;
    await withPrismaStubs(
      {
        $queryRaw: async () => {
          queryRawCalls += 1;
          return [
            {
              total_questions: 254533,
              total_qroc: 7053,
              externat_questions: 220100,
              residanat_questions: 34433,
              annales_questions: 34433,
              explained_questions: 251987,
              total_modules: 89,
            },
          ];
        },
        faculty: {
          count: async () => 11,
        },
        packConfig: {
          findMany: async () => [
            { configKey: "annales-national", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
            { configKey: "externat-y1", accessMode: "premium", price1MonthDzd: 500, price3MonthsDzd: 1200, price1YearDzd: 2500 },
            { configKey: "residanat-fac-alger", accessMode: "premium", price1MonthDzd: 700, price3MonthsDzd: 1800, price1YearDzd: 4000 },
          ],
        },
        plan: {
          findMany: async () => [
            {
              name: "free",
              priceDzd: 0,
              features: { dailyQuestionLimit: 25, aiCredits: { dailyAllowance: 5, monthlyAllowance: 150 } },
            },
            {
              name: "premium_monthly",
              priceDzd: 500,
              features: { aiCredits: { dailyAllowance: 35, monthlyAllowance: 1050 } },
            },
          ],
        },
      },
      async () => {
        const first = makeRes();
        const next: NextFunction = (err?: unknown) => {
          if (err) throw err;
        };
        await getLandingSummaryHandler({} as Request, first.res, next);

        assert.equal(first.getStatus(), 200);
        const data = first.getBody() as LandingSummaryResponse;
        assert.equal(data.stats.totalQuestions, 254533);
        assert.equal(data.stats.totalQroc, 7053);
        assert.equal(data.stats.totalFaculties, 11);
        assert.equal(data.limits.freeDailyAiCredits, 5);
        assert.equal(data.limits.paidDailyAiCredits, 35);
        assert.equal(data.limits.freeDailyQcmLimit, null);
        assert.equal(data.limits.paidDailyQcmLimit, null);
        assert.equal(data.freeModeActive, false);
        assert.ok(
          data.packs.some(
            (p) => p.slug === "externat-y1" && p.priceDzd === 500 && p.originalPriceDzd === null && !p.isFree
          )
        );
        assert.ok(
          data.packs.some(
            (p) => p.slug === "annales-national" && p.priceDzd === 0 && p.originalPriceDzd === null && p.isFree
          )
        );

        // Second call hits 5-minute in-memory cache (no additional DB query)
        const second = makeRes();
        await getLandingSummaryHandler({} as Request, second.res, next);
        assert.equal(second.getStatus(), 200);
        assert.equal(queryRawCalls, 1);
      }
    );
  });

  it("sets freeModeActive = true when all public packs are free", async () => {
    invalidatePublicStatsCache();
    invalidatePackConfigCache();

    await withPrismaStubs(
      {
        $queryRaw: async () => [
          {
            total_questions: 254533,
            total_qroc: 7053,
            externat_questions: 220100,
            residanat_questions: 34433,
            annales_questions: 34433,
            explained_questions: 251987,
            total_modules: 89,
          },
        ],
        faculty: { count: async () => 11 },
        packConfig: {
          findMany: async () => [
            { configKey: "annales-national", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
            { configKey: "externat-y1", accessMode: "free", price1MonthDzd: 650, price3MonthsDzd: 1500, price1YearDzd: 3000 },
            { configKey: "externat-y2", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
            { configKey: "externat-y3", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
            { configKey: "externat-y4", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
            { configKey: "externat-y5", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
            { configKey: "externat-y6", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
            { configKey: "residanat-fac-alger", accessMode: "free", price1MonthDzd: 900, price3MonthsDzd: 2100, price1YearDzd: 4200 },
          ],
        },
        plan: {
          findMany: async () => [
            { name: "free", priceDzd: 0, features: { dailyQuestionLimit: 0, aiCredits: { dailyAllowance: 10, monthlyAllowance: 300 } } },
          ],
        },
      },
      async () => {
        const resObj = makeRes();
        await getLandingSummaryHandler({} as Request, resObj.res, (err) => {
          if (err) throw err;
        });
        assert.equal(resObj.getStatus(), 200);
        const data = resObj.getBody() as LandingSummaryResponse;
        assert.equal(data.freeModeActive, true);
        assert.equal(data.limits.freeDailyQcmLimit, null);
        assert.equal(data.limits.freeDailyAiCredits, 10);
        // Annales is permanently free: originalPriceDzd must stay null
        const annales = data.packs.find((p) => p.slug === "annales-national");
        assert.ok(annales);
        assert.equal(annales.isFree, true);
        assert.equal(annales.priceDzd, 0);
        assert.equal(annales.originalPriceDzd, null);
        // Externat & Résidanat in temporary free mode expose configured base price (or default > 0)
        const ext1 = data.packs.find((p) => p.slug === "externat-y1");
        assert.ok(ext1);
        assert.equal(ext1.isFree, true);
        assert.equal(ext1.priceDzd, 0);
        assert.equal(ext1.originalPriceDzd, 650);
        const ext4 = data.packs.find((p) => p.slug === "externat-y4");
        assert.ok(ext4);
        assert.equal(ext4.isFree, true);
        assert.equal(ext4.priceDzd, 0);
        assert.equal(ext4.originalPriceDzd, 500);
        const resAlger = data.packs.find((p) => p.slug === "residanat-fac-alger");
        assert.ok(resAlger);
        assert.equal(resAlger.isFree, true);
        assert.equal(resAlger.priceDzd, 0);
        assert.equal(resAlger.originalPriceDzd, 900);
      }
    );
  });

  it("treats freeDailyQcmLimit as unlimited (null) when dailyQuestionLimit is not explicitly set", async () => {
    invalidatePublicStatsCache();
    invalidatePackConfigCache();

    await withPrismaStubs(
      {
        $queryRaw: async () => [
          {
            total_questions: 254533,
            total_qroc: 7053,
            externat_questions: 220100,
            residanat_questions: 34433,
            annales_questions: 34433,
            explained_questions: 251987,
            total_modules: 89,
          },
        ],
        faculty: { count: async () => 11 },
        packConfig: {
          findMany: async () => [
            { configKey: "annales-national", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
            { configKey: "externat-y1", accessMode: "premium", price1MonthDzd: 600, price3MonthsDzd: 1500, price1YearDzd: 3000 },
          ],
        },
        plan: {
          findMany: async () => [
            { name: "free", priceDzd: 0, features: { aiCredits: { dailyAllowance: 7, monthlyAllowance: 210 } } },
            { name: "premium", priceDzd: 600, features: { aiCredits: { dailyAllowance: 40, monthlyAllowance: 1200 } } },
          ],
        },
      },
      async () => {
        const resObj = makeRes();
        await getLandingSummaryHandler({} as Request, resObj.res, (err) => {
          if (err) throw err;
        });
        assert.equal(resObj.getStatus(), 200);
        const data = resObj.getBody() as LandingSummaryResponse;
        assert.equal(data.limits.freeDailyQcmLimit, null);
        assert.equal(data.limits.freeDailyAiCredits, 7);
        assert.equal(data.limits.paidDailyAiCredits, 40);
        assert.equal(data.freeModeActive, false);
        assert.ok(data.packs.some((p) => p.slug === "annales-national" && p.isFree && p.priceDzd === 0));
      }
    );
  });

  it("sets public SWR Cache-Control header for anonymous requests and omits it when authorized", async () => {
    invalidatePublicStatsCache();
    invalidatePackConfigCache();

    await withPrismaStubs(
      {
        $queryRaw: async () => [
          {
            total_questions: 254533,
            total_qroc: 7053,
            externat_questions: 220100,
            residanat_questions: 34433,
            annales_questions: 34433,
            explained_questions: 251987,
            total_modules: 89,
          },
        ],
        faculty: { count: async () => 11 },
        packConfig: { findMany: async () => [] },
        plan: { findMany: async () => [] },
      },
      async () => {
        const anonRes = makeRes();
        await getLandingSummaryHandler({ headers: {} } as Request, anonRes.res, (err) => {
          if (err) throw err;
        });
        assert.equal(anonRes.getStatus(), 200);
        assert.equal(
          anonRes.getHeaders()["cache-control"],
          "public, max-age=60, stale-while-revalidate=300"
        );

        const authRes = makeRes();
        await getLandingSummaryHandler(
          { headers: { authorization: "Bearer test-token" } } as Request,
          authRes.res,
          (err) => {
            if (err) throw err;
          }
        );
        assert.equal(authRes.getStatus(), 200);
        assert.equal(authRes.getHeaders()["cache-control"], undefined);
      }
    );
  });
});
