import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { prisma } from "../lib/prisma";
import {
  DEFAULT_DAILY_GOAL_MINUTES,
  DEFAULT_DAILY_GOAL_QUESTIONS,
  MAX_DAILY_GOAL_QUESTIONS,
  MIN_DAILY_GOAL_QUESTIONS,
  NEVER_ACTIVE_DATE,
  computeLiveStreakDays,
  getDailyGoalProgress,
  serializeLastActiveDate,
} from "../lib/daily-goal";

// docs/hamame_api_contract.md — "Gamification & Social" section (streaks + daily goals).
// Leaderboard/badges/friends live in their own route files under /api/leaderboard,
// /api/badges, and /api/friends — not scaffolded here.
const router = Router();

router.use(requireAuth);

// GET /api/streaks/me — current/longest streak (V1). Streak rows are only created the
// first time a user submits a session (see src/routes/sessions.routes.ts) or sets a
// daily goal below, so a brand new user has no row yet — that's a zero streak, not a 404.
async function getMyStreak(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const streak = await prisma.streak.findUnique({ where: { userId } });

    res.status(200).json({
      streak: {
        currentStreakDays: computeLiveStreakDays(streak),
        longestStreakDays: streak?.longestStreakDays ?? 0,
        lastActiveDate: serializeLastActiveDate(streak),
      },
    });
  } catch (err) {
    next(err);
  }
}

router.get("/me", getMyStreak);

// GET /api/streaks/goal — the caller's daily study goal. Mirrors the
// /api/reviews/settings pattern: returns the column default rather than 404-ing when
// no row exists yet, so the client always has a number to render.
export async function getDailyGoal(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const streak = await prisma.streak.findUnique({ where: { userId } });

    res.status(200).json({
      goal: {
        dailyGoalQuestions: streak?.dailyGoalQuestions ?? DEFAULT_DAILY_GOAL_QUESTIONS,
        dailyGoalMinutes: streak?.dailyGoalMinutes ?? DEFAULT_DAILY_GOAL_MINUTES,
      },
    });
  } catch (err) {
    next(err);
  }
}

router.get("/goal", getDailyGoal);

// PUT /api/streaks/goal — upsert keyed on userId.
export const updateGoalSchema = z
  .object({
    dailyGoalQuestions: z.number().int().min(MIN_DAILY_GOAL_QUESTIONS).max(MAX_DAILY_GOAL_QUESTIONS).optional(),
    dailyGoalMinutes: z.number().int().min(MIN_DAILY_GOAL_QUESTIONS).max(MAX_DAILY_GOAL_QUESTIONS).optional(),
  })
  .refine((data) => data.dailyGoalQuestions !== undefined || data.dailyGoalMinutes !== undefined, {
    message: "dailyGoalQuestions is required",
  });

export async function updateDailyGoal(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const body = req.body as z.infer<typeof updateGoalSchema>;
    const dailyGoalQuestions = body.dailyGoalQuestions ?? body.dailyGoalMinutes!;

    // The update branch touches dailyGoalQuestions ONLY — currentStreakDays /
    // longestStreakDays / lastActiveDate are owned by updateStreakForUser in
    // sessions.routes.ts, and setting a goal must never disturb streak state.
    const streak = await prisma.streak.upsert({
      where: { userId },
      update: { dailyGoalQuestions },
      create: {
        userId,
        dailyGoalQuestions,
        dailyGoalMinutes: dailyGoalQuestions,
        currentStreakDays: 0,
        longestStreakDays: 0,
        lastActiveDate: NEVER_ACTIVE_DATE,
      },
    });

    res.status(200).json({
      goal: {
        dailyGoalQuestions: streak.dailyGoalQuestions,
        dailyGoalMinutes: streak.dailyGoalMinutes,
      },
    });
  } catch (err) {
    next(err);
  }
}

router.put("/goal", validateBody(updateGoalSchema), updateDailyGoal);

// GET /api/streaks/today — progress toward today's QCM goal, computed live from today's attempts.
export async function getTodayGoalProgress(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const progress = await getDailyGoalProgress(userId);

    res.status(200).json({
      today: {
        dailyGoalQuestions: progress.dailyGoalQuestions,
        todayQuestionsCount: progress.todayQuestionsCount,
        progressPercent: progress.progressPercent,
        goalMet: progress.goalMet,
        dailyGoalMinutes: progress.dailyGoalMinutes,
        minutesStudiedToday: progress.minutesStudiedToday,
      },
    });
  } catch (err) {
    next(err);
  }
}

router.get("/today", getTodayGoalProgress);

export default router;
