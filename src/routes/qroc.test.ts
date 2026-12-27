import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { listSessions, selfGradeQroc, submitAnswerSchema } from "./sessions.routes";
import { gradeQroc } from "./ai.routes";
import { generateQrocGrade, type GradeQrocQuestion } from "../lib/ai/grade-qroc";
import { computeSessionGradingSummary } from "../lib/scoring";
import { prisma } from "../lib/prisma";
import { ApiError } from "../lib/errors";
import { invalidatePackConfigCache } from "../lib/pack-scope";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "99999999-9999-4999-8999-999999999999";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const QUESTION_ID = "33333333-3333-4333-8333-333333333333";
const SQ_ID = "44444444-4444-4444-8444-444444444444";
const ATTEMPT_ID = "55555555-5555-4555-8555-555555555555";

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

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const prev = new Map<string, string | undefined>();
  for (const key of Object.keys(vars)) {
    prev.set(key, process.env[key]);
    const nextVal = vars[key];
    if (nextVal === undefined) delete process.env[key];
    else process.env[key] = nextVal;
  }
  return fn().finally(() => {
    for (const [key, val] of prev.entries()) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });
}

test("submitAnswerSchema rejects freeTextAnswer > 4000 chars and accepts <= 4000 chars", () => {
  const tooLong = submitAnswerSchema.safeParse({
    questionId: QUESTION_ID,
    freeTextAnswer: "a".repeat(4001),
  });
  assert.equal(tooLong.success, false);

  const ok = submitAnswerSchema.safeParse({
    questionId: QUESTION_ID,
    freeTextAnswer: "  " + "a".repeat(4000) + "  ",
  });
  assert.equal(ok.success, true);
});

test("selfGradeQroc rejects unowned session and non-QROC questions", async () => {
  // 1. Unowned session -> 403
  await withPrismaStubs(
    {
      studySession: {
        findUnique: async () => ({
          id: SESSION_ID,
          userId: OTHER_USER_ID,
          mode: "practice",
          completedAt: null,
          timeLimitSeconds: null,
        }),
      },
    },
    async () => {
      const req = makeReq({ params: { id: SESSION_ID }, body: { questionId: QUESTION_ID, isCorrect: true } });
      const { res } = makeRes();
      const { next, getError } = makeNext();
      await selfGradeQroc(req, res, next);
      const err = getError();
      assert.ok(err instanceof ApiError);
      assert.equal(err.statusCode, 403);
    }
  );

  // 2. Non-QROC question -> 400 NOT_A_QROC_QUESTION
  await withPrismaStubs(
    {
      studySession: {
        findUnique: async () => ({
          id: SESSION_ID,
          userId: USER_ID,
          mode: "practice",
          completedAt: null,
          timeLimitSeconds: null,
        }),
      },
      sessionQuestion: {
        findFirst: async () => ({ id: SQ_ID, question: { id: QUESTION_ID, type: "QCM" } }),
      },
    },
    async () => {
      const req = makeReq({ params: { id: SESSION_ID }, body: { questionId: QUESTION_ID, isCorrect: true } });
      const { res } = makeRes();
      const { next, getError } = makeNext();
      await selfGradeQroc(req, res, next);
      const err = getError();
      assert.ok(err instanceof ApiError);
      assert.equal(err.statusCode, 400);
      assert.equal(err.code, "NOT_A_QROC_QUESTION");
    }
  );
});

