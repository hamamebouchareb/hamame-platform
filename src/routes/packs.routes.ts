import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { optionalAuth } from "../middleware/auth";
import { validateQuery } from "../middleware/validate";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { UNSPECIFIED_SITTING_FACULTY } from "../lib/question-filters";
import { resolveViewerUniversityId } from "../lib/university-scope";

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

// Stale-While-Revalidate in-memory LRU cache for catalog structure (60s fresh, 10m stale).
const CACHE_FRESH_MS = 60_000;
const CACHE_STALE_MS = 10 * 60_000;
const CACHE_MAX = 200;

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

function facultyShortName(name: string): string {
  return name.replace(/^Facult[ée] de M[ée]decine\s*(—\s*|d'|de\s+)/i, "").trim() || name;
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
// GET /api/packs — Ready-made Externat (Y1–Y6) & Résidanat (National + Faculty) catalog
// ---------------------------------------------------------------------------

interface CatalogPackBase {
  packKey: string;
  kind: "externat" | "residanat";
  yearLabel: string;
  yearNumber: number | null;
  facultyId: string | null;
  facultySlug: string | null;
  facultyName: string | null;
  shortFacultyName: string | null;
  totalQuestions: number;
  byType: { QCS: number; QCM: number; QROC: number };
  moduleCount: number;
  minExamYear: number | null;
  maxExamYear: number | null;
  examYearCount: number;
}

const listCatalogCache = createSwrCache<CatalogPackBase[]>();

async function loadPacksCatalogBase(viewerUniversityId: string | null): Promise<CatalogPackBase[]> {
  const univClause = viewerUniversityId
    ? Prisma.sql`(q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)`
    : Prisma.sql`q.university_id IS NULL`;

  // Single-pass GROUPING SETS query: computes per-(year_label, faculty) AND per-year_label
  // distinct module counts, exam-year ranges, and type breakdowns in 1 round-trip.
  const rows = await prisma.$queryRaw<
    {
      grp: number;
      year_label: string;
      faculty_id: string | null;
      faculty_slug: string | null;
      faculty_name: string | null;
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
    SELECT
      GROUPING(f.id) AS grp,
      y.label AS year_label,
      f.id::text AS faculty_id,
      f.slug AS faculty_slug,
      f.name AS faculty_name,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE q.type = 'QCS')::int AS qcs,
      COUNT(*) FILTER (WHERE q.type = 'QCM')::int AS qcm,
      COUNT(*) FILTER (WHERE q.type = 'QROC')::int AS qroc,
      COUNT(DISTINCT NULLIF(btrim(q.category), ''))::int AS module_count,
      MIN(q.exam_year)::int AS min_exam_year,
      MAX(q.exam_year)::int AS max_exam_year,
      COUNT(DISTINCT q.exam_year)::int AS exam_year_count
    FROM questions q
    INNER JOIN units u ON u.id = q.unit_id
    INNER JOIN modules m ON m.id = u.module_id
    INNER JOIN years y ON y.id = m.year_id
    INNER JOIN faculties f ON f.id = y.faculty_id
    WHERE q.status = 'approved'
      AND f.rollout_status IN ('beta', 'live')
      AND ${univClause}
    GROUP BY GROUPING SETS (
      (y.label),
      (y.label, f.id, f.slug, f.name)
    )
  `);

  const byYearRollup = new Map<string, (typeof rows)[number]>();
  const residanatByFaculty: (typeof rows)[number][] = [];

  for (const r of rows) {
    if (Number(r.grp) === 1) {
      byYearRollup.set(r.year_label, r);
    } else if (r.year_label === "Résidanat" && r.faculty_slug && r.faculty_slug !== "medicine" && r.total > 0) {
      residanatByFaculty.push(r);
    }
  }

  residanatByFaculty.sort((a, b) => b.total - a.total || (a.faculty_name ?? "").localeCompare(b.faculty_name ?? ""));

  const packs: CatalogPackBase[] = [];

  // 1. Externat Y1–Y6 packs
  for (const def of EXTERNAT_PACKS) {
    const r = byYearRollup.get(def.yearLabel);
    packs.push({
      packKey: def.packKey,
      kind: "externat",
      yearLabel: def.yearLabel,
      yearNumber: def.yearNumber,
      facultyId: null,
      facultySlug: null,
      facultyName: null,
      shortFacultyName: null,
      totalQuestions: r?.total ?? 0,
      byType: { QCS: r?.qcs ?? 0, QCM: r?.qcm ?? 0, QROC: r?.qroc ?? 0 },
      moduleCount: r?.module_count ?? 0,
      minExamYear: r?.min_exam_year ?? null,
      maxExamYear: r?.max_exam_year ?? null,
      examYearCount: r?.exam_year_count ?? 0,
    });
  }

  // 2. Résidanat National pack
  const resNat = byYearRollup.get("Résidanat");
  if (resNat && resNat.total > 0) {
    packs.push({
      packKey: "residanat-national",
      kind: "residanat",
      yearLabel: "Résidanat",
      yearNumber: null,
      facultyId: null,
      facultySlug: null,
      facultyName: null,
      shortFacultyName: null,
      totalQuestions: resNat.total,
      byType: { QCS: resNat.qcs, QCM: resNat.qcm, QROC: resNat.qroc },
      moduleCount: resNat.module_count,
      minExamYear: resNat.min_exam_year,
      maxExamYear: resNat.max_exam_year,
      examYearCount: resNat.exam_year_count,
    });
  }

  // 3. Per-faculty Résidanat packs
  for (const rf of residanatByFaculty) {
    packs.push({
      packKey: `residanat-${rf.faculty_slug}`,
      kind: "residanat",
      yearLabel: "Résidanat",
      yearNumber: null,
      facultyId: rf.faculty_id,
      facultySlug: rf.faculty_slug,
      facultyName: rf.faculty_name,
      shortFacultyName: rf.faculty_name ? facultyShortName(rf.faculty_name) : null,
      totalQuestions: rf.total,
      byType: { QCS: rf.qcs, QCM: rf.qcm, QROC: rf.qroc },
      moduleCount: rf.module_count,
      minExamYear: rf.min_exam_year,
      maxExamYear: rf.max_exam_year,
      examYearCount: rf.exam_year_count,
    });
  }

  return packs;
}

async function listPacks(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth?.userId;
    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);
    const cacheKey = viewerUniversityId ?? "__global__";

    let catalog: CatalogPackBase[];
    const cached = listCatalogCache.get(cacheKey);
    if (cached) {
      catalog = cached.value;
      if (cached.isStale) {
        listCatalogCache.refreshInBackground(cacheKey, () => loadPacksCatalogBase(viewerUniversityId));
      }
    } else {
      catalog = await loadPacksCatalogBase(viewerUniversityId);
      listCatalogCache.set(cacheKey, catalog);
    }

    // Attach personal progress in 1 sequential SQL query when authenticated.
    const progressByKey = new Map<string, { resolved: number; gradable: number; correct: number }>();
    if (userId) {
      const univClause = viewerUniversityId
        ? Prisma.sql`(q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)`
        : Prisma.sql`q.university_id IS NULL`;

      const progRows = await prisma.$queryRaw<
        {
          grp: number;
          year_label: string;
          faculty_slug: string | null;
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
          GROUPING(f.slug) AS grp,
          y.label AS year_label,
          f.slug AS faculty_slug,
          COUNT(*)::int AS resolved,
          COUNT(*) FILTER (WHERE q.type IN ('QCS', 'QCM') AND l.is_correct IS NOT NULL)::int AS gradable,
          COUNT(*) FILTER (WHERE q.type IN ('QCS', 'QCM') AND l.is_correct IS TRUE)::int AS correct
        FROM latest l
        INNER JOIN questions q ON q.id = l.question_id
        INNER JOIN units u ON u.id = q.unit_id
        INNER JOIN modules m ON m.id = u.module_id
        INNER JOIN years y ON y.id = m.year_id
        INNER JOIN faculties f ON f.id = y.faculty_id
        WHERE q.status = 'approved'
          AND f.rollout_status IN ('beta', 'live')
          AND ${univClause}
        GROUP BY GROUPING SETS (
          (y.label),
          (y.label, f.slug)
        )
      `);

      for (const r of progRows) {
        if (Number(r.grp) === 1) {
          const ext = EXTERNAT_PACKS.find((p) => p.yearLabel === r.year_label);
          if (ext) progressByKey.set(ext.packKey, { resolved: r.resolved, gradable: r.gradable, correct: r.correct });
          if (r.year_label === "Résidanat") {
            progressByKey.set("residanat-national", { resolved: r.resolved, gradable: r.gradable, correct: r.correct });
          }
        } else if (r.year_label === "Résidanat" && r.faculty_slug) {
          progressByKey.set(`residanat-${r.faculty_slug}`, {
            resolved: r.resolved,
            gradable: r.gradable,
            correct: r.correct,
          });
        }
      }
    }

    const packs = catalog.map((base) => {
      const p = progressByKey.get(base.packKey);
      return {
        ...base,
        progress: buildProgress(base.totalQuestions, p?.resolved ?? 0, p?.gradable ?? 0, p?.correct ?? 0),
      };
    });

    res.status(200).json({ packs });
  } catch (err) {
    next(err);
  }
}

