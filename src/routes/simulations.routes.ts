import { randomUUID } from "node:crypto";
import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { requireVerifiedEmail } from "../middleware/requireVerifiedEmail";
import { limitAiCalls } from "../middleware/rateLimit";
import { uuidParam } from "../lib/common-schemas";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { getOrLoadCached, invalidateResponseCache } from "../lib/response-cache";
import { shuffle } from "../lib/shuffle";
import { resolveViewerUniversityId } from "../lib/university-scope";
import {
  buildEntitledQuestionPrismaFilter,
  getUserEntitlements,
  hasAnyPaidEntitlement,
  hasFullFacultyAccess,
} from "../lib/entitlements";
import { loadPackConfigsMap } from "../lib/pack-scope";
import {
  ensureAiCreditBalance,
  formatCreditsExhaustedDetails,
  getAiCreditBalance,
  refundAiCredit,
  reserveAiCredit,
  resolveAiCreditAllowances,
  serializeReservationCredits,
} from "../lib/ai/credits";
import {
  GeminiError,
  generateGeminiText,
  isAnyAiProviderConfigured,
  redactKeyLike,
} from "../lib/ai/gemini";
import {
  computeFairRemainingSeconds,
  computeSimulationLeaderboard,
  parseSimulationDescription,
  selectAdaptiveQuestionIds,
  selectDeterministicQuestionIds,
  shuffleForStudent,
  type LeaderboardEntryInput,
} from "../lib/simulation-logic";
import { buildSimulationPoolWhere } from "../lib/simulation-pool";
import { buildSessionForUser } from "./sessions.routes";

// Scheduled simulations + On-Demand Simulator + Leaderboards + Post-Exam AI Debrief.
//
// Status is DERIVED from scheduledAt/durationMinutes/cancelledAt — never
// stored, so no cron/job is needed for transitions:
//   cancelled — cancelledAt set (admin-cancelled, terminal)
//   completed — now past the end
//   live      — now inside [start, end]
//   scheduled — now before the start
export type SimulationStatus = "scheduled" | "live" | "completed" | "cancelled";

export function simulationStatusOf(sim: {
  scheduledAt: Date;
  durationMinutes: number;
  cancelledAt: Date | null;
}): { status: SimulationStatus; endsAt: Date } {
  const endsAt = new Date(sim.scheduledAt.getTime() + sim.durationMinutes * 60_000);
  if (sim.cancelledAt !== null) return { status: "cancelled", endsAt };
  const now = new Date();
  if (now < sim.scheduledAt) return { status: "scheduled", endsAt };
  if (now > endsAt) return { status: "completed", endsAt };
  return { status: "live", endsAt };
}

const SESSION_WINDOW_PAD_MS = 5 * 60_000;
const PUBLIC_SIMULATIONS_CACHE_TTL_MS = 5 * 60 * 1000;
const PUBLIC_SIMULATIONS_CACHE_CONTROL =
  "public, max-age=30, s-maxage=120, stale-while-revalidate=300";

function serializeScore(score: { toNumber: () => number } | null): number | null {
  return score === null ? null : score.toNumber();
}

const uuidListQueryParam = z.preprocess((value) => {
  if (value === undefined || value === "") return undefined;
  const parts = Array.isArray(value) ? value : String(value).split(",");
  const cleaned = parts.map((p) => String(p).trim()).filter((p) => p.length > 0);
  return cleaned.length > 0 ? cleaned : undefined;
}, z.array(z.string().uuid()).max(30).optional());

const router = Router();

// ---------------------------------------------------------------------------
// GET /api/simulations — upcoming/live/past scheduled exams
// ---------------------------------------------------------------------------
const listQuerySchema = z.object({
  facultyId: z.string().uuid().optional(),
  yearId: z.string().uuid().optional(),
  status: z.enum(["scheduled", "live", "completed", "cancelled"]).optional(),
});

