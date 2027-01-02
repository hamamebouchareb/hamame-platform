import { randomUUID } from "node:crypto";
import { NextFunction, Request, Response, Router } from "express";
import { Attempt, Prisma, Streak, StudySession } from "@prisma/client";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { paginationQuery, uuidParam } from "../lib/common-schemas";
import { requireAuth } from "../middleware/auth";
import { limitSessionCreates, limitSessionReads } from "../middleware/rateLimit";
import {
  limitQcmBurst,
  limitQcmSessionBurst,
  requireQcmAccess,
  triggerQcmAbuseCheck,
} from "../middleware/qcmGuard";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { buildQuestionWhere, QUESTION_HAS_IMAGE_SQL } from "../lib/question-filters";
import { isExamAnswerExpired } from "../lib/exam-deadline";
import { sortQuestionIdsByKey } from "../lib/session-sort";
import {
  computeSessionGradingSummary,
  computeTwoSystemScores,
  gradeAnswer,
  isAutoGradableType,
} from "../lib/scoring";
import { computeNextReviewSchedule } from "../lib/srs";
import { shuffle } from "../lib/shuffle";
import { awardSessionPoints } from "../lib/points";
import { autoReviewEnabled } from "../lib/review-policy";
import { refreshLeaderboardForCohort } from "../jobs/generateLeaderboardSnapshots";
import { refreshContributorsLeaderboardForCohort } from "../jobs/generateContributorsLeaderboardSnapshots";
import {
  buildEntitledCountsSqlClause,
  buildEntitledQuestionPrismaFilter,
  canAccessQuestion,
  getUserEntitlements,
  resolvePremiumScope,
} from "../lib/entitlements";
import {
  isQuestionAllowedForUser,
  loadPackConfigsMap,
  resolvePackConfig,
  SITTING_FACULTY_TO_SLUG,
} from "../lib/pack-scope";
import { checkAndAwardBadges, notifyBadgeEarned } from "../lib/badge-awards";
import { isAnyAiProviderConfigured, redactKeyLike } from "../lib/ai/gemini";
import {
  ContextualHintError,
  HINTABLE_QUESTION_TYPES,
  generateContextualHint,
  loadHintPersonalization,
  loadHintQuestion,
} from "../lib/ai/contextual-hint";
import {
  ensureAiCreditBalance,
  formatCreditsExhaustedDetails,
  refundAiCredit,
  reserveAiCredit,
  resolveAiCreditAllowances,
  serializeReservationCredits,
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
      daily_goal_questions: number;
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
    RETURNING "user_id", "current_streak_days", "longest_streak_days", "last_active_date", "daily_goal_minutes", "daily_goal_questions"`;

  return {
    userId: row!.user_id,
    currentStreakDays: row!.current_streak_days,
    longestStreakDays: row!.longest_streak_days,
    lastActiveDate: row!.last_active_date,
    dailyGoalMinutes: row!.daily_goal_minutes,
    dailyGoalQuestions: row!.daily_goal_questions,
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

// A session may outlive a grant or a pack's free period. Resolve permissions
// once per response, then evaluate each question (including mixed sessions).
type QuestionAccess = Omit<Parameters<typeof canAccessQuestion>[0], "q">;

async function loadQuestionAccess(userId: string): Promise<QuestionAccess> {
  const [userEnt, premiumScope, configsMap] = await Promise.all([
    getUserEntitlements(prisma, userId),
    resolvePremiumScope(prisma, userId),
    loadPackConfigsMap(prisma),
  ]);
  return { userEnt, premiumScope, configsMap };
}

const sessionScopeSelect = {
  examYear: true,
  sittingLabel: true,
  packFaculties: true,
  category: true,
  unit: {
    select: {
      name: true,
      moduleId: true,
      module: {
        select: {
          name: true,
          yearId: true,
          year: { select: { label: true, facultyId: true, faculty: { select: { slug: true } } } },
        },
      },
    },
  },
} satisfies Prisma.QuestionSelect;

type ScopedQuestion = Prisma.QuestionGetPayload<{ select: typeof sessionScopeSelect }>;

function hasSessionQuestionAccess(access: QuestionAccess, question: ScopedQuestion): boolean {
  const { moduleId, module } = question.unit;
  return canAccessQuestion({
    ...access,
    q: {
      yearId: module.yearId,
      yearLabel: module.year.label,
      moduleId,
      facultyId: module.year.facultyId,
      facultySlug: module.year.faculty.slug,
      examYear: question.examYear,
      sittingLabel: question.sittingLabel,
      packFaculties: question.packFaculties,
      category: question.category,
    },
  });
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
              ...sessionScopeSelect,
              subcategory: true,
              period: true,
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
// Preserves a session's stored `optionOrder` snapshot (historical sessions may
// have shuffled orders; new sessions store canonical `orderIndex` A–E order so
// explanation letter references always match). Falls back to the stored (select)
// order if the snapshot is missing or stale relative to the current option set.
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

function formatSessionForResponse(session: SessionWithQuestions, access: QuestionAccess) {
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
    score: session.completedAt ? serializeScore(session.score) : null,
    config,
    questions: session.sessionQuestions.map(({ id, presentedOrder, question, optionOrder }) => {
      const allowed = hasSessionQuestionAccess(access, question);
      return {
        sessionQuestionId: id,
        presentedOrder,
        question: {
          id: question.id,
          unitId: question.unitId,
          type: question.type,
          source: question.source,
          difficulty: question.difficulty,
          bodyRichtext: allowed ? question.bodyRichtext : null,
          examYear: question.examYear,
          sittingLabel: question.sittingLabel,
          category: question.category,
          subcategory: question.subcategory,
          period: question.period,
          unitName: question.unit.name,
          moduleName: question.unit.module.name,
        },
        options: allowed ? reorderOptions(question.options, optionOrder) : [],
        clinicalCaseParts: allowed ? question.clinicalCaseParts : [],
        ...(!allowed && { explanationLocked: true }),
      };
    }),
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
export const createSessionSchema = z.object({
  name: z.string().trim().min(1).max(120),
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
  withImagesOnly: z.boolean().optional().default(false),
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
  withImagesOnly?: boolean;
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
    withImagesOnly = false,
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

  // 1. Resolve viewer university + unified pack/subscription entitlements in parallel.
  const [viewerRow, premiumScope] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { universityId: true },
    }),
    enforceDailyLimit ? resolvePremiumScope(prisma, userId) : Promise.resolve(null),
  ]);
  const viewerUniversityId = viewerRow?.universityId ?? null;
  const packAccesses = premiumScope?.packAccesses ?? [];

  // Pack entitlements are strictly decoupled from dailyPolicy.isUnlimited:
  // only simulations (!enforceDailyLimit) and admin/super_admin
  // (premiumScope.unrestricted) bypass PACK_LOCKED checks.
  const isUnrestricted = !enforceDailyLimit || Boolean(premiumScope?.unrestricted);

  const needsStrictPackCheck = enforceDailyLimit && !isUnrestricted;
  const [configsMap, userEntForFilter] = needsStrictPackCheck
    ? await Promise.all([loadPackConfigsMap(prisma), getUserEntitlements(prisma, userId)])
    : [null, null];

  // If a packKey was explicitly requested and is hidden by Admin, or is a locked
  // premium externat pack for this viewer, block immediately (even if a specific
  // college filter has 0 questions, so locked packs never create empty 201 sessions).
  if (needsStrictPackCheck && configsMap && packKey) {
    const reqFacSlug =
      packKey.startsWith("externat-") && sittingFaculties && sittingFaculties.length === 1
        ? SITTING_FACULTY_TO_SLUG[sittingFaculties[0]] ?? null
        : null;
    const reqCfg = resolvePackConfig(configsMap, packKey, reqFacSlug);
    if (reqCfg.accessMode === "hidden") {
      throw new ApiError(403, "PACK_LOCKED", "Ce pack n'est pas disponible.");
    }
    if (packKey.startsWith("externat-") && reqCfg.accessMode === "premium") {
      // Allowed when ANY owned pack covers the request: a Résidanat pack (covers its
      // college's Externat program) or the matching Externat year + faculty pack.
      const covered = packAccesses.some(
        (pa) =>
          pa.kind !== "externat" ||
          (pa.packKey === packKey &&
            !(sittingFaculties && sittingFaculties.length > 0 && !sittingFaculties.includes(pa.sittingFaculty)))
      );
      if (!covered) {
        throw new ApiError(
          403,
          "PACK_LOCKED",
          "Ce pack ou cette faculté nécessite un abonnement Premium correspondant."
        );
      }
    }
  }

  const coveredYearId = premiumScope?.yearId ?? null;

  // 2. Pack quick-filters (onlyIncorrect / onlyUnanswered) resolved before candidate fetch
  // so onlyIncorrect pushes its small ID list straight into the indexed WHERE clause.
  // When module/unit/category filters are present, scope the attempt scan to those
  // questions instead of walking the user's entire global attempt history.
  let answeredIds: Set<string> | null = null;
  let effectiveQuestionIds = questionIds;
  if (onlyUnanswered || onlyIncorrect) {
    const scopedCategories = category ? [category] : categories ?? [];
    const scopeParts: Prisma.Sql[] = [Prisma.sql`s.user_id = ${userId}::uuid`];
    const needsQuestionJoin =
      (unitIds && unitIds.length > 0) ||
      (moduleIds && moduleIds.length > 0) ||
      scopedCategories.length > 0;
    const needsUnitJoin = Boolean(moduleIds && moduleIds.length > 0);

    if (unitIds && unitIds.length > 0) {
      scopeParts.push(Prisma.sql`q.unit_id IN (${Prisma.join(unitIds.map((uid) => Prisma.sql`${uid}::uuid`))})`);
    }
    if (moduleIds && moduleIds.length > 0) {
      scopeParts.push(Prisma.sql`u.module_id IN (${Prisma.join(moduleIds.map((mid) => Prisma.sql`${mid}::uuid`))})`);
    }
    if (scopedCategories.length > 0) {
      if (scopedCategories.includes("Autre")) {
        scopeParts.push(
          Prisma.sql`(q.category IN (${Prisma.join(scopedCategories)}) OR q.category IS NULL OR q.category = '')`
        );
      } else {
        scopeParts.push(Prisma.sql`q.category IN (${Prisma.join(scopedCategories)})`);
      }
    }

    const joinSql = needsQuestionJoin
      ? needsUnitJoin
        ? Prisma.sql`INNER JOIN questions q ON q.id = sq.question_id INNER JOIN units u ON u.id = q.unit_id`
        : Prisma.sql`INNER JOIN questions q ON q.id = sq.question_id`
      : Prisma.empty;

    const latestRows = await prisma.$queryRaw<{ question_id: string; is_correct: boolean | null }[]>`
      SELECT DISTINCT ON (sq.question_id)
        sq.question_id,
        a.is_correct
      FROM attempts a
      INNER JOIN session_questions sq ON sq.id = a.session_question_id
      INNER JOIN study_sessions s ON s.id = sq.session_id
      ${joinSql}
      WHERE ${Prisma.join(scopeParts, " AND ")}
      ORDER BY sq.question_id, a.answered_at DESC, a.id DESC`;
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

  if (onlyFavorites) {
    const favNotes = await prisma.note.findMany({
      where: { userId, isFavorite: true, questionId: { not: null } },
      select: { questionId: true },
      distinct: ["questionId"],
    });
    const favIds = new Set(
      favNotes
        .map((n) => n.questionId)
        .filter((qid): qid is string => typeof qid === "string" && qid.length > 0)
    );
    if (effectiveQuestionIds) {
      effectiveQuestionIds = effectiveQuestionIds.filter((qid) => favIds.has(qid));
    } else {
      effectiveQuestionIds = [...favIds];
    }
    if (effectiveQuestionIds.length === 0) {
      throw new ApiError(400, "NO_MATCHING_QUESTIONS", "Aucune question favorite ne correspond à ce filtre.");
    }
  }

  if (withImagesOnly) {
    const imgCategories = category ? [category] : categories ?? [];
    const imgClauses: Prisma.Sql[] = [Prisma.sql`q.status = 'approved'`, QUESTION_HAS_IMAGE_SQL];
    if (effectiveQuestionIds && effectiveQuestionIds.length > 0) {
      imgClauses.push(Prisma.sql`q.id = ANY(${effectiveQuestionIds}::uuid[])`);
    }
    if (unitIds && unitIds.length > 0) {
      imgClauses.push(Prisma.sql`q.unit_id = ANY(${unitIds}::uuid[])`);
    }
    if (moduleIds && moduleIds.length > 0) {
      imgClauses.push(Prisma.sql`u.module_id = ANY(${moduleIds}::uuid[])`);
    }
    if (yearLabel) {
      imgClauses.push(Prisma.sql`y.label = ${yearLabel}`);
    }
    if (imgCategories.length > 0) {
      if (imgCategories.includes("Autre")) {
        imgClauses.push(
          Prisma.sql`(q.category = ANY(${imgCategories}::text[]) OR q.category IS NULL OR q.category = '')`
        );
      } else {
        imgClauses.push(Prisma.sql`q.category = ANY(${imgCategories}::text[])`);
      }
    }
    const imgJoinSql = yearLabel
      ? Prisma.sql`INNER JOIN units u ON u.id = q.unit_id INNER JOIN modules m ON m.id = u.module_id INNER JOIN years y ON y.id = m.year_id`
      : moduleIds && moduleIds.length > 0
        ? Prisma.sql`INNER JOIN units u ON u.id = q.unit_id`
        : Prisma.empty;
    const imgRows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT q.id
      FROM questions q
      ${imgJoinSql}
      WHERE ${Prisma.join(imgClauses, " AND ")}`;
    const imgIds = new Set(imgRows.map((r) => r.id));
    if (effectiveQuestionIds) {
      effectiveQuestionIds = effectiveQuestionIds.filter((qid) => imgIds.has(qid));
    } else {
      effectiveQuestionIds = [...imgIds];
    }
    if (effectiveQuestionIds.length === 0) {
      throw new ApiError(
        400,
        "NO_MATCHING_QUESTIONS",
        "Aucune question avec image ne correspond à ce filtre."
      );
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
  // When strict pack checks apply (non-unrestricted students), intersect candidate
  // fetching with accessible questions at the SQL/Prisma level so boundedTake never
  // starves by pulling locked questions from other faculties first (e.g. continuation).
  const entitledPrismaFilter =
    needsStrictPackCheck && userEntForFilter && configsMap
      ? buildEntitledQuestionPrismaFilter(
          userEntForFilter,
          {
            packKey,
            hasExamYear,
            yearLabel,
            yearLabels,
            facultyId,
            facultyIds,
            sittingFaculty: sittingFaculties?.length === 1 ? sittingFaculties[0] : undefined,
          },
          configsMap
        )
      : null;
  const where: Prisma.QuestionWhereInput = entitledPrismaFilter
    ? { AND: [baseWhere, entitledPrismaFilter] }
    : baseWhere;

  // 3. Fast candidate sampling: fetch lightweight { id } for unrestricted sessions, or
  // { id, unitId, examYear, sittingLabel, category } whenever needsStrictPackCheck is true
  // so every candidate is strictly filtered against PackConfig + packAccess (ZERO 20 Q/day fallback).
  type CandidateRow = {
    id: string;
    unitId?: string;
    examYear?: number | null;
    sittingLabel?: string | null;
    packFaculties?: string[];
    category?: string | null;
  };
  let candidates: CandidateRow[];
  const fetchCandidates = (args: {
    where: Prisma.QuestionWhereInput;
    orderBy?: Prisma.QuestionOrderByWithRelationInput;
    take?: number;
  }): Promise<CandidateRow[]> =>
    needsStrictPackCheck
      ? prisma.question.findMany({
          ...args,
          select: {
            id: true,
            unitId: true,
            examYear: true,
            sittingLabel: true,
            packFaculties: true,
            category: true,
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
    if (answeredIds && answeredIds.size > 0) {
      candidates = candidates.filter((q) => !answeredIds!.has(q.id));
    }
    if ((onlyIncorrect || onlyFavorites || withImagesOnly || onlyUnanswered) && candidates.length === 0) {
      throw new ApiError(
        400,
        "NO_MATCHING_QUESTIONS",
        withImagesOnly
          ? "Aucune question avec image ne correspond à ce filtre."
          : onlyFavorites
            ? "Aucune question favorite ne correspond à ce filtre."
            : "Aucune question ne correspond à ce filtre."
      );
    }
  } else if (hasSelectiveFilter) {
    // Selective filters already hit secondary indexes (status+category, status+unit_id,
    // exam_year, etc.). Avoid `ORDER BY id ASC` here so Postgres doesn't walk the 117k-row
    // PK btree looking for matching rows.
    const extraForUnanswered = answeredIds ? answeredIds.size : 0;
    const multiplier = needsStrictPackCheck ? 5 : 3;
    const floor = needsStrictPackCheck ? 120 : 60;
    const boundedTake = Math.min(Math.max(size * multiplier, floor), Math.max(size, 2500)) + extraForUnanswered;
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
    const poolMultiplier = needsStrictPackCheck ? 4 : 3;
    const poolLimit = Math.min(Math.max(size * poolMultiplier, 60), Math.max(size, 2000)) + extraForUnanswered;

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

  let allowedCandidates = shuffled;

  if (needsStrictPackCheck && configsMap) {
    // Batch-fetch unit -> year -> faculty metadata once and strictly filter candidates.
    const distinctUnitIds = [
      ...new Set(
        shuffled
          .map((q) => q.unitId)
          .filter((uid): uid is string => typeof uid === "string" && uid.length > 0)
      ),
    ];
    const unitMetaRows =
      distinctUnitIds.length > 0
        ? await prisma.unit.findMany({
            where: { id: { in: distinctUnitIds } },
            select: {
              id: true,
              module: {
                select: {
                  year: {
                    select: {
                      label: true,
                      facultyId: true,
                      faculty: { select: { slug: true } },
                    },
                  },
                },
              },
            },
          })
        : [];
    const unitMetaById = new Map(unitMetaRows.map((u) => [u.id, u]));

    allowedCandidates = shuffled.filter((question) => {
      const unitMeta = question.unitId ? unitMetaById.get(question.unitId) : undefined;
      const yearLabelMeta = unitMeta?.module.year.label ?? null;
      const facultyIdMeta = unitMeta?.module.year.facultyId ?? null;
      const facultySlugMeta = unitMeta?.module.year.faculty.slug ?? null;
      return isQuestionAllowedForUser(
        {
          yearLabel: yearLabelMeta,
          facultyId: facultyIdMeta,
          facultySlug: facultySlugMeta,
          examYear: question.examYear ?? null,
          sittingLabel: question.sittingLabel ?? null,
          packFaculties: question.packFaculties ?? null,
          category: question.category ?? null,
        },
        packAccesses,
        configsMap,
        { allResidanatFaculties: Boolean(premiumScope?.allResidanatFaculties) }
      );
    });

    if (shuffled.length > 0 && allowedCandidates.length === 0) {
      throw new ApiError(
        403,
        "PACK_LOCKED",
        "Ce pack ou cette faculté nécessite un abonnement Premium correspondant."
      );
    }
  }

  const initialSelected = allowedCandidates.slice(0, size);
  if (initialSelected.length === 0) {
    throw new ApiError(
      400,
      "NO_MATCHING_QUESTIONS",
      "Aucune question disponible pour cette combinaison de filtres."
    );
  }
  const selectedIds = initialSelected.map((q) => q.id);
  const [selected, optionRows] = await Promise.all([
    orderSelectedQuestions(prisma, initialSelected, sort),
    prisma.questionOption.findMany({
      where: { questionId: { in: selectedIds } },
      orderBy: { orderIndex: "asc" },
      select: { id: true, questionId: true },
    }),
  ]);

  const optionsByQuestionId = new Map<string, string[]>();
  for (const opt of optionRows) {
    let list = optionsByQuestionId.get(opt.questionId);
    if (!list) {
      list = [];
      optionsByQuestionId.set(opt.questionId, list);
    }
    list.push(opt.id);
  }

  const sessionQuestionRows = selected.map((question, index) => {
    const optIds = optionsByQuestionId.get(question.id);
    return {
      id: randomUUID(),
      questionId: question.id,
      presentedOrder: index,
      optionOrder: optIds && optIds.length > 0 ? optIds : undefined,
    };
  });

  const session = await prisma.studySession.create({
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

  const dailyQuestions = enforceDailyLimit
    ? {
        limit: 0,
        usedToday: 0,
        remaining: 0,
        isUnlimited: true,
        premiumYearId: coveredYearId,
        limitedBySize: selected.length < Math.min(size, allowedCandidates.length),
      }
    : null;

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
      withImagesOnly: body.withImagesOnly,
      size: body.size,
      isOfficialMock: body.isOfficialMock,
      timeLimitSeconds: body.timeLimitSeconds,
      sort: body.sort,
      showStats: body.showStats,
    });
    res.status(201).json({ session });
    triggerQcmAbuseCheck(req, session.questionCount, session.id);
  } catch (err) {
    next(err);
  }
}

router.post(
  "/",
  requireQcmAccess,
  limitQcmSessionBurst,
  limitSessionCreates,
  validateBody(createSessionSchema),
  createSession
);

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

export async function listSessions(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { page, limit, mode } = req.query as unknown as z.infer<typeof listSessionsQuerySchema>;

    const where = { userId, ...(mode ? { mode } : {}), sessionQuestions: { some: {} } };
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
              orderBy: [{ answeredAt: "desc" }, { id: "desc" }],
              take: 1,
              select: { isCorrect: true },
            },
            question: {
              select: {
                id: true,
                type: true,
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
        let gradedCount = 0;
        let ungradedQrocCount = 0;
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
            gradedCount: number;
            correct: number;
          }
        >();
        const isUntimedPractice =
          session.mode === "practice" && !(session.timeLimitSeconds !== null && session.timeLimitSeconds > 0);
        for (const sq of session.sessionQuestions) {
          const latest = sq.attempts[0] ?? null;
          const isAnswered = latest !== null;
          const isCorrect = latest?.isCorrect === true;
          const isGraded = latest?.isCorrect === true || latest?.isCorrect === false;
          const countsInGraded =
            isGraded || (isAutoGradableType(sq.question.type) && !isUntimedPractice && session.completedAt !== null);
          if (isAnswered) answered += 1;
          if (isCorrect) correct += 1;
          if (countsInGraded) gradedCount += 1;
          if (sq.question.type === "QROC" && !isGraded) ungradedQrocCount += 1;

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
            gradedCount: 0,
            correct: 0,
          };
          entry.total += 1;
          if (isAnswered) entry.answered += 1;
          if (countsInGraded) entry.gradedCount += 1;
          if (isCorrect) entry.correct += 1;
          byUnit.set(key, entry);
        }
        const hideCorrectness = session.mode === "exam" && session.completedAt === null;
        const computedScore =
          hideCorrectness
            ? null
            : session.score !== null
              ? serializeScore(session.score)
              : gradedCount > 0
                ? Math.round((correct / gradedCount) * 10000) / 100
                : null;
        return {
          id: session.id,
          name: session.name,
          mode: session.mode,
          startedAt: session.startedAt,
          completedAt: session.completedAt,
          score: computedScore,
          totalQuestions: session.sessionQuestions.length,
          gradedCount: hideCorrectness ? null : gradedCount,
          ungradedQrocCount,
          stats: {
            total: session.sessionQuestions.length,
            answered,
            gradedCount: hideCorrectness ? null : gradedCount,
            ungradedQrocCount,
            correct: hideCorrectness ? null : correct,
          },
          units: [...byUnit.values()].map((u) => ({
            ...u,
            gradedCount: hideCorrectness ? null : u.gradedCount,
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
    if (!fullSession) throw new ApiError(404, "SESSION_NOT_FOUND", "No session exists with this id.");
    const access = await loadQuestionAccess(req.auth!.userId);
    res.status(200).json({ session: formatSessionForResponse(fullSession, access) });
    triggerQcmAbuseCheck(req, fullSession.sessionQuestions.length, fullSession.id);
  } catch (err) {
    next(err);
  }
}

router.get(
  "/:id",
  requireQcmAccess,
  limitQcmBurst,
  limitSessionReads,
  validateParams(uuidParam("id")),
  getSessionDetail
);

// POST /api/sessions/:id/answers — submit answer(s) for a question in-session.
export const submitAnswerSchema = z.object({
  questionId: z.string().uuid(),
  selectedOptionIds: z.array(z.string().uuid()).optional(),
  freeTextAnswer: z.string().trim().max(4000).optional(),
});

// BR-4: build a receipt from an allowlist. Even an unrestricted exam
// participant gets no feedback fields until the completed results view.
export function formatSessionAttempt(
  mode: string,
  attempt: Attempt,
  question: ScopedQuestion & {
    explanationRichtext: Prisma.JsonValue;
    modelAnswer?: string | null;
    options: { id: string; isCorrect: boolean }[];
  },
  access: QuestionAccess | null
) {
  const receipt = {
    id: attempt.id,
    sessionQuestionId: attempt.sessionQuestionId,
    selectedOptionIds: attempt.selectedOptionIds,
    freeTextAnswer: attempt.freeTextAnswer,
    answeredAt: attempt.answeredAt,
  };
  if (mode !== "practice") return receipt;
  if (!access || !hasSessionQuestionAccess(access, question)) {
    return {
      ...receipt,
      explanation: null,
      ...(question.modelAnswer !== undefined ? { modelAnswer: null } : {}),
      explanationLocked: true,
    };
  }
  return {
    ...receipt,
    isCorrect: attempt.isCorrect,
    explanation: question.explanationRichtext,
    ...(question.modelAnswer !== undefined ? { modelAnswer: question.modelAnswer } : {}),
    explanationLocked: false,
    correctOptionIds: question.options.filter((option) => option.isCorrect).map((option) => option.id),
  };
}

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

    const { attempt, sessionQuestion, mode } = await prisma.$transaction(async (tx) => {
      // Held through the insert. A concurrent submit must wait for this
      // answer to commit, or complete first and make this write ineligible.
      const [lockedSession] = await tx.$queryRaw<
        Array<{ completed_at: Date | null; mode: string; time_limit_seconds: number | null; started_at: Date }>
      >`SELECT completed_at, mode, time_limit_seconds, started_at FROM study_sessions
        WHERE id = ${id}::uuid AND user_id = ${session.userId}::uuid FOR SHARE`;
      if (!lockedSession || lockedSession.completed_at) {
        throw new ApiError(409, "SESSION_ALREADY_COMPLETED", "This session has already been submitted.");
      }
      const answeredAt = new Date();
      if (
        isExamAnswerExpired(
          lockedSession.mode,
          lockedSession.time_limit_seconds,
          lockedSession.started_at,
          answeredAt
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
              ...sessionScopeSelect,
              explanationRichtext: true,
              modelAnswer: true,
              options: { select: { id: true, isCorrect: true } },
            },
          },
        },
      });
      if (!sq) {
        throw new ApiError(404, "SESSION_QUESTION_NOT_FOUND", "This question is not part of this session.");
      }

      const createdAttempt = await tx.attempt.create({
        data: {
          sessionQuestionId: sq.id,
          selectedOptionIds: selectedOptionIds ?? undefined,
          freeTextAnswer: freeTextAnswer ?? undefined,
          isCorrect: gradeAnswer(sq.question.type, sq.question.options, selectedOptionIds ?? []),
          answeredAt,
        },
      });

      return { attempt: createdAttempt, sessionQuestion: sq, mode: lockedSession.mode };
    });

    const access = mode === "practice" ? await loadQuestionAccess(session.userId) : null;
    res.status(201).json({ attempt: formatSessionAttempt(mode, attempt, sessionQuestion.question, access) });
  } catch (err) {
    next(err);
  }
}

