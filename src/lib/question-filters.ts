import { Prisma } from "@prisma/client";
import { buildFacultyWhereClause } from "./pack-scope";
import { universityScopeFilter } from "./university-scope";

// Same visible-status set as curriculum.routes.ts and flashcard-from-question.ts. Kept
// local (like those files) rather than importing across route/lib boundaries, matching
// the repo's deliberate pattern of small duplicated constants — any change here MUST
// stay in sync with both.
const VISIBLE_ROLLOUT_STATUSES = ["beta", "live"] as const;

// Sentinel value representing questions without a specific faculty prefix in sittingLabel
// (NULL, empty, or generic "Externat [YYYY]" / "Résidanat [YYYY]" sittings).
export const UNSPECIFIED_SITTING_FACULTY = "__UNSPECIFIED__";

// Non-Résidanat Year 1 foundational modules excluded from Pack Résidanat Tab 2
// (`externat_program`) and Pack Résidanat Complet combined totals. Cytologie stays included.
export const EXCLUDED_RESIDANAT_EXTERNAT_MODULES = [
  "SSH",
  "Chimie",
  "Physique / Biophysique",
  "Physique",
  "Biostatistiques",
] as const;

// Reusable SQL predicate matching questions that contain at least one image in
// questions.body_richtext (JSONB): either a non-empty `images` array, a hosted
// media URL, or an inline `[Image:...]` placeholder. Assumes table alias `q`.
export const QUESTION_HAS_IMAGE_SQL: Prisma.Sql = Prisma.sql`(
  (jsonb_typeof(q.body_richtext->'images') = 'array' AND jsonb_array_length(q.body_richtext->'images') > 0)
  OR q.body_richtext::text LIKE '%https://media.hamame.app/%'
  OR q.body_richtext::text LIKE '%[Image:%'
)`;

// Shared question-matching filter logic for GET /api/questions (single-id filters) and
// POST /api/sessions (array filters for the session builder). Kept in one place so the
// unit -> module -> year -> faculty traversal isn't duplicated/drifted between the two.
export interface QuestionFilterInput {
  // Explicit question pick (shared-question link). Every gate below still applies.
  ids?: string[];
  unitId?: string;
  unitIds?: string[];
  moduleId?: string;
  moduleIds?: string[];
  yearId?: string;
  // Stage label ('Résidanat' or 'Year 1'..'Year 6') — scopes across faculties without year ids.
  yearLabel?: string;
  // Multi-stage pick (e.g. all Externat years for Résidanat Externat-program tab). Ignored when yearLabel is set.
  yearLabels?: string[];
  facultyId?: string;
  // Multi-faculty pick (builder chips). Ignored when facultyId is set.
  facultyIds?: string[];
  type?: string;
  types?: string[];
  source?: string;
  dateFrom?: Date;
  dateTo?: Date;
  // Exam-sitting metadata (past-exam picker + period filter). examYear is an exact
  // match; examYearFrom/examYearTo form an inclusive range (either end omittable).
  // NULL (untagged) questions never match a sitting filter — only an explicit
  // choice the student made should narrow to tagged sittings.
  examYear?: number;
  // Multi-sitting pick (year tiles). Ignored when examYear is set.
  examYears?: number[];
  examYearFrom?: number;
  examYearTo?: number;
  // Require examYear IS NOT NULL (used by Pack Annales Officielles concours scope).
  hasExamYear?: boolean;
  sittingLabel?: string;
  // Externat sitting-faculty filter (matches faculty prefixes stored in sittingLabel,
  // e.g. "Batna" matches "Batna" and "Batna 2024"; "__UNSPECIFIED__" matches untagged/national rows).
  sittingFaculties?: string[];
  // Combined faculty scope for faculty-specific Pack Annales Officielles (matches Résidanat
  // rows by facultyId OR Externat rows by sittingFaculty prefix).
  annalesFaculty?: { facultyId: string; sittingFaculty: string };
  // Specialty/topic/paper facets (migration 20261106000000). Same
  // rule as examYear: NULL/untagged rows never match an explicit facet
  // filter. Singular wins over plural, mirroring type/types.
  category?: string;
  categories?: string[];
  // Categories to exclude (e.g. non-Résidanat Y1 modules on Pack Résidanat Tab 2).
  // NULL/untagged categories are preserved so 'Autre' rows are not silently dropped.
  excludeCategories?: string[];
  subcategory?: string;
  subcategories?: string[];
  period?: string;
  periods?: string[];
  // Defaults to 'approved' — per BR-2, non-approved questions must never be surfaced to
  // students through any of these callers.
  status?: string;
  // FR-10a per-university scoping. REQUIRED, not optional, on purpose: making it optional
  // is exactly how a call site ends up silently skipping the visibility gate. Callers must
  // resolve it via resolveViewerUniversityId, and null (guest, or student with no
  // university) legitimately means "global content only".
  viewerUniversityId: string | null;
}

