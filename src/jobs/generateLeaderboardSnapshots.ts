import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";

// BR-12 gamification job: regenerate the monthly leaderboard snapshots.
//
// `period` is always 'monthly' in this pass — these snapshots represent the "current
// rolling leaderboard", not a stored history — so each run FULLY REPLACES the rows for a
// given (facultyId, yearId) pair rather than appending a new period slice. See
// prisma/schema.prisma's LeaderboardSnapshot model.
//
// Returns the total number of rows inserted on success, or null on failure after
// logging — a cron job must never throw, or it would crash the whole process (same
// contract as expireSubscriptions.ts / unsuspendUsers.ts, see src/server.ts).
const PERIOD = "monthly";
const WINDOW_DAYS = 30;

export async function generateLeaderboardSnapshots(): Promise<number | null> {
  try {
    const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);

    // Every (facultyId, yearId) pair that has at least one completed-and-scored
    // StudySession in the last 30 days. The pair is the USER's own faculty/year
    // (User.facultyId / User.yearId — see prisma/schema.prisma line 69-70) — the session
    // itself carries no faculty/year, so the pairing is resolved via the user, never the
    // session.
    // One grouped read for every cohort. Average is still SQL AVG(numeric) per user.
    const averageRows = await prisma.$queryRaw<
      Array<{ facultyId: string; yearId: string; userId: string; avgScore: string | null }>
    >`
      SELECT u.faculty_id AS "facultyId", u.year_id AS "yearId", s.user_id AS "userId",
             AVG(s.score)::text AS "avgScore"
      FROM study_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE u.status <> 'deleted'
        AND u.faculty_id IS NOT NULL
        AND u.year_id IS NOT NULL
        AND s.completed_at IS NOT NULL
        AND s.completed_at >= ${since}
        AND s.score IS NOT NULL
      GROUP BY u.faculty_id, u.year_id, s.user_id`;
    const pairs = new Map<string, { facultyId: string; yearId: string; averages: typeof averageRows }>();
    for (const row of averageRows) {
      const key = `${row.facultyId}:${row.yearId}`;
      const pair = pairs.get(key) ?? { facultyId: row.facultyId, yearId: row.yearId, averages: [] };
      pair.averages.push(row);
      pairs.set(key, pair);
    }

    let insertedRows = 0;
    const activePairs: Array<{ facultyId: string; yearId: string }> = [];

    for (const { facultyId, yearId, averages } of pairs.values()) {
      // Rank descending by average score — rank 1 = highest. (No tie-breaker: equal
      // averages share no rule in this pass, stable-sort order decides.)
      const ranked = averages
        .map((entry) => ({
          userId: entry.userId,
          avgScore: entry.avgScore === null ? 0 : new Prisma.Decimal(entry.avgScore).toNumber(),
        }))
        .sort((a, b) => b.avgScore - a.avgScore)
        .map((entry, index) => ({ ...entry, rank: index + 1 }));

      if (ranked.length === 0) continue;

      // Full replace, not merge: delete this pair's existing 'monthly' rows, then insert
      // the freshly computed ranking.
      await prisma.$transaction([
        prisma.leaderboardSnapshot.deleteMany({
          where: { facultyId, yearId, period: PERIOD },
        }),
        prisma.leaderboardSnapshot.createMany({
          data: ranked.map((entry) => ({
            facultyId,
            yearId,
            period: PERIOD,
            userId: entry.userId,
            rank: entry.rank,
            score: new Prisma.Decimal(entry.avgScore),
            generatedAt: new Date(),
          })),
        }),
      ]);

      insertedRows += ranked.length;
      activePairs.push({ facultyId, yearId });
    }

    // Remove stale snapshots for cohorts that no longer have activity in the 30-day window.
    if (activePairs.length === 0) {
      await prisma.leaderboardSnapshot.deleteMany({ where: { period: PERIOD } });
    } else {
      await prisma.leaderboardSnapshot.deleteMany({
        where: {
          period: PERIOD,
          NOT: {
            OR: activePairs.map(({ facultyId, yearId }) => ({ facultyId, yearId })),
          },
        },
      });
    }

    console.log(`[cron] Generated ${insertedRows} leaderboard snapshot rows`);
    return insertedRows;
  } catch (err) {
    console.error("[cron] Failed to generate leaderboard snapshots:", err);
    return null;
  }
}