router.post("/:id/answers", validateParams(uuidParam("id")), validateBody(submitAnswerSchema), submitAnswer);

// POST /api/sessions/:id/answers/self-grade — student self-grades a QROC attempt
// ("J'avais juste" = true, "À revoir" = false). Allowed in practice mode after
// submitting freeTextAnswer AND post-completion on the Results page. Updates
// Attempt.isCorrect, triggers SM-2 review queue update, and recalculates
// completed session score cleanly.
export const selfGradeSchema = z.object({
  questionId: z.string().uuid(),
  isCorrect: z.boolean(),
});

export async function selfGradeQroc(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const userId = req.auth!.userId;
    const { questionId, isCorrect } = req.body as z.infer<typeof selfGradeSchema>;

    const session = await requireOwnedSession(id, userId);

    // BR-4: never reveal or grade mid-exam before completion.
    if (session.mode === "exam" && session.completedAt === null) {
      throw new ApiError(
        403,
        "EXAM_RESULTS_WITHHELD",
        "Self-grading unlocks when the exam is finished and results are revealed."
      );
    }

    const sq = await prisma.sessionQuestion.findFirst({
      where: { sessionId: id, questionId },
      select: {
        id: true,
        question: { select: { id: true, type: true } },
      },
    });
    if (!sq) {
      throw new ApiError(404, "SESSION_QUESTION_NOT_FOUND", "This question is not part of this session.");
    }
    if (sq.question.type !== "QROC") {
      throw new ApiError(400, "NOT_A_QROC_QUESTION", "Self-grading is only supported for QROC questions.");
    }

    const latestAttempt = await prisma.attempt.findFirst({
      where: { sessionQuestionId: sq.id },
      orderBy: [{ answeredAt: "desc" }, { id: "desc" }],
      select: { id: true, sessionQuestionId: true, freeTextAnswer: true, answeredAt: true },
    });
    if (!latestAttempt) {
      throw new ApiError(404, "ATTEMPT_NOT_FOUND", "Submit an answer for this QROC before self-grading.");
    }

    const now = new Date();
    const updatedAttempt = await prisma.attempt.update({
      where: { id: latestAttempt.id },
      data: { isCorrect },
      select: { id: true, sessionQuestionId: true, freeTextAnswer: true, isCorrect: true, answeredAt: true },
    });

    // Trigger SM-2 spaced-repetition hook:
    // - "À revoir" (false) enters / resets the review queue (quality 1).
    // - "J'avais juste" (true) advances an existing review queue item (quality 4).
    try {
      const existingReview = await prisma.reviewQueueItem.findUnique({
        where: { userId_questionId: { userId, questionId } },
        select: { id: true, easeFactor: true, lastReviewedAt: true },
      });
      if (!isCorrect) {
        const settings = await prisma.reviewSettings.findUnique({
          where: { userId },
          select: { isEnabled: true },
        });
        if (existingReview || autoReviewEnabled(settings)) {
          const schedule = computeNextReviewSchedule({
            easeFactor: existingReview ? Number(existingReview.easeFactor) : 2.5,
            lastReviewedAt: existingReview?.lastReviewedAt ?? null,
            quality: 1,
            now,
          });
          await prisma.reviewQueueItem.upsert({
            where: { userId_questionId: { userId, questionId } },
            create: {
              userId,
              questionId,
              easeFactor: schedule.easeFactor,
              lastReviewedAt: schedule.lastReviewedAt,
              dueAt: now,
            },
            update: {
              easeFactor: schedule.easeFactor,
              lastReviewedAt: schedule.lastReviewedAt,
              dueAt: schedule.dueAt,
            },
          });
        }
      } else if (existingReview) {
        const schedule = computeNextReviewSchedule({
          easeFactor: Number(existingReview.easeFactor),
          lastReviewedAt: existingReview.lastReviewedAt,
          quality: 4,
          now,
        });
        await prisma.reviewQueueItem.update({
          where: { id: existingReview.id },
          data: {
            easeFactor: schedule.easeFactor,
            lastReviewedAt: schedule.lastReviewedAt,
            dueAt: schedule.dueAt,
          },
        });
      }
    } catch (err) {
      console.error(`[sessions:self-grade] SM-2 review hook failed for question ${questionId}`, err);
    }

    // Recompute session graded counts (and persist updated score if session is completed).
    const allSq = await prisma.sessionQuestion.findMany({
      where: { sessionId: id },
      select: {
        question: { select: { id: true, type: true } },
        attempts: {
          orderBy: [{ answeredAt: "desc" }, { id: "desc" }],
          take: 1,
          select: { isCorrect: true },
        },
      },
    });
    const isUntimedPractice =
      session.mode === "practice" && !(session.timeLimitSeconds !== null && session.timeLimitSeconds > 0);
    const summary = computeSessionGradingSummary(allSq, { mode: isUntimedPractice ? "practice" : "exam" });

    if (session.completedAt !== null) {
      await prisma.studySession.update({
        where: { id },
        data: { score: summary.score },
      });
    }

    res.status(200).json({
      attempt: updatedAttempt,
      sessionScore: summary.score,
      gradedCount: summary.gradedCount,
      correctCount: summary.correctCount,
      ungradedQrocCount: summary.ungradedQrocCount,
    });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/:id/answers/self-grade",
  validateParams(uuidParam("id")),
  validateBody(selfGradeSchema),
  selfGradeQroc
);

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
      select: { question: { select: sessionScopeSelect } },
    });
    if (!sessionQuestion) {
      throw new ApiError(404, "SESSION_QUESTION_NOT_FOUND", "This question is not part of this session.");
    }

    // Check before loading the answer key, personalizing or reserving a credit.
    const access = await loadQuestionAccess(userId);
    if (!hasSessionQuestionAccess(access, sessionQuestion.question)) {
      throw new ApiError(403, "PACK_LOCKED", "This question is not available on your current plan.");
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
    if (!isAnyAiProviderConfigured()) {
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
        `No AI credits remaining today (${reservation.dailyAllowance} per day on your plan). Your balance resets at ${reservation.resetAt.toISOString()}.`,
        formatCreditsExhaustedDetails(reservation)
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
        console.error(`[sessions:hint] unsafe hint discarded for question ${questionId}: ${redactKeyLike(err.message)}`);
        throw new ApiError(
          502,
          "HINT_UNSAFE",
          "Could not produce a hint that keeps the answer hidden. No credit was used — please try again."
        );
      }

      if (err instanceof ContextualHintError && err.reason === "QUOTA_EXHAUSTED") {
        throw new ApiError(
          503,
          "AI_QUOTA_EXHAUSTED",
          "The AI provider's free quota is temporarily exhausted. No credit was used — please try again later."
        );
      }

      if (err instanceof ContextualHintError && err.reason === "NOT_CONFIGURED") {
        throw new ApiError(
          503,
          "AI_NOT_CONFIGURED",
          "AI features are not configured on this server. No credit was used."
        );
      }

      console.error(
        `[sessions:hint] generation failed for question ${questionId}`,
        redactKeyLike(err instanceof Error ? err.message : String(err))
      );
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
        ...serializeReservationCredits(reservation),
      },
    });
  } catch (err) {
    next(err);
  }
}

