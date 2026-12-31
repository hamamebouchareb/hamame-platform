import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { randomUUID } from "crypto";
import { z } from "zod";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { requireVerifiedEmail } from "../middleware/requireVerifiedEmail";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { limitWalletActions } from "../middleware/rateLimit";
import { uuidParam } from "../lib/common-schemas";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import {
  getOrLoadCached,
  getOrLoadCachedSWR,
  invalidateResponseCache,
} from "../lib/response-cache";
import {
  EXCLUDED_RESIDANAT_EXTERNAT_MODULES,
  UNSPECIFIED_SITTING_FACULTY,
} from "../lib/question-filters";
import { resolveViewerUniversityId } from "../lib/university-scope";
import { resolvePremiumScope } from "../lib/entitlements";
import {
  areAllVisiblePacksFree,
  buildPackAccess,
  facultyShortName,
  getExcludedFreeAnnalesFacultySlugs,
  getExcludedFreeResidanatFacultySlugs,
  loadPackConfigsMap,
  normalizeYearScope,
  resolveEffectiveGroupAccess,
  resolvePackConfig,
  resolveResidanatFacultyConfig,
  SITTING_FACULTY_TO_SLUG,
  SLUG_TO_SITTING_FACULTY,
  summarizeParentGroupModes,
  type ParentGroupSummary,
} from "../lib/pack-scope";
import {
  buildPackPricing,
  computePackQuote,
  ensureUserReferralCode,
  generateOrderRef,
  loadPricingSettings,
  resolvePackTarget,
  type PackDuration,
} from "../lib/pack-pricing";
import {
  approvePackOrder,
  enrichPackOrderForResponse,
  formatFrenchPackLabel,
  grantStrictPackSubscriptionTx,
  isChargilyTerminalFailure,
  redeemActivationCodeGrantTx,
  rejectFailedChargilyPackOrder,
  verifyAndFulfillSlickPayOrder,
} from "../lib/pack-orders";
import {
  createChargilyCheckout,
  getChargilyCheckout,
  isChargilyConfigured,
} from "../lib/chargily";
import {
  createSlickPayInvoice,
  getSlickPayMode,
  isSlickPayConfigured,
  SLICKPAY_MIN_AMOUNT_DZD,
} from "../lib/slickpay";
import {
  deleteReceipt,
  isReceiptStorageConfigured,
  RECEIPT_MAX_BYTES,
  sniffReceiptMime,
  uploadReceipt,
} from "../lib/receipt-storage";
import { createNotificationBestEffort } from "./notifications.routes";

function envValue(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

function getPackPaymentMethods() {
  const ccpAccount = envValue("WALLET_CCP_ACCOUNT");
  const ccpKey = envValue("WALLET_CCP_KEY");
  const rip = envValue("WALLET_RIP");
  const beneficiary = envValue("WALLET_BENEFICIARY_NAME");
  return {
    online: isChargilyConfigured(),
    slickpay: {
      isConfigured: isSlickPayConfigured(),
      mode: getSlickPayMode(),
    },
    baridimob: {
      enabled: true,
      rip: rip ?? null,
      beneficiary: beneficiary ?? "Hamame Education",
      isConfigured: Boolean(rip),
    },
    ccp: {
      enabled: true,
      account: ccpAccount ?? null,
      key: ccpKey ?? null,
      beneficiary: beneficiary ?? "Hamame Education",
      isConfigured: Boolean(ccpAccount),
    },
    activationCode: { enabled: true },
    receiptUpload: isReceiptStorageConfigured(),
  };
}

// Chargily Pay V2 rejects checkouts below 75 DZD.
const CHARGILY_MIN_AMOUNT_DZD = 75;

function frontendUrl(): string {
  return (process.env.FRONTEND_URL?.trim() || "http://localhost:3001").replace(/\/+$/, "");
}

const router = Router();

// Ready-made Externat (Year 1 – Year 6) pack definitions.
const EXTERNAT_PACKS: readonly {
  packKey: string;
  yearNumber: number;
  yearLabel: string;
}[] = [
  { packKey: "externat-y1", yearNumber: 1, yearLabel: "Year 1" },
  { packKey: "externat-y2", yearNumber: 2, yearLabel: "Year 2" },
  { packKey: "externat-y3", yearNumber: 3, yearLabel: "Year 3" },
  { packKey: "externat-y4", yearNumber: 4, yearLabel: "Year 4" },
  { packKey: "externat-y5", yearNumber: 5, yearLabel: "Year 5" },
  { packKey: "externat-y6", yearNumber: 6, yearLabel: "Year 6" },
];

// Official Algerian Résidanat syllabus pillar mapping over canonical Externat modules
// (read-time grouping only — zero duplicate DB rows).
export type ResidanatPillarKey = "fondamentales" | "medicale" | "chirurgicale";

const CHIRURGICALE_MODULES = new Set([
  "Gastro-Hépato-Entérologie",
  "Appareil Locomoteur",
  "Gynécologie-Obstétrique",
  "Uro-Néphrologie",
  "ORL",
  "Ophtalmologie",
  "Chirurgie Générale",
]);

const MEDICALE_MODULES = new Set([
  "Cardiologie",
  "Pneumologie",
  "Neurologie",
  "Maladies Infectieuses",
  "Hémato-Oncologie",
  "Endocrinologie",
  "Pédiatrie",
  "Psychiatrie / Santé Mentale",
  "Dermatologie",
  "Gériatrie",
  "Maladies Systémiques",
  "Épidémiologie",
  "Médecine du Travail",
  "Médecine Légale",
  "UMC",
]);

function classifyResidanatPillar(category: string): ResidanatPillarKey {
  if (CHIRURGICALE_MODULES.has(category)) return "chirurgicale";
  if (MEDICALE_MODULES.has(category)) return "medicale";
  return "fondamentales";
}

// Stale-While-Revalidate in-memory LRU cache for catalog structure (60s fresh, 10m stale).
const CACHE_FRESH_MS = 60_000;
const CACHE_STALE_MS = 10 * 60_000;
const CACHE_MAX = 250;

interface SwrEntry<T> {
  freshUntil: number;
  staleUntil: number;
  value: T;
}

function createSwrCache<T>() {
  const map = new Map<string, SwrEntry<T>>();
  const inFlight = new Set<string>();
  return {
    get(key: string): { value: T; isStale: boolean } | undefined {
      const hit = map.get(key);
      if (!hit) return undefined;
      const now = Date.now();
      if (now > hit.staleUntil) {
        map.delete(key);
        return undefined;
      }
      map.delete(key);
      map.set(key, hit);
      return { value: hit.value, isStale: now > hit.freshUntil };
    },
    set(key: string, value: T): void {
      if (map.size >= CACHE_MAX) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      const now = Date.now();
      map.set(key, {
        freshUntil: now + CACHE_FRESH_MS,
        staleUntil: now + CACHE_STALE_MS,
        value,
      });
    },
    refreshInBackground(key: string, loader: () => Promise<T>): void {
      if (inFlight.has(key)) return;
      inFlight.add(key);
      loader()
        .then((val) => this.set(key, val))
        .catch(() => {})
        .finally(() => inFlight.delete(key));
    },
    clear(): void {
      map.clear();
      inFlight.clear();
    },
  };
}

function extractSittingFaculty(label: string | null): string | null {
  if (!label) return null;
  const trimmed = label.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/\s+\d{4}$/, "").trim();
  if (!cleaned) return null;
  if (/^(externat|r[eé]sidanat)\b/i.test(cleaned)) return null;
  return cleaned;
}

function combineAnd(clauses: Prisma.Sql[]): Prisma.Sql {
  if (clauses.length === 0) return Prisma.sql`TRUE`;
  return Prisma.join(clauses, " AND ");
}

export interface PackProgress {
  resolved: number;
  correct: number;
  incorrect: number;
  unanswered: number;
  accuracy: number | null;
}

function buildProgress(total: number, resolved: number, gradableAnswered: number, correct: number): PackProgress {
  const clampedResolved = Math.min(total, resolved);
  const incorrect = Math.max(0, gradableAnswered - correct);
  return {
    resolved: clampedResolved,
    correct,
    incorrect,
    unanswered: Math.max(0, total - clampedResolved),
    accuracy: gradableAnswered > 0 ? Math.round((correct / gradableAnswered) * 100) : null,
  };
}

// ---------------------------------------------------------------------------
// GET /api/packs — Ready-made Free Annales, Externat (Y1–Y6) & Résidanat catalog
// Optional ?faculty=<slug> scopes Externat Y1–Y6, Résidanat, and Free Annales to one faculty.
// ---------------------------------------------------------------------------

export interface PackFacultyOption {
  slug: string;
  name: string;
  shortName: string;
  facultyId: string;
  sittingFaculty: string;
  externatCount: number;
  residanatCount: number;
}

interface CatalogPackBase {
  packKey: string;
  kind: "annales" | "externat" | "residanat";
  isFree: boolean;
  yearLabel: string;
  yearNumber: number | null;
  facultyId: string | null;
  facultySlug: string | null;
  facultyName: string | null;
  shortFacultyName: string | null;
  sittingFaculty: string | null;
  totalQuestions: number;
  byType: { QCS: number; QCM: number; QROC: number };
  moduleCount: number;
  minExamYear: number | null;
  maxExamYear: number | null;
  examYearCount: number;
}

interface ListCatalogPayload {
  faculties: PackFacultyOption[];
  selectedFaculty: string | null;
  packs: CatalogPackBase[];
}

const listCatalogCache = createSwrCache<ListCatalogPayload>();

const listPacksQuerySchema = z.object({
  faculty: z.string().trim().min(1).max(60).optional(),
});