async function listSimulations(req: Request, res: Response, next: NextFunction) {
  try {
    const { facultyId, yearId, status } = req.query as z.infer<typeof listQuerySchema>;
    const viewerId = req.auth?.userId ?? null;

    const loadSims = () =>
      prisma.simulation.findMany({
        where: {
          ...(facultyId ? { facultyId } : {}),
          ...(yearId ? { yearId } : {}),
          faculty: {
            rolloutStatus: { in: ["beta", "live"] },
            ...(facultyId ? {} : { slug: { not: "medicine" } }),
          },
        },
        include: {
          faculty: { select: { id: true, name: true } },
          year: { select: { id: true, label: true } },
          _count: { select: { registrations: true } },
          ...(viewerId
            ? { registrations: { where: { userId: viewerId }, select: { id: true } } }
            : {}),
        },
        orderBy: { scheduledAt: "asc" },
      });

    // Unauthenticated catalog reads share a stampede-proof cache key (status is
    // still derived live in memory below so scheduled -> live -> completed
    // transitions remain exact). Authenticated reads stay isolated and uncached
    // so per-user registrations and mySession remain fresh.
    const sims =
      viewerId === null
        ? await getOrLoadCached(
            `sim:list:public:${facultyId ?? "all"}:${yearId ?? "all"}`,
            PUBLIC_SIMULATIONS_CACHE_TTL_MS,
            loadSims
          )
        : await loadSims();

    // Sequentially fetch the viewer's official mock StudySession rows in ONE query (no N+1).
    const simTitles = [...new Set(sims.map((s) => s.title))];
    const viewerSessions =
      viewerId !== null && simTitles.length > 0
        ? await prisma.studySession.findMany({
            where: {
              userId: viewerId,
              isOfficialMock: true,
              name: { in: simTitles },
            },
            orderBy: { startedAt: "desc" },
            select: {
              id: true,
              name: true,
              startedAt: true,
              completedAt: true,
              score: true,
            },
          })
        : [];

    const items = sims
      .map((sim) => {
        const { status: derived, endsAt } = simulationStatusOf(sim);
        const { description, config } = parseSimulationDescription(sim.description);
        const windowStart = sim.scheduledAt.getTime() - SESSION_WINDOW_PAD_MS;
        const windowEnd = endsAt.getTime() + SESSION_WINDOW_PAD_MS;
        const matchedSession = viewerSessions.find((s) => {
          if (s.name !== sim.title) return false;
          const started = s.startedAt.getTime();
          return started >= windowStart && started <= windowEnd;
        });

        return {
          id: sim.id,
          title: sim.title,
          description,
          config,
          faculty: sim.faculty,
          year: sim.year,
          scheduledAt: sim.scheduledAt,
          endsAt,
          durationMinutes: sim.durationMinutes,
          questionCount: sim.questionCount,
          status: derived,
          registeredCount: sim._count.registrations,
          registered:
            viewerId !== null
              ? (sim as { registrations?: { id: string }[] }).registrations!.length > 0
              : false,
          mySession: matchedSession
            ? {
                id: matchedSession.id,
                completedAt: matchedSession.completedAt,
                score: serializeScore(matchedSession.score),
              }
            : null,
        };
      })
      .filter((item) => (status ? item.status === status : true));

    const rank = { live: 0, scheduled: 1, completed: 2, cancelled: 3 } as const;
    items.sort(
      (a, b) => rank[a.status] - rank[b.status] || a.scheduledAt.getTime() - b.scheduledAt.getTime()
    );

    if (viewerId === null) {
      res.setHeader("Cache-Control", PUBLIC_SIMULATIONS_CACHE_CONTROL);
    }
    res.status(200).json({ simulations: items });
  } catch (err) {
    next(err);
  }
}

router.get("/", optionalAuth, validateQuery(listQuerySchema), listSimulations);

// ---------------------------------------------------------------------------
// GET /api/simulations/custom-count — entitled pool counter for on-demand builder
// ---------------------------------------------------------------------------
const customCountQuerySchema = z.object({
  facultyId: z.string().uuid().optional(),
  yearId: z.string().uuid().optional(),
  moduleIds: uuidListQueryParam,
  scope: z.enum(["annales", "all"]).optional().default("all"),
});

async function getCustomSimulationCount(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { facultyId, yearId, moduleIds, scope } = req.query as unknown as z.infer<
      typeof customCountQuerySchema
    >;

    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);
    const entitlements = await getUserEntitlements(prisma, userId);
    const configsMap = await loadPackConfigsMap(prisma);

    const pool = await buildSimulationPoolWhere(prisma, {
      facultyId: facultyId ?? null,
      yearId: yearId ?? null,
      moduleIds: moduleIds ?? null,
      scope,
      viewerUniversityId,
    });

    const entitlementFilter = !hasFullFacultyAccess(entitlements)
      ? buildEntitledQuestionPrismaFilter(
          entitlements,
          {
            facultyId,
            facultySlug: pool.facultySlug,
            yearLabel: pool.yearLabel ?? undefined,
            hasExamYear: scope === "annales",
            sittingFaculty: pool.sittingFaculty ?? undefined,
          },
          configsMap
        )
      : null;

    const where: Prisma.QuestionWhereInput = entitlementFilter
      ? { AND: [pool.where, entitlementFilter] }
      : pool.where;

    const availableCount = await prisma.question.count({ where });
    res.status(200).json({ availableCount });
  } catch (err) {
    next(err);
  }
}

router.get("/custom-count", requireAuth, validateQuery(customCountQuerySchema), getCustomSimulationCount);

// ---------------------------------------------------------------------------
// POST /api/simulations/custom — on-demand Externat / Résidanat simulator
// ---------------------------------------------------------------------------
const customSimulationBodySchema = z.object({
  track: z.enum(["externat", "residanat"]),
  facultyId: z.string().uuid().optional(),
  yearId: z.string().uuid().nullable().optional(),
  moduleIds: z.array(z.string().uuid()).max(30).optional(),
  questionCount: z.number().int().min(10).max(200),
  durationMinutes: z.number().int().min(10).max(240),
  scope: z.enum(["annales", "all"]).optional().default("all"),
  adaptiveMode: z.boolean().optional().default(false),
  title: z.string().trim().min(1).max(120).optional(),
});

