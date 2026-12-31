import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { validateParams, validateQuery } from "../middleware/validate";
import { uuidParam } from "../lib/common-schemas";
import { optionalAuth } from "../middleware/auth";
import { resolveViewerUniversityId, universityScopeFilter } from "../lib/university-scope";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { getOrLoadCached, getOrLoadCachedSWR } from "../lib/response-cache";

const CURRICULUM_CACHE_TTL_MS = 15 * 60 * 1000;
const CURRICULUM_STALE_TTL_MS = 60 * 60 * 1000;
const CURRICULUM_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=300";

// docs/hamame_api_contract.md — "Curriculum" section. Faculty → Year → Module → Unit →
// Lesson, per FR-9/FR-10. Left public (no requireAuth) so guests can browse per the
// Guest role description in the PRD (Section 6) — revisit if that assumption is wrong.
const router = Router();

// Faculties with this status are never visible here. No admin auth exists yet (see
// src/middleware/auth.ts), so there is currently no way to lift this — revisit once
// an admin role check exists.
const VISIBLE_ROLLOUT_STATUSES = ["beta", "live"] as const;

function isVisibleFacultyStatus(rolloutStatus: string): boolean {
  return (VISIBLE_ROLLOUT_STATUSES as readonly string[]).includes(rolloutStatus);
}

const FACULTY_NOT_FOUND = () =>
  new ApiError(404, "FACULTY_NOT_FOUND", "No faculty exists with this id.");

// GET /api/faculties — rollout_status + optional selectable filter.
const listFacultiesQuerySchema = z.object({
  rolloutStatus: z.enum(["planned", "beta", "live"]).optional(),
  selectable: z.enum(["true", "false"]).optional(),
});

async function listFaculties(req: Request, res: Response, next: NextFunction) {
  try {
    const { rolloutStatus, selectable } = req.query as unknown as z.infer<typeof listFacultiesQuerySchema>;

    // Intersecting with VISIBLE_ROLLOUT_STATUSES means a request for rolloutStatus=planned
    // resolves to an empty `in` list (i.e. no results) rather than leaking planned faculties.
    const statusesToReturn: readonly string[] = rolloutStatus
      ? VISIBLE_ROLLOUT_STATUSES.filter((s) => s === rolloutStatus)
      : VISIBLE_ROLLOUT_STATUSES;

    const cacheKey = `curriculum:faculties:${rolloutStatus ?? "all"}:${selectable ?? "all"}`;
    const faculties = await getOrLoadCachedSWR(
      cacheKey,
      CURRICULUM_CACHE_TTL_MS,
      CURRICULUM_STALE_TTL_MS,
      () =>
        prisma.faculty.findMany({
          where: {
            rolloutStatus: { in: [...statusesToReturn] },
            ...(selectable === "true" ? { slug: { startsWith: "fac-" } } : {}),
          },
          orderBy: { name: "asc" },
        })
    );

    if (!req.headers?.authorization) {
      res.setHeader("Cache-Control", CURRICULUM_CACHE_CONTROL);
    }
    res.status(200).json({ faculties });
  } catch (err) {
    next(err);
  }
}

router.get("/faculties", validateQuery(listFacultiesQuerySchema), listFaculties);

// GET /api/faculties/:id/years
async function listYearsForFaculty(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;

    const payload = await getOrLoadCachedSWR(
      `curriculum:faculty-years:${id}`,
      CURRICULUM_CACHE_TTL_MS,
      CURRICULUM_STALE_TTL_MS,
      async () => {
        // Non-existent and hidden ('planned') faculties both resolve to the same 404 here,
        // so a single query covering both cases is enough — no need to distinguish them.
        const faculty = await prisma.faculty.findFirst({
          where: { id, rolloutStatus: { in: [...VISIBLE_ROLLOUT_STATUSES] } },
          select: { id: true, name: true },
        });
        if (!faculty) {
          throw FACULTY_NOT_FOUND();
        }

        const years = await prisma.year.findMany({
          where: { facultyId: id },
          orderBy: { orderIndex: "asc" },
        });

        const moduleCounts = await prisma.module.groupBy({
          by: ["yearId"],
          where: { year: { facultyId: id } },
          _count: { _all: true },
        });
        const countByYearId = new Map(moduleCounts.map((row) => [row.yearId, row._count._all]));
        const yearsWithCounts = years.map((year) => ({
          ...year,
          moduleCount: countByYearId.get(year.id) ?? 0,
        }));

        return {
          context: { faculty: { id: faculty.id, name: faculty.name } },
          years: yearsWithCounts,
        };
      }
    );

    if (!req.headers?.authorization) {
      res.setHeader("Cache-Control", CURRICULUM_CACHE_CONTROL);
    }
    res.status(200).json(payload);
  } catch (err) {
    next(err);
  }
}

router.get("/faculties/:id/years", validateParams(uuidParam("id")), listYearsForFaculty);

