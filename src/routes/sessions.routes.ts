import { randomUUID } from "node:crypto";
import { NextFunction, Request, Response, Router } from "express";
import { Prisma, Streak, StudySession } from "@prisma/client";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { paginationQuery, uuidParam } from "../lib/common-schemas";
import { requireAuth } from "../middleware/auth";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { buildQuestionWhere } from "../lib/question-filters";
import { isExamAnswerExpired } from "../lib/exam-deadline";
import { sortQuestionIdsByKey } from "../lib/session-sort";
import { computeSessionScore, isAutoGradableType } from "../lib/scoring";
import { shuffle } from "../lib/shuffle";
import { awardSessionPoints } from "../lib/points";
import { batchCreateFlashcardsFromQuestions } from "../lib/flashcard-from-question";
import {
  FREE_MAX_MODULES,
  FREE_MAX_SESSION_SIZE,
  SLUG_TO_SITTING_FACULTY,
  buildEntitledQuestionPrismaFilter,
  checkRequestedFacultyAccess,
  getUserEntitlements,
  hasAnyPaidEntitlement,
  hasFullFacultyAccess,
  isAnnalesFreeScope,
  isFacultyEntitled,
  isQuestionEntitled,
  nextUtcDay,
  questionsUsedToday,
  utcDay,
} from "../lib/entitlements";
import { checkAndAwardBadges, notifyBadgeEarned } from "../lib/badge-awards";
import { isAiConfigured } from "../lib/ai/anthropic";
import {
  ContextualHintError,
  HINTABLE_QUESTION_TYPES,
  generateContextualHint,
  loadHintPersonalization,
  loadHintQuestion,
} from "../lib/ai/contextual-hint";
import {
  ensureAiCreditBalance,
  refundAiCredit,
  reserveAiCredit,
  resolveAiCreditAllowances,
} from "../lib/ai/credits";

// docs/hamame_api_contract.md — "Question Bank & Sessions" section (session lifecycle).
// All session endpoints act on the current user's own sessions, so all require auth.
const router = Router();

router.use(requireAuth);

// StudySession.score is a Prisma Decimal — left un-converted, it serializes to a JSON
// string rather than a number, which is surprising for a percentage. Normalize to a
// plain number (or null) everywhere it's returned.
function serializeScore(score: { toNumber: () => number } | null): number | null {
  return score === null ? null : score.toNumber();
}

// Streak bookkeeping (FR-?? gamification, V1 streaks only — see src/routes/streaks.routes.ts).
// Dates are compared at day granularity in UTC, ignoring time-of-day, matching
// Streak.lastActiveDate's @db.Date column type.
function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

// Single atomic SQL upsert for Streak (1 DB round-trip instead of findUnique + upsert).
async function updateStreakForUser(tx: Prisma.TransactionClient, userId: string): Promise<Streak> {
  const today = startOfUtcDay(new Date());
  const [row] = await tx.$queryRaw<
    Array<{
      user_id: string;
      current_streak_days: number;
      longest_streak_days: number;
      last_active_date: Date;
      daily_goal_minutes: number;
    }>
  >`
    INSERT INTO "streaks" ("user_id", "current_streak_days", "longest_streak_days", "last_active_date")
    VALUES (${userId}::uuid, 1, 1, ${today}::date)
    ON CONFLICT ("user_id") DO UPDATE SET
      "current_streak_days" = CASE
        WHEN (${today}::date - "streaks"."last_active_date") <= 0 THEN "streaks"."current_streak_days"
        WHEN (${today}::date - "streaks"."last_active_date") = 1 THEN "streaks"."current_streak_days" + 1
        ELSE 1
      END,
      "longest_streak_days" = GREATEST(
        "streaks"."longest_streak_days",
        CASE
          WHEN (${today}::date - "streaks"."last_active_date") <= 0 THEN "streaks"."current_streak_days"
          WHEN (${today}::date - "streaks"."last_active_date") = 1 THEN "streaks"."current_streak_days" + 1
          ELSE 1
        END
      ),
      "last_active_date" = ${today}::date
    RETURNING "user_id", "current_streak_days", "longest_streak_days", "last_active_date", "daily_goal_minutes"`;

  return {
    userId: row!.user_id,
    currentStreakDays: row!.current_streak_days,
    longestStreakDays: row!.longest_streak_days,
    lastActiveDate: row!.last_active_date,
    dailyGoalMinutes: row!.daily_goal_minutes,
  };
}

// Fetches a session and enforces that it belongs to the requesting user. Shared by
// every endpoint below since they all act on "the current user's own session".
async function requireOwnedSession(sessionId: string, userId: string): Promise<StudySession> {
  const session = await prisma.studySession.findUnique({ where: { id: sessionId } });
  if (!session) {
    throw new ApiError(404, "SESSION_NOT_FOUND", "No session exists with this id.");
  }
  if (session.userId !== userId) {
    throw new ApiError(403, "FORBIDDEN", "This session does not belong to you.");
  }
  return session;
}

// Full session + ordered questions/options for creation and detail responses. Never
// selects Question.explanationRichtext/aiEnhancedExplanation or
// QuestionOption.isCorrect — those only ever appear in practice-mode answer feedback
// (submitAnswer) or the post-submission results endpoint (getSessionResults).
function loadSessionWithQuestions(sessionId: string) {
  return prisma.studySession.findUnique({
    where: { id: sessionId },
    include: {
      sessionQuestions: {
        orderBy: { presentedOrder: "asc" },
        include: {
          question: {
            select: {
              id: true,
              unitId: true,
              type: true,
              source: true,
              difficulty: true,
              bodyRichtext: true,
              // P5 player chips: unit/module labels + sitting metadata. No new
              // schema — examYear/sittingLabel came from Phase 1; the paper-number
              // suffix (e.g. "2019 EMD N°1") already fits the free-text sittingLabel field.
              examYear: true,
              sittingLabel: true,
              category: true,
              subcategory: true,
              period: true,
              // moduleId is part of the derived config echo below (Question has no
              // moduleId column — questions attach at unit level).
              unit: { select: { name: true, moduleId: true, module: { select: { name: true } } } },
              // orderIndex = the paper's own letter (A=0…), which explanations
              // cite; the presented order is the shuffled option_order snapshot.
              options: { orderBy: { orderIndex: "asc" }, select: { id: true, bodyText: true, orderIndex: true } },
              clinicalCaseParts: {
                orderBy: { partOrder: "asc" },
                select: { id: true, partOrder: true, promptText: true },
              },
            },
          },
        },
      },
    },
  });
}

type SessionWithQuestions = NonNullable<Awaited<ReturnType<typeof loadSessionWithQuestions>>>;

// Re-orders a question's options per the session_questions.option_order snapshot
// (BR-4: option order is randomized once, per attempt, at session-creation time — not
// re-shuffled on every read). Falls back to the stored (select) order if the snapshot
// is missing or stale relative to the current option set.
function reorderOptions<T extends { id: string }>(options: T[], optionOrder: Prisma.JsonValue): T[] {
  if (!Array.isArray(optionOrder)) {
    return options;
  }
  const byId = new Map(options.map((option) => [option.id, option]));
  const orderedIds = optionOrder.filter((entry): entry is string => typeof entry === "string" && byId.has(entry));
  const ordered = orderedIds.map((optionId) => byId.get(optionId)!);
  const remaining = options.filter((option) => !orderedIds.includes(option.id));
  return [...ordered, ...remaining];
}

