import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { paginationQuery } from "../lib/common-schemas";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { invalidateResponseCache } from "../lib/response-cache";
import { createNotificationBestEffort } from "./notifications.routes";

// docs/hamame_api_contract.md — "Content Authoring & Validation (Instructor/Reviewer)".
// These act on the Academic Reviewer's queue (PRD Section 6, BR-2). Every route below
// requires requireAuth (identity) AND requireRole('academic_reviewer', 'admin', 'super_admin') (role).
const router = Router();

router.use(requireAuth);

const requireReviewerOrAdmin = requireRole("academic_reviewer", "admin", "super_admin");
const requireAdmin = requireRole("admin", "super_admin");

const SNIPPET_MAX_LENGTH = 160;

function truncate(text: string): string {
  return text.length > SNIPPET_MAX_LENGTH ? `${text.slice(0, SNIPPET_MAX_LENGTH)}…` : text;
}

// bodyRichtext / explanationRichtext shapes vary by content ("{ text }" for questions,
// "{ blocks: [...] }" for lessons per prisma/seed.ts, or plain string).
function extractFullText(richtext: unknown): string {
  if (typeof richtext === "string") {
    return richtext.trim();
  }
  if (richtext && typeof richtext === "object") {
    const obj = richtext as { text?: unknown; markdown?: unknown; html?: unknown; blocks?: unknown };
    if (typeof obj.text === "string" && obj.text.trim().length > 0) {
      return obj.text.trim();
    }
    if (typeof obj.markdown === "string" && obj.markdown.trim().length > 0) {
      return obj.markdown.trim();
    }
    if (typeof obj.html === "string" && obj.html.trim().length > 0) {
      return obj.html.trim();
    }
    if (Array.isArray(obj.blocks)) {
      const parts: string[] = [];
      for (const block of obj.blocks) {
        const blockText = (block as { text?: unknown } | null)?.text;
        if (typeof blockText === "string" && blockText.trim().length > 0) {
          parts.push(blockText.trim());
        }
      }
      if (parts.length > 0) {
        return parts.join("\n\n");
      }
    }
  }
  return "";
}

function extractSnippet(bodyRichtext: unknown): string {
  const full = extractFullText(bodyRichtext);
  return full ? truncate(full) : "";
}

type ReviewQuestionOption = {
  id: string;
  label: string;
  text: string;
  isCorrect: boolean;
  orderIndex: number;
};

type QueueItem =
  | {
      contentType: "lesson";
      id: string;
      lessonId: string;
      lessonTitle: string;
      snippet: string;
      authorFullName: string | null;
      createdAt: Date;
      submittedAt: Date | null;
    }
  | {
      contentType: "question";
      id: string;
      type: string;
      snippet: string;
      bodyText: string;
      options: ReviewQuestionOption[];
      explanationText: string | null;
      authorFullName: string | null;
      createdAt: Date;
      submittedAt: Date | null;
    }
  // Internship reviews reuse the same queue surface (approved gap list): the
  // reviewer sees them as short moderated text entries alongside
  // lessons/questions, described by hospital + category rather than a title.
  | {
      contentType: "internship_review";
      id: string;
      title: string;
      category: string;
      rating: number;
      snippet: string;
      authorFullName: string | null;
      createdAt: Date;
      submittedAt: Date | null;
    };

// GET /api/review/queue — reviewer's pending queue. Role-gated to Academic Reviewers
// (and Admins) via requireRole below (PRD Section 6).
const reviewQueueQuerySchema = paginationQuery.extend({
  contentType: z.enum(["lesson", "question", "internship_review"]).optional(),
});