async function createCustomSimulation(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const body = req.body as z.infer<typeof customSimulationBodySchema>;
    const sessionTitle =
      body.title?.trim() ||
      (body.track === "externat" ? "Simulation Externat" : "Concours Blanc Résidanat");

    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);
    const entitlements = await getUserEntitlements(prisma, userId);
    const configsMap = await loadPackConfigsMap(prisma);

    const pool = await buildSimulationPoolWhere(prisma, {
      facultyId: body.facultyId ?? null,
      yearId: body.yearId ?? null,
      moduleIds: body.moduleIds && body.moduleIds.length > 0 ? body.moduleIds : null,
      scope: body.scope,
      viewerUniversityId,
    });

    if (body.adaptiveMode) {
      const entitlementFilter = !hasFullFacultyAccess(entitlements)
        ? buildEntitledQuestionPrismaFilter(
            entitlements,
            {
              facultyId: body.facultyId,
              facultySlug: pool.facultySlug,
              yearLabel: pool.yearLabel ?? undefined,
              hasExamYear: body.scope === "annales",
              sittingFaculty: pool.sittingFaculty ?? undefined,
            },
            configsMap
          )
        : null;

      const where: Prisma.QuestionWhereInput = entitlementFilter
        ? { AND: [pool.where, entitlementFilter] }
        : pool.where;

      const candidateRows = await prisma.question.findMany({
        where,
        select: { id: true },
        take: 2500,
      });

      if (candidateRows.length === 0) {
        throw new ApiError(
          400,
          "NO_MATCHING_QUESTIONS",
          "Aucune question disponible pour cette sélection."
        );
      }

      const candidateIds = candidateRows.map((row) => row.id);
      const latestAttempts = await prisma.$queryRaw<
        Array<{ question_id: string; is_correct: boolean | null }>
      >`
        SELECT DISTINCT ON (sq.question_id)
          sq.question_id,
          a.is_correct
        FROM attempts a
        INNER JOIN session_questions sq ON sq.id = a.session_question_id
        INNER JOIN study_sessions s ON s.id = sq.session_id
        WHERE s.user_id = ${userId}::uuid
          AND sq.question_id IN (${Prisma.join(candidateIds.map((qid) => Prisma.sql`${qid}::uuid`))})
        ORDER BY sq.question_id, a.answered_at DESC, a.id DESC`;

      const statusByQuestionId = new Map<string, boolean | null>();
      for (const row of latestAttempts) {
        statusByQuestionId.set(row.question_id, row.is_correct);
      }

      const missedPool: string[] = [];
      const unseenPool: string[] = [];
      const masteredPool: string[] = [];
      for (const qid of candidateIds) {
        if (!statusByQuestionId.has(qid)) {
          unseenPool.push(qid);
        } else if (statusByQuestionId.get(qid) === false) {
          missedPool.push(qid);
        } else {
          masteredPool.push(qid);
        }
      }

      const { ids: adaptiveIds, usedFallback } = selectAdaptiveQuestionIds({
        missedIds: shuffle(missedPool),
        unseenIds: shuffle(unseenPool),
        masteredIds: shuffle(masteredPool),
        count: body.questionCount,
      });

      if (adaptiveIds.length === 0) {
        throw new ApiError(
          400,
          "NO_MATCHING_QUESTIONS",
          "Aucune question disponible pour cette sélection."
        );
      }

      const session = await buildSessionForUser(userId, {
        name: sessionTitle,
        mode: "exam",
        isOfficialMock: false,
        enforceDailyLimit: true,
        size: adaptiveIds.length,
        timeLimitSeconds: body.durationMinutes * 60,
        sort: "random",
        showStats: true,
        questionIds: adaptiveIds,
      });

      res.status(201).json({ session, adaptiveUsedFallback: usedFallback });
      return;
    }

    // Standard on-demand mode: reuse buildSessionForUser with matching scope.
    const useSittingFaculty =
      body.track === "externat" &&
      Boolean(pool.sittingFaculty) &&
      Boolean(body.yearId) &&
      pool.yearFacultyId !== body.facultyId;

    const session = await buildSessionForUser(userId, {
      name: sessionTitle,
      mode: "exam",
      isOfficialMock: false,
      enforceDailyLimit: true,
      size: body.questionCount,
      timeLimitSeconds: body.durationMinutes * 60,
      sort: "random",
      showStats: true,
      ...(useSittingFaculty
        ? { sittingFaculty: pool.sittingFaculty! }
        : body.facultyId
          ? { facultyId: body.facultyId }
          : {}),
      ...(body.yearId ? { yearId: body.yearId } : {}),
      ...(body.moduleIds && body.moduleIds.length > 0 ? { moduleIds: body.moduleIds } : {}),
      ...(body.scope === "annales" ? { hasExamYear: true } : {}),
    });

    res.status(201).json({ session, adaptiveUsedFallback: false });
  } catch (err) {
    next(err);
  }
}

