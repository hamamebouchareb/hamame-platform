import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { paginationQuery } from "../lib/common-schemas";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { isAiConfigured } from "../lib/ai/anthropic";
import { EXPLAINABLE_QUESTION_TYPES, generateAndStoreMcqExplanation } from "../lib/ai/mcq-explanation";
import { createNotificationBestEffort } from "./notifications.routes";

// docs/hamame_api_contract.md — "Content Authoring & Validation (Instructor/Reviewer)".
// These act on the Academic Reviewer's queue (PRD Section 6, BR-2). Every route below
// requires requireAuth (identity) AND requireRole('academic_reviewer', 'admin', 'super_admin') (role).
const router = Router();

router.use(requireAuth);

const requireReviewerOrAdmin = requireRole("academic_reviewer", "admin", "super_admin");

const SNIPPET_MAX_LENGTH = 160;

function truncate(text: string): string {
  return text.length > SNIPPET_MAX_LENGTH ? `${text.slice(0, SNIPPET_MAX_LENGTH)}…` : text;
}

// bodyRichtext shapes vary by content ("{ text }" for questions, "{ blocks: [...] }" for
// lessons per prisma/seed.ts) — this is just a triage snippet, not a rich-text renderer
// (same scope decision as notes.routes.ts's extractQuestionLabel), so it degrades to an
// empty string rather than trying to fully interpret unknown shapes.
function extractSnippet(bodyRichtext: unknown): string {
  if (bodyRichtext && typeof bodyRichtext === "object") {
    const text = (bodyRichtext as { text?: unknown }).text;
    if (typeof text === "string" && text.trim().length > 0) {
      return truncate(text);
    }

    const blocks = (bodyRichtext as { blocks?: unknown }).blocks;
    if (Array.isArray(blocks)) {
      for (const block of blocks) {
        const blockText = (block as { text?: unknown } | null)?.text;
        if (typeof blockText === "string" && blockText.trim().length > 0) {
          return truncate(blockText);
        }
      }
    }
  }
  return "";
}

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
          createdAt: true,
          submittedAt: true,
          author: { select: { fullName: true } },
        },
      });
      for (const question of pendingQuestions) {
        items.push({
          contentType: "question",
          id: question.id,
          type: question.type,
          snippet: extractSnippet(question.bodyRichtext),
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

// Generates the newly approved question's per-option AI explanation. Never throws and
// never rejects: it runs after the approval response has already been sent, so there is no
// caller left to handle an error. Silently ignores question types that have no options.
async function generateApprovedQuestionExplanation(question: { id: string; type: string }): Promise<void> {
  if (!(EXPLAINABLE_QUESTION_TYPES as readonly string[]).includes(question.type)) {
    return;
  }
  if (!isAiConfigured()) {
    console.warn(
      `[review:approve] ANTHROPIC_API_KEY not set — skipped explanation generation for question ${question.id}`
    );
    return;
  }

  try {
    await generateAndStoreMcqExplanation(prisma, question.id);
  } catch (err) {
    console.error(`[review:approve] explanation generation failed for question ${question.id}`, err);
  }
}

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

    res.status(200).json({ question: updatedQuestion });

    if (updatedQuestion.authoredBy && updatedQuestion.authoredBy !== userId) {
      void createNotificationBestEffort({
        userId: updatedQuestion.authoredBy,
        category: "systeme",
        title: "Question approuvée",
        body: "Votre question a été approuvée et est maintenant visible dans la banque de questions.",
      });
    }

    // Approval is the right trigger for AI explanation generation: rejected questions must
    // never cost anything, and only approved questions are ever shown to students.
    // Best-effort like the badge-award and review-enqueue hooks, but deliberately fired
    // AFTER the response rather than inside the approval write — a multi-second network
    // call must not sit in a transaction or delay the reviewer. A generation lost to a
    // process restart is recovered by re-running the backfill script, which by default
    // only touches questions still missing an explanation.
    void generateApprovedQuestionExplanation(updatedQuestion);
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

export default router;