async function loadPacksCatalogBase(
  viewerUniversityId: string | null,
  facultySlugParam: string | null,
  excludedAnnalesFacSlugs: readonly string[] = []
): Promise<ListCatalogPayload> {
  const univClause = viewerUniversityId
    ? Prisma.sql`(q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)`
    : Prisma.sql`q.university_id IS NULL`;

  // Sequential await (pooler-safe): load visible fac-* faculties first.
  const visibleFaculties = await prisma.faculty.findMany({
    where: { rolloutStatus: { in: ["beta", "live"] }, slug: { startsWith: "fac-" } },
    select: { id: true, slug: true, name: true },
    orderBy: { name: "asc" },
  });
  const facBySlug = new Map(visibleFaculties.map((f) => [f.slug, f]));

  const selectedFac =
    facultySlugParam && facultySlugParam !== "national" ? facBySlug.get(facultySlugParam) ?? null : null;
  const selectedSittingFac = selectedFac ? SLUG_TO_SITTING_FACULTY[selectedFac.slug] ?? facultyShortName(selectedFac.name) : null;

  // Single-pass query: computes faculty counts (for switcher), per-year Externat (global or faculty-scoped),
  // per-faculty Résidanat, and Free Annales Officielles (Résidanat concours papers with exam_year IS NOT NULL).
  const extSittingWhere = selectedSittingFac
    ? Prisma.sql`(q.sitting_label = ${selectedSittingFac} OR q.sitting_label LIKE ${`${selectedSittingFac} %`} OR ${selectedSittingFac} = ANY(q.pack_faculties))`
    : Prisma.sql`TRUE`;

  const annalesFacultyWhere = selectedFac
    ? Prisma.sql`q.faculty_id = ${selectedFac.id}`
    : excludedAnnalesFacSlugs.length > 0
      ? Prisma.sql`q.faculty_slug <> ALL(${[...excludedAnnalesFacSlugs]}::text[])`
      : Prisma.sql`TRUE`;

  const excludedCategories = [...EXCLUDED_RESIDANAT_EXTERNAT_MODULES];
  const facIds = visibleFaculties.map((f) => f.id);
  const facSlugs = visibleFaculties.map((f) => f.slug);
  const facNames = visibleFaculties.map((f) => f.name);
  const facSittings = visibleFaculties.map(
    (f) => SLUG_TO_SITTING_FACULTY[f.slug] ?? facultyShortName(f.name)
  );

  const rows = await prisma.$queryRaw<
    {
      bucket: string;
      k1: string | null;
      k2: string | null;
      k3: string | null;
      total: number;
      qcs: number;
      qcm: number;
      qroc: number;
      module_count: number;
      min_exam_year: number | null;
      max_exam_year: number | null;
      exam_year_count: number;
    }[]
  >(Prisma.sql`
    WITH base AS MATERIALIZED (
      SELECT
        y.label AS year_label,
        f.id::text AS faculty_id,
        f.slug AS faculty_slug,
        f.name AS faculty_name,
        q.type,
        q.source,
        q.sitting_label,
        q.pack_faculties,
        q.category,
        q.exam_year
      FROM questions q
      INNER JOIN units u ON u.id = q.unit_id
      INNER JOIN modules m ON m.id = u.module_id
      INNER JOIN years y ON y.id = m.year_id
      INNER JOIN faculties f ON f.id = y.faculty_id
      WHERE q.status = 'approved'
        AND f.rollout_status IN ('beta', 'live')
        AND ${univClause}
    )
    SELECT
      'externat_year'::text AS bucket,
      year_label AS k1,
      NULL::text AS k2,
      NULL::text AS k3,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE type = 'QCS')::int AS qcs,
      COUNT(*) FILTER (WHERE type = 'QCM')::int AS qcm,
      COUNT(*) FILTER (WHERE type = 'QROC')::int AS qroc,
      COUNT(DISTINCT NULLIF(btrim(category), ''))::int AS module_count,
      MIN(exam_year)::int AS min_exam_year,
      MAX(exam_year)::int AS max_exam_year,
      COUNT(DISTINCT exam_year)::int AS exam_year_count
    FROM base q
    WHERE year_label <> 'Résidanat' AND ${extSittingWhere}
    GROUP BY year_label

    UNION ALL

    SELECT
      'residanat_fac'::text AS bucket,
      fac.faculty_id AS k1,
      fac.faculty_slug AS k2,
      fac.faculty_name AS k3,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE b.type = 'QCS')::int AS qcs,
      COUNT(*) FILTER (WHERE b.type = 'QCM')::int AS qcm,
      COUNT(*) FILTER (WHERE b.type = 'QROC')::int AS qroc,
      COUNT(DISTINCT NULLIF(btrim(b.category), ''))::int AS module_count,
      COALESCE(MIN(b.exam_year) FILTER (WHERE b.year_label = 'Résidanat'), MIN(b.exam_year))::int AS min_exam_year,
      COALESCE(MAX(b.exam_year) FILTER (WHERE b.year_label = 'Résidanat'), MAX(b.exam_year))::int AS max_exam_year,
      COUNT(DISTINCT b.exam_year) FILTER (WHERE b.year_label = 'Résidanat')::int AS exam_year_count
    FROM unnest(
      ${facIds}::text[],
      ${facSlugs}::text[],
      ${facNames}::text[],
      ${facSittings}::text[]
    ) AS fac(faculty_id, faculty_slug, faculty_name, sitting_fac)
    INNER JOIN base b ON (
      (b.year_label = 'Résidanat' AND b.faculty_slug = fac.faculty_slug)
      OR (
        b.year_label <> 'Résidanat'
        AND COALESCE(btrim(b.category), '') <> ALL(${excludedCategories}::text[])
        AND (b.sitting_label = fac.sitting_fac OR b.sitting_label LIKE fac.sitting_fac || ' %' OR fac.sitting_fac = ANY(b.pack_faculties))
      )
    )
    GROUP BY fac.faculty_id, fac.faculty_slug, fac.faculty_name

    UNION ALL

    SELECT
      'switcher_res'::text AS bucket,
      faculty_slug AS k1,
      NULL::text AS k2,
      NULL::text AS k3,
      COUNT(*)::int AS total,
      0::int AS qcs,
      0::int AS qcm,
      0::int AS qroc,
      0::int AS module_count,
      NULL::int AS min_exam_year,
      NULL::int AS max_exam_year,
      0::int AS exam_year_count
    FROM base
    WHERE year_label = 'Résidanat' AND faculty_slug <> 'medicine'
    GROUP BY faculty_slug

    UNION ALL

    SELECT
      'annales_free'::text AS bucket,
      NULL::text AS k1,
      NULL::text AS k2,
      NULL::text AS k3,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE type = 'QCS')::int AS qcs,
      COUNT(*) FILTER (WHERE type = 'QCM')::int AS qcm,
      COUNT(*) FILTER (WHERE type = 'QROC')::int AS qroc,
      COUNT(DISTINCT NULLIF(btrim(category), ''))::int AS module_count,
      MIN(exam_year)::int AS min_exam_year,
      MAX(exam_year)::int AS max_exam_year,
      COUNT(DISTINCT exam_year)::int AS exam_year_count
    FROM base q
    WHERE q.year_label = 'Résidanat' AND q.exam_year IS NOT NULL AND ${annalesFacultyWhere}

    UNION ALL

    SELECT
      'switcher_ext'::text AS bucket,
      sitting_label AS k1,
      NULL::text AS k2,
      NULL::text AS k3,
      COUNT(*)::int AS total,
      0::int AS qcs,
      0::int AS qcm,
      0::int AS qroc,
      0::int AS module_count,
      NULL::int AS min_exam_year,
      NULL::int AS max_exam_year,
      0::int AS exam_year_count
    FROM base
    WHERE year_label <> 'Résidanat' AND sitting_label IS NOT NULL
    GROUP BY sitting_label
  `);

  const extByYear = new Map<string, (typeof rows)[number]>();
  const resFacRows: (typeof rows)[number][] = [];
  let annalesRow: (typeof rows)[number] | null = null;
  const extCountBySlug = new Map<string, number>();
  const resCountBySlug = new Map<string, number>();

  for (const r of rows) {
    switch (r.bucket) {
      case "externat_year":
        if (r.k1) extByYear.set(r.k1, r);
        break;
      case "residanat_fac":
        if (r.k2 && r.total > 0) {
          resFacRows.push(r);
        }
        break;
      case "switcher_res":
        if (r.k1 && r.total > 0) {
          resCountBySlug.set(r.k1, r.total);
        }
        break;
      case "annales_free":
        annalesRow = r;
        break;
      case "switcher_ext": {
        const facName = extractSittingFaculty(r.k1);
        if (facName) {
          const slug = SITTING_FACULTY_TO_SLUG[facName];
          if (slug) extCountBySlug.set(slug, (extCountBySlug.get(slug) ?? 0) + r.total);
        }
        break;
      }
    }
  }

  const faculties: PackFacultyOption[] = visibleFaculties
    .map((f) => ({
      slug: f.slug,
      name: f.name,
      shortName: facultyShortName(f.name),
      facultyId: f.id,
      sittingFaculty: SLUG_TO_SITTING_FACULTY[f.slug] ?? facultyShortName(f.name),
      externatCount: extCountBySlug.get(f.slug) ?? 0,
      residanatCount: resCountBySlug.get(f.slug) ?? 0,
    }))
    .sort((a, b) => b.externatCount + b.residanatCount - (a.externatCount + a.residanatCount));

  const packs: CatalogPackBase[] = [];

  // 1. Dedicated Free Pack: Pack Annales Officielles (National or scoped to selected faculty)
  if (annalesRow && annalesRow.total > 0) {
    packs.push({
      packKey: selectedFac ? `annales-${selectedFac.slug}` : "annales-national",
      kind: "annales",
      isFree: true,
      yearLabel: "Annales Officielles",
      yearNumber: null,
      facultyId: selectedFac?.id ?? null,
      facultySlug: selectedFac?.slug ?? null,
      facultyName: selectedFac?.name ?? null,
      shortFacultyName: selectedFac ? facultyShortName(selectedFac.name) : null,
      sittingFaculty: selectedSittingFac,
      totalQuestions: annalesRow.total,
      byType: { QCS: annalesRow.qcs, QCM: annalesRow.qcm, QROC: annalesRow.qroc },
      moduleCount: annalesRow.module_count,
      minExamYear: annalesRow.min_exam_year,
      maxExamYear: annalesRow.max_exam_year,
      examYearCount: annalesRow.exam_year_count,
    });
  }

  // 2. Externat Y1–Y6 packs (National or scoped to selected faculty)
  for (const def of EXTERNAT_PACKS) {
    const r = extByYear.get(def.yearLabel);
    packs.push({
      packKey: def.packKey,
      kind: "externat",
      isFree: false,
      yearLabel: def.yearLabel,
      yearNumber: def.yearNumber,
      facultyId: selectedFac?.id ?? null,
      facultySlug: selectedFac?.slug ?? null,
      facultyName: selectedFac?.name ?? null,
      shortFacultyName: selectedFac ? facultyShortName(selectedFac.name) : null,
      sittingFaculty: selectedSittingFac,
      totalQuestions: r?.total ?? 0,
      byType: { QCS: r?.qcs ?? 0, QCM: r?.qcm ?? 0, QROC: r?.qroc ?? 0 },
      moduleCount: r?.module_count ?? 0,
      minExamYear: r?.min_exam_year ?? null,
      maxExamYear: r?.max_exam_year ?? null,
      examYearCount: r?.exam_year_count ?? 0,
    });
  }

  // 3. Résidanat packs — strictly per faculty/wilaya (if a faculty is selected, show that faculty's pack; else all faculties)
  resFacRows.sort((a, b) => b.total - a.total || (a.k3 ?? "").localeCompare(b.k3 ?? ""));

  if (!selectedFac) {
    for (const rf of resFacRows) {
      packs.push({
        packKey: `residanat-${rf.k2}`,
        kind: "residanat",
        isFree: false,
        yearLabel: "Résidanat",
        yearNumber: null,
        facultyId: rf.k1,
        facultySlug: rf.k2,
        facultyName: rf.k3,
        shortFacultyName: rf.k3 ? facultyShortName(rf.k3) : null,
        sittingFaculty: rf.k2 ? SLUG_TO_SITTING_FACULTY[rf.k2] ?? null : null,
        totalQuestions: rf.total,
        byType: { QCS: rf.qcs, QCM: rf.qcm, QROC: rf.qroc },
        moduleCount: rf.module_count,
        minExamYear: rf.min_exam_year,
        maxExamYear: rf.max_exam_year,
        examYearCount: rf.exam_year_count,
      });
    }
  } else {
    const match = resFacRows.find((rf) => rf.k2 === selectedFac.slug);
    if (match) {
      packs.push({
        packKey: `residanat-${match.k2}`,
        kind: "residanat",
        isFree: false,
        yearLabel: "Résidanat",
        yearNumber: null,
        facultyId: match.k1,
        facultySlug: match.k2,
        facultyName: match.k3,
        shortFacultyName: match.k3 ? facultyShortName(match.k3) : null,
        sittingFaculty: selectedSittingFac,
        totalQuestions: match.total,
        byType: { QCS: match.qcs, QCM: match.qcm, QROC: match.qroc },
        moduleCount: match.module_count,
        minExamYear: match.min_exam_year,
        maxExamYear: match.max_exam_year,
        examYearCount: match.exam_year_count,
      });
    }
  }

  return {
    faculties,
    selectedFaculty: selectedFac?.slug ?? null,
    packs,
  };
}

function shouldHideEmptyPack(totalQuestions: number, hasOwnedAccess: boolean): boolean {
  return totalQuestions <= 0 && !hasOwnedAccess;
}

const PACKS_CATALOG_FRESH_TTL_MS = 15 * 60 * 1000;
const PACKS_CATALOG_STALE_TTL_MS = 60 * 60 * 1000;

export async function warmPacksCatalogCache(): Promise<void> {
  const configsMap = await loadPackConfigsMap(prisma);
  const excludedAnnalesFacSlugs = getExcludedFreeAnnalesFacultySlugs(configsMap);
  const cacheKey = `__global__::national::${excludedAnnalesFacSlugs.join(",")}`;
  await getOrLoadCachedSWR(
    `counts:packs:list:${cacheKey}`,
    PACKS_CATALOG_FRESH_TTL_MS,
    PACKS_CATALOG_STALE_TTL_MS,
    () => loadPacksCatalogBase(null, null, excludedAnnalesFacSlugs)
  );
}