test("selfGradeQroc updates Attempt.isCorrect, triggers SM-2 review on false, and updates score post-completion", async () => {
  let updatedAttemptValue: boolean | null = null;
  let reviewUpserted = false;
  let updatedSessionScore: number | null | undefined = undefined;

  await withPrismaStubs(
    {
      studySession: {
        findUnique: async () => ({
          id: SESSION_ID,
          userId: USER_ID,
          mode: "practice",
          completedAt: new Date("2026-12-27T20:00:00.000Z"),
          timeLimitSeconds: null,
        }),
        update: async (args: { data: { score: number | null } }) => {
          updatedSessionScore = args.data.score;
          return { id: SESSION_ID, score: args.data.score };
        },
      },
      sessionQuestion: {
        findFirst: async () => ({ id: SQ_ID, question: { id: QUESTION_ID, type: "QROC" } }),
        findMany: async () => [
          { question: { id: "q-1", type: "QCM" }, attempts: [{ isCorrect: true }] },
          { question: { id: QUESTION_ID, type: "QROC" }, attempts: [{ isCorrect: false }] },
        ],
      },
      attempt: {
        findFirst: async () => ({
          id: ATTEMPT_ID,
          sessionQuestionId: SQ_ID,
          freeTextAnswer: "Ma réponse",
          answeredAt: new Date(),
        }),
        update: async (args: { data: { isCorrect: boolean } }) => {
          updatedAttemptValue = args.data.isCorrect;
          return {
            id: ATTEMPT_ID,
            sessionQuestionId: SQ_ID,
            freeTextAnswer: "Ma réponse",
            isCorrect: args.data.isCorrect,
            answeredAt: new Date(),
          };
        },
      },
      reviewQueueItem: {
        findUnique: async () => null,
        upsert: async () => {
          reviewUpserted = true;
          return { id: "rev-1" };
        },
      },
      reviewSettings: {
        findUnique: async () => ({ isEnabled: true }),
      },
    },
    async () => {
      const req = makeReq({ params: { id: SESSION_ID }, body: { questionId: QUESTION_ID, isCorrect: false } });
      const { res, getStatus, getBody } = makeRes();
      const { next, getError } = makeNext();

      await selfGradeQroc(req, res, next);

      assert.equal(getError(), null);
      assert.equal(getStatus(), 200);
      assert.equal(updatedAttemptValue, false);
      assert.equal(reviewUpserted, true);
      assert.equal(updatedSessionScore, 50);

      const payload = getBody() as {
        attempt: { isCorrect: boolean };
        sessionScore: number;
        gradedCount: number;
        correctCount: number;
        ungradedQrocCount: number;
      };
      assert.equal(payload.attempt.isCorrect, false);
      assert.equal(payload.sessionScore, 50);
      assert.equal(payload.gradedCount, 2);
      assert.equal(payload.correctCount, 1);
      assert.equal(payload.ungradedQrocCount, 0);
    }
  );
});

test("generateQrocGrade validates structured JSON output with mocked Gemini", async () => {
  const question: GradeQrocQuestion = {
    id: QUESTION_ID,
    type: "QROC",
    bodyRichtext: { text: "Citez la triade de Charcot." },
    explanationRichtext: { text: "Douleur biliaire, fièvre, ictère." },
    modelAnswer: "Douleur de l'hypochondre droit, fièvre, ictère.",
    unit: { name: "Angiocholite", module: { name: "Hépato-gastro-entérologie" } },
  };

  const mockPayload = {
    verdict: "correct",
    scorePercent: 95,
    matchedPoints: ["Douleur de l'hypochondre droit (HCD)", "Fièvre", "Ictère"],
    missingPoints: [],
    feedback: "Très bonne réponse, les 3 éléments de la triade de Charcot sont présents.",
  };

  const gen = await generateQrocGrade(
    question,
    question.modelAnswer!,
    "Douleur HCD, fièvre et ictère",
    async () => ({
      data: mockPayload,
      rawText: JSON.stringify(mockPayload),
      usage: { inputTokens: 120, outputTokens: 60 },
      model: "gemini-mock",
      timeoutMs: 10000,
    })
  );

  assert.equal(gen.grade.verdict, "correct");
  assert.equal(gen.grade.scorePercent, 95);
  assert.equal(gen.grade.matchedPoints.length, 3);
  assert.deepEqual(gen.grade.missingPoints, []);
});

