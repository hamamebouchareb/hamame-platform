import { NextFunction, Request, Response, Router } from "express";
import { validateParams } from "../middleware/validate";
import { uuidParam } from "../lib/common-schemas";
import { requireAuth } from "../middleware/auth";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { dailyGoalSessions } from "../jobs/dailyGoalSessions";
import {
  computeDailyGoalProgress,
  computeLiveStreakDays,
  DEFAULT_DAILY_GOAL_MINUTES,
  DEFAULT_DAILY_GOAL_QUESTIONS,
  startOfUtcDay,
} from "../lib/daily-goal";
import { resolveViewerUniversityId, universityScopeFilter } from "../lib/university-scope";

// docs/hamame_api_contract.md — "Progress & Dashboard" section.
// Spaced-repetition endpoints live under `/api/reviews/*` (reviews.routes.ts), not here.
const router = Router();

router.use(requireAuth);

const AUTO_GRADABLE_TYPES = ["QCM", "QCS"] as const;

// Predictive exam-readiness (PRD Version 2). Weights and bands are confirmed product
// decisions — do not re-derive. Consistency is streak capped at 30 days then scaled to
// 0–100 so it can never contribute more than its 0.2 weight even at very long streaks.
const READINESS_RECENT_WINDOW = 20;
const READINESS_MIN_ATTEMPTS = 5;
const READINESS_STREAK_CAP_DAYS = 30;
const READINESS_WEIGHTS = { recentAccuracy: 0.5, curriculumCoverage: 0.3, consistency: 0.2 } as const;

function toNumberOrNull(value: { toNumber: () => number } | null): number | null {
  return value === null ? null : value.toNumber();
}

function readinessLabel(score: number): "Needs work" | "On track" | "Exam ready" {
  if (score <= 40) return "Needs work";
  if (score <= 70) return "On track";
  return "Exam ready";
}

// The last N gradable answers, newest first, under the shared accuracy rule:
// completed sessions, QCM/QCS only, newest attempt per session_question. Shared by
// /readiness and /qcm-stats so their "last 20 answers" can never disagree.
async function fetchRecentGradableAttempts(
  userId: string,
  limit: number
): Promise<{ is_correct: boolean | null; unit_id: string }[]> {
  return prisma.$queryRaw<{ is_correct: boolean | null; unit_id: string }[]>`
    SELECT latest.is_correct, latest.unit_id
    FROM (
      SELECT DISTINCT ON (sq.id) a.is_correct, a.answered_at, q.unit_id
      FROM attempts a
      JOIN session_questions sq ON sq.id = a.session_question_id
      JOIN study_sessions s ON s.id = sq.session_id
      JOIN questions q ON q.id = sq.question_id
      WHERE s.user_id = ${userId}::uuid
        AND s.completed_at IS NOT NULL
        AND q.type IN ('QCM', 'QCS')
      ORDER BY sq.id, a.answered_at DESC
    ) latest
    ORDER BY latest.answered_at DESC
    LIMIT ${limit}`;
}

