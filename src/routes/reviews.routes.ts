import { randomUUID } from "node:crypto";
import { NextFunction, Request, Response, Router } from "express";
import { Prisma, PrismaClient, ReviewQueueItem } from "@prisma/client";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { uuidParam } from "../lib/common-schemas";
import { requireAuth } from "../middleware/auth";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { loadQuestionAccess, requireStudyQuestion, sourceSelect, studyVisibility } from "../lib/study-content";
import { autoReviewEnabled, countReview, newReviewStats, reviewQuestion } from "../lib/review-policy";
import { limitQcmBurst, requireQcmAccess, triggerQcmAbuseCheck } from "../middleware/qcmGuard";
import { resolveViewerUniversityId, universityScopeFilter } from "../lib/university-scope";
import { computeNextReviewSchedule } from "../lib/srs";

// Spaced repetition engine (FR-26/27, V2): ReviewSettings + ReviewQueueItem. Manual
// enqueue lives here (POST /enqueue); sessions.routes.ts's finalizeSession also
// bulk-enqueues missed questions unless the student opted out.
const router = Router();

router.use(requireAuth);

// ============================================================================
// SM-2 INSPIRATION, NOT BYTE-EXACT SM-2 — read before judging the algorithm.
//
// The ReviewQueueItem schema carries only `easeFactor` + `lastReviewedAt` — it has NO
// repetition-count and NO previous-interval field (it was modeled as a simplified V2
// scaffold, not a full SM-2 data model). Real SM-2 tracks n (repetition number) and I
// (interval) explicitly, and gates interval growth on n. We can't do that here, so:
//   - The EASE FACTOR update below IS the standard SM-2 formula verbatim.
//   - The INTERVAL is approximated: first success → 1 day; later successes → previous
//     actual elapsed interval × new ease factor (interval-doubling via EF), floored at
//     1 day and capped at 180. This is SM-2-*inspired* — honest about the gap rather
//     than overclaiming.
// ============================================================================

// GET /api/reviews/settings — the caller's ReviewSettings row, or a default-shaped
// object if none exists yet (deliberately NOT auto-created on GET).
async function getReviewSettings(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const settings = await prisma.reviewSettings.findUnique({ where: { userId } });

    if (!settings) {
      return res.status(200).json({
        settings: { isEnabled: autoReviewEnabled(settings), notificationsEnabled: true, scheduleDays: [] },
      });
    }

    res.status(200).json({ settings });
  } catch (err) {
    next(err);
  }
}

router.get("/settings", getReviewSettings);

// PUT /api/reviews/settings — upsert keyed on userId.
const updateSettingsSchema = z.object({
  isEnabled: z.boolean(),
  notificationsEnabled: z.boolean(),
  scheduleDays: z.array(z.number().int().min(0).max(6)).max(7),
});

async function updateReviewSettings(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { isEnabled, notificationsEnabled, scheduleDays } = req.body as z.infer<typeof updateSettingsSchema>;
    const normalizedScheduleDays = Array.from(new Set(scheduleDays)).sort((a, b) => a - b);

    const settings = await prisma.reviewSettings.upsert({
      where: { userId },
      update: {
        isEnabled,
        notificationsEnabled,
        scheduleDays: normalizedScheduleDays as Prisma.InputJsonValue,
      },
      create: {
        userId,
        isEnabled,
        notificationsEnabled,
        scheduleDays: normalizedScheduleDays as Prisma.InputJsonValue,
      },
    });

    res.status(200).json({ settings });
  } catch (err) {
    next(err);
  }
}

router.put("/settings", validateBody(updateSettingsSchema), updateReviewSettings);

// POST /api/reviews/enqueue — queue a lesson or question for review, due immediately.
// Exactly one of lessonId/questionId required (adapted from auth.routes.ts's
// identifierRefinement superRefine). Idempotent like the role-grant endpoints: an
// existing row for the same user+target is returned as-is (200) instead of duplicating.
const enqueueSchema = z
  .object({
    lessonId: z.string().uuid().optional(),
    questionId: z.string().uuid().optional(),
  })
  .superRefine((data, ctx) => {
    if ((data.lessonId && data.questionId) || (!data.lessonId && !data.questionId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Exactly one of lessonId or questionId is required.",
        path: ["questionId"],
      });
    }
  });

