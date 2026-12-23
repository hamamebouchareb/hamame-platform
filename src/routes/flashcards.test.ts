import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import type { PrismaClient } from "@prisma/client";
import { createCreateFlashcardHandler, createFlashcardSchema } from "./flashcards.routes";
import { ApiError } from "../lib/errors";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const QUESTION_ID = "22222222-2222-4222-8222-222222222222";
const FACULTY_ID = "33333333-3333-4333-8333-333333333333";
const YEAR_ID = "44444444-4444-4444-8444-444444444444";
const MODULE_ID = "55555555-5555-4555-8555-555555555555";

function makeReq(body: Record<string, unknown>): Request {
  return {
    body,
    params: {},
    query: {},
    auth: { userId: USER_ID, tokenVersion: 1, roles: ["student_free"] },
  } as unknown as Request;
}

function makeRes() {
  let statusCode = 0;
  let payload: unknown = undefined;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: unknown) {
      payload = body;
      return res;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => payload as Record<string, unknown>,
  };
}

function makeNext() {
  let capturedError: unknown = null;
  const next: NextFunction = (err?: unknown) => {
    if (err) capturedError = err;
  };
  return { next, getError: () => capturedError };
}

function makeFakeDb(opts: {
  questionRow: Record<string, unknown> | null;
  hasPaidPack?: boolean;
  paidFaculty?: { id: string; slug: string; name: string };
}) {
  let createdCount = 0;
  let lastQuestionWhere: Record<string, unknown> | null = null;

  const paidFac = opts.paidFaculty ?? {
    id: FACULTY_ID,
    slug: "fac-setif",
    name: "Faculté de Médecine — Sétif",
  };

  const activeSub = opts.hasPaidPack
    ? [
        {
          id: "sub-1",
          facultyId: paidFac.id,
          yearId: YEAR_ID,
          currentPeriodEnd: new Date("2028-01-01T00:00:00.000Z"),
          faculty: paidFac,
          year: {
            id: YEAR_ID,
            label: "Year 3",
            facultyId: paidFac.id,
            faculty: paidFac,
          },
          plan: { name: "premium", features: {} },
        },
      ]
    : [];

  const db = {
    user: {
      findUnique: async () => ({
        universityId: null,
        facultyId: FACULTY_ID,
        yearId: YEAR_ID,
        faculty: { id: FACULTY_ID, slug: "fac-setif", name: "Faculté de Médecine — Sétif" },
        year: {
          id: YEAR_ID,
          label: "Year 3",
          facultyId: FACULTY_ID,
          faculty: { id: FACULTY_ID, slug: "fac-setif", name: "Faculté de Médecine — Sétif" },
        },
        dailyQuestionLimitOverride: null,
        unlimitedQuestionsOverride: false,
        userRoles: [],
        subscriptions: activeSub,
        userPacks: [],
      }),
    },
    userRole: {
      findFirst: async () => null,
    },
    plan: {
      findFirst: async () => ({ features: { dailyQuestionLimit: 20 } }),
    },
    adQcmReward: {
      aggregate: async () => ({ _sum: { bonusQuestions: 0 } }),
    },
    dailyQuestionUsage: {
      findUnique: async () => ({ used: 0 }),
    },
    year: {
      findMany: async () => [{ id: YEAR_ID, label: "Year 3" }],
    },
    faculty: {
      findMany: async () => [
        { id: FACULTY_ID, slug: "fac-setif" },
        ...(paidFac.id !== FACULTY_ID ? [{ id: paidFac.id, slug: paidFac.slug }] : []),
      ],
    },
    subscription: {
      findMany: async () => activeSub,
    },
    packConfig: {
      findMany: async () => [],
    },
    question: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        lastQuestionWhere = where;
        return opts.questionRow;
      },
    },
    flashcard: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        createdCount += 1;
        const now = new Date("2026-12-22T00:00:00.000Z");
        return {
          id: "fc-new-1",
          userId: data.userId,
          front: data.front,
          back: data.back,
          sourceQuestionId: data.sourceQuestionId ?? null,
          sourceLessonId: data.sourceLessonId ?? null,
          createdAt: now,
          updatedAt: now,
        };
      },
    },
  } as unknown as PrismaClient;

  return {
    db,
    getCreatedCount: () => createdCount,
    getLastQuestionWhere: () => lastQuestionWhere,
  };
}