router.post("/custom", requireAuth, validateBody(customSimulationBodySchema), createCustomSimulation);

// ---------------------------------------------------------------------------
// POST /api/simulations/sessions/:sessionId/ai-debrief — Post-Exam AI Debrief
// ---------------------------------------------------------------------------
export interface SimulationAiDebrief {
  diagnosis: string;
  priorityModules: Array<{
    moduleName: string;
    accuracyPercent: number;
    advice: string;
  }>;
  actionPlan: Array<{
    day: string;
    focus: string;
    goal: string;
  }>;
  metrics: {
    scorePercent: number;
    scoreOutOf20: number;
    timeUsedSeconds: number;
    timeLimitSeconds: number | null;
    totalQuestions: number;
    correctCount: number;
    incorrectCount: number;
    unansweredCount: number;
    ungradedCount: number;
  };
}

const DEBRIEF_CACHE_MAX = 2_000;
const DEBRIEF_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const debriefCache = new Map<string, { debrief: SimulationAiDebrief; createdAt: number }>();

function getCachedDebrief(cacheKey: string): SimulationAiDebrief | null {
  const entry = debriefCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > DEBRIEF_CACHE_TTL_MS) {
    debriefCache.delete(cacheKey);
    return null;
  }
  return entry.debrief;
}

function setCachedDebrief(cacheKey: string, debrief: SimulationAiDebrief): void {
  if (debriefCache.size >= DEBRIEF_CACHE_MAX) {
    const oldestKey = debriefCache.keys().next().value;
    if (oldestKey !== undefined) {
      debriefCache.delete(oldestKey);
    }
  }
  debriefCache.set(cacheKey, { debrief, createdAt: Date.now() });
}

const aiDebriefBodySchema = z
  .object({
    lang: z.enum(["fr", "en"]).optional().default("fr"),
  })
  .optional()
  .default({ lang: "fr" });

const aiDebriefModelSchema = z.object({
  diagnosis: z.string().min(1),
  priorityModules: z
    .array(
      z.object({
        moduleName: z.string().min(1),
        accuracyPercent: z.number().min(0).max(100).optional(),
        advice: z.string().min(1),
      })
    )
    .max(5),
  actionPlan: z
    .array(
      z.object({
        day: z.string().min(1),
        focus: z.string().min(1),
        goal: z.string().min(1),
      })
    )
    .max(5),
});

function parseAiDebriefJson(
  rawText: string,
  weakestModules: Array<{ moduleName: string; accuracyPercent: number }>,
  lang: "fr" | "en"
): Omit<SimulationAiDebrief, "metrics"> | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const jsonStart = cleaned.indexOf("{");
  const jsonEnd = cleaned.lastIndexOf("}");
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(cleaned.slice(jsonStart, jsonEnd + 1));
      const validated = aiDebriefModelSchema.safeParse(parsed);
      if (validated.success) {
        const accByModule = new Map(
          weakestModules.map((m) => [m.moduleName.toLowerCase(), m.accuracyPercent])
        );
        return {
          diagnosis: validated.data.diagnosis.trim(),
          priorityModules: validated.data.priorityModules.slice(0, 3).map((m) => ({
            moduleName: m.moduleName.trim(),
            accuracyPercent:
              typeof m.accuracyPercent === "number"
                ? Math.round(m.accuracyPercent)
                : accByModule.get(m.moduleName.trim().toLowerCase()) ?? 0,
            advice: m.advice.trim(),
          })),
          actionPlan: validated.data.actionPlan.slice(0, 3).map((step) => ({
            day: step.day.trim(),
            focus: step.focus.trim(),
            goal: step.goal.trim(),
          })),
        };
      }
    } catch {
      // fall through to plain-text fallback
    }
  }

  if (cleaned.length === 0) return null;

  return {
    diagnosis: cleaned.slice(0, 1200),
    priorityModules: weakestModules.slice(0, 3).map((m) => ({
      moduleName: m.moduleName,
      accuracyPercent: m.accuracyPercent,
      advice:
        lang === "en"
          ? "Review core high-yield concepts and redo missed questions in this module."
          : "Revoir les notions clés du module et refaire les QCM ratés.",
    })),
    actionPlan: [
      {
        day: lang === "en" ? "Day 1" : "Jour 1",
        focus: weakestModules[0]?.moduleName ?? (lang === "en" ? "Weakest topics" : "Points faibles"),
        goal:
          lang === "en"
            ? "Review mistakes and run a targeted 20-QCM practice set."
            : "Analyser les erreurs et lancer une série ciblée de 20 QCM.",
      },
      {
        day: lang === "en" ? "Day 2" : "Jour 2",
        focus: weakestModules[1]?.moduleName ?? (lang === "en" ? "Secondary gaps" : "Consolidation"),
        goal:
          lang === "en"
            ? "Consolidate missed topics and practice timed pacing."
            : "Consolider les chapitres fragiles en travaillant la gestion du temps.",
      },
      {
        day: lang === "en" ? "Day 3" : "Jour 3",
        focus: lang === "en" ? "Full timed re-test" : "Mini-simulation chronométrée",
        goal:
          lang === "en"
            ? "Run an adaptive Weak-Spot simulation to verify retention."
            : "Lancer une simulation en Mode Intelligent pour valider la progression.",
      },
    ],
  };
}