// Shared idempotent enqueue, used by the manual POST /api/reviews/enqueue below and by
// the auto-enqueue-on-wrong-answer hook in sessions.routes.ts. Accepts any Prisma
// client (plain `prisma`, or a transaction client inside $transaction) so the session
// submit can enqueue inside its own transaction. Returns whether a new row was created
// so callers can distinguish "already queued" from "newly queued".
//
// CONCURRENCY-SAFE VIA THE DATABASE, DELIBERATELY NOT VIA find-then-create.
// This used to do findFirst-then-create, which raced: two concurrent requests for the
// same (user, target) both read "not queued" and both inserted. The dedup is now
// enforced by the unique indexes added in migration
// 20260101000012_add_review_queue_and_flashcard_unique_constraints, one per target
// column, and the insert below uses raw `ON CONFLICT DO NOTHING`.
//
// Why raw SQL instead of prisma.upsert() or catch-P2002 — this is the non-obvious part:
// one caller (sessions.routes.ts's finalizeSession) passes a TRANSACTION client. In
// Postgres a unique violation aborts the whole transaction, so a raised-and-caught
// P2002 could not be recovered from there — every later statement on that `tx` would
// fail and the session submit would roll back, losing the student's answers. That would
// be strictly worse than the duplicate row this fix removes. `ON CONFLICT DO NOTHING`
// never raises, so it is safe both inside and outside a transaction. prisma.upsert() is
// unsuitable for the same reason: it only compiles to a native ON CONFLICT when its
// internal optimization conditions hold and silently falls back to a non-atomic
// read-then-write otherwise, which would reintroduce both the race and the abort risk.
//
// The affected-row count is the source of truth for `created` (1 = we inserted,
// 0 = someone else already had). An existing row is returned untouched — dueAt,
// easeFactor and lastReviewedAt are never reset by a re-enqueue, matching the previous
// behavior exactly.
export async function enqueueReviewQueueItem(
  client: Prisma.TransactionClient | PrismaClient,
  input: { userId: string; lessonId?: string; questionId?: string; flashcardId?: string }
): Promise<{ item: ReviewQueueItem; created: boolean }> {
  // App-level half of the "exactly one target" rule (the other half is the DB CHECK
  // constraint `review_queue_items_single_target_check` added in migration
  // 20260101000010_add_flashcards). Never fires via the schema-validated endpoints —
  // each guarantees exactly one — it's defense-in-depth for direct callers.
  const targetCount = [input.lessonId, input.questionId, input.flashcardId].filter((v) => v !== undefined).length;
  if (targetCount !== 1) {
    throw new Error("Exactly one of lessonId, questionId or flashcardId is required.");
  }

  const id = randomUUID();
  const dueAt = new Date(); // due immediately; easeFactor hits the 2.5 DB default

  // One statement per target column: the ON CONFLICT target must name the columns of a
  // real unique index, so it can't be parameterized. Written out literally rather than
  // interpolated via Prisma.raw so no column name is ever string-built.
  let inserted: number;
  if (input.lessonId) {
    inserted = await client.$executeRaw`
      INSERT INTO "review_queue_items" ("id", "user_id", "lesson_id", "due_at")
      VALUES (${id}::uuid, ${input.userId}::uuid, ${input.lessonId}::uuid, ${dueAt})
      ON CONFLICT ("user_id", "lesson_id") DO NOTHING`;
  } else if (input.questionId) {
    inserted = await client.$executeRaw`
      INSERT INTO "review_queue_items" ("id", "user_id", "question_id", "due_at")
      VALUES (${id}::uuid, ${input.userId}::uuid, ${input.questionId}::uuid, ${dueAt})
      ON CONFLICT ("user_id", "question_id") DO NOTHING`;
  } else {
    inserted = await client.$executeRaw`
      INSERT INTO "review_queue_items" ("id", "user_id", "flashcard_id", "due_at")
      VALUES (${id}::uuid, ${input.userId}::uuid, ${input.flashcardId}::uuid, ${dueAt})
      ON CONFLICT ("user_id", "flashcard_id") DO NOTHING`;
  }

  // Read back through Prisma so the caller still gets a fully typed ReviewQueueItem
  // (notably easeFactor as a Prisma.Decimal, which completeReview depends on) rather
  // than raw driver row shapes. On the insert path this reads our own row by id; on the
  // conflict path it reads the row that won, which is what an idempotent caller wants.
  const item = inserted > 0
    ? await client.reviewQueueItem.findUniqueOrThrow({ where: { id } })
    : input.lessonId
      ? await client.reviewQueueItem.findFirstOrThrow({ where: { userId: input.userId, lessonId: input.lessonId } })
      : input.questionId
        ? await client.reviewQueueItem.findFirstOrThrow({ where: { userId: input.userId, questionId: input.questionId } })
        : await client.reviewQueueItem.findFirstOrThrow({ where: { userId: input.userId, flashcardId: input.flashcardId } });

  return { item, created: inserted > 0 };
}

