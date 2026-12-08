import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { paginationQuery, uuidParam } from "../lib/common-schemas";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { limitQuestionReads } from "../middleware/rateLimit";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { buildQuestionWhere } from "../lib/question-filters";
import { resolveViewerUniversityId, universityScopeFilter } from "../lib/university-scope";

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
  // Résidanat facets (hb-db/MBset parity, migration 20261106000000).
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
    const where = buildQuestionWhere({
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

    const [total, questions] = await Promise.all([
      prisma.question.count({ where }),
      prisma.question.findMany({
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
      }),
    ]);

    res.status(200).json({ questions, pagination: { page, limit, total } });
  } catch (err) {
    next(err);
  }
}

router.get("/questions", requireAuth, limitQuestionReads, validateQuery(listQuestionsQuerySchema), listQuestions);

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

const countsQuerySchema = z.object({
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
  sittingLabel: z.string().min(1).max(120).optional(),
  sittingFaculties: facetArrayQueryParam,
  yearLabel: z.string().min(1).max(60).optional(),
  // Résidanat facets (hb-db/MBset parity). Singular exact-match + plural
  // multi-select; both accepted so chips (plural) and deep links (singular)
  // share one endpoint.
  category: z.string().min(1).max(120).optional(),
  categories: facetArrayQueryParam,
  subcategory: z.string().min(1).max(120).optional(),
  subcategories: facetArrayQueryParam,
  period: z.string().min(1).max(120).optional(),
  periods: facetArrayQueryParam,
});

// Short-lived in-memory LRU cache (60s TTL, max 300 entries) for counts queries.
// Keyed by viewerUniversityId + normalized query parameters so switching years/modules feels instant.
const COUNTS_CACHE_TTL_MS = 60_000;
const COUNTS_CACHE_MAX = 300;
const countsCache = new Map<string, { expiresAt: number; payload: unknown }>();

function getCachedCounts(key: string): unknown | undefined {
  const hit = countsCache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) {
    countsCache.delete(key);
    return undefined;
  }
  // Refresh LRU recency
  countsCache.delete(key);
  countsCache.set(key, hit);
  return hit.payload;
}