async function getReviewQueue(req: Request, res: Response, next: NextFunction) {
  try {
    const { page, limit, contentType } = req.query as unknown as z.infer<typeof reviewQueueQuerySchema>;

    // Sequential awaits (avoid parallel queries over Supabase Session Pooler).
    // Always compute exact per-type counts so the UI can render tab badges accurately.
    const lessonCount = await prisma.lessonVersion.count({ where: { status: "pending_review" } });
    const questionCount = await prisma.question.count({ where: { status: "pending_review" } });
    const internshipReviewCount = await prisma.internshipReview.count({ where: { status: "pending_review" } });
    const counts = {
      lesson: lessonCount,
      question: questionCount,
      internship_review: internshipReviewCount,
    };

    const total = contentType ? counts[contentType] : lessonCount + questionCount + internshipReviewCount;
    const offset = (page - 1) * limit;
    if (offset >= total) return res.json({ items: [], pagination: { page, limit, total }, counts });

    // Page keys before loading rich text. Sort all three sources by the same
    // timestamp, including when a legacy row has no submission timestamp.
    const keys = await prisma.$queryRaw<Array<{ id: string; kind: QueueItem["contentType"] }>>`
      SELECT id, kind FROM (
        SELECT id, 'lesson' AS kind, COALESCE(submitted_at, created_at) AS stamp
        FROM lesson_versions WHERE status = 'pending_review'
        UNION ALL
        SELECT id, 'question', COALESCE(submitted_at, created_at)
        FROM questions WHERE status = 'pending_review'
        UNION ALL
        SELECT id, 'internship_review', COALESCE(submitted_at, created_at)
        FROM internship_reviews WHERE status = 'pending_review'
      ) pending
      WHERE kind = COALESCE(${contentType ?? null}::text, kind)
      ORDER BY stamp DESC, kind, id
      LIMIT ${limit} OFFSET ${offset}`;
    const ids = (kind: QueueItem["contentType"]) => keys.filter((key) => key.kind === kind).map((key) => key.id);
    const items: QueueItem[] = [];

    const lessons = ids("lesson");
    if (lessons.length) {
      const pendingLessonVersions = await prisma.lessonVersion.findMany({
        where: { status: "pending_review", id: { in: lessons } },
        take: lessons.length,
        select: {
          id: true,
          bodyRichtext: true,
          createdAt: true,
          submittedAt: true,
          lesson: { select: { id: true, title: true } },
          author: { select: { fullName: true } },
        },
      });
      for (const version of pendingLessonVersions) {
        items.push({
          contentType: "lesson",
          id: version.id,
          lessonId: version.lesson.id,
          lessonTitle: version.lesson.title,
          snippet: extractSnippet(version.bodyRichtext),
          authorFullName: version.author.fullName,
          createdAt: version.createdAt,
          submittedAt: version.submittedAt,
        });
      }
    }

    const questions = ids("question");
    if (questions.length) {
      const pendingQuestions = await prisma.question.findMany({
        where: { status: "pending_review", id: { in: questions } },
        take: questions.length,
        select: {
          id: true,
          type: true,
          bodyRichtext: true,
          explanationRichtext: true,
          createdAt: true,
          submittedAt: true,
          author: { select: { fullName: true } },
          options: {
            orderBy: { orderIndex: "asc" },
            select: {
              id: true,
              bodyText: true,
              isCorrect: true,
              orderIndex: true,
            },
          },
        },
      });
      for (const question of pendingQuestions) {
        const bodyText = extractFullText(question.bodyRichtext);
        const explanationRaw = extractFullText(question.explanationRichtext);
        items.push({
          contentType: "question",
          id: question.id,
          type: question.type,
          snippet: bodyText ? truncate(bodyText) : "",
          bodyText,
          options: question.options.map((opt, idx) => {
            const letterCode =
              opt.orderIndex >= 0 && opt.orderIndex < 26 ? 65 + opt.orderIndex : 65 + idx;
            return {
              id: opt.id,
              label: String.fromCharCode(letterCode),
              text: opt.bodyText,
              isCorrect: opt.isCorrect,
              orderIndex: opt.orderIndex,
            };
          }),
          explanationText: explanationRaw || null,
          authorFullName: question.author?.fullName ?? null,
          createdAt: question.createdAt,
          submittedAt: question.submittedAt,
        });
      }
    }

    const internships = ids("internship_review");
    if (internships.length) {
      const pendingInternshipReviews = await prisma.internshipReview.findMany({
        where: { status: "pending_review", id: { in: internships } },
        take: internships.length,
        select: {
          id: true,
          hospitalName: true,
          serviceName: true,
          category: true,
          rating: true,
          content: true,
          createdAt: true,
          submittedAt: true,
          user: { select: { fullName: true } },
        },
      });
      for (const review of pendingInternshipReviews) {
        items.push({
          contentType: "internship_review",
          id: review.id,
          title: review.serviceName
            ? `${review.hospitalName} — ${review.serviceName}`
            : review.hospitalName,
          category: review.category,
          rating: review.rating,
          snippet: truncate(review.content),
          authorFullName: review.user.fullName,
          createdAt: review.createdAt,
          submittedAt: review.submittedAt,
        });
      }
    }

    const byKey = new Map(items.map((item) => [`${item.contentType}:${item.id}`, item]));
    const paged = keys.flatMap(({ kind, id }) => byKey.get(`${kind}:${id}`) ?? []);

    res.status(200).json({ items: paged, pagination: { page, limit, total }, counts });
  } catch (err) {
    next(err);
  }
}