const EXTERNAT_Y3_QUESTION = {
  id: QUESTION_ID,
  examYear: 2024,
  category: "Cardiologie",
  sittingLabel: "Sétif 2024",
  packFaculties: ["Sétif"],
  bodyRichtext: { text: "Question ?" },
  explanationRichtext: { text: "Explication." },
  unit: {
    module: {
      id: MODULE_ID,
      name: "Cardiologie",
      yearId: YEAR_ID,
      year: {
        label: "Year 3",
        facultyId: FACULTY_ID,
        faculty: { slug: "fac-setif" },
      },
    },
  },
};

describe("POST /api/flashcards with sourceQuestionId", () => {
  it("rejects a hidden or in-progress exam question with 404 QUESTION_NOT_FOUND", async () => {
    const { db, getCreatedCount, getLastQuestionWhere } = makeFakeDb({ questionRow: null });
    const handler = createCreateFlashcardHandler(db);
    const body = createFlashcardSchema.parse({
      front: "Front text",
      back: "Back text",
      sourceQuestionId: QUESTION_ID,
    });

    const { res } = makeRes();
    const { next, getError } = makeNext();
    await handler(makeReq(body), res, next);

    const err = getError();
    assert.ok(err instanceof ApiError);
    assert.equal(err.statusCode, 404);
    assert.equal(err.code, "QUESTION_NOT_FOUND");
    assert.equal(getCreatedCount(), 0);

    // Confirms studyVisibility applied the in-progress exam guard
    const where = getLastQuestionWhere();
    assert.ok(where && "sessionQuestions" in where);
  });

  it("rejects an unpaid/locked pack question with 403 PACK_REQUIRED", async () => {
    const { db, getCreatedCount } = makeFakeDb({
      questionRow: EXTERNAT_Y3_QUESTION,
      hasPaidPack: false,
    });
    const handler = createCreateFlashcardHandler(db);
    const body = createFlashcardSchema.parse({
      front: "Front text",
      back: "Back text",
      sourceQuestionId: QUESTION_ID,
    });

    const { res } = makeRes();
    const { next, getError } = makeNext();
    await handler(makeReq(body), res, next);

    const err = getError();
    assert.ok(err instanceof ApiError);
    assert.equal(err.statusCode, 403);
    assert.equal(err.code, "PACK_REQUIRED");
    assert.equal(getCreatedCount(), 0);
  });

  it("succeeds with 201 when linking an unlocked visible question", async () => {
    const { db, getCreatedCount } = makeFakeDb({
      questionRow: EXTERNAT_Y3_QUESTION,
      hasPaidPack: true,
    });
    const handler = createCreateFlashcardHandler(db);
    const body = createFlashcardSchema.parse({
      front: "Front text",
      back: "Back text",
      sourceQuestionId: QUESTION_ID,
    });

    const { res, getStatus, getBody } = makeRes();
    const { next, getError } = makeNext();
    await handler(makeReq(body), res, next);

    assert.equal(getError(), null);
    assert.equal(getStatus(), 201);
    assert.equal(getCreatedCount(), 1);
    const flashcard = getBody().flashcard as Record<string, unknown>;
    assert.equal(flashcard.sourceQuestionId, QUESTION_ID);
    assert.equal(flashcard.front, "Front text");
  });

  it("allows a shared multi-faculty question via packFaculties when student owns the second city's pack", async () => {
    const BEJAIA_FACULTY_ID = "66666666-6666-4666-8666-666666666666";
    const sharedQuestion = {
      ...EXTERNAT_Y3_QUESTION,
      sittingLabel: "Constantine 2024",
      packFaculties: ["Constantine", "Béjaïa"],
    };
    const { db, getCreatedCount } = makeFakeDb({
      questionRow: sharedQuestion,
      hasPaidPack: true,
      paidFaculty: {
        id: BEJAIA_FACULTY_ID,
        slug: "fac-bejaia",
        name: "Faculté de Médecine de Béjaïa",
      },
    });
    const handler = createCreateFlashcardHandler(db);
    const body = createFlashcardSchema.parse({
      front: "Shared cardio front",
      back: "Shared cardio back",
      sourceQuestionId: QUESTION_ID,
    });

    const { res, getStatus } = makeRes();
    const { next, getError } = makeNext();
    await handler(makeReq(body), res, next);

    assert.equal(getError(), null);
    assert.equal(getStatus(), 201);
    assert.equal(getCreatedCount(), 1);
  });
});