async function listPacks(req: Request, res: Response, next: NextFunction) {
  try {
    const query = req.query as unknown as z.infer<typeof listPacksQuerySchema>;
    const userId = req.auth?.userId;
    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);
    const facultySlug = query.faculty && query.faculty !== "national" ? query.faculty : null;
    // Sequential awaits for Supabase pooler safety.
    const premiumScope = userId ? await resolvePremiumScope(prisma, userId) : null;
    const configsMap = await loadPackConfigsMap(prisma);
    const isUnrestricted = Boolean(premiumScope?.unrestricted);
    const excludedAnnalesFacSlugs =
      !isUnrestricted && !facultySlug ? getExcludedFreeAnnalesFacultySlugs(configsMap) : [];
    const cacheKey = `${viewerUniversityId ?? "__global__"}::${facultySlug ?? "national"}::${excludedAnnalesFacSlugs.join(",")}`;

    const catalog = await getOrLoadCachedSWR(
      `counts:packs:list:${cacheKey}`,
      PACKS_CATALOG_FRESH_TTL_MS,
      PACKS_CATALOG_STALE_TTL_MS,
      () => loadPacksCatalogBase(viewerUniversityId, facultySlug, excludedAnnalesFacSlugs)
    );

    // Attach personal progress in 1 sequential SQL query when authenticated.
    const progressByKey = new Map<string, { resolved: number; gradable: number; correct: number }>();
    if (userId) {
      const univClause = viewerUniversityId
        ? Prisma.sql`(q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)`
        : Prisma.sql`q.university_id IS NULL`;

      const selectedOpt = catalog.selectedFaculty
        ? catalog.faculties.find((f) => f.slug === catalog.selectedFaculty) ?? null
        : null;
      const extSittingWhere = selectedOpt
        ? Prisma.sql`(q.sitting_label = ${selectedOpt.sittingFaculty} OR q.sitting_label LIKE ${`${selectedOpt.sittingFaculty} %`} OR ${selectedOpt.sittingFaculty} = ANY(q.pack_faculties))`
        : Prisma.sql`TRUE`;
      const annalesFacultyWhere = selectedOpt
        ? Prisma.sql`q.faculty_id = ${selectedOpt.facultyId}::uuid`
        : Prisma.sql`TRUE`;
      const excludedCategories = [...EXCLUDED_RESIDANAT_EXTERNAT_MODULES];
      const progFacSlugs = catalog.faculties.map((f) => f.slug);
      const progFacSittings = catalog.faculties.map((f) => f.sittingFaculty);

      const progRows = await prisma.$queryRaw<
        {
          bucket: string;
          k1: string | null;
          resolved: number;
          gradable: number;
          correct: number;
        }[]
      >(Prisma.sql`
        WITH latest AS MATERIALIZED (
          SELECT DISTINCT ON (sq.question_id)
            sq.question_id,
            a.is_correct
          FROM attempts a
          INNER JOIN session_questions sq ON sq.id = a.session_question_id
          INNER JOIN study_sessions s ON s.id = sq.session_id
          WHERE s.user_id = ${userId}::uuid
          ORDER BY sq.question_id, a.answered_at DESC
        ),
        joined AS MATERIALIZED (
          SELECT
            y.label AS year_label,
            f.id AS faculty_id,
            f.slug AS faculty_slug,
            q.type,
            q.source,
            q.category,
            q.exam_year,
            q.sitting_label,
            q.pack_faculties,
            l.is_correct
          FROM latest l
          INNER JOIN questions q ON q.id = l.question_id
          INNER JOIN units u ON u.id = q.unit_id
          INNER JOIN modules m ON m.id = u.module_id
          INNER JOIN years y ON y.id = m.year_id
          INNER JOIN faculties f ON f.id = y.faculty_id
          WHERE q.status = 'approved'
            AND f.rollout_status IN ('beta', 'live')
            AND ${univClause}
        )
        SELECT
          'externat_year'::text AS bucket,
          year_label AS k1,
          COUNT(*)::int AS resolved,
          COUNT(*) FILTER (WHERE type IN ('QCS', 'QCM') AND is_correct IS NOT NULL)::int AS gradable,
          COUNT(*) FILTER (WHERE type IN ('QCS', 'QCM') AND is_correct IS TRUE)::int AS correct
        FROM joined q
        WHERE year_label <> 'Résidanat' AND ${extSittingWhere}
        GROUP BY year_label

        UNION ALL

        SELECT
          'residanat_fac'::text AS bucket,
          fac.faculty_slug AS k1,
          COUNT(*)::int AS resolved,
          COUNT(*) FILTER (WHERE j.type IN ('QCS', 'QCM') AND j.is_correct IS NOT NULL)::int AS gradable,
          COUNT(*) FILTER (WHERE j.type IN ('QCS', 'QCM') AND j.is_correct IS TRUE)::int AS correct
        FROM unnest(
          ${progFacSlugs}::text[],
          ${progFacSittings}::text[]
        ) AS fac(faculty_slug, sitting_fac)
        INNER JOIN joined j ON (
          (j.year_label = 'Résidanat' AND j.faculty_slug = fac.faculty_slug)
          OR (
            j.year_label <> 'Résidanat'
            AND COALESCE(btrim(j.category), '') <> ALL(${excludedCategories}::text[])
            AND (j.sitting_label = fac.sitting_fac OR j.sitting_label LIKE fac.sitting_fac || ' %' OR fac.sitting_fac = ANY(j.pack_faculties))
          )
        )
        GROUP BY fac.faculty_slug

        UNION ALL

        SELECT
          'annales_free'::text AS bucket,
          NULL::text AS k1,
          COUNT(*)::int AS resolved,
          COUNT(*) FILTER (WHERE type IN ('QCS', 'QCM') AND is_correct IS NOT NULL)::int AS gradable,
          COUNT(*) FILTER (WHERE type IN ('QCS', 'QCM') AND is_correct IS TRUE)::int AS correct
        FROM joined q
        WHERE q.year_label = 'Résidanat' AND q.exam_year IS NOT NULL AND ${annalesFacultyWhere}
      `);

      for (const r of progRows) {
        if (r.bucket === "externat_year" && r.k1) {
          const ext = EXTERNAT_PACKS.find((p) => p.yearLabel === r.k1);
          if (ext) progressByKey.set(ext.packKey, { resolved: r.resolved, gradable: r.gradable, correct: r.correct });
        } else if (r.bucket === "residanat_fac" && r.k1) {
          progressByKey.set(`residanat-${r.k1}`, { resolved: r.resolved, gradable: r.gradable, correct: r.correct });
        } else if (r.bucket === "annales_free") {
          const key = selectedOpt ? `annales-${selectedOpt.slug}` : "annales-national";
          progressByKey.set(key, { resolved: r.resolved, gradable: r.gradable, correct: r.correct });
        }
      }
    }

    const pricingSettings = await loadPricingSettings(prisma);
    const packAccesses = premiumScope?.packAccesses ?? [];
    const selectedFacObj = catalog.selectedFaculty
      ? catalog.faculties.find((f) => f.slug === catalog.selectedFaculty) ?? null
      : null;
    const activeFacSlugs = catalog.faculties.map((f) => f.slug);

    const now = new Date();
    const packs = catalog.packs
      .map((base) => {
        const facSlugForCfg = base.kind === "externat" ? selectedFacObj?.slug ?? null : null;
        const cfg = resolvePackConfig(configsMap, base.packKey, facSlugForCfg);

        let groupSummary: ParentGroupSummary | null = null;
        if (activeFacSlugs.length > 0) {
          if (base.packKey === "annales-national") {
            groupSummary = summarizeParentGroupModes(
              activeFacSlugs.map((slug) => resolvePackConfig(configsMap, `annales-${slug}`).accessMode)
            );
          } else if (base.kind === "externat" && !selectedFacObj) {
            groupSummary = summarizeParentGroupModes(
              activeFacSlugs.map((slug) => resolvePackConfig(configsMap, base.packKey, slug).accessMode)
            );
          }
        }

        const { effectiveAccessMode, isFree, isPartialFree } = resolveEffectiveGroupAccess(
          groupSummary,
          cfg.accessMode
        );

        if (effectiveAccessMode === "hidden" && !isUnrestricted) {
          return null;
        }

        const p = progressByKey.get(base.packKey);
        let access: "free" | "unlocked" | "locked" = "locked";
        let hasOwnedAccess = false;
        let unlockedFacultyName: string | null = null;

        if (base.kind === "annales" || base.kind === "residanat") {
          if (
            premiumScope?.allResidanatFaculties ||
            packAccesses.some(
              (pa) => pa.kind === "residanat" && base.facultyId !== null && base.facultyId === pa.facultyId
            )
          ) {
            hasOwnedAccess = true;
          }
        } else if (base.kind === "externat") {
          const ownedForYear = packAccesses.filter(
            (pa) => pa.kind === "externat" && base.yearNumber === pa.yearNumber
          );
          if (ownedForYear.length > 0) {
            if (!selectedFacObj || ownedForYear.some((pa) => pa.facultyId === selectedFacObj.facultyId)) {
              hasOwnedAccess = true;
            } else {
              unlockedFacultyName = ownedForYear[0]!.facultyName;
            }
          }
        }

        if (isFree) {
          access = "free";
        } else if (isUnrestricted || hasOwnedAccess) {
          access = "unlocked";
        }

        // Hide empty (0-QCM) packs from the student-facing catalog unless the user already owns them.
        if (shouldHideEmptyPack(base.totalQuestions, hasOwnedAccess)) {
          return null;
        }

        const pricing = buildPackPricing(base.packKey, { ...cfg, accessMode: effectiveAccessMode }, now);

        return {
          ...base,
          isFree,
          isPartialFree,
          ...(groupSummary
            ? {
                freeFacultyCount: groupSummary.freeCount,
                totalFacultyCount: groupSummary.totalCount,
              }
            : {}),
          accessMode: effectiveAccessMode,
          access,
          unlockedFacultyName,
          pricing,
          progress: buildProgress(base.totalQuestions, p?.resolved ?? 0, p?.gradable ?? 0, p?.correct ?? 0),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    const allPacksFree = areAllVisiblePacksFree(configsMap, activeFacSlugs);

    if (!userId && !req.headers?.authorization && typeof res.setHeader === "function") {
      res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
    }

    res.status(200).json({
      faculties: catalog.faculties,
      selectedFaculty: catalog.selectedFaculty,
      pricingSettings,
      allPacksFree,
      packs,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/", optionalAuth, validateQuery(listPacksQuerySchema), listPacks);

// ---------------------------------------------------------------------------
// GET /api/packs/:packKey — Single Pack drill-down
// Supports:
//  - externat-y1..y6 (optional ?sittingFaculties=...)
//  - residanat-national & residanat-fac-* (supports ?tab=annales | externat_program)
//  - annales-national & annales-fac-* (isFree: true, source = 'official_exam')
// ---------------------------------------------------------------------------

const stringArrayParam = z.preprocess((value) => {
  if (value === undefined) return undefined;
  const parts = Array.isArray(value) ? value : String(value).split(",");
  return parts.map((p) => String(p).trim()).filter((p) => p.length > 0);
}, z.array(z.string().min(1).max(120)).optional());

const typeArrayParam = z.preprocess((value) => {
  if (value === undefined) return undefined;
  const parts = Array.isArray(value) ? value : String(value).split(",");
  return parts.map((p) => String(p).trim()).filter((p) => p.length > 0);
}, z.array(z.enum(["QCS", "QCM", "QROC", "CLINICAL_CASE"])).optional());

const yearArrayParam = z.preprocess((value) => {
  if (value === undefined) return undefined;
  const parts = Array.isArray(value) ? value : String(value).split(",");
  return parts.map((p) => Number(String(p).trim())).filter((n) => Number.isFinite(n));
}, z.array(z.number().int().min(1000).max(9999)).max(60).optional());

const boolParam = z.preprocess((value) => {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  const s = String(value).trim().toLowerCase();
  if (s === "true" || s === "1") return true;
  if (s === "false" || s === "0" || s === "") return false;
  return value;
}, z.boolean().optional().default(false));

const packDetailQuerySchema = z.object({
  tab: z.enum(["annales", "externat_program"]).optional().default("annales"),
  faculty: z.string().trim().min(1).max(60).optional(),
  types: typeArrayParam,
  sittingFaculties: stringArrayParam,
  allFaculties: boolParam,
  examYears: yearArrayParam,
  periods: stringArrayParam,
});

function resolveEffectiveSittingFaculties(
  scope: PackScopeResolved,
  effectiveTab: "annales" | "externat_program",
  query: z.infer<typeof packDetailQuerySchema>
): string[] | undefined {
  if (query.sittingFaculties && query.sittingFaculties.length > 0) {
    return query.sittingFaculties;
  }
  if (scope.kind === "externat" && query.faculty && query.faculty.startsWith("fac-")) {
    const sittingFac = SLUG_TO_SITTING_FACULTY[query.faculty];
    if (sittingFac) return [sittingFac];
  }
  // Faculty-scoped Pack Résidanat Complet Tab 2 defaults to that faculty's own
  // non-excluded Externat modules (aligning Tab 1 + Tab 2 with the card total),
  // unless the student explicitly expands to all faculties via ?allFaculties=true.
  if (
    scope.kind === "residanat" &&
    effectiveTab === "externat_program" &&
    scope.sittingFaculty &&
    !query.allFaculties
  ) {
    return [scope.sittingFaculty];
  }
  return undefined;
}

interface PackScopeResolved {
  packKey: string;
  kind: "annales" | "externat" | "residanat";
  isFree: boolean;
  yearLabel: string;
  yearNumber: number | null;
  facultyId: string | null;
  facultySlug: string | null;
  facultyName: string | null;
  shortFacultyName: string | null;
  sittingFaculty: string | null;
}

async function resolvePackScope(packKey: string): Promise<PackScopeResolved> {
  const ext = EXTERNAT_PACKS.find((p) => p.packKey === packKey);
  if (ext) {
    return {
      packKey: ext.packKey,
      kind: "externat",
      isFree: false,
      yearLabel: ext.yearLabel,
      yearNumber: ext.yearNumber,
      facultyId: null,
      facultySlug: null,
      facultyName: null,
      shortFacultyName: null,
      sittingFaculty: null,
    };
  }
  if (packKey === "residanat-national") {
    return {
      packKey: "residanat-national",
      kind: "residanat",
      isFree: false,
      yearLabel: "Résidanat",
      yearNumber: null,
      facultyId: null,
      facultySlug: null,
      facultyName: null,
      shortFacultyName: null,
      sittingFaculty: null,
    };
  }
  if (packKey.startsWith("residanat-")) {
    const slug = packKey.slice("residanat-".length);
    if (slug && slug !== "medicine") {
      const fac = await prisma.faculty.findFirst({
        where: { slug, rolloutStatus: { in: ["beta", "live"] } },
        select: { id: true, slug: true, name: true },
      });
      if (fac) {
        return {
          packKey,
          kind: "residanat",
          isFree: false,
          yearLabel: "Résidanat",
          yearNumber: null,
          facultyId: fac.id,
          facultySlug: fac.slug,
          facultyName: fac.name,
          shortFacultyName: facultyShortName(fac.name),
          sittingFaculty: SLUG_TO_SITTING_FACULTY[fac.slug] ?? facultyShortName(fac.name),
        };
      }
    }
  }
  if (packKey === "annales-national") {
    return {
      packKey: "annales-national",
      kind: "annales",
      isFree: true,
      yearLabel: "Annales Officielles",
      yearNumber: null,
      facultyId: null,
      facultySlug: null,
      facultyName: null,
      shortFacultyName: null,
      sittingFaculty: null,
    };
  }
  if (packKey.startsWith("annales-")) {
    const slug = packKey.slice("annales-".length);
    if (slug && slug !== "medicine") {
      const fac = await prisma.faculty.findFirst({
        where: { slug, rolloutStatus: { in: ["beta", "live"] } },
        select: { id: true, slug: true, name: true },
      });
      if (fac) {
        return {
          packKey,
          kind: "annales",
          isFree: true,
          yearLabel: "Annales Officielles",
          yearNumber: null,
          facultyId: fac.id,
          facultySlug: fac.slug,
          facultyName: fac.name,
          shortFacultyName: facultyShortName(fac.name),
          sittingFaculty: SLUG_TO_SITTING_FACULTY[fac.slug] ?? facultyShortName(fac.name),
        };
      }
    }
  }
  throw new ApiError(404, "PACK_NOT_FOUND", "No pack exists with this key.");
}

interface PackDetailCatalogBase {
  totalQuestions: number;
  byType: Array<{ type: string; count: number }>;
  bySittingFaculty: Array<{ faculty: string; count: number }>;
  byPeriod: Array<{ period: string; count: number }>;
  byExamYear: Array<{ examYear: number; count: number }>;
  modules: Array<{
    category: string;
    total: number;
    byType: Array<{ type: string; count: number }>;
    cours: Array<{ subcategory: string; total: number }>;
  }>;
}

const packDetailCache = createSwrCache<PackDetailCatalogBase>();

export function invalidatePacksCaches(): void {
  listCatalogCache.clear();
  packDetailCache.clear();
  invalidateResponseCache("counts:packs:");
}

function buildSittingFacSql(sittingFaculties: string[] | undefined, colPrefix = ""): Prisma.Sql | null {
  if (!sittingFaculties || sittingFaculties.length === 0) return null;
  const col = colPrefix ? Prisma.raw(`${colPrefix}sitting_label`) : Prisma.raw("sitting_label");
  const packFacCol = colPrefix ? Prisma.raw(`${colPrefix}pack_faculties`) : Prisma.raw("pack_faculties");
  return Prisma.sql`(${Prisma.join(
    sittingFaculties.map((fac) =>
      fac === UNSPECIFIED_SITTING_FACULTY
        ? Prisma.sql`(${col} IS NULL OR btrim(${col}) = '' OR ${col} = 'Externat' OR ${col} LIKE 'Externat %' OR ${col} = 'Résidanat' OR ${col} LIKE 'Résidanat %')`
        : Prisma.sql`(${col} = ${fac} OR ${col} LIKE ${`${fac} %`} OR ${fac} = ANY(${packFacCol}))`
    ),
    " OR "
  )})`;
}

function buildScopeBaseClauses(
  scope: PackScopeResolved,
  tab: "annales" | "externat_program",
  viewerUniversityId: string | null,
  excludedAnnalesFacSlugs: readonly string[] = []
): Prisma.Sql[] {
  const baseClauses: Prisma.Sql[] = [
    Prisma.sql`q.status = 'approved'`,
    Prisma.sql`f.rollout_status IN ('beta', 'live')`,
    viewerUniversityId
      ? Prisma.sql`(q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)`
      : Prisma.sql`q.university_id IS NULL`,
  ];

  if (scope.kind === "externat") {
    baseClauses.push(Prisma.sql`y.label = ${scope.yearLabel}`);
  } else if (scope.kind === "residanat") {
    if (tab === "externat_program") {
      baseClauses.push(Prisma.sql`y.label <> 'Résidanat'`);
      baseClauses.push(
        Prisma.sql`COALESCE(btrim(q.category), '') <> ALL(${[...EXCLUDED_RESIDANAT_EXTERNAT_MODULES]}::text[])`
      );
    } else {
      baseClauses.push(Prisma.sql`y.label = 'Résidanat'`);
      if (scope.facultyId) {
        baseClauses.push(Prisma.sql`f.id = ${scope.facultyId}::uuid`);
      } else if (excludedAnnalesFacSlugs.length > 0) {
        baseClauses.push(Prisma.sql`f.slug <> ALL(${[...excludedAnnalesFacSlugs]}::text[])`);
      }
    }
  } else if (scope.kind === "annales") {
    baseClauses.push(Prisma.sql`y.label = 'Résidanat'`);
    baseClauses.push(Prisma.sql`q.exam_year IS NOT NULL`);
    if (scope.facultyId) {
      baseClauses.push(Prisma.sql`f.id = ${scope.facultyId}::uuid`);
    } else if (excludedAnnalesFacSlugs.length > 0) {
      baseClauses.push(Prisma.sql`f.slug <> ALL(${[...excludedAnnalesFacSlugs]}::text[])`);
    }
  }

  return baseClauses;
}

async function loadPackDetailBase(
  scope: PackScopeResolved,
  query: z.infer<typeof packDetailQuerySchema>,
  viewerUniversityId: string | null,
  effectiveSittingFaculties: string[] | undefined,
  excludedAnnalesFacSlugs: readonly string[] = []
): Promise<PackDetailCatalogBase> {
  const effectiveTab = scope.kind === "residanat" ? query.tab : "annales";
  const baseClauses = buildScopeBaseClauses(scope, effectiveTab, viewerUniversityId, excludedAnnalesFacSlugs);

  const useSittingFacFacet =
    scope.kind === "externat" ||
    (scope.kind === "residanat" && effectiveTab === "externat_program");
  const usePeriodFacet =
    (scope.kind === "residanat" && effectiveTab === "annales") ||
    scope.kind === "annales";

  const typeClause =
    query.types && query.types.length > 0 ? Prisma.sql`type = ANY(${query.types}::text[])` : null;
  const sittingFacClause = useSittingFacFacet ? buildSittingFacSql(effectiveSittingFaculties) : null;
  const examYearClause =
    query.examYears && query.examYears.length > 0
      ? Prisma.sql`exam_year = ANY(${query.examYears}::int[])`
      : null;
  const periodClause =
    usePeriodFacet && query.periods && query.periods.length > 0
      ? Prisma.sql`period = ANY(${query.periods}::text[])`
      : null;

  const filterWhere = (opts: {
    skipType?: boolean;
    skipSittingFaculty?: boolean;
    skipExamYear?: boolean;
    skipPeriod?: boolean;
  }): Prisma.Sql => {
    const list: Prisma.Sql[] = [];
    if (!opts.skipType && typeClause) list.push(typeClause);
    if (!opts.skipSittingFaculty && sittingFacClause) list.push(sittingFacClause);
    if (!opts.skipExamYear && examYearClause) list.push(examYearClause);
    if (!opts.skipPeriod && periodClause) list.push(periodClause);
    return combineAnd(list);
  };

  const branches: Prisma.Sql[] = [
    Prisma.sql`SELECT 'total'::text AS kind, NULL::text AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({})}`,
    Prisma.sql`SELECT 'type'::text AS kind, type AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipType: true })} GROUP BY type`,
    Prisma.sql`SELECT 'exam_year'::text AS kind, NULL::text AS k1, NULL::text AS k2, exam_year AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipExamYear: true })} AND exam_year IS NOT NULL GROUP BY exam_year`,
    Prisma.sql`SELECT 'tree'::text AS kind, COALESCE(NULLIF(btrim(category), ''), 'Autre') AS k1, COALESCE(NULLIF(btrim(subcategory), ''), 'Général') AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({})} GROUP BY 2, 3`,
    Prisma.sql`SELECT 'cat_type'::text AS kind, COALESCE(NULLIF(btrim(category), ''), 'Autre') AS k1, type AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipType: true })} GROUP BY 2, 3`,
  ];

  if (useSittingFacFacet) {
    branches.push(
      Prisma.sql`SELECT 'sitting_faculty'::text AS kind, sitting_label AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipSittingFaculty: true })} GROUP BY sitting_label`
    );
  }
  if (usePeriodFacet) {
    branches.push(
      Prisma.sql`SELECT 'period'::text AS kind, period AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipPeriod: true })} AND period IS NOT NULL AND btrim(period) <> '' GROUP BY period`
    );
  }

  const rows = await prisma.$queryRaw<
    { kind: string; k1: string | null; k2: string | null; y: number | null; cnt: number }[]
  >(Prisma.sql`
    WITH base AS MATERIALIZED (
      SELECT
        q.type,
        q.exam_year,
        q.sitting_label,
        q.pack_faculties,
        q.period,
        q.category,
        q.subcategory
      FROM questions q
      INNER JOIN units u ON u.id = q.unit_id
      INNER JOIN modules m ON m.id = u.module_id
      INNER JOIN years y ON y.id = m.year_id
      INNER JOIN faculties f ON f.id = y.faculty_id
      WHERE ${combineAnd(baseClauses)}
    )
    ${Prisma.join(branches, " UNION ALL ")}
  `);

  let totalQuestions = 0;
  let unspecifiedCount = 0;
  const byType: Array<{ type: string; count: number }> = [];
  const sittingFacMap = new Map<string, number>();
  const byPeriod: Array<{ period: string; count: number }> = [];
  const byExamYear: Array<{ examYear: number; count: number }> = [];
  const modMap = new Map<string, { total: number; cours: Map<string, number>; byType: Map<string, number> }>();

  for (const r of rows) {
    const count = Number(r.cnt);
    switch (r.kind) {
      case "total":
        totalQuestions = count;
        break;
      case "type":
        if (r.k1) byType.push({ type: r.k1, count });
        break;
      case "exam_year":
        if (r.y !== null) byExamYear.push({ examYear: r.y, count });
        break;
      case "sitting_faculty": {
        const fac = extractSittingFaculty(r.k1);
        if (fac) sittingFacMap.set(fac, (sittingFacMap.get(fac) ?? 0) + count);
        else unspecifiedCount += count;
        break;
      }
      case "period":
        if (r.k1) byPeriod.push({ period: r.k1, count });
        break;
      case "tree": {
        const cat = r.k1 ?? "Autre";
        const sub = r.k2 ?? "Général";
        let entry = modMap.get(cat);
        if (!entry) {
          entry = { total: 0, cours: new Map(), byType: new Map() };
          modMap.set(cat, entry);
        }
        entry.total += count;
        entry.cours.set(sub, (entry.cours.get(sub) ?? 0) + count);
        break;
      }
      case "cat_type": {
        const cat = r.k1 ?? "Autre";
        const qType = r.k2;
        if (!qType) break;
        let entry = modMap.get(cat);
        if (!entry) {
          entry = { total: 0, cours: new Map(), byType: new Map() };
          modMap.set(cat, entry);
        }
        entry.byType.set(qType, (entry.byType.get(qType) ?? 0) + count);
        break;
      }
    }
  }

  byType.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  const bySittingFaculty = [...sittingFacMap.entries()]
    .map(([faculty, count]) => ({ faculty, count }))
    .sort((a, b) => b.count - a.count || a.faculty.localeCompare(b.faculty));
  if (useSittingFacFacet && unspecifiedCount > 0) {
    bySittingFaculty.push({ faculty: UNSPECIFIED_SITTING_FACULTY, count: unspecifiedCount });
  }
  byPeriod.sort((a, b) => b.count - a.count || a.period.localeCompare(b.period));
  byExamYear.sort((a, b) => b.examYear - a.examYear);

  const modules = [...modMap.entries()]
    .filter(([, info]) => info.total > 0)
    .map(([category, info]) => ({
      category,
      total: info.total,
      byType: [...info.byType.entries()]
        .map(([type, count]) => ({ type, count }))
        .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
      cours: [...info.cours.entries()]
        .map(([subcategory, total]) => ({ subcategory, total }))
        .sort((a, b) => b.total - a.total || a.subcategory.localeCompare(b.subcategory)),
    }))
    .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category));

  return {
    totalQuestions,
    byType,
    bySittingFaculty,
    byPeriod,
    byExamYear,
    modules,
  };
}

async function getPackDetail(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = await resolvePackScope(String(req.params.packKey ?? ""));
    const query = req.query as unknown as z.infer<typeof packDetailQuerySchema>;
    const effectiveTab = scope.kind === "residanat" ? query.tab : "annales";
    const userId = req.auth?.userId;
    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);

    const premiumScope = userId ? await resolvePremiumScope(prisma, userId) : null;
    const configsMap = await loadPackConfigsMap(prisma);
    const packAccesses = premiumScope?.packAccesses ?? [];
    // Only admin/super_admin (`premiumScope.unrestricted`) bypass pack locking.
    const isUnrestricted = Boolean(premiumScope?.unrestricted);

    const validQueryFacultySlug =
      query.faculty && query.faculty.startsWith("fac-") && query.faculty !== "medicine"
        ? query.faculty
        : null;
    const requestedSittingSlug =
      validQueryFacultySlug ??
      (scope.kind === "externat" && query.sittingFaculties && query.sittingFaculties.length === 1
        ? SITTING_FACULTY_TO_SLUG[query.sittingFaculties[0]] ?? null
        : null);
    // With several owned packs, prefer the one matching the requested faculty.
    const pickOwned = (candidates: typeof packAccesses) =>
      candidates.find((pa) => requestedSittingSlug !== null && pa.facultySlug === requestedSittingSlug) ??
      candidates.find((pa) => scope.facultyId !== null && pa.facultyId === scope.facultyId) ??
      candidates[0] ??
      null;
    const packAccess =
      scope.kind === "externat"
        ? pickOwned(packAccesses.filter((pa) => pa.kind === "externat" && pa.yearNumber === scope.yearNumber))
        : pickOwned(packAccesses.filter((pa) => pa.kind === "residanat"));
    const configPackKey =
      scope.packKey === "annales-national" && requestedSittingSlug
        ? `annales-${requestedSittingSlug}`
        : scope.packKey === "residanat-national" && requestedSittingSlug
          ? `residanat-${requestedSittingSlug}`
          : scope.packKey;
    const resolvedCfg = resolvePackConfig(
      configsMap,
      configPackKey,
      scope.kind === "externat" ? requestedSittingSlug : null
    );

    let detailGroupSummary: ParentGroupSummary | null = null;
    let activeFacSlugsForDetail: string[] = [];
    if (
      !requestedSittingSlug &&
      (scope.packKey === "annales-national" ||
        scope.packKey === "residanat-national" ||
        scope.kind === "externat")
    ) {
      const facRows = await prisma.faculty.findMany({
        where: { rolloutStatus: { in: ["beta", "live"] }, slug: { startsWith: "fac-" } },
        select: { slug: true },
      });
      activeFacSlugsForDetail = facRows.map((f) => f.slug);
      if (activeFacSlugsForDetail.length > 0) {
        if (scope.packKey === "annales-national") {
          detailGroupSummary = summarizeParentGroupModes(
            activeFacSlugsForDetail.map(
              (slug) => resolvePackConfig(configsMap, `annales-${slug}`).accessMode
            )
          );
        } else if (scope.packKey === "residanat-national") {
          detailGroupSummary = summarizeParentGroupModes(
            activeFacSlugsForDetail.map(
              (slug) => resolveResidanatFacultyConfig(configsMap, slug).accessMode
            )
          );
        } else {
          detailGroupSummary = summarizeParentGroupModes(
            activeFacSlugsForDetail.map(
              (slug) => resolvePackConfig(configsMap, scope.packKey, slug).accessMode
            )
          );
        }
      }
    }

    const {
      effectiveAccessMode,
      isFree: resolvedIsFree,
      isPartialFree,
    } = resolveEffectiveGroupAccess(detailGroupSummary, resolvedCfg.accessMode);

    if (effectiveAccessMode === "hidden" && !isUnrestricted) {
      throw new ApiError(404, "PACK_NOT_FOUND", "No pack exists with this key.");
    }

    let access: "free" | "unlocked" | "locked" = "locked";
    let lockedToSittingFaculty: string | null = null;
    let effectiveSittingFaculties = resolveEffectiveSittingFaculties(scope, effectiveTab, query);
    let isFree = resolvedIsFree;

    const ownedForRequestedFac =
      scope.kind === "externat" && requestedSittingSlug
        ? packAccesses.find(
            (pa) =>
              pa.kind === "externat" &&
              pa.yearNumber === scope.yearNumber &&
              pa.facultySlug === requestedSittingSlug
          ) ?? null
        : null;

    if (isFree) {
      access = "free";
      lockedToSittingFaculty = null;
    } else if (isUnrestricted) {
      access = "unlocked";
      lockedToSittingFaculty = null;
    } else if (
      scope.kind === "externat" &&
      packAccess?.kind === "externat" &&
      scope.yearNumber === packAccess.yearNumber
    ) {
      // If the student explicitly requested a different faculty than what they own,
      // keep it locked (so they can buy that faculty separately) instead of silently rewriting.
      if (requestedSittingSlug && !ownedForRequestedFac) {
        access = "locked";
        lockedToSittingFaculty = null;
      } else {
        const activeOwned = ownedForRequestedFac ?? packAccess;
        const ownedCfg = resolvePackConfig(configsMap, scope.packKey, activeOwned.facultySlug);
        if (ownedCfg.accessMode === "hidden") {
          throw new ApiError(404, "PACK_NOT_FOUND", "No pack exists with this key.");
        }
        if (ownedCfg.accessMode === "free") {
          isFree = true;
          access = "free";
          lockedToSittingFaculty = null;
        } else {
          access = "unlocked";
          lockedToSittingFaculty = activeOwned.sittingFaculty;
          // Strictly lock module/question counts to the student's subscribed college.
          effectiveSittingFaculties = [activeOwned.sittingFaculty];
        }
      }
    } else if (
      scope.kind === "annales" &&
      (premiumScope?.allResidanatFaculties ||
        (packAccess?.kind === "residanat" &&
          scope.facultyId !== null &&
          scope.facultyId === packAccess.facultyId))
    ) {
      access = "unlocked";
      lockedToSittingFaculty = premiumScope?.allResidanatFaculties ? null : (packAccess?.sittingFaculty ?? null);
    } else if (
      scope.kind === "residanat" &&
      (premiumScope?.allResidanatFaculties ||
        (packAccess?.kind === "residanat" &&
          scope.facultyId !== null &&
          scope.facultyId === packAccess.facultyId))
    ) {
      access = "unlocked";
      if (premiumScope?.allResidanatFaculties) {
        lockedToSittingFaculty = null;
      } else if (packAccess) {
        lockedToSittingFaculty = packAccess.sittingFaculty;
        if (effectiveTab === "externat_program") {
          // Strictly lock Tab 2 Externat program counts to the student's subscribed college.
          effectiveSittingFaculties = [packAccess.sittingFaculty];
        }
      }
    }

    const excludedFacSlugsForDetail =
      !isUnrestricted && scope.packKey === "annales-national" && (isFree || isPartialFree)
        ? getExcludedFreeAnnalesFacultySlugs(configsMap)
        : !isUnrestricted && scope.packKey === "residanat-national" && (isFree || isPartialFree)
          ? getExcludedFreeResidanatFacultySlugs(configsMap, activeFacSlugsForDetail)
          : [];

    const cacheKey = JSON.stringify([
      scope.packKey,
      effectiveTab,
      viewerUniversityId ?? null,
      query.types ? [...query.types].sort() : null,
      effectiveSittingFaculties ? [...effectiveSittingFaculties].sort() : null,
      query.examYears ? [...query.examYears].sort((a, b) => a - b) : null,
      query.periods ? [...query.periods].sort() : null,
      excludedFacSlugsForDetail,
    ]);

    let detailBase: PackDetailCatalogBase;
    const cached = packDetailCache.get(cacheKey);
    if (cached) {
      detailBase = cached.value;
      if (cached.isStale) {
        packDetailCache.refreshInBackground(cacheKey, () =>
          loadPackDetailBase(
            scope,
            query,
            viewerUniversityId,
            effectiveSittingFaculties,
            excludedFacSlugsForDetail
          )
        );
      }
    } else {
      detailBase = await getOrLoadCached(
        `counts:packs:detail:${cacheKey}`,
        2 * 60 * 1000,
        () =>
          loadPackDetailBase(
            scope,
            query,
            viewerUniversityId,
            effectiveSittingFaculties,
            excludedFacSlugsForDetail
          )
      );
      packDetailCache.set(cacheKey, detailBase);
    }

    // Roll up user progress across pack, modules, and cours in 1 fast query scanning only user attempts.
    let packResolved = 0;
    let packGradable = 0;
    let packCorrect = 0;
    const modProg = new Map<string, { resolved: number; gradable: number; correct: number }>();
    const coursProg = new Map<string, { resolved: number; gradable: number; correct: number }>();

    if (userId && detailBase.totalQuestions > 0) {
      const clauses = buildScopeBaseClauses(scope, effectiveTab, viewerUniversityId);
      if (query.types && query.types.length > 0) clauses.push(Prisma.sql`q.type = ANY(${query.types}::text[])`);
      if (query.examYears && query.examYears.length > 0) {
        clauses.push(Prisma.sql`q.exam_year = ANY(${query.examYears}::int[])`);
      }
      if (
        ((scope.kind === "residanat" && effectiveTab === "annales") || scope.kind === "annales") &&
        query.periods &&
        query.periods.length > 0
      ) {
        clauses.push(Prisma.sql`q.period = ANY(${query.periods}::text[])`);
      }
      const useSittingFac =
        scope.kind === "externat" ||
        (scope.kind === "residanat" && effectiveTab === "externat_program");
      if (useSittingFac) {
        const sfSql = buildSittingFacSql(effectiveSittingFaculties, "q.");
        if (sfSql) clauses.push(sfSql);
      }

      const progRows = await prisma.$queryRaw<
        {
          cat: string;
          sub: string;
          resolved: number;
          gradable: number;
          correct: number;
        }[]
      >(Prisma.sql`
        WITH latest AS (
          SELECT DISTINCT ON (sq.question_id)
            sq.question_id,
            a.is_correct
          FROM attempts a
          INNER JOIN session_questions sq ON sq.id = a.session_question_id
          INNER JOIN study_sessions s ON s.id = sq.session_id
          WHERE s.user_id = ${userId}::uuid
          ORDER BY sq.question_id, a.answered_at DESC
        )
        SELECT
          COALESCE(NULLIF(btrim(q.category), ''), 'Autre') AS cat,
          COALESCE(NULLIF(btrim(q.subcategory), ''), 'Général') AS sub,
          COUNT(*)::int AS resolved,
          COUNT(*) FILTER (WHERE q.type IN ('QCS', 'QCM') AND l.is_correct IS NOT NULL)::int AS gradable,
          COUNT(*) FILTER (WHERE q.type IN ('QCS', 'QCM') AND l.is_correct IS TRUE)::int AS correct
        FROM latest l
        INNER JOIN questions q ON q.id = l.question_id
        INNER JOIN units u ON u.id = q.unit_id
        INNER JOIN modules m ON m.id = u.module_id
        INNER JOIN years y ON y.id = m.year_id
        INNER JOIN faculties f ON f.id = y.faculty_id
        WHERE ${combineAnd(clauses)}
        GROUP BY 1, 2
      `);

      for (const r of progRows) {
        packResolved += r.resolved;
        packGradable += r.gradable;
        packCorrect += r.correct;

        const mp = modProg.get(r.cat) ?? { resolved: 0, gradable: 0, correct: 0 };
        mp.resolved += r.resolved;
        mp.gradable += r.gradable;
        mp.correct += r.correct;
        modProg.set(r.cat, mp);

        coursProg.set(`${r.cat}||${r.sub}`, {
          resolved: r.resolved,
          gradable: r.gradable,
          correct: r.correct,
        });
      }
    }

    const modules = detailBase.modules.map((mod) => {
      const mp = modProg.get(mod.category);
      return {
        category: mod.category,
        total: mod.total,
        byType: mod.byType,
        progress: buildProgress(mod.total, mp?.resolved ?? 0, mp?.gradable ?? 0, mp?.correct ?? 0),
        cours: mod.cours.map((c) => {
          const cp = coursProg.get(`${mod.category}||${c.subcategory}`);
          return {
            subcategory: c.subcategory,
            total: c.total,
            progress: buildProgress(c.total, cp?.resolved ?? 0, cp?.gradable ?? 0, cp?.correct ?? 0),
          };
        }),
      };
    });

    // For Super Résidanat Tab 2 (Modules d'Externat au Programme du Résidanat), group canonical
    // Externat modules into the 3 official syllabus pillars without duplicating any DB rows.
    const pillarOrder: ResidanatPillarKey[] = ["fondamentales", "medicale", "chirurgicale"];
    const programPillars =
      scope.kind === "residanat" && effectiveTab === "externat_program"
        ? pillarOrder
            .map((key) => {
              const pillarMods = modules.filter((m) => classifyResidanatPillar(m.category) === key);
              const total = pillarMods.reduce((acc, m) => acc + m.total, 0);
              let resolved = 0;
              let gradable = 0;
              let correct = 0;
              for (const m of pillarMods) {
                const mp = modProg.get(m.category);
                if (mp) {
                  resolved += mp.resolved;
                  gradable += mp.gradable;
                  correct += mp.correct;
                }
              }
              return {
                key,
                total,
                progress: buildProgress(total, resolved, gradable, correct),
                modules: pillarMods,
              };
            })
            .filter((p) => p.total > 0)
        : undefined;

    const pricing = buildPackPricing(scope.packKey, { ...resolvedCfg, accessMode: effectiveAccessMode });
    const pricingSettings = await loadPricingSettings(prisma);
    const unlockedFacultyName =
      access === "locked" && scope.kind === "externat" && packAccess?.kind === "externat"
        ? packAccess.facultyName
        : null;

    res.status(200).json({
      pack: {
        ...scope,
        isFree,
        isPartialFree,
        ...(detailGroupSummary
          ? {
              freeFacultyCount: detailGroupSummary.freeCount,
              totalFacultyCount: detailGroupSummary.totalCount,
            }
          : {}),
        accessMode: effectiveAccessMode,
        access,
        lockedToSittingFaculty,
        unlockedFacultyName,
        pricing,
        tab: effectiveTab,
        totalQuestions: detailBase.totalQuestions,
        progress: buildProgress(detailBase.totalQuestions, packResolved, packGradable, packCorrect),
        byType: detailBase.byType,
        bySittingFaculty: detailBase.bySittingFaculty,
        byPeriod: detailBase.byPeriod,
        byExamYear: detailBase.byExamYear,
        modules,
        ...(programPillars ? { programPillars } : {}),
      },
      pricingSettings,
      paymentMethods: getPackPaymentMethods(),
    });
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// Student Pack Orders & Checkout (DA / DZD Single Source of Truth)
// ---------------------------------------------------------------------------

// GET /api/packs/orders/me — caller's pack orders + personal referralCode + settings
async function listMyPackOrders(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const referralCode = await ensureUserReferralCode(prisma, userId);
    const pricingSettings = await loadPricingSettings(prisma);

    const rows = await prisma.packOrder.findMany({
      where: {
        userId,
        // Keep manual transfers and completed/rejected orders visible, while excluding
        // abandoned unpaid online checkout attempts that were never completed.
        NOT: {
          status: "pending",
          paymentMethod: { in: ["slickpay", "edahabia_cib"] },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 30,
      include: {
        faculty: { select: { name: true, slug: true } },
        year: { select: { label: true } },
        promoCode: { select: { code: true } },
      },
    });

    const referralCount = await prisma.packOrder.count({
      where: { referralUserId: userId, status: "approved", referralRewardedAt: { not: null } },
    });

    res.status(200).json({
      referralCode,
      referralStats: {
        rewardedCount: referralCount,
      },
      pricingSettings,
      orders: rows.map((o) => ({
        id: o.id,
        orderRef: o.orderRef,
        packSlug: o.packSlug,
        facultyName: o.faculty?.name ?? null,
        facultySlug: o.faculty?.slug ?? null,
        yearLabel: o.year?.label ?? null,
        duration: o.duration,
        paymentMethod: o.paymentMethod,
        originalPriceDzd: o.originalPriceDzd,
        discountDzd: o.discountDzd,
        finalPriceDzd: o.finalPriceDzd,
        discountReason: o.discountReason,
        promoCode: o.promoCode?.code ?? null,
        groupMemberEmails: Array.isArray(o.groupMemberEmails) ? o.groupMemberEmails : null,
        status: o.status,
        providerCheckoutId: o.providerCheckoutId ?? null,
        decisionNote: o.decisionNote,
        createdAt: o.createdAt,
        approvedAt: o.approvedAt,
        rejectedAt: o.rejectedAt,
      })),
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/packs/orders/:orderId/confirm — confirm Chargily online payment on return
async function confirmPackOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { orderId } = req.params as { orderId: string };
    const order = await prisma.packOrder.findUnique({ where: { id: orderId } });
    if (!order || order.userId !== userId) {
      throw new ApiError(404, "ORDER_NOT_FOUND", "Commande introuvable.");
    }
    if (order.paymentMethod === "slickpay") {
      if (order.status !== "approved" && order.providerCheckoutId && isSlickPayConfigured()) {
        const result = await verifyAndFulfillSlickPayOrder(prisma, order);
        if (result.status === "amount_mismatch") {
          throw new ApiError(
            400,
            "PAYMENT_AMOUNT_MISMATCH",
            "Le montant payé ne correspond pas au montant de la commande."
          );
        }
        const enriched = await enrichPackOrderForResponse(prisma, result.order);
        return res.status(200).json({ order: enriched });
      }
      const enriched = await enrichPackOrderForResponse(prisma, order);
      return res.status(200).json({ order: enriched });
    }
    if (
      (order.status === "pending" ||
        (order.status === "rejected" && order.paymentMethod === "edahabia_cib")) &&
      order.providerCheckoutId &&
      isChargilyConfigured()
    ) {
      const checkout = await getChargilyCheckout(order.providerCheckoutId);
      if (checkout.status === "paid") {
        if (typeof checkout.amount !== "number" || checkout.amount < order.finalPriceDzd) {
          console.warn(
            `[pack-orders:confirm] underpaid checkout blocked (order=${order.id}, expected=${order.finalPriceDzd}, got=${checkout.amount})`
          );
          throw new ApiError(
            400,
            "PAYMENT_AMOUNT_MISMATCH",
            "Le montant payé ne correspond pas au montant de la commande."
          );
        }
        try {
          const result = await approvePackOrder(prisma, {
            orderId: order.id,
            deciderId: null,
            decisionNote: "Payé via Chargily (Edahabia / CIB)",
            paymentCaptured: true,
            idempotentIfApproved: true,
          });
          const enriched = await enrichPackOrderForResponse(prisma, result.order);
          return res.status(200).json({ order: enriched });
        } catch (err) {
          if (err instanceof ApiError && err.code === "ORDER_ALREADY_DECIDED") {
            const latest = await prisma.packOrder.findUnique({ where: { id: order.id } });
            const enriched = await enrichPackOrderForResponse(prisma, latest ?? order);
            return res.status(200).json({ order: enriched });
          }
          throw err;
        }
      }
      if (order.status === "pending" && isChargilyTerminalFailure(checkout.status)) {
        // Re-read even when the webhook won the race and already rejected it.
        await rejectFailedChargilyPackOrder(prisma, order.id, checkout.status);
        const rejected = await prisma.packOrder.findUnique({ where: { id: order.id } });
        const enriched = await enrichPackOrderForResponse(prisma, rejected ?? order);
        return res.status(200).json({ order: enriched });
      }
    }
    const enriched = await enrichPackOrderForResponse(prisma, order);
    res.status(200).json({ order: enriched });
  } catch (err) {
    next(err);
  }
}

const packQuoteBodySchema = z.object({
  duration: z.enum(["1m", "3m", "1y"]),
  facultySlug: z.string().trim().min(1).max(60).optional(),
  promoCode: z.string().trim().max(64).optional(),
  groupMemberEmails: z.array(z.string().trim().email().max(160)).max(25).optional(),
});

// POST /api/packs/:packKey/quote — single server-side DA pricing calculator
async function quotePack(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const packKey = String(req.params.packKey ?? "");
    if (packKey === "residanat-national") {
      throw new ApiError(
        400,
        "RESIDANAT_FACULTY_REQUIRED",
        "Le pack Résidanat National n'est pas disponible. Veuillez choisir le pack Résidanat de votre faculté."
      );
    }
    const scope = await resolvePackScope(packKey);
    const body = req.body as z.infer<typeof packQuoteBodySchema>;

    const configsMap = await loadPackConfigsMap(prisma);
    const validBodyFac =
      body.facultySlug && body.facultySlug.startsWith("fac-") && body.facultySlug !== "medicine"
        ? body.facultySlug
        : null;
    const effectivePackKey =
      scope.kind === "residanat" && validBodyFac
        ? `residanat-${validBodyFac}`
        : scope.packKey === "annales-national" && validBodyFac
          ? `annales-${validBodyFac}`
          : scope.packKey;
    const facSlugForCfg = scope.kind === "externat" ? validBodyFac : null;
    const cfg = resolvePackConfig(configsMap, effectivePackKey, facSlugForCfg);

    const quote = await computePackQuote(prisma, {
      buyerUserId: userId,
      packSlug: effectivePackKey,
      cfg,
      duration: body.duration as PackDuration,
      promoCode: body.promoCode,
      groupMemberEmails: body.groupMemberEmails,
    });

    res.status(200).json({ quote });
  } catch (err) {
    next(err);
  }
}

const createPackOrderBodySchema = z.object({
  duration: z.enum(["1m", "3m", "1y"]),
  facultySlug: z.string().trim().min(1).max(60).optional(),
  paymentMethod: z.enum(["baridimob", "ccp", "edahabia_cib", "slickpay", "activation_code", "promo_100"]),
  promoCode: z.string().trim().max(64).optional(),
  groupMemberEmails: z.array(z.string().trim().email().max(160)).max(25).optional(),
  receiptBase64: z.string().min(16).max(Math.ceil((RECEIPT_MAX_BYTES * 4) / 3) + 64).optional(),
  activationCode: z.string().trim().min(1).max(64).optional(),
});

// POST /api/packs/:packKey/orders — create a DA PackOrder (or redeem activation code for instant unlock)
async function createPackOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const packKey = String(req.params.packKey ?? "");
    if (packKey === "residanat-national") {
      throw new ApiError(
        400,
        "RESIDANAT_FACULTY_REQUIRED",
        "Le pack Résidanat National n'est pas disponible. Veuillez choisir le pack Résidanat de votre faculté."
      );
    }
    const scope = await resolvePackScope(packKey);
    const body = req.body as z.infer<typeof createPackOrderBodySchema>;

    const configsMap = await loadPackConfigsMap(prisma);
    const validBodyFac =
      body.facultySlug && body.facultySlug.startsWith("fac-") && body.facultySlug !== "medicine"
        ? body.facultySlug
        : null;
    const effectivePackKey =
      scope.kind === "residanat" && validBodyFac
        ? `residanat-${validBodyFac}`
        : scope.packKey === "annales-national" && validBodyFac
          ? `annales-${validBodyFac}`
          : scope.packKey;
    const facSlugForCfg =
      scope.kind === "externat" ? validBodyFac : validBodyFac ?? scope.facultySlug;
    const cfg = resolvePackConfig(configsMap, effectivePackKey, scope.kind === "externat" ? validBodyFac : null);

    if (cfg.accessMode === "free") {
      throw new ApiError(400, "PACK_ALREADY_FREE", "Ce pack est déjà gratuit et débloqué.");
    }
    if (cfg.accessMode === "hidden") {
      throw new ApiError(404, "PACK_NOT_FOUND", "Ce pack n'est pas disponible.");
    }

    // Activation Code path: validate, redeem atomically, and record an approved PackOrder for Step 3 confirmation
    if (body.paymentMethod === "activation_code") {
      const rawCode = body.activationCode?.replace(/\s+/g, "").toUpperCase();
      if (!rawCode) {
        throw new ApiError(400, "ACTIVATION_CODE_REQUIRED", "Veuillez saisir votre code d'activation.");
      }

      const activationCode = await prisma.activationCode.findUnique({
        where: { code: rawCode },
        include: { faculty: { select: { id: true, name: true, slug: true } }, year: { select: { id: true, label: true } } },
      });
      if (!activationCode) {
        throw new ApiError(404, "ACTIVATION_CODE_NOT_FOUND", "Code d'activation introuvable.");
      }
      const codePack = buildPackAccess({
        facultyId: activationCode.faculty.id,
        facultySlug: activationCode.faculty.slug,
        facultyName: activationCode.faculty.name,
        yearLabel: activationCode.year.label,
      });
      if (!codePack) {
        throw new ApiError(400, "INVALID_YEAR_FOR_PREMIUM", "Ce code d'activation ne cible pas un pack valide.");
      }
      // The saved PackOrder.packSlug must match the (faculty, year) the code actually unlocks.
      const requestedFacultySlug = scope.kind === "externat" ? body.facultySlug ?? null : scope.facultySlug;
      if (
        codePack.packKey !== scope.packKey ||
        (requestedFacultySlug !== null && requestedFacultySlug !== codePack.facultySlug)
      ) {
        throw new ApiError(
          400,
          "ACTIVATION_CODE_PACK_MISMATCH",
          `Ce code d'activation est valable pour le pack ${codePack.facultyName} — ${activationCode.year.label}, pas pour ce pack.`
        );
      }
      if (activationCode.status === "redeemed") {
        throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REDEEMED", "Ce code d'activation a déjà été utilisé.");
      }
      const now = new Date();
      if (activationCode.status === "expired" || (activationCode.expiresAt && activationCode.expiresAt < now)) {
        throw new ApiError(409, "ACTIVATION_CODE_EXPIRED", "Ce code d'activation a expiré.");
      }
      if (activationCode.status === "revoked") {
        throw new ApiError(409, "ACTIVATION_CODE_REVOKED", "Ce code d'activation a été révoqué.");
      }

      const premiumPlan = await prisma.plan.findFirst({ where: { name: "premium", isActive: true } });
      if (!premiumPlan) {
        throw new ApiError(500, "PREMIUM_PLAN_MISSING", "No active premium plan is configured.");
      }

      const orderRef = generateOrderRef();
      const result = await prisma.$transaction(
        (tx) =>
          redeemActivationCodeGrantTx(tx, {
            userId,
            activationCodeId: activationCode.id,
            facultyId: activationCode.facultyId,
            yearId: activationCode.yearId,
            premiumPlanId: premiumPlan.id,
            now,
            durationDays: activationCode.durationDays,
            amountDzd: activationCode.amountDzd,
            auditOrder: { orderRef, packSlug: codePack.packKey },
          }),
        { maxWait: 10000, timeout: 20000 }
      );

      await createNotificationBestEffort({
        userId,
        category: "prix",
        title: "Pack activé !",
        body: `Votre accès Premium (${activationCode.faculty.name} — ${activationCode.year.label}) est actif pour ${result.grantedDays} jours (jusqu'au ${result.subscription.currentPeriodEnd.toLocaleDateString("fr-FR")}).`,
      });

      return res.status(201).json({
        order: {
          ...result.order!,
          facultyName: activationCode.faculty.name,
          yearLabel: activationCode.year.label,
          grantedDays: result.grantedDays,
          currentPeriodEnd: result.subscription.currentPeriodEnd,
        },
      });
    }

    // Server-side quote recomputation (never trust client prices)
    const quote = await computePackQuote(prisma, {
      buyerUserId: userId,
      packSlug: effectivePackKey,
      cfg,
      duration: body.duration as PackDuration,
      promoCode: body.promoCode,
      groupMemberEmails: body.groupMemberEmails,
    });

    // Resolve strict (facultyId, yearId) target for the pack
    const target = await resolvePackTarget(prisma, effectivePackKey, facSlugForCfg);

    const groupMemberIds = quote.group ? quote.group.members.map((m) => m.userId) : undefined;
    const groupMemberEmails = quote.group
      ? quote.group.members.map((m) => ({
          userId: m.userId,
          email: m.email,
          fullName: m.fullName,
          isLeader: m.isLeader,
        }))
      : undefined;

    // 100% Promo Code instant unlock: skip Chargily & bank transfer/receipt entirely.
    if (quote.finalPriceDzd === 0 && quote.promoCodeId) {
      const premiumPlan = await prisma.plan.findFirst({ where: { name: "premium", isActive: true } });
      if (!premiumPlan) {
        throw new ApiError(500, "PREMIUM_PLAN_MISSING", "No active premium plan is configured.");
      }
      const now = new Date();
      const orderRef = generateOrderRef();
      const promoId = quote.promoCodeId;
      const memberIds = groupMemberIds && groupMemberIds.length > 0 ? groupMemberIds : [userId];

      const promoResult = await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`promo:${promoId}:${userId}`}))`;
          const promoRow = await tx.promoCode.findUnique({ where: { id: promoId } });
          if (!promoRow || !promoRow.isActive) {
            throw new ApiError(400, "PROMO_CODE_INACTIVE", "Ce code promo n'est plus actif.");
          }
          if (promoRow.onePerUser) {
            const priorOrderCount = await tx.packOrder.count({
              where: {
                userId,
                promoCodeId: promoId,
                status: { in: ["pending", "approved"] },
              },
            });
            if (priorOrderCount > 0) {
              throw new ApiError(
                409,
                "PROMO_CODE_ALREADY_USED",
                "Vous avez déjà utilisé ce code promo."
              );
            }
          }
          const claimed = await tx.promoCode.updateMany({
            where: {
              id: promoId,
              isActive: true,
              OR: [{ maxUses: null }, { usedCount: { lt: tx.promoCode.fields.maxUses } }],
            },
            data: { usedCount: { increment: 1 } },
          });
          if (claimed.count !== 1) {
            throw new ApiError(
              409,
              "PROMO_CODE_MAX_USES",
              "Ce code promo a atteint son nombre maximal d'utilisations."
            );
          }

          const order = await tx.packOrder.create({
            data: {
              orderRef,
              userId,
              packSlug: effectivePackKey,
              facultyId: target.facultyId,
              yearId: target.yearId,
              duration: quote.duration,
              paymentMethod: "promo_100",
              originalPriceDzd: quote.originalPriceDzd,
              discountDzd: quote.discountDzd,
              finalPriceDzd: 0,
              discountReason: quote.discountReason,
              promoCodeId: promoId,
              groupMemberIds: groupMemberIds ?? Prisma.JsonNull,
              groupMemberEmails: groupMemberEmails ?? Prisma.JsonNull,
              status: "approved",
              approvedAt: now,
              decisionNote: "Activation instantanée (code promo 100 %)",
            },
          });

          await tx.promoCodeRedemption.create({
            data: { promoCodeId: promoId, userId },
          });

          const grantedSubscriptions: Array<{ userId: string; currentPeriodEnd: Date }> = [];
          for (const memberId of memberIds) {
            const sub = await grantStrictPackSubscriptionTx(tx, {
              userId: memberId,
              premiumPlanId: premiumPlan.id,
              facultyId: target.facultyId,
              yearId: target.yearId,
              duration: quote.duration,
              amountDzd: 0,
              method: "promo_100",
              externalRef: `pack_order:${orderRef}`,
              now,
            });
            grantedSubscriptions.push({ userId: memberId, currentPeriodEnd: sub.currentPeriodEnd });
          }

          return { order, grantedSubscriptions };
        },
        { maxWait: 10000, timeout: 20000 }
      );

      for (const granted of promoResult.grantedSubscriptions) {
        await createNotificationBestEffort({
          userId: granted.userId,
          category: "prix",
          title: "Pack activé !",
          body: `Votre pack ${target.facultyName} — ${target.yearLabel} est actif jusqu'au ${granted.currentPeriodEnd.toLocaleDateString("fr-FR")}.`,
        });
      }

      const buyerGrant = promoResult.grantedSubscriptions.find((g) => g.userId === userId);
      return res.status(201).json({
        order: {
          ...promoResult.order,
          facultyName: target.facultyName,
          yearLabel: target.yearLabel,
          appliedLabel: quote.appliedLabel,
          currentPeriodEnd: buyerGrant?.currentPeriodEnd ?? null,
        },
      });
    }

    if (body.paymentMethod === "promo_100") {
      throw new ApiError(
        400,
        "PROMO_100_REQUIRED",
        "Un code promo de 100% est requis pour activer gratuitement sans paiement."
      );
    }

    // Edahabia / CIB (Chargily online payment)
    if (body.paymentMethod === "edahabia_cib") {
      if (!isChargilyConfigured()) {
        throw new ApiError(
          503,
          "ONLINE_PAYMENT_NOT_CONFIGURED",
          "Le paiement en ligne Edahabia / CIB n'est pas encore configuré sur cet environnement."
        );
      }
      if (quote.finalPriceDzd < CHARGILY_MIN_AMOUNT_DZD) {
        throw new ApiError(
          400,
          "ONLINE_PAYMENT_AMOUNT_TOO_LOW",
          `Le montant minimum pour le paiement en ligne Edahabia / CIB est de ${CHARGILY_MIN_AMOUNT_DZD} DA.`
        );
      }
      const orderRef = generateOrderRef();
      const order = await prisma.packOrder.create({
        data: {
          orderRef,
          userId,
          packSlug: effectivePackKey,
          facultyId: target.facultyId,
          yearId: target.yearId,
          duration: quote.duration,
          paymentMethod: "edahabia_cib",
          originalPriceDzd: quote.originalPriceDzd,
          discountDzd: quote.discountDzd,
          finalPriceDzd: quote.finalPriceDzd,
          discountReason: quote.discountReason,
          promoCodeId: quote.promoCodeId,
          referralUserId: quote.referralUserId,
          groupMemberIds: groupMemberIds ?? Prisma.JsonNull,
          groupMemberEmails: groupMemberEmails ?? Prisma.JsonNull,
          status: "pending",
        },
      });

      const userLang = await prisma.user.findUnique({ where: { id: userId }, select: { uiLanguage: true } });
      const returnUrl = `${frontendUrl()}/qcm/packs/${encodeURIComponent(scope.packKey)}/acheter?orderId=${order.id}`;
      try {
        const checkout = await createChargilyCheckout({
          amountDzd: quote.finalPriceDzd,
          successUrl: returnUrl,
          failureUrl: returnUrl,
          webhookUrl: envValue("CHARGILY_WEBHOOK_URL"),
          locale: userLang?.uiLanguage === "en" ? "en" : "fr",
          description: `Hamame Pack ${scope.packKey} (${quote.duration})`,
          orderId: order.id,
        });
        await prisma.packOrder.update({
          where: { id: order.id },
          data: {
            providerCheckoutId: checkout.id,
            checkoutUrl: checkout.checkout_url ?? null,
          },
        });
        return res.status(201).json({
          order: {
            ...order,
            checkoutUrl: checkout.checkout_url ?? null,
            facultyName: target.facultyName,
            yearLabel: target.yearLabel,
          },
          checkoutUrl: checkout.checkout_url ?? null,
        });
      } catch (err) {
        console.error("[packs] chargily checkout error:", err instanceof Error ? err.message : err);
        await prisma.packOrder.update({ where: { id: order.id }, data: { status: "rejected", decisionNote: "Provider error" } });
        throw new ApiError(502, "PAYMENT_PROVIDER_ERROR", "Le prestataire de paiement est temporairement indisponible.");
      }
    }

    // Slick-Pay API v2 (SATIM CIB / Edahabia card checkout)
    if (body.paymentMethod === "slickpay") {
      if (!isSlickPayConfigured()) {
        throw new ApiError(
          503,
          "SLICKPAY_NOT_CONFIGURED",
          "Le paiement par carte (CIB / Edahabia) n'est pas encore configuré sur cet environnement."
        );
      }
      if (quote.finalPriceDzd < SLICKPAY_MIN_AMOUNT_DZD) {
        throw new ApiError(
          400,
          "ONLINE_PAYMENT_AMOUNT_TOO_LOW",
          `Le montant minimum pour le paiement par carte CIB / Edahabia est de ${SLICKPAY_MIN_AMOUNT_DZD} DA.`
        );
      }
      const orderRef = generateOrderRef();
      const order = await prisma.packOrder.create({
        data: {
          orderRef,
          userId,
          packSlug: effectivePackKey,
          facultyId: target.facultyId,
          yearId: target.yearId,
          duration: quote.duration,
          paymentMethod: "slickpay",
          originalPriceDzd: quote.originalPriceDzd,
          discountDzd: quote.discountDzd,
          finalPriceDzd: quote.finalPriceDzd,
          discountReason: quote.discountReason,
          promoCodeId: quote.promoCodeId,
          referralUserId: quote.referralUserId,
          groupMemberIds: groupMemberIds ?? Prisma.JsonNull,
          groupMemberEmails: groupMemberEmails ?? Prisma.JsonNull,
          status: "pending",
        },
      });

      const buyer = await prisma.user.findUnique({
        where: { id: userId },
        select: { fullName: true, email: true, phone: true, wilaya: true },
      });
      const nameParts = (buyer?.fullName ?? "").trim().split(/\s+/).filter(Boolean);
      const firstname = nameParts[0] || "Etudiant";
      const lastname = nameParts.slice(1).join(" ") || "Hamame";
      const returnUrl = `${frontendUrl()}/qcm/packs/${encodeURIComponent(scope.packKey)}/acheter?orderId=${order.id}&provider=slickpay`;
      const durFr = quote.duration === "1y" ? "1 an" : quote.duration === "3m" ? "3 mois" : "1 mois";
      const packLabel = `Hamame — ${formatFrenchPackLabel({
        packSlug: effectivePackKey,
        facultyName: target.facultyName,
        yearLabel: target.yearLabel,
      })} (${durFr})`;

      try {
        const invoice = await createSlickPayInvoice({
          amount: quote.finalPriceDzd,
          url: returnUrl,
          orderId: order.id,
          userId,
          packName: packLabel,
          firstname,
          lastname,
          phone: buyer?.phone ?? null,
          email: buyer?.email ?? null,
          address: buyer?.wilaya ? `${buyer.wilaya}, Algerie` : null,
        });
        await prisma.packOrder.update({
          where: { id: order.id },
          data: {
            providerCheckoutId: invoice.invoiceId,
            checkoutUrl: invoice.paymentUrl,
          },
        });
        return res.status(201).json({
          order: {
            ...order,
            providerCheckoutId: invoice.invoiceId,
            checkoutUrl: invoice.paymentUrl,
            facultyName: target.facultyName,
            yearLabel: target.yearLabel,
          },
          invoiceId: invoice.invoiceId,
          paymentUrl: invoice.paymentUrl,
          checkoutUrl: invoice.paymentUrl,
        });
      } catch (err) {
        console.error("[packs] slickpay checkout error:", err instanceof Error ? err.message : err);
        await prisma.packOrder.update({
          where: { id: order.id },
          data: { status: "rejected", decisionNote: "Slick-Pay provider error" },
        });
        throw new ApiError(
          502,
          "PAYMENT_PROVIDER_ERROR",
          "Le prestataire de paiement est temporairement indisponible."
        );
      }
    }

    // BaridiMob / CCP manual transfer with mandatory receipt when storage is configured
    const transferMethods = getPackPaymentMethods();
    if (
      (body.paymentMethod === "baridimob" && !transferMethods.baridimob.isConfigured) ||
      (body.paymentMethod === "ccp" && !transferMethods.ccp.isConfigured)
    ) {
      throw new ApiError(
        503,
        "TRANSFER_NOT_CONFIGURED",
        "Ce moyen de virement n'est pas encore configuré. Merci d'utiliser un autre moyen de paiement."
      );
    }
    const receiptStorageReady = isReceiptStorageConfigured();
    if (!body.receiptBase64 && receiptStorageReady) {
      throw new ApiError(
        400,
        "RECEIPT_REQUIRED",
        "Veuillez joindre une photo ou capture d'écran de votre reçu de paiement."
      );
    }
    const existingPendingOrder = await prisma.packOrder.findFirst({
      where: {
        userId,
        packSlug: effectivePackKey,
        ...(target.facultyId ? { facultyId: target.facultyId } : {}),
        status: "pending",
        paymentMethod: { in: ["baridimob", "ccp"] },
      },
      select: { id: true },
    });
    if (existingPendingOrder) {
      throw new ApiError(
        409,
        "PENDING_ORDER_EXISTS",
        "Vous avez déjà une commande en attente de validation pour ce pack."
      );
    }

    // Cheap pre-checks before uploading the receipt to R2/Supabase so rejected
    // orders never leave orphaned receipt files (authoritative checks stay inside
    // the pg_advisory_xact_lock transaction below for race safety).
    const prePendingManualCount = await prisma.packOrder.count({
      where: {
        userId,
        status: "pending",
        paymentMethod: { in: ["baridimob", "ccp"] },
      },
    });
    if (prePendingManualCount >= 3) {
      throw new ApiError(
        429,
        "TOO_MANY_PENDING_ORDERS",
        "Vous avez déjà 3 commandes manuelles en attente de validation."
      );
    }
    if (quote.promoCodeId) {
      const prePromoRow = await prisma.promoCode.findUnique({
        where: { id: quote.promoCodeId },
        select: { onePerUser: true },
      });
      if (prePromoRow?.onePerUser) {
        const prePriorPromo = await prisma.packOrder.count({
          where: {
            userId,
            promoCodeId: quote.promoCodeId,
            status: { in: ["pending", "approved"] },
          },
        });
        if (prePriorPromo > 0) {
          throw new ApiError(
            409,
            "PROMO_CODE_ALREADY_USED",
            "Vous avez déjà utilisé ce code promo."
          );
        }
      }
    }
    if (quote.referralUserId) {
      const preBuyerRow = await prisma.user.findUnique({
        where: { id: userId },
        select: { referredById: true },
      });
      const prePriorRef = await prisma.packOrder.findFirst({
        where: {
          userId,
          referralUserId: { not: null },
          status: { in: ["pending", "approved"] },
        },
        select: { id: true },
      });
      if (preBuyerRow?.referredById || prePriorRef) {
        throw new ApiError(
          409,
          "REFERRAL_ALREADY_USED",
          "Vous avez déjà bénéficié d'une remise de parrainage."
        );
      }
    }

    let receiptUrl: string | null = null;
    let receiptMime: string | null = null;
    if (body.receiptBase64) {
      // Never accept a receipt we cannot persist: a placeholder URL without the
      // image bytes would leave admins with an unverifiable order.
      if (!receiptStorageReady) {
        throw new ApiError(503, "RECEIPT_STORAGE_NOT_CONFIGURED", "Le stockage des reçus n'est pas configuré.");
      }
      const base64 = body.receiptBase64.replace(/^data:[^;]+;base64,/, "");
      const bytes = Buffer.from(base64, "base64");
      if (bytes.length === 0 || bytes.length > RECEIPT_MAX_BYTES) {
        throw new ApiError(400, "RECEIPT_INVALID", "Le reçu doit être une image de 10 Mo maximum.");
      }
      const mime = sniffReceiptMime(bytes);
      if (!mime) {
        throw new ApiError(400, "RECEIPT_INVALID", "Formats acceptés : JPG, PNG ou WebP.");
      }
      receiptMime = mime;
      const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
      const storagePath = `pack-orders/${userId}/${randomUUID()}.${ext}`;
      try {
        await uploadReceipt(storagePath, bytes, mime);
        receiptUrl = storagePath;
      } catch (err) {
        console.error("[pack-orders] receipt upload failed:", err instanceof Error ? err.message : err);
        throw new ApiError(502, "RECEIPT_UPLOAD_FAILED", "Impossible d'enregistrer le reçu. Veuillez réessayer.");
      }
    }

    const orderRef = generateOrderRef();
    let order: Awaited<ReturnType<typeof prisma.packOrder.create>>;
    try {
      order = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pack_order:${userId}`}))`;

        const pendingManualCount = await tx.packOrder.count({
          where: {
            userId,
            status: "pending",
            paymentMethod: { in: ["baridimob", "ccp"] },
          },
        });
        if (pendingManualCount >= 3) {
          throw new ApiError(
            429,
            "TOO_MANY_PENDING_ORDERS",
            "Vous avez déjà 3 commandes manuelles en attente de validation."
          );
        }

        const duplicatePending = await tx.packOrder.findFirst({
          where: {
            userId,
            packSlug: effectivePackKey,
            ...(target.facultyId ? { facultyId: target.facultyId } : {}),
            status: "pending",
            paymentMethod: { in: ["baridimob", "ccp"] },
          },
          select: { id: true },
        });
        if (duplicatePending) {
          throw new ApiError(
            409,
            "PENDING_ORDER_EXISTS",
            "Vous avez déjà une commande en attente de validation pour ce pack."
          );
        }

        if (quote.promoCodeId) {
          const promoRow = await tx.promoCode.findUnique({
            where: { id: quote.promoCodeId },
            select: { onePerUser: true },
          });
          if (promoRow?.onePerUser) {
            const priorPromo = await tx.packOrder.count({
              where: {
                userId,
                promoCodeId: quote.promoCodeId,
                status: { in: ["pending", "approved"] },
              },
            });
            if (priorPromo > 0) {
              throw new ApiError(
                409,
                "PROMO_CODE_ALREADY_USED",
                "Vous avez déjà utilisé ce code promo."
              );
            }
          }
        }

        if (quote.referralUserId) {
          const buyerRow = await tx.user.findUnique({
            where: { id: userId },
            select: { referredById: true },
          });
          const priorRef = await tx.packOrder.findFirst({
            where: {
              userId,
              referralUserId: { not: null },
              status: { in: ["pending", "approved"] },
            },
            select: { id: true },
          });
          if (buyerRow?.referredById || priorRef) {
            throw new ApiError(
              409,
              "REFERRAL_ALREADY_USED",
              "Vous avez déjà bénéficié d'une remise de parrainage."
            );
          }
        }

        return tx.packOrder.create({
          data: {
            orderRef,
            userId,
            packSlug: effectivePackKey,
            facultyId: target.facultyId,
            yearId: target.yearId,
            duration: quote.duration,
            paymentMethod: body.paymentMethod,
            originalPriceDzd: quote.originalPriceDzd,
            discountDzd: quote.discountDzd,
            finalPriceDzd: quote.finalPriceDzd,
            discountReason: quote.discountReason,
            promoCodeId: quote.promoCodeId,
            referralUserId: quote.referralUserId,
            groupMemberIds: groupMemberIds ?? Prisma.JsonNull,
            groupMemberEmails: groupMemberEmails ?? Prisma.JsonNull,
            receiptUrl,
            receiptMime,
            status: "pending",
          },
        });
      },
      { maxWait: 10000, timeout: 20000 }
    );
    } catch (txErr) {
      if (receiptUrl) {
        await deleteReceipt(receiptUrl).catch(() => {});
      }
      throw txErr;
    }

    // Notify active admins sequentially (no Promise.all around Prisma) about the new manual order.
    try {
      const buyer = await prisma.user.findUnique({
        where: { id: userId },
        select: { fullName: true, email: true },
      });
      const activeAdmins = await prisma.user.findMany({
        where: {
          status: "active",
          userRoles: {
            some: {
              role: { name: { in: ["admin", "super_admin"] } },
            },
          },
        },
        select: { id: true },
      });
      const studentLabel = buyer?.fullName
        ? buyer.email
          ? `${buyer.fullName} (${buyer.email})`
          : buyer.fullName
        : buyer?.email ?? userId;
      const methodLabel = body.paymentMethod === "baridimob" ? "BaridiMob" : "CCP";
      const packLabel = target.facultyName
        ? `${effectivePackKey} (${target.facultyName})`
        : effectivePackKey;
      const notifBody = `${studentLabel} · ${packLabel} · ${order.finalPriceDzd} DA · ${methodLabel} · Réf ${order.orderRef}`;
      for (const admin of activeAdmins) {
        await createNotificationBestEffort({
          userId: admin.id,
          category: "prix",
          title: "Nouvelle commande à vérifier",
          body: notifBody,
        });
      }
    } catch {
      // Best-effort admin notification must never block order confirmation.
    }

    res.status(201).json({
      order: {
        ...order,
        facultyName: target.facultyName,
        yearLabel: target.yearLabel,
        appliedLabel: quote.appliedLabel,
      },
    });
  } catch (err) {
    next(err);
  }
}

router.get("/orders/me", requireAuth, listMyPackOrders);
router.get("/my-orders", requireAuth, listMyPackOrders);
router.post("/orders/:orderId/confirm", requireAuth, validateParams(uuidParam("orderId")), confirmPackOrder);
router.post("/:packKey/quote", requireAuth, validateBody(packQuoteBodySchema), quotePack);
router.post("/:packKey/orders", requireAuth, requireVerifiedEmail, limitWalletActions, validateBody(createPackOrderBodySchema), createPackOrder);
router.get("/:packKey", optionalAuth, validateQuery(packDetailQuerySchema), getPackDetail);

export { createPackOrder, getPackDetail, listPacks, quotePack, shouldHideEmptyPack };
export default router;
