import { NextFunction, Request, Response, Router } from "express";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { jsonObject, paginationQuery } from "../lib/common-schemas";
import { extractRichtextText } from "../lib/flashcard-from-question";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";

// Must stay in sync with web/src/lib/nav.ts and web/src/app/authoring/page.tsx.
const requireAuthoringRole = requireRole(
  "instructor",
  "content_author",
  "academic_reviewer",
  "admin",
  "super_admin"
);

// Content lifecycle shared by Question.status and LessonVersion.status (BR-2 mandatory
// validation gate): 'draft' -> 'pending_review' -> 'approved' | 'rejected'. 'rejected'
// content is edited back to 'draft' via PUT /:type/:id below, then resubmitted through
// the submit route ('draft' and 'rejected' are both submittable), closing the edit-and-
// resubmit loop that was designed into the lifecycle.
const SUBMITTABLE_STATUSES = ["draft", "rejected"] as const;
const EDITABLE_STATUSES = SUBMITTABLE_STATUSES;
const STATUS_VALUES = ["draft", "pending_review", "approved", "rejected"] as const;
const ADMIN_ROLES = ["admin", "super_admin"] as const;

function zeroedStatusCounts(): Record<(typeof STATUS_VALUES)[number], number> {
  return { draft: 0, pending_review: 0, approved: 0, rejected: 0 };
}

// POST /api/authoring/lessons — draft a lesson version, FR-48. Mirrors
// lessons/lesson_versions in prisma/schema.prisma.
export const draftLessonSchema = z.object({
  unitId: z.string().uuid(),
  title: z.string().min(1),
  contentTier: z.enum(["official", "hamame_plus"]),
  bodyRichtext: jsonObject,
  // FR-10a: omit (or send null) for global content visible to every faculty-matched
  // student, or name a university to scope it to that university only.
  universityId: z.string().uuid().nullable().optional(),
  // Admin-only direct publish shortcut (honored on POST creation only).
  publishNow: z.boolean().optional(),
});

// POST /api/authoring/questions — draft a question, FR-48. Mirrors questions/
// question_options/clinical_case_parts in prisma/schema.prisma.
export const draftQuestionSchema = z
  .object({
    unitId: z.string().uuid(),
    type: z.enum(["QCM", "QCS", "QROC", "CLINICAL_CASE"]),
    source: z.enum(["official_exam", "hamame_authored", "ai_generated"]),
    difficulty: z.string().trim().max(40).nullable().optional(),
    examYear: z.number().int().min(1990).max(2035).nullable().optional(),
    sittingLabel: z.string().trim().max(80).nullable().optional(),
    period: z.string().trim().max(80).nullable().optional(),
    publishNow: z.boolean().optional(),
    bodyRichtext: jsonObject,
    explanationRichtext: jsonObject,
    modelAnswer: z.string().trim().max(4000).nullable().optional(),
    options: z
      .array(
        z.object({
          bodyText: z.string().min(1),
          isCorrect: z.boolean(),
          orderIndex: z.number().int().min(0),
        })
      )
      .optional(),
    clinicalCaseParts: z
      .array(
        z.object({
          partOrder: z.number().int().min(0),
          promptText: z.string().min(1),
          expectedAnswerText: z.string().optional(),
        })
      )
      .optional(),
    // FR-10a — see draftLessonSchema above. Annales are the canonical per-university
    // artifact, so this matters most here.
    universityId: z.string().uuid().nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.type === "QCM" || data.type === "QCS") {
      if (!data.options || data.options.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["options"],
          message: `${data.type} questions must have at least 2 options.`,
        });
        return;
      }

      data.options.forEach((opt, index) => {
        if (opt.bodyText.trim().length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["options", index, "bodyText"],
            message: "Option text cannot be empty.",
          });
        }
      });

      const correctCount = data.options.filter((opt) => opt.isCorrect).length;
      if (data.type === "QCM" && correctCount < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["options"],
          message: "QCM questions must have at least 1 correct option.",
        });
      }
      if (data.type === "QCS" && correctCount !== 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["options"],
          message: "QCS questions must have exactly 1 correct option.",
        });
      }
    }
  });