// GET /api/progress/me — streak, score, accuracy, activity history.
//
// The payload builder below is a standalone EXPORT so the friend-profile
// endpoint (GET /api/users/:id/profile, users.routes.ts) can serve the EXACT
// same progress surface for a friend — one implementation, so "my dashboard"
// and "a friend's page" can never disagree. `accuracy` follows the shared
// gradable-attempt rule (completed sessions, QCM/QCS, newest attempt per
// session_question) so it matches /readiness, /qcm-stats and /by-module.
export async function buildProgressSummary(userId: string) {
  const dayStart = startOfUtcDay(new Date());
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

  // Sequential awaits only — a Promise.all here held up to 7 session-pooler
  // connections per dashboard load and starved Supabase into 408 timeouts.
  // Every scalar read is folded into ONE statement (one connection); the
  // streak LEFT JOIN yields NULL columns when the user has no streak row yet.
  const summaryRows = await prisma.$queryRaw<
    {
      current_streak_days: number | null;
      longest_streak_days: number | null;
      last_active_date: Date | null;
      daily_goal_minutes: number | null;
      daily_goal_questions: number | null;
      completed_sessions: number;
      average_score: number | null;
      gradable_total: number;
      gradable_correct: number;
      in_progress_attempts_today: number;
      attempts_today: number;
    }[]
  >`
    WITH session_stats AS (
      SELECT
        COUNT(*)::int AS completed_sessions,
        AVG(score)::float8 AS average_score
      FROM study_sessions
      WHERE user_id = ${userId}::uuid
        AND completed_at IS NOT NULL
    ),
    latest_gradable AS (
      SELECT DISTINCT ON (sq.id) a.is_correct
      FROM attempts a
      JOIN session_questions sq ON sq.id = a.session_question_id
      JOIN study_sessions s ON s.id = sq.session_id
      JOIN questions q ON q.id = sq.question_id
      WHERE s.user_id = ${userId}::uuid
        AND s.completed_at IS NOT NULL
        AND q.type IN ('QCM', 'QCS')
      ORDER BY sq.id, a.answered_at DESC
    ),
    gradable AS (
      SELECT
        COUNT(*)::int AS gradable_total,
        COUNT(*) FILTER (WHERE is_correct IS TRUE)::int AS gradable_correct
      FROM latest_gradable
    ),
    in_progress AS (
      SELECT
        COUNT(*) FILTER (WHERE s.completed_at IS NULL)::int AS in_progress_attempts_today,
        COUNT(*)::int AS attempts_today
      FROM attempts a
      JOIN session_questions sq ON sq.id = a.session_question_id
      JOIN study_sessions s ON s.id = sq.session_id
      WHERE s.user_id = ${userId}::uuid
        AND a.answered_at >= ${dayStart.toISOString()}::timestamptz
        AND a.answered_at < ${dayEnd.toISOString()}::timestamptz
    )
    SELECT
      st.current_streak_days,
      st.longest_streak_days,
      st.last_active_date,
      st.daily_goal_minutes,
      st.daily_goal_questions,
      ss.completed_sessions,
      ss.average_score,
      g.gradable_total,
      g.gradable_correct,
      ip.in_progress_attempts_today,
      ip.attempts_today
    FROM session_stats ss
    CROSS JOIN gradable g
    CROSS JOIN in_progress ip
    LEFT JOIN streaks st ON st.user_id = ${userId}::uuid`;
  const summary = summaryRows[0];

  const recentSessions = await prisma.studySession.findMany({
    where: { userId, completedAt: { not: null } },
    orderBy: { completedAt: "desc" },
    take: 5,
    select: { id: true, name: true, mode: true, score: true, completedAt: true },
  });

  const recentProgress = await prisma.progress.findMany({
    where: { userId, lessonId: { not: null } },
    orderBy: { lastStudiedAt: "desc" },
    take: 5,
    select: { lessonId: true, lastStudiedAt: true, lesson: { select: { title: true } } },
  });

  const todaySessions = await dailyGoalSessions([userId], dayStart, dayEnd);

  const totalCompletedSessions = summary?.completed_sessions ?? 0;
  const totalGradableAttempts = summary?.gradable_total ?? 0;
  const correctGradableAttempts = summary?.gradable_correct ?? 0;
  const inProgressAttemptsToday = summary?.in_progress_attempts_today ?? 0;
  const attemptsToday = summary?.attempts_today ?? 0;

  const accuracy =
    totalGradableAttempts > 0 ? Math.round((correctGradableAttempts / totalGradableAttempts) * 100) : null;

  const dailyGoal = computeDailyGoalProgress(
    summary?.daily_goal_minutes ?? DEFAULT_DAILY_GOAL_MINUTES,
    todaySessions.get(userId) ?? [],
    inProgressAttemptsToday,
    summary?.daily_goal_questions ?? DEFAULT_DAILY_GOAL_QUESTIONS,
    attemptsToday
  );

  const averageScore = summary?.average_score ?? null;
  const roundedAverageScore = averageScore === null ? null : Math.round(averageScore);

  const recentActivity = [
    ...recentSessions.map((session) => ({
      type: "session" as const,
      id: session.id,
      name: session.name,
      mode: session.mode,
      score: toNumberOrNull(session.score),
      at: session.completedAt as Date,
    })),
    ...recentProgress.map((progress) => ({
      type: "lesson" as const,
      lessonId: progress.lessonId as string,
      title: progress.lesson?.title ?? "Lesson",
      at: progress.lastStudiedAt,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  return {
    streak: {
      currentStreakDays: computeLiveStreakDays(
        summary && summary.current_streak_days !== null && summary.last_active_date !== null
          ? { currentStreakDays: summary.current_streak_days, lastActiveDate: summary.last_active_date }
          : null
      ),
      longestStreakDays: summary?.longest_streak_days ?? 0,
    },
    dailyGoal: {
      dailyGoalQuestions: dailyGoal.dailyGoalQuestions,
      todayQuestionsCount: dailyGoal.todayQuestionsCount,
      progressPercent: dailyGoal.progressPercent,
      goalMet: dailyGoal.goalMet,
      dailyGoalMinutes: dailyGoal.dailyGoalMinutes,
      minutesStudiedToday: dailyGoal.minutesStudiedToday,
    },
    totalCompletedSessions,
    averageScore: roundedAverageScore,
    accuracy,
    recentActivity,
  };
}

// Thin HTTP adapter over buildProgressSummary().
async function getMyProgress(req: Request, res: Response, next: NextFunction) {
  try {
    const progress = await buildProgressSummary(req.auth!.userId);
    res.status(200).json(progress);
  } catch (err) {
    next(err);
  }
}

router.get("/me", getMyProgress);

// GET /api/progress/readiness — predictive exam-readiness score (PRD V2).
//
// Pure aggregation over existing Attempt / Progress / Streak / Lesson rows — no new
// schema. Components are returned individually (0–100) so a future frontend can show a
// breakdown, not just the final number. Same sequential-await discipline as /me above
// (Section 4.9 pooler-concurrency lesson): never Promise.all here.
async function getExamReadiness(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { yearId: true },
    });

    if (!user) {
      throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
    }

    const recentAttempts = await fetchRecentGradableAttempts(userId, READINESS_RECENT_WINDOW);

    const streak = await prisma.streak.findUnique({ where: { userId } });

    const gradableAttemptCount = recentAttempts.length;
    const currentStreakDays = computeLiveStreakDays(streak);
    const consistency = Math.round(
      (Math.min(currentStreakDays, READINESS_STREAK_CAP_DAYS) / READINESS_STREAK_CAP_DAYS) * 100
    );

    // Curriculum coverage + recommendedNextSession share the same yearId &
    // viewerUniversityId scope, so resolve university once and reuse it for every
    // year-scoped query (still sequential awaits).
    let curriculumCoverage = 0;
    let recommendedNextSession:
      | { unitId: string; unitName: string; moduleName: string; source: "recent_incorrect" }
      | null = null;
    const firstRecentMiss = recentAttempts.find((attempt) => attempt.is_correct === false);

    if (user.yearId) {
      const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);

      // Curriculum coverage is primarily QCM unit coverage — most of the bank has no
      // published lessons, so lesson coverage alone pinned this component at 0.
      // Active unit = in the student's year, visible faculty, and holding at least one
      // approved, university-visible QCM/QCS question.
      const activeQcmUnitScope = {
        module: { yearId: user.yearId, year: { faculty: { rolloutStatus: { in: ["beta", "live"] } } } },
        questions: {
          some: {
            status: "approved",
            type: { in: [...AUTO_GRADABLE_TYPES] },
            AND: [universityScopeFilter(viewerUniversityId)],
          },
        },
      };

      const activeQcmUnits = await prisma.unit.count({ where: activeQcmUnitScope });

      const practicedUnits = await prisma.unit.count({
        where: {
          AND: [
            activeQcmUnitScope,
            {
              questions: {
                some: {
                  type: { in: [...AUTO_GRADABLE_TYPES] },
                  sessionQuestions: {
                    some: {
                      session: { userId, completedAt: { not: null } },
                      attempts: { some: {} },
                    },
                  },
                },
              },
            },
          ],
        },
      });

      const unitRow = firstRecentMiss
        ? await prisma.unit.findFirst({
            where: {
              id: firstRecentMiss.unit_id,
              module: { yearId: user.yearId, year: { faculty: { rolloutStatus: { in: ["beta", "live"] } } } },
              questions: { some: { status: "approved", AND: [universityScopeFilter(viewerUniversityId)] } },
            },
            select: { name: true, module: { select: { name: true } } },
          })
        : null;

      if (activeQcmUnits > 0) {
        curriculumCoverage = Math.round((practicedUnits / activeQcmUnits) * 100);
      } else {
        const lessonScope = {
          unit: { module: { yearId: user.yearId } },
          currentVersionId: { not: null },
          AND: [universityScopeFilter(viewerUniversityId)],
        };
        const lessonsInCurriculum = await prisma.lesson.count({ where: lessonScope });
        if (lessonsInCurriculum > 0) {
          const attemptedLessons = await prisma.lesson.count({
            where: { ...lessonScope, progress: { some: { userId } } },
          });
          curriculumCoverage = Math.round((attemptedLessons / lessonsInCurriculum) * 100);
        }
      }

      if (firstRecentMiss && unitRow) {
        recommendedNextSession = {
          unitId: firstRecentMiss.unit_id,
          unitName: unitRow.name,
          moduleName: unitRow.module.name,
          source: "recent_incorrect",
        };
      }
    }

    // Not enough data for a meaningful accuracy signal — withhold the composite score
    // rather than return a misleading number built on a near-empty window. Coverage and
    // consistency are still returned so a future UI can show "open more questions" without
    // hiding the rest of the student's progress.
    if (gradableAttemptCount < READINESS_MIN_ATTEMPTS) {
      res.status(200).json({
        insufficientData: true,
        score: null,
        label: null,
        components: {
          recentAccuracy: null,
          curriculumCoverage,
          consistency,
        },
        gradableAttemptCount,
        minAttemptsRequired: READINESS_MIN_ATTEMPTS,
        recommendedNextSession,
      });
      return;
    }

    const correctCount = recentAttempts.filter((attempt) => attempt.is_correct === true).length;
    const recentAccuracy = Math.round((correctCount / gradableAttemptCount) * 100);

    const score = Math.round(
      READINESS_WEIGHTS.recentAccuracy * recentAccuracy +
        READINESS_WEIGHTS.curriculumCoverage * curriculumCoverage +
        READINESS_WEIGHTS.consistency * consistency
    );

    res.status(200).json({
      insufficientData: false,
      score,
      label: readinessLabel(score),
      components: {
        recentAccuracy,
        curriculumCoverage,
        consistency,
      },
      gradableAttemptCount,
      minAttemptsRequired: READINESS_MIN_ATTEMPTS,
      recommendedNextSession,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/readiness", getExamReadiness);

// GET /api/progress/qcm-stats — real counts for the profile page's "Statistiques QCM"
// grid. Every number is a DB aggregation (count/aggregate/$queryRaw), never an
// application-layer loop: this runs on every profile load. Answer counts and
// accuracyRecent20 follow the shared gradable rule (QCM/QCS in completed sessions,
// newest attempt per session_question), and accuracyRecent20 is the exact same query
// as /readiness's recentAccuracy, so the surfaces can never disagree.
// Sequential awaits throughout — pooler-concurrency discipline (see /me above).
async function getQcmStats(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;

    const sessionsCompleted = await prisma.studySession.count({
      where: { userId, completedAt: { not: null } },
    });

    const mockExamsCompleted = await prisma.studySession.count({
      where: {
        userId,
        completedAt: { not: null },
        OR: [
          { isOfficialMock: true },
          { mode: "exam" },
          { timeLimitSeconds: { not: null } },
        ],
      },
    });

    // Attempts have no direct userId — they belong to the user through their session.
    // Same shared gradable rule as /me's accuracy: one row per session_question.
    const answerTotals = await prisma.$queryRaw<{ total: number; correct: number; incorrect: number }[]>`
      WITH latest_gradable AS (
        SELECT DISTINCT ON (sq.id) a.is_correct
        FROM attempts a
        JOIN session_questions sq ON sq.id = a.session_question_id
        JOIN study_sessions s ON s.id = sq.session_id
        JOIN questions q ON q.id = sq.question_id
        WHERE s.user_id = ${userId}::uuid
          AND s.completed_at IS NOT NULL
          AND q.type IN ('QCM', 'QCS')
        ORDER BY sq.id, a.answered_at DESC
      )
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE is_correct IS TRUE)::int AS correct,
        COUNT(*) FILTER (WHERE is_correct IS FALSE)::int AS incorrect
      FROM latest_gradable`;
    const totalQuestionsAnswered = answerTotals[0]?.total ?? 0;
    const correctCount = answerTotals[0]?.correct ?? 0;
    const incorrectCount = answerTotals[0]?.incorrect ?? 0;

    const recentGradable = await fetchRecentGradableAttempts(userId, READINESS_RECENT_WINDOW);
    const recentCorrect = recentGradable.filter((attempt) => attempt.is_correct === true).length;
    const accuracyRecent20 =
      recentGradable.length > 0 ? Math.round((recentCorrect / recentGradable.length) * 100) : null;

    // Durations are computed entirely in SQL (EXTRACT(EPOCH FROM ...)) and clamped to
    // time_limit_seconds (or MAX_UNTIMED_SESSION_SECONDS = 7200s for untimed sessions)
    // so sessions left open overnight never inflate average/longest stats.
    const durations = await prisma.$queryRaw<{ longest_seconds: number | null; average_seconds: number | null }[]>`
      SELECT
        MAX(LEAST(GREATEST(0, EXTRACT(EPOCH FROM (completed_at - started_at))), COALESCE(time_limit_seconds, 7200)))::int AS longest_seconds,
        AVG(LEAST(GREATEST(0, EXTRACT(EPOCH FROM (completed_at - started_at))), COALESCE(time_limit_seconds, 7200)))::int AS average_seconds
      FROM study_sessions
      WHERE user_id = ${userId}::uuid AND completed_at IS NOT NULL`;

    const streak = await prisma.streak.findUnique({
      where: { userId },
      select: { longestStreakDays: true },
    });

    res.status(200).json({
      sessionsCompleted,
      totalQuestionsAnswered,
      correctCount,
      incorrectCount,
      accuracyRecent20,
      mockExamsCompleted,
      longestSessionDurationSeconds: durations[0]?.longest_seconds ?? 0,
      averageSessionDurationSeconds: durations[0]?.average_seconds ?? 0,
      streakRecord: streak?.longestStreakDays ?? 0,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/qcm-stats", getQcmStats);

// GET /api/progress/modules/:id — per-module tracking, FR-23.
async function getModuleProgress(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { id } = req.params;

    const courseModule = await prisma.module.findUnique({ where: { id }, select: { id: true } });
    if (!courseModule) {
      throw new ApiError(404, "MODULE_NOT_FOUND", "No module exists with this id.");
    }

    const totalLessons = await prisma.lesson.count({ where: { unit: { moduleId: id } } });

    const completedCount = await prisma.lesson.count({
      where: { unit: { moduleId: id }, progress: { some: { userId } } },
    });

    const percentage = totalLessons > 0 ? Math.round((completedCount / totalLessons) * 100) : 0;

    res.status(200).json({
      moduleId: id,
      totalLessons,
      completedLessons: completedCount,
      percentage,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/modules/:id", validateParams(uuidParam("id")), getModuleProgress);

// GET /api/progress/by-module — per-module PERFORMANCE breakdown (accuracy),
// the companion to /modules/:id's COMPLETION tracking (lessons viewed).
// One row per module in the student's own faculty+year (no faculty/year on
// the profile → empty list, not an error — same convention as /readiness's
// coverage). aggregation rules, shared with the other accuracy surfaces:
//   - gradable types only (QCM/QCS — QROC/clinical never enter either side),
//   - completed sessions only (same gate as /readiness recentAccuracy),
//   - newest attempt per session_question (same dedup rule the scorer uses),
//   - denominator = answered attempts only (unanswered questions excluded,
//     same convention as /qcm-stats and /readiness).
// Completion columns reuse /modules/:id's exact semantics (all lessons under
// the module count toward the total, Progress rows mark viewed) so the two
// endpoints can never disagree; a module with no lessons falls back to QCM
// completion (unique questions answered / approved questions) so its bar still
// moves. Everything aggregates in one SQL statement —
// no application-layer loops, no N+1 — with sequential-await discipline kept
// trivially (single query).
async function getPerformanceByModule(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;

    const viewer = await prisma.user.findUnique({
      where: { id: userId },
      select: { facultyId: true, yearId: true },
    });
    if (!viewer?.facultyId || !viewer?.yearId) {
      res.status(200).json({ modules: [] });
      return;
    }

    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);

    // totalQuestions / uniqueQuestionsAnswered count approved, university-visible
    // QCM/QCS questions only (the bank the student can actually draw from), so the
    // QCM completion ratio can't exceed 100%. The university predicate is the SQL form
    // of universityScopeFilter: a null viewer university makes `= NULL` match nothing,
    // leaving global-only.
    const rows = await prisma.$queryRaw<
      {
        module_id: string;
        module_name: string;
        year_id: string;
        year_label: string;
        total_lessons: number;
        completed_lessons: number;
        answered: number;
        correct: number;
        total_questions: number;
        unique_questions_answered: number;
      }[]
    >`
      WITH latest AS (
        SELECT DISTINCT ON (sq.id)
          sq.id AS sq_id,
          sq.question_id AS question_id,
          a.is_correct AS is_correct,
          (a.id IS NOT NULL) AS has_attempt
        FROM session_questions sq
        JOIN study_sessions s ON s.id = sq.session_id
        LEFT JOIN attempts a ON a.session_question_id = sq.id
        WHERE s.user_id = ${userId}::uuid
          AND s.completed_at IS NOT NULL
        ORDER BY sq.id, a.answered_at DESC NULLS LAST
      )
      SELECT
        m.id AS module_id,
        m.name AS module_name,
        y.id AS year_id,
        y.label AS year_label,
        COUNT(DISTINCT les.id)::int AS total_lessons,
        COUNT(DISTINCT pr.lesson_id)::int AS completed_lessons,
        COUNT(DISTINCT l.sq_id) FILTER (WHERE l.is_correct IS NOT NULL)::int AS answered,
        COUNT(DISTINCT l.sq_id) FILTER (WHERE l.is_correct IS TRUE)::int AS correct,
        COUNT(DISTINCT q.id) FILTER (
          WHERE q.status = 'approved'
            AND (q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)
        )::int AS total_questions,
        COUNT(DISTINCT l.question_id) FILTER (
          WHERE l.has_attempt
            AND q.status = 'approved'
            AND (q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)
        )::int AS unique_questions_answered
      FROM modules m
      JOIN years y ON y.id = m.year_id
      LEFT JOIN units u ON u.module_id = m.id
      LEFT JOIN lessons les ON les.unit_id = u.id
      LEFT JOIN progress pr ON pr.lesson_id = les.id AND pr.user_id = ${userId}::uuid
      LEFT JOIN questions q ON q.unit_id = u.id AND q.type IN ('QCM', 'QCS')
      LEFT JOIN latest l ON l.question_id = q.id
      WHERE y.faculty_id = ${viewer.facultyId}::uuid
        AND y.id = ${viewer.yearId}::uuid
      GROUP BY m.id, m.name, y.id, y.label, y.order_index, m.order_index
      ORDER BY y.order_index ASC, m.order_index ASC`;

    res.status(200).json({
      modules: rows.map((row) => {
        const incorrect = row.answered - row.correct;
        return {
          moduleId: row.module_id,
          moduleName: row.module_name,
          yearId: row.year_id,
          yearLabel: row.year_label,
          totalLessons: row.total_lessons,
          completedLessons: row.completed_lessons,
          completionPercentage:
            row.total_lessons > 0
              ? Math.round((row.completed_lessons / row.total_lessons) * 100)
              : row.total_questions > 0
                ? Math.round((row.unique_questions_answered / row.total_questions) * 100)
                : 0,
          answered: row.answered,
          correct: row.correct,
          incorrect,
          accuracy: row.answered > 0 ? Math.round((row.correct / row.answered) * 100) : null,
          totalQuestions: row.total_questions,
          uniqueQuestionsAnswered: row.unique_questions_answered,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
}

router.get("/by-module", getPerformanceByModule);

export default router;
