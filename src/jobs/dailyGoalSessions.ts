import type { DailyGoalSessionInput } from "../lib/daily-goal";
import { prisma } from "../lib/prisma";

// Shared by the reminder batch and the single-user progress summary. Count
// answered questions, not attempts, for the untimed-session cap.
export async function dailyGoalSessions(userIds: string[], dayStart: Date, dayEnd: Date) {
  const byUser = new Map<string, DailyGoalSessionInput[]>();
  let after: string | undefined;
  const take = 500;
  for (;;) {
    const sessions = await prisma.studySession.findMany({
      where: {
        userId: { in: userIds },
        completedAt: { gte: dayStart, lt: dayEnd },
        ...(after ? { id: { gt: after } } : {}),
      },
      orderBy: { id: "asc" },
      take,
      select: {
        id: true,
        userId: true,
        startedAt: true,
        completedAt: true,
        timeLimitSeconds: true,
        _count: { select: { sessionQuestions: { where: { attempts: { some: {} } } } } },
      },
    });
    for (const session of sessions) {
      const rows = byUser.get(session.userId) ?? [];
      rows.push({
        startedAt: session.startedAt,
        completedAt: session.completedAt,
        timeLimitSeconds: session.timeLimitSeconds,
        answeredCount: session._count.sessionQuestions,
      });
      byUser.set(session.userId, rows);
    }
    if (sessions.length < take) return byUser;
    after = sessions[sessions.length - 1].id;
  }
}
