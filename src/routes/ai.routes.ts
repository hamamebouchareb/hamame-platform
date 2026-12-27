import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { requireVerifiedEmail } from "../middleware/requireVerifiedEmail";
import { limitAiCalls } from "../middleware/rateLimit";
import {
  computeLowBalance,
  getAiCreditBalance,
  refundAiCredit,
  reserveAiCredit,
  resolveAiCreditAllowances,
  ensureAiCreditBalance,
  findAiCreditUpgrade,
  formatCreditsExhaustedDetails,
  serializeReservationCredits,
} from "../lib/ai/credits";
import { GeminiError, isAnyAiProviderConfigured, redactKeyLike } from "../lib/ai/gemini";
import {
  ExplainAnswerError,
  explanationResponseSchema,
  generateAnswerExplanation,
  loadExplainQuestion,
  type ExplainAnswerStudentContext,
} from "../lib/ai/explain-answer";
import {
  GradeQrocError,
  generateQrocGrade,
  loadGradeQrocQuestion,
  resolveQrocReferenceAnswer,
} from "../lib/ai/grade-qroc";
import { generateStudyChatReply, studyChatRequestSchema, type StudyChatContext } from "../lib/ai/study-chat";
import { ApiError } from "../lib/errors";
import { validateBody } from "../middleware/validate";
import { prisma } from "../lib/prisma";
import { requireStudyQuestion } from "../lib/study-content";
import { requireQcmAccess, limitQcmBurst } from "../middleware/qcmGuard";
import { isSentryEnabled, Sentry } from "../lib/sentry";
import { resolveViewerUniversityId } from "../lib/university-scope";

// Logs a concise, key-redacted summary (no secrets, no PII) and attaches safe tags/context
// to Sentry so 502 AI_GENERATION_FAILED alerts surface the underlying ai_failure_reason.
function recordAiFailureDiagnostic(
  feature: "explain_answer" | "study_chat" | "grade_qroc",
  err: unknown,
  meta: { questionId?: string; unitId?: string | null }
): void {
  const reason =
    err instanceof ExplainAnswerError || err instanceof GradeQrocError
      ? err.reason
      : err instanceof GeminiError
        ? err.kind
        : "UNKNOWN";
  const message = redactKeyLike(err instanceof Error ? err.message : String(err)).slice(0, 300);
  const summary = {
    reason,
    message,
    ...(meta.questionId !== undefined ? { questionId: meta.questionId } : {}),
    ...(meta.unitId !== undefined ? { unitId: meta.unitId } : {}),
  };
  console.error(`[ai:${feature}] generation failed`, summary);
  if (isSentryEnabled()) {
    Sentry.setTag("ai_failure_reason", reason);
    Sentry.setTag("ai_feature", feature);
    Sentry.setContext("ai_failure", summary);
  }
}

// /api/ai/* — first mounted AI-tooling group. Section 4.14's contextual hints live under
// /api/sessions/:id/hints (session-bound), but the companion credit-balance read belongs
// here as a standalone, feature-agnostic view of the shared AI credit pool.
const router = Router();

router.use(requireAuth);

