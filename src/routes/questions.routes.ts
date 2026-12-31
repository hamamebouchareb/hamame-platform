import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { paginationQuery, uuidParam } from "../lib/common-schemas";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { limitQuestionReads } from "../middleware/rateLimit";
import { limitQcmBurst, requireQcmAccess, triggerQcmAbuseCheck } from "../middleware/qcmGuard";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import {
  buildQuestionWhere,
  QUESTION_HAS_IMAGE_SQL,
  UNSPECIFIED_SITTING_FACULTY,
} from "../lib/question-filters";
import {
  buildEntitledCountsSqlClause,
  buildEntitledQuestionPrismaFilter,
  checkRequestedFacultyAccess,
  getUserEntitlements,
  hasAnyPaidEntitlement,
  hasFullFacultyAccess,
  isAnnalesFreeScope,
  isFacultyEntitled,
  isFreeExternatScope,
  type UserEntitlements,
} from "../lib/entitlements";
import {
  loadPackConfigsMap,
  normalizeYearScope,
  resolvePackConfig,
  SITTING_FACULTY_TO_SLUG,
  type PackConfigRow,
} from "../lib/pack-scope";
import { resolveViewerUniversityId, universityScopeFilter } from "../lib/university-scope";
import { getOrLoadCached, invalidateResponseCache } from "../lib/response-cache";

// docs/hamame_api_contract.md — "Question Bank & Sessions" section (question-level
// endpoints; session-lifecycle endpoints live in sessions.routes.ts).
const router = Router();

/** Comma-separated or repeated uuid query param (`facultyIds`, `ids`, `unitIds`). */
const uuidArrayQueryParam = z.preprocess((value) => {
  if (value === undefined) return undefined;
  const parts = Array.isArray(value) ? value : String(value).split(",");
  return parts.map((part) => String(part).trim()).filter((part) => part.length > 0);
}, z.array(z.string().uuid()).optional());

// GET /api/questions — filtered list, FR-15. Left public like curriculum browsing;
// the free plan includes full question-bank access per PRD BR-1, so listing itself
// does not require a paid plan, only (arguably) authentication — revisit if guests
// should NOT see this.
const listQuestionsQuerySchema = paginationQuery.extend({
  facultyId: z.string().uuid().optional(),
  // Multi-faculty pick. Singular facultyId wins inside buildQuestionWhere.
  facultyIds: uuidArrayQueryParam,
  // Explicit question pick (shared-question link). Every other gate still applies.
  ids: uuidArrayQueryParam,
  yearId: z.string().uuid().optional(),
  moduleId: z.string().uuid().optional(),
  unitId: z.string().uuid().optional(),
  type: z.enum(["QCM", "QCS", "QROC", "CLINICAL_CASE"]).optional(),
  source: z.enum(["official_exam", "hamame_authored", "ai_generated"]).optional(),
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
  examYear: z.coerce.number().int().min(1000).max(9999).optional(),
  sittingLabel: z.string().min(1).max(120).optional(),
  // Specialty/topic/paper facets (migration 20261106000000).
  // Singular exact-match params for browse; facultyIds/ids are the plural exceptions.
  category: z.string().min(1).max(120).optional(),
  subcategory: z.string().min(1).max(120).optional(),
  period: z.string().min(1).max(120).optional(),
});

async function listQuestions(req: Request, res: Response, next: NextFunction) {
  try {
    const {
      page,
      limit,
      facultyId,
      facultyIds,
      ids,
      yearId,
      moduleId,
      unitId,
      type,
      source,
      dateFrom,
      dateTo,
      examYear,
      sittingLabel,
      category,
      subcategory,
      period,
    } = req.query as unknown as z.infer<typeof listQuestionsQuerySchema>;

    // status: 'approved' is enforced inside buildQuestionWhere by default — BR-2
    // mandatory validation gate. pending_review/rejected questions must never reach
    // students through this endpoint.
    //
    // This endpoint stays public, so req.auth is frequently absent — optionalAuth below
    // exists purely so a signed-in student's university can be read here at all. An
    // anonymous caller resolves to null, i.e. global questions only (FR-10a).
    const viewerUniversityId = await resolveViewerUniversityId(prisma, req.auth?.userId);
    const entitlements = req.auth?.userId
      ? await getUserEntitlements(prisma, req.auth.userId)
      : null;
    const configsMap = await loadPackConfigsMap(prisma);

    let resolvedYearLabel: string | undefined;
    let resolvedFacultySlug: string | null = null;
    if (yearId && entitlements && !hasFullFacultyAccess(entitlements)) {
      const yr = await prisma.year.findUnique({
        where: { id: yearId },
        select: { label: true, faculty: { select: { slug: true } } },
      });
      resolvedYearLabel = yr?.label;
      if (yr?.faculty.slug && yr.faculty.slug !== "medicine") {
        resolvedFacultySlug = yr.faculty.slug;
      }
    }
    if (facultyId && !resolvedFacultySlug && entitlements && !hasFullFacultyAccess(entitlements)) {
      const fac = await prisma.faculty.findUnique({ where: { id: facultyId }, select: { slug: true } });
      if (fac?.slug && fac.slug !== "medicine") {
        resolvedFacultySlug = fac.slug;
      }
    }

    if (entitlements && !hasFullFacultyAccess(entitlements)) {
      const hasExplicitScopeParam =
        Boolean(facultyId) ||
        Boolean(facultyIds && facultyIds.length > 0) ||
        Boolean(yearId) ||
        Boolean(sittingLabel);
      if (hasExplicitScopeParam) {
        const deniedMsg = checkRequestedFacultyAccess(
          entitlements,
          {
            facultyId,
            facultyIds,
            facultySlug: resolvedFacultySlug,
            yearId,
            yearLabel: resolvedYearLabel,
            sittingLabel,
          },
          configsMap
        );
        if (deniedMsg) {
          throw new ApiError(403, "PACK_REQUIRED", deniedMsg);
        }
      }
    }

    const baseWhere = buildQuestionWhere({
      ids,
      unitId,
      moduleId,
      yearId,
      facultyId,
      facultyIds,
      type,
      source,
      dateFrom,
      dateTo,
      examYear,
      sittingLabel,
      category,
      subcategory,
      period,
      viewerUniversityId,
    });
    const entitlementFilter = entitlements
      ? buildEntitledQuestionPrismaFilter(
          entitlements,
          {
            yearLabel: resolvedYearLabel,
            facultyId,
            facultyIds,
            facultySlug: resolvedFacultySlug,
          },
          configsMap
        )
      : null;
    const where: Prisma.QuestionWhereInput = entitlementFilter
      ? { AND: [baseWhere, entitlementFilter] }
      : baseWhere;

    const total = await prisma.question.count({ where });
    const questions = await prisma.question.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        unitId: true,
        type: true,
        source: true,
        difficulty: true,
        bodyRichtext: true,
        createdAt: true,
        examYear: true,
        sittingLabel: true,
        category: true,
        subcategory: true,
        period: true,
        // isCorrect intentionally omitted — never reveal the answer in a browse view.
        options: {
          orderBy: { orderIndex: "asc" },
          select: { id: true, bodyText: true, orderIndex: true },
        },
        // expectedAnswerText intentionally omitted for the same reason as isCorrect
        // above — it's the QROC/clinical-case grading reference, i.e. the answer.
        clinicalCaseParts: {
          orderBy: { partOrder: "asc" },
          select: { id: true, partOrder: true, promptText: true },
        },
      },
    });

    res.status(200).json({ questions, pagination: { page, limit, total } });
    triggerQcmAbuseCheck(req, questions.length);
  } catch (err) {
    next(err);
  }
}