async function generateSimulationAiDebrief(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { sessionId } = req.params as { sessionId: string };
    const { lang } = req.body as z.infer<typeof aiDebriefBodySchema>;

    const session = await prisma.studySession.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        userId: true,
        name: true,
        mode: true,
        startedAt: true,
        completedAt: true,
        timeLimitSeconds: true,
        score: true,
      },
    });
    if (!session) {
      throw new ApiError(404, "SESSION_NOT_FOUND", "No session exists with this id.");
    }
    if (session.userId !== userId) {
      throw new ApiError(403, "FORBIDDEN", "This session does not belong to you.");
    }
    if (session.completedAt === null) {
      throw new ApiError(
        409,
        "SESSION_NOT_COMPLETED",
        "Le bilan IA est disponible uniquement après avoir terminé la simulation."
      );
    }

    // Serve cached debrief immediately without consuming a second AI credit.
    const cacheKey = `${sessionId}:${lang}`;
    const cached = getCachedDebrief(cacheKey);
    if (cached) {
      const balance = await getAiCreditBalance(prisma, userId);
      res.status(200).json({
        debrief: cached,
        cached: true,
        creditsRemainingToday: balance.remainingToday,
        dailyAllowance: balance.dailyAllowance,
        purchasedCredits: balance.purchasedCredits,
        isUnlimited: balance.isUnlimited,
        resetAt: balance.resetAt.toISOString(),
      });
      return;
    }

    if (!isAnyAiProviderConfigured()) {
      throw new ApiError(
        503,
        "AI_NOT_CONFIGURED",
        "AI features are not configured on this server. No credit was used."
      );
    }

    // Sequentially compute compact, token-efficient stats (NEVER send full QCM text).
    const sessionQuestions = await prisma.sessionQuestion.findMany({
      where: { sessionId },
      select: {
        id: true,
        question: {
          select: {
            unit: {
              select: {
                name: true,
                module: { select: { name: true } },
              },
            },
          },
        },
        attempts: {
          orderBy: { answeredAt: "desc" },
          take: 1,
          select: { isCorrect: true },
        },
      },
    });

    const totalQuestions = sessionQuestions.length;
    let correctCount = 0;
    let incorrectCount = 0;
    let unansweredCount = 0;
    let ungradedCount = 0;

    const moduleStats = new Map<string, { correct: number; total: number }>();
    const missedTopics: string[] = [];
    const seenMissedTopics = new Set<string>();

    for (const sq of sessionQuestions) {
      const moduleName = sq.question.unit.module.name;
      const unitName = sq.question.unit.name;
      const latest = sq.attempts[0] ?? null;

      if (latest && latest.isCorrect === null) {
        // Ungraded free-text / QROC response: track separately and never penalize accuracy or missedTopics.
        ungradedCount += 1;
        continue;
      }

      let bucket = moduleStats.get(moduleName);
      if (!bucket) {
        bucket = { correct: 0, total: 0 };
        moduleStats.set(moduleName, bucket);
      }
      bucket.total += 1;

      if (!latest) {
        unansweredCount += 1;
      } else if (latest.isCorrect === true) {
        correctCount += 1;
        bucket.correct += 1;
      } else {
        incorrectCount += 1;
        const topicLabel = `${moduleName} — ${unitName}`;
        if (!seenMissedTopics.has(topicLabel) && missedTopics.length < 5) {
          seenMissedTopics.add(topicLabel);
          missedTopics.push(topicLabel);
        }
      }
    }

    const gradedQuestions = totalQuestions - ungradedCount;
    const rawScore = serializeScore(session.score);
    const scorePercent =
      rawScore !== null
        ? Math.round(rawScore * 100) / 100
        : gradedQuestions > 0
          ? Math.round((correctCount / gradedQuestions) * 10000) / 100
          : 0;
    const scoreOutOf20 = Math.round(scorePercent * 0.2 * 100) / 100;
    const rawElapsed = Math.max(
      1,
      Math.floor((session.completedAt.getTime() - session.startedAt.getTime()) / 1000)
    );
    const timeUsedSeconds =
      session.timeLimitSeconds !== null ? Math.min(rawElapsed, session.timeLimitSeconds) : rawElapsed;

    const moduleBreakdown = [...moduleStats.entries()]
      .map(([moduleName, st]) => ({
        moduleName,
        correct: st.correct,
        total: st.total,
        accuracyPercent: st.total > 0 ? Math.round((st.correct / st.total) * 100) : 0,
      }))
      .sort((a, b) => a.accuracyPercent - b.accuracyPercent || b.total - a.total);

    const weakestModules = moduleBreakdown.slice(0, 3);

    // Reserve AI credit using the exact same daily allowance & ledger flow as /api/ai/study-chat.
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

    const systemPrompt =
      lang === "en"
        ? `You are Hamame's medical exam coach for Algerian health-sciences students (Externat / Résidanat).
Return ONLY valid JSON matching this exact schema (no markdown fences, no extra prose):
{
  "diagnosis": "2-3 concise sentences diagnosing main score loss (pacing/unanswered vs specific weak modules)",
  "priorityModules": [{ "moduleName": "string", "accuracyPercent": 0, "advice": "1 concise actionable sentence" }],
  "actionPlan": [{ "day": "Day 1", "focus": "short title", "goal": "concrete study task" }]
}
Keep priorityModules to at most 3 items and actionPlan to exactly 3 days.`
        : `Tu es le coach d'examen médical Hamame pour les étudiants en sciences médicales en Algérie (Externat / Résidanat).
Réponds UNIQUEMENT en JSON valide respectant exactement ce schéma (sans balises markdown, sans texte autour) :
{
  "diagnosis": "2 à 3 phrases concises diagnostiquant la cause principale de perte de points (gestion du temps / non répondues vs modules faibles)",
  "priorityModules": [{ "moduleName": "string", "accuracyPercent": 0, "advice": "1 phrase concrète et actionnable" }],
  "actionPlan": [{ "day": "Jour 1", "focus": "titre court", "goal": "tâche concrète de révision" }]
}
Limite priorityModules à 3 éléments maximum et actionPlan à exactement 3 jours.`;

    const compactSummary = [
      `Exam: ${session.name}`,
      `Score: ${scoreOutOf20}/20 (${scorePercent}%)`,
      `Questions: ${totalQuestions} total (${correctCount} correct, ${incorrectCount} incorrect, ${unansweredCount} unanswered${ungradedCount > 0 ? `, ${ungradedCount} ungraded QROC — self-graded/not wrong, do NOT count as incorrect` : ""})`,
      `Time: ${Math.round(timeUsedSeconds / 60)} min used` +
        (session.timeLimitSeconds ? ` / ${Math.round(session.timeLimitSeconds / 60)} min limit` : ""),
      `Module accuracy: ${moduleBreakdown
        .slice(0, 10)
        .map((m) => `${m.moduleName}: ${m.accuracyPercent}% (${m.correct}/${m.total})`)
        .join("; ")}`,
      `Top 3 weakest modules: ${weakestModules.map((m) => `${m.moduleName} (${m.accuracyPercent}%)`).join(", ") || "None"}`,
      `Sample missed topics: ${missedTopics.join("; ") || "None"}`,
    ].join("\n");

    let aiResult: Awaited<ReturnType<typeof generateGeminiText>>;
    try {
      aiResult = await generateGeminiText({
        system: systemPrompt,
        messages: [{ role: "user", content: compactSummary }],
        temperature: 0.3,
      });
    } catch (err) {
      await refundAiCredit(prisma, userId, reservation);
      const reason = err instanceof GeminiError ? err.kind : "UNKNOWN";
      console.error("[ai:simulation_debrief] generation failed", {
        reason,
        message: redactKeyLike(err instanceof Error ? err.message : String(err)).slice(0, 300),
        sessionId,
      });
      if (err instanceof GeminiError && err.kind === "QUOTA_EXHAUSTED") {
        throw new ApiError(
          503,
          "AI_QUOTA_EXHAUSTED",
          "The AI provider's free quota is temporarily exhausted. No credit was used — please try again later."
        );
      }
      throw new ApiError(502, "AI_GENERATION_FAILED", "AI debrief generation failed. No credit was used.");
    }

    const parsed = parseAiDebriefJson(aiResult.text, weakestModules, lang);
    if (!parsed) {
      await refundAiCredit(prisma, userId, reservation);
      throw new ApiError(502, "AI_GENERATION_FAILED", "AI debrief returned an empty response. No credit was used.");
    }

    const debrief: SimulationAiDebrief = {
      ...parsed,
      metrics: {
        scorePercent,
        scoreOutOf20,
        timeUsedSeconds,
        timeLimitSeconds: session.timeLimitSeconds,
        totalQuestions,
        correctCount,
        incorrectCount,
        unansweredCount,
        ungradedCount,
      },
    };

    setCachedDebrief(cacheKey, debrief);

    // Best-effort provenance logging (same as /api/ai/study-chat).
    try {
      await prisma.aiInteraction.create({
        data: {
          userId,
          feature: "simulation_debrief",
          contextRefType: "study_session",
          contextRefId: sessionId,
          inputSummary: `score=${scoreOutOf20}/20 total=${totalQuestions} lang=${lang} model=${aiResult.model}`,
          outputSummary: debrief.diagnosis.slice(0, 2000),
        },
      });
    } catch (err) {
      console.error(`[ai:simulation_debrief] ai_interactions log failed for user ${userId}`, err);
    }

    res.status(200).json({
      debrief,
      cached: false,
      ...serializeReservationCredits(reservation),
    });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/sessions/:sessionId/ai-debrief",
  requireAuth,
  requireVerifiedEmail,
  limitAiCalls,
  validateParams(uuidParam("sessionId")),
  validateBody(aiDebriefBodySchema),
  generateSimulationAiDebrief
);

