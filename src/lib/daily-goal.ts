import { prisma } from "./prisma";

// Daily study goal (FR-?? gamification, V1). Students set a personal per-day
// minutes target stored on Streak.dailyGoalMinutes; progress toward it is computed
// live on read from today's completed StudySessions. There is deliberately no cron
// job and no stored "minutes studied" counter — a stored counter would need
// backfilling, would drift from the session rows, and would need its own midnight
// rollover. Recomputing is cheap (one indexed query over a single day).

export const MIN_DAILY_GOAL_QUESTIONS = 5;
export const MAX_DAILY_GOAL_QUESTIONS = 500;
export const DEFAULT_DAILY_GOAL_QUESTIONS = 20;
export const DAILY_GOAL_QUESTION_PRESETS = [10, 20, 30, 50, 100, 150, 200] as const;

export const MIN_DAILY_GOAL_MINUTES = 5;
export const MAX_DAILY_GOAL_MINUTES = 600;
// Shared with the SQL duration clamp in GET /api/progress/qcm-stats
// (COALESCE(time_limit_seconds, 7200)) — change both together.
export const MAX_UNTIMED_SESSION_SECONDS = 7200;
export const IN_PROGRESS_SECONDS_PER_ATTEMPT = 45;
export const MAX_IN_PROGRESS_SECONDS_PER_DAY = 60 * 60;

// Mirrors the DB default on streaks.daily_goal_minutes (see migration
// 20260101000011_add_daily_goal_minutes). Used when a user has no Streak row yet, so
// that a student who has never completed a session still sees the same goal they
// would get the moment their first row is created.
export const DEFAULT_DAILY_GOAL_MINUTES = 20;

// Day boundaries are UTC, matching Streak.lastActiveDate's @db.Date column and the
// streak bookkeeping in src/routes/sessions.routes.ts (startOfUtcDay/daysBetweenUtc).
// This MUST stay consistent with that file: if goal-progress and streak-increment
// disagreed about where "today" starts, a session could extend the streak while not
// counting toward the goal (or vice versa).
export function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

// Streak.lastActiveDate is NOT NULL with no default, so a row created by the goal
// endpoints (before the user has ever completed a session) has to put *something*
// there. A far-past sentinel is used rather than "today": writing today would make
// daysBetweenUtc return 0 on the user's first session submit, which
// updateStreakForUser reads as "already active today" and would leave
// currentStreakDays at 0 — silently swallowing the first day of their streak.
// With the sentinel the gap is >= 2 days, so the first submit correctly starts the
// streak at 1. serializeLastActiveDate() keeps the sentinel out of API responses.
export const NEVER_ACTIVE_DATE = new Date(Date.UTC(1970, 0, 1));