router.get(
  "/questions",
  requireAuth,
  requireQcmAccess,
  limitQcmBurst,
  limitQuestionReads,
  validateQuery(listQuestionsQuerySchema),
  listQuestions
);

// GET /api/questions/counts — live question counts for the session builder (Phase 1
// builder depth). Same visibility rules as GET /api/questions (BR-2 approved-only +
// FR-10a university scoping + faculty rollout gate) because it reuses buildQuestionWhere
// rather than re-implementing filter logic.
//
// Query params mirror the list endpoint, plus plural `unitIds`/`types` (repeated key or
// comma-separated) so the builder can ask about multi-selections. `source` is the raw
// DB enum (official_exam | hamame_authored | ai_generated); there is deliberately no
// "mixed" here — the client omits the param for "all sources".
//
// Response:
//   { total, byUnit, byModule, sittings, byPeriod, byCategory, bySubcategory }
// - `total` applies the FULL filter set (including unitIds/types/source +
//   sitting + Résidanat facets): the live "N questions" counter.
// - `byUnit` ignores `unitIds` (module scope only) so per-unit badges stay stable while
//   ticking boxes. Present only when `moduleId` is given, else [].
// - `byModule` ignores `moduleId`+`unitIds` (year scope only) for module-dropdown labels.
//   Present only when `yearId` is given, else [].
// - With no scope params, total = everything visible to the viewer; both lists are [].
const questionTypeQueryEnum = z.enum(["QCM", "QCS", "QROC", "CLINICAL_CASE"]);

// Résidanat facet arrays (comma-separated or repeated key, same preprocessing
// as unitIds/types). Singular wins over plural inside buildQuestionWhere.
const facetArrayQueryParam = z.preprocess((value) => {
  if (value === undefined) return undefined;
  const parts = Array.isArray(value) ? value : String(value).split(",");
  return parts.map((part) => String(part).trim()).filter((part) => part.length > 0);
}, z.array(z.string().min(1).max(120)).optional());

const typeArrayQueryParam = z.preprocess((value) => {
  if (value === undefined) return undefined;
  const parts = Array.isArray(value) ? value : String(value).split(",");
  return parts.map((part) => String(part).trim()).filter((part) => part.length > 0);
}, z.array(questionTypeQueryEnum).optional());

const yearArrayQueryParam = z.preprocess((value) => {
  if (value === undefined) return undefined;
  const parts = Array.isArray(value) ? value : String(value).split(",");
  return parts.map((part) => Number(String(part).trim())).filter((part) => Number.isFinite(part));
}, z.array(z.number().int().min(1000).max(9999)).max(60).optional());

const optionalBooleanQueryParam = z.preprocess((value) => {
  if (value === undefined || value === "") return undefined;
  if (typeof value === "boolean") return value;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return value;
}, z.boolean().optional());

export const countsQuerySchema = z.object({
  facultyId: z.string().uuid().optional(),
  facultyIds: uuidArrayQueryParam,
  yearId: z.string().uuid().optional(),
  moduleId: z.string().uuid().optional(),
  // Multi-module scope for the session builder's module chips (same uuid-array
  // preprocessing as unitIds). Combined with the other filters; ignored by the
  // per-unit/per-module badge sections, which stay year/module-scoped by design.
  moduleIds: uuidArrayQueryParam,
  unitIds: uuidArrayQueryParam,
  type: questionTypeQueryEnum.optional(),
  types: typeArrayQueryParam,
  source: z.enum(["official_exam", "hamame_authored", "ai_generated"]).optional(),
  examYear: z.coerce.number().int().min(1000).max(9999).optional(),
  examYears: yearArrayQueryParam,
  examYearFrom: z.coerce.number().int().min(1000).max(9999).optional(),
  examYearTo: z.coerce.number().int().min(1000).max(9999).optional(),
  hasExamYear: optionalBooleanQueryParam,
  packKey: z.string().min(1).max(120).optional(),
  sittingLabel: z.string().min(1).max(120).optional(),
  sittingFaculty: z.string().min(1).max(120).optional(),
  lockedSittingFaculty: z.string().min(1).max(120).optional(),
  sittingFaculties: facetArrayQueryParam,
  yearLabel: z.string().min(1).max(60).optional(),
  // Specialty/topic/paper facets. Singular exact-match + plural
  // multi-select; both accepted so chips (plural) and deep links (singular)
  // share one endpoint.
  category: z.string().min(1).max(120).optional(),
  categories: facetArrayQueryParam,
  subcategory: z.string().min(1).max(120).optional(),
  subcategories: facetArrayQueryParam,
  period: z.string().min(1).max(120).optional(),
  periods: facetArrayQueryParam,
  // Smart Study Filters (all optional, default false/undefined).
  onlyUnanswered: optionalBooleanQueryParam,
  onlyIncorrect: optionalBooleanQueryParam,
  onlyFavorites: optionalBooleanQueryParam,
  withImagesOnly: optionalBooleanQueryParam,
});