router.get("/queue", requireReviewerOrAdmin, validateQuery(reviewQueueQuerySchema), getReviewQueue);

const reviewTargetParamsSchema = z.object({
  type: z.enum(["lesson", "question", "internship_review"]),
  id: z.string().uuid(),
});

// POST /api/review/:type/:id/approve — BR-2. Role-gated to Academic Reviewers (and
// Admins) via requireRole below (PRD Section 6).
async function approveContent(req: Request, res: Response, next: NextFunction) {
  try {
    const { type, id } = req.params as unknown as z.infer<typeof reviewTargetParamsSchema>;
    const userId = req.auth!.userId;

    if (type === "lesson") {
      const version = await prisma.lessonVersion.findUnique({ where: { id } });
      if (!version) {
        throw new ApiError(404, "LESSON_VERSION_NOT_FOUND", "No lesson version exists with this id.");
      }
      if (version.status !== "pending_review") {
        throw new ApiError(
          409,
          "INVALID_STATUS",
          `This lesson version cannot be approved from status '${version.status}'.`
        );
      }

      const { updatedVersion, updatedLesson } = await prisma.$transaction(async (tx) => {
        const claimed = await tx.lessonVersion.updateMany({
          where: { id, status: "pending_review" },
          data: { status: "approved", reviewedBy: userId, reviewedAt: new Date(), reviewComment: null },
        });
        if (claimed.count !== 1) {
          throw new ApiError(409, "INVALID_STATUS", "This lesson version is no longer pending review.");
        }
        const nextVersion = await tx.lessonVersion.findUniqueOrThrow({ where: { id } });
        // The lesson's "published" content is whatever its currentVersionId points at
        // (see GET /api/lessons/:id in curriculum.routes.ts) — approving a version is
        // what makes it live.
        const nextLesson = await tx.lesson.update({
          where: { id: nextVersion.lessonId },
          data: { currentVersionId: nextVersion.id },
        });
        return { updatedVersion: nextVersion, updatedLesson: nextLesson };
      });

      res.status(200).json({ version: updatedVersion, lesson: updatedLesson });
      if (updatedVersion.authoredBy && updatedVersion.authoredBy !== userId) {
        void createNotificationBestEffort({
          userId: updatedVersion.authoredBy,
          category: "systeme",
          title: "Cours approuvé",
          body: `Votre cours « ${updatedLesson.title} » a été approuvé et publié.`,
        });
      }
      return;
    }

    if (type === "internship_review") {
      const review = await prisma.internshipReview.findUnique({ where: { id }, select: { id: true, status: true, userId: true } });
      if (!review) {
        throw new ApiError(404, "INTERNSHIP_REVIEW_NOT_FOUND", "No internship review exists with this id.");
      }
      if (review.status !== "pending_review") {
        throw new ApiError(409, "INVALID_STATUS", `This internship review cannot be approved from status '${review.status}'.`);
      }
      const claimed = await prisma.internshipReview.updateMany({
        where: { id, status: "pending_review" },
        data: { status: "approved", reviewedBy: userId, reviewedAt: new Date(), reviewComment: null },
      });
      if (claimed.count !== 1) {
        throw new ApiError(409, "INVALID_STATUS", "This internship review is no longer pending review.");
      }
      res.status(200).json({ review: { id, status: "approved" } });
      void createNotificationBestEffort({
        userId: review.userId,
        category: "systeme",
        title: "Avis de stage publié",
        body: "Ton avis sur le stage a été approuvé et est maintenant visible dans la section Stages.",
      });
      return;
    }

    const question = await prisma.question.findUnique({ where: { id } });
    if (!question) {
      throw new ApiError(404, "QUESTION_NOT_FOUND", "No question exists with this id.");
    }
    if (question.status !== "pending_review") {
      throw new ApiError(409, "INVALID_STATUS", `This question cannot be approved from status '${question.status}'.`);
    }

    const claimed = await prisma.question.updateMany({
      where: { id, status: "pending_review" },
      data: { status: "approved", reviewedBy: userId, reviewedAt: new Date(), reviewComment: null },
    });
    if (claimed.count !== 1) {
      throw new ApiError(409, "INVALID_STATUS", "This question is no longer pending review.");
    }
    const updatedQuestion = await prisma.question.findUniqueOrThrow({ where: { id } });
    invalidateResponseCache("counts:");

    res.status(200).json({ question: updatedQuestion });

    if (updatedQuestion.authoredBy && updatedQuestion.authoredBy !== userId) {
      void createNotificationBestEffort({
        userId: updatedQuestion.authoredBy,
        category: "systeme",
        title: "Question approuvée",
        body: "Votre question a été approuvée et est maintenant visible dans la banque de questions.",
      });
    }
  } catch (err) {
    next(err);
  }
}