function formatSessionForResponse(session: SessionWithQuestions) {
  // Derived creation-config echo ("repeat my last quiz", no schema change):
  // mode/timeLimit/resultSort/showStats are stored columns;
  // scope is reconstructed from the questions actually SERVED, not the original
  // request filters — so an empty-pool session echoes empty arrays, and a session
  // built from moduleIds A+B that only drew from A echoes [A] (what was real).
  const config = {
    mode: session.mode,
    size: session.sessionQuestions.length,
    timeLimitSeconds: session.timeLimitSeconds,
    resultSort: session.resultSort,
    showStats: session.showStats,
    questionTypes: [...new Set(session.sessionQuestions.map((sq) => sq.question.type))],
    moduleIds: [
      ...new Set(
        session.sessionQuestions
          .map((sq) => sq.question.unit.moduleId)
          .filter((moduleId): moduleId is string => moduleId !== null)
      ),
    ],
    unitIds: [...new Set(session.sessionQuestions.map((sq) => sq.question.unitId))],
  };
  return {
    id: session.id,
    name: session.name,
    mode: session.mode,
    isOfficialMock: session.isOfficialMock,
    timeLimitSeconds: session.timeLimitSeconds,
    resultSort: session.resultSort,
    showStats: session.showStats,
    startedAt: session.startedAt,
    completedAt: session.completedAt,
    score: serializeScore(session.score),
    config,
    questions: session.sessionQuestions.map((sessionQuestion) => ({
      sessionQuestionId: sessionQuestion.id,
      presentedOrder: sessionQuestion.presentedOrder,
      question: {
        id: sessionQuestion.question.id,
        unitId: sessionQuestion.question.unitId,
        type: sessionQuestion.question.type,
        source: sessionQuestion.question.source,
        difficulty: sessionQuestion.question.difficulty,
        bodyRichtext: sessionQuestion.question.bodyRichtext,
        examYear: sessionQuestion.question.examYear,
        sittingLabel: sessionQuestion.question.sittingLabel,
        category: sessionQuestion.question.category,
        subcategory: sessionQuestion.question.subcategory,
        period: sessionQuestion.question.period,
        unitName: sessionQuestion.question.unit.name,
        moduleName: sessionQuestion.question.unit.module.name,
      },
      options: reorderOptions(sessionQuestion.question.options, sessionQuestion.optionOrder),
      clinicalCaseParts: sessionQuestion.question.clinicalCaseParts,
    })),
  };
}

// POST /api/sessions — create session (mode, filters, size), FR-15/16.
//
// Contract extras (FR-15/16):
//   sort      — 'random' (default, BR-4) | 'by_year' | 'by_course'. Ordering applies to
//               the SELECTED pool only: candidates are shuffled first, then grouped by
//               curriculum key (year order_index; +module order_index for by_course),
//               preserving the shuffled order inside each group so BR-4 randomness
//               survives within groups while groups themselves follow the chosen order.
//   examMode  — boolean switch form of mode (contract param). When both are sent, the
//               explicit boolean wins over `mode`.
//   showStats — persisted and echoed so the results surface can gate its detailed
//               accuracy/breakdown section (plain score when false).
const createSessionSchema = z.object({
  name: z.string().min(1),
  mode: z.enum(["practice", "exam"]),
  facultyId: z.string().uuid().optional(),
  facultyIds: z.array(z.string().uuid()).max(50).optional(),
  questionIds: z.array(z.string().uuid()).min(1).max(5000).optional(),
  yearId: z.string().uuid().optional(),
  moduleIds: z.array(z.string().uuid()).optional(),
  unitIds: z.array(z.string().uuid()).optional(),
  questionTypes: z.array(z.enum(["QCM", "QCS", "QROC", "CLINICAL_CASE"])).optional(),
  source: z.enum(["official_exam", "hamame_authored", "ai_generated", "mixed"]).optional(),
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
  // Exam-sitting scope (past-exam picker + period filter). Passed straight into the
  // shared buildQuestionWhere — the candidate-pool query itself needed no other change.
  examYear: z.number().int().min(1000).max(9999).optional(),
  examYears: z.array(z.number().int().min(1000).max(9999)).max(60).optional(),
  examYearFrom: z.number().int().min(1000).max(9999).optional(),
  examYearTo: z.number().int().min(1000).max(9999).optional(),
  hasExamYear: z.boolean().optional(),
  sittingLabel: z.string().min(1).max(120).optional(),
  sittingFaculty: z.string().min(1).max(120).optional(),
  sittingFaculties: z.array(z.string().min(1).max(120)).max(50).optional(),
  packKey: z.string().min(1).max(120).optional(),
  annalesFaculty: z
    .object({
      facultyId: z.string().uuid(),
      sittingFaculty: z.string().min(1).max(120),
    })
    .optional(),
  yearLabel: z.string().min(1).max(60).optional(),
  yearLabels: z.array(z.string().min(1).max(60)).max(20).optional(),
  // Specialty/topic/paper facets (migration 20261106000000).
  // Singular + plural both accepted; singular wins inside buildQuestionWhere.
  category: z.string().min(1).max(120).optional(),
  categories: z.array(z.string().min(1).max(120)).optional(),
  excludeCategories: z.array(z.string().min(1).max(120)).max(50).optional(),
  subcategory: z.string().min(1).max(120).optional(),
  subcategories: z.array(z.string().min(1).max(120)).optional(),
  period: z.string().min(1).max(120).optional(),
  periods: z.array(z.string().min(1).max(120)).optional(),
  // Pack quick-filters: draw only questions the user has not answered yet, or
  // only questions whose newest attempt by this user was graded incorrect.
  onlyUnanswered: z.boolean().optional().default(false),
  onlyIncorrect: z.boolean().optional().default(false),
  onlyFavorites: z.boolean().optional().default(false),
  size: z.number().int().min(1).max(5000),
  isOfficialMock: z.boolean().optional().default(false),
  timeLimitSeconds: z.number().int().min(1).optional(),
  sort: z.enum(["by_year", "by_course", "random"]).optional().default("random"),
  examMode: z.boolean().optional(),
  showStats: z.boolean().optional().default(true),
});

// Session-construction parameters shared by POST /api/sessions and the
// simulation start endpoint (POST /api/simulations/:id/start). The route
// handler below only validates + normalizes; every DB behavior lives in
// buildSessionForUser so the two entry points cannot drift (same faculty and
// university gates, same BR-4 shuffle, same transaction shape).
export interface BuildSessionParams {
  name: string;
  mode: "practice" | "exam";
  facultyId?: string;
  facultyIds?: string[];
  questionIds?: string[];
  yearId?: string;
  moduleIds?: string[];
  unitIds?: string[];
  questionTypes?: ("QCM" | "QCS" | "QROC" | "CLINICAL_CASE")[];
  source?: "official_exam" | "hamame_authored" | "ai_generated";
  dateFrom?: Date;
  dateTo?: Date;
  examYear?: number;
  examYears?: number[];
  examYearFrom?: number;
  examYearTo?: number;
  hasExamYear?: boolean;
  sittingLabel?: string;
  sittingFaculty?: string;
  sittingFaculties?: string[];
  packKey?: string;
  annalesFaculty?: { facultyId: string; sittingFaculty: string };
  yearLabel?: string;
  yearLabels?: string[];
  category?: string;
  categories?: string[];
  excludeCategories?: string[];
  subcategory?: string;
  subcategories?: string[];
  period?: string;
  periods?: string[];
  onlyUnanswered?: boolean;
  onlyIncorrect?: boolean;
  onlyFavorites?: boolean;
  size: number;
  isOfficialMock?: boolean;
  timeLimitSeconds?: number;
  sort?: "by_year" | "by_course" | "random";
  showStats?: boolean;
  // Scheduled simulations are exempt from the free-plan daily question limit.
  enforceDailyLimit?: boolean;
}

