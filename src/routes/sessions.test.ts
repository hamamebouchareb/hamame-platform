import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "@prisma/client";
import type { UserEntitlements } from "../lib/entitlements";
import type { PackConfigRow } from "../lib/pack-scope";
import {
  buildSessionForUser,
  completeSessionInTransaction,
  computeContinuationForSession,
  formatSessionAttempt,
  formatSessionResult,
} from "./sessions.routes";
import { accumulateSittingFacultyRow } from "./questions.routes";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";

const userEnt: UserEntitlements = {
  isFullPro: false,
  grants: [],
  unlockedYearIds: [],
  unlockedModuleIds: [],
  unlockedFacultyIds: [],
  unlockedSittingFaculties: [],
  dailyQuotaRemaining: 0,
  dailyQuotaLimit: 20,
  dailyQuotaUsed: 20,
  canUseAdvancedFilters: false,
};

function access(accessMode: PackConfigRow["accessMode"]) {
  const configKey = "externat-y4";
  const config = { configKey, accessMode, price1MonthDzd: null, price3MonthsDzd: null, price1YearDzd: null };
  return { userEnt, premiumScope: null, configsMap: new Map([[configKey, config]]) };
}

const receipt = {
  id: "attempt",
  sessionQuestionId: "sq",
  selectedOptionIds: ["b"],
  freeTextAnswer: null,
  answeredAt: new Date("2026-12-01T00:00:00Z"),
};
const attempt = { ...receipt, isCorrect: false, flaggedForReview: false };
const question = {
  examYear: 2024,
  sittingLabel: "Alger 2024",
  packFaculties: [] as string[],
  category: "Cardiologie",
  unit: {
    name: "Unit",
    moduleId: "module",
    module: {
      name: "Module",
      yearId: "year",
      year: { label: "Year 4", facultyId: "faculty", faculty: { slug: "medicine" } },
    },
  },
  options: [
    { id: "a", bodyText: "First", orderIndex: 0, isCorrect: true },
    { id: "b", bodyText: "Second", orderIndex: 1, isCorrect: false },
  ],
  explanationRichtext: { text: "Correction", images: ["correction.png"] },
};

test("exam replies are receipts only, even for an unrestricted viewer", () => {
  const full = { ...access("free"), userEnt: { ...userEnt, isFullPro: true } };
  assert.deepEqual(formatSessionAttempt("exam", attempt, question, full), receipt);
});

test("practice returns feedback for free packs, but no key or correctness after a lock", () => {
  assert.deepEqual(formatSessionAttempt("practice", attempt, question, access("free")), {
    ...receipt, isCorrect: false, correctOptionIds: ["a"],
    explanation: question.explanationRichtext, explanationLocked: false,
  });
  for (const mode of ["premium", "hidden"] as const) {
    assert.deepEqual(formatSessionAttempt("practice", attempt, question, access(mode)), {
      ...receipt, explanation: null, explanationLocked: true,
    });
  }
});

test("results recheck each question, preserving free annales alongside locked paid content", () => {
  const row = {
    sq_id: "sq", presented_order: 1, option_order: ["b", "a"],
    question_id: "q", question_type: "QCM", question_source: "official_exam", question_difficulty: null,
    exam_year: question.examYear, category: question.category, sitting_label: question.sittingLabel,
    module_id: "module", unit_id: "unit-1", year_id: "year", year_label: "Year 4", faculty_id: "faculty", faculty_slug: "medicine",
    body_richtext: { images: ["prompt.png"] }, explanation_richtext: question.explanationRichtext,
    has_attempt: true, selected_option_ids: ["b"], free_text_answer: null, is_correct: false,
  };
  const viewer = access("premium");
  const part = { id: "part", partOrder: 1, promptText: "Prompt", expectedAnswerText: "Solution" };
  const locked = formatSessionResult(viewer, row, question.options, [part]);
  assert.deepEqual(locked.studentAnswer, { selectedOptionIds: ["b"], freeTextAnswer: null });
  assert.equal(locked.explanationLocked, true);
  assert.equal(locked.isCorrect, null);
  assert.equal(locked.explanation, null);
  assert.equal(locked.question.bodyRichtext, null);
  assert.deepEqual(locked.options, []);
  assert.deepEqual(locked.clinicalCaseParts, []);

  const annale = { ...row, year_label: "Résidanat", faculty_slug: "fac-alger", faculty_id: "alger" };
  const free = formatSessionResult(viewer, annale, question.options, []);
  assert.equal(free.explanationLocked, false);
  assert.equal(free.isCorrect, false);
  assert.deepEqual(free.question.bodyRichtext, annale.body_richtext);
  assert.deepEqual(free.explanation, question.explanationRichtext);
  assert.deepEqual(free.options, [question.options[1], question.options[0]]);
});