// Stale-While-Revalidate (SWR) in-memory LRU cache (max 300 entries):
// - 60s fresh window: served immediately, zero DB work.
// - 10m stale window: served immediately while a single deduplicated background
//   refresh updates the entry so TTL expiry never stalls a user.
const COUNTS_CACHE_FRESH_MS = 60_000;
const COUNTS_CACHE_STALE_MS = 10 * 60_000;
const COUNTS_CACHE_MAX = 300;
interface CountsCacheEntry {
  freshUntil: number;
  staleUntil: number;
  payload: unknown;
}
const countsCache = new Map<string, CountsCacheEntry>();
const countsInFlight = new Set<string>();

export function invalidateQuestionCountsCache(): void {
  countsCache.clear();
  countsInFlight.clear();
  invalidateResponseCache("counts:");
}

function getCachedCounts(key: string): { payload: unknown; isStale: boolean } | undefined {
  const hit = countsCache.get(key);
  if (!hit) return undefined;
  const now = Date.now();
  if (now > hit.staleUntil) {
    countsCache.delete(key);
    return undefined;
  }
  // Refresh LRU recency
  countsCache.delete(key);
  countsCache.set(key, hit);
  return { payload: hit.payload, isStale: now > hit.freshUntil };
}

function setCachedCounts(key: string, payload: unknown): void {
  if (countsCache.size >= COUNTS_CACHE_MAX) {
    const oldestKey = countsCache.keys().next().value;
    if (oldestKey !== undefined) countsCache.delete(oldestKey);
  }
  const now = Date.now();
  countsCache.set(key, {
    freshUntil: now + COUNTS_CACHE_FRESH_MS,
    staleUntil: now + COUNTS_CACHE_STALE_MS,
    payload,
  });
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

interface CountsQueryRow {
  kind: string;
  k1: string | null;
  k2: string | null;
  y: number | null;
  cnt: number;
}

export function accumulateSittingFacultyRow(
  sittingLabel: string | null,
  packFacultiesPipe: string | null,
  count: number,
  sittingFacultyCounts: Map<string, number>
): number {
  const faculties = new Set<string>();
  const fromLabel = extractSittingFaculty(sittingLabel);
  if (fromLabel) faculties.add(fromLabel);
  if (packFacultiesPipe) {
    for (const raw of packFacultiesPipe.split("|")) {
      const trimmed = raw.trim();
      if (trimmed) faculties.add(trimmed);
    }
  }
  if (faculties.size > 0) {
    for (const fac of faculties) {
      sittingFacultyCounts.set(fac, (sittingFacultyCounts.get(fac) ?? 0) + count);
    }
    return 0;
  }
  return count;
}

function emptyCountsPayload() {
  return {
    total: 0,
    byType: [] as Array<{ type: string; count: number }>,
    byUnit: [] as Array<{ unitId: string; count: number }>,
    byModule: [] as Array<{ moduleId: string; count: number }>,
    sittings: [] as Array<{ examYear: number | null; sittingLabel: string | null; count: number }>,
    byPeriod: [] as Array<{ period: string; count: number }>,
    byCategory: [] as Array<{ category: string; count: number }>,
    bySubcategory: [] as Array<{ subcategory: string; count: number }>,
    byExamYear: [] as Array<{ examYear: number; count: number }>,
    byFaculty: [] as Array<{ facultyId: string; count: number }>,
    bySittingFaculty: [] as Array<{ faculty: string; count: number }>,
  };
}

export async function computeQuestionCounts(
  params: z.infer<typeof countsQuerySchema>,
  viewerUniversityId: string | null,
  entitlementSqlClause: Prisma.Sql | null = null,
  userId: string | null = null
) {
  const {
    facultyId,
    facultyIds,
    yearId,
    moduleId,
    moduleIds,
    unitIds,
    type,
    types,
    source,
    examYear,
    examYears,
    examYearFrom,
    examYearTo,
    hasExamYear,
    sittingLabel,
    sittingFaculty,
    lockedSittingFaculty,
    sittingFaculties,
    yearLabel,
    category,
    categories,
    subcategory,
    subcategories,
    period,
    periods,
    onlyUnanswered,
    onlyIncorrect,
    onlyFavorites,
    withImagesOnly,
  } = params;

  const typeList = type ? [type] : types;
  const isResidanatStage = !yearLabel || yearLabel === "Résidanat";
  const hasSpecialty = Boolean(category) || (categories?.length ?? 0) > 0;

  // Base CTE predicates (shared by every facet branch — hits partial covering index
  // questions_approved_counts_covering_idx and joins curriculum once in a single pass).
  // Note: `type` is kept inside `base` SELECT (not filtered in `baseClauses`) so we can
  // compute live per-type counts (`byType`) in the exact same single-pass CTE!
  const baseClauses: Prisma.Sql[] = [
    Prisma.sql`q.status = 'approved'`,
    Prisma.sql`f.rollout_status IN ('beta', 'live')`,
    viewerUniversityId
      ? Prisma.sql`(q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)`
      : Prisma.sql`q.university_id IS NULL`,
  ];
  if (yearLabel) baseClauses.push(Prisma.sql`y.label = ${yearLabel}`);
  if (yearId) baseClauses.push(Prisma.sql`y.id = ${yearId}::uuid`);
  if (source) baseClauses.push(Prisma.sql`q.source = ${source}`);
  if (hasExamYear) baseClauses.push(Prisma.sql`q.exam_year IS NOT NULL`);
  if (entitlementSqlClause) baseClauses.push(entitlementSqlClause);
  if (withImagesOnly) baseClauses.push(QUESTION_HAS_IMAGE_SQL);

  if (onlyUnanswered || onlyIncorrect || onlyFavorites) {
    if (!userId) {
      if (onlyIncorrect || onlyFavorites) {
        return emptyCountsPayload();
      }
      // For guests, onlyUnanswered is a no-op (all questions are unseen).
    } else {
      if (onlyIncorrect) {
        const latestRows = await prisma.$queryRaw<{ question_id: string; is_correct: boolean | null }[]>`
          SELECT DISTINCT ON (sq.question_id)
            sq.question_id,
            a.is_correct
          FROM attempts a
          INNER JOIN session_questions sq ON sq.id = a.session_question_id
          INNER JOIN study_sessions s ON s.id = sq.session_id
          WHERE s.user_id = ${userId}::uuid
          ORDER BY sq.question_id, a.answered_at DESC, a.id DESC`;
        const incorrectIds = latestRows
          .filter((r) => r.is_correct === false)
          .map((r) => r.question_id);
        if (incorrectIds.length === 0) {
          return emptyCountsPayload();
        }
        baseClauses.push(Prisma.sql`q.id = ANY(${incorrectIds}::uuid[])`);
      }

      if (onlyFavorites) {
        const favNotes = await prisma.note.findMany({
          where: { userId, isFavorite: true, questionId: { not: null } },
          select: { questionId: true },
          distinct: ["questionId"],
        });
        const favoriteIds = favNotes
          .map((n) => n.questionId)
          .filter((qid): qid is string => typeof qid === "string" && qid.length > 0);
        if (favoriteIds.length === 0) {
          return emptyCountsPayload();
        }
        baseClauses.push(Prisma.sql`q.id = ANY(${favoriteIds}::uuid[])`);
      }

      if (onlyUnanswered && !onlyIncorrect) {
        baseClauses.push(Prisma.sql`NOT EXISTS (
          SELECT 1
          FROM session_questions sq
          INNER JOIN study_sessions s ON s.id = sq.session_id
          INNER JOIN attempts a ON a.session_question_id = sq.id
          WHERE sq.question_id = q.id AND s.user_id = ${userId}::uuid
        )`);
      }
    }
  }
  const enforcedSittingFac = lockedSittingFaculty ?? sittingFaculty;
  if (enforcedSittingFac) {
    baseClauses.push(
      enforcedSittingFac === UNSPECIFIED_SITTING_FACULTY
        ? Prisma.sql`(q.sitting_label IS NULL OR btrim(q.sitting_label) = '' OR q.sitting_label = 'Externat' OR q.sitting_label LIKE 'Externat %' OR q.sitting_label = 'Résidanat' OR q.sitting_label LIKE 'Résidanat %')`
        : Prisma.sql`(q.sitting_label = ${enforcedSittingFac} OR q.sitting_label LIKE ${`${enforcedSittingFac} %`} OR ${enforcedSittingFac} = ANY(q.pack_faculties))`
    );
  }

  const typeClause: Prisma.Sql | null =
    typeList && typeList.length > 0 ? Prisma.sql`type = ANY(${typeList}::text[])` : null;

  // Reusable per-dimension predicates operating on the materialized `base` CTE.
  const facultyClause: Prisma.Sql | null = facultyId
    ? Prisma.sql`faculty_id = ${facultyId}::uuid`
    : facultyIds && facultyIds.length > 0
      ? Prisma.sql`faculty_id = ANY(${facultyIds}::uuid[])`
      : null;

  const moduleClause: Prisma.Sql | null = moduleId
    ? Prisma.sql`module_id = ${moduleId}::uuid`
    : moduleIds && moduleIds.length > 0
      ? Prisma.sql`module_id = ANY(${moduleIds}::uuid[])`
      : null;

  const unitClause: Prisma.Sql | null =
    unitIds && unitIds.length > 0 ? Prisma.sql`unit_id = ANY(${unitIds}::uuid[])` : null;

  const examYearClause: Prisma.Sql | null =
    examYear !== undefined
      ? Prisma.sql`exam_year = ${examYear}`
      : examYears && examYears.length > 0
        ? Prisma.sql`exam_year = ANY(${examYears}::int[])`
        : examYearFrom !== undefined || examYearTo !== undefined
          ? combineAnd([
              ...(examYearFrom !== undefined ? [Prisma.sql`exam_year >= ${examYearFrom}`] : []),
              ...(examYearTo !== undefined ? [Prisma.sql`exam_year <= ${examYearTo}`] : []),
            ])
          : null;

  const sittingLabelClause: Prisma.Sql | null = sittingLabel
    ? Prisma.sql`sitting_label = ${sittingLabel}`
    : null;

  const sittingFacClause: Prisma.Sql | null =
    sittingFaculties && sittingFaculties.length > 0
      ? Prisma.sql`(${Prisma.join(
          sittingFaculties.map((fac) =>
            fac === UNSPECIFIED_SITTING_FACULTY
              ? Prisma.sql`(sitting_label IS NULL OR btrim(sitting_label) = '' OR sitting_label = 'Externat' OR sitting_label LIKE 'Externat %' OR sitting_label = 'Résidanat' OR sitting_label LIKE 'Résidanat %')`
              : Prisma.sql`(sitting_label = ${fac} OR sitting_label LIKE ${`${fac} %`} OR ${fac} = ANY(pack_faculties))`
          ),
          " OR "
        )})`
      : null;

  const categoryClause: Prisma.Sql | null = category
    ? Prisma.sql`category = ${category}`
    : categories && categories.length > 0
      ? Prisma.sql`category = ANY(${categories}::text[])`
      : null;

  const subcategoryClause: Prisma.Sql | null = subcategory
    ? Prisma.sql`subcategory = ${subcategory}`
    : subcategories && subcategories.length > 0
      ? Prisma.sql`subcategory = ANY(${subcategories}::text[])`
      : null;

  const periodClause: Prisma.Sql | null = period
    ? Prisma.sql`period = ${period}`
    : periods && periods.length > 0
      ? Prisma.sql`period = ANY(${periods}::text[])`
      : null;

  const filterWhere = (opts: {
    skipType?: boolean;
    skipFaculty?: boolean;
    skipModule?: boolean;
    skipUnit?: boolean;
    skipExamYear?: boolean;
    skipSitting?: boolean;
    skipSittingFaculty?: boolean;
    skipCategory?: boolean;
    skipSubcategory?: boolean;
    skipPeriod?: boolean;
  }): Prisma.Sql => {
    const list: Prisma.Sql[] = [];
    if (!opts.skipType && typeClause) list.push(typeClause);
    if (!opts.skipFaculty && facultyClause) list.push(facultyClause);
    if (!opts.skipModule && moduleClause) list.push(moduleClause);
    if (!opts.skipUnit && unitClause) list.push(unitClause);
    if (!opts.skipExamYear && !opts.skipSitting && examYearClause) list.push(examYearClause);
    if (!opts.skipSitting && sittingLabelClause) list.push(sittingLabelClause);
    if (!opts.skipSitting && !opts.skipSittingFaculty && sittingFacClause) list.push(sittingFacClause);
    if (!opts.skipCategory && categoryClause) list.push(categoryClause);
    if (!opts.skipSubcategory && subcategoryClause) list.push(subcategoryClause);
    if (!opts.skipPeriod && periodClause) list.push(periodClause);
    return combineAnd(list);
  };

  // Single-pass CTE + UNION ALL: 1 network round-trip, 1 indexed scan of `questions`.
  const branches: Prisma.Sql[] = [
    // 1. Live total
    Prisma.sql`SELECT 'total'::text AS kind, NULL::text AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({})}`,
    // 1b. Per-type counts (excludes type selection so QCS/QCM/QROC chips always show live counts)
    Prisma.sql`SELECT 'type'::text AS kind, type AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipType: true })} GROUP BY type`,
    // 2. Sittings list (excludes sitting scope so picked sittings stay visible)
    Prisma.sql`SELECT 'sitting'::text AS kind, sitting_label AS k1, NULL::text AS k2, exam_year AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipSitting: true })} AND (exam_year IS NOT NULL OR sitting_label IS NOT NULL) GROUP BY exam_year, sitting_label`,
    // 2b. Externat sitting-faculty counts (excludes only sittingFaculties, respects examYears, includes pack_faculties & NULL/generic for National/Unspecified!)
    Prisma.sql`SELECT 'sitting_faculty'::text AS kind, sitting_label AS k1, array_to_string(pack_faculties, '|') AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipSittingFaculty: true })} GROUP BY sitting_label, pack_faculties`,
    // 3. Categories / Modules (excludes category selection)
    Prisma.sql`SELECT 'category'::text AS kind, category AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipCategory: true })} AND category IS NOT NULL AND btrim(category) <> '' GROUP BY category`,
    // 4. Exam years (excludes examYear selection)
    Prisma.sql`SELECT 'exam_year'::text AS kind, NULL::text AS k1, NULL::text AS k2, exam_year AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipExamYear: true })} AND exam_year IS NOT NULL GROUP BY exam_year`,
  ];

  if (hasSpecialty) {
    branches.push(
      Prisma.sql`SELECT 'subcategory'::text AS kind, subcategory AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipSubcategory: true })} AND subcategory IS NOT NULL AND btrim(subcategory) <> '' GROUP BY subcategory`
    );
  }
  if (isResidanatStage) {
    branches.push(
      Prisma.sql`SELECT 'period'::text AS kind, period AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipPeriod: true })} AND period IS NOT NULL AND btrim(period) <> '' GROUP BY period`
    );
    branches.push(
      Prisma.sql`SELECT 'faculty'::text AS kind, faculty_id::text AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipFaculty: true, skipModule: true, skipUnit: true })} GROUP BY faculty_id`
    );
  }
  if (moduleId) {
    branches.push(
      Prisma.sql`SELECT 'unit'::text AS kind, unit_id::text AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipUnit: true })} GROUP BY unit_id`
    );
  }
  if (yearId) {
    branches.push(
      Prisma.sql`SELECT 'module'::text AS kind, module_id::text AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipModule: true, skipUnit: true })} GROUP BY module_id`
    );
  }

  const rows = await prisma.$queryRaw<CountsQueryRow[]>(Prisma.sql`
    WITH base AS MATERIALIZED (
      SELECT
        q.unit_id,
        u.module_id,
        y.faculty_id,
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

  let total = 0;
  let unspecifiedSittingCount = 0;
  const byType: Array<{ type: string; count: number }> = [];
  const byUnit: Array<{ unitId: string; count: number }> = [];
  const byModule: Array<{ moduleId: string; count: number }> = [];
  const sittings: Array<{ examYear: number | null; sittingLabel: string | null; count: number }> = [];
  const sittingFacultyCounts = new Map<string, number>();
  const byPeriod: Array<{ period: string; count: number }> = [];
  const byCategory: Array<{ category: string; count: number }> = [];
  const bySubcategory: Array<{ subcategory: string; count: number }> = [];
  const byExamYear: Array<{ examYear: number; count: number }> = [];
  const byFaculty: Array<{ facultyId: string; count: number }> = [];

  for (const row of rows) {
    const count = Number(row.cnt);
    switch (row.kind) {
      case "total":
        total = count;
        break;
      case "type":
        if (row.k1) byType.push({ type: row.k1, count });
        break;
      case "sitting": {
        sittings.push({ examYear: row.y, sittingLabel: row.k1, count });
        break;
      }
      case "sitting_faculty": {
        unspecifiedSittingCount += accumulateSittingFacultyRow(
          row.k1,
          row.k2,
          count,
          sittingFacultyCounts
        );
        break;
      }
      case "category":
        if (row.k1) byCategory.push({ category: row.k1, count });
        break;
      case "subcategory":
        if (row.k1) bySubcategory.push({ subcategory: row.k1, count });
        break;
      case "exam_year":
        if (row.y !== null) byExamYear.push({ examYear: row.y, count });
        break;
      case "period":
        if (row.k1) byPeriod.push({ period: row.k1, count });
        break;
      case "faculty":
        if (row.k1) byFaculty.push({ facultyId: row.k1, count });
        break;
      case "unit":
        if (row.k1) byUnit.push({ unitId: row.k1, count });
        break;
      case "module":
        if (row.k1) byModule.push({ moduleId: row.k1, count });
        break;
    }
  }

  sittings.sort((a, b) => {
    if (a.examYear !== b.examYear) return (b.examYear ?? -1) - (a.examYear ?? -1);
    return (a.sittingLabel ?? "").localeCompare(b.sittingLabel ?? "");
  });
  const bySittingFaculty = [...sittingFacultyCounts.entries()]
    .filter(([, count]) => count > 0)
    .map(([faculty, count]) => ({ faculty, count }))
    .sort((a, b) => b.count - a.count || a.faculty.localeCompare(b.faculty));
  if (!isResidanatStage && !enforcedSittingFac && unspecifiedSittingCount > 0) {
    bySittingFaculty.push({ faculty: UNSPECIFIED_SITTING_FACULTY, count: unspecifiedSittingCount });
  }
  byType.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  byPeriod.sort((a, b) => b.count - a.count || a.period.localeCompare(b.period));
  byCategory.sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
  bySubcategory.sort((a, b) => b.count - a.count || a.subcategory.localeCompare(b.subcategory));
  byExamYear.sort((a, b) => b.examYear - a.examYear);
  byFaculty.sort((a, b) => b.count - a.count);

  return {
    total,
    byType,
    byUnit,
    byModule,
    sittings,
    byPeriod,
    byCategory,
    bySubcategory,
    byExamYear,
    byFaculty,
    bySittingFaculty,
  };
}

type CountsPayload = Awaited<ReturnType<typeof computeQuestionCounts>>;

function attachEntitlementLocks(
  payload: CountsPayload,
  entitlements: UserEntitlements | null,
  scope?: { yearLabel?: string; yearId?: string; packKey?: string; hasExamYear?: boolean },
  configsMap?: Map<string, PackConfigRow>
) {
  if (!entitlements) return payload;
  const full = hasFullFacultyAccess(entitlements);
  const hasPaid = hasAnyPaidEntitlement(entitlements);
  const scopeIsFreePack = Boolean(
    configsMap &&
      ((scope?.packKey && resolvePackConfig(configsMap, scope.packKey).accessMode === "free") ||
        isAnnalesFreeScope(
          { packKey: scope?.packKey, hasExamYear: scope?.hasExamYear, yearLabel: scope?.yearLabel },
          configsMap
        ))
  );
  const normScopeYear = normalizeYearScope(scope?.yearLabel);
  return {
    ...payload,
    byFaculty: payload.byFaculty.map((entry) => ({
      ...entry,
      locked:
        !full &&
        !scopeIsFreePack &&
        !isFacultyEntitled(entitlements, {
          facultyId: entry.facultyId,
          yearLabel: "Résidanat",
        }),
    })),
    bySittingFaculty: payload.bySittingFaculty.map((entry) => {
      const slug = SITTING_FACULTY_TO_SLUG[entry.faculty] ?? null;
      const entryFreeByConfig = Boolean(
        configsMap &&
          (scopeIsFreePack ||
            (normScopeYear?.kind === "externat" &&
              resolvePackConfig(configsMap, normScopeYear.packKey, slug).accessMode === "free") ||
            (scope?.yearLabel === "Résidanat" &&
              slug &&
              resolvePackConfig(configsMap, `residanat-${slug}`).accessMode === "free"))
      );
      return {
        ...entry,
        locked:
          !full &&
          !entryFreeByConfig &&
          !isFacultyEntitled(entitlements, {
            sittingFaculty: entry.faculty,
            yearLabel: scope?.yearLabel ?? null,
            yearId: scope?.yearId ?? null,
          }),
      };
    }),
    byModule: payload.byModule.map((entry) => ({
      ...entry,
      locked:
        !full &&
        !scopeIsFreePack &&
        (!hasPaid ||
          (!entitlements.unlockedModuleIds.includes(entry.moduleId) &&
            !isFacultyEntitled(entitlements, {
              yearLabel: scope?.yearLabel ?? null,
              yearId: scope?.yearId ?? null,
            }))),
    })),
  };
}

async function getQuestionCounts(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = req.query as unknown as z.infer<typeof countsQuerySchema>;
    const typeList = parsed.type ? [parsed.type] : parsed.types;
    // Same scoping as the list endpoint: guests resolve to null = global only.
    const viewerUniversityId = await resolveViewerUniversityId(prisma, req.auth?.userId);
    const entitlements = req.auth?.userId
      ? await getUserEntitlements(prisma, req.auth.userId)
      : null;
    const configsMap = await loadPackConfigsMap(prisma);

    let resolvedFacultySlug: string | null = null;
    if (parsed.facultyId && entitlements && !hasFullFacultyAccess(entitlements)) {
      const fac = await prisma.faculty.findUnique({ where: { id: parsed.facultyId }, select: { slug: true } });
      if (fac?.slug && fac.slug !== "medicine") {
        resolvedFacultySlug = fac.slug;
      }
    }

    // Enforce strict server-side faculty & pack entitlement on authenticated count requests.
    if (entitlements && !hasFullFacultyAccess(entitlements)) {
      const hasExplicitScopeParam =
        Boolean(parsed.packKey) ||
        Boolean(parsed.facultyId) ||
        Boolean(parsed.facultyIds && parsed.facultyIds.length > 0) ||
        Boolean(parsed.sittingFaculty) ||
        Boolean(parsed.lockedSittingFaculty) ||
        Boolean(parsed.sittingFaculties && parsed.sittingFaculties.length > 0) ||
        Boolean(parsed.sittingLabel);
      if (hasExplicitScopeParam) {
        const deniedMsg = checkRequestedFacultyAccess(
          entitlements,
          {
            facultyId: parsed.facultyId,
            facultyIds: parsed.facultyIds,
            facultySlug: resolvedFacultySlug,
            sittingFaculty: parsed.sittingFaculty,
            lockedSittingFaculty: parsed.lockedSittingFaculty,
            sittingFaculties: parsed.sittingFaculties,
            sittingLabel: parsed.sittingLabel,
            packKey: parsed.packKey,
            hasExamYear: parsed.hasExamYear,
            yearLabel: parsed.yearLabel,
          },
          configsMap
        );
        if (deniedMsg) {
          throw new ApiError(403, "PACK_REQUIRED", deniedMsg);
        }
      }
    }

    const entitlementSqlClause = entitlements
      ? buildEntitledCountsSqlClause(
          entitlements,
          {
            packKey: parsed.packKey,
            hasExamYear: parsed.hasExamYear,
            yearLabel: parsed.yearLabel,
            facultyId: parsed.facultyId,
            facultyIds: parsed.facultyIds,
            facultySlug: resolvedFacultySlug,
            sittingFaculty: parsed.sittingFaculty,
            lockedSittingFaculty: parsed.lockedSittingFaculty,
          },
          configsMap
        )
      : null;

    const packConfigSignature = [...configsMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v.accessMode}`)
      .join(",");

    const entitlementCacheScope = !entitlements || hasFullFacultyAccess(entitlements)
      ? "full"
      : isAnnalesFreeScope(
            {
              packKey: parsed.packKey,
              hasExamYear: parsed.hasExamYear,
              yearLabel: parsed.yearLabel,
              facultySlug: resolvedFacultySlug,
            },
            configsMap
          )
        ? `annales:${packConfigSignature}`
        : isFreeExternatScope(
              entitlements,
              {
                packKey: parsed.packKey,
                yearLabel: parsed.yearLabel,
                facultyId: parsed.facultyId,
                facultyIds: parsed.facultyIds,
                sittingFaculty: parsed.sittingFaculty,
                lockedSittingFaculty: parsed.lockedSittingFaculty,
                facultySlug: resolvedFacultySlug,
              },
              configsMap
            )
          ? `free-externat:${packConfigSignature}`
          : `${JSON.stringify(entitlements.grants)}|${packConfigSignature}`;

    const cacheKey = JSON.stringify([
      entitlementCacheScope,
      viewerUniversityId ?? null,
      parsed.facultyId ?? null,
      parsed.facultyIds ? [...parsed.facultyIds].sort() : null,
      parsed.yearId ?? null,
      parsed.moduleId ?? null,
      parsed.moduleIds ? [...parsed.moduleIds].sort() : null,
      parsed.unitIds ? [...parsed.unitIds].sort() : null,
      typeList ? [...typeList].sort() : null,
      parsed.source ?? null,
      parsed.examYear ?? null,
      parsed.examYears ? [...parsed.examYears].sort((a, b) => a - b) : null,
      parsed.examYearFrom ?? null,
      parsed.examYearTo ?? null,
      parsed.hasExamYear ?? null,
      parsed.packKey ?? null,
      parsed.sittingLabel ?? null,
      parsed.sittingFaculty ?? null,
      parsed.lockedSittingFaculty ?? null,
      parsed.sittingFaculties ? [...parsed.sittingFaculties].sort() : null,
      parsed.yearLabel ?? null,
      parsed.category ?? null,
      parsed.categories ? [...parsed.categories].sort() : null,
      parsed.subcategory ?? null,
      parsed.subcategories ? [...parsed.subcategories].sort() : null,
      parsed.period ?? null,
      parsed.periods ? [...parsed.periods].sort() : null,
      Boolean(parsed.withImagesOnly),
    ]);

    const lockScope = {
      yearLabel: parsed.yearLabel,
      yearId: parsed.yearId,
      packKey: parsed.packKey,
      hasExamYear: parsed.hasExamYear,
    };

    const hasUserSmartFilter = Boolean(
      parsed.onlyUnanswered || parsed.onlyIncorrect || parsed.onlyFavorites
    );
    if (hasUserSmartFilter) {
      const payload = await computeQuestionCounts(
        parsed,
        viewerUniversityId,
        entitlementSqlClause,
        req.auth?.userId ?? null
      );
      res.status(200).json(attachEntitlementLocks(payload, entitlements, lockScope, configsMap));
      return;
    }

    const cached = getCachedCounts(cacheKey);
    if (cached !== undefined) {
      res
        .status(200)
        .json(attachEntitlementLocks(cached.payload as CountsPayload, entitlements, lockScope, configsMap));
      // Stale-While-Revalidate: refresh in the background without blocking the response.
      if (cached.isStale && !countsInFlight.has(cacheKey)) {
        countsInFlight.add(cacheKey);
        computeQuestionCounts(parsed, viewerUniversityId, entitlementSqlClause)
          .then((fresh) => setCachedCounts(cacheKey, fresh))
          .catch(() => {
            // Keep serving stale until next attempt or expiry.
          })
          .finally(() => countsInFlight.delete(cacheKey));
      }
      return;
    }

    const payload = await getOrLoadCached(
      `counts:q:${cacheKey}`,
      2 * 60 * 1000,
      () => computeQuestionCounts(parsed, viewerUniversityId, entitlementSqlClause)
    );
    setCachedCounts(cacheKey, payload);
    if (!req.auth) {
      res.setHeader("Cache-Control", "public, max-age=30, s-maxage=120, stale-while-revalidate=300");
    }
    res.status(200).json(attachEntitlementLocks(payload, entitlements, lockScope, configsMap));
  } catch (err) {
    next(err);
  }
}

