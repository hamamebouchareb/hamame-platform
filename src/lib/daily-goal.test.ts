import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import {
  computeDailyGoalProgress,
  computeDailyQuestionGoalProgress,
  computeLiveStreakDays,
  DEFAULT_DAILY_GOAL_MINUTES,
  DEFAULT_DAILY_GOAL_QUESTIONS,
  getDailyGoalProgress,
  MAX_DAILY_GOAL_MINUTES,
  MAX_DAILY_GOAL_QUESTIONS,
  MAX_UNTIMED_SESSION_SECONDS,
  MIN_DAILY_GOAL_MINUTES,
  MIN_DAILY_GOAL_QUESTIONS,
} from "./daily-goal";
import { prisma } from "./prisma";
import { updateDailyGoal, updateGoalSchema } from "../routes/streaks.routes";

function session(
  durationSeconds: number,
  timeLimitSeconds: number | null,
  answeredCount?: number
) {
  const startedAt = new Date("2026-10-01T10:00:00.000Z");
  const completedAt = new Date(startedAt.getTime() + durationSeconds * 1000);
  return {
    startedAt,
    completedAt,
    timeLimitSeconds,
    ...(answeredCount !== undefined ? { answeredCount } : {}),
  };
}

describe("computeDailyGoalProgress", () => {
  it("clamps timed sessions to their declared timeLimitSeconds", () => {
    // Left open for 3 hours, but timeLimitSeconds is 15 min (900s)
    const res = computeDailyGoalProgress(20, [session(3 * 3600, 900)]);
    assert.equal(res.minutesStudiedToday, 15);
    assert.equal(res.goalMet, false);
    assert.equal(res.sessionsWithoutTimeLimit, 0);
  });

  it("caps untimed idle-tab sessions to MAX_UNTIMED_SESSION_SECONDS (120 min) when answeredCount is absent", () => {
    // Untimed session left open for 12 hours
    const res = computeDailyGoalProgress(DEFAULT_DAILY_GOAL_MINUTES, [session(12 * 3600, null)]);
    assert.equal(MAX_UNTIMED_SESSION_SECONDS, 7200);
    assert.equal(res.minutesStudiedToday, 120);
    assert.equal(res.goalMet, true);
    assert.equal(res.sessionsWithoutTimeLimit, 1);
  });

  it("caps untimed idle-tab sessions using answeredCount when provided", () => {
    // 4 hours elapsed, only 4 questions answered -> cap is max(120, 4*90) = 360s = 6 min
    const res = computeDailyGoalProgress(20, [session(4 * 3600, null, 4)]);
    assert.equal(res.minutesStudiedToday, 6);
    assert.equal(res.goalMet, false);

    // 4 hours elapsed, 1 question answered -> floor cap is 120s = 2 min
    const tiny = computeDailyGoalProgress(20, [session(4 * 3600, null, 1)]);
    assert.equal(tiny.minutesStudiedToday, 2);

    // 4 hours elapsed, 100 questions answered -> still bounded by 120 min
    const huge = computeDailyGoalProgress(20, [session(4 * 3600, null, 100)]);
    assert.equal(huge.minutesStudiedToday, 120);
  });

  it("does not inflate short untimed sessions up to the cap", () => {
    // Actual elapsed time is 3 min (180s), answeredCount cap would allow 15 min
    const res = computeDailyGoalProgress(20, [session(180, null, 10)]);
    assert.equal(res.minutesStudiedToday, 3);
    assert.equal(res.goalMet, false);
  });

  it("counts in-progress attempts today at 45s each, capped at 60 min/day", () => {
    // 10 in-progress attempts -> 450s = 7.5 min -> rounds to 8 min
    const res = computeDailyGoalProgress(20, [], 10);
    assert.equal(res.minutesStudiedToday, 8);
    assert.equal(res.goalMet, false);

    // 200 in-progress attempts -> capped at 60 min (3600s)
    const capped = computeDailyGoalProgress(20, [], 200);
    assert.equal(capped.minutesStudiedToday, 60);
    assert.equal(capped.goalMet, true);
  });

  it("combines completed sessions and in-progress attempts before rounding at goalMet boundary", () => {
    // 17 min completed (1020s) + 4 in-progress attempts (180s) = 1200s = 20 min -> goalMet true
    const exact = computeDailyGoalProgress(20, [session(1020, 1800)], 4);
    assert.equal(exact.minutesStudiedToday, 20);
    assert.equal(exact.goalMet, true);

    // 19 min 29s (1169s) -> rounds to 19 -> goalMet false
    const justUnder = computeDailyGoalProgress(20, [session(1169, 1800)]);
    assert.equal(justUnder.minutesStudiedToday, 19);
    assert.equal(justUnder.goalMet, false);

    // 19 min 30s (1170s) -> rounds to 20 -> goalMet true
    const roundsUp = computeDailyGoalProgress(20, [session(1170, 1800)]);
    assert.equal(roundsUp.minutesStudiedToday, 20);
    assert.equal(roundsUp.goalMet, true);
  });

  it("exposes daily goal bounds from 5 min up to 600 min (10h/day)", () => {
    assert.equal(MIN_DAILY_GOAL_MINUTES, 5);
    assert.equal(MAX_DAILY_GOAL_MINUTES, 600);
    const res = computeDailyGoalProgress(MAX_DAILY_GOAL_MINUTES, [session(3600, 3600)]);
    assert.equal(res.dailyGoalMinutes, 600);
    assert.equal(res.minutesStudiedToday, 60);
    assert.equal(res.goalMet, false);
  });
});