router.post("/:id/hints", validateParams(uuidParam("id")), validateBody(hintSchema), requestHint);

// Keep this lock and the subsequent attempt read in separate statements:
// after waiting on an answer's FOR SHARE, READ COMMITTED must see its insert.
// A second submit sees the first submit's stored result under the same lock.
export async function completeSessionInTransaction(
  tx: Prisma.TransactionClient,
  { id, userId }: Pick<StudySession, "id" | "userId">
) {
  const [locked] = await tx.$queryRaw<
    Array<Pick<StudySession, "completedAt" | "score" | "mode" | "timeLimitSeconds">>
  >`
    SELECT completed_at AS "completedAt", score, mode, time_limit_seconds AS "timeLimitSeconds" FROM study_sessions
    WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
  if (!locked) throw new ApiError(404, "SESSION_NOT_FOUND", "No session exists with this id.");
  if (locked.completedAt) return { completedAt: locked.completedAt, score: locked.score, newlyAwardedBadgeIds: [] };

  const rows = await tx.$queryRaw<
    Array<{ question_id: string; question_type: string; is_correct: boolean | null; has_attempt: boolean }>
  >`
    SELECT sq.question_id, q.type AS question_type, la.is_correct, (la.id IS NOT NULL) AS has_attempt
    FROM session_questions sq
    INNER JOIN questions q ON q.id = sq.question_id
    LEFT JOIN LATERAL (
      SELECT a.id, a.is_correct
      FROM attempts a
      WHERE a.session_question_id = sq.id
      ORDER BY a.answered_at DESC, a.id DESC
      LIMIT 1
    ) la ON true
    WHERE sq.session_id = ${id}::uuid`;

  const sessionQuestions = rows.map((row) => ({
    question: { id: row.question_id, type: row.question_type },
    attempts: row.has_attempt ? [{ isCorrect: row.is_correct }] : [],
  }));
  const isUntimedPractice =
    locked.mode === "practice" && !(locked.timeLimitSeconds !== null && locked.timeLimitSeconds > 0);
  const summary = computeSessionGradingSummary(sessionQuestions, {
    mode: isUntimedPractice ? "practice" : "exam",
  });
  const completedAt = new Date();
  const completed = await tx.studySession.update({
    where: { id, userId, completedAt: null },
    data: {
      completedAt,
      score: summary.score,
    },
    select: { completedAt: true, score: true },
  });

  const streak = await updateStreakForUser(tx, userId);
  try {
    await awardSessionPoints(tx, {
      userId,
      sessionId: id,
      streakDays: streak.currentStreakDays,
      correctCount: summary.correctCount,
    });
  } catch (err) {
    console.error(`[sessions:submit] points-award failed for session ${id}`, err);
  }

  let newlyAwardedBadgeIds: string[] = [];
  try {
    const newlyAwarded = await checkAndAwardBadges(tx, {
      userId,
      currentStreakDays: streak.currentStreakDays,
    });
    newlyAwardedBadgeIds = newlyAwarded.map((userBadge) => userBadge.badgeId);
  } catch (err) {
    console.error(`[sessions:submit] badge-award check failed for session ${id}`, err);
  }

  // Only explicitly missed interactive questions (including self-graded QROCs)
  // enter review. Unanswered questions lower the score but are not attempts.
  const wrongQuestionIds = [...new Set(
    sessionQuestions
      .filter((sq) => (isAutoGradableType(sq.question.type) || sq.question.type === "QROC") && sq.attempts[0]?.isCorrect === false)
      .map((sq) => sq.question.id)
  )];
  if (wrongQuestionIds.length > 0) {
    const settings = await tx.reviewSettings.findUnique({
      where: { userId },
      select: { isEnabled: true },
    });
    if (autoReviewEnabled(settings)) {
      await tx.$executeRaw`
        INSERT INTO "review_queue_items" ("id", "user_id", "question_id", "due_at")
        SELECT gen_random_uuid(), ${userId}::uuid, qid, ${completedAt}
        FROM unnest(${wrongQuestionIds}::uuid[]) AS qid
        ON CONFLICT ("user_id", "question_id") DO NOTHING`;
    }
  }
  return { ...completed, newlyAwardedBadgeIds };
}

// POST /api/sessions/:id/submit — finalize session, even after the exam deadline.
async function finalizeSession(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const session = await requireOwnedSession(id, req.auth!.userId);
    const completedResult = session.completedAt
      ? { ...session, newlyAwardedBadgeIds: [] }
      : await prisma.$transaction((tx) => completeSessionInTransaction(tx, session), {
          maxWait: 10000,
          timeout: 20000,
        });

    // Badge-earned push (V1 push feature) — fired here, after the transaction has
    // committed, using the plain `prisma` client (not `tx`, which is now closed).
    for (const badgeId of completedResult.newlyAwardedBadgeIds) {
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
        score: serializeScore(completedResult.score),
      },
    });

    // Best-effort non-blocking refresh of the student's cohort leaderboard
    // snapshots so their rank updates immediately without waiting for the 03:00 cron.
    if (!session.completedAt) {
      void (async () => {
        try {
          const owner = await prisma.user.findUnique({
            where: { id: session.userId },
            select: { facultyId: true, yearId: true },
          });
          if (owner?.facultyId && owner?.yearId) {
            await refreshLeaderboardForCohort(owner.facultyId, owner.yearId);
            await refreshContributorsLeaderboardForCohort(owner.facultyId, owner.yearId);
          }
        } catch (err) {
          console.error("[sessions:submit] leaderboard refresh failed:", err);
        }
      })();
    }
  } catch (err) {
    next(err);
  }
}

router.post("/:id/submit", validateParams(uuidParam("id")), finalizeSession);

// GET /api/sessions/:id/results — results + explanations.
type SessionResultRow = {
  sq_id: string;
  presented_order: number;
  option_order: Prisma.JsonValue;
  question_id: string;
  question_type: string;
  question_source: string;
  question_difficulty: string | null;
  exam_year: number | null;
  category: string | null;
  sitting_label: string | null;
  pack_faculties?: string[] | null;
  unit_id: string;
  module_id: string;
  year_id: string;
  year_label: string;
  faculty_id: string;
  faculty_slug: string;
  body_richtext: Prisma.JsonValue;
  explanation_richtext: Prisma.JsonValue;
  model_answer?: string | null;
  has_attempt: boolean;
  selected_option_ids: Prisma.JsonValue;
  free_text_answer: string | null;
  is_correct: boolean | null;
};

type ResultOption = { id: string; bodyText: string; isCorrect: boolean; orderIndex: number };
type ResultPart = { id: string; partOrder: number; promptText: string; expectedAnswerText: string | null };

export function formatSessionResult(
  access: QuestionAccess,
  row: SessionResultRow,
  options: ResultOption[],
  parts: ResultPart[]
) {
  const allowed = canAccessQuestion({
    ...access,
    q: {
      yearId: row.year_id,
      yearLabel: row.year_label,
      moduleId: row.module_id,
      facultyId: row.faculty_id,
      facultySlug: row.faculty_slug,
      examYear: row.exam_year,
      sittingLabel: row.sitting_label,
      packFaculties: row.pack_faculties ?? null,
      category: row.category,
    },
  });
  // Preserve the student's submission and position, but no paid rich text
  // (including embedded media), option flags or clinical-case answers.
  return {
    sessionQuestionId: row.sq_id,
    presentedOrder: row.presented_order,
    question: {
      id: row.question_id,
      type: row.question_type,
      source: row.question_source,
      difficulty: row.question_difficulty,
      bodyRichtext: allowed ? row.body_richtext : null,
      modelAnswer: allowed ? (row.model_answer ?? null) : null,
    },
    studentAnswer: row.has_attempt
      ? { selectedOptionIds: row.selected_option_ids, freeTextAnswer: row.free_text_answer }
      : null,
    isCorrect: allowed && row.has_attempt ? row.is_correct : null,
    options: allowed ? reorderOptions(options, row.option_order) : [],
    clinicalCaseParts: allowed ? parts : [],
    explanation: allowed ? row.explanation_richtext : null,
    modelAnswer: allowed ? (row.model_answer ?? null) : null,
    explanationLocked: !allowed,
  };
}

async function getSessionResults(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const session = await requireOwnedSession(id, req.auth!.userId);

    if (!session.completedAt) {
      throw new ApiError(409, "SESSION_NOT_COMPLETED", "This session has not been submitted yet.");
    }

    // Single indexed query joining session_questions + questions + latest attempt via LATERAL
    // (cuts 5 Prisma sub-queries down to 2-3 tight indexed queries).
    const rows = await prisma.$queryRaw<SessionResultRow[]>`
      SELECT
        sq.id AS sq_id,
        sq.presented_order,
        sq.option_order,
        q.id AS question_id,
        q.type AS question_type,
        q.source AS question_source,
        q.difficulty AS question_difficulty,
        q.exam_year,
        q.category,
        q.sitting_label,
        q.pack_faculties,
        q.unit_id,
        u.module_id,
        m.year_id,
        y.label AS year_label,
        y.faculty_id,
        f.slug AS faculty_slug,
        q.body_richtext,
        q.explanation_richtext,
        q.model_answer,
        (la.id IS NOT NULL) AS has_attempt,
        la.selected_option_ids,
        la.free_text_answer,
        la.is_correct
      FROM session_questions sq
      INNER JOIN questions q ON q.id = sq.question_id
      INNER JOIN units u ON u.id = q.unit_id
      INNER JOIN modules m ON m.id = u.module_id
      INNER JOIN years y ON y.id = m.year_id
      INNER JOIN faculties f ON f.id = y.faculty_id
      LEFT JOIN LATERAL (
        SELECT a.id, a.selected_option_ids, a.free_text_answer, a.is_correct
        FROM attempts a
        WHERE a.session_question_id = sq.id
        ORDER BY a.answered_at DESC, a.id DESC
        LIMIT 1
      ) la ON true
      WHERE sq.session_id = ${id}::uuid
      ORDER BY sq.presented_order ASC`;

    const questionIds = [...new Set(rows.map((r) => r.question_id))];
    const clinicalCaseQuestionIds = [
      ...new Set(rows.filter((r) => r.question_type === "CLINICAL_CASE").map((r) => r.question_id)),
    ];

    const optionsByQuestionId = new Map<string, ResultOption[]>();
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

    const partsByQuestionId = new Map<string, ResultPart[]>();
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

    const access = await loadQuestionAccess(session.userId);
    const results = rows.map((row) => formatSessionResult(
      access,
      row,
      optionsByQuestionId.get(row.question_id) ?? [],
      partsByQuestionId.get(row.question_id) ?? []
    ));

    // Compute remaining unanswered count for untimed practice sessions scoped to
    // a small set of modules/units so results can offer "Continuer les QCM restantes".
    let continuation: {
      remainingUnansweredCount: number;
      unitIds?: string[];
      moduleIds?: string[];
    } | null = null;
    const isUntimedPractice =
      session.mode === "practice" && !(session.timeLimitSeconds !== null && session.timeLimitSeconds > 0);
    if (isUntimedPractice && rows.length > 0) {
      const sessionUnitIds = [...new Set(rows.map((r) => r.unit_id))];
      const sessionModuleIds = [...new Set(rows.map((r) => r.module_id))];
      const scopeByModule = sessionModuleIds.length === 1 && sessionUnitIds.length > 1;
      if (scopeByModule || (sessionUnitIds.length > 0 && sessionUnitIds.length <= 20)) {
        const viewerRow = await prisma.user.findUnique({
          where: { id: session.userId },
          select: { universityId: true },
        });
        const viewerUniversityId = viewerRow?.universityId ?? null;
        continuation = await computeContinuationForSession(prisma, {
          userId: session.userId,
          viewerUniversityId,
          scopeByModule,
          sessionModuleIds,
          sessionUnitIds,
          access,
        });
      }
    }

    const scoring = computeTwoSystemScores(
      rows.map((row) => ({
        type: row.question_type,
        options: optionsByQuestionId.get(row.question_id) ?? [],
        selectedOptionIds: Array.isArray(row.selected_option_ids)
          ? row.selected_option_ids.filter((v): v is string => typeof v === "string")
          : [],
        hasAttempt: row.has_attempt,
        isCorrect: row.is_correct,
      })),
      { mode: isUntimedPractice ? "practice" : "exam" }
    );

    res.status(200).json({
      session: {
        id: session.id,
        name: session.name,
        mode: session.mode,
        timeLimitSeconds: session.timeLimitSeconds,
        // Read-side of the FR-16 toggle: false tells the results UI to render a plain
        // score without the detailed accuracy/breakdown section.
        showStats: session.showStats,
        resultSort: session.resultSort,
        startedAt: session.startedAt,
        completedAt: session.completedAt,
        score: serializeScore(session.score),
        continuation,
      },
      scoring,
      results,
    });
    triggerQcmAbuseCheck(req, rows.length, session.id);
  } catch (err) {
    next(err);
  }
}

router.get(
  "/:id/results",
  requireQcmAccess,
  limitQcmBurst,
  limitSessionReads,
  validateParams(uuidParam("id")),
  getSessionResults
);

export async function computeContinuationForSession(
  db: Pick<typeof prisma, "$queryRaw">,
  params: {
    userId: string;
    viewerUniversityId: string | null;
    scopeByModule: boolean;
    sessionModuleIds: string[];
    sessionUnitIds: string[];
    access: Awaited<ReturnType<typeof loadQuestionAccess>>;
  }
): Promise<{
  remainingUnansweredCount: number;
  unitIds?: string[];
  moduleIds?: string[];
} | null> {
  const { userId, viewerUniversityId, scopeByModule, sessionModuleIds, sessionUnitIds, access } = params;
  const scopeClause = scopeByModule
    ? Prisma.sql`u.module_id = ${sessionModuleIds[0]!}::uuid`
    : Prisma.sql`q.unit_id IN (${Prisma.join(sessionUnitIds.map((uid) => Prisma.sql`${uid}::uuid`))})`;
  const universityClause = viewerUniversityId
    ? Prisma.sql`(q.university_id IS NULL OR q.university_id = ${viewerUniversityId}::uuid)`
    : Prisma.sql`q.university_id IS NULL`;

  const entitlementClause = !access.premiumScope?.unrestricted
    ? buildEntitledCountsSqlClause(access.userEnt, {}, access.configsMap)
    : null;
  const entitlementSql = entitlementClause ? Prisma.sql`AND ${entitlementClause}` : Prisma.empty;

  const [remRow] = await db.$queryRaw<Array<{ remaining: bigint | number }>>`
    SELECT COUNT(*)::bigint AS remaining
    FROM questions q
    INNER JOIN units u ON u.id = q.unit_id
    INNER JOIN modules m ON m.id = u.module_id
    INNER JOIN years y ON y.id = m.year_id
    INNER JOIN faculties f ON f.id = y.faculty_id
    WHERE q.status = 'approved'
      AND f.rollout_status IN ('beta', 'live')
      AND ${universityClause}
      AND ${scopeClause}
      ${entitlementSql}
      AND NOT EXISTS (
        SELECT 1
        FROM session_questions sq
        INNER JOIN study_sessions s ON s.id = sq.session_id
        INNER JOIN attempts a ON a.session_question_id = sq.id
        WHERE sq.question_id = q.id
          AND s.user_id = ${userId}::uuid
      )`;
  const remainingUnansweredCount = Number(remRow?.remaining ?? 0);
  if (remainingUnansweredCount <= 0) return null;
  return {
    remainingUnansweredCount,
    ...(scopeByModule ? { moduleIds: sessionModuleIds } : { unitIds: sessionUnitIds }),
  };
}

export default router;