test("gradeQroc rejects empty reference answer with 422 without consuming AI quota", async () => {
  let creditReserved = false;

  await withEnv(
    {
      GEMINI_API_KEY: "test-key",
      DATABASE_URL: undefined,
      JWT_SECRET: "test-jwt-secret",
      CLOUDFLARE_ACCOUNT_ID: undefined,
      CLOUDFLARE_AI_API_TOKEN: undefined,
      GROQ_API_KEY: undefined,
    },
    async () => {
    await withPrismaStubs(
      {
        plan: {
          findFirst: async () => null,
          findMany: async () => [],
        },
        adQcmReward: {
          aggregate: async () => ({ _sum: { bonusQuestions: 0 } }),
        },
        dailyQuestionUsage: {
          findUnique: async () => null,
        },
        user: {
          findUnique: async () => ({
            universityId: null,
            userRoles: [{ role: { name: "admin" } }],
          }),
        },
        question: {
          findFirst: async () => ({
            id: QUESTION_ID,
            type: "QROC",
            bodyRichtext: { text: "Question sans référence" },
            explanationRichtext: { text: "" },
            modelAnswer: null,
            examYear: null,
            sittingLabel: null,
            packFaculties: [],
            category: "Module",
            unit: {
              name: "Cours",
              moduleId: "m1",
              module: {
                id: "m1",
                name: "Module",
                yearId: "y1",
                year: { label: "Year 1", facultyId: "f1", faculty: { slug: "medicine" } },
              },
            },
          }),
        },
        sessionQuestion: {
          findFirst: async () => ({
            id: SQ_ID,
            session: { userId: USER_ID, mode: "practice", completedAt: null },
          }),
        },
        attempt: {
          findFirst: async () => ({ id: ATTEMPT_ID, freeTextAnswer: "Ma réponse étudiante" }),
        },
        userRole: {
          findFirst: async () => ({ role: { name: "admin" } }),
          findMany: async () => [{ role: { name: "admin" } }],
        },
        userPack: {
          findMany: async () => [],
        },
        subscription: {
          findFirst: async () => null,
          findMany: async () => [],
        },
        packConfig: {
          findMany: async () => [],
        },
        aiCreditBalance: {
          findUnique: async () => {
            creditReserved = true;
            return null;
          },
        },
      },
      async () => {
        const req = makeReq({ body: { sessionId: SESSION_ID, questionId: QUESTION_ID } });
        const { res } = makeRes();
        const { next, getError } = makeNext();

        await gradeQroc(req, res, next);

        const err = getError();
        assert.ok(err instanceof ApiError, `Expected ApiError, got: ${err instanceof Error ? err.stack : String(err)}`);
        assert.equal(err.statusCode, 422);
        assert.equal(err.code, "QROC_NO_REFERENCE_ANSWER");
        assert.equal(creditReserved, false);
      }
    );
  });
});

test("gradeQroc enforces daily AI quota and returns 429 AI_CREDITS_EXHAUSTED when exhausted", async () => {
  invalidatePackConfigCache();
  await withEnv(
    {
      GEMINI_API_KEY: "test-key",
      DATABASE_URL: undefined,
      JWT_SECRET: "test-jwt-secret",
      CLOUDFLARE_ACCOUNT_ID: undefined,
      CLOUDFLARE_AI_API_TOKEN: undefined,
      GROQ_API_KEY: undefined,
    },
    async () => {
    await withPrismaStubs(
      {
        plan: {
          findFirst: async () => null,
          findMany: async () => [],
        },
        adQcmReward: {
          aggregate: async () => ({ _sum: { bonusQuestions: 0 } }),
        },
        dailyQuestionUsage: {
          findUnique: async () => null,
        },
        user: {
          findUnique: async () => ({
            universityId: null,
            aiDailyAllowanceOverride: null,
            userRoles: [{ role: { name: "student_free" } }],
          }),
        },
        question: {
          findFirst: async () => ({
            id: QUESTION_ID,
            type: "QROC",
            bodyRichtext: { text: "Définir l'HTA." },
            explanationRichtext: { text: "PAS >= 140 et/ou PAD >= 90 mmHg." },
            modelAnswer: "PAS >= 140 mmHg et/ou PAD >= 90 mmHg",
            examYear: 2024,
            sittingLabel: "Alger 2024",
            packFaculties: ["Alger"],
            category: "Cardiologie",
            unit: {
              name: "HTA",
              moduleId: "m1",
              module: {
                id: "m1",
                name: "Cardiologie",
                yearId: "y4",
                year: { label: "Year 4", facultyId: "f1", faculty: { slug: "medicine" } },
              },
            },
          }),
        },
        sessionQuestion: {
          findFirst: async () => ({
            id: SQ_ID,
            session: { userId: USER_ID, mode: "practice", completedAt: null },
          }),
        },
        attempt: {
          findFirst: async () => ({ id: ATTEMPT_ID, freeTextAnswer: "TA >= 140/90" }),
        },
        userRole: {
          findFirst: async () => null,
          findMany: async () => [{ role: { name: "student_free" } }],
        },
        userPack: {
          findMany: async () => [],
        },
        subscription: {
          findFirst: async () => null,
          findMany: async () => [],
        },
        packConfig: {
          findMany: async () => [
            { configKey: "annales-national", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
            { configKey: "externat-y4", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
            { configKey: "externat-y4::fac-alger", accessMode: "free", price1MonthDzd: 0, price3MonthsDzd: 0, price1YearDzd: 0 },
          ],
        },
        aiCreditBalance: {
          findUnique: async () => ({
            userId: USER_ID,
            dailyAllowance: 5,
            usedToday: 5,
            purchasedCredits: 0,
            resetAt: new Date(Date.now() + 3600_000),
          }),
          upsert: async () => ({
            userId: USER_ID,
            dailyAllowance: 5,
            usedToday: 5,
            purchasedCredits: 0,
            resetAt: new Date(Date.now() + 3600_000),
          }),
        },
        $queryRaw: async () => [],
        $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            $queryRaw: async () => [],
          }),
      },
      async () => {
        const req = makeReq({ body: { sessionId: SESSION_ID, questionId: QUESTION_ID } });
        const { res } = makeRes();
        const { next, getError } = makeNext();

        await gradeQroc(req, res, next);

        const err = getError();
        assert.ok(err instanceof ApiError, `Expected ApiError, got: ${err instanceof Error ? err.stack : String(err)}`);
        assert.equal(err.statusCode, 429);
        assert.equal(err.code, "AI_CREDITS_EXHAUSTED");
      }
    );
  });
});