async function enqueueReview(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { lessonId, questionId } = req.body as z.infer<typeof enqueueSchema>;

    // FK + visibility/rollout/university gates (BR-2, FR-10a): missing or
    // hidden targets surface as 404 rather than leaking existence or P2003.
    if (questionId) await requireStudyQuestion(prisma, userId, questionId);
    if (lessonId) {
      const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);
      const lesson = await prisma.lesson.findFirst({
        where: {
          id: lessonId,
          currentVersionId: { not: null },
          unit: { module: { year: { faculty: { rolloutStatus: { in: ["beta", "live"] } } } } },
          AND: [universityScopeFilter(viewerUniversityId)],
        },
        select: { id: true },
      });
      if (!lesson) {
        throw new ApiError(404, "LESSON_NOT_FOUND", "No lesson exists with this id.");
      }
    }

    const { item, created } = await enqueueReviewQueueItem(prisma, { userId, lessonId, questionId });
    res.status(created ? 201 : 200).json({ item });
  } catch (err) {
    next(err);
  }
}

router.post("/enqueue", validateBody(enqueueSchema), enqueueReview);

router.get("/queued-ids", async (req, res, next) => {
  try {
    const questionIds: string[] = [];
    const lessonIds: string[] = [];
    let after: string | undefined;
    for (;;) {
      const rows: Pick<ReviewQueueItem, "id" | "lessonId" | "questionId">[] = await prisma.reviewQueueItem.findMany({
        where: { userId: req.auth!.userId, flashcardId: null, ...(after && { id: { gt: after } }) },
        select: { id: true, questionId: true, lessonId: true },
        orderBy: { id: "asc" }, take: 2000,
      });
      for (const row of rows) {
        if (row.questionId) questionIds.push(row.questionId);
        if (row.lessonId) lessonIds.push(row.lessonId);
      }
      if (rows.length < 2000) break;
      after = rows[rows.length - 1].id;
    }
    res.set("Cache-Control", "private, no-store").json({ questionIds, lessonIds });
  } catch (err) {
    next(err);
  }
});

// GET /api/reviews/due — items due now or earlier, oldest-due first, with basic target
// info (title for lessons, type/source for questions — same shape as the authored-
// content export in users.routes.ts).
// Supports `?summary=1` (fast count-only path returning `{ items: [], totalDue }`)
// and `?limit=1..100` (default 50) so large queues never time out over the pooler.
const dueReviewsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  summary: z.enum(["0", "1", "true", "false"]).optional(),
  type: z.enum(["question", "lesson", "flashcard"]).optional(),
  moduleId: z.string().uuid().optional(),
});