const submitParamsSchema = z.object({
  type: z.enum(["lesson", "question"]),
  id: z.string().uuid(),
});

const draftsQuerySchema = paginationQuery.extend({
  type: z.enum(["lesson", "question"]).optional(),
  status: z.enum(["draft", "pending_review", "approved", "rejected"]).optional(),
});

async function hasAdminRole(req: Request, db: PrismaClient): Promise<boolean> {
  const roles = req.auth?.roles;
  if (Array.isArray(roles)) {
    return roles.some((r) => (ADMIN_ROLES as readonly string[]).includes(r));
  }
  const userId = req.auth?.userId;
  if (!userId) return false;
  const row = await db.userRole.findFirst({
    where: {
      userId,
      role: { name: { in: [...ADMIN_ROLES] } },
    },
    select: { roleId: true },
  });
  return Boolean(row);
}

// Content visibility depends on this id resolving to a real university, so an unknown one
// must be rejected rather than stored — scoped-to-nothing content would be invisible to
// everyone with no obvious cause.
async function assertUniversityExists(db: PrismaClient, universityId: string | null | undefined): Promise<void> {
  if (!universityId) {
    return;
  }
  const university = await db.university.findUnique({ where: { id: universityId }, select: { id: true } });
  if (!university) {
    throw new ApiError(404, "UNIVERSITY_NOT_FOUND", "No university exists with this id.");
  }
}

