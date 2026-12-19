import test from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import type { PrismaClient } from "@prisma/client";
import { createAuthoringHandlers, draftQuestionSchema } from "./authoring.routes";
import { ApiError } from "../lib/errors";

const UNIT_ID = "11111111-1111-4111-8111-111111111111";
const MODULE_ID = "22222222-2222-4222-8222-222222222222";
const YEAR_ID = "33333333-3333-4333-8333-333333333333";
const FACULTY_ID = "44444444-4444-4444-8444-444444444444";
const QUESTION_ID = "55555555-5555-4555-8555-555555555555";
const OWNER_ID = "66666666-6666-4666-8666-666666666666";
const OTHER_USER_ID = "77777777-7777-4777-8777-777777777777";
const ADMIN_ID = "88888888-8888-4888-8888-888888888888";

function makeReq(overrides: Partial<Request> = {}): Request {
  return {
    body: {},
    params: {},
    query: {},
    auth: { userId: OWNER_ID, tokenVersion: 1, roles: ["instructor"] },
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

test("draftQuestionSchema enforces QCM >= 2 non-empty options and >= 1 correct option", () => {
  const base = {
    unitId: UNIT_ID,
    type: "QCM" as const,
    source: "hamame_authored" as const,
    bodyRichtext: { text: "Question QCM ?" },
    explanationRichtext: { text: "Explication" },
  };

  // 0 correct options -> rejected
  const zeroCorrect = draftQuestionSchema.safeParse({
    ...base,
    options: [
      { bodyText: "Option A", isCorrect: false, orderIndex: 0 },
      { bodyText: "Option B", isCorrect: false, orderIndex: 1 },
    ],
  });
  assert.equal(zeroCorrect.success, false);

  // Blank whitespace option -> rejected
  const blankOpt = draftQuestionSchema.safeParse({
    ...base,
    options: [
      { bodyText: "   ", isCorrect: true, orderIndex: 0 },
      { bodyText: "Option B", isCorrect: false, orderIndex: 1 },
    ],
  });
  assert.equal(blankOpt.success, false);

  // Fewer than 2 options -> rejected
  const oneOpt = draftQuestionSchema.safeParse({
    ...base,
    options: [{ bodyText: "Option A", isCorrect: true, orderIndex: 0 }],
  });
  assert.equal(oneOpt.success, false);

  // 2 correct options -> accepted
  const validMulti = draftQuestionSchema.safeParse({
    ...base,
    examYear: 2024,
    sittingLabel: "Résidanat",
    period: "Clinique",
    difficulty: "medium",
    options: [
      { bodyText: "Option A", isCorrect: true, orderIndex: 0 },
      { bodyText: "Option B", isCorrect: true, orderIndex: 1 },
      { bodyText: "Option C", isCorrect: false, orderIndex: 2 },
    ],
  });
  assert.equal(validMulti.success, true);
});

test("draftQuestionSchema enforces QCS === 1 correct option and allows QROC without options", () => {
  const baseQcs = {
    unitId: UNIT_ID,
    type: "QCS" as const,
    source: "official_exam" as const,
    bodyRichtext: { text: "Question QCS ?" },
    explanationRichtext: { text: "Explication" },
  };

  // 0 correct -> rejected
  const zeroCorrect = draftQuestionSchema.safeParse({
    ...baseQcs,
    options: [
      { bodyText: "A", isCorrect: false, orderIndex: 0 },
      { bodyText: "B", isCorrect: false, orderIndex: 1 },
    ],
  });
  assert.equal(zeroCorrect.success, false);

  // 2 correct -> rejected
  const twoCorrect = draftQuestionSchema.safeParse({
    ...baseQcs,
    options: [
      { bodyText: "A", isCorrect: true, orderIndex: 0 },
      { bodyText: "B", isCorrect: true, orderIndex: 1 },
    ],
  });
  assert.equal(twoCorrect.success, false);

  // Exactly 1 correct -> accepted
  const oneCorrect = draftQuestionSchema.safeParse({
    ...baseQcs,
    options: [
      { bodyText: "A", isCorrect: true, orderIndex: 0 },
      { bodyText: "B", isCorrect: false, orderIndex: 1 },
    ],
  });
  assert.equal(oneCorrect.success, true);

  // QROC without options -> accepted
  const qroc = draftQuestionSchema.safeParse({
    unitId: UNIT_ID,
    type: "QROC",
    source: "hamame_authored",
    bodyRichtext: { text: "Définir l'HTA." },
    explanationRichtext: { text: "TA >= 140/90 mmHg." },
  });
  assert.equal(qroc.success, true);
});

test("createQuestionDraft auto-fills category/subcategory from unit and saves metadata", async () => {
  let capturedCreateData: Record<string, unknown> | null = null;
  const fakeDb = {
    unit: {
      findUnique: async () => ({
        id: UNIT_ID,
        name: "Insuffisance cardiaque",
        module: { name: "Cardiologie" },
      }),
    },
    question: {
      create: async (args: { data: Record<string, unknown> }) => {
        capturedCreateData = args.data;
        return { id: QUESTION_ID, ...args.data, options: [], clinicalCaseParts: [] };
      },
    },
  } as unknown as PrismaClient;

  const handlers = createAuthoringHandlers(fakeDb);
  const req = makeReq({
    body: {
      unitId: UNIT_ID,
      type: "QCM",
      source: "official_exam",
      difficulty: "hard",
      examYear: 2024,
      sittingLabel: "Résidanat",
      period: "Clinique",
      bodyRichtext: { text: "Énoncé" },
      explanationRichtext: { text: "Explication" },
      options: [
        { bodyText: "A", isCorrect: true, orderIndex: 0 },
        { bodyText: "B", isCorrect: false, orderIndex: 1 },
      ],
    },
  });
  const { res, getStatus } = makeRes();
  const { next, getError } = makeNext();

  await handlers.createQuestionDraft(req, res, next);

  assert.equal(getError(), null);
  assert.equal(getStatus(), 201);
  assert.ok(capturedCreateData);
  assert.equal((capturedCreateData as Record<string, unknown>).category, "Cardiologie");
  assert.equal((capturedCreateData as Record<string, unknown>).subcategory, "Insuffisance cardiaque");
  assert.equal((capturedCreateData as Record<string, unknown>).examYear, 2024);
  assert.equal((capturedCreateData as Record<string, unknown>).sittingLabel, "Résidanat");
  assert.equal((capturedCreateData as Record<string, unknown>).period, "Clinique");
  assert.equal((capturedCreateData as Record<string, unknown>).difficulty, "hard");
  assert.equal((capturedCreateData as Record<string, unknown>).status, "draft");
});

test("createQuestionDraft with publishNow: true succeeds for admin and 403s for instructor", async () => {
  let capturedCreateData: Record<string, unknown> | null = null;
  const fakeDb = {
    unit: {
      findUnique: async () => ({
        id: UNIT_ID,
        name: "HTA",
        module: { name: "Cardiologie" },
      }),
    },
    question: {
      create: async (args: { data: Record<string, unknown> }) => {
        capturedCreateData = args.data;
        return { id: QUESTION_ID, ...args.data, options: [], clinicalCaseParts: [] };
      },
    },
  } as unknown as PrismaClient;

  const handlers = createAuthoringHandlers(fakeDb);

  const payload = {
    unitId: UNIT_ID,
    type: "QCS",
    source: "hamame_authored",
    publishNow: true,
    bodyRichtext: { text: "Énoncé" },
    explanationRichtext: { text: "Explication" },
    options: [
      { bodyText: "A", isCorrect: true, orderIndex: 0 },
      { bodyText: "B", isCorrect: false, orderIndex: 1 },
    ],
  };

  // 1) Instructor -> 403 FORBIDDEN
  const instructorReq = makeReq({
    auth: { userId: OWNER_ID, tokenVersion: 1, roles: ["instructor"] },
    body: payload,
  });
  const instructorRes = makeRes();
  const instructorNext = makeNext();
  await handlers.createQuestionDraft(instructorReq, instructorRes.res, instructorNext.next);
  const err = instructorNext.getError();
  assert.ok(err instanceof ApiError);
  assert.equal(err.statusCode, 403);
  assert.equal(err.code, "FORBIDDEN");

  // 2) Admin -> 201 approved directly
  const adminReq = makeReq({
    auth: { userId: ADMIN_ID, tokenVersion: 1, roles: ["admin"] },
    body: payload,
  });
  const adminRes = makeRes();
  const adminNext = makeNext();
  await handlers.createQuestionDraft(adminReq, adminRes.res, adminNext.next);
  assert.equal(adminNext.getError(), null);
  assert.equal(adminRes.getStatus(), 201);
  assert.ok(capturedCreateData);
  assert.equal((capturedCreateData as Record<string, unknown>).status, "approved");
  assert.equal((capturedCreateData as Record<string, unknown>).reviewedBy, ADMIN_ID);
  assert.ok((capturedCreateData as Record<string, unknown>).submittedAt instanceof Date);
  assert.ok((capturedCreateData as Record<string, unknown>).reviewedAt instanceof Date);
});

test("createLessonDraft with publishNow: true sets approved and currentVersionId for admin, 403 for instructor", async () => {
  let updatedLessonCurrentVersionId: string | null = null;
  const fakeDb = {
    unit: {
      findUnique: async () => ({ id: UNIT_ID }),
    },
    $transaction: async <T>(fn: (tx: PrismaClient) => Promise<T>) => {
      const tx = {
        lesson: {
          create: async (args: { data: Record<string, unknown> }) => ({ id: "lesson-1", ...args.data }),
          update: async (args: { data: { currentVersionId: string } }) => {
            updatedLessonCurrentVersionId = args.data.currentVersionId;
            return { id: "lesson-1", currentVersionId: args.data.currentVersionId };
          },
        },
        lessonVersion: {
          create: async (args: { data: Record<string, unknown> }) => ({ id: "ver-1", ...args.data }),
        },
      } as unknown as PrismaClient;
      return fn(tx);
    },
  } as unknown as PrismaClient;

  const handlers = createAuthoringHandlers(fakeDb);
  const body = {
    unitId: UNIT_ID,
    title: "Cours HTA",
    contentTier: "official",
    bodyRichtext: { text: "Contenu du cours" },
    publishNow: true,
  };

  // Instructor -> 403
  const instNext = makeNext();
  await handlers.createLessonDraft(
    makeReq({ auth: { userId: OWNER_ID, tokenVersion: 1, roles: ["instructor"] }, body }),
    makeRes().res,
    instNext.next
  );
  assert.ok(instNext.getError() instanceof ApiError);
  assert.equal((instNext.getError() as ApiError).statusCode, 403);

  // Admin -> 201 + currentVersionId updated
  const adminRes = makeRes();
  const adminNext = makeNext();
  await handlers.createLessonDraft(
    makeReq({ auth: { userId: ADMIN_ID, tokenVersion: 1, roles: ["admin"] }, body }),
    adminRes.res,
    adminNext.next
  );
  assert.equal(adminNext.getError(), null);
  assert.equal(adminRes.getStatus(), 201);
  assert.equal(updatedLessonCurrentVersionId, "ver-1");
});

test("getAuthoringItemDetail returns full question + hierarchy for owner and 403 for another non-admin user", async () => {
  const storedQuestion = {
    id: QUESTION_ID,
    unitId: UNIT_ID,
    type: "QCM",
    source: "official_exam",
    status: "rejected",
    difficulty: "medium",
    examYear: 2023,
    sittingLabel: "EMD",
    period: "Clinique",
    universityId: null,
    authoredBy: OWNER_ID,
    bodyRichtext: { text: "Question test" },
    explanationRichtext: { text: "Explication test" },
    reviewComment: "Préciser la posologie.",
    options: [
      { id: "opt-1", bodyText: "A", isCorrect: true, orderIndex: 0 },
      { id: "opt-2", bodyText: "B", isCorrect: false, orderIndex: 1 },
    ],
    unit: {
      id: UNIT_ID,
      name: "Insuffisance cardiaque",
      module: {
        id: MODULE_ID,
        name: "Cardiologie",
        year: {
          id: YEAR_ID,
          facultyId: FACULTY_ID,
        },
      },
    },
  };

  const fakeDb = {
    question: {
      findUnique: async () => storedQuestion,
    },
  } as unknown as PrismaClient;

  const handlers = createAuthoringHandlers(fakeDb);

  // Owner -> 200 with hierarchy
  const ownerRes = makeRes();
  const ownerNext = makeNext();
  await handlers.getAuthoringItemDetail(
    makeReq({
      auth: { userId: OWNER_ID, tokenVersion: 1, roles: ["instructor"] },
      params: { type: "question", id: QUESTION_ID },
    }),
    ownerRes.res,
    ownerNext.next
  );
  assert.equal(ownerNext.getError(), null);
  assert.equal(ownerRes.getStatus(), 200);
  const ownerPayload = ownerRes.getBody() as {
    question: { id: string; reviewComment: string; hierarchy: Record<string, string> };
  };
  assert.equal(ownerPayload.question.id, QUESTION_ID);
  assert.equal(ownerPayload.question.reviewComment, "Préciser la posologie.");
  assert.deepEqual(ownerPayload.question.hierarchy, {
    facultyId: FACULTY_ID,
    yearId: YEAR_ID,
    moduleId: MODULE_ID,
    unitId: UNIT_ID,
    unitName: "Insuffisance cardiaque",
    moduleName: "Cardiologie",
  });

  // Another non-admin user -> 403 FORBIDDEN
  const otherRes = makeRes();
  const otherNext = makeNext();
  await handlers.getAuthoringItemDetail(
    makeReq({
      auth: { userId: OTHER_USER_ID, tokenVersion: 1, roles: ["instructor"] },
      params: { type: "question", id: QUESTION_ID },
    }),
    otherRes.res,
    otherNext.next
  );
  const err = otherNext.getError();
  assert.ok(err instanceof ApiError);
  assert.equal(err.statusCode, 403);
  assert.equal(err.code, "FORBIDDEN");
});

test("getMyDrafts only queries requested type with take: 200", async () => {
  let lessonQueried = false;
  let questionTake: number | undefined;

  const fakeDb = {
    lessonVersion: {
      findMany: async () => {
        lessonQueried = true;
        return [];
      },
    },
    question: {
      findMany: async (args: { take?: number }) => {
        questionTake = args.take;
        return [];
      },
    },
  } as unknown as PrismaClient;

  const handlers = createAuthoringHandlers(fakeDb);
  const { res, getStatus } = makeRes();
  const { next, getError } = makeNext();

  await handlers.getMyDrafts(
    makeReq({
      query: { page: 1, limit: 20, type: "question" } as unknown as Request["query"],
    }),
    res,
    next
  );

  assert.equal(getError(), null);
  assert.equal(getStatus(), 200);
  assert.equal(lessonQueried, false);
  assert.equal(questionTake, 200);
});