export async function buildSessionForUser(userId: string, params: BuildSessionParams) {
  const {
    name,
    mode,
    facultyId,
    facultyIds,
    questionIds,
    yearId,
    moduleIds,
    unitIds,
    questionTypes,
    source,
    dateFrom,
    dateTo,
    examYear,
    examYears,
    examYearFrom,
    examYearTo,
    hasExamYear,
    sittingLabel,
    sittingFaculty,
    sittingFaculties: rawSittingFaculties,
    packKey,
    annalesFaculty,
    yearLabel,
    yearLabels,
    category,
    categories,
    excludeCategories,
    subcategory,
    subcategories,
    period,
    periods,
    onlyUnanswered = false,
    onlyIncorrect = false,
    onlyFavorites = false,
    size,
    isOfficialMock = false,
    timeLimitSeconds,
    sort = "random",
    showStats = true,
    enforceDailyLimit = true,
  } = params;

  if (unitIds && unitIds.length > 0) {
    // Same faculty-visibility gate as buildQuestionWhere below: a unit under a hidden
    // ('planned') faculty is indistinguishable from a missing one, so the requested
    // scope must resolve through the same unit -> module -> year -> faculty traversal
    // before the session is allowed to reference it.
    const existingUnits = await prisma.unit.findMany({
      where: {
        id: { in: unitIds },
        module: { year: { faculty: { rolloutStatus: { in: ["beta", "live"] } } } },
      },
      select: { id: true },
    });
    if (existingUnits.length !== unitIds.length) {
      throw new ApiError(404, "UNIT_NOT_FOUND", "One or more requested unitIds do not exist.");
    }
  }

  // 1. Resolve user university scope + entitlement context in a single DB round-trip
  // (replaces 6-7 sequential calls across resolveViewerUniversityId, resolvePremiumScope,
  // and resolveDailyQuestionPolicy).
  const sittingFaculties =
    sittingFaculty && (!rawSittingFaculties || rawSittingFaculties.length === 0)
      ? [sittingFaculty]
      : rawSittingFaculties;

  // 1. Resolve viewer university + unified pack/subscription entitlements.
  const viewerRow = await prisma.user.findUnique({
    where: { id: userId },
    select: { universityId: true },
  });
  const viewerUniversityId = viewerRow?.universityId ?? null;
  const entitlements = enforceDailyLimit ? await getUserEntitlements(prisma, userId) : null;

  // 1b. Enforce pack faculty lock server-side: any paid / faculty-specific pack
  // (e.g. residanat-fac-setif or DB Pack with sittingFaculty) rejects queries for another faculty.
  if (packKey && !packKey.startsWith("annales-")) {
    let lockedSlug: string | null = null;
    let lockedSitting: string | null = null;
    if (packKey.startsWith("residanat-fac-")) {
      lockedSlug = packKey.slice("residanat-".length);
      lockedSitting = SLUG_TO_SITTING_FACULTY[lockedSlug] ?? null;
    } else {
      const dbPack = await prisma.pack.findUnique({
        where: { slug: packKey },
        select: { isFreeAnnales: true, sittingFaculty: true, year: { select: { faculty: { select: { slug: true } } } } },
      });
      if (dbPack && !dbPack.isFreeAnnales) {
        lockedSitting = dbPack.sittingFaculty ?? null;
        lockedSlug = dbPack.year?.faculty?.slug ?? null;
      }
    }
    if (lockedSitting && sittingFaculties && sittingFaculties.some((f) => f.toLowerCase() !== lockedSitting!.toLowerCase())) {
      throw new ApiError(
        403,
        "PACK_REQUIRED",
        `Ce pack est strictement limité à la faculté ${lockedSitting}.`
      );
    }
    if (lockedSlug) {
      const expectedFac = await prisma.faculty.findFirst({
        where: { slug: lockedSlug },
        select: { id: true },
      });
      const requestedFacIds = facultyId ? [facultyId] : facultyIds ?? [];
      if (expectedFac && requestedFacIds.length > 0 && requestedFacIds.some((fid) => fid !== expectedFac.id)) {
        throw new ApiError(
          403,
          "PACK_REQUIRED",
          "Ce pack est strictement limité à sa propre faculté."
        );
      }
    }
  }

  // 1b-bis. Enforce strict (Faculty AND Year) entitlement rules across ALL sessions
  // (including standalone Session personnalisée without packKey):
  // - Free users may practise Annales Gratuit and Free Externat within their 20 Qs/day + ad bonus
  //   quota (max 1 module, max 20 Qs/session, smart filters locked, explanations locked).
  // - Scoped Pack holders are strictly restricted to their unlocked (Year + Faculty) / Résidanat tuples.
  let effectiveYearLabel = yearLabel;
  if (!effectiveYearLabel && yearId && enforceDailyLimit && entitlements && !hasFullFacultyAccess(entitlements)) {
    const yr = await prisma.year.findUnique({ where: { id: yearId }, select: { label: true } });
    effectiveYearLabel = yr?.label;
  }

  if (enforceDailyLimit && entitlements && !hasFullFacultyAccess(entitlements)) {
    const deniedMsg = checkRequestedFacultyAccess(entitlements, {
      facultyId,
      facultyIds,
      sittingFaculty,
      sittingFaculties,
      sittingLabel,
      packKey,
      hasExamYear,
      yearLabel: effectiveYearLabel,
      yearLabels,
      yearId,
      moduleIds,
    });
    if (deniedMsg) {
      throw new ApiError(403, "PACK_REQUIRED", deniedMsg);
    }
  }

  // 1c. Determine whether the requested session scope is covered by the user's active
  // paid entitlements (Full Pro, or active paid pack/subscription covering this exact tuple).
  const isUnlimited = !enforceDailyLimit || Boolean(entitlements && hasFullFacultyAccess(entitlements));
  const requestedFacultyIds = [
    ...(annalesFaculty?.facultyId ? [annalesFaculty.facultyId] : []),
    ...(facultyId ? [facultyId] : facultyIds ?? []),
  ];
  const requestedModuleIds = moduleIds ?? [];
  const requestedCategories = category ? [category] : categories ?? [];

  let isRequestedScopeEntitled = isUnlimited;
  if (!isRequestedScopeEntitled && entitlements && hasAnyPaidEntitlement(entitlements)) {
    const isFreeAnnalesReq = isAnnalesFreeScope({ packKey, hasExamYear, yearLabel: effectiveYearLabel });
    if (!isFreeAnnalesReq) {
      // checkRequestedFacultyAccess above already verified the requested scope is covered by
      // `entitlements.grants`, and `buildEntitledQuestionPrismaFilter` below constrains the
      // candidate pool strictly to those unlocked (Faculty AND Year) tuples.
      isRequestedScopeEntitled = true;
    } else {
      // Paid Pack holder browsing Annales Gratuit: entitled only if their Résidanat grant
      // covers all requested Résidanat faculties (never unlocked by an Externat pack).
      const hasResAll = entitlements.grants.some((g) => g.kind === "residanat_all");
      if (hasResAll) {
        isRequestedScopeEntitled = true;
      } else if (requestedFacultyIds.length > 0) {
        isRequestedScopeEntitled = requestedFacultyIds.every((fid) =>
          isFacultyEntitled(entitlements, { facultyId: fid, yearLabel: "Résidanat" })
        );
      } else if (packKey && packKey.startsWith("annales-fac-")) {
        const slug = packKey.slice("annales-".length);
        isRequestedScopeEntitled = entitlements.grants.some(
          (g) => g.kind === "residanat_faculty" && g.facultySlug === slug
        );
      }
    }
  }

  // Enforce smart-filter gate (onlyIncorrect / onlyUnanswered / onlyFavorites) server-side.
  if (enforceDailyLimit && (onlyIncorrect || onlyUnanswered || onlyFavorites) && !isRequestedScopeEntitled) {
    throw new ApiError(
      403,
      "PACK_REQUIRED",
      "Les filtres intelligents (erreurs, non répondues, favoris) nécessitent un pack actif ou l'abonnement Pro."
    );
  }

  // Enforce free-tier multi-module mixing & max 20 questions/session on non-entitled scopes.
  let effectiveSize = size;
  if (enforceDailyLimit && !isRequestedScopeEntitled) {
    if (requestedModuleIds.length > FREE_MAX_MODULES || requestedCategories.length > FREE_MAX_MODULES) {
      throw new ApiError(
        403,
        "PACK_REQUIRED",
        `Le mode gratuit est limité à ${FREE_MAX_MODULES} module par session. Passez à un pack ou Pro pour combiner plusieurs modules.`
      );
    }
    effectiveSize = Math.min(size, FREE_MAX_SESSION_SIZE);
  }

  const needsDailyLimitCheck = enforceDailyLimit && !isRequestedScopeEntitled;
  const dailyLimit = entitlements?.dailyQuotaLimit ?? 0;
  const coveredYearId = entitlements?.unlockedYearIds[0] ?? null;

  // Only load per-candidate scope metadata when a paid Pack holder plays a mixed-faculty
  // Annales Gratuit session so questions from their own Résidanat faculty don't consume daily quota.
  const needEntitlementMeta =
    needsDailyLimitCheck && Boolean(entitlements && hasAnyPaidEntitlement(entitlements));

  // 2. Pack quick-filters (onlyIncorrect / onlyUnanswered) resolved before candidate fetch
  // so onlyIncorrect pushes its small ID list straight into the indexed WHERE clause.
  let answeredIds: Set<string> | null = null;
  let effectiveQuestionIds = questionIds;
  if (onlyUnanswered || onlyIncorrect) {
    const latestRows = await prisma.$queryRaw<{ question_id: string; is_correct: boolean | null }[]>`
      SELECT DISTINCT ON (sq.question_id)
        sq.question_id,
        a.is_correct
      FROM attempts a
      INNER JOIN session_questions sq ON sq.id = a.session_question_id
      INNER JOIN study_sessions s ON s.id = sq.session_id
      WHERE s.user_id = ${userId}::uuid
      ORDER BY sq.question_id, a.answered_at DESC`;
    if (onlyIncorrect) {
      const incorrectSet = new Set<string>();
      for (const r of latestRows) {
        if (r.is_correct === false) incorrectSet.add(r.question_id);
      }
      if (effectiveQuestionIds) {
        effectiveQuestionIds = effectiveQuestionIds.filter((qid) => incorrectSet.has(qid));
      } else {
        effectiveQuestionIds = [...incorrectSet];
      }
      if (effectiveQuestionIds.length === 0) {
        throw new ApiError(400, "NO_MATCHING_QUESTIONS", "Aucune question ne correspond à ce filtre.");
      }
    } else if (onlyUnanswered) {
      answeredIds = new Set(latestRows.map((r) => r.question_id));
    }
  }

  const baseWhere = buildQuestionWhere({
    ids: effectiveQuestionIds,
    unitIds,
    moduleIds,
    yearId,
    facultyId,
    facultyIds,
    types: questionTypes,
    source,
    dateFrom,
    dateTo,
    examYear,
    examYears,
    examYearFrom,
    examYearTo,
    hasExamYear,
    sittingLabel,
    sittingFaculties,
    annalesFaculty,
    yearLabel,
    yearLabels,
    category,
    categories,
    excludeCategories,
    subcategory,
    subcategories,
    period,
    periods,
    viewerUniversityId,
  });
  const entitlementFilter =
    enforceDailyLimit && entitlements
      ? buildEntitledQuestionPrismaFilter(entitlements, {
          packKey,
          hasExamYear,
          yearLabel: effectiveYearLabel,
          yearLabels,
          facultyId,
          facultyIds,
        })
      : null;
  const where: Prisma.QuestionWhereInput = entitlementFilter
    ? { AND: [baseWhere, entitlementFilter] }
    : baseWhere;

  // 3. Fast candidate sampling: fetch ONLY lightweight { id } (plus scope metadata only
  // when mixed-faculty Annales quota accounting needs per-question entitlement evaluation).
  type CandidateRow = {
    id: string;
    sittingLabel?: string | null;
    unit?: {
      moduleId: string;
      module: { yearId: string; year: { label: string; facultyId: string } };
    };
  };
  let candidates: CandidateRow[];
  const fetchCandidates = (args: {
    where: Prisma.QuestionWhereInput;
    orderBy?: Prisma.QuestionOrderByWithRelationInput;
    take?: number;
  }): Promise<CandidateRow[]> =>
    needEntitlementMeta
      ? prisma.question.findMany({
          ...args,
          select: {
            id: true,
            sittingLabel: true,
            unit: {
              select: {
                moduleId: true,
                module: { select: { yearId: true, year: { select: { label: true, facultyId: true } } } },
              },
            },
          },
        })
      : prisma.question.findMany({ ...args, select: { id: true } });

  const hasSelectiveFilter = Boolean(
    (unitIds && unitIds.length > 0) ||
      (moduleIds && moduleIds.length > 0) ||
      yearId ||
      yearLabel ||
      (yearLabels && yearLabels.length > 0) ||
      examYear !== undefined ||
      (examYears && examYears.length > 0) ||
      examYearFrom !== undefined ||
      examYearTo !== undefined ||
      sittingLabel ||
      (sittingFaculties && sittingFaculties.length > 0) ||
      annalesFaculty ||
      category ||
      (categories && categories.length > 0) ||
      subcategory ||
      (subcategories && subcategories.length > 0) ||
      period ||
      (periods && periods.length > 0)
  );

  if (effectiveQuestionIds && effectiveQuestionIds.length > 0) {
    candidates = await fetchCandidates({ where });
    if (onlyIncorrect && candidates.length === 0) {
      throw new ApiError(400, "NO_MATCHING_QUESTIONS", "Aucune question ne correspond à ce filtre.");
    }
  } else if (hasSelectiveFilter) {
    // Selective filters already hit secondary indexes (status+category, status+unit_id,
    // exam_year, etc.). Avoid `ORDER BY id ASC` here so Postgres doesn't walk the 117k-row
    // PK btree looking for matching rows.
    const extraForUnanswered = answeredIds ? answeredIds.size : 0;
    const boundedTake = Math.min(Math.max(size * 6, 1000), Math.max(size, 5000)) + extraForUnanswered;
    let pool: CandidateRow[] = await fetchCandidates({
      where,
      take: boundedTake,
    });
    if (answeredIds && answeredIds.size > 0) {
      pool = pool.filter((q) => !answeredIds!.has(q.id));
    }
    candidates = pool;
    if (onlyUnanswered && candidates.length === 0) {
      throw new ApiError(400, "NO_MATCHING_QUESTIONS", "Aucune question ne correspond à ce filtre.");
    }
  } else {
    const pivot = randomUUID();
    const extraForUnanswered = answeredIds ? answeredIds.size : 0;
    const poolLimit = Math.min(Math.max(size * 4, 400), Math.max(size, 2000)) + extraForUnanswered;

    let pool: CandidateRow[] = await fetchCandidates({
      where: { AND: [where, { id: { gte: pivot } }] },
      orderBy: { id: "asc" },
      take: poolLimit,
    });
    if (answeredIds && answeredIds.size > 0) {
      pool = pool.filter((q) => !answeredIds!.has(q.id));
    }
    if (pool.length < size) {
      const wrapTake = Math.max(poolLimit - pool.length, size) + extraForUnanswered;
      let wrap: CandidateRow[] = await fetchCandidates({
        where: { AND: [where, { id: { lt: pivot } }] },
        orderBy: { id: "asc" },
        take: wrapTake,
      });
      if (answeredIds && answeredIds.size > 0) {
        wrap = wrap.filter((q) => !answeredIds!.has(q.id));
      }
      pool = [...pool, ...wrap];
    }
    candidates = pool;
    if (onlyUnanswered && candidates.length === 0) {
      throw new ApiError(400, "NO_MATCHING_QUESTIONS", "Aucune question ne correspond à ce filtre.");
    }
  }

  const shuffled = shuffle(candidates);

  let session: StudySession;
  let sessionQuestionRows: Array<{
    id: string;
    questionId: string;
    presentedOrder: number;
    optionOrder?: string[];
  }>;
  let dailyQuestions: {
    limit: number;
    usedToday: number;
    remaining: number;
    isUnlimited: boolean;
    premiumYearId: string | null;
    limitedBySize: boolean;
  } | null;

  if (!needsDailyLimitCheck) {
    // Fast path (unlimited / admin / simulations): no advisory lock or interactive
    // $transaction needed — fetch options once, then insert study_sessions +
    // session_questions in a single nested Prisma write (saves 3+ DB round-trips).
    let selected = shuffled.slice(0, size);
    selected = await orderSelectedQuestions(prisma, selected, sort);

    const optionsByQuestionId = new Map<string, string[]>();
    if (selected.length > 0) {
      const optionRows = await prisma.questionOption.findMany({
        where: { questionId: { in: selected.map((q) => q.id) } },
        select: { id: true, questionId: true },
      });
      for (const opt of optionRows) {
        let list = optionsByQuestionId.get(opt.questionId);
        if (!list) {
          list = [];
          optionsByQuestionId.set(opt.questionId, list);
        }
        list.push(opt.id);
      }
    }

    sessionQuestionRows = selected.map((question, index) => {
      const optIds = optionsByQuestionId.get(question.id);
      return {
        id: randomUUID(),
        questionId: question.id,
        presentedOrder: index,
        optionOrder: optIds && optIds.length > 0 ? shuffle(optIds) : undefined,
      };
    });

    session = await prisma.studySession.create({
      data: {
        userId,
        name,
        mode,
        isOfficialMock,
        timeLimitSeconds,
        resultSort: sort,
        showStats,
        startedAt: new Date(),
        ...(sessionQuestionRows.length > 0
          ? { sessionQuestions: { createMany: { data: sessionQuestionRows } } }
          : {}),
      },
    });

    dailyQuestions = enforceDailyLimit
      ? {
          limit: dailyLimit,
          usedToday: 0,
          remaining: dailyLimit,
          isUnlimited,
          premiumYearId: coveredYearId,
          limitedBySize: selected.length < Math.min(size, shuffled.length),
        }
      : null;
  } else {
    const txResult = await prisma.$transaction(async (tx) => {
      // Serializes concurrent session builds for this user so two requests can't
      // both spend the same remaining daily questions.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`daily-questions:${userId}`}))`;
      const usedToday = await questionsUsedToday(tx, userId);
      let remaining = Math.max(dailyLimit - usedToday, 0);
      let limitedCount = 0;
      let selected: CandidateRow[] = [];
      for (const question of shuffled) {
        if (selected.length >= effectiveSize) break;
        const isCovered = Boolean(
          needEntitlementMeta &&
            entitlements &&
            question.unit &&
            isQuestionEntitled(entitlements, {
              yearId: question.unit.module.yearId,
              yearLabel: question.unit.module.year.label,
              moduleId: question.unit.moduleId,
              facultyId: question.unit.module.year.facultyId,
              sittingLabel: question.sittingLabel,
            })
        );
        if (isCovered) {
          selected.push(question);
        } else if (remaining > 0) {
          selected.push(question);
          remaining -= 1;
          limitedCount += 1;
        }
      }
      if (selected.length === 0 && shuffled.length > 0) {
        throw new ApiError(
          403,
          "DAILY_QUESTION_LIMIT",
          `You have used your ${dailyLimit} free questions for today. Upgrade to Premium for unlimited questions in your year.`,
          { limit: dailyLimit, usedToday, resetAt: nextUtcDay().toISOString() }
        );
      }
      if (limitedCount > 0) {
        await tx.$executeRaw`
          INSERT INTO "daily_question_usage" ("user_id", "day", "used")
          VALUES (${userId}::uuid, ${utcDay()}::date, ${limitedCount})
          ON CONFLICT ("user_id", "day") DO UPDATE SET "used" = "daily_question_usage"."used" + EXCLUDED."used"`;
      }

      selected = await orderSelectedQuestions(tx, selected, sort);

      const optionsByQuestionId = new Map<string, string[]>();
      if (selected.length > 0) {
        const optionRows = await tx.questionOption.findMany({
          where: { questionId: { in: selected.map((q) => q.id) } },
          select: { id: true, questionId: true },
        });
        for (const opt of optionRows) {
          let list = optionsByQuestionId.get(opt.questionId);
          if (!list) {
            list = [];
            optionsByQuestionId.set(opt.questionId, list);
          }
          list.push(opt.id);
        }
      }

      const sqRows = selected.map((question, index) => {
        const optIds = optionsByQuestionId.get(question.id);
        return {
          id: randomUUID(),
          questionId: question.id,
          presentedOrder: index,
          optionOrder: optIds && optIds.length > 0 ? shuffle(optIds) : undefined,
        };
      });

      const createdSession = await tx.studySession.create({
        data: {
          userId,
          name,
          mode,
          isOfficialMock,
          timeLimitSeconds,
          resultSort: sort,
          showStats,
          startedAt: new Date(),
          ...(sqRows.length > 0 ? { sessionQuestions: { createMany: { data: sqRows } } } : {}),
        },
      });

      const usedAfter = usedToday + limitedCount;
      return {
        session: createdSession,
        sessionQuestionRows: sqRows,
        dailyQuestions: {
          limit: dailyLimit,
          usedToday: usedAfter,
          remaining: Math.max(dailyLimit - usedAfter, 0),
          isUnlimited,
          premiumYearId: coveredYearId,
          limitedBySize: selected.length < Math.min(size, shuffled.length),
        },
      };
    }, { maxWait: 10000, timeout: 20000 });

    session = txResult.session;
    sessionQuestionRows = txResult.sessionQuestionRows;
    dailyQuestions = txResult.dailyQuestions;
  }

  // Minimal response: every frontend caller immediately navigates to /sessions/:id which
  // loads full question bodies via GET /api/sessions/:id. Returning lightweight question
  // stubs preserves `session.questions.length` checks without a redundant 5-table reload.
  return {
    id: session.id,
    name: session.name,
    mode: session.mode,
    isOfficialMock: session.isOfficialMock,
    timeLimitSeconds: session.timeLimitSeconds,
    resultSort: session.resultSort,
    showStats: session.showStats,
    startedAt: session.startedAt,
    completedAt: session.completedAt,
    score: serializeScore(session.score),
    questionCount: sessionQuestionRows.length,
    questions: sessionQuestionRows.map((sq) => ({
      sessionQuestionId: sq.id,
      presentedOrder: sq.presentedOrder,
      question: { id: sq.questionId },
    })),
    dailyQuestions,
  };
}