export async function warmCurriculumCache(): Promise<void> {
  await Promise.all([
    getOrLoadCachedSWR(
      "curriculum:faculties:all:all",
      CURRICULUM_CACHE_TTL_MS,
      CURRICULUM_STALE_TTL_MS,
      () =>
        prisma.faculty.findMany({
          where: { rolloutStatus: { in: [...VISIBLE_ROLLOUT_STATUSES] } },
          orderBy: { name: "asc" },
        })
    ),
    getOrLoadCachedSWR(
      "curriculum:faculties:all:true",
      CURRICULUM_CACHE_TTL_MS,
      CURRICULUM_STALE_TTL_MS,
      () =>
        prisma.faculty.findMany({
          where: {
            rolloutStatus: { in: [...VISIBLE_ROLLOUT_STATUSES] },
            slug: { startsWith: "fac-" },
          },
          orderBy: { name: "asc" },
        })
    ),
  ]);
}

// GET /api/years/:id/modules
async function listModulesForYear(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;

    const payload = await getOrLoadCachedSWR(
      `curriculum:year-modules:${id}`,
      CURRICULUM_CACHE_TTL_MS,
      CURRICULUM_STALE_TTL_MS,
      async () => {
        const year = await prisma.year.findUnique({
          where: { id },
          select: {
            id: true,
            label: true,
            faculty: { select: { id: true, name: true, rolloutStatus: true } },
          },
        });
        if (!year) {
          throw new ApiError(404, "YEAR_NOT_FOUND", "No year exists with this id.");
        }
        if (!isVisibleFacultyStatus(year.faculty.rolloutStatus)) {
          throw FACULTY_NOT_FOUND();
        }

        const modules = await prisma.module.findMany({
          where: { yearId: id },
          orderBy: { orderIndex: "asc" },
          include: { _count: { select: { units: true } } },
        });

        const publishedLessons = await prisma.lesson.findMany({
          where: { currentVersionId: { not: null }, unit: { module: { yearId: id } } },
          select: { unit: { select: { moduleId: true } } },
        });
        const lessonCountByModule = new Map<string, number>();
        for (const row of publishedLessons) {
          const mid = row.unit.moduleId;
          lessonCountByModule.set(mid, (lessonCountByModule.get(mid) ?? 0) + 1);
        }

        return {
          context: {
            faculty: { id: year.faculty.id, name: year.faculty.name },
            year: { id: year.id, label: year.label },
          },
          modules: modules.map((m) => ({
            ...m,
            _count: {
              units: m._count.units,
              lessons: lessonCountByModule.get(m.id) ?? 0,
            },
          })),
        };
      }
    );

    res.setHeader("Cache-Control", CURRICULUM_CACHE_CONTROL);
    res.status(200).json(payload);
  } catch (err) {
    next(err);
  }
}

router.get("/years/:id/modules", validateParams(uuidParam("id")), listModulesForYear);

// GET /api/modules/:id/units
async function listUnitsForModule(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;

    const payload = await getOrLoadCached(
      `curriculum:module-units:${id}`,
      CURRICULUM_CACHE_TTL_MS,
      async () => {
        const courseModule = await prisma.module.findUnique({
          where: { id },
          select: {
            id: true,
            name: true,
            year: {
              select: {
                id: true,
                label: true,
                faculty: { select: { id: true, name: true, rolloutStatus: true } },
              },
            },
          },
        });
        if (!courseModule) {
          throw new ApiError(404, "MODULE_NOT_FOUND", "No module exists with this id.");
        }
        if (!isVisibleFacultyStatus(courseModule.year.faculty.rolloutStatus)) {
          throw FACULTY_NOT_FOUND();
        }

        const units = await prisma.unit.findMany({
          where: { moduleId: id },
          orderBy: { orderIndex: "asc" },
          include: {
            _count: {
              select: {
                lessons: { where: { currentVersionId: { not: null } } },
                questions: { where: { status: "approved" } },
              },
            },
          },
        });

        return {
          context: {
            faculty: { id: courseModule.year.faculty.id, name: courseModule.year.faculty.name },
            year: { id: courseModule.year.id, label: courseModule.year.label },
            module: { id: courseModule.id, name: courseModule.name },
          },
          units,
        };
      }
    );

    res.setHeader("Cache-Control", CURRICULUM_CACHE_CONTROL);
    res.status(200).json(payload);
  } catch (err) {
    next(err);
  }
}

router.get("/modules/:id/units", validateParams(uuidParam("id")), listUnitsForModule);

