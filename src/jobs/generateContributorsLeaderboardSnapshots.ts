import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../lib/prisma";

// BR-12 gamification job: regenerate the monthly "Top Contributors" leaderboard snapshots.
//
// This is the parallel, participation-based counterpart to generateLeaderboardSnapshots.ts
// (score-based). Same 30-day window, same (facultyId, yearId) pairing via the USER's own
// faculty/year, same ranking-descending + full-replace-per-pair shape — but the metric is
// the COUNT of completed StudySessions, not average score.
const PERIOD = "monthly_contributors";
const WINDOW_DAYS = 30;

/**
 * Refreshes the monthly contributors leaderboard snapshot for a single (facultyId, yearId)
 * cohort using sequential Prisma queries. Never throws (best-effort post-submit hook).
 */
export async function refreshContributorsLeaderboardForCohort(
  facultyId: string,
  yearId: string,
  db: PrismaClient = prisma
): Promise<number | null> {
  try {
    const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const countRows = await db.$queryRaw<
      Array<{ userId: string; sessionCount: number }>
    >`
      SELECT s.user_id AS "userId",
             COUNT(*)::int AS "sessionCount"
      FROM study_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE u.status <> 'deleted'
        AND u.faculty_id = ${facultyId}::uuid
        AND u.year_id = ${yearId}::uuid
        AND u.email NOT ILIKE '%smoke%'
        AND u.email NOT ILIKE '%qa%@%'
        AND COALESCE(u.full_name, '') NOT ILIKE 'QA Audit%'
        AND COALESCE(u.full_name, '') NOT ILIKE 'SmokeTest%'
        AND s.completed_at IS NOT NULL
        AND s.completed_at >= ${since}
      GROUP BY s.user_id`;

    const ranked = countRows
      .map((entry) => ({ userId: entry.userId, sessionCount: entry.sessionCount }))
      .sort((a, b) => b.sessionCount - a.sessionCount)
      .map((entry, index) => ({ ...entry, rank: index + 1 }));

    const now = new Date();
    await db.$transaction([
      db.leaderboardSnapshot.deleteMany({
        where: { facultyId, yearId, period: PERIOD },
      }),
      ...(ranked.length > 0
        ? [
            db.leaderboardSnapshot.createMany({
              data: ranked.map((entry) => ({
                facultyId,
                yearId,
                period: PERIOD,
                userId: entry.userId,
                rank: entry.rank,
                score: new Prisma.Decimal(entry.sessionCount),
                generatedAt: now,
              })),
            }),
          ]
        : []),
    ]);

    return ranked.length;
  } catch (err) {
    console.error("[leaderboard] Failed to refresh contributor cohort snapshot:", err);
    return null;
  }
}

export async function generateContributorsLeaderboardSnapshots(): Promise<number | null> {
  try {
    const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);

    const countRows = await prisma.$queryRaw<
      Array<{ facultyId: string; yearId: string; userId: string; sessionCount: number }>
    >`
      SELECT u.faculty_id AS "facultyId", u.year_id AS "yearId", s.user_id AS "userId",
             COUNT(*)::int AS "sessionCount"
      FROM study_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE u.status <> 'deleted'
        AND u.faculty_id IS NOT NULL
        AND u.year_id IS NOT NULL
        AND u.email NOT ILIKE '%smoke%'
        AND u.email NOT ILIKE '%qa%@%'
        AND COALESCE(u.full_name, '') NOT ILIKE 'QA Audit%'
        AND COALESCE(u.full_name, '') NOT ILIKE 'SmokeTest%'
        AND s.completed_at IS NOT NULL
        AND s.completed_at >= ${since}
      GROUP BY u.faculty_id, u.year_id, s.user_id`;
    const pairs = new Map<string, { facultyId: string; yearId: string; counts: typeof countRows }>();
    for (const row of countRows) {
      const key = `${row.facultyId}:${row.yearId}`;
      const pair = pairs.get(key) ?? { facultyId: row.facultyId, yearId: row.yearId, counts: [] };
      pair.counts.push(row);
      pairs.set(key, pair);
    }

    let insertedRows = 0;
    const activePairs: Array<{ facultyId: string; yearId: string }> = [];

    for (const { facultyId, yearId, counts } of pairs.values()) {
      const ranked = counts
        .map((entry) => ({ userId: entry.userId, sessionCount: entry.sessionCount }))
        .sort((a, b) => b.sessionCount - a.sessionCount)
        .map((entry, index) => ({ ...entry, rank: index + 1 }));

      if (ranked.length === 0) continue;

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
            score: new Prisma.Decimal(entry.sessionCount),
            generatedAt: new Date(),
          })),
        }),
      ]);

      insertedRows += ranked.length;
      activePairs.push({ facultyId, yearId });
    }

    // Remove stale contributor snapshots for cohorts with no sessions in the 30-day window.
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

    console.log(`[cron] Generated ${insertedRows} contributor leaderboard snapshot rows`);
    return insertedRows;
  } catch (err) {
    console.error("[cron] Failed to generate contributor leaderboard snapshots:", err);
    return null;
  }
}