// ---------------------------------------------------------------------------
// Shared lookup for scheduled simulation by :id
// ---------------------------------------------------------------------------
async function findVisibleSimulation(id: string) {
  const sim = await prisma.simulation.findFirst({
    where: { id, faculty: { rolloutStatus: { in: ["beta", "live"] } } },
    include: {
      faculty: { select: { id: true, name: true } },
      year: { select: { id: true, label: true } },
    },
  });
  if (!sim) {
    throw new ApiError(404, "SIMULATION_NOT_FOUND", "No simulation exists with this id.");
  }
  return sim;
}

// ---------------------------------------------------------------------------
// POST /api/simulations/:id/register & DELETE /api/simulations/:id/register
// ---------------------------------------------------------------------------
async function registerForSimulation(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { id } = req.params as { id: string };
    const sim = await findVisibleSimulation(id);
    const { status } = simulationStatusOf(sim);
    if (status === "cancelled") {
      throw new ApiError(409, "SIMULATION_CANCELLED", "This simulation has been cancelled.");
    }
    if (status === "completed") {
      throw new ApiError(409, "SIMULATION_ENDED", "This simulation has already ended.");
    }

    await prisma.simulationRegistration.upsert({
      where: { simulationId_userId: { simulationId: id, userId } },
      update: {},
      create: { simulationId: id, userId },
    });
    invalidateResponseCache("sim:list:");
    res.status(200).json({ registered: true, simulationId: id });
  } catch (err) {
    next(err);
  }
}