export function createAuthoringHandlers(db: PrismaClient = prisma) {
  async function createLessonDraft(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.auth!.userId;
      const { unitId, title, contentTier, bodyRichtext, universityId, publishNow } = req.body as z.infer<
        typeof draftLessonSchema
      >;

      if (publishNow) {
        const isAdmin = await hasAdminRole(req, db);
        if (!isAdmin) {
          throw new ApiError(403, "FORBIDDEN", "Only admins can publish directly.");
        }
      }

      const unit = await db.unit.findUnique({ where: { id: unitId }, select: { id: true } });
      if (!unit) {
        throw new ApiError(404, "UNIT_NOT_FOUND", "No unit exists with this id.");
      }
      await assertUniversityExists(db, universityId);

      const now = new Date();
      const { lesson, version } = await db.$transaction(async (tx) => {
        const createdLesson = await tx.lesson.create({
          data: { unitId, title, contentTier, universityId: universityId ?? null },
        });
        const createdVersion = await tx.lessonVersion.create({
          data: {
            lessonId: createdLesson.id,
            versionNumber: 1,
            status: publishNow ? "approved" : "draft",
            authoredBy: userId,
            bodyRichtext: bodyRichtext as Prisma.InputJsonValue,
            ...(publishNow
              ? {
                  submittedAt: now,
                  reviewedBy: userId,
                  reviewedAt: now,
                }
              : {}),
          },
        });
        if (publishNow) {
          const publishedLesson = await tx.lesson.update({
            where: { id: createdLesson.id },
            data: { currentVersionId: createdVersion.id },
          });
          return { lesson: publishedLesson, version: createdVersion };
        }
        return { lesson: createdLesson, version: createdVersion };
      });

      res.status(201).json({ lesson, version });
    } catch (err) {
      next(err);
    }
  }

  async function createQuestionDraft(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.auth!.userId;
      const {
        unitId,
        type,
        source,
        difficulty,
        examYear,
        sittingLabel,
        period,
        publishNow,
        bodyRichtext,
        explanationRichtext,
        modelAnswer,
        options,
        clinicalCaseParts,
        universityId,
      } = req.body as z.infer<typeof draftQuestionSchema>;

      if (publishNow) {
        const isAdmin = await hasAdminRole(req, db);
        if (!isAdmin) {
          throw new ApiError(403, "FORBIDDEN", "Only admins can publish directly.");
        }
      }

      const unit = await db.unit.findUnique({
        where: { id: unitId },
        select: { id: true, name: true, module: { select: { name: true } } },
      });
      if (!unit) {
        throw new ApiError(404, "UNIT_NOT_FOUND", "No unit exists with this id.");
      }
      await assertUniversityExists(db, universityId);

      const now = new Date();
      const normalizedOptions =
        type === "QROC"
          ? undefined
          : options && options.length > 0
            ? { create: options }
            : undefined;

      const question = await db.question.create({
        data: {
          unitId,
          type,
          source,
          status: publishNow ? "approved" : "draft",
          category: unit.module.name,
          subcategory: unit.name,
          examYear: examYear ?? null,
          sittingLabel: sittingLabel || null,
          period: period || null,
          difficulty: difficulty || null,
          universityId: universityId ?? null,
          bodyRichtext: bodyRichtext as Prisma.InputJsonValue,
          explanationRichtext: explanationRichtext as Prisma.InputJsonValue,
          modelAnswer: modelAnswer?.trim() ? modelAnswer.trim() : null,
          authoredBy: userId,
          ...(publishNow
            ? {
                submittedAt: now,
                reviewedBy: userId,
                reviewedAt: now,
              }
            : {}),
          options: normalizedOptions,
          clinicalCaseParts:
            clinicalCaseParts && clinicalCaseParts.length > 0 ? { create: clinicalCaseParts } : undefined,
        },
        include: {
          options: { orderBy: { orderIndex: "asc" } },
          clinicalCaseParts: { orderBy: { partOrder: "asc" } },
        },
      });

      res.status(201).json({ question });
    } catch (err) {
      next(err);
    }
  }

  async function submitForReview(req: Request, res: Response, next: NextFunction) {
    try {
      const { type, id } = req.params as unknown as z.infer<typeof submitParamsSchema>;
      const userId = req.auth!.userId;

      if (type === "lesson") {
        const version = await db.lessonVersion.findUnique({ where: { id } });
        if (!version) {
          throw new ApiError(404, "LESSON_VERSION_NOT_FOUND", "No lesson version exists with this id.");
        }
        if (version.authoredBy !== userId) {
          throw new ApiError(403, "FORBIDDEN", "This lesson version does not belong to you.");
        }
        if (!(SUBMITTABLE_STATUSES as readonly string[]).includes(version.status)) {
          throw new ApiError(
            409,
            "INVALID_STATUS",
            `This lesson version cannot be submitted from status '${version.status}'.`
          );
        }

        const updated = await db.lessonVersion.update({
          where: { id },
          data: { status: "pending_review", submittedAt: new Date() },
        });
        return res.status(200).json({ version: updated });
      }

      const question = await db.question.findUnique({ where: { id } });
      if (!question) {
        throw new ApiError(404, "QUESTION_NOT_FOUND", "No question exists with this id.");
      }
      if (question.authoredBy !== userId) {
        throw new ApiError(403, "FORBIDDEN", "This question does not belong to you.");
      }
      if (!(SUBMITTABLE_STATUSES as readonly string[]).includes(question.status)) {
        throw new ApiError(409, "INVALID_STATUS", `This question cannot be submitted from status '${question.status}'.`);
      }

      const updated = await db.question.update({
        where: { id },
        data: { status: "pending_review", submittedAt: new Date() },
      });
      res.status(200).json({ question: updated });
    } catch (err) {
      next(err);
    }
  }

  async function editContent(req: Request, res: Response, next: NextFunction) {
    try {
      const { type, id } = req.params as unknown as z.infer<typeof submitParamsSchema>;
      const userId = req.auth!.userId;

      const bodySchema = type === "lesson" ? draftLessonSchema : draftQuestionSchema;
      const parsed = bodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")
        );
      }

      if (type === "lesson") {
        const version = await db.lessonVersion.findUnique({ where: { id } });
        if (!version) {
          throw new ApiError(404, "LESSON_VERSION_NOT_FOUND", "No lesson version exists with this id.");
        }
        if (version.authoredBy !== userId) {
          throw new ApiError(403, "FORBIDDEN", "This lesson version does not belong to you.");
        }
        if (!(EDITABLE_STATUSES as readonly string[]).includes(version.status)) {
          throw new ApiError(
            400,
            "INVALID_STATUS_FOR_EDIT",
            `This lesson version cannot be edited from status '${version.status}'.`
          );
        }

        const { unitId, title, contentTier, bodyRichtext, universityId } = parsed.data as z.infer<
          typeof draftLessonSchema
        >;
        const unit = await db.unit.findUnique({ where: { id: unitId }, select: { id: true } });
        if (!unit) {
          throw new ApiError(404, "UNIT_NOT_FOUND", "No unit exists with this id.");
        }
        await assertUniversityExists(db, universityId);

        const { lesson, version: updatedVersion } = await db.$transaction(async (tx) => {
          const updatedLesson = await tx.lesson.update({
            where: { id: version.lessonId },
            data: { unitId, title, contentTier, universityId: universityId ?? null },
          });
          const updatedLessonVersion = await tx.lessonVersion.update({
            where: { id },
            data: {
              bodyRichtext: bodyRichtext as Prisma.InputJsonValue,
              status: "draft",
              reviewComment: null,
              submittedAt: null,
            },
          });
          return { lesson: updatedLesson, version: updatedLessonVersion };
        });

        return res.status(200).json({ lesson, version: updatedVersion });
      }

      const question = await db.question.findUnique({ where: { id } });
      if (!question) {
        throw new ApiError(404, "QUESTION_NOT_FOUND", "No question exists with this id.");
      }
      if (question.authoredBy !== userId) {
        throw new ApiError(403, "FORBIDDEN", "This question does not belong to you.");
      }
      if (!(EDITABLE_STATUSES as readonly string[]).includes(question.status)) {
        throw new ApiError(
          400,
          "INVALID_STATUS_FOR_EDIT",
          `This question cannot be edited from status '${question.status}'.`
        );
      }

      const {
        unitId,
        type: questionType,
        source,
        difficulty,
        examYear,
        sittingLabel,
        period,
        bodyRichtext,
        explanationRichtext,
        modelAnswer,
        options,
        clinicalCaseParts,
        universityId,
      } = parsed.data as z.infer<typeof draftQuestionSchema>;

      const unit = await db.unit.findUnique({
        where: { id: unitId },
        select: { id: true, name: true, module: { select: { name: true } } },
      });
      if (!unit) {
        throw new ApiError(404, "UNIT_NOT_FOUND", "No unit exists with this id.");
      }
      await assertUniversityExists(db, universityId);

      const normalizedOptions =
        questionType === "QROC"
          ? { deleteMany: {} }
          : options && options.length > 0
            ? { deleteMany: {}, create: options }
            : { deleteMany: {} };

      const updatedQuestion = await db.question.update({
        where: { id },
        data: {
          unitId,
          type: questionType,
          source,
          status: "draft",
          reviewComment: null,
          submittedAt: null,
          category: unit.module.name,
          subcategory: unit.name,
          examYear: examYear ?? null,
          sittingLabel: sittingLabel || null,
          period: period || null,
          difficulty: difficulty || null,
          universityId: universityId ?? null,
          bodyRichtext: bodyRichtext as Prisma.InputJsonValue,
          explanationRichtext: explanationRichtext as Prisma.InputJsonValue,
          modelAnswer: modelAnswer?.trim() ? modelAnswer.trim() : null,
          options: normalizedOptions,
          clinicalCaseParts:
            clinicalCaseParts && clinicalCaseParts.length > 0
              ? { deleteMany: {}, create: clinicalCaseParts }
              : { deleteMany: {} },
        },
        include: {
          options: { orderBy: { orderIndex: "asc" } },
          clinicalCaseParts: { orderBy: { partOrder: "asc" } },
        },
      });

      res.status(200).json({ question: updatedQuestion });
    } catch (err) {
      next(err);
    }
  }

  async function getAuthoringItemDetail(req: Request, res: Response, next: NextFunction) {
    try {
      const { type, id } = req.params as unknown as z.infer<typeof submitParamsSchema>;
      const userId = req.auth!.userId;

      if (type === "question") {
        const question = await db.question.findUnique({
          where: { id },
          include: {
            options: { orderBy: { orderIndex: "asc" } },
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
                        facultyId: true,
                      },
                    },
                  },
                },
              },
            },
          },
        });
        if (!question) {
          throw new ApiError(404, "QUESTION_NOT_FOUND", "No question exists with this id.");
        }
        if (question.authoredBy !== userId && !(await hasAdminRole(req, db))) {
          throw new ApiError(403, "FORBIDDEN", "You do not have permission to view this question.");
        }

        return res.status(200).json({
          question: {
            id: question.id,
            unitId: question.unitId,
            type: question.type,
            source: question.source,
            status: question.status,
            difficulty: question.difficulty,
            examYear: question.examYear,
            sittingLabel: question.sittingLabel,
            period: question.period,
            universityId: question.universityId,
            bodyRichtext: question.bodyRichtext,
            explanationRichtext: question.explanationRichtext,
            modelAnswer: question.modelAnswer,
            reviewComment: question.reviewComment,
            options: question.options,
            hierarchy: {
              facultyId: question.unit.module.year.facultyId,
              yearId: question.unit.module.year.id,
              moduleId: question.unit.module.id,
              unitId: question.unit.id,
              unitName: question.unit.name,
              moduleName: question.unit.module.name,
            },
          },
        });
      }

      const version = await db.lessonVersion.findUnique({
        where: { id },
        include: {
          lesson: {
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
                          facultyId: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });
      if (!version) {
        throw new ApiError(404, "LESSON_VERSION_NOT_FOUND", "No lesson version exists with this id.");
      }
      if (version.authoredBy !== userId && !(await hasAdminRole(req, db))) {
        throw new ApiError(403, "FORBIDDEN", "You do not have permission to view this lesson version.");
      }

      const hierarchy = {
        facultyId: version.lesson.unit.module.year.facultyId,
        yearId: version.lesson.unit.module.year.id,
        moduleId: version.lesson.unit.module.id,
        unitId: version.lesson.unit.id,
        unitName: version.lesson.unit.name,
        moduleName: version.lesson.unit.module.name,
      };

      return res.status(200).json({
        lesson: {
          id: version.lesson.id,
          unitId: version.lesson.unitId,
          title: version.lesson.title,
          contentTier: version.lesson.contentTier,
          universityId: version.lesson.universityId,
          hierarchy,
        },
        version: {
          id: version.id,
          lessonId: version.lessonId,
          versionNumber: version.versionNumber,
          status: version.status,
          bodyRichtext: version.bodyRichtext,
          reviewComment: version.reviewComment,
          submittedAt: version.submittedAt,
          createdAt: version.createdAt,
        },
        hierarchy,
      });
    } catch (err) {
      next(err);
    }
  }

  async function getMyDrafts(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.auth!.userId;
      const { page, limit, type, status } = req.query as unknown as z.infer<typeof draftsQuerySchema>;
      const statusFilter = status ? [status] : [...SUBMITTABLE_STATUSES];

      function excerpt(value: unknown): string {
        return extractRichtextText(value).slice(0, 160);
      }

      const lessonRows =
        !type || type === "lesson"
          ? await db.lessonVersion.findMany({
              where: { authoredBy: userId, status: { in: statusFilter } },
              orderBy: { createdAt: "desc" },
              take: 200,
              select: {
                id: true,
                versionNumber: true,
                status: true,
                createdAt: true,
                submittedAt: true,
                reviewComment: true,
                lesson: { select: { title: true, unit: { select: { name: true, module: { select: { name: true } } } } } },
              },
            })
          : [];

      const questionRows =
        !type || type === "question"
          ? await db.question.findMany({
              where: { authoredBy: userId, status: { in: statusFilter } },
              orderBy: { createdAt: "desc" },
              take: 200,
              select: {
                id: true,
                type: true,
                status: true,
                createdAt: true,
                submittedAt: true,
                reviewComment: true,
                bodyRichtext: true,
                unit: { select: { name: true, module: { select: { name: true } } } },
              },
            })
          : [];

      const items: {
        id: string;
        type: "lesson" | "question";
        questionType?: string;
        title: string;
        unitName: string | null;
        moduleName: string | null;
        status: string;
        versionNumber: number | null;
        reviewComment: string | null;
        createdAt: Date;
        submittedAt: Date | null;
      }[] = [];

      for (const row of lessonRows) {
        items.push({
          id: row.id,
          type: "lesson",
          title: row.lesson.title,
          unitName: row.lesson.unit.name,
          moduleName: row.lesson.unit.module.name,
          status: row.status,
          versionNumber: row.versionNumber,
          reviewComment: row.status === "rejected" ? row.reviewComment : null,
          createdAt: row.createdAt,
          submittedAt: row.submittedAt,
        });
      }

      for (const row of questionRows) {
        items.push({
          id: row.id,
          type: "question",
          questionType: row.type,
          title: excerpt(row.bodyRichtext),
          unitName: row.unit.name,
          moduleName: row.unit.module.name,
          status: row.status,
          versionNumber: null,
          reviewComment: row.status === "rejected" ? row.reviewComment : null,
          createdAt: row.createdAt,
          submittedAt: row.submittedAt,
        });
      }

      items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const total = items.length;
      const paged = items.slice((page - 1) * limit, page * limit);

      res.status(200).json({ items: paged, pagination: { page, limit, total } });
    } catch (err) {
      next(err);
    }
  }

  async function getContributorStats(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.auth!.userId;

      const lessonGroups = await db.lessonVersion.groupBy({
        by: ["status"],
        where: { authoredBy: userId },
        _count: true,
      });
      const questionGroups = await db.question.groupBy({
        by: ["status"],
        where: { authoredBy: userId },
        _count: true,
      });

      const lessons = zeroedStatusCounts();
      for (const group of lessonGroups) {
        if (group.status in lessons) {
          lessons[group.status as (typeof STATUS_VALUES)[number]] = group._count;
        }
      }

      const questions = zeroedStatusCounts();
      for (const group of questionGroups) {
        if (group.status in questions) {
          questions[group.status as (typeof STATUS_VALUES)[number]] = group._count;
        }
      }

      res.status(200).json({ lessons, questions });
    } catch (err) {
      next(err);
    }
  }

  return {
    createLessonDraft,
    createQuestionDraft,
    submitForReview,
    editContent,
    getAuthoringItemDetail,
    getMyDrafts,
    getContributorStats,
  };
}

// docs/hamame_api_contract.md — "Content Authoring & Validation (Instructor/Reviewer)".
// Role enforcement (Instructor vs Academic Reviewer, PRD Section 6) is applied per-route
// below via requireRole, on top of requireAuth's identity check. GET /me/stats and
// GET /me/drafts are deliberately left to requireAuth only.
const router = Router();
router.use(requireAuth);

const handlers = createAuthoringHandlers(prisma);

router.post("/lessons", requireAuthoringRole, validateBody(draftLessonSchema), handlers.createLessonDraft);
router.post("/questions", requireAuthoringRole, validateBody(draftQuestionSchema), handlers.createQuestionDraft);
router.post("/:type/:id/submit", requireAuthoringRole, validateParams(submitParamsSchema), handlers.submitForReview);
router.put("/:type/:id", requireAuthoringRole, validateParams(submitParamsSchema), handlers.editContent);

// Static `/me/*` routes MUST stay mounted before `/:type/:id` so Express never shadows them.
router.get("/me/drafts", validateQuery(draftsQuerySchema), handlers.getMyDrafts);
router.get("/me/stats", handlers.getContributorStats);
router.get("/:type/:id", validateParams(submitParamsSchema), handlers.getAuthoringItemDetail);

export default router;
