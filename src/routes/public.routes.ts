import { NextFunction, Request, Response, Router } from "express";
import { prisma } from "../lib/prisma";
import { loadPackConfigsMap, resolvePackConfig, type PackAccessMode } from "../lib/pack-scope";
import { buildPackPricing, DURATION_META } from "../lib/pack-pricing";
import {
  FALLBACK_AI_CREDITS,
  parseAiCreditAllowances,
  pickHighestAiAllowances,
} from "../lib/ai/credits";
import { parsePlanFeatures } from "../lib/entitlements";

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
  totalQroc?: number;
  externatQuestions: number;
  residanatQuestions: number;
  annalesQuestions: number;
  explainedPercent: number;
  totalModules: number;
  totalFaculties: number;
  packs: PublicStatsPack[];
}

export interface LandingSummaryPack {
  id: string;
  slug: string;
  name: string;
  category: "annales" | "externat" | "residanat";
  priceDzd: number;
  originalPriceDzd: number | null;
  isFree: boolean;
  durationDays: number;
  durationLabel: string;
  description: string;
}

export interface LandingSummaryLimits {
  freeDailyAiCredits: number;
  paidDailyAiCredits: number;
  /** Numeric daily QCM cap for free tier, or null when unlimited ("Illimité"). */
  freeDailyQcmLimit: number | null;
  /** Numeric daily QCM cap for paid tier, or null when unlimited ("Illimité"). */
  paidDailyQcmLimit: number | null;
}

export interface LandingSummaryResponse {
  stats: {
    totalQuestions: number;
    totalQroc: number;
    externatQuestions: number;
    residanatQuestions: number;
    annalesQuestions: number;
    explainedPercent: number;
    totalModules: number;
    totalFaculties: number;
  };
  packs: LandingSummaryPack[];
  limits: LandingSummaryLimits;
  freeModeActive: boolean;
}

const CACHE_TTL_MS = 30 * 60_000;
const LANDING_CACHE_TTL_MS = 5 * 60_000;

let cacheGeneration = 0;
let cachedStats: { expiresAt: number; data: PublicStatsResponse } | null = null;
let inFlightStats: Promise<PublicStatsResponse> | null = null;

let cachedLandingSummary: { expiresAt: number; data: LandingSummaryResponse } | null = null;
let inFlightLandingSummary: Promise<LandingSummaryResponse> | null = null;

// Featured catalog order for the public landing page preview.
// Mirrors the canonical packs served by GET /api/packs and respects PackConfig overrides.
const FEATURED_PUBLIC_PACKS: readonly {
  slug: string;
  title: string;
  category: "annales" | "externat" | "residanat";
  description: string;
}[] = [
  {
    slug: "annales-national",
    title: "Pack Annales Officielles",
    category: "annales",
    description: "Sujets officiels corrigés de Résidanat & Externat, accessibles gratuitement.",
  },
  {
    slug: "externat-y1",
    title: "Externat — 1re année",
    category: "externat",
    description: "Modules précliniques 1re année avec QCM, QCS, QROC et explications IA.",
  },
  {
    slug: "externat-y4",
    title: "Externat — 4e année",
    category: "externat",
    description: "Modules cliniques 4e année par faculté avec double notation /20 et SM-2.",
  },
  {
    slug: "residanat-fac-alger",
    title: "Résidanat — Alger",
    category: "residanat",
    description: "Préparation complète au concours de Résidanat avec simulations et QROCs.",
  },
  {
    slug: "externat-y2",
    title: "Externat — 2e année",
    category: "externat",
    description: "Unités intégrées 2e année avec fiches et suivi par module.",
  },
  {
    slug: "externat-y3",
    title: "Externat — 3e année",
    category: "externat",
    description: "Unités intégrées & paraclinique 3e année avec révision espacée.",
  },
  {
    slug: "externat-y5",
    title: "Externat — 5e année",
    category: "externat",
    description: "Modules cliniques 5e année avec images HD (ECG, radios, scanners).",
  },
  {
    slug: "externat-y6",
    title: "Externat — 6e année",
    category: "externat",
    description: "Modules cliniques 6e année et préparation aux examens finaux.",
  },
];