// FR-15 result ordering — see createSessionSchema docs. Shuffle first (BR-4), then a
// stable group-sort by curriculum key; ties keep their shuffled order so randomness
// is preserved inside every group. 'random' skips this entirely.
async function orderSelectedQuestions<T extends { id: string }>(
  client: Prisma.TransactionClient | typeof prisma,
  selected: T[],
  sort: "by_year" | "by_course" | "random"
): Promise<T[]> {
  if (sort !== "random" && selected.length > 1) {
    const keyRows = await client.question.findMany({
      where: { id: { in: selected.map((question) => question.id) } },
      select: {
        id: true,
        examYear: true,
        unit: { select: { module: { select: { orderIndex: true, year: { select: { orderIndex: true } } } } } },
      },
    });
    return sortQuestionIdsByKey(selected, keyRows, sort);
  }
  return selected;
}

async function createSession(req: Request, res: Response, next: NextFunction) {
  try {
    const body = req.body as z.infer<typeof createSessionSchema>;

    // examMode is the contract's boolean-switch spelling of mode; explicit beats enum.
    const effectiveMode = body.examMode === undefined ? body.mode : body.examMode ? "exam" : "practice";

    const session = await buildSessionForUser(req.auth!.userId, {
      name: body.name,
      mode: effectiveMode,
      facultyId: body.facultyId,
      facultyIds: body.facultyIds,
      questionIds: body.questionIds,
      yearId: body.yearId,
      moduleIds: body.moduleIds,
      unitIds: body.unitIds,
      questionTypes: body.questionTypes,
      source: body.source && body.source !== "mixed" ? body.source : undefined,
      dateFrom: body.dateFrom,
      dateTo: body.dateTo,
      examYear: body.examYear,
      examYears: body.examYears,
      examYearFrom: body.examYearFrom,
      examYearTo: body.examYearTo,
      hasExamYear: body.hasExamYear,
      sittingLabel: body.sittingLabel,
      sittingFaculty: body.sittingFaculty,
      sittingFaculties: body.sittingFaculties,
      packKey: body.packKey,
      annalesFaculty: body.annalesFaculty,
      yearLabel: body.yearLabel,
      yearLabels: body.yearLabels,
      category: body.category,
      categories: body.categories,
      excludeCategories: body.excludeCategories,
      subcategory: body.subcategory,
      subcategories: body.subcategories,
      period: body.period,
      periods: body.periods,
      onlyUnanswered: body.onlyUnanswered,
      onlyIncorrect: body.onlyIncorrect,
      onlyFavorites: body.onlyFavorites,
      size: body.size,
      isOfficialMock: body.isOfficialMock,
      timeLimitSeconds: body.timeLimitSeconds,
      sort: body.sort,
      showStats: body.showStats,
    });
    res.status(201).json({ session });
  } catch (err) {
    next(err);
  }
}