// currentStreakDays is only ever set to >= 1 by updateStreakForUser, so a row still
// sitting at 0 is by definition one created by the goal endpoints with the sentinel
// date and no session activity yet. Report that as null rather than leaking 1970.
export function serializeLastActiveDate(
  streak: { currentStreakDays: number; lastActiveDate: Date } | null
): Date | null {
  if (!streak || streak.currentStreakDays <= 0) {
    return null;
  }
  return streak.lastActiveDate;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Streak.currentStreakDays is only rewritten on session submit, so a student who stops
// studying keeps the stored value forever. Every read surface goes through this so a
// streak whose last active UTC day is before yesterday reads as broken (0) — the same
// gap rule updateStreakForUser applies when the next session resets it.
export function computeLiveStreakDays(
  streak: { currentStreakDays: number; lastActiveDate: Date } | null,
  now = new Date()
): number {
  if (!streak || streak.currentStreakDays <= 0) {
    return 0;
  }
  const gapDays = Math.round(
    (startOfUtcDay(now).getTime() - startOfUtcDay(streak.lastActiveDate).getTime()) / MS_PER_DAY
  );
  if (gapDays > 1) {
    return 0;
  }
  return streak.currentStreakDays;
}

export interface DailyQuestionGoalProgress {
  dailyGoalQuestions: number;
  todayQuestionsCount: number;
  progressPercent: number;
  goalMet: boolean;
}

export function computeDailyQuestionGoalProgress(
  dailyGoalQuestions: number,
  todayQuestionsCount: number
): DailyQuestionGoalProgress {
  const safeGoal = Math.max(1, Math.floor(dailyGoalQuestions));
  const safeCount = Math.max(0, Math.floor(todayQuestionsCount));
  const progressPercent = Math.min(100, Math.round((safeCount / safeGoal) * 100));
  return {
    dailyGoalQuestions: safeGoal,
    todayQuestionsCount: safeCount,
    progressPercent,
    goalMet: safeCount >= safeGoal,
  };
}

export interface DailyGoalProgress {
  dailyGoalQuestions: number;
  todayQuestionsCount: number;
  progressPercent: number;
  dailyGoalMinutes: number;
  minutesStudiedToday: number;
  goalMet: boolean;
  // Diagnostics — not part of any HTTP response body, used to gauge how often the
  // uncapped fallback below is taken.
  sessionsCountedToday: number;
  sessionsWithoutTimeLimit: number;
}

export interface DailyGoalSessionInput {
  startedAt: Date;
  completedAt: Date | null;
  timeLimitSeconds: number | null;
  answeredCount?: number;
}

export function computeDailyGoalProgress(
  dailyGoalMinutes: number,
  sessions: DailyGoalSessionInput[],
  inProgressAttemptsToday = 0,
  dailyGoalQuestions?: number,
  todayQuestionsCount?: number
): DailyGoalProgress {
  let totalSeconds = 0;
  let sessionsWithoutTimeLimit = 0;

  for (const session of sessions) {
    if (!session.completedAt) {
      continue; // Unreachable given the where clause; keeps TS honest about the nullable column.
    }

    // Floored at 0 defensively — a negative duration would mean clock skew or bad
    // data, and must never subtract from the day's total.
    const rawSeconds = Math.max(0, (session.completedAt.getTime() - session.startedAt.getTime()) / 1000);

    if (session.timeLimitSeconds === null) {
      sessionsWithoutTimeLimit += 1;
      const untimedCap =
        session.answeredCount !== undefined
          ? Math.min(MAX_UNTIMED_SESSION_SECONDS, Math.max(120, session.answeredCount * 90))
          : MAX_UNTIMED_SESSION_SECONDS;
      totalSeconds += Math.min(rawSeconds, untimedCap);
    } else {
      totalSeconds += Math.min(rawSeconds, session.timeLimitSeconds);
    }
  }

  // Count in-progress study today (answers submitted in uncompleted sessions) so
  // students don't stay stuck at 0 min until clicking "Terminer".
  const safeInProgressAttempts = Math.max(0, Math.floor(inProgressAttemptsToday));
  const inProgressSeconds = Math.min(
    MAX_IN_PROGRESS_SECONDS_PER_DAY,
    safeInProgressAttempts * IN_PROGRESS_SECONDS_PER_ATTEMPT
  );
  totalSeconds += inProgressSeconds;

  // Rounded once at the end rather than per session, and goalMet is compared against
  // the same rounded number that gets rendered — otherwise the UI could show "20/20"
  // while goalMet stayed false on a hidden fraction of a minute.
  const minutesStudiedToday = Math.round(totalSeconds / 60);
  const useQuestionGoal = dailyGoalQuestions !== undefined && todayQuestionsCount !== undefined;
  const qProgress = computeDailyQuestionGoalProgress(
    dailyGoalQuestions ?? dailyGoalMinutes,
    todayQuestionsCount ?? safeInProgressAttempts
  );

  return {
    dailyGoalQuestions: qProgress.dailyGoalQuestions,
    todayQuestionsCount: qProgress.todayQuestionsCount,
    progressPercent: useQuestionGoal
      ? qProgress.progressPercent
      : Math.min(100, Math.round((minutesStudiedToday / Math.max(1, dailyGoalMinutes)) * 100)),
    dailyGoalMinutes,
    minutesStudiedToday,
    goalMet: useQuestionGoal ? qProgress.goalMet : minutesStudiedToday >= dailyGoalMinutes,
    sessionsCountedToday: sessions.length,
    sessionsWithoutTimeLimit,
  };
}

// Measures actual questions answered today (attempts answered today) against
// Streak.dailyGoalQuestions (default 20), while still returning legacy minute fields
// for backward compatibility.
export async function getDailyGoalProgress(
  userId: string,
  existingStreak?: { dailyGoalQuestions?: number; dailyGoalMinutes: number } | null
): Promise<DailyGoalProgress> {
  const streak = existingStreak !== undefined ? existingStreak : await prisma.streak.findUnique({ where: { userId } });
  const dailyGoalQuestions = streak?.dailyGoalQuestions ?? DEFAULT_DAILY_GOAL_QUESTIONS;
  const dailyGoalMinutes = streak?.dailyGoalMinutes ?? DEFAULT_DAILY_GOAL_MINUTES;

  const dayStart = startOfUtcDay(new Date());
  const dayEnd = addUtcDays(dayStart, 1);

  const todayQuestionsCount = await prisma.attempt.count({
    where: {
      answeredAt: { gte: dayStart, lt: dayEnd },
      sessionQuestion: {
        session: { userId },
      },
    },
  });

  const qProgress = computeDailyQuestionGoalProgress(dailyGoalQuestions, todayQuestionsCount);

  return {
    dailyGoalQuestions: qProgress.dailyGoalQuestions,
    todayQuestionsCount: qProgress.todayQuestionsCount,
    progressPercent: qProgress.progressPercent,
    dailyGoalMinutes,
    minutesStudiedToday: qProgress.todayQuestionsCount,
    goalMet: qProgress.goalMet,
    sessionsCountedToday: 0,
    sessionsWithoutTimeLimit: 0,
  };
}