router.get("/questions/counts", optionalAuth, validateQuery(countsQuerySchema), getQuestionCounts);

// POST /api/questions/:id/report — FR-17, feeds `reports` table.
const reportQuestionSchema = z.object({
  reason: z.string().min(1),
  severity: z.enum(["low", "normal", "high", "critical"]).optional(),
});

async function reportQuestion(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const { reason, severity } = req.body as z.infer<typeof reportQuestionSchema>;
    const userId = req.auth!.userId;
    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);

    // Only approved, visible-faculty, in-scope questions are ever shown to students,
    // so reporting a non-approved/out-of-scope (or non-existent) one resolves to 404.
    const question = await prisma.question.findFirst({
      where: {
        id,
        status: "approved",
        unit: { module: { year: { faculty: { rolloutStatus: { in: ["beta", "live"] } } } } },
        AND: [universityScopeFilter(viewerUniversityId)],
      },
      select: { id: true },
    });
    if (!question) {
      throw new ApiError(404, "QUESTION_NOT_FOUND", "No approved question exists with this id.");
    }

    const report = await prisma.report.create({
      data: {
        targetType: "question",
        targetId: question.id,
        reporterUserId: userId,
        reason,
        ...(severity ? { severity } : {}),
      },
    });

    res.status(201).json({ report });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/questions/:id/report",
  requireAuth,
  validateParams(uuidParam("id")),
  validateBody(reportQuestionSchema),
  reportQuestion
);

