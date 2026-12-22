import { Prisma, PrismaClient } from "@prisma/client";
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

/**
 * Pure mirror of the SQL QA/smoke-test exclusion predicate used in both
 * leaderboard jobs so unit tests can verify filtering rules directly.
 */
export function isLeaderboardExcludedUser(user: {
  email?: string | null;
  fullName?: string | null;
}): boolean {
  const email = (user.email ?? "").toLowerCase();
  const fullName = (user.fullName ?? "").toLowerCase();
  if (email.includes("smoke")) return true;
  if (/qa[^@]*@/.test(email)) return true;
  if (fullName.startsWith("qa audit")) return true;
  if (fullName.startsWith("smoketest")) return true;
  return false;
}

export function rankScoreEntries(
  averages: Array<{ userId: string; avgScore: string | number | null }>
): Array<{ userId: string; avgScore: number; rank: number }> {
  return averages
    .map((entry) => ({
      userId: entry.userId,
      avgScore:
        entry.avgScore === null
          ? 0
          : typeof entry.avgScore === "number"
            ? entry.avgScore
            : new Prisma.Decimal(entry.avgScore).toNumber(),
    }))
    .filter((entry) => entry.avgScore > 0)
    .sort((a, b) => b.avgScore - a.avgScore)
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
}

/**
 * Refreshes the monthly score leaderboard snapshot for a single (facultyId, yearId)
 * cohort using sequential Prisma queries. Never throws (best-effort post-submit hook).
 */
export async function refreshLeaderboardForCohort(
  facultyId: string,
  yearId: string,
  db: PrismaClient = prisma
): Promise<number | null> {
  try {
    const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const averageRows = await db.$queryRaw<
      Array<{ userId: string; avgScore: string | null }>
    >`
      SELECT s.user_id AS "userId",
             AVG(s.score)::text AS "avgScore"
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
        AND s.score IS NOT NULL
      GROUP BY s.user_id
      HAVING AVG(s.score) > 0`;

    const ranked = rankScoreEntries(averageRows);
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
                score: new Prisma.Decimal(entry.avgScore),
                generatedAt: now,
              })),
            }),
          ]
        : []),
    ]);

    return ranked.length;
  } catch (err) {
    console.error("[leaderboard] Failed to refresh score cohort snapshot:", err);
    return null;
  }
}

export async function generateLeaderboardSnapshots(): Promise<number | null> {
  try {
    const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);

    // Every (facultyId, yearId) pair that has at least one completed-and-scored
    // StudySession in the last 30 days. Excludes deleted, QA/smoke accounts,
    // and 0%-average abandoned/test runs.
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
        AND u.email NOT ILIKE '%smoke%'
        AND u.email NOT ILIKE '%qa%@%'
        AND COALESCE(u.full_name, '') NOT ILIKE 'QA Audit%'
        AND COALESCE(u.full_name, '') NOT ILIKE 'SmokeTest%'
        AND s.completed_at IS NOT NULL
        AND s.completed_at >= ${since}
        AND s.score IS NOT NULL
      GROUP BY u.faculty_id, u.year_id, s.user_id
      HAVING AVG(s.score) > 0`;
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
      const ranked = rankScoreEntries(averages);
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