const session = { id: "session", userId: "student" };

// A sequential transaction double models what the second submit sees when
// it acquires the row lock, even if both requests initially saw an open exam.
function submission(settings: { isEnabled: boolean } | null) {
  let stored: { completedAt: Date | null; score: Prisma.Decimal | null } = { completedAt: null, score: null };
  const calls: string[] = [];
  const reviewWrites: unknown[][] = [];
  const tx = {
    async $queryRaw(strings: TemplateStringsArray) {
      const sql = strings.join("?");
      calls.push(sql);
      if (sql.includes("FROM study_sessions")) return [stored];
      if (sql.includes("FROM session_questions")) return [
        { question_id: "wrong", question_type: "QCM", has_attempt: true, is_correct: false },
        { question_id: "right", question_type: "QCS", has_attempt: true, is_correct: true },
        { question_id: "blank", question_type: "QCM", has_attempt: false, is_correct: null },
        { question_id: "wrong2", question_type: "QCS", has_attempt: true, is_correct: false },
        { question_id: "manual", question_type: "QROC", has_attempt: true, is_correct: null },
      ];
      if (sql.includes('INSERT INTO "streaks"')) return [{ current_streak_days: 1 }];
      if (sql.includes('FROM "points_accounts"')) return [{ balance: 0, earned_total: 0, spent_total: 0 }];
      if (sql.includes('INSERT INTO "points_ledger"')) return [];
      throw new Error("Unexpected query");
    },
    async $executeRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      const sql = strings.join("?");
      calls.push(sql);
      if (sql.includes('INSERT INTO "review_queue_items"')) reviewWrites.push(values);
      return 1;
    },
    studySession: {
      async update({ where, data }: { where: unknown; data: { completedAt: Date; score: number } }) {
        calls.push("complete");
        assert.deepEqual(where, { ...session, completedAt: null });
        stored = { completedAt: data.completedAt, score: new Prisma.Decimal(data.score) };
        return stored;
      },
    },
    badge: { async findMany() { calls.push("badges"); return []; } },
    reviewSettings: { async findUnique() { calls.push("settings"); return settings; } },
  } as unknown as Prisma.TransactionClient;
  return { submit: () => completeSessionInTransaction(tx, session), calls, reviewWrites };
}

test("missing settings enqueue only missed questions in one batch; a racing retry only reads the lock", async () => {
  const { submit, calls, reviewWrites } = submission(null);
  const first = await submit();
  assert.equal(first.score?.toNumber(), 25);
  assert.match(calls[0], /FOR UPDATE/);
  assert.match(calls[1], /ORDER BY a\.answered_at DESC, a\.id DESC\s+LIMIT 1/);
  assert.deepEqual(reviewWrites, [[session.userId, first.completedAt, ["wrong", "wrong2"]]]);
  assert.match(calls.join("\n"), /ON CONFLICT \("user_id", "question_id"\) DO NOTHING/);
  assert.doesNotMatch(calls.join("\n"), /flashcard/i);
  const previous = calls.length;
  assert.deepEqual(await submit(), first);
  assert.deepEqual(calls.slice(previous), [calls[0]]);
  assert.equal(reviewWrites.length, 1);
});