// GET /api/questions/:id/answer-stats — community pick-rate per option (Phase 2).
//
// Privacy-safe by construction: the response carries ONLY aggregate numbers per
// option id ({questionId, attempts, options: [{optionId, percentage}]}). No user
// ids, session ids, timestamps, or per-attempt rows ever leave this handler, so
// no individual's answer can be reconstructed from it.
//
// Small-sample rule (explicit, not silent): 0 attempts → `options: []` (the UI
// hides the stats block entirely); >= 1 attempt → whole-number percentages plus
// the raw `attempts` count, which the UI always labels ("N réponses") so tiny
// samples are visibly tiny rather than misleadingly precise. Percentages are
// pick-rates (share of attempts selecting each option), NOT correctness — on a
// small sample the correct option can legitimately show a low number.
//
// Scope: practice and exam attempts both count (all are genuine picks); QROC and
// clinical cases have no options to aggregate and get an explicit 400, never an
// empty success. Dedup rule matches scoring: newest attempt per session_question
// wins (re-POSTs create extra rows).
async function getAnswerStats(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const viewerUniversityId = await resolveViewerUniversityId(prisma, req.auth!.userId);

    // Visibility gate first: unapproved/hidden questions are indistinguishable
    // from missing (404), same as the report endpoint.
    const question = await prisma.question.findFirst({
      where: {
        id,
        status: "approved",
        unit: { module: { year: { faculty: { rolloutStatus: { in: ["beta", "live"] } } } } },
        AND: [universityScopeFilter(viewerUniversityId)],
      },
      select: {
        id: true,
        type: true,
        options: { orderBy: { orderIndex: "asc" }, select: { id: true } },
      },
    });
    if (!question) {
      throw new ApiError(404, "QUESTION_NOT_FOUND", "No approved question exists with this id.");
    }
    if (question.type !== "QCM" && question.type !== "QCS") {
      throw new ApiError(
        400,
        "ANSWER_STATS_UNSUPPORTED_TYPE",
        "Answer statistics are only available for QCM/QCS questions."
      );
    }

    // Aggregate newest choices in Postgres; never load every attempt payload.
    const [summary] = await prisma.$queryRaw<Array<{ total: number; picks: Record<string, number> | null }>>`
      WITH latest AS (
        SELECT DISTINCT ON (a.session_question_id) a.selected_option_ids
        FROM attempts a
        JOIN session_questions sq ON sq.id = a.session_question_id
        WHERE sq.question_id = ${id}::uuid
        ORDER BY a.session_question_id, a.answered_at DESC, a.id DESC
      ), picks AS (
        SELECT choice, COUNT(*)::int AS n
        FROM latest, LATERAL jsonb_array_elements_text(
          CASE WHEN jsonb_typeof(selected_option_ids) = 'array' THEN selected_option_ids ELSE '[]'::jsonb END
        ) choice
        GROUP BY choice
      )
      SELECT (SELECT COUNT(*)::int FROM latest) AS total,
             (SELECT jsonb_object_agg(choice, n) FROM picks) AS picks`;
    const total = summary?.total ?? 0;
    if (total === 0) {
      res.status(200).json({ questionId: id, attempts: 0, options: [] });
      return;
    }
    const options = question.options.map((option) => {
      const picked = summary?.picks?.[option.id] ?? 0;
      return { optionId: option.id, percentage: Math.round((picked / total) * 100) };
    });

    res.status(200).json({ questionId: id, attempts: total, options });
  } catch (err) {
    next(err);
  }
}

