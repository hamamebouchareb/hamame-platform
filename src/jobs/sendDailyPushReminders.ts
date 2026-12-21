import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  computeDailyGoalProgress,
  DEFAULT_DAILY_GOAL_MINUTES,
  getDailyGoalProgress,
  startOfUtcDay,
} from "../lib/daily-goal";
import { sendPushToUser } from "../lib/push/send";
import { dailyGoalSessions } from "./dailyGoalSessions";

const USER_BATCH = 100;

async function loadProgressInputs(userIds: string[], today: Date) {
  const tomorrow = new Date(today.getTime() + 86_400_000);
  const sessions = await dailyGoalSessions(userIds, today, tomorrow);
  // In-progress time counts all attempts (including retries), unlike the cap
  // on completed untimed sessions. Match getDailyGoalProgress's UTC window.
  const counts = await prisma.$queryRaw<{ userId: string; attempts: number }[]>`
    SELECT s.user_id AS "userId", COUNT(*)::int AS attempts
    FROM study_sessions s
    JOIN session_questions sq ON sq.session_id = s.id
    JOIN attempts a ON a.session_question_id = sq.id
    WHERE s.user_id IN (${Prisma.join(userIds.map((id) => Prisma.sql`${id}::uuid`))})
      AND s.completed_at IS NULL
      AND a.answered_at >= ${today}
      AND a.answered_at < ${tomorrow}
    GROUP BY s.user_id`;
  return { sessions, attempts: new Map(counts.map((row) => [row.userId, row.attempts])) };
}

// V1 push feature — the two cron-driven reminder types (daily goal reminder,
// streak-at-risk). The third type (badgeEarned) is event-triggered, not scheduled — see
// src/lib/badge-awards.ts's notifyBadgeEarned instead.
//
// Deliberately NOT run once immediately at boot, unlike every other job in this
// directory (expireSubscriptions.ts, unsuspendUsers.ts, generateLeaderboardSnapshots.ts)
// — see src/server.ts's registration comment for why: those jobs are naturally
// idempotent (flipping a status, or fully replacing a snapshot), so re-running them on
// every dev-server restart is harmless. A push send is NOT naturally idempotent — this
// repo runs `tsx watch`, which re-executes server.ts on every file save, and a boot-run
// here would fire a real push to every subscribed student on every hot-reload.
//
// Only iterates users who have at least one PushSubscription — a user who has never
// granted push permission has nothing to notify (sendPushToUser would still write an
// in-app Notification row for them, which isn't the point of this scheduled job).
//
// Sequential per-user (no Promise.all), same Supabase-pooler concurrency rule as every
// other multi-query job/endpoint in this codebase (AGENTS.md). One user's failure is
// caught and logged per-iteration so it can't abort the rest of the run; the whole
// function ALSO has an outer try/catch so a cron job can never throw and crash the
// process (same contract as every job in this directory).
export async function sendDailyPushReminders(): Promise<{ dailyGoalReminders: number; streakAtRiskWarnings: number } | null> {
  try {
    let dailyGoalReminders = 0;
    let streakAtRiskWarnings = 0;
    const today = startOfUtcDay(new Date());
    let after: string | undefined;
    for (;;) {
      // One row per subscriber even if they have multiple devices.
      const users = await prisma.user.findMany({
        where: { pushSubscriptions: { some: {} }, ...(after ? { id: { gt: after } } : {}) },
        select: {
          id: true,
          streak: { select: { currentStreakDays: true, lastActiveDate: true, dailyGoalMinutes: true } },
        },
        orderBy: { id: "asc" },
        take: USER_BATCH,
      });
      if (!users.length) break;
      const inputs = await loadProgressInputs(users.map((user) => user.id), today).catch((err) => {
        // No pushes have been sent for this page; isolate failed reads per user.
        console.error("[cron] Reminder batch read failed; retrying individually:", err);
        return null;
      });
      for (const { id: userId, streak } of users) {
        try {
          const progress = inputs
            ? computeDailyGoalProgress(
                streak?.dailyGoalMinutes ?? DEFAULT_DAILY_GOAL_MINUTES,
                inputs.sessions.get(userId) ?? [],
                inputs.attempts.get(userId) ?? 0
              )
            : await getDailyGoalProgress(userId, streak);
          if (!progress.goalMet) {
            const result = await sendPushToUser(userId, "daily_goal_reminder", {
              title: "Don't lose today's progress",
              body: `You've studied ${progress.minutesStudiedToday}/${progress.dailyGoalMinutes} minutes today — finish your daily goal.`,
            });
            if (result.sent) dailyGoalReminders += 1;
          }
          if (streak && streak.currentStreakDays > 0 && streak.lastActiveDate < today) {
            const result = await sendPushToUser(userId, "streak_at_risk", {
              title: "Your streak is at risk!",
              body: `Your ${streak.currentStreakDays}-day streak will reset if you don't study today.`,
            });
            if (result.sent) streakAtRiskWarnings += 1;
          }
        } catch (err) {
          console.error(`[cron] sendDailyPushReminders failed for user ${userId}:`, err);
        }
      }
      if (users.length < USER_BATCH) break;
      after = users[users.length - 1].id;
    }

    console.log(
      `[cron] Sent ${dailyGoalReminders} daily-goal reminders and ${streakAtRiskWarnings} streak-at-risk warnings`
    );
    return { dailyGoalReminders, streakAtRiskWarnings };
  } catch (err) {
    console.error("[cron] Failed to send daily push reminders:", err);
    return null;
  }
}
