import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import {
  buildCoverageSql,
  computeQuestionCounts,
  countsQuerySchema,
  getCoverage,
} from "./questions.routes";
import { prisma } from "../lib/prisma";
import { invalidateResponseCache } from "../lib/response-cache";

const FACULTY_ID = "11111111-1111-4111-8111-111111111111";
const YEAR_ID = "22222222-2222-4222-8222-222222222222";
const UNIVERSITY_ID = "33333333-3333-4333-8333-333333333333";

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
    getHeader: (name: string) => headers[name.toLowerCase()],
  };
}

test("buildCoverageSql enforces BR-2 status, rollout, university scope, and optional filters", () => {
  const guestSql = buildCoverageSql({ viewerUniversityId: null });
  assert.match(guestSql.sql, /q\.status = 'approved'/);
  assert.match(guestSql.sql, /f\.rollout_status IN \('beta', 'live'\)/);
  assert.match(guestSql.sql, /q\.university_id IS NULL/);
  assert.deepEqual(guestSql.values, []);

  const filteredSql = buildCoverageSql({
    facultyId: FACULTY_ID,
    yearId: YEAR_ID,
    source: "official_exam",
    viewerUniversityId: UNIVERSITY_ID,
  });
  assert.match(filteredSql.sql, /q\.university_id IS NULL OR q\.university_id = \?::uuid/);
  assert.match(filteredSql.sql, /y\.faculty_id = \?::uuid/);
  assert.match(filteredSql.sql, /m\.year_id = \?::uuid/);
  assert.match(filteredSql.sql, /q\.source = \?/);
  assert.match(filteredSql.sql, /GROUP BY m\.id, m\.name, y\.label, f\.name/);
  assert.match(filteredSql.sql, /ORDER BY COUNT\(\*\) DESC/);
  assert.deepEqual(filteredSql.values, [UNIVERSITY_ID, FACULTY_ID, YEAR_ID, "official_exam"]);
});

test("getCoverage uses a single $queryRaw pass, sums total in memory, and preserves response shape", async () => {
  invalidateResponseCache("counts:");

  const origQueryRaw = prisma.$queryRaw;
  let rawCallCount = 0;
  (prisma as unknown as Record<string, unknown>).$queryRaw = async () => {
    rawCallCount += 1;
    return [
      {
        moduleId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        moduleName: "Cardiologie",
        yearLabel: "Year 4",
        facultyName: "Alger",
        questions: 1200,
      },
      {
        moduleId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        moduleName: "Pneumologie",
        yearLabel: "Year 4",
        facultyName: "Alger",
        questions: 800,
      },
    ];
  };

  try {
    const req = { query: {}, auth: undefined } as unknown as Request;
    const { res, getStatus, getBody, getHeader } = makeRes();
    let capturedErr: unknown = null;
    const next: NextFunction = (err?: unknown) => {
      if (err) capturedErr = err;
    };

    await getCoverage(req, res, next);

    assert.equal(capturedErr, null);
    assert.equal(rawCallCount, 1);
    assert.equal(getStatus(), 200);
    assert.equal(
      getHeader("cache-control"),
      "public, max-age=60, s-maxage=120, stale-while-revalidate=300"
    );
    assert.deepEqual(getBody(), {
      total: 2000,
      modules: [
        {
          moduleId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          moduleName: "Cardiologie",
          yearLabel: "Year 4",
          facultyName: "Alger",
          questions: 1200,
        },
        {
          moduleId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          moduleName: "Pneumologie",
          yearLabel: "Year 4",
          facultyName: "Alger",
          questions: 800,
        },
      ],
    });
  } finally {
    (prisma as unknown as Record<string, unknown>).$queryRaw = origQueryRaw;
    invalidateResponseCache("counts:");
  }
});

test("countsQuerySchema parses optional Smart Study Filter booleans and defaults to undefined", () => {
  const omitted = countsQuerySchema.parse({});
  assert.equal(omitted.onlyUnanswered, undefined);
  assert.equal(omitted.onlyIncorrect, undefined);
  assert.equal(omitted.onlyFavorites, undefined);
  assert.equal(omitted.withImagesOnly, undefined);

  const enabled = countsQuerySchema.parse({
    onlyUnanswered: "true",
    onlyIncorrect: "1",
    onlyFavorites: "false",
    withImagesOnly: "0",
  });
  assert.equal(enabled.onlyUnanswered, true);
  assert.equal(enabled.onlyIncorrect, true);
  assert.equal(enabled.onlyFavorites, false);
  assert.equal(enabled.withImagesOnly, false);
});