describe("computeLiveStreakDays", () => {
  const now = new Date("2026-12-21T09:30:00.000Z");

  it("returns the stored streak when the student was active today", () => {
    const streak = { currentStreakDays: 7, lastActiveDate: new Date("2026-12-21T00:00:00.000Z") };
    assert.equal(computeLiveStreakDays(streak, now), 7);
  });

  it("returns the stored streak when the student was last active yesterday", () => {
    const streak = { currentStreakDays: 7, lastActiveDate: new Date("2026-12-20T00:00:00.000Z") };
    assert.equal(computeLiveStreakDays(streak, now), 7);
    // Just before midnight UTC on the next day is still a 1-day gap
    assert.equal(computeLiveStreakDays(streak, new Date("2026-12-21T23:59:59.999Z")), 7);
  });

  it("returns 0 once at least one full UTC day was missed", () => {
    const twoDaysAgo = { currentStreakDays: 7, lastActiveDate: new Date("2026-12-19T00:00:00.000Z") };
    assert.equal(computeLiveStreakDays(twoDaysAgo, now), 0);
    const longAgo = { currentStreakDays: 42, lastActiveDate: new Date("2026-10-01T00:00:00.000Z") };
    assert.equal(computeLiveStreakDays(longAgo, now), 0);
  });

  it("returns 0 for a missing or zero streak", () => {
    assert.equal(computeLiveStreakDays(null, now), 0);
    assert.equal(
      computeLiveStreakDays({ currentStreakDays: 0, lastActiveDate: new Date("2026-12-21T00:00:00.000Z") }, now),
      0
    );
  });
});

describe("QCM daily goal (computeDailyQuestionGoalProgress + updateGoalSchema + updateDailyGoal)", () => {
  it("counts answered questions today against dailyGoalQuestions and flips goalMet at boundary", () => {
    assert.equal(MIN_DAILY_GOAL_QUESTIONS, 5);
    assert.equal(MAX_DAILY_GOAL_QUESTIONS, 500);
    assert.equal(DEFAULT_DAILY_GOAL_QUESTIONS, 20);

    const under = computeDailyQuestionGoalProgress(50, 14);
    assert.equal(under.dailyGoalQuestions, 50);
    assert.equal(under.todayQuestionsCount, 14);
    assert.equal(under.progressPercent, 28);
    assert.equal(under.goalMet, false);

    const exact = computeDailyQuestionGoalProgress(50, 50);
    assert.equal(exact.progressPercent, 100);
    assert.equal(exact.goalMet, true);

    const over = computeDailyQuestionGoalProgress(50, 75);
    assert.equal(over.progressPercent, 100);
    assert.equal(over.goalMet, true);
  });

  it("updateGoalSchema accepts presets (50) and custom values (75, 250) and rejects < 5 or > 500", () => {
    for (const valid of [5, 10, 50, 75, 250, 500]) {
      assert.equal(updateGoalSchema.safeParse({ dailyGoalQuestions: valid }).success, true);
    }
    for (const invalid of [0, 4, -10, 501, 1000, 12.5]) {
      assert.equal(updateGoalSchema.safeParse({ dailyGoalQuestions: invalid }).success, false);
    }
    assert.equal(updateGoalSchema.safeParse({}).success, false);
  });

  it("updateDailyGoal persists dailyGoalQuestions and getDailyGoalProgress counts today's attempts (Prisma stubbed)", async () => {
    const target = prisma as unknown as Record<string, unknown>;
    const prevStreak = Object.getOwnPropertyDescriptor(target, "streak");
    const prevAttempt = Object.getOwnPropertyDescriptor(target, "attempt");

    let savedQuestions = 0;
    Object.defineProperty(target, "streak", {
      value: {
        upsert: async (args: { update: { dailyGoalQuestions: number } }) => {
          savedQuestions = args.update.dailyGoalQuestions;
          return { dailyGoalQuestions: savedQuestions, dailyGoalMinutes: 20 };
        },
        findUnique: async () => ({ dailyGoalQuestions: 75, dailyGoalMinutes: 20 }),
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(target, "attempt", {
      value: {
        count: async () => 75,
      },
      configurable: true,
      writable: true,
    });

    try {
      let statusCode = 0;
      let payload: unknown = null;
      const req = {
        auth: { userId: "11111111-1111-4111-8111-111111111111" },
        body: { dailyGoalQuestions: 75 },
      } as unknown as Request;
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

      await updateDailyGoal(req, res, (err) => {
        if (err) throw err;
      });
      assert.equal(statusCode, 200);
      assert.equal(savedQuestions, 75);
      assert.equal((payload as { goal: { dailyGoalQuestions: number } }).goal.dailyGoalQuestions, 75);

      const progress = await getDailyGoalProgress("11111111-1111-4111-8111-111111111111");
      assert.equal(progress.dailyGoalQuestions, 75);
      assert.equal(progress.todayQuestionsCount, 75);
      assert.equal(progress.progressPercent, 100);
      assert.equal(progress.goalMet, true);
    } finally {
      if (prevStreak) Object.defineProperty(target, "streak", prevStreak);
      else delete target.streak;
      if (prevAttempt) Object.defineProperty(target, "attempt", prevAttempt);
      else delete target.attempt;
    }
  });
});