router.post("/:id/register", requireAuth, validateParams(uuidParam("id")), registerForSimulation);

async function unregisterFromSimulation(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { id } = req.params as { id: string };
    await findVisibleSimulation(id);
    await prisma.simulationRegistration.deleteMany({ where: { simulationId: id, userId } });
    invalidateResponseCache("sim:list:");
    res.status(200).json({ registered: false, simulationId: id });
  } catch (err) {
    next(err);
  }
}

router.delete("/:id/register", requireAuth, validateParams(uuidParam("id")), unregisterFromSimulation);

// ---------------------------------------------------------------------------
// POST /api/simulations/:id/start — fair deterministic live exam with lock & auto-resume
// ---------------------------------------------------------------------------
async function startSimulation(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { id } = req.params as { id: string };
    const sim = await findVisibleSimulation(id);
    const { status, endsAt } = simulationStatusOf(sim);

    if (status === "cancelled") {
      throw new ApiError(409, "SIMULATION_CANCELLED", "This simulation has been cancelled.");
    }
    if (status === "scheduled") {
      throw new ApiError(409, "SIMULATION_NOT_LIVE", "This simulation has not started yet.");
    }
    if (status === "completed") {
      throw new ApiError(409, "SIMULATION_ENDED", "This simulation has already ended.");
    }

    const { config } = parseSimulationDescription(sim.description);

    if (config.accessMode === "pack_required") {
      const entitlements = await getUserEntitlements(prisma, userId);
      if (!hasFullFacultyAccess(entitlements) && !hasAnyPaidEntitlement(entitlements)) {
        throw new ApiError(
          403,
          "SIMULATION_PACK_REQUIRED",
          "Un pack actif est requis pour cette simulation."
        );
      }
    }

    // 1-tap late joining while live: auto-upsert registration if not already registered.
    await prisma.simulationRegistration.upsert({
      where: { simulationId_userId: { simulationId: id, userId } },
      update: {},
      create: { simulationId: id, userId },
    });

    // Resolve deterministic question set + per-student order BEFORE entering the advisory lock.
    const viewerUniversityId = await resolveViewerUniversityId(prisma, userId);
    const pool = await buildSimulationPoolWhere(prisma, {
      facultyId: sim.facultyId,
      yearId: sim.yearId,
      moduleIds: config.moduleIds.length > 0 ? config.moduleIds : null,
      scope: config.scope,
      viewerUniversityId,
    });

    const candidateRows = await prisma.question.findMany({
      where: pool.where,
      select: { id: true },
    });
    const selectedIds = selectDeterministicQuestionIds(
      sim.id,
      candidateRows.map((row) => row.id),
      sim.questionCount
    );
    const orderedIds = shuffleForStudent(sim.id, userId, selectedIds);

    const optionsByQuestionId = new Map<string, string[]>();
    if (orderedIds.length > 0) {
      const optionRows = await prisma.questionOption.findMany({
        where: { questionId: { in: orderedIds } },
        orderBy: { orderIndex: "asc" },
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

    const windowStart = new Date(sim.scheduledAt.getTime() - SESSION_WINDOW_PAD_MS);
    const windowEnd = new Date(endsAt.getTime() + SESSION_WINDOW_PAD_MS);

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${userId}:${id}`}))`;

      const existing = await tx.studySession.findFirst({
        where: {
          userId,
          isOfficialMock: true,
          name: sim.title,
          startedAt: { gte: windowStart, lte: windowEnd },
        },
        orderBy: { startedAt: "desc" },
        select: {
          id: true,
          name: true,
          mode: true,
          isOfficialMock: true,
          timeLimitSeconds: true,
          resultSort: true,
          showStats: true,
          startedAt: true,
          completedAt: true,
          score: true,
        },
      });

      if (existing) {
        const formattedExisting = {
          ...existing,
          score: serializeScore(existing.score),
        };
        if (existing.completedAt === null) {
          return {
            statusCode: 200 as const,
            session: formattedExisting,
            resumed: true,
            alreadyCompleted: false,
          };
        }
        return {
          statusCode: 200 as const,
          session: formattedExisting,
          resumed: false,
          alreadyCompleted: true,
        };
      }

      const timeLimitSeconds = computeFairRemainingSeconds(endsAt, sim.durationMinutes);
      const sessionQuestionRows = orderedIds.map((questionId: string, index: number) => {
        const optIds = optionsByQuestionId.get(questionId);
        return {
          id: randomUUID(),
          questionId,
          presentedOrder: index,
          optionOrder: optIds && optIds.length > 0 ? shuffle(optIds) : undefined,
        };
      });

      const created = await tx.studySession.create({
        data: {
          userId,
          name: sim.title,
          mode: "exam",
          isOfficialMock: true,
          timeLimitSeconds,
          resultSort: "random",
          showStats: true,
          startedAt: new Date(),
          ...(sessionQuestionRows.length > 0
            ? { sessionQuestions: { createMany: { data: sessionQuestionRows } } }
            : {}),
        },
      });

      return {
        statusCode: 201 as const,
        session: {
          id: created.id,
          name: created.name,
          mode: created.mode,
          isOfficialMock: created.isOfficialMock,
          timeLimitSeconds: created.timeLimitSeconds,
          resultSort: created.resultSort,
          showStats: created.showStats,
          startedAt: created.startedAt,
          completedAt: created.completedAt,
          score: serializeScore(created.score),
          questionCount: sessionQuestionRows.length,
        },
        resumed: false,
        alreadyCompleted: false,
      };
    });

    res.status(result.statusCode).json({
      session: result.session,
      resumed: result.resumed,
      alreadyCompleted: result.alreadyCompleted,
    });
  } catch (err) {
    next(err);
  }
}