test("listSessions excludes ungraded QROCs from percentage denominator and updates once self-graded", async () => {
  // Unit-level scoring check
  const beforeSelfGrade = computeSessionGradingSummary(
    [
      { question: { id: "q1", type: "QCM" }, attempts: [{ isCorrect: true }] },
      { question: { id: "q2", type: "QROC" }, attempts: [{ isCorrect: null }] },
    ],
    { mode: "practice" }
  );
  assert.equal(beforeSelfGrade.score, 100);
  assert.equal(beforeSelfGrade.gradedCount, 1);
  assert.equal(beforeSelfGrade.ungradedQrocCount, 1);

  const afterSelfGrade = computeSessionGradingSummary(
    [
      { question: { id: "q1", type: "QCM" }, attempts: [{ isCorrect: true }] },
      { question: { id: "q2", type: "QROC" }, attempts: [{ isCorrect: false }] },
    ],
    { mode: "practice" }
  );
  assert.equal(afterSelfGrade.score, 50);
  assert.equal(afterSelfGrade.gradedCount, 2);
  assert.equal(afterSelfGrade.ungradedQrocCount, 0);

  // Route-level listSessions check
  const unitStub = {
    id: "u1",
    name: "Cardiologie",
    module: { id: "m1", name: "Cardiologie", year: { id: "y4", label: "Year 4", faculty: { id: "f1", name: "Medicine" } } },
  };
  await withPrismaStubs(
    {
      studySession: {
        count: async () => 1,
        findMany: async () => [
          {
            id: SESSION_ID,
            name: "Session QCM+QROC",
            mode: "practice",
            startedAt: new Date(),
            completedAt: null,
            timeLimitSeconds: null,
            score: null,
            sessionQuestions: [
              { question: { id: "q1", type: "QCM", unit: unitStub }, attempts: [{ isCorrect: true }] },
              { question: { id: "q2", type: "QROC", unit: unitStub }, attempts: [{ isCorrect: null }] },
            ],
          },
        ],
      },
    },
    async () => {
      const req = makeReq({ query: { page: 1, limit: 20 } as unknown as Request["query"] });
      const { res, getStatus, getBody } = makeRes();
      const { next, getError } = makeNext();

      await listSessions(req, res, next);

      assert.equal(getError(), null);
      assert.equal(getStatus(), 200);
      const body = getBody() as {
        sessions: Array<{
          score: number | null;
          totalQuestions: number;
          gradedCount: number;
          ungradedQrocCount: number;
          stats: { total: number; gradedCount: number; correct: number; ungradedQrocCount: number };
        }>;
      };
      assert.equal(body.sessions[0]!.score, 100);
      assert.equal(body.sessions[0]!.totalQuestions, 2);
      assert.equal(body.sessions[0]!.gradedCount, 1);
      assert.equal(body.sessions[0]!.ungradedQrocCount, 1);
      assert.equal(body.sessions[0]!.stats.correct, 1);
    }
  );
});