test("accumulateSittingFacultyRow counts both sitting_label and pack_faculties without double-counting", () => {
  const counts = new Map<string, number>();
  const unspec1 = accumulateSittingFacultyRow("Constantine 2024", "Constantine|Béjaïa", 1, counts);
  assert.equal(unspec1, 0);
  assert.equal(counts.get("Constantine"), 1);
  assert.equal(counts.get("Béjaïa"), 1);

  const unspec2 = accumulateSittingFacultyRow(null, null, 3, counts);
  assert.equal(unspec2, 3);
});

test("computeContinuationForSession scopes remaining count to student's entitled faculty pack", async () => {
  let capturedSql = "";
  let capturedValues: unknown[] = [];
  const fakeDb = {
    async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      const built = Prisma.sql(strings, ...values);
      capturedSql = built.strings.join("?");
      capturedValues = [...built.values];
      return [{ remaining: 0n }];
    },
  } as unknown as Pick<typeof prisma, "$queryRaw">;

  const singleFacultyEnt: UserEntitlements = {
    ...userEnt,
    grants: [
      {
        kind: "externat_year_faculty",
        yearIds: ["year-4"],
        yearLabel: "Year 4",
        sittingFaculty: "Béjaïa",
        moduleIds: [],
      },
    ],
    unlockedYearIds: ["year-4"],
    unlockedFacultyIds: ["fac-bejaia-id"],
    unlockedSittingFaculties: ["Béjaïa"],
  };
  const viewerAccess = {
    userEnt: singleFacultyEnt,
    premiumScope: null,
    configsMap: new Map<string, PackConfigRow>([
      [
        "externat-y4",
        {
          configKey: "externat-y4",
          accessMode: "premium",
          price1MonthDzd: null,
          price3MonthsDzd: null,
          price1YearDzd: null,
        },
      ],
    ]),
  };

  const continuation = await computeContinuationForSession(fakeDb, {
    userId: "11111111-1111-4111-8111-111111111111",
    viewerUniversityId: null,
    scopeByModule: true,
    sessionModuleIds: ["22222222-2222-4222-8222-222222222222"],
    sessionUnitIds: ["33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"],
    access: viewerAccess,
  });

  // When 0 accessible unanswered questions remain, continuation is null (button hidden).
  assert.equal(continuation, null);
  // SQL must include the single-faculty pack_faculties entitlement filter.
  assert.match(capturedSql, /ANY\(q\.pack_faculties\)/);
  assert.ok(capturedValues.includes("Béjaïa"));
});

async function withPrismaModelStubs(
  stubs: Record<string, Record<string, unknown>>,
  fn: () => Promise<void>
): Promise<void> {
  const target = prisma as unknown as Record<string, unknown>;
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const [k, v] of Object.entries(stubs)) {
    prev.set(k, Object.getOwnPropertyDescriptor(target, k));
    Object.defineProperty(target, k, { value: v, configurable: true, writable: true });
  }
  try {
    await fn();
  } finally {
    for (const [k, desc] of prev.entries()) {
      if (desc) Object.defineProperty(target, k, desc);
      else delete target[k];
    }
  }
}