function setCachedCounts(key: string, payload: unknown): void {
  if (countsCache.size >= COUNTS_CACHE_MAX) {
    const oldestKey = countsCache.keys().next().value;
    if (oldestKey !== undefined) countsCache.delete(oldestKey);
  }
  countsCache.set(key, { expiresAt: Date.now() + COUNTS_CACHE_TTL_MS, payload });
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

async function getQuestionCounts(req: Request, res: Response, next: NextFunction) {
  try {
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
      sittingLabel,
      sittingFaculties,
      yearLabel,
      category,
      categories,
      subcategory,
      subcategories,
      period,
      periods,
    } = req.query as unknown as z.infer<typeof countsQuerySchema>;

    const typeList = type ? [type] : types;
    // Same scoping as the list endpoint: guests resolve to null = global only.
    const viewerUniversityId = await resolveViewerUniversityId(prisma, req.auth?.userId);

    const cacheKey = JSON.stringify([
      viewerUniversityId ?? null,
      facultyId ?? null,
      facultyIds ? [...facultyIds].sort() : null,
      yearId ?? null,
      moduleId ?? null,
      moduleIds ? [...moduleIds].sort() : null,
      unitIds ? [...unitIds].sort() : null,
      typeList ? [...typeList].sort() : null,
      source ?? null,
      examYear ?? null,
      examYears ? [...examYears].sort((a, b) => a - b) : null,
      examYearFrom ?? null,
      examYearTo ?? null,
      sittingLabel ?? null,
      sittingFaculties ? [...sittingFaculties].sort() : null,
      yearLabel ?? null,
      category ?? null,
      categories ? [...categories].sort() : null,
      subcategory ?? null,
      subcategories ? [...subcategories].sort() : null,
      period ?? null,
      periods ? [...periods].sort() : null,
    ]);
    const cached = getCachedCounts(cacheKey);
    if (cached !== undefined) {
      res.status(200).json(cached);
      return;
    }

    const facultyScope = { facultyId, facultyIds };
    const sittingScope = { examYear, examYears, examYearFrom, examYearTo, sittingLabel, sittingFaculties };
    const facetScope = { category, categories, subcategory, subcategories, period, periods };

    // 1. Live counter: the exact filter set the session would be created with.
    // Sequential awaits throughout (pooler guidance: no large Promise.all).
    const totalWhere = buildQuestionWhere({
      unitIds,
      moduleId,
      moduleIds,
      yearId,
      ...facultyScope,
      yearLabel,
      types: typeList,
      source,
      ...sittingScope,
      ...facetScope,
      viewerUniversityId,
    });
    const total = await prisma.question.count({ where: totalWhere });

    // 2. Per-unit badges for the module scope (unit selection excluded on purpose).
    let byUnit: Array<{ unitId: string; count: number }> = [];
    if (moduleId) {
      const badgeWhere = buildQuestionWhere({
        moduleId,
        yearId,
        ...facultyScope,
        yearLabel,
        types: typeList,
        source,
        ...sittingScope,
        ...facetScope,
        viewerUniversityId,
      });
      const groups = await prisma.question.groupBy({
        by: ["unitId"],
        where: badgeWhere,
        _count: { _all: true },
      });
      byUnit = groups.map((group) => ({ unitId: group.unitId, count: group._count._all }));
    }

    // 3. Per-module labels for the year scope (module+unit selection excluded).
    // groupBy can only group by Question columns (no moduleId column exists —
    // questions attach at unit level), so group by unit then roll up via units.
    let byModule: Array<{ moduleId: string; count: number }> = [];
    if (yearId) {
      const yearWhere = buildQuestionWhere({
        yearId,
        ...facultyScope,
        yearLabel,
        types: typeList,
        source,
        ...sittingScope,
        ...facetScope,
        viewerUniversityId,
      });
      const yearGroups = await prisma.question.groupBy({
        by: ["unitId"],
        where: yearWhere,
        _count: { _all: true },
      });
      if (yearGroups.length > 0) {
        const units = await prisma.unit.findMany({
          where: { id: { in: yearGroups.map((group) => group.unitId) } },
          select: { id: true, moduleId: true },
        });
        const moduleByUnitId = new Map(units.map((unit) => [unit.id, unit.moduleId]));
        const countByModuleId = new Map<string, number>();
        for (const group of yearGroups) {
          const rolledModuleId = moduleByUnitId.get(group.unitId);
          if (!rolledModuleId) continue;
          countByModuleId.set(rolledModuleId, (countByModuleId.get(rolledModuleId) ?? 0) + group._count._all);
        }
        byModule = [...countByModuleId.entries()].map(([rolledId, count]) => ({
          moduleId: rolledId,
          count,
        }));
      }
    }

    // 4. Sitting picker options: distinct (examYear, sittingLabel) pairs actually
    // present in the DB, scoped EXACTLY like the badges (faculty/year/module +
    // types/source + university gate) but excluding the sitting selection itself,
    // so picked options stay visible while choosing. Untagged (NULL/NULL) rows are
    // not sittings and are excluded. Empty array = no tagged sittings in scope.
    // Facet selections ARE kept here (independent of the sitting choice).
    const sittingsWhere = buildQuestionWhere({
      unitIds,
      moduleId,
      moduleIds,
      yearId,
      ...facultyScope,
      yearLabel,
      types: typeList,
      source,
      ...facetScope,
      viewerUniversityId,
    });
    const sittingGroups = await prisma.question.groupBy({
      by: ["examYear", "sittingLabel"],
      where: sittingsWhere,
      _count: { _all: true },
    });
    const sittings = sittingGroups
      .filter((group) => group.examYear !== null || group.sittingLabel !== null)
      .map((group) => ({
        examYear: group.examYear,
        sittingLabel: group.sittingLabel,
        count: group._count._all,
      }))
      .sort((a, b) => {
        if (a.examYear !== b.examYear) return (b.examYear ?? -1) - (a.examYear ?? -1);
        return (a.sittingLabel ?? "").localeCompare(b.sittingLabel ?? "");
      });

    // Extract Externat sitting-faculty counts (faculty prefix from sittingLabel)
    // directly from sittingGroups with zero extra DB queries.
    const sittingFacultyCounts = new Map<string, number>();
    for (const group of sittingGroups) {
      const fac = extractSittingFaculty(group.sittingLabel);
      if (!fac) continue;
      sittingFacultyCounts.set(fac, (sittingFacultyCounts.get(fac) ?? 0) + group._count._all);
    }
    const bySittingFaculty = [...sittingFacultyCounts.entries()]
      .map(([faculty, count]) => ({ faculty, count }))
      .sort((a, b) => b.count - a.count || a.faculty.localeCompare(b.faculty));

    // 5. Facet picker options: distinct (period | category | subcategory) values
    // with counts, scoped like sittings but each facet excludes its own selection.
    const isResidanatStage = !yearLabel || yearLabel === "Résidanat";
    const facetBase = {
      unitIds,
      moduleId,
      moduleIds,
      yearId,
      ...facultyScope,
      yearLabel,
      types: typeList,
      source,
      ...sittingScope,
      viewerUniversityId,
    };
    const byPeriod = !isResidanatStage
      ? []
      : await prisma.question
          .groupBy({
            by: ["period"],
            where: buildQuestionWhere({
              ...facetBase,
              category,
              categories,
              subcategory,
              subcategories,
            }),
            _count: { _all: true },
          })
          .then((groups) =>
            groups
              .filter((g) => g.period !== null && g.period.trim().length > 0)
              .map((g) => ({ period: g.period as string, count: g._count._all }))
              .sort((a, b) => b.count - a.count || a.period.localeCompare(b.period))
          );
    const byCategory = await prisma.question
      .groupBy({
        by: ["category"],
        where: buildQuestionWhere({
          ...facetBase,
          subcategory,
          subcategories,
          period,
          periods,
        }),
        _count: { _all: true },
      })
      .then((groups) =>
        groups
          .filter((g) => g.category !== null && g.category.trim().length > 0)
          .map((g) => ({ category: g.category as string, count: g._count._all }))
          .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category))
      );
    // Topics only make sense inside picked specialties (thousands otherwise).
    const hasSpecialty = Boolean(category) || (categories?.length ?? 0) > 0;
    const bySubcategory = !hasSpecialty
      ? []
      : await prisma.question
          .groupBy({
            by: ["subcategory"],
            where: buildQuestionWhere({
              ...facetBase,
              category,
              categories,
              period,
              periods,
            }),
            _count: { _all: true },
          })
          .then((groups) =>
            groups
              .filter((g) => g.subcategory !== null && g.subcategory.trim().length > 0)
              .map((g) => ({ subcategory: g.subcategory as string, count: g._count._all }))
              .sort((a, b) => b.count - a.count || a.subcategory.localeCompare(b.subcategory))
          );

    // 6. Exam-year & faculty chips (each excludes its own selection).
    // For Externat years, questions live under a single medicine faculty and use
    // bySittingFaculty instead, so skip the expensive unit->faculty rollup.
    const byExamYear = await prisma.question
      .groupBy({
        by: ["examYear"],
        where: buildQuestionWhere({
          unitIds,
          moduleId,
          moduleIds,
          yearId,
          ...facultyScope,
          yearLabel,
          types: typeList,
          source,
          sittingLabel,
          sittingFaculties,
          ...facetScope,
          viewerUniversityId,
        }),
        _count: { _all: true },
      })
      .then((groups) =>
        groups
          .filter((g) => g.examYear !== null)
          .map((g) => ({ examYear: g.examYear as number, count: g._count._all }))
          .sort((a, b) => b.examYear - a.examYear)
      );

    let byFaculty: Array<{ facultyId: string; count: number }> = [];
    if (isResidanatStage) {
      const facultyUnitGroups = await prisma.question.groupBy({
        by: ["unitId"],
        where: buildQuestionWhere({
          yearLabel,
          types: typeList,
          source,
          ...sittingScope,
          ...facetScope,
          viewerUniversityId,
        }),
        _count: { _all: true },
      });
      if (facultyUnitGroups.length > 0) {
        const units = await prisma.unit.findMany({
          where: { id: { in: facultyUnitGroups.map((group) => group.unitId) } },
          select: { id: true, module: { select: { year: { select: { facultyId: true } } } } },
        });
        const facultyByUnitId = new Map(units.map((unit) => [unit.id, unit.module.year.facultyId]));
        const countByFacultyId = new Map<string, number>();
        for (const group of facultyUnitGroups) {
          const rolledFacultyId = facultyByUnitId.get(group.unitId);
          if (!rolledFacultyId) continue;
          countByFacultyId.set(rolledFacultyId, (countByFacultyId.get(rolledFacultyId) ?? 0) + group._count._all);
        }
        byFaculty = [...countByFacultyId.entries()]
          .map(([rolledId, count]) => ({ facultyId: rolledId, count }))
          .sort((a, b) => b.count - a.count);
      }
    }

    const payload = {
      total,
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
    setCachedCounts(cacheKey, payload);
    res.status(200).json(payload);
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

    // Sequential awaits (pooler guidance: no large Promise.all).
    const sessionQuestions = await prisma.sessionQuestion.findMany({
      where: { questionId: id },
      select: { id: true },
    });
    let attempts: Array<{ selectedOptionIds: Prisma.JsonValue }> = [];
    if (sessionQuestions.length > 0) {
      const rows = await prisma.attempt.findMany({
        where: { sessionQuestionId: { in: sessionQuestions.map((sq) => sq.id) } },
        orderBy: { answeredAt: "desc" },
        select: { sessionQuestionId: true, selectedOptionIds: true },
      });
      const seen = new Set<string>();
      for (const row of rows) {
        if (!seen.has(row.sessionQuestionId)) {
          seen.add(row.sessionQuestionId);
          attempts.push(row);
        }
      }
    }

    const total = attempts.length;
    if (total === 0) {
      res.status(200).json({ questionId: id, attempts: 0, options: [] });
      return;
    }
    const options = question.options.map((option) => {
      let picked = 0;
      for (const attempt of attempts) {
        const selected = attempt.selectedOptionIds;
        if (Array.isArray(selected) && (selected as unknown[]).includes(option.id)) picked += 1;
      }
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
  validateParams(uuidParam("id")),
  getAnswerStats
);

// GET /api/questions/coverage — approved-question counts per module (Phase 3).
//
// HONESTY CONTRACT (do not relabel): this counts how many validated questions
// the BANK holds per module — i.e. bank coverage, NOT exam-appearance
// frequency. MedSparkDZ's "Hypertombables" ranks what falls most often at the
// résidanat; that semantic needs an exam-paper corpus Hamame doesn't have, so
// the UI must say "Couverture par module", never "Hypertombables" or anything
// implying exam frequency. Same visibility gates as everything else (BR-2 +
// faculty rollout + university scope) via the shared filter builder.
const coverageQuerySchema = z.object({
  facultyId: z.string().uuid().optional(),
  yearId: z.string().uuid().optional(),
  source: z.enum(["official_exam", "hamame_authored", "ai_generated"]).optional(),
});

async function getCoverage(req: Request, res: Response, next: NextFunction) {
  try {
    const { facultyId, yearId, source } = req.query as unknown as z.infer<
      typeof coverageQuerySchema
    >;
    const viewerUniversityId = await resolveViewerUniversityId(prisma, req.auth?.userId);

    const where = buildQuestionWhere({ facultyId, yearId, source, viewerUniversityId });
    // Sequential awaits (pooler guidance).
    const total = await prisma.question.count({ where });
    const groups = await prisma.question.groupBy({
      by: ["unitId"],
      where,
      _count: { _all: true },
    });
    let modules: Array<{
      moduleId: string;
      moduleName: string;
      yearLabel: string;
      facultyName: string;
      questions: number;
    }> = [];
    if (groups.length > 0) {
      const units = await prisma.unit.findMany({
        where: { id: { in: groups.map((group) => group.unitId) } },
        select: {
          id: true,
          module: {
            select: {
              id: true,
              name: true,
              year: { select: { label: true, faculty: { select: { name: true } } } },
            },
          },
        },
      });
      const byUnitId = new Map(units.map((unit) => [unit.id, unit.module]));
      const byModuleId = new Map<
        string,
        { moduleId: string; moduleName: string; yearLabel: string; facultyName: string; questions: number }
      >();
      for (const group of groups) {
        const module = byUnitId.get(group.unitId);
        if (!module) continue;
        const entry = byModuleId.get(module.id) ?? {
          moduleId: module.id,
          moduleName: module.name,
          yearLabel: module.year.label,
          facultyName: module.year.faculty.name,
          questions: 0,
        };
        entry.questions += group._count._all;
        byModuleId.set(module.id, entry);
      }
      modules = [...byModuleId.values()].sort((a, b) => b.questions - a.questions);
    }

    res.status(200).json({ total, modules });
  } catch (err) {
    next(err);
  }
}

router.get("/questions/coverage", optionalAuth, validateQuery(coverageQuerySchema), getCoverage);

export default router;