router.post(
  "/:type/:id/approve",
  requireReviewerOrAdmin,
  validateParams(reviewTargetParamsSchema),
  approveContent
);

// POST /api/review/:type/:id/reject — reject with mandatory comment.
const rejectSchema = z.object({
  reviewComment: z.string().trim().min(1).max(2000),
});

// Role-gated to Academic Reviewers (and Admins) via requireRole below (PRD Section 6).
async function rejectContent(req: Request, res: Response, next: NextFunction) {
  try {
    const { type, id } = req.params as unknown as z.infer<typeof reviewTargetParamsSchema>;
    const { reviewComment } = req.body as z.infer<typeof rejectSchema>;
    const userId = req.auth!.userId;

    if (type === "lesson") {
      const version = await prisma.lessonVersion.findUnique({ where: { id } });
      if (!version) {
        throw new ApiError(404, "LESSON_VERSION_NOT_FOUND", "No lesson version exists with this id.");
      }
      if (version.status !== "pending_review") {
        throw new ApiError(
          409,
          "INVALID_STATUS",
          `This lesson version cannot be rejected from status '${version.status}'.`
        );
      }

      const claimed = await prisma.lessonVersion.updateMany({
        where: { id, status: "pending_review" },
        data: { status: "rejected", reviewedBy: userId, reviewedAt: new Date(), reviewComment },
      });
      if (claimed.count !== 1) {
        throw new ApiError(409, "INVALID_STATUS", "This lesson version is no longer pending review.");
      }
      const updatedVersion = await prisma.lessonVersion.findUniqueOrThrow({ where: { id } });
      res.status(200).json({ version: updatedVersion });
      if (updatedVersion.authoredBy && updatedVersion.authoredBy !== userId) {
        void createNotificationBestEffort({
          userId: updatedVersion.authoredBy,
          category: "systeme",
          title: "Cours refusé",
          body: `Votre cours n'a pas été publié. Motif : ${reviewComment}`,
        });
      }
      return;
    }

    if (type === "internship_review") {
      const review = await prisma.internshipReview.findUnique({ where: { id }, select: { id: true, status: true, userId: true } });
      if (!review) {
        throw new ApiError(404, "INTERNSHIP_REVIEW_NOT_FOUND", "No internship review exists with this id.");
      }
      if (review.status !== "pending_review") {
        throw new ApiError(409, "INVALID_STATUS", `This internship review cannot be rejected from status '${review.status}'.`);
      }
      const claimed = await prisma.internshipReview.updateMany({
        where: { id, status: "pending_review" },
        data: { status: "rejected", reviewedBy: userId, reviewedAt: new Date(), reviewComment },
      });
      if (claimed.count !== 1) {
        throw new ApiError(409, "INVALID_STATUS", "This internship review is no longer pending review.");
      }
      res.status(200).json({ review: { id, status: "rejected" } });
      void createNotificationBestEffort({
        userId: review.userId,
        category: "systeme",
        title: "Avis de stage refusé",
        body: `Ton avis sur le stage n'a pas été publié. Motif : ${reviewComment}`,
      });
      return;
    }

    const question = await prisma.question.findUnique({ where: { id } });
    if (!question) {
      throw new ApiError(404, "QUESTION_NOT_FOUND", "No question exists with this id.");
    }
    if (question.status !== "pending_review") {
      throw new ApiError(409, "INVALID_STATUS", `This question cannot be rejected from status '${question.status}'.`);
    }

    const claimed = await prisma.question.updateMany({
      where: { id, status: "pending_review" },
      data: { status: "rejected", reviewedBy: userId, reviewedAt: new Date(), reviewComment },
    });
    if (claimed.count !== 1) {
      throw new ApiError(409, "INVALID_STATUS", "This question is no longer pending review.");
    }
    const updatedQuestion = await prisma.question.findUniqueOrThrow({ where: { id } });
    res.status(200).json({ question: updatedQuestion });
    if (updatedQuestion.authoredBy && updatedQuestion.authoredBy !== userId) {
      void createNotificationBestEffort({
        userId: updatedQuestion.authoredBy,
        category: "systeme",
        title: "Question refusée",
        body: `Votre question n'a pas été publiée. Motif : ${reviewComment}`,
      });
    }
  } catch (err) {
    next(err);
  }
}