router.post("/:id/start", requireAuth, validateParams(uuidParam("id")), startSimulation);

// ---------------------------------------------------------------------------
// GET /api/simulations/:id/leaderboard — official / live leaderboard
// ---------------------------------------------------------------------------
async function getSimulationLeaderboard(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const viewerId = req.auth?.userId ?? null;
    const sim = await findVisibleSimulation(id);
    const { status, endsAt } = simulationStatusOf(sim);

    const windowStart = new Date(sim.scheduledAt.getTime() - SESSION_WINDOW_PAD_MS);
    const windowEnd = new Date(endsAt.getTime() + SESSION_WINDOW_PAD_MS);

    const entries = await getOrLoadCached(
      `sim:lb:${sim.id}`,
      15 * 1000,
      async (): Promise<LeaderboardEntryInput[]> => {
        const rows = await prisma.studySession.findMany({
          where: {
            name: sim.title,
            isOfficialMock: true,
            startedAt: { gte: windowStart, lte: windowEnd },
            completedAt: { not: null },
          },
          orderBy: { completedAt: "asc" },
          select: {
            userId: true,
            startedAt: true,
            completedAt: true,
            timeLimitSeconds: true,
            score: true,
            user: {
              select: {
                fullName: true,
                faculty: { select: { name: true } },
              },
            },
          },
        });

        // Deduplicate per userId so a user only appears once on the leaderboard.
        const byUser = new Map<string, LeaderboardEntryInput>();
        for (const row of rows) {
          if (!row.completedAt) continue;
          if (byUser.has(row.userId)) continue;
          const rawSeconds = Math.max(
            1,
            Math.floor((row.completedAt.getTime() - row.startedAt.getTime()) / 1000)
          );
          const durationSeconds =
            row.timeLimitSeconds !== null ? Math.min(rawSeconds, row.timeLimitSeconds) : rawSeconds;
          byUser.set(row.userId, {
            userId: row.userId,
            fullName: row.user.fullName,
            facultyName: row.user.faculty?.name ?? null,
            scorePercent: row.score === null ? 0 : row.score.toNumber(),
            durationSeconds,
            completedAt: row.completedAt,
          });
        }
        return [...byUser.values()];
      }
    );

    const summary = computeSimulationLeaderboard(entries, viewerId);
    if (!req.auth) {
      res.setHeader("Cache-Control", "public, max-age=10, s-maxage=15, stale-while-revalidate=30");
    }
    res.status(200).json({
      simulationId: sim.id,
      title: sim.title,
      status,
      isFinal: status === "completed",
      ...summary,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/:id/leaderboard", optionalAuth, validateParams(uuidParam("id")), getSimulationLeaderboard);

export default router;