test("buildSessionForUser with onlyFavorites: true throws 400 NO_MATCHING_QUESTIONS when student has no favorites", async () => {
  await withPrismaModelStubs(
    {
      user: { findUnique: async () => ({ universityId: null }) },
      note: { findMany: async () => [] },
    },
    async () => {
      await assert.rejects(
        () =>
          buildSessionForUser("11111111-1111-4111-8111-111111111111", {
            name: "Favs",
            mode: "practice",
            onlyFavorites: true,
            size: 10,
            enforceDailyLimit: false,
          }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 400 &&
          err.code === "NO_MATCHING_QUESTIONS"
      );
    }
  );
});

test("buildSessionForUser with onlyFavorites: true restricts question fetch to favorited questionIds", async () => {
  const favQid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  let capturedWhere: Record<string, unknown> | null = null;
  await withPrismaModelStubs(
    {
      user: { findUnique: async () => ({ universityId: null }) },
      note: { findMany: async () => [{ questionId: favQid }] },
      question: {
        findMany: async ({ where }: { where: Record<string, unknown> }) => {
          capturedWhere = where;
          return [];
        },
      },
    },
    async () => {
      await assert.rejects(
        () =>
          buildSessionForUser("11111111-1111-4111-8111-111111111111", {
            name: "Favs",
            mode: "practice",
            onlyFavorites: true,
            size: 10,
            enforceDailyLimit: false,
          }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 400 &&
          err.code === "NO_MATCHING_QUESTIONS"
      );
      assert.deepEqual((capturedWhere as { id?: { in?: string[] } } | null)?.id?.in, [favQid]);
    }
  );
});

test("buildSessionForUser throws 400 NO_MATCHING_QUESTIONS and never creates a 0-question session", async () => {
  let createCalled = false;
  await withPrismaModelStubs(
    {
      user: { findUnique: async () => ({ universityId: null }) },
      question: { findMany: async () => [] },
      studySession: {
        create: async () => {
          createCalled = true;
          throw new Error("studySession.create must not be called for 0 questions");
        },
      },
    },
    async () => {
      await assert.rejects(
        () =>
          buildSessionForUser("11111111-1111-4111-8111-111111111111", {
            name: "Empty filter combo",
            mode: "practice",
            categories: ["Cardiologie"],
            size: 20,
            enforceDailyLimit: false,
          }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 400 &&
          err.code === "NO_MATCHING_QUESTIONS"
      );
      assert.equal(createCalled, false);
    }
  );
});

test("explicit opt-out suppresses the queue without changing the score; opt-in retains it", async () => {
  for (const isEnabled of [false, true]) {
    const { submit, reviewWrites } = submission({ isEnabled });
    assert.equal((await submit()).score?.toNumber(), 25);
    assert.equal(reviewWrites.length, isEnabled ? 1 : 0);
  }
});

test("buildSessionForUser with withImagesOnly: true throws 400 NO_MATCHING_QUESTIONS when no image questions match", async () => {
  const target = prisma as unknown as Record<string, unknown>;
  const origQueryRaw = prisma.$queryRaw;
  target.$queryRaw = async () => [];
  try {
    await withPrismaModelStubs(
      {
        user: { findUnique: async () => ({ universityId: null }) },
      },
      async () => {
        await assert.rejects(
          () =>
            buildSessionForUser("11111111-1111-4111-8111-111111111111", {
              name: "Images only",
              mode: "practice",
              withImagesOnly: true,
              size: 10,
              enforceDailyLimit: false,
            }),
          (err: unknown) =>
            err instanceof ApiError &&
            err.statusCode === 400 &&
            err.code === "NO_MATCHING_QUESTIONS" &&
            err.message === "Aucune question avec image ne correspond à ce filtre."
        );
      }
    );
  } finally {
    target.$queryRaw = origQueryRaw;
  }
});

test("buildSessionForUser with withImagesOnly: true restricts candidate fetch to matching image questionIds", async () => {
  const imgQid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const target = prisma as unknown as Record<string, unknown>;
  const origQueryRaw = prisma.$queryRaw;
  let capturedWhere: Record<string, unknown> | null = null;
  target.$queryRaw = async () => [{ id: imgQid }];
  try {
    await withPrismaModelStubs(
      {
        user: { findUnique: async () => ({ universityId: null }) },
        question: {
          findMany: async ({ where }: { where: Record<string, unknown> }) => {
            capturedWhere = where;
            return [];
          },
        },
      },
      async () => {
        await assert.rejects(
          () =>
            buildSessionForUser("11111111-1111-4111-8111-111111111111", {
              name: "Images only",
              mode: "practice",
              withImagesOnly: true,
              size: 10,
              enforceDailyLimit: false,
            }),
          (err: unknown) =>
            err instanceof ApiError &&
            err.statusCode === 400 &&
            err.code === "NO_MATCHING_QUESTIONS"
        );
        assert.deepEqual((capturedWhere as { id?: { in?: string[] } } | null)?.id?.in, [imgQid]);
      }
    );
  } finally {
    target.$queryRaw = origQueryRaw;
  }
});