export function invalidatePublicStatsCache(): void {
  cacheGeneration += 1;
  cachedStats = null;
  cachedLandingSummary = null;
  inFlightStats = null;
  inFlightLandingSummary = null;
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
      total_qroc: number;
      externat_questions: number;
      residanat_questions: number;
      annales_questions: number;
      explained_questions: number;
      total_modules: number;
    }[]
  >`
    SELECT
      COUNT(*)::int AS total_questions,
      COUNT(*) FILTER (WHERE q.type = 'QROC')::int AS total_qroc,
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
    const isAlwaysFree = def.category === "annales";
    const pricing = buildPackPricing(def.slug, cfg);
    const isFree = isAlwaysFree || cfg.accessMode === "free";
    packs.push({
      id: def.slug,
      slug: def.slug,
      title: def.title,
      accessMode: isAlwaysFree ? "free" : cfg.accessMode,
      priceDzd: isFree ? 0 : pricing.durations["1m"].finalDzd,
      durationDays: DURATION_META["1m"].days,
    });
    if (packs.length >= 6) break;
  }

  const totalQuestions = countsRow?.total_questions ?? 0;
  const totalQroc = countsRow?.total_qroc ?? 0;
  const externatQuestions = countsRow?.externat_questions ?? 0;
  const residanatQuestions = countsRow?.residanat_questions ?? 0;
  const annalesQuestions = countsRow?.annales_questions ?? 0;
  const explainedQuestions = countsRow?.explained_questions ?? 0;
  const explainedPercent =
    totalQuestions > 0 ? Math.round((explainedQuestions / totalQuestions) * 100) : 0;
  const totalModules = countsRow?.total_modules ?? 0;

  return {
    totalQuestions,
    totalQroc,
    externatQuestions,
    residanatQuestions,
    annalesQuestions,
    explainedPercent,
    totalModules,
    totalFaculties,
    packs,
  };
}

async function loadLandingSummary(): Promise<LandingSummaryResponse> {
  // Sequential awaits only (session-pooler safe, never Promise.all around Prisma).
  const statsData = await loadPublicStats();
  const configsMap = await loadPackConfigsMap(prisma);

  const packs: LandingSummaryPack[] = [];
  for (const def of FEATURED_PUBLIC_PACKS) {
    const cfg = resolvePackConfig(configsMap, def.slug);
    if (cfg.accessMode === "hidden") continue;
    const isAlwaysFree = def.category === "annales";
    const pricing = buildPackPricing(def.slug, cfg);
    const tier1m = pricing.durations["1m"];
    const isFree = isAlwaysFree || cfg.accessMode === "free" || tier1m.finalDzd === 0;
    const originalPriceDzd =
      !isFree && tier1m.originalDzd > tier1m.finalDzd ? tier1m.originalDzd : null;
    packs.push({
      id: def.slug,
      slug: def.slug,
      name: def.title,
      category: def.category,
      priceDzd: isFree ? 0 : tier1m.finalDzd,
      originalPriceDzd,
      isFree,
      durationDays: DURATION_META["1m"].days,
      durationLabel: `${DURATION_META["1m"].days} j`,
      description: def.description,
    });
    if (packs.length >= 6) break;
  }

  const activePlans = await prisma.plan.findMany({
    where: { isActive: true },
    select: { name: true, priceDzd: true, features: true },
  });

  const freePlan = activePlans.find((p) => p.name === "free" || Number(p.priceDzd ?? 0) === 0);
  const paidPlans = activePlans.filter((p) => Number(p.priceDzd ?? 0) > 0 && p.name !== "free");

  const freeAi = parseAiCreditAllowances(freePlan?.features) ?? { ...FALLBACK_AI_CREDITS };
  const paidAi = pickHighestAiAllowances(paidPlans.map((p) => p.features)) ?? {
    dailyAllowance: Math.max(freeAi.dailyAllowance, 30),
    monthlyAllowance: Math.max(freeAi.monthlyAllowance, 900),
  };

  const freeFeatures = parsePlanFeatures(freePlan?.features);
  const rawFreeQcmLimit = freeFeatures?.dailyQuestionLimit;
  const freeDailyQcmLimit =
    typeof rawFreeQcmLimit === "number" && Number.isInteger(rawFreeQcmLimit) && rawFreeQcmLimit > 0
      ? rawFreeQcmLimit
      : null;

  const paidCategoryPacks = packs.filter((p) => p.category !== "annales");
  const freeModeActive =
    paidCategoryPacks.length > 0 && paidCategoryPacks.every((p) => p.isFree || p.priceDzd === 0);

  return {
    stats: {
      totalQuestions: statsData.totalQuestions,
      totalQroc: statsData.totalQroc ?? 0,
      externatQuestions: statsData.externatQuestions,
      residanatQuestions: statsData.residanatQuestions,
      annalesQuestions: statsData.annalesQuestions,
      explainedPercent: statsData.explainedPercent,
      totalModules: statsData.totalModules,
      totalFaculties: statsData.totalFaculties,
    },
    packs,
    limits: {
      freeDailyAiCredits: freeAi.dailyAllowance,
      paidDailyAiCredits: paidAi.dailyAllowance,
      freeDailyQcmLimit,
      paidDailyQcmLimit: null,
    },
    freeModeActive,
  };
}

async function getLandingSummaryCached(): Promise<LandingSummaryResponse> {
  const now = Date.now();
  if (cachedLandingSummary && now < cachedLandingSummary.expiresAt) {
    return cachedLandingSummary.data;
  }
  if (!inFlightLandingSummary) {
    const gen = cacheGeneration;
    const pending = loadLandingSummary()
      .then((data) => {
        if (gen === cacheGeneration) {
          cachedLandingSummary = { expiresAt: Date.now() + LANDING_CACHE_TTL_MS, data };
        }
        return data;
      })
      .finally(() => {
        if (inFlightLandingSummary === pending) {
          inFlightLandingSummary = null;
        }
      });
    inFlightLandingSummary = pending;
  }
  if (cachedLandingSummary) {
    inFlightLandingSummary.catch(() => {});
    return cachedLandingSummary.data;
  }
  return inFlightLandingSummary;
}

async function getPublicStatsCached(): Promise<PublicStatsResponse> {
  const now = Date.now();
  if (cachedStats && now < cachedStats.expiresAt) {
    return cachedStats.data;
  }
  if (!inFlightStats) {
    const gen = cacheGeneration;
    const pending = loadPublicStats()
      .then((data) => {
        if (gen === cacheGeneration) {
          cachedStats = { expiresAt: Date.now() + CACHE_TTL_MS, data };
        }
        return data;
      })
      .finally(() => {
        if (inFlightStats === pending) {
          inFlightStats = null;
        }
      });
    inFlightStats = pending;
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

export async function getLandingSummaryHandler(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const data = await getLandingSummaryCached();
    res.setHeader("Cache-Control", "no-cache");
    res.status(200).json(data);
  } catch (err) {
    next(err);
  }
}

// GET /api/public/landing-summary — lightweight 5-minute cached live stats, packs, limits & free-mode for `/`
router.get("/landing-summary", getLandingSummaryHandler);

export default router;