// GET /api/units/:id/lessons — summary only (id, title, contentTier); full body lives
// behind GET /api/lessons/:id.
async function listLessonsForUnit(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;

    const unit = await prisma.unit.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        module: {
          select: {
            id: true,
            name: true,
            year: {
              select: {
                id: true,
                label: true,
                faculty: { select: { id: true, name: true, rolloutStatus: true } },
              },
            },
          },
        },
      },
    });
    if (!unit) {
      throw new ApiError(404, "UNIT_NOT_FOUND", "No unit exists with this id.");
    }
    if (!isVisibleFacultyStatus(unit.module.year.faculty.rolloutStatus)) {
      throw FACULTY_NOT_FOUND();
    }

    // FR-10a university gate, ANDed with the faculty gate checked above. Applied
    // unconditionally: this route is public, and an anonymous caller (or a student with no
    // university set) resolves to null, meaning global lessons only.
    const viewerUniversityId = await resolveViewerUniversityId(prisma, req.auth?.userId);

    // BR-2 for lessons: only rows with a published (approved) version are
    // visible to students — a draft/pending lesson must not appear as a
    // phantom row (its detail 404s on null currentVersionId). currentVersionId
    // is set exclusively by the approve handler, so non-null ⟺ published.
    const lessons = await prisma.lesson.findMany({
      where: { unitId: id, currentVersionId: { not: null }, AND: [universityScopeFilter(viewerUniversityId)] },
      select: { id: true, title: true, contentTier: true },
    });

    res.status(200).json({
      context: {
        faculty: { id: unit.module.year.faculty.id, name: unit.module.year.faculty.name },
        year: { id: unit.module.year.id, label: unit.module.year.label },
        module: { id: unit.module.id, name: unit.module.name },
        unit: { id: unit.id, name: unit.name },
      },
      lessons,
    });
  } catch (err) {
    next(err);
  }
}

// optionalAuth so a signed-in student's university can be read for the FR-10a gate; the
// route itself stays public for guests.
router.get("/units/:id/lessons", optionalAuth, validateParams(uuidParam("id")), listLessonsForUnit);

// GET /api/lessons/:id — current approved version only, for students.
async function getLessonDetail(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;

    // findFirst, not findUnique, so the FR-10a scope predicate can be ANDed onto the id
    // lookup: a lesson scoped to another university 404s here, staying indistinguishable
    // from a missing one — the same rule already applied to hidden faculties below.
    const viewerUniversityId = await resolveViewerUniversityId(prisma, req.auth?.userId);

    const lesson = await prisma.lesson.findFirst({
      where: { id, AND: [universityScopeFilter(viewerUniversityId)] },
      include: {
        unit: {
          select: {
            id: true,
            name: true,
            module: {
              select: {
                id: true,
                name: true,
                year: {
                  select: {
                    id: true,
                    label: true,
                    faculty: { select: { id: true, name: true, rolloutStatus: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!lesson) {
      throw new ApiError(404, "LESSON_NOT_FOUND", "No lesson exists with this id.");
    }
    if (!isVisibleFacultyStatus(lesson.unit.module.year.faculty.rolloutStatus)) {
      throw FACULTY_NOT_FOUND();
    }
    if (!lesson.currentVersionId) {
      throw new ApiError(404, "LESSON_NOT_PUBLISHED", "This lesson has no published version yet.");
    }

    const currentVersion = await prisma.lessonVersion.findUnique({
      where: { id: lesson.currentVersionId },
    });
    if (!currentVersion) {
      // Data-integrity edge case: currentVersionId points at a row that no longer
      // exists. Still a 404 to the client, not a broken/empty response.
      throw new ApiError(404, "LESSON_NOT_PUBLISHED", "This lesson has no published version yet.");
    }

    // Progress tracking, FR-22 — only when a valid token happens to be present (this
    // endpoint stays public/unauthenticated otherwise; anonymous browsing must keep
    // working exactly as before). "Viewed the lesson" == "completed" is a deliberate
    // simplification for now, not partial-reading tracking. Keyed on the
    // @@unique([userId, lessonId]) constraint so concurrent views can't race into
    // duplicate Progress rows.
    if (req.auth?.userId) {
      await prisma.progress.upsert({
        where: {
          userId_lessonId: {
            userId: req.auth.userId,
            lessonId: lesson.id,
          },
        },
        create: {
          userId: req.auth.userId,
          lessonId: lesson.id,
          percentage: 100,
          lastStudiedAt: new Date(),
        },
        update: {
          percentage: 100,
          lastStudiedAt: new Date(),
        },
      });
    }

    res.status(200).json({
      id: lesson.id,
      unitId: lesson.unitId,
      title: lesson.title,
      context: {
        faculty: { id: lesson.unit.module.year.faculty.id, name: lesson.unit.module.year.faculty.name },
        year: { id: lesson.unit.module.year.id, label: lesson.unit.module.year.label },
        module: { id: lesson.unit.module.id, name: lesson.unit.module.name },
        unit: { id: lesson.unit.id, name: lesson.unit.name },
      },
      contentTier: lesson.contentTier,
      createdAt: lesson.createdAt,
      currentVersion: {
        id: currentVersion.id,
        versionNumber: currentVersion.versionNumber,
        status: currentVersion.status,
        bodyRichtext: currentVersion.bodyRichtext,
        reviewedAt: currentVersion.reviewedAt,
        createdAt: currentVersion.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
}

router.get("/lessons/:id", optionalAuth, validateParams(uuidParam("id")), getLessonDetail);

export default router;