export function buildQuestionWhere(input: QuestionFilterInput): Prisma.QuestionWhereInput {
  const where: Prisma.QuestionWhereInput = { status: input.status ?? "approved" };

  if (input.ids && input.ids.length > 0) {
    where.id = { in: input.ids };
  }

  if (input.unitId) {
    where.unitId = input.unitId;
  } else if (input.unitIds && input.unitIds.length > 0) {
    where.unitId = { in: input.unitIds };
  }

  if (input.type) {
    where.type = input.type;
  } else if (input.types && input.types.length > 0) {
    where.type = { in: input.types };
  }

  if (input.source) {
    where.source = input.source;
  }

  if (input.examYear !== undefined) {
    where.examYear = input.examYear;
  } else if (input.examYears && input.examYears.length > 0) {
    where.examYear = { in: input.examYears };
  } else if (input.examYearFrom !== undefined || input.examYearTo !== undefined) {
    where.examYear = {
      ...(input.examYearFrom !== undefined ? { gte: input.examYearFrom } : {}),
      ...(input.examYearTo !== undefined ? { lte: input.examYearTo } : {}),
    };
  } else if (input.hasExamYear) {
    where.examYear = { not: null };
  }

  if (input.sittingLabel) {
    where.sittingLabel = input.sittingLabel;
  }

  // Category & subcategory filters — placed in andConditions below when fallback buckets
  // ('Autre' for NULL/empty category, 'Général' for NULL/empty subcategory) are included
  // so 1-tap Pack launches match every row shown in PackDetail.
  const catList = input.category ? [input.category] : input.categories ?? [];
  const subcatList = input.subcategory ? [input.subcategory] : input.subcategories ?? [];

  if (input.period) {
    where.period = input.period;
  } else if (input.periods && input.periods.length > 0) {
    where.period = { in: input.periods };
  }

  if (input.dateFrom || input.dateTo) {
    where.createdAt = {
      ...(input.dateFrom ? { gte: input.dateFrom } : {}),
      ...(input.dateTo ? { lte: input.dateTo } : {}),
    };
  }

  // Faculty-visibility gate, applied UNCONDITIONALLY (not just when a module/year/
  // faculty filter is present): every question's unit resolves up through a faculty, so
  // even a filter-free list must never surface questions that live under a hidden
  // ('planned') faculty — same rule as curriculum.routes.ts and
  // flashcard-from-question.ts. Hidden content stays indistinguishable from missing.
  const yearFilter: Prisma.YearWhereInput = {
    faculty: { rolloutStatus: { in: [...VISIBLE_ROLLOUT_STATUSES] } },
  };
  if (input.facultyId) {
    yearFilter.facultyId = input.facultyId;
  } else if (input.facultyIds && input.facultyIds.length > 0) {
    yearFilter.facultyId = { in: input.facultyIds };
  }
  if (input.yearLabel) {
    yearFilter.label = input.yearLabel;
  } else if (input.yearLabels && input.yearLabels.length > 0) {
    yearFilter.label = { in: input.yearLabels };
  }

  const moduleFilter: Prisma.ModuleWhereInput = { year: yearFilter };
  if (input.yearId) {
    moduleFilter.yearId = input.yearId;
  }

  const unitFilter: Prisma.UnitWhereInput = { module: moduleFilter };
  if (input.moduleId) {
    unitFilter.moduleId = input.moduleId;
  } else if (input.moduleIds && input.moduleIds.length > 0) {
    unitFilter.moduleId = { in: input.moduleIds };
  }

  where.unit = unitFilter;

  // University-visibility gate, ANDed with the faculty gate above and applied just as
  // unconditionally. Deliberately placed in the top-level AND array rather than as a
  // top-level `OR` key: a future caller that sets its own `where.OR` would silently
  // overwrite an OR key here and remove the gate with no type error.
  const andConditions: Prisma.QuestionWhereInput[] = [universityScopeFilter(input.viewerUniversityId)];

  if (catList.length > 0) {
    if (catList.includes("Autre")) {
      andConditions.push({
        OR: [{ category: { in: catList } }, { category: null }, { category: "" }],
      });
    } else if (catList.length === 1) {
      where.category = catList[0];
    } else {
      where.category = { in: catList };
    }
  }

  if (input.excludeCategories && input.excludeCategories.length > 0) {
    andConditions.push({
      OR: [{ category: null }, { category: { notIn: input.excludeCategories } }],
    });
  }

  if (subcatList.length > 0) {
    if (subcatList.includes("Général")) {
      andConditions.push({
        OR: [{ subcategory: { in: subcatList } }, { subcategory: null }, { subcategory: "" }],
      });
    } else if (subcatList.length === 1) {
      where.subcategory = subcatList[0];
    } else {
      where.subcategory = { in: subcatList };
    }
  }

  if (input.sittingFaculties && input.sittingFaculties.length > 0) {
    andConditions.push({
      OR: input.sittingFaculties.flatMap((fac): Prisma.QuestionWhereInput[] =>
        fac === UNSPECIFIED_SITTING_FACULTY
          ? [
              { sittingLabel: null },
              { sittingLabel: "" },
              { sittingLabel: "Externat" },
              { sittingLabel: { startsWith: "Externat " } },
              { sittingLabel: "Résidanat" },
              { sittingLabel: { startsWith: "Résidanat " } },
            ]
          : [buildFacultyWhereClause(fac)]
      ),
    });
  }

  if (input.annalesFaculty) {
    const { facultyId: aFacId } = input.annalesFaculty;
    andConditions.push({
      unit: { module: { year: { label: "Résidanat", facultyId: aFacId } } },
      examYear: { not: null },
    });
  }

  where.AND = andConditions;

  return where;
}
