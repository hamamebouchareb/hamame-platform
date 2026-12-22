import { NextFunction, Request, Response, Router } from "express";
import { prisma } from "../lib/prisma";
import { loadPackConfigsMap, resolvePackConfig, type PackAccessMode } from "../lib/pack-scope";
import { buildPackPricing, DURATION_META } from "../lib/pack-pricing";

export interface PublicStatsPack {
  id: string;
  slug: string;
  title: string;
  accessMode: Exclude<PackAccessMode, "hidden">;
  priceDzd: number;
  durationDays: number;
}

export interface PublicStatsResponse {
  totalQuestions: number;
  externatQuestions: number;
  residanatQuestions: number;
  annalesQuestions: number;
  explainedPercent: number;
  totalModules: number;
  totalFaculties: number;
  packs: PublicStatsPack[];
}

const CACHE_TTL_MS = 30 * 60_000;

let cachedStats: { expiresAt: number; data: PublicStatsResponse } | null = null;
let inFlightStats: Promise<PublicStatsResponse> | null = null;

// Featured catalog order for the public landing page preview.
// Mirrors the canonical packs served by GET /api/packs and respects PackConfig overrides.
const FEATURED_PUBLIC_PACKS: readonly { slug: string; title: string }[] = [
  { slug: "annales-national", title: "Pack Annales Officielles" },
  { slug: "externat-y1", title: "Externat — 1re année" },
  { slug: "externat-y4", title: "Externat — 4e année" },
  { slug: "residanat-fac-alger", title: "Résidanat — Alger" },
  { slug: "externat-y2", title: "Externat — 2e année" },
  { slug: "externat-y3", title: "Externat — 3e année" },
  { slug: "externat-y5", title: "Externat — 5e année" },
  { slug: "externat-y6", title: "Externat — 6e année" },
];

export function invalidatePublicStatsCache(): void {
  cachedStats = null;
}

/**
 * Asynchronously warms the in-memory public stats cache on server startup so
 * the first visitor to `/` gets the ~9ms cached response instead of a cold DB hit.
 * Never throws — DB hiccups at boot are logged and retried on the next request.
 */
export function warmPublicStatsCache(): void {
  void getPublicStatsCached()
    .then((data) => {
      // eslint-disable-next-line no-console
      console.log(
        `[public-stats] Warmed cache (${data.totalQuestions} questions, ${data.packs.length} packs)`
      );
    })
    .catch((err) => {
      console.warn(
        `[public-stats] Startup cache warmup failed (will retry on request): ${
          err instanceof Error ? err.message : err
        }`
      );
    });
}

async function loadPublicStats(): Promise<PublicStatsResponse> {
  // Sequential queries (Supabase session-pooler safe — avoids connection spikes).
  const [countsRow] = await prisma.$queryRaw<
    {
      total_questions: number;
      externat_questions: number;
      residanat_questions: number;
      annales_questions: number;
      explained_questions: number;
      total_modules: number;
    }[]
  >`
    SELECT
      COUNT(*)::int AS total_questions,
      COUNT(*) FILTER (WHERE y.label <> 'Résidanat')::int AS externat_questions,
      COUNT(*) FILTER (WHERE y.label = 'Résidanat')::int AS residanat_questions,
      COUNT(*) FILTER (WHERE y.label = 'Résidanat' AND q.exam_year IS NOT NULL)::int AS annales_questions,
      COUNT(*) FILTER (
        WHERE q.explanation_richtext IS NOT NULL
          AND (
            (
              jsonb_typeof(q.explanation_richtext) = 'object'
              AND length(btrim(COALESCE(
                q.explanation_richtext->>'text',
                q.explanation_richtext->>'markdown',
                q.explanation_richtext->>'html',
                ''
              ))) > 0
            )
            OR (
              jsonb_typeof(q.explanation_richtext) = 'string'
              AND length(btrim(q.explanation_richtext #>> '{}')) > 0
            )
          )
      )::int AS explained_questions,
      COUNT(DISTINCT NULLIF(btrim(q.category), ''))::int AS total_modules
    FROM questions q
    INNER JOIN units u ON u.id = q.unit_id
    INNER JOIN modules m ON m.id = u.module_id
    INNER JOIN years y ON y.id = m.year_id
    INNER JOIN faculties f ON f.id = y.faculty_id
    WHERE q.status = 'approved'
      AND f.rollout_status IN ('beta', 'live')
      AND q.university_id IS NULL
  `;

  const totalFaculties = await prisma.faculty.count({
    where: {
      rolloutStatus: { in: ["beta", "live"] },
      slug: { startsWith: "fac-" },
    },
  });

  const configsMap = await loadPackConfigsMap(prisma);

  const packs: PublicStatsPack[] = [];
  for (const def of FEATURED_PUBLIC_PACKS) {
    const cfg = resolvePackConfig(configsMap, def.slug);
    if (cfg.accessMode === "hidden") continue;
    const pricing = buildPackPricing(def.slug, cfg);
    packs.push({
      id: def.slug,
      slug: def.slug,
      title: def.title,
      accessMode: cfg.accessMode,
      priceDzd: cfg.accessMode === "free" ? 0 : pricing.durations["1m"].finalDzd,
      durationDays: DURATION_META["1m"].days,
    });
    if (packs.length >= 6) break;
  }

  const totalQuestions = countsRow?.total_questions ?? 0;
  const externatQuestions = countsRow?.externat_questions ?? 0;
  const residanatQuestions = countsRow?.residanat_questions ?? 0;
  const annalesQuestions = countsRow?.annales_questions ?? 0;
  const explainedQuestions = countsRow?.explained_questions ?? 0;
  const explainedPercent =
    totalQuestions > 0 ? Math.round((explainedQuestions / totalQuestions) * 100) : 0;
  const totalModules = countsRow?.total_modules ?? 0;

  return {
    totalQuestions,
    externatQuestions,
    residanatQuestions,
    annalesQuestions,
    explainedPercent,
    totalModules,
    totalFaculties,
    packs,
  };
}

async function getPublicStatsCached(): Promise<PublicStatsResponse> {
  const now = Date.now();
  if (cachedStats && now < cachedStats.expiresAt) {
    return cachedStats.data;
  }
  if (!inFlightStats) {
    inFlightStats = loadPublicStats()
      .then((data) => {
        cachedStats = { expiresAt: Date.now() + CACHE_TTL_MS, data };
        return data;
      })
      .finally(() => {
        inFlightStats = null;
      });
  }
  if (cachedStats) {
    // Serve slightly stale stats immediately while refreshing in the background.
    inFlightStats.catch(() => {});
    return cachedStats.data;
  }
  return inFlightStats;
}

const router = Router();

// GET /api/public/stats — lightweight 30-minute cached live catalog statistics for `/`
router.get("/stats", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await getPublicStatsCached();
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=1800");
    res.status(200).json(data);
  } catch (err) {
    next(err);
  }
});

export default router;