// GET /api/ai/credits — current AI credit balance for the authenticated student.
//
// Read-only from the caller's perspective (no credit consumed). Internally runs the same
// lazy bootstrap + daily-reset-if-stale path the hints reserve flow uses, via
// getAiCreditBalance in src/lib/ai/credits.ts, so the numbers match what the next AI
// request would actually charge against.
async function getCredits(req: Request, res: Response, next: NextFunction) {
  try {
    const balance = await getAiCreditBalance(prisma, req.auth!.userId);
    const upgrade = balance.isUnlimited ? null : await findAiCreditUpgrade(prisma, balance.dailyAllowance);
    res.status(200).json({
      dailyAllowance: balance.dailyAllowance,
      usedToday: balance.usedToday,
      remainingToday: balance.remainingToday,
      purchasedCredits: balance.purchasedCredits,
      totalAvailable: balance.totalAvailable,
      isUnlimited: balance.isUnlimited,
      resetAt: balance.resetAt.toISOString(),
      lowBalance: computeLowBalance(balance),
      upgrade,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/credits", getCredits);

// POST /api/ai/study-chat — one signed-in chat turn with the V2 study assistant
// (medspark.online ChatAI parity, approved gap list).
//
// Same guard sequence as the session hint (the two features share exactly one
// credit pool, one key gate, and one ai_interactions ledger):
//   1. request-validity guards first (shape, unit existence),
//   2. 503 AI_NOT_CONFIGURED (no key on the server — NOT a bug),
//   3. credit reserve BEFORE the model call, refund on ANY failure,
//   4. best-effort provenance row (feature: "study_chat").
// No body-paywall-free free chat: one turn = one credit, same pool as hints
// (BR-6), so the /ai/credits balance view also covers this feature.
type StudyChatBody = {
  messages: { role: "user"; content: string }[];
  unitId?: string | null;
};

async function studyChat(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const body = req.body as StudyChatBody;

    // Build the trusted study context BEFORE any cost, so a bad unitId reads as
    // a request-validity 404, never as a misleading "AI unavailable".
    let context: StudyChatContext | null = null;
    if (body.unitId) {
      const unit = await prisma.unit.findFirst({
        where: {
          id: body.unitId,
          module: { year: { faculty: { rolloutStatus: { in: ["beta", "live"] } } } },
        },
        select: {
          name: true,
          module: {
            select: {
              name: true,
              year: { select: { label: true, faculty: { select: { name: true } } } },
            },
          },
        },
      });
      if (!unit) throw new ApiError(404, "UNIT_NOT_FOUND", "No unit exists with this id.");
      context = {
        faculty: unit.module.year.faculty.name,
        year: unit.module.year.label,
        module: unit.module.name,
        unit: unit.name,
      };
    }

    if (!isAnyAiProviderConfigured()) {
      // 503, not 500 — an unconfigured dependency is not a bug. No credit is
      // consumed (the reserve would come after this gate anyway).
      throw new ApiError(
        503,
        "AI_NOT_CONFIGURED",
        "AI features are not configured on this server. No credit was used."
      );
    }

    const allowances = await resolveAiCreditAllowances(prisma, userId);
    await ensureAiCreditBalance(prisma, userId, allowances);

    const reservation = await reserveAiCredit(prisma, userId);
    if (!reservation.reserved) {
      throw new ApiError(
        429,
        "AI_CREDITS_EXHAUSTED",
        `No AI credits remaining today (${reservation.dailyAllowance} per day on your plan). Your balance resets at ${reservation.resetAt.toISOString()}.`,
        formatCreditsExhaustedDetails(reservation)
      );
    }

    let result: Awaited<ReturnType<typeof generateStudyChatReply>>;
    try {
      result = await generateStudyChatReply(
        body.messages.map((message) => ({ role: message.role, content: message.content })),
        context
      );
    } catch (err) {
      // A failed generation must not cost the student a credit.
      await refundAiCredit(prisma, userId, reservation);
      recordAiFailureDiagnostic("study_chat", err, { unitId: body.unitId ?? null });
      if (err instanceof GeminiError && err.kind === "QUOTA_EXHAUSTED") {
        // Free-tier quota is a real, retry-later state — never an auto-switch to a
        // paid model, never a charge.
        throw new ApiError(
          503,
          "AI_QUOTA_EXHAUSTED",
          "The AI provider's free quota is temporarily exhausted. No credit was used — please try again later."
        );
      }
      throw new ApiError(502, "AI_GENERATION_FAILED", "Chat generation failed. No credit was used.");
    }

    if (result.replyText.length === 0) {
      // Empty transcript from the model is a failed turn, not an empty state.
      await refundAiCredit(prisma, userId, reservation);
      recordAiFailureDiagnostic(
        "study_chat",
        new GeminiError("EMPTY_RESPONSE", "Study chat returned an empty reply."),
        { unitId: body.unitId ?? null }
      );
      throw new ApiError(502, "AI_GENERATION_FAILED", "Chat generation failed. No credit was used.");
    }

    // Best-effort provenance (same rationale as the hint handler).
    try {
      await prisma.aiInteraction.create({
        data: {
          userId,
          feature: "study_chat",
          contextRefType: body.unitId ? "unit" : "none",
          contextRefId: body.unitId ?? null,
          inputSummary: `turns=${body.messages.length} unit=${body.unitId ?? "-"} model=${result.model} promptVersion=${result.promptVersion}`,
          outputSummary: result.replyText.slice(0, 2000),
        },
      });
    } catch (err) {
      console.error(`[ai:study-chat] ai_interactions log failed for user ${userId}`, err);
    }

    res.status(200).json({
      reply: result.replyText,
      ...serializeReservationCredits(reservation),
    });
  } catch (err) {
    next(err);
  }
}

router.post("/study-chat", requireVerifiedEmail, limitAiCalls, validateBody(studyChatRequestSchema), studyChat);

// POST /api/ai/explain-answer — the on-demand "Explain this answer" generation for
// the question player's practice-mode feedback block.
//
// Guard sequence (each gate BEFORE the next, and every gate before any credit):
//   0. limitAiCalls burst friction (per IP per endpoint),
//   1. shape validation (questionId required, sessionId required),
//   2. 503 AI_NOT_CONFIGURED (Gemini key absent — NOT a bug, no credit used),
//   3. 404 unknown-or-hidden question (BR-2 approved + faculty rollout + FR-10a
//      university layering via loadExplainQuestion — hidden stays indistinguishable),
//   4. answer-evidence gate: the requester must have their OWN attempt row for this
//      session-question. The endpoint can therefore never become an oracle that
//      reveals correct answers for unanswered questions (server-side BR-4 mirror),
//   5. exam-mode gate: sessions still in-flight (completedAt null) never generate
//      explanations — mirrors HINT_NOT_ALLOWED_IN_EXAM_MODE,
//   6. credit reserve-then-generate with refund on ANY failure (one shared pool),
//   7. quota mapping: provider 429 → 503 AI_QUOTA_EXHAUSTED, no charge, no fallback.
// Question + reference content in the prompt come exclusively from the DB route in
// src/lib/ai/explain-answer.ts; the client never sends answer material.
const explainAnswerBodySchema = z.object({
  questionId: z.string().uuid(),
  sessionId: z.string().uuid(),
});

async function explainAnswer(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { questionId, sessionId } = req.body as z.infer<typeof explainAnswerBodySchema>;

    // All security gates run BEFORE any cache lookup or credit check so the
    // endpoint can never act as an oracle for hidden/unanswered/exam questions.
    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);
    const question = await loadExplainQuestion(prisma, questionId, viewerUniversityId);
    if (!question) {
      throw new ApiError(404, "QUESTION_NOT_FOUND", "No accessible question exists with this id.");
    }

    const sessionQuestion = await prisma.sessionQuestion.findFirst({
      where: { sessionId, questionId },
      select: { id: true, session: { select: { userId: true, mode: true, completedAt: true } } },
    });
    if (!sessionQuestion || sessionQuestion.session.userId !== userId) {
      throw new ApiError(
        403,
        "QUESTION_NOT_ANSWERED",
        "This explanation is available after answering the question in your own session."
      );
    }
    if (sessionQuestion.session.mode === "exam" && sessionQuestion.session.completedAt === null) {
      throw new ApiError(
        403,
        "EXAM_RESULTS_WITHHELD",
        "Exam explanations unlock when the exam is finished and results are revealed."
      );
    }
    const latestAttempt = await prisma.attempt.findFirst({
      where: { sessionQuestionId: sessionQuestion.id },
      orderBy: { answeredAt: "desc" },
      select: { selectedOptionIds: true, freeTextAnswer: true },
    });
    if (!latestAttempt) {
      throw new ApiError(
        403,
        "QUESTION_NOT_ANSWERED",
        "This explanation is available after answering the question in your own session."
      );
    }

    await requireStudyQuestion(prisma, userId, questionId);
    const selectedOptionIds = Array.isArray(latestAttempt.selectedOptionIds)
      ? latestAttempt.selectedOptionIds.filter((id): id is string => typeof id === "string")
      : [];
    const isCacheableChoice =
      (question.type === "QCS" || question.type === "QCM") && selectedOptionIds.length > 0;
    const selectionKey = isCacheableChoice ? [...selectedOptionIds].sort().join(",") : "qroc";

    // Cache lookup for QCS/QCM BEFORE reserving an AI credit (0 credits charged on hit).
    if (isCacheableChoice) {
      try {
        const cachedRow = await prisma.aiExplanationCache.findUnique({
          where: { questionId_selectionKey: { questionId, selectionKey } },
        });
        if (cachedRow) {
          const parsedCached = explanationResponseSchema.safeParse(cachedRow.explanationJson);
          if (parsedCached.success && parsedCached.data.directExplanation.length > 0) {
            try {
              await prisma.aiExplanationCache.update({
                where: { id: cachedRow.id },
                data: { hitCount: { increment: 1 } },
              });
            } catch (err) {
              console.warn(`[ai:explain-answer] cache hitCount update failed for question ${questionId}`, err);
            }
            const balance = await getAiCreditBalance(prisma, userId);
            res.status(200).json({
              explanation: parsedCached.data,
              cached: true,
              creditsRemainingToday: balance.remainingToday,
              dailyAllowance: balance.dailyAllowance,
              purchasedCredits: balance.purchasedCredits,
              isUnlimited: balance.isUnlimited,
              resetAt: balance.resetAt.toISOString(),
              creditSource: "cache",
            });
            return;
          }
        }
      } catch (err) {
        console.warn(`[ai:explain-answer] cache lookup failed for question ${questionId}`, err);
      }
    }

    if (!isAnyAiProviderConfigured()) {
      throw new ApiError(
        503,
        "AI_NOT_CONFIGURED",
        "AI features are not configured on this server. No credit was used."
      );
    }

    const selectedOptionTexts = question.options
      .filter((option) => selectedOptionIds.includes(option.id))
      .map((option) => option.bodyText);
    const attemptCount = await prisma.attempt.count({ where: { sessionQuestionId: sessionQuestion.id } });
    const studentContext: ExplainAnswerStudentContext = {
      selectedOptionIds,
      selectedOptionTexts,
      freeTextAnswer: latestAttempt.freeTextAnswer,
      attemptCount,
    };

    const allowances = await resolveAiCreditAllowances(prisma, userId);
    await ensureAiCreditBalance(prisma, userId, allowances);

    const reservation = await reserveAiCredit(prisma, userId);
    if (!reservation.reserved) {
      throw new ApiError(
        429,
        "AI_CREDITS_EXHAUSTED",
        `No AI credits remaining today (${reservation.dailyAllowance} per day on your plan). Your balance resets at ${reservation.resetAt.toISOString()}.`,
        formatCreditsExhaustedDetails(reservation)
      );
    }

    let generation: Awaited<ReturnType<typeof generateAnswerExplanation>>;
    try {
      generation = await generateAnswerExplanation(question, studentContext);
    } catch (err) {
      await refundAiCredit(prisma, userId, reservation);
      recordAiFailureDiagnostic("explain_answer", err, { questionId });
      if (err instanceof ExplainAnswerError) {
        if (err.reason === "QUOTA_EXHAUSTED") {
          throw new ApiError(
            503,
            "AI_QUOTA_EXHAUSTED",
            "The AI provider's free quota is temporarily exhausted. No credit was used — please try again later."
          );
        }
        if (err.reason === "NOT_CONFIGURED") {
          throw new ApiError(
            503,
            "AI_NOT_CONFIGURED",
            "AI features are not configured on this server. No credit was used."
          );
        }
        if (err.reason === "INVALID_REQUEST") {
          throw new ApiError(502, "AI_GENERATION_FAILED", "Explanation generation failed. No credit was used.");
        }
      }
      throw new ApiError(502, "AI_GENERATION_FAILED", "Explanation generation failed. No credit was used.");
    }

    if (generation.explanation.directExplanation.length === 0) {
      await refundAiCredit(prisma, userId, reservation);
      recordAiFailureDiagnostic(
        "explain_answer",
        new ExplainAnswerError("EMPTY_RESPONSE", "Explanation returned an empty directExplanation."),
        { questionId }
      );
      throw new ApiError(502, "AI_GENERATION_FAILED", "Explanation generation failed. No credit was used.");
    }

    // Best-effort cache write for QCS/QCM so future students with the same selection pay 0 credits.
    if (isCacheableChoice) {
      try {
        await prisma.aiExplanationCache.upsert({
          where: { questionId_selectionKey: { questionId, selectionKey } },
          update: {
            explanationJson: generation.explanation as unknown as Prisma.InputJsonValue,
            model: generation.model,
          },
          create: {
            questionId,
            selectionKey,
            explanationJson: generation.explanation as unknown as Prisma.InputJsonValue,
            model: generation.model,
          },
        });
      } catch (err) {
        console.warn(`[ai:explain-answer] cache upsert failed for question ${questionId}`, err);
      }
    }

    try {
      await prisma.aiInteraction.create({
        data: {
          userId,
          feature: "explain_answer",
          contextRefType: "question",
          contextRefId: questionId,
          inputSummary: `type=${question.type} attempts=${attemptCount} model=${generation.model}`,
          outputSummary: generation.explanation.directExplanation.slice(0, 2000),
        },
      });
    } catch (err) {
      console.error(`[ai:explain-answer] ai_interactions log failed for user ${userId}`, err);
    }

    res.status(200).json({
      explanation: generation.explanation,
      cached: false,
      ...serializeReservationCredits(reservation),
    });
  } catch (err) {
    next(err);
  }
}

router.post("/explain-answer", requireVerifiedEmail, limitAiCalls, validateBody(explainAnswerBodySchema), requireQcmAccess, limitQcmBurst, explainAnswer);

// POST /api/ai/grade-qroc — optional AI correction for a QROC question grounded
// strictly in the DB reference answer (modelAnswer || explanationRichtext).
// Never auto-overwrites Attempt.isCorrect; the student keeps final self-grade control.
export const gradeQrocBodySchema = z.object({
  sessionId: z.string().uuid(),
  questionId: z.string().uuid(),
});

export async function gradeQroc(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { sessionId, questionId } = req.body as z.infer<typeof gradeQrocBodySchema>;

    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);
    const question = await loadGradeQrocQuestion(prisma, questionId, viewerUniversityId);
    if (!question) {
      throw new ApiError(404, "QUESTION_NOT_FOUND", "No accessible question exists with this id.");
    }
    if (question.type !== "QROC") {
      throw new ApiError(400, "NOT_A_QROC_QUESTION", "AI QROC grading is only available for QROC questions.");
    }

    const sessionQuestion = await prisma.sessionQuestion.findFirst({
      where: { sessionId, questionId },
      select: { id: true, session: { select: { userId: true, mode: true, completedAt: true } } },
    });
    if (!sessionQuestion || sessionQuestion.session.userId !== userId) {
      throw new ApiError(
        403,
        "QUESTION_NOT_ANSWERED",
        "AI correction is available after answering the question in your own session."
      );
    }
    if (sessionQuestion.session.mode === "exam" && sessionQuestion.session.completedAt === null) {
      throw new ApiError(
        403,
        "EXAM_RESULTS_WITHHELD",
        "Exam corrections unlock when the exam is finished and results are revealed."
      );
    }

    const latestAttempt = await prisma.attempt.findFirst({
      where: { sessionQuestionId: sessionQuestion.id },
      orderBy: [{ answeredAt: "desc" }, { id: "desc" }],
      select: { id: true, freeTextAnswer: true },
    });
    if (!latestAttempt) {
      throw new ApiError(
        403,
        "QUESTION_NOT_ANSWERED",
        "AI correction is available after answering the question in your own session."
      );
    }

    await requireStudyQuestion(prisma, userId, questionId);

    const referenceAnswer = resolveQrocReferenceAnswer(question);
    const studentAnswer = (latestAttempt.freeTextAnswer ?? "").trim();

    if (!referenceAnswer) {
      throw new ApiError(
        422,
        "QROC_NO_REFERENCE_ANSWER",
        "Aucune réponse de référence n'est disponible pour cette QROC. Aucun crédit n'a été utilisé."
      );
    }
    if (!studentAnswer) {
      throw new ApiError(
        422,
        "QROC_EMPTY_ANSWER",
        "Votre réponse est vide : écrivez une réponse avant de demander la correction IA. Aucun crédit n'a été utilisé."
      );
    }

    if (!isAnyAiProviderConfigured()) {
      throw new ApiError(
        503,
        "AI_NOT_CONFIGURED",
        "AI features are not configured on this server. No credit was used."
      );
    }

    const allowances = await resolveAiCreditAllowances(prisma, userId);
    await ensureAiCreditBalance(prisma, userId, allowances);

    const reservation = await reserveAiCredit(prisma, userId);
    if (!reservation.reserved) {
      throw new ApiError(
        429,
        "AI_CREDITS_EXHAUSTED",
        `No AI credits remaining today (${reservation.dailyAllowance} per day on your plan). Your balance resets at ${reservation.resetAt.toISOString()}.`,
        formatCreditsExhaustedDetails(reservation)
      );
    }

    let generation: Awaited<ReturnType<typeof generateQrocGrade>>;
    try {
      generation = await generateQrocGrade(question, referenceAnswer, studentAnswer);
    } catch (err) {
      await refundAiCredit(prisma, userId, reservation);
      recordAiFailureDiagnostic("grade_qroc", err, { questionId });
      if (err instanceof GradeQrocError) {
        if (err.reason === "QUOTA_EXHAUSTED") {
          throw new ApiError(
            503,
            "AI_QUOTA_EXHAUSTED",
            "The AI provider's free quota is temporarily exhausted. No credit was used — please try again later."
          );
        }
        if (err.reason === "NOT_CONFIGURED") {
          throw new ApiError(
            503,
            "AI_NOT_CONFIGURED",
            "AI features are not configured on this server. No credit was used."
          );
        }
      }
      throw new ApiError(502, "AI_GENERATION_FAILED", "QROC AI correction failed. No credit was used.");
    }

    try {
      await prisma.aiInteraction.create({
        data: {
          userId,
          feature: "grade_qroc",
          contextRefType: "question",
          contextRefId: questionId,
          inputSummary: `session=${sessionId} verdict=${generation.grade.verdict} score=${generation.grade.scorePercent} model=${generation.model}`,
          outputSummary: generation.grade.feedback.slice(0, 2000),
        },
      });
    } catch (err) {
      console.error(`[ai:grade-qroc] ai_interactions log failed for user ${userId}`, err);
    }

    res.status(200).json({
      ...generation.grade,
      ...serializeReservationCredits(reservation),
    });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/grade-qroc",
  requireVerifiedEmail,
  limitAiCalls,
  validateBody(gradeQrocBodySchema),
  requireQcmAccess,
  limitQcmBurst,
  gradeQroc
);

export default router;