router.get(
  "/questions/:id/answer-stats",
  requireAuth,
  requireQcmAccess,
  validateParams(uuidParam("id")),
  getAnswerStats
);

// GET /api/questions/coverage — approved-question counts per module (Phase 3).
//
// HONESTY CONTRACT (do not relabel): this counts how many validated questions
// the BANK holds per module — i.e. bank coverage, NOT exam-appearance
// frequency. The UI must say "Couverture par module", never "Hypertombables"
// or anything implying exam frequency. Same visibility gates as everything else
// (BR-2 + faculty rollout + university scope) via the shared filter builder.
const coverageQuerySchema = z.object({
  facultyId: z.string().uuid().optional(),
  yearId: z.string().uuid().optional(),
  source: z.enum(["official_exam", "hamame_authored", "ai_generated"]).optional(),
});

export interface CoverageModuleRow {
  moduleId: string;
  moduleName: string;
  yearLabel: string;
  facultyName: string;
  questions: number;
}

export function buildCoverageSql(input: {
  facultyId?: string;
  yearId?: string;
  source?: string;
  viewerUniversityId: string | null;
}): Prisma.Sql {
  const clauses: Prisma.Sql[] = [
    Prisma.sql`q.status = 'approved'`,
    Prisma.sql`f.rollout_status IN ('beta', 'live')`,
    input.viewerUniversityId
      ? Prisma.sql`(q.university_id IS NULL OR q.university_id = ${input.viewerUniversityId}::uuid)`
      : Prisma.sql`q.university_id IS NULL`,
  ];
  if (input.facultyId) clauses.push(Prisma.sql`y.faculty_id = ${input.facultyId}::uuid`);
  if (input.yearId) clauses.push(Prisma.sql`m.year_id = ${input.yearId}::uuid`);
  if (input.source) clauses.push(Prisma.sql`q.source = ${input.source}`);

  return Prisma.sql`
    SELECT
      m.id AS "moduleId",
      m.name AS "moduleName",
      y.label AS "yearLabel",
      f.name AS "facultyName",
      COUNT(*)::int AS "questions"
    FROM questions q
    JOIN units u ON u.id = q.unit_id
    JOIN modules m ON m.id = u.module_id
    JOIN years y ON y.id = m.year_id
    JOIN faculties f ON f.id = y.faculty_id
    WHERE ${combineAnd(clauses)}
    GROUP BY m.id, m.name, y.label, f.name
    ORDER BY COUNT(*) DESC
  `;
}