router.get("/", optionalAuth, listPacks);

// ---------------------------------------------------------------------------
// GET /api/packs/:packKey — Single Pack drill-down (modules -> cours + live filters + progress)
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

const packDetailQuerySchema = z.object({
  types: typeArrayParam,
  sittingFaculties: stringArrayParam,
  examYears: yearArrayParam,
  periods: stringArrayParam,
});

interface PackScopeResolved {
  packKey: string;
  kind: "externat" | "residanat";
  yearLabel: string;
  yearNumber: number | null;
  facultyId: string | null;
  facultySlug: string | null;
  facultyName: string | null;
  shortFacultyName: string | null;
}

async function resolvePackScope(packKey: string): Promise<PackScopeResolved> {
  const ext = EXTERNAT_PACKS.find((p) => p.packKey === packKey);
  if (ext) {
    return {
      packKey: ext.packKey,
      kind: "externat",
      yearLabel: ext.yearLabel,
      yearNumber: ext.yearNumber,
      facultyId: null,
      facultySlug: null,
      facultyName: null,
      shortFacultyName: null,
    };
  }
  if (packKey === "residanat-national") {
    return {
      packKey: "residanat-national",
      kind: "residanat",
      yearLabel: "Résidanat",
      yearNumber: null,
      facultyId: null,
      facultySlug: null,
      facultyName: null,
      shortFacultyName: null,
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
          yearLabel: "Résidanat",
          yearNumber: null,
          facultyId: fac.id,
          facultySlug: fac.slug,
          facultyName: fac.name,
          shortFacultyName: facultyShortName(fac.name),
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
    cours: Array<{ subcategory: string; total: number }>;
  }>;
}

const packDetailCache = createSwrCache<PackDetailCatalogBase>();

function buildSittingFacSql(sittingFaculties: string[] | undefined): Prisma.Sql | null {
  if (!sittingFaculties || sittingFaculties.length === 0) return null;
  return Prisma.sql`(${Prisma.join(
    sittingFaculties.map((fac) =>
      fac === UNSPECIFIED_SITTING_FACULTY
        ? Prisma.sql`(sitting_label IS NULL OR btrim(sitting_label) = '' OR sitting_label = 'Externat' OR sitting_label LIKE 'Externat %' OR sitting_label = 'Résidanat' OR sitting_label LIKE 'Résidanat %')`
        : Prisma.sql`(sitting_label = ${fac} OR sitting_label LIKE ${`${fac} %`})`
    ),
    " OR "
  )})`;
}

async function loadPackDetailBase(
  scope: PackScopeResolved,
  query: z.infer<typeof packDetailQuerySchema>,
  viewerUniversityId: string | null
): Promise<PackDetailCatalogBase> {
  const baseClauses: Prisma.Sql[] = [
    Prisma.sql`q.status = 'approved'`,
    Prisma.sql`f.rollout_status IN ('beta', 'live')`,
    viewerUniversityId
      ? Prisma.sql`(q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)`
      : Prisma.sql`q.university_id IS NULL`,
    Prisma.sql`y.label = ${scope.yearLabel}`,
  ];
  if (scope.facultyId) baseClauses.push(Prisma.sql`f.id = ${scope.facultyId}::uuid`);

  const typeClause =
    query.types && query.types.length > 0 ? Prisma.sql`type = ANY(${query.types}::text[])` : null;
  const sittingFacClause = buildSittingFacSql(query.sittingFaculties);
  const examYearClause =
    query.examYears && query.examYears.length > 0
      ? Prisma.sql`exam_year = ANY(${query.examYears}::int[])`
      : null;
  const periodClause =
    query.periods && query.periods.length > 0 ? Prisma.sql`period = ANY(${query.periods}::text[])` : null;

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
  ];

  if (scope.kind === "externat") {
    branches.push(
      Prisma.sql`SELECT 'sitting_faculty'::text AS kind, sitting_label AS k1, NULL::text AS k2, NULL::int AS y, COUNT(*)::int AS cnt FROM base WHERE ${filterWhere({ skipSittingFaculty: true })} GROUP BY sitting_label`
    );
  } else {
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
  const modMap = new Map<string, { total: number; cours: Map<string, number> }>();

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
          entry = { total: 0, cours: new Map() };
          modMap.set(cat, entry);
        }
        entry.total += count;
        entry.cours.set(sub, (entry.cours.get(sub) ?? 0) + count);
        break;
      }
    }
  }

  byType.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  const bySittingFaculty = [...sittingFacMap.entries()]
    .map(([faculty, count]) => ({ faculty, count }))
    .sort((a, b) => b.count - a.count || a.faculty.localeCompare(b.faculty));
  if (scope.kind === "externat" && unspecifiedCount > 0) {
    bySittingFaculty.push({ faculty: UNSPECIFIED_SITTING_FACULTY, count: unspecifiedCount });
  }
  byPeriod.sort((a, b) => b.count - a.count || a.period.localeCompare(b.period));
  byExamYear.sort((a, b) => b.examYear - a.examYear);

  const modules = [...modMap.entries()]
    .map(([category, info]) => ({
      category,
      total: info.total,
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
    const userId = req.auth?.userId;
    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);

    const cacheKey = JSON.stringify([
      scope.packKey,
      viewerUniversityId ?? null,
      query.types ? [...query.types].sort() : null,
      query.sittingFaculties ? [...query.sittingFaculties].sort() : null,
      query.examYears ? [...query.examYears].sort((a, b) => a - b) : null,
      query.periods ? [...query.periods].sort() : null,
    ]);

    let detailBase: PackDetailCatalogBase;
    const cached = packDetailCache.get(cacheKey);
    if (cached) {
      detailBase = cached.value;
      if (cached.isStale) {
        packDetailCache.refreshInBackground(cacheKey, () =>
          loadPackDetailBase(scope, query, viewerUniversityId)
        );
      }
    } else {
      detailBase = await loadPackDetailBase(scope, query, viewerUniversityId);
      packDetailCache.set(cacheKey, detailBase);
    }

    // Roll up user progress across pack, modules, and cours in 1 fast query scanning only user attempts.
    let packResolved = 0;
    let packGradable = 0;
    let packCorrect = 0;
    const modProg = new Map<string, { resolved: number; gradable: number; correct: number }>();
    const coursProg = new Map<string, { resolved: number; gradable: number; correct: number }>();

    if (userId && detailBase.totalQuestions > 0) {
      const clauses: Prisma.Sql[] = [
        Prisma.sql`q.status = 'approved'`,
        Prisma.sql`f.rollout_status IN ('beta', 'live')`,
        viewerUniversityId
          ? Prisma.sql`(q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)`
          : Prisma.sql`q.university_id IS NULL`,
        Prisma.sql`y.label = ${scope.yearLabel}`,
      ];
      if (scope.facultyId) clauses.push(Prisma.sql`f.id = ${scope.facultyId}::uuid`);
      if (query.types && query.types.length > 0) clauses.push(Prisma.sql`q.type = ANY(${query.types}::text[])`);
      if (query.examYears && query.examYears.length > 0) {
        clauses.push(Prisma.sql`q.exam_year = ANY(${query.examYears}::int[])`);
      }
      if (query.periods && query.periods.length > 0) {
        clauses.push(Prisma.sql`q.period = ANY(${query.periods}::text[])`);
      }
      if (query.sittingFaculties && query.sittingFaculties.length > 0) {
        clauses.push(
          Prisma.sql`(${Prisma.join(
            query.sittingFaculties.map((fac) =>
              fac === UNSPECIFIED_SITTING_FACULTY
                ? Prisma.sql`(q.sitting_label IS NULL OR btrim(q.sitting_label) = '' OR q.sitting_label = 'Externat' OR q.sitting_label LIKE 'Externat %' OR q.sitting_label = 'Résidanat' OR q.sitting_label LIKE 'Résidanat %')`
                : Prisma.sql`(q.sitting_label = ${fac} OR q.sitting_label LIKE ${`${fac} %`})`
            ),
            " OR "
          )})`
        );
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

    res.status(200).json({
      pack: {
        ...scope,
        totalQuestions: detailBase.totalQuestions,
        progress: buildProgress(detailBase.totalQuestions, packResolved, packGradable, packCorrect),
        byType: detailBase.byType,
        bySittingFaculty: detailBase.bySittingFaculty,
        byPeriod: detailBase.byPeriod,
        byExamYear: detailBase.byExamYear,
        modules,
      },
    });
  } catch (err) {
    next(err);
  }
}

router.get("/:packKey", optionalAuth, validateQuery(packDetailQuerySchema), getPackDetail);

export default router;