router.post("/", validateBody(createSessionSchema), createSession);

// GET /api/sessions — own session history, newest first (Phase 3 history page).
//
// Read-only over existing tables (study_sessions + session_questions + attempts):
// no new columns or tables. Each entry carries totals plus a per-unit breakdown
// (answered/total/correct with unit/module/year/faculty labels) so the UI can
// group by curriculum without extra round-trips. Correctness uses the latest
// attempt per session_question — the same rule scoring itself uses. "Continuer"
// is a client-side route to /sessions/:id (player) or .../results; the player
// does not restore per-question UI state on reload, so resume means re-answering
// from the top with history intact server-side — stated, not oversold.
const listSessionsQuerySchema = paginationQuery.extend({
  // P12 cheap simulations history: filter to past exam-mode sessions only.
  mode: z.enum(["practice", "exam"]).optional(),
});

async function listSessions(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { page, limit, mode } = req.query as unknown as z.infer<typeof listSessionsQuerySchema>;

    const where = { userId, ...(mode ? { mode } : {}) };
    // Sequential awaits (pooler guidance: no large Promise.all).
    const total = await prisma.studySession.count({ where });
    const sessions = await prisma.studySession.findMany({
      where,
      orderBy: { startedAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        sessionQuestions: {
          orderBy: { presentedOrder: "asc" },
          select: {
            attempts: {
              orderBy: { answeredAt: "desc" },
              take: 1,
              select: { isCorrect: true },
            },
            question: {
              select: {
                id: true,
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
                            faculty: { select: { id: true, name: true } },
                          },
                        },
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

    res.status(200).json({
      sessions: sessions.map((session) => {
        let answered = 0;
        let correct = 0;
        const byUnit = new Map<
          string,
          {
            unitId: string;
            unitName: string;
            moduleName: string;
            yearLabel: string;
            facultyName: string;
            total: number;
            answered: number;
            correct: number;
          }
        >();
        for (const sq of session.sessionQuestions) {
          const latest = sq.attempts[0] ?? null;
          const isAnswered = latest !== null;
          const isCorrect = latest?.isCorrect === true;
          if (isAnswered) answered += 1;
          if (isCorrect) correct += 1;
          const unit = sq.question.unit;
          const key = unit.id;
          const entry = byUnit.get(key) ?? {
            unitId: unit.id,
            unitName: unit.name,
            moduleName: unit.module.name,
            yearLabel: unit.module.year.label,
            facultyName: unit.module.year.faculty.name,
            total: 0,
            answered: 0,
            correct: 0,
          };
          entry.total += 1;
          if (isAnswered) entry.answered += 1;
          if (isCorrect) entry.correct += 1;
          byUnit.set(key, entry);
        }
        const hideCorrectness = session.mode === "exam" && session.completedAt === null;
        return {
          id: session.id,
          name: session.name,
          mode: session.mode,
          startedAt: session.startedAt,
          completedAt: session.completedAt,
          score: serializeScore(session.score),
          stats: {
            total: session.sessionQuestions.length,
            answered,
            correct: hideCorrectness ? null : correct,
          },
          units: [...byUnit.values()].map((u) => ({
            ...u,
            correct: hideCorrectness ? null : u.correct,
          })),
        };
      }),
      pagination: { page, limit, total },
    });
  } catch (err) {
    next(err);
  }
}

router.get("/", validateQuery(listSessionsQuerySchema), listSessions);

// GET /api/sessions/:id — session detail + questions.
async function getSessionDetail(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    await requireOwnedSession(id, req.auth!.userId);

    const fullSession = await loadSessionWithQuestions(id);
    res.status(200).json({ session: formatSessionForResponse(fullSession!) });
  } catch (err) {
    next(err);
  }
}

router.get("/:id", validateParams(uuidParam("id")), getSessionDetail);

// POST /api/sessions/:id/answers — submit answer(s) for a question in-session.
const submitAnswerSchema = z.object({
  questionId: z.string().uuid(),
  selectedOptionIds: z.array(z.string().uuid()).optional(),
  freeTextAnswer: z.string().optional(),
});

async function submitAnswer(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const { questionId, selectedOptionIds, freeTextAnswer } = req.body as z.infer<typeof submitAnswerSchema>;
    const session = await requireOwnedSession(id, req.auth!.userId);

    if (session.completedAt) {
      throw new ApiError(409, "SESSION_ALREADY_COMPLETED", "This session has already been submitted.");
    }

    // Server-side exam clock: late answers are rejected and stored nowhere
    // (submit itself stays ungated and scores what arrived in time).
    if (isExamAnswerExpired(session.mode, session.timeLimitSeconds, session.startedAt)) {
      throw new ApiError(409, "SESSION_TIME_EXPIRED", "The exam time limit has passed.");
    }

    const { attempt, sessionQuestion } = await prisma.$transaction(async (tx) => {
      const [lockedSession] = await tx.$queryRaw<
        Array<{ completed_at: Date | null; mode: string; time_limit_seconds: number | null; started_at: Date }>
      >`SELECT completed_at, mode, time_limit_seconds, started_at FROM study_sessions WHERE id = ${id}::uuid FOR SHARE`;
      if (!lockedSession || lockedSession.completed_at) {
        throw new ApiError(409, "SESSION_ALREADY_COMPLETED", "This session has already been submitted.");
      }
      if (
        isExamAnswerExpired(
          lockedSession.mode,
          lockedSession.time_limit_seconds,
          lockedSession.started_at
        )
      ) {
        throw new ApiError(409, "SESSION_TIME_EXPIRED", "The exam time limit has passed.");
      }

      const sq = await tx.sessionQuestion.findFirst({
        where: { sessionId: id, questionId },
        include: {
          question: {
            select: {
              type: true,
              sittingLabel: true,
              explanationRichtext: true,
              unit: {
                select: {
                  moduleId: true,
                  module: { select: { yearId: true, year: { select: { facultyId: true } } } },
                },
              },
              options: { select: { id: true, isCorrect: true } },
            },
          },
        },
      });
      if (!sq) {
        throw new ApiError(404, "SESSION_QUESTION_NOT_FOUND", "This question is not part of this session.");
      }

      // QROC/clinical-case questions are not auto-gradable — automated grading is a V2 AI
      // feature (out of scope here). They need human/AI review not yet built, so
      // isCorrect stays null for them.
      let isCorrect: boolean | null = null;
      if (isAutoGradableType(sq.question.type)) {
        const correctOptionIds = sq.question.options
          .filter((option) => option.isCorrect)
          .map((option) => option.id);
        const submittedOptionIds = selectedOptionIds ?? [];
        isCorrect =
          correctOptionIds.length === submittedOptionIds.length &&
          correctOptionIds.every((optionId) => submittedOptionIds.includes(optionId));
      }

      const createdAttempt = await tx.attempt.create({
        data: {
          sessionQuestionId: sq.id,
          selectedOptionIds: selectedOptionIds ?? undefined,
          freeTextAnswer: freeTextAnswer ?? undefined,
          isCorrect,
          answeredAt: new Date(),
        },
      });

      return { attempt: createdAttempt, sessionQuestion: sq };
    });

    const responseAttempt: Record<string, unknown> = {
      id: attempt.id,
      sessionQuestionId: attempt.sessionQuestionId,
      selectedOptionIds: attempt.selectedOptionIds,
      freeTextAnswer: attempt.freeTextAnswer,
      answeredAt: attempt.answeredAt,
    };

    // BR-4: no feedback until the whole session is submitted — only practice mode gets
    // immediate isCorrect/explanation; exam mode gets neither until GET .../results.
    // correctOptionIds is practice-only for the same reason: revealing it in exam mode
    // would leak the answer key before submission.
    if (session.mode === "practice") {
      const userEnt = await getUserEntitlements(prisma, req.auth!.userId);
      const canSeeExplanation = isQuestionEntitled(userEnt, {
        yearId: sessionQuestion.question.unit.module.yearId,
        moduleId: sessionQuestion.question.unit.moduleId,
        facultyId: sessionQuestion.question.unit.module.year.facultyId,
        sittingLabel: sessionQuestion.question.sittingLabel,
      });
      responseAttempt.isCorrect = attempt.isCorrect;
      responseAttempt.explanation = canSeeExplanation ? sessionQuestion.question.explanationRichtext : null;
      responseAttempt.explanationLocked = !canSeeExplanation;
      responseAttempt.correctOptionIds = sessionQuestion.question.options
        .filter((option) => option.isCorrect)
        .map((option) => option.id);
    }

    res.status(201).json({ attempt: responseAttempt });
  } catch (err) {
    next(err);
  }
}

router.post("/:id/answers", validateParams(uuidParam("id")), validateBody(submitAnswerSchema), submitAnswer);

// POST /api/sessions/:id/hints — contextual hint for a question in an active practice
// session (FR-29, credit-governed per BR-6).
//
// Mounted here rather than under the contract's placeholder /api/ai/hint because a hint is
// session-scoped: it needs the same ownership, session-state and question-membership
// guards as POST /:id/answers, and reuses them directly. Lesson-scoped AI tools (chat,
// note-maker, answer-locator) still belong under /api/ai/* when they are built.
//
// Everything safety-critical lives in src/lib/ai/contextual-hint.ts (the answer is never
// put in the prompt, and generated text is screened before it is returned) and
// src/lib/ai/credits.ts (reserve-then-refund). This handler is the guard sequence plus
// the failure-path bookkeeping.
const hintSchema = z.object({
  questionId: z.string().uuid(),
});

async function requestHint(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const { questionId } = req.body as z.infer<typeof hintSchema>;
    const userId = req.auth!.userId;

    const session = await requireOwnedSession(id, userId);

    if (session.completedAt) {
      throw new ApiError(409, "SESSION_ALREADY_COMPLETED", "This session has already been submitted.");
    }

    // Exam mode is deliberately hint-free: exam sessions exist to simulate real exam
    // conditions (BR-4), and a hint would corrupt both that diagnostic value and the
    // accuracy data derived from exam attempts. An explicit rejection, never a silent
    // allow and never a silently unpersonalized/no-op hint.
    if (session.mode !== "practice") {
      throw new ApiError(
        409,
        "HINT_NOT_ALLOWED_IN_EXAM_MODE",
        "Hints are only available in practice mode. This session is in exam mode."
      );
    }

    // Membership check first: a question the student isn't currently working on must not
    // be hintable through this endpoint at all.
    const sessionQuestion = await prisma.sessionQuestion.findFirst({
      where: { sessionId: id, questionId },
      select: { id: true },
    });
    if (!sessionQuestion) {
      throw new ApiError(404, "SESSION_QUESTION_NOT_FOUND", "This question is not part of this session.");
    }

    const question = await loadHintQuestion(prisma, questionId);
    if (!question) {
      throw new ApiError(404, "SESSION_QUESTION_NOT_FOUND", "This question is not part of this session.");
    }
    if (!(HINTABLE_QUESTION_TYPES as readonly string[]).includes(question.type)) {
      throw new ApiError(
        400,
        "HINT_UNSUPPORTED_QUESTION_TYPE",
        `Hints are only available for ${HINTABLE_QUESTION_TYPES.join("/")} questions. No credit was used.`
      );
    }

    // Dependency availability is checked AFTER the request-validity guards above: a
    // request that could never produce a hint (wrong question type, wrong session state)
    // must report that reason, not a misleading "AI unavailable". Still before any credit
    // is reserved, so a missing key can never cost a student a credit, and 503 rather than
    // 500 — an unconfigured dependency is not a bug.
    if (!isAiConfigured()) {
      throw new ApiError(
        503,
        "AI_NOT_CONFIGURED",
        "AI features are not configured on this server. No credit was used."
      );
    }

    const personalization = await loadHintPersonalization(prisma, userId, question);

    const allowances = await resolveAiCreditAllowances(prisma, userId);
    await ensureAiCreditBalance(prisma, userId, allowances);

    // Reserve BEFORE the model call — see the long note in src/lib/ai/credits.ts on why
    // the reverse order would allow unlimited free hints via retries.
    const reservation = await reserveAiCredit(prisma, userId);
    if (!reservation.reserved) {
      throw new ApiError(
        429,
        "AI_CREDITS_EXHAUSTED",
        `No AI credits remaining today (${reservation.dailyAllowance} per day on your plan). Your balance resets at ${reservation.resetAt.toISOString()}.`
      );
    }

    let hint: Awaited<ReturnType<typeof generateContextualHint>>;
    try {
      hint = await generateContextualHint(question, personalization);
    } catch (err) {
      // A failed generation must not cost the student a credit — that includes a hint
      // rejected by the leak check, which the student never sees.
      await refundAiCredit(prisma, userId, reservation);

      if (err instanceof ContextualHintError && err.reason === "UNSAFE_HINT") {
        console.error(`[sessions:hint] unsafe hint discarded for question ${questionId}: ${err.message}`);
        throw new ApiError(
          502,
          "HINT_UNSAFE",
          "Could not produce a hint that keeps the answer hidden. No credit was used — please try again."
        );
      }

      console.error(`[sessions:hint] generation failed for question ${questionId}`, err);
      throw new ApiError(502, "AI_GENERATION_FAILED", "Hint generation failed. No credit was used.");
    }

    // BR-6/FR-35 provenance for a user-facing AI feature. Best-effort: the student has
    // already been charged and has a valid hint, so a logging failure must not turn a
    // successful request into an error (and must not trigger a refund either).
    try {
      await prisma.aiInteraction.create({
        data: {
          userId,
          feature: "hint",
          contextRefType: "question",
          contextRefId: questionId,
          inputSummary: `session=${id} band=${personalization.band} missedBefore=${personalization.missedThisQuestionBefore} model=${hint.model} promptVersion=${hint.promptVersion} attempts=${hint.attempts}`,
          outputSummary: hint.hintText,
        },
      });
    } catch (err) {
      console.error(`[sessions:hint] ai_interactions log failed for question ${questionId}`, err);
    }

    res.status(200).json({
      hint: {
        text: hint.hintText,
        sessionId: id,
        questionId,
        // Lets the UI show "tailored to your recent work" honestly — false when the
        // student has too little history in this module to personalize on.
        personalized: personalization.band !== "unknown" || personalization.missedThisQuestionBefore,
        creditsRemainingToday: reservation.remainingToday,
        dailyAllowance: reservation.dailyAllowance,
      },
    });
  } catch (err) {
    next(err);
  }
}

router.post("/:id/hints", validateParams(uuidParam("id")), validateBody(hintSchema), requestHint);

// POST /api/sessions/:id/submit — finalize session, compute score.
async function finalizeSession(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const session = await requireOwnedSession(id, req.auth!.userId);

    // Retry-safe submit: an already-completed session returns 200 with the
    // stored score (same payload shape as a first submit) and performs zero
    // writes — no streak/badge re-award, no double counting. Retried requests
    // after a timeout'd-but-committed first submit stay green instead of 409.
    if (session.completedAt) {
      res.status(200).json({
        session: {
          id: session.id,
          name: session.name,
          mode: session.mode,
          showStats: session.showStats,
          resultSort: session.resultSort,
          startedAt: session.startedAt,
          completedAt: session.completedAt,
          score: serializeScore(session.score),
        },
      });
      return;
    }

    // Populated inside the transaction below (badge-award hook), read after it commits
    // to fire the badge-earned push (see notifyBadgeEarned's doc comment for why that
    // network call must happen outside the transaction, not inside it).
    let newlyAwardedBadgeIds: string[] = [];

    const completedResult = await prisma.$transaction(async (tx) => {
      const [lockedSession] = await tx.$queryRaw<
        Array<{ completed_at: Date | null }>
      >`SELECT completed_at FROM study_sessions WHERE id = ${id}::uuid FOR UPDATE`;
      if (lockedSession?.completed_at) {
        const current = await tx.studySession.findUnique({ where: { id } });
        return {
          completedAt: current!.completedAt,
          score: serializeScore(current!.score),
          first: false,
        };
      }

      // Single indexed query joining session_questions + questions + latest attempt via LATERAL
      // (uses session_questions_session_id_presented_order_idx + attempts_session_question_id_answered_at_idx).
      const sqRows = await tx.$queryRaw<
        Array<{ question_id: string; question_type: string; is_correct: boolean | null; has_attempt: boolean }>
      >`
        SELECT
          sq.question_id,
          q.type AS question_type,
          la.is_correct,
          (la.id IS NOT NULL) AS has_attempt
        FROM session_questions sq
        INNER JOIN questions q ON q.id = sq.question_id
        LEFT JOIN LATERAL (
          SELECT a.id, a.is_correct
          FROM attempts a
          WHERE a.session_question_id = sq.id
          ORDER BY a.answered_at DESC
          LIMIT 1
        ) la ON true
        WHERE sq.session_id = ${id}::uuid`;

      const sessionQuestions = sqRows.map((row) => ({
        question: { id: row.question_id, type: row.question_type },
        attempts: row.has_attempt ? [{ isCorrect: row.is_correct }] : [],
      }));

      const gradableQuestions = sessionQuestions.filter((sq) => isAutoGradableType(sq.question.type));
      const score = computeSessionScore(sessionQuestions);
      const completedAt = new Date();

      const claimed = await tx.studySession.updateMany({
        where: { id, completedAt: null },
        data: { completedAt, score },
      });
      if (claimed.count !== 1) {
        const current = await tx.studySession.findUnique({ where: { id } });
        return {
          completedAt: current!.completedAt,
          score: serializeScore(current!.score),
          first: false,
        };
      }

      const streak = await updateStreakForUser(tx, session.userId);

      try {
        const correctCount = gradableQuestions.filter(
          (sq) => sq.attempts[0]?.isCorrect === true
        ).length;
        await awardSessionPoints(tx, {
          userId: session.userId,
          sessionId: id,
          streakDays: streak.currentStreakDays,
          correctCount,
        });
      } catch (err) {
        console.error(`[sessions:submit] points-award failed for session ${id}`, err);
      }

      try {
        const newlyAwarded = await checkAndAwardBadges(tx, {
          userId: session.userId,
          currentStreakDays: streak.currentStreakDays,
        });
        newlyAwardedBadgeIds = newlyAwarded.map((userBadge) => userBadge.badgeId);
      } catch (err) {
        console.error(`[sessions:submit] badge-award check failed for session ${id}`, err);
      }

      // Batched auto-enqueue on wrong answer (FR-26/27 spaced-repetition hook):
      // Replaces 6*N sequential queries with at most 4-5 constant-time batched queries.
      try {
        const wrongQuestionIds = [
          ...new Set(
            gradableQuestions
              .filter((sq) => sq.attempts[0]?.isCorrect === false)
              .map((sq) => sq.question.id)
          ),
        ];
        if (wrongQuestionIds.length > 0) {
          const reviewSettings = await tx.reviewSettings.findUnique({
            where: { userId: session.userId },
            select: { isEnabled: true },
          });
          if (reviewSettings?.isEnabled) {
            const now = new Date();
            // 1. Batch enqueue all missed questions (ON CONFLICT DO NOTHING)
            await tx.$executeRaw`
              INSERT INTO "review_queue_items" ("id", "user_id", "question_id", "due_at")
              SELECT gen_random_uuid(), ${session.userId}::uuid, qid, ${now}
              FROM unnest(${wrongQuestionIds}::uuid[]) AS qid
              ON CONFLICT ("user_id", "question_id") DO NOTHING`;

            // 2. Re-check FR-10a viewer university scope + batch create flashcards
            const viewerRow = await tx.user.findUnique({
              where: { id: session.userId },
              select: { universityId: true },
            });
            const viewerUniversityId = viewerRow?.universityId ?? null;
            const flashcardIds = await batchCreateFlashcardsFromQuestions(
              tx,
              session.userId,
              wrongQuestionIds,
              viewerUniversityId
            );

            // 3. Batch enqueue all generated/existing flashcards (ON CONFLICT DO NOTHING)
            if (flashcardIds.length > 0) {
              await tx.$executeRaw`
                INSERT INTO "review_queue_items" ("id", "user_id", "flashcard_id", "due_at")
                SELECT gen_random_uuid(), ${session.userId}::uuid, fid, ${now}
                FROM unnest(${flashcardIds}::uuid[]) AS fid
                ON CONFLICT ("user_id", "flashcard_id") DO NOTHING`;
            }
          }
        }
      } catch (err) {
        console.error(`[sessions:submit] review-queue auto-enqueue failed for session ${id}`, err);
      }

      return { completedAt, score, first: true };
    }, { maxWait: 10000, timeout: 20000 });

    // Badge-earned push (V1 push feature) — fired here, after the transaction has
    // committed, using the plain `prisma` client (not `tx`, which is now closed).
    for (const badgeId of newlyAwardedBadgeIds) {
      await notifyBadgeEarned(prisma, session.userId, badgeId);
    }

    res.status(200).json({
      session: {
        id: session.id,
        name: session.name,
        mode: session.mode,
        showStats: session.showStats,
        resultSort: session.resultSort,
        startedAt: session.startedAt,
        completedAt: completedResult.completedAt,
        score: completedResult.score,
      },
    });
  } catch (err) {
    next(err);
  }
}

