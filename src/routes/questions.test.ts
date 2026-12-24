import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { buildCoverageSql, getCoverage } from "./questions.routes";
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