test("computeQuestionCounts returns empty payload immediately for guest with onlyIncorrect or onlyFavorites", async () => {
  const origQueryRaw = prisma.$queryRaw;
  let rawCalls = 0;
  (prisma as unknown as Record<string, unknown>).$queryRaw = async () => {
    rawCalls += 1;
    return [];
  };

  try {
    const emptyExpected = {
      total: 0,
      byType: [],
      byUnit: [],
      byModule: [],
      sittings: [],
      byPeriod: [],
      byCategory: [],
      bySubcategory: [],
      byExamYear: [],
      byFaculty: [],
      bySittingFaculty: [],
    };

    const guestIncorrect = await computeQuestionCounts({ onlyIncorrect: true }, null, null, null);
    assert.deepEqual(guestIncorrect, emptyExpected);
    assert.equal(rawCalls, 0);

    const guestFavorites = await computeQuestionCounts({ onlyFavorites: true }, null, null, null);
    assert.deepEqual(guestFavorites, emptyExpected);
    assert.equal(rawCalls, 0);

    // Guest with onlyUnanswered treats as no-op and queries normally
    const guestUnanswered = await computeQuestionCounts({ onlyUnanswered: true }, null, null, null);
    assert.equal(guestUnanswered.total, 0);
    assert.equal(rawCalls, 1);
  } finally {
    (prisma as unknown as Record<string, unknown>).$queryRaw = origQueryRaw;
  }
});

test("computeQuestionCounts short-circuits when authenticated user has no incorrect or favorite questions", async () => {
  const origQueryRaw = prisma.$queryRaw;
  const target = prisma as unknown as Record<string, unknown>;
  const origNoteDesc = Object.getOwnPropertyDescriptor(target, "note");

  let rawCalls = 0;
  let noteCalls = 0;
  target.$queryRaw = async () => {
    rawCalls += 1;
    // All latest attempts are correct -> 0 incorrect IDs
    return [{ question_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", is_correct: true }];
  };
  Object.defineProperty(target, "note", {
    value: {
      findMany: async () => {
        noteCalls += 1;
        return [];
      },
    },
    configurable: true,
    writable: true,
  });

  try {
    const userId = "44444444-4444-4444-8444-444444444444";
    const resIncorrect = await computeQuestionCounts({ onlyIncorrect: true }, null, null, userId);
    assert.equal(resIncorrect.total, 0);
    assert.equal(rawCalls, 1); // Only the DISTINCT ON attempt query ran; main counts CTE was skipped.

    const resFavorites = await computeQuestionCounts({ onlyFavorites: true }, null, null, userId);
    assert.equal(resFavorites.total, 0);
    assert.equal(noteCalls, 1);
    assert.equal(rawCalls, 1); // Main counts CTE was skipped.
  } finally {
    target.$queryRaw = origQueryRaw;
    if (origNoteDesc) Object.defineProperty(target, "note", origNoteDesc);
    else delete target.note;
  }
});

test("computeQuestionCounts includes QUESTION_HAS_IMAGE_SQL and NOT EXISTS for withImagesOnly + onlyUnanswered", async () => {
  const origQueryRaw = prisma.$queryRaw;
  let capturedSql = "";
  (prisma as unknown as Record<string, unknown>).$queryRaw = async (query: { sql?: string }) => {
    capturedSql = query?.sql ?? "";
    return [{ kind: "total", k1: null, k2: null, y: null, cnt: 42 }];
  };

  try {
    const userId = "44444444-4444-4444-8444-444444444444";
    const res = await computeQuestionCounts(
      { withImagesOnly: true, onlyUnanswered: true },
      null,
      null,
      userId
    );
    assert.equal(res.total, 42);
    assert.match(capturedSql, /body_richtext->'images'/);
    assert.match(capturedSql, /NOT EXISTS\s*\(/);
  } finally {
    (prisma as unknown as Record<string, unknown>).$queryRaw = origQueryRaw;
  }
});