router.post("/:id/submit", validateParams(uuidParam("id")), finalizeSession);

// GET /api/sessions/:id/results — results + explanations.
async function getSessionResults(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const session = await requireOwnedSession(id, req.auth!.userId);

    if (!session.completedAt) {
      throw new ApiError(409, "SESSION_NOT_COMPLETED", "This session has not been submitted yet.");
    }

    const userEnt = await getUserEntitlements(prisma, req.auth!.userId);

    // Single indexed query joining session_questions + questions + latest attempt via LATERAL
    // (cuts 5 Prisma sub-queries down to 2-3 tight indexed queries).
    const rows = await prisma.$queryRaw<
      Array<{
        sq_id: string;
        presented_order: number;
        option_order: Prisma.JsonValue;
        question_id: string;
        question_type: string;
        question_source: string;
        question_difficulty: string | null;
        sitting_label: string | null;
        module_id: string;
        year_id: string;
        faculty_id: string;
        body_richtext: Prisma.JsonValue;
        explanation_richtext: Prisma.JsonValue;
        has_attempt: boolean;
        selected_option_ids: Prisma.JsonValue;
        free_text_answer: string | null;
        is_correct: boolean | null;
      }>
    >`
      SELECT
        sq.id AS sq_id,
        sq.presented_order,
        sq.option_order,
        q.id AS question_id,
        q.type AS question_type,
        q.source AS question_source,
        q.difficulty AS question_difficulty,
        q.sitting_label,
        u.module_id,
        m.year_id,
        y.faculty_id,
        q.body_richtext,
        q.explanation_richtext,
        (la.id IS NOT NULL) AS has_attempt,
        la.selected_option_ids,
        la.free_text_answer,
        la.is_correct
      FROM session_questions sq
      INNER JOIN questions q ON q.id = sq.question_id
      INNER JOIN units u ON u.id = q.unit_id
      INNER JOIN modules m ON m.id = u.module_id
      INNER JOIN years y ON y.id = m.year_id
      LEFT JOIN LATERAL (
        SELECT a.id, a.selected_option_ids, a.free_text_answer, a.is_correct
        FROM attempts a
        WHERE a.session_question_id = sq.id
        ORDER BY a.answered_at DESC
        LIMIT 1
      ) la ON true
      WHERE sq.session_id = ${id}::uuid
      ORDER BY sq.presented_order ASC`;

    const questionIds = [...new Set(rows.map((r) => r.question_id))];
    const clinicalCaseQuestionIds = [
      ...new Set(rows.filter((r) => r.question_type === "CLINICAL_CASE").map((r) => r.question_id)),
    ];

    const optionsByQuestionId = new Map<
      string,
      Array<{ id: string; bodyText: string; isCorrect: boolean; orderIndex: number }>
    >();
    if (questionIds.length > 0) {
      const optionRows = await prisma.questionOption.findMany({
        where: { questionId: { in: questionIds } },
        orderBy: { orderIndex: "asc" },
        select: { id: true, questionId: true, bodyText: true, isCorrect: true, orderIndex: true },
      });
      for (const opt of optionRows) {
        let list = optionsByQuestionId.get(opt.questionId);
        if (!list) {
          list = [];
          optionsByQuestionId.set(opt.questionId, list);
        }
        list.push({
          id: opt.id,
          bodyText: opt.bodyText,
          isCorrect: opt.isCorrect,
          orderIndex: opt.orderIndex,
        });
      }
    }

    const partsByQuestionId = new Map<
      string,
      Array<{ id: string; partOrder: number; promptText: string; expectedAnswerText: string | null }>
    >();
    if (clinicalCaseQuestionIds.length > 0) {
      const partRows = await prisma.clinicalCasePart.findMany({
        where: { questionId: { in: clinicalCaseQuestionIds } },
        orderBy: { partOrder: "asc" },
        select: { id: true, questionId: true, partOrder: true, promptText: true, expectedAnswerText: true },
      });
      for (const part of partRows) {
        let list = partsByQuestionId.get(part.questionId);
        if (!list) {
          list = [];
          partsByQuestionId.set(part.questionId, list);
        }
        list.push({
          id: part.id,
          partOrder: part.partOrder,
          promptText: part.promptText,
          expectedAnswerText: part.expectedAnswerText,
        });
      }
    }

    // Now that the session is submitted, revealing isCorrect / expectedAnswerText is
    // exactly the point of this endpoint (unlike everywhere else questions are surfaced).
    const results = rows.map((row) => {
      const canSeeExplanation = isQuestionEntitled(userEnt, {
        yearId: row.year_id,
        moduleId: row.module_id,
        facultyId: row.faculty_id,
        sittingLabel: row.sitting_label,
      });
      return {
        sessionQuestionId: row.sq_id,
        presentedOrder: row.presented_order,
        question: {
          id: row.question_id,
          type: row.question_type,
          source: row.question_source,
          difficulty: row.question_difficulty,
          bodyRichtext: row.body_richtext,
        },
        studentAnswer: row.has_attempt
          ? { selectedOptionIds: row.selected_option_ids, freeTextAnswer: row.free_text_answer }
          : null,
        isCorrect: row.has_attempt ? row.is_correct : null,
        options: reorderOptions(optionsByQuestionId.get(row.question_id) ?? [], row.option_order),
        clinicalCaseParts: partsByQuestionId.get(row.question_id) ?? [],
        explanation: canSeeExplanation ? row.explanation_richtext : null,
        explanationLocked: !canSeeExplanation,
      };
    });

    res.status(200).json({
      session: {
        id: session.id,
        name: session.name,
        mode: session.mode,
        // Read-side of the FR-16 toggle: false tells the results UI to render a plain
        // score without the detailed accuracy/breakdown section.
        showStats: session.showStats,
        resultSort: session.resultSort,
        startedAt: session.startedAt,
        completedAt: session.completedAt,
        score: serializeScore(session.score),
      },
      results,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/:id/results", validateParams(uuidParam("id")), getSessionResults);

export default router;