router.post(
  "/:type/:id/reject",
  requireReviewerOrAdmin,
  validateParams(reviewTargetParamsSchema),
  validateBody(rejectSchema),
  rejectContent
);

// ---------------------------------------------------------------------------
// Admin-only management for approved questions (browse, unapprove/archive, delete)
// ---------------------------------------------------------------------------

const approvedQuestionsQuerySchema = paginationQuery.extend({
  search: z.string().trim().max(120).optional(),
});

// GET /api/review/questions/approved — admin-only paginated list of recently approved questions.
async function listApprovedQuestions(req: Request, res: Response, next: NextFunction) {
  try {
    const { page, limit, search } = req.query as unknown as z.infer<typeof approvedQuestionsQuerySchema>;
    const offset = (page - 1) * limit;

    let ids: string[];
    let total: number;

    if (search) {
      const pattern = `%${search}%`;
      const countRows = await prisma.$queryRaw<{ cnt: number }[]>`
        SELECT COUNT(*)::int AS cnt
        FROM questions q
        WHERE q.status = 'approved'
          AND (
            COALESCE(q.body_richtext->>'text', '') ILIKE ${pattern}
            OR COALESCE(q.category, '') ILIKE ${pattern}
            OR q.id::text ILIKE ${pattern}
          )
      `;
      total = countRows[0]?.cnt ?? 0;
      const keyRows = await prisma.$queryRaw<{ id: string }[]>`
        SELECT q.id
        FROM questions q
        WHERE q.status = 'approved'
          AND (
            COALESCE(q.body_richtext->>'text', '') ILIKE ${pattern}
            OR COALESCE(q.category, '') ILIKE ${pattern}
            OR q.id::text ILIKE ${pattern}
          )
        ORDER BY COALESCE(q.reviewed_at, q.created_at) DESC, q.id DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
      ids = keyRows.map((r) => r.id);
    } else {
      total = await prisma.question.count({ where: { status: "approved" } });
      const keyRows = await prisma.$queryRaw<{ id: string }[]>`
        SELECT q.id
        FROM questions q
        WHERE q.status = 'approved'
        ORDER BY COALESCE(q.reviewed_at, q.created_at) DESC, q.id DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
      ids = keyRows.map((r) => r.id);
    }

    if (ids.length === 0) {
      return res.status(200).json({ items: [], pagination: { page, limit, total } });
    }

    const rows = await prisma.question.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        type: true,
        status: true,
        bodyRichtext: true,
        category: true,
        createdAt: true,
        reviewedAt: true,
        author: { select: { fullName: true } },
        unit: { select: { name: true, module: { select: { name: true } } } },
        _count: { select: { sessionQuestions: true } },
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const items = ids
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .map((q) => {
        const bodyText = extractFullText(q.bodyRichtext);
        return {
          id: q.id,
          type: q.type,
          status: q.status,
          snippet: bodyText ? truncate(bodyText) : "",
          moduleName: q.unit?.module?.name ?? q.category ?? null,
          unitName: q.unit?.name ?? null,
          authorFullName: q.author?.fullName ?? null,
          createdAt: q.createdAt,
          reviewedAt: q.reviewedAt,
          hasAttempts: q._count.sessionQuestions > 0,
        };
      });

    res.status(200).json({ items, pagination: { page, limit, total } });
  } catch (err) {
    next(err);
  }
}