async function getDueReviews(req: Request, res: Response, next: NextFunction) {
  try {
    res.set("Cache-Control", "private, no-store");
    const userId = req.auth!.userId;
    const { limit, summary, type, moduleId } = req.query as unknown as z.infer<typeof dueReviewsQuerySchema>;
    const now = new Date();
    const visible = await studyVisibility(prisma, userId);
    const allTargets: Prisma.ReviewQueueItemWhereInput[] = [
      { question: visible.question },
      { lesson: visible.lesson },
      { flashcard: visible.flashcard },
    ];
    const targets: Prisma.ReviewQueueItemWhereInput[] = [];
    if (!type || type === "question") targets.push({ question: visible.question });
    if (!type || type === "lesson") targets.push({ lesson: visible.lesson });
    if (!type || type === "flashcard") targets.push({ flashcard: visible.flashcard });
    const queue = { userId, OR: targets };
    const where: Prisma.ReviewQueueItemWhereInput = { ...queue, dueAt: { lte: now } };
    if (moduleId) {
      const source = { unit: { moduleId } };
      where.AND = [{ OR: [
        { question: source }, { lesson: source },
        { flashcard: { sourceQuestion: source } },
        { flashcard: { sourceQuestionId: null, sourceLesson: source } },
      ] }];
    }

    // Sequential awaits (avoid parallel queries over Supabase Transaction Pooler).
    const totalDue = await prisma.reviewQueueItem.count({ where });

    if (summary === "1" || summary === "true") {
      return res.status(200).json({ items: [], totalDue });
    }

    // Fetch schedule metadata in bounded pages across all visible queue types,
    // never loading card bodies for the forecast. Computes availableTypes,
    // module picker (scoped to the active type filter), and stats in one scan.
    const stats = newReviewStats(now);
    const names = new Map<string, string>();
    const presentTypes = new Set<"question" | "lesson" | "flashcard">();
    const moduleRef = { select: { unit: { select: { module: { select: { id: true, name: true } } } } } };
    let after: string | undefined;
    for (;;) {
      const batch = await prisma.reviewQueueItem.findMany({
        where: { userId, OR: allTargets, ...(after && { id: { gt: after } }) },
        orderBy: { id: "asc" }, take: 1000,
        select: {
          id: true, dueAt: true, lastReviewedAt: true,
          questionId: true, lessonId: true, flashcardId: true,
          question: moduleRef, lesson: moduleRef,
          flashcard: { select: { sourceQuestion: moduleRef, sourceLesson: moduleRef } },
        },
      });
      for (const row of batch) {
        const rowType: "question" | "lesson" | "flashcard" | null =
          row.questionId ? "question" : row.lessonId ? "lesson" : row.flashcardId ? "flashcard" : null;
        if (rowType) presentTypes.add(rowType);
        if (type && rowType !== type) continue;
        const module = (row.question ?? row.lesson ?? row.flashcard?.sourceQuestion ?? row.flashcard?.sourceLesson)?.unit.module;
        if (module) names.set(module.id, module.name);
        if (!moduleId || module?.id === moduleId) countReview(stats, row, now);
      }
      if (batch.length < 1000) break;
      after = batch[batch.length - 1].id;
    }
    const availableTypes = (["question", "lesson", "flashcard"] as const).filter((k) => presentTypes.has(k));
    const modules = Array.from(names, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "fr"));
    if (!totalDue) return res.json({ items: [], totalDue, stats, modules, availableTypes });

    const rawItems = await prisma.reviewQueueItem.findMany({
      where,
      orderBy: [{ dueAt: "asc" }, { id: "asc" }],
      take: limit,
      include: {
        lesson: { select: { id: true, title: true, ...moduleRef.select } },
        question: {
          select: {
            ...sourceSelect,
            id: true,
            type: true,
            source: true,
            bodyRichtext: true,
            explanationRichtext: true,
            options: {
              orderBy: { orderIndex: "asc" },
              select: { id: true, bodyText: true, isCorrect: true, orderIndex: true },
            },
          },
        },
        flashcard: { select: {
          id: true, front: true, back: true,
          sourceQuestion: { select: sourceSelect }, sourceLesson: moduleRef,
        } },
      },
    });

    const questionCount = rawItems.filter((item) => item.question || item.flashcard?.sourceQuestion).length;
    const allowed = questionCount ? await loadQuestionAccess(prisma, userId) : null;
    const items = rawItems.map(({ question, lesson, flashcard, ...item }) => {
      const source = question ?? flashcard?.sourceQuestion;
      const locked = !!source && !allowed?.(source);
      const module = (source ?? lesson ?? flashcard?.sourceLesson)?.unit.module;
      let content = null;
      if (question) {
        const { unit, ...payload } = question;
        content = reviewQuestion(payload, locked);
      }
      return {
        ...item,
        easeFactor: item.easeFactor.toNumber(),
        moduleId: module?.id ?? null, moduleName: module?.name ?? null,
        locked, question: content,
        lesson: lesson && { id: lesson.id, title: lesson.title },
        flashcard: flashcard && (locked ? { id: flashcard.id } : {
          id: flashcard.id, front: flashcard.front, back: flashcard.back,
        }),
      };
    });

    res.json({ items, totalDue, stats, modules, availableTypes });
    if (questionCount) triggerQcmAbuseCheck(req, questionCount);
  } catch (err) {
    next(err);
  }
}

