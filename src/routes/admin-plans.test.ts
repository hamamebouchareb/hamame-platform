import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { syncPlanFeaturesDescription, updatePlan } from "./admin.routes";
import { prisma } from "../lib/prisma";

function makeReq(overrides: Partial<Request> = {}): Request {
  return {
    body: {},
    params: {},
    query: {},
    auth: { userId: "11111111-1111-4111-8111-111111111111", tokenVersion: 1, roles: ["admin"] },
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

async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const prev = new Map<string, string | undefined>();
  for (const key of Object.keys(vars)) {
    prev.set(key, process.env[key]);
    const next = vars[key];
    if (next === undefined) delete process.env[key];
    else process.env[key] = next;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of prev.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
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
      if (desc) {
        Object.defineProperty(target, model, desc);
      } else {
        delete target[model];
      }
    }
  }
}

describe("PUT /api/admin/plans — syncs features.description with daily AI allowance", () => {
  it("syncs description for free and premium plans when aiCredits.dailyAllowance changes", () => {
    const freeMerged = syncPlanFeaturesDescription(
      {
        description: "20 questions par jour, 5 crédits IA par jour, statistiques de base",
        dailyQuestionLimit: 20,
        aiCredits: { dailyAllowance: 5, monthlyAllowance: 150 },
      },
      { aiCredits: { dailyAllowance: 20, monthlyAllowance: 600 } }
    );
    assert.equal(freeMerged.description, "20 questions par jour, 20 crédits IA par jour, statistiques de base");

    const premMerged = syncPlanFeaturesDescription(
      {
        description: "Toutes les questions et ressources de votre année, 30 crédits IA par jour",
        aiCredits: { dailyAllowance: 30, monthlyAllowance: 900 },
      },
      { aiCredits: { dailyAllowance: 80, monthlyAllowance: 2400 } }
    );
    assert.equal(premMerged.description, "Toutes les questions et ressources de votre année, 80 crédits IA par jour");

    const explicitOverride = syncPlanFeaturesDescription(
      {
        description: "5 crédits IA par jour",
      },
      {
        aiCredits: { dailyAllowance: 25, monthlyAllowance: 750 },
        description: "Custom admin description",
      }
    );
    assert.equal(explicitOverride.description, "Custom admin description");
  });

  it("persists synced features.description through updatePlan handler with stubbed Prisma", async () => {
    await withEnv(
      {
        DATABASE_URL: undefined,
        GEMINI_API_KEY: undefined,
        ANTHROPIC_API_KEY: undefined,
      },
      async () => {
        let capturedUpdateFeatures: Record<string, unknown> | undefined;
        await withPrismaStubs(
          {
            plan: {
              findUnique: async () => ({
                id: "00000000-0000-0000-0000-000000000110",
                name: "premium",
                priceDzd: { toNumber: () => 1500 },
                billingPeriod: "monthly",
                isActive: true,
                features: {
                  description: "Toutes les questions et ressources de votre année, 30 crédits IA par jour",
                  aiCredits: { dailyAllowance: 30, monthlyAllowance: 900 },
                },
              }),
              update: async (args: { data: { features?: Record<string, unknown> } }) => {
                capturedUpdateFeatures = args.data.features;
                return {
                  id: "00000000-0000-0000-0000-000000000110",
                  name: "premium",
                  priceDzd: { toNumber: () => 1500 },
                  billingPeriod: "monthly",
                  isActive: true,
                  features: args.data.features,
                };
              },
            },
          },
          async () => {
            const req = makeReq({
              params: { id: "00000000-0000-0000-0000-000000000110" },
              body: {
                features: {
                  aiCredits: { dailyAllowance: 80, monthlyAllowance: 2400 },
                },
              },
            });
            const { res, getStatus, getBody } = makeRes();
            const { next, getError } = makeNext();

            await updatePlan(req, res, next);

            assert.equal(getError(), null);
            assert.equal(getStatus(), 200);
            assert.equal(
              capturedUpdateFeatures?.description,
              "Toutes les questions et ressources de votre année, 80 crédits IA par jour"
            );
            const body = getBody() as { plan: { features: { description: string } } };
            assert.equal(
              body.plan.features.description,
              "Toutes les questions et ressources de votre année, 80 crédits IA par jour"
            );
          }
        );
      }
    );
  });
});