export async function getCoverage(req: Request, res: Response, next: NextFunction) {
  try {
    const { facultyId, yearId, source } = req.query as unknown as z.infer<
      typeof coverageQuerySchema
    >;
    const viewerUniversityId = await resolveViewerUniversityId(prisma, req.auth?.userId);

    const coverageKey = `counts:coverage:${JSON.stringify([
      viewerUniversityId ?? null,
      facultyId ?? null,
      yearId ?? null,
      source ?? null,
    ])}`;

    const payload = await getOrLoadCached(coverageKey, 10 * 60 * 1000, async () => {
      // Single-pass SQL aggregation avoids statement timeouts (57014) from separate
      // Prisma count + groupBy + unit.findMany round-trips across 230k+ rows.
      const rows = await prisma.$queryRaw<CoverageModuleRow[]>(
        buildCoverageSql({ facultyId, yearId, source, viewerUniversityId })
      );
      const modules = rows.map((row) => ({
        moduleId: row.moduleId,
        moduleName: row.moduleName,
        yearLabel: row.yearLabel,
        facultyName: row.facultyName,
        questions: Number(row.questions),
      }));
      const total = modules.reduce((sum, m) => sum + m.questions, 0);
      return { total, modules };
    });

    if (!req.auth) {
      res.setHeader("Cache-Control", "public, max-age=60, s-maxage=120, stale-while-revalidate=300");
    }
    res.status(200).json(payload);
  } catch (err) {
    next(err);
  }
}

router.get("/questions/coverage", optionalAuth, validateQuery(coverageQuerySchema), getCoverage);

export default router;