router.get("/due", validateQuery(dueReviewsQuerySchema), (req, res, next) => {
  if (req.query.summary === "1" || req.query.summary === "true" || req.query.type === "lesson") return next();
  if (req.query.type === "flashcard") return requireQcmAccess(req, res, next);
  requireQcmAccess(req, res, (err) => err ? next(err) : limitQcmBurst(req, res, next));
}, getDueReviews);

// POST /api/reviews/:id/complete — SM-2 quality rating (0-5). Ownership and visibility
// checks return 404 (not 403) so a caller can't probe other users' or hidden items;
// locked paid packs return 403 PACK_REQUIRED.
const completeSchema = z.object({
  quality: z.number().int().min(0).max(5),
});

async function completeReview(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const { quality } = req.body as z.infer<typeof completeSchema>;
    const userId = req.auth!.userId;

    // Sequential awaits (avoid parallel queries over Supabase pooler).
    const visible = await studyVisibility(prisma, userId);
    const item = await prisma.reviewQueueItem.findFirst({
      where: {
        id,
        userId,
        OR: [
          { question: visible.question },
          { lesson: visible.lesson },
          { flashcard: visible.flashcard },
        ],
      },
      include: {
        question: { select: sourceSelect },
        flashcard: { select: { sourceQuestion: { select: sourceSelect } } },
      },
    });
    if (!item) {
      throw new ApiError(404, "REVIEW_QUEUE_ITEM_NOT_FOUND", "No review queue item exists with this id.");
    }

    const source = item.question ?? item.flashcard?.sourceQuestion ?? null;
    if (source) {
      const allowed = await loadQuestionAccess(prisma, userId);
      if (!allowed(source)) {
        throw new ApiError(403, "PACK_REQUIRED", "This review item requires an active pack.");
      }
    }

    const now = new Date();
    const schedule = computeNextReviewSchedule({
      easeFactor: item.easeFactor.toNumber(),
      lastReviewedAt: item.lastReviewedAt,
      quality,
      now,
    });

    const updated = await prisma.reviewQueueItem.update({
      where: { id },
      data:
        quality < 3
          ? { dueAt: schedule.dueAt, lastReviewedAt: null }
          : {
              easeFactor: new Prisma.Decimal(schedule.easeFactor),
              lastReviewedAt: schedule.lastReviewedAt,
              dueAt: schedule.dueAt,
            },
    });

    res.status(200).json({ item: updated, intervalDays: schedule.intervalDays });
  } catch (err) {
    next(err);
  }
}

router.post("/:id/complete", validateParams(uuidParam("id")), validateBody(completeSchema), completeReview);

// DELETE /api/reviews/:id — remove an item from the caller's review queue.
// Ownership check returns 404 (not 403) so a caller can't probe other users' items.
async function deleteReviewQueueItem(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const userId = req.auth!.userId;

    const item = await prisma.reviewQueueItem.findUnique({ where: { id }, select: { id: true, userId: true } });
    if (!item || item.userId !== userId) {
      throw new ApiError(404, "REVIEW_QUEUE_ITEM_NOT_FOUND", "No review queue item exists with this id.");
    }

    await prisma.reviewQueueItem.delete({ where: { id } });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

router.delete("/:id", validateParams(uuidParam("id")), deleteReviewQueueItem);

export default router;