router.get(
  "/questions/approved",
  requireAdmin,
  validateQuery(approvedQuestionsQuerySchema),
  listApprovedQuestions
);

const questionIdParamsSchema = z.object({
  id: z.string().uuid(),
});

const unapproveQuestionSchema = z.object({
  targetStatus: z.enum(["rejected", "archived"]).optional().default("rejected"),
  reason: z.string().trim().max(2000).optional(),
});

// POST /api/review/question/:id/unapprove — Admin-only reversal of an approved question.
async function unapproveQuestion(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const { targetStatus, reason } = req.body as z.infer<typeof unapproveQuestionSchema>;
    const adminId = req.auth!.userId;

    const question = await prisma.question.findUnique({ where: { id } });
    if (!question) {
      throw new ApiError(404, "QUESTION_NOT_FOUND", "No question exists with this id.");
    }
    if (question.status !== "approved") {
      throw new ApiError(
        409,
        "INVALID_STATUS",
        `Only approved questions can be unapproved (current status: '${question.status}').`
      );
    }

    const updated = await prisma.question.update({
      where: { id },
      data: {
        status: targetStatus,
        reviewedBy: adminId,
        reviewedAt: new Date(),
        reviewComment: reason || "Unapproved by admin",
      },
    });
    invalidateResponseCache("counts:");

    console.info("[admin:audit] unapprove_question", {
      adminId,
      questionId: id,
      previousStatus: question.status,
      newStatus: targetStatus,
      reason: reason || null,
    });

    res.status(200).json({ question: updated });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/question/:id/unapprove",
  requireAdmin,
  validateParams(questionIdParamsSchema),
  validateBody(unapproveQuestionSchema),
  unapproveQuestion
);

// DELETE /api/review/question/:id — Admin-only hard delete (only when no student attempts exist).
async function deleteQuestion(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const adminId = req.auth!.userId;

    const question = await prisma.question.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        _count: { select: { sessionQuestions: true } },
      },
    });
    if (!question) {
      throw new ApiError(404, "QUESTION_NOT_FOUND", "No question exists with this id.");
    }
    if (question._count.sessionQuestions > 0) {
      throw new ApiError(
        409,
        "QUESTION_HAS_ATTEMPTS",
        "Cannot permanently delete a question that has student attempts. Unapprove or archive it instead."
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.questionOption.deleteMany({ where: { questionId: id } });
      await tx.clinicalCasePart.deleteMany({ where: { questionId: id } });
      await tx.note.deleteMany({ where: { questionId: id } });
      await tx.reviewQueueItem.deleteMany({ where: { questionId: id } });
      await tx.question.delete({ where: { id } });
    });

    invalidateResponseCache("counts:");

    console.info("[admin:audit] delete_question", {
      adminId,
      questionId: id,
      previousStatus: question.status,
    });

    res.status(200).json({ deleted: true, id });
  } catch (err) {
    next(err);
  }
}

router.delete(
  "/question/:id",
  requireAdmin,
  validateParams(questionIdParamsSchema),
  deleteQuestion
);

export default router;
