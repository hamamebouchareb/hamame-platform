import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { jsonObject, uuidParam } from "../lib/common-schemas";
import { invalidateAccountState, requireAuth } from "../middleware/auth";
import { invalidateQcmBlockCache } from "../middleware/qcmGuard";
import { requireRole } from "../middleware/requireRole";
import { isAdminRole, lockAndAuthorizeUserMutation } from "../lib/admin-role-policy";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { invalidateResponseCache } from "../lib/response-cache";
import { expireSubscriptions } from "../jobs/expireSubscriptions";
import { unsuspendUsers } from "../jobs/unsuspendUsers";
import { generateLeaderboardSnapshots } from "../jobs/generateLeaderboardSnapshots";
import { generateContributorsLeaderboardSnapshots } from "../jobs/generateContributorsLeaderboardSnapshots";
import { sendDailyPushReminders } from "../jobs/sendDailyPushReminders";
import { awardBadgeIdempotent, notifyBadgeEarned } from "../lib/badge-awards";
import { getDailyQuestionsView, parsePlanFeatures } from "../lib/entitlements";
import { ensureAiCreditBalance, invalidateActivePlansCache, resolveAiCreditAllowances } from "../lib/ai/credits";
import { EXCLUDED_RESIDANAT_EXTERNAT_MODULES } from "../lib/question-filters";
import {
  defaultAccessModeForPackKey,
  extractSittingFacultyFromLabel,
  facultyShortName,
  invalidatePackConfigCache,
  resolvePackConfig,
  SITTING_FACULTY_TO_SLUG,
  SLUG_TO_SITTING_FACULTY,
  summarizeParentGroupModes,
  type PackAccessMode,
  type PackConfigRow,
  type ParentGroupSummary,
} from "../lib/pack-scope";
import {
  DEFAULT_PACK_PRICES_DZD,
  defaultPricesForPackSlug,
  invalidatePricingSettingsCache,
  loadPricingSettings,
} from "../lib/pack-pricing";
import { approvePackOrder, revokePackOrder, revokeUserActiveGrantsTx } from "../lib/pack-orders";
import { signedReceiptUrl } from "../lib/receipt-storage";
import { createNotificationBestEffort } from "./notifications.routes";
import { invalidatePublicStatsCache } from "./public.routes";
import { invalidatePacksCaches } from "./packs.routes";
import { invalidateQuestionCountsCache } from "./questions.routes";
import {
  parseSimulationDescription,
  serializeSimulationDescription,
} from "../lib/simulation-logic";
import { buildSimulationPoolWhere } from "../lib/simulation-pool";
import { simulationStatusOf } from "./simulations.routes";

// ============================================================================
// SECURITY GAP CLOSED — role enforcement is now in place on this router.
//
// This router previously ran only `requireAuth` (verifies a valid Bearer token exists —
// i.e. "is this a logged-in user?") with NO check on WHICH logged-in user it was or what
// they were allowed to do. Concretely, ANY authenticated account — including a brand
// new student_free signup — could call these endpoints to suspend/restrict other users'
// accounts, flip a faculty's public rollout status, reconfigure subscription
// plans/pricing, or read business-wide analytics.
//
// That gap is closed as of this task: every route below now also runs
// `requireRole("admin", "super_admin")` (src/middleware/requireRole.ts) after
// `requireAuth`, so only accounts actually holding one of those roles (via
// prisma/schema.prisma's Role/UserRole tables) can reach these handlers. This comment
// is kept (rather than deleted) as a record of the gap that existed and was fixed here.
// ============================================================================

const router = Router();
router.use(requireAuth);

const requireAdmin = requireRole("admin", "super_admin");

// Subscription/Plan Decimal fields serialize to JSON strings unless normalized — mirrors
// serializeDecimal/serializePlan in src/routes/subscriptions.routes.ts (not exported from
// there, so duplicated here).
function serializeDecimal(value: { toNumber: () => number } | null): number | null {
  return value === null ? null : value.toNumber();
}

function serializePlan(plan: { priceDzd: { toNumber: () => number } | null }) {
  return { ...plan, priceDzd: serializeDecimal(plan.priceDzd) };
}

// GET /api/admin/analytics — business-wide snapshot for admin dashboards.
//
// Exposes potentially sensitive, business-wide data (user counts, revenue-adjacent
// subscription breakdowns, content pipeline stats) — role-gated to Admins/Super Admins
// via requireRole below (see the top-of-file comment).
async function getAdminAnalytics(req: Request, res: Response, next: NextFunction) {
  try {
    // Excludes 'deleted' accounts: a soft-deleted user (see DELETE /api/users/me) is no
    // longer a real user of the product, so counting them as part of "total users" would
    // overstate the platform's actual user base.
    const totalUsers = await prisma.user.count({ where: { status: { not: "deleted" } } });

    const activeSubscriptionGroups = await prisma.subscription.groupBy({
      by: ["planId"],
      where: { status: "active" },
      _count: true,
    });

    const totalCompletedStudySessions = await prisma.studySession.count({
      where: { completedAt: { not: null } },
    });

    // Literal reading of "approved lessons" = LessonVersion rows with status 'approved'
    // (not distinct Lessons with a currentVersionId set) — the two can diverge slightly
    // since nothing in this codebase yet demotes a lesson's older approved versions to
    // 'archived' when a newer version is approved (see review.routes.ts's approveContent),
    // so a lesson with multiple historically-approved versions is counted once per
    // version here, not once per lesson.
    const totalApprovedLessons = await prisma.lessonVersion.count({ where: { status: "approved" } });
    const totalApprovedQuestions = await prisma.question.count({ where: { status: "approved" } });
    const openReportCount = await prisma.report.count({ where: { status: "open" } });

    // Subscription.groupBy only returns planId, not the plan's name, so a second batched
    // lookup resolves the names actually used (never one query per subscription/plan).
    const planIds = activeSubscriptionGroups.map((group) => group.planId);
    const plans = await prisma.plan.findMany({ where: { id: { in: planIds } }, take: planIds.length, select: { id: true, name: true } });
    const planNameById = new Map(plans.map((plan) => [plan.id, plan.name]));

    const activeSubscriptionsByPlan: Record<string, number> = {};
    for (const group of activeSubscriptionGroups) {
      const planName = planNameById.get(group.planId) ?? group.planId;
      activeSubscriptionsByPlan[planName] = group._count;
    }

    // Aggregate each source before joining so a unit's questions never multiply
    // its approved versions. Keep faculties with no content in the report.
    const facultyContentCoverage = await prisma.$queryRaw<Array<{
      facultyId: string; facultyName: string; approvedLessonCount: number; approvedQuestionCount: number;
    }>>`
      SELECT f.id AS "facultyId", f.name AS "facultyName",
             COALESCE(SUM(l.n), 0)::int AS "approvedLessonCount",
             COALESCE(SUM(q.n), 0)::int AS "approvedQuestionCount"
      FROM faculties f
      LEFT JOIN years y ON y.faculty_id = f.id
      LEFT JOIN modules m ON m.year_id = y.id
      LEFT JOIN units u ON u.module_id = m.id
      LEFT JOIN (
        SELECT lesson.unit_id, COUNT(*) AS n FROM lesson_versions v
        JOIN lessons lesson ON lesson.id = v.lesson_id
        WHERE v.status = 'approved' GROUP BY lesson.unit_id
      ) l ON l.unit_id = u.id
      LEFT JOIN (
        SELECT unit_id, COUNT(*) AS n FROM questions WHERE status = 'approved' GROUP BY unit_id
      ) q ON q.unit_id = u.id
      GROUP BY f.id, f.name ORDER BY f.name`;

    res.status(200).json({
      totalUsers,
      activeSubscriptionsByPlan,
      totalCompletedStudySessions,
      totalApprovedLessons,
      totalApprovedQuestions,
      openReportCount,
      facultyContentCoverage,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/analytics", requireAdmin, getAdminAnalytics);

// GET /api/admin/users — list registered users (newest first), paginated, with
// KPI summary cards, status/plan/suspicious filters, and batched 24h session counts.
// Strictly selects safe display fields only — never passwordHash or tokens.
const SUSPICIOUS_SESSIONS_24H_THRESHOLD = 15;
const STAFF_ROLE_NAMES = [
  "super_admin",
  "admin",
  "moderator",
  "academic_reviewer",
  "instructor",
  "support_agent",
  "institution_admin",
];

const listAdminUsersQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z
    .enum(["all", "active", "suspended", "unverified", "qcm_blocked", "deleted"])
    .optional()
    .default("all"),
  plan: z.enum(["all", "premium", "free"]).optional().default("all"),
  suspicious: z.enum(["1", "true", "0", "false"]).optional(),
  staffOnly: z.enum(["1", "true", "0", "false"]).optional(),
  userId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(30),
});

async function listUsersForAdmin(req: Request, res: Response, next: NextFunction) {
  try {
    const { search, status, plan, suspicious, staffOnly, userId, page, limit } =
      req.query as unknown as z.infer<typeof listAdminUsersQuerySchema>;
    const needle = search && search.length > 0 ? search : undefined;
    const onlySuspicious = suspicious === "1" || suspicious === "true";
    const onlyStaff = staffOnly === "1" || staffOnly === "true";

    const now = new Date();
    const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const since7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const activePremiumCondition: Prisma.UserWhereInput = {
      OR: [
        { subscriptions: { some: { status: "active", currentPeriodEnd: { gt: now } } } },
        {
          userPacks: {
            some: {
              status: "active",
              pack: { isFreeAnnales: false },
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
          },
        },
      ],
    };

    // Sequential awaits (Supabase pooler-safe): compute summary KPIs first.
    const totalActive = await prisma.user.count({ where: { status: { not: "deleted" } } });
    const verifiedCount = await prisma.user.count({
      where: { status: { not: "deleted" }, emailVerifiedAt: { not: null } },
    });
    const premiumCount = await prisma.user.count({
      where: { status: { not: "deleted" }, ...activePremiumCondition },
    });
    const activeLast7d = await prisma.user.count({
      where: { status: { not: "deleted" }, lastActiveAt: { gte: since7d } },
    });
    const suspendedCount = await prisma.user.count({
      where: { status: "suspended" },
    });
    const qcmBlockedCount = await prisma.user.count({
      where: { status: { not: "deleted" }, qcmBlockedAt: { not: null } },
    });
    const suspiciousGroups = await prisma.studySession.groupBy({
      by: ["userId"],
      where: { startedAt: { gte: since24h }, user: { status: { not: "deleted" } } },
      _count: { _all: true },
      having: { userId: { _count: { gt: SUSPICIOUS_SESSIONS_24H_THRESHOLD } } },
    });
    const suspiciousUserIds = suspiciousGroups.map((g) => g.userId);
    const suspiciousCount = suspiciousUserIds.length;

    const andClauses: Prisma.UserWhereInput[] = [];
    if (status === "deleted") {
      andClauses.push({ status: "deleted" });
    } else if (status === "active") {
      andClauses.push({ status: "active" });
    } else if (status === "suspended") {
      andClauses.push({ status: "suspended" });
    } else if (status === "unverified") {
      andClauses.push({ status: { not: "deleted" }, emailVerifiedAt: null });
    } else if (status === "qcm_blocked") {
      andClauses.push({ status: { not: "deleted" }, qcmBlockedAt: { not: null } });
    } else {
      andClauses.push({ status: { not: "deleted" } });
    }

    if (plan === "premium") {
      andClauses.push(activePremiumCondition);
    } else if (plan === "free") {
      andClauses.push({ NOT: activePremiumCondition });
    }

    if (needle) {
      andClauses.push({
        OR: [
          { fullName: { contains: needle, mode: "insensitive" } },
          { email: { contains: needle, mode: "insensitive" } },
          { phone: { contains: needle, mode: "insensitive" } },
        ],
      });
    }

    if (onlySuspicious) {
      andClauses.push({ id: { in: suspiciousUserIds } });
    }

    if (onlyStaff) {
      andClauses.push({
        status: { not: "deleted" },
        userRoles: { some: { role: { name: { in: STAFF_ROLE_NAMES } } } },
      });
    }

    const where: Prisma.UserWhereInput = userId
      ? { id: userId }
      : andClauses.length > 0
        ? { AND: andClauses }
        : {};

    const filteredTotal = await prisma.user.count({ where });
    const rows = await prisma.user.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        status: true,
        suspendedUntil: true,
        qcmBlockedAt: true,
        qcmBlockedReason: true,
        emailVerifiedAt: true,
        lastActiveAt: true,
        createdAt: true,
        faculty: { select: { name: true } },
        year: { select: { label: true } },
        pointsAccount: { select: { balance: true } },
        userRoles: {
          select: { role: { select: { name: true } } },
          orderBy: { role: { name: "asc" } },
        },
        subscriptions: {
          where: {
            status: "active",
            currentPeriodEnd: { gt: now },
          },
          orderBy: { currentPeriodEnd: "desc" },
          take: 5,
          select: {
            currentPeriodEnd: true,
            plan: { select: { name: true } },
            faculty: { select: { name: true, slug: true } },
            year: { select: { label: true } },
          },
        },
        packOrders: {
          where: {
            NOT: {
              status: "pending",
              paymentMethod: { in: ["slickpay", "edahabia_cib"] },
            },
          },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            orderRef: true,
            packSlug: true,
            paymentMethod: true,
            finalPriceDzd: true,
            status: true,
            approvedAt: true,
            providerCheckoutId: true,
            faculty: { select: { name: true } },
          },
        },
        userPacks: {
          where: {
            status: "active",
            pack: { isFreeAnnales: false },
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { pack: { select: { title: true } } },
        },
      },
    });

    // Batched 24h session & unique question counts for ONLY the returned page's user IDs (zero N+1).
    const pageUserIds = rows.map((row) => row.id);
    const sessionsLast24hByUser = new Map<string, number>();
    const openedQuestions24hByUser = new Map<string, number>();
    const answeredQuestions24hByUser = new Map<string, number>();
    if (pageUserIds.length > 0) {
      const counts = await prisma.studySession.groupBy({
        by: ["userId"],
        where: { userId: { in: pageUserIds }, startedAt: { gte: since24h } },
        _count: { _all: true },
      });
      for (const entry of counts) {
        sessionsLast24hByUser.set(entry.userId, entry._count._all);
      }

      const openedRows = await prisma.$queryRaw<Array<{ user_id: string; cnt: number }>>`
        SELECT s.user_id, COUNT(DISTINCT sq.question_id)::int AS cnt
        FROM session_questions sq
        INNER JOIN study_sessions s ON s.id = sq.session_id
        WHERE s.user_id = ANY(${pageUserIds}::uuid[])
          AND s.started_at >= ${since24h}
        GROUP BY s.user_id
      `;
      for (const r of openedRows) {
        openedQuestions24hByUser.set(r.user_id, r.cnt);
      }

      const answeredRows = await prisma.$queryRaw<Array<{ user_id: string; cnt: number }>>`
        SELECT s.user_id, COUNT(DISTINCT sq.question_id)::int AS cnt
        FROM attempts a
        INNER JOIN session_questions sq ON sq.id = a.session_question_id
        INNER JOIN study_sessions s ON s.id = sq.session_id
        WHERE s.user_id = ANY(${pageUserIds}::uuid[])
          AND a.answered_at >= ${since24h}
        GROUP BY s.user_id
      `;
      for (const r of answeredRows) {
        answeredQuestions24hByUser.set(r.user_id, r.cnt);
      }
    }

    const users = rows.map((row) => {
      const roles = row.userRoles.map((ur) => ur.role.name);
      const role = roles.length > 0 ? roles.join(", ") : "student_free";
      const sessionsLast24h = sessionsLast24hByUser.get(row.id) ?? 0;
      const openedQuestions24h = openedQuestions24hByUser.get(row.id) ?? 0;
      const answeredQuestions24h = answeredQuestions24hByUser.get(row.id) ?? 0;
      const activePlanName = row.subscriptions[0]?.plan.name ?? row.userPacks[0]?.pack.title ?? null;
      const latestOrder = row.packOrders[0] ?? null;
      return {
        id: row.id,
        name: row.fullName,
        fullName: row.fullName,
        email: row.email,
        phone: row.phone,
        status: row.status,
        suspendedUntil: row.suspendedUntil,
        qcmBlockedAt: row.qcmBlockedAt,
        qcmBlockedReason: row.qcmBlockedReason,
        role,
        roles,
        plan: activePlanName,
        activeSubscriptions: row.subscriptions.map((s) => ({
          planName: s.plan.name,
          facultyName: s.faculty?.name ?? null,
          facultySlug: s.faculty?.slug ?? null,
          yearLabel: s.year?.label ?? null,
          currentPeriodEnd: s.currentPeriodEnd,
        })),
        latestPackOrder: latestOrder
          ? {
              orderRef: latestOrder.orderRef,
              packSlug: latestOrder.packSlug,
              facultyName: latestOrder.faculty?.name ?? null,
              paymentMethod: latestOrder.paymentMethod,
              finalPriceDzd: latestOrder.finalPriceDzd,
              status: latestOrder.status,
              approvedAt: latestOrder.approvedAt,
              providerCheckoutId: latestOrder.providerCheckoutId ?? null,
            }
          : null,
        points: row.pointsAccount?.balance ?? 0,
        facultyName: row.faculty?.name ?? null,
        yearLabel: row.year?.label ?? null,
        emailVerifiedAt: row.emailVerifiedAt,
        lastActiveAt: row.lastActiveAt,
        createdAt: row.createdAt,
        sessionsLast24h,
        openedQuestions24h,
        answeredQuestions24h,
        isSuspicious: sessionsLast24h > SUSPICIOUS_SESSIONS_24H_THRESHOLD,
      };
    });

    res.status(200).json({
      total: filteredTotal,
      filteredTotal,
      pagination: {
        page,
        limit,
        total: filteredTotal,
        totalPages: Math.max(1, Math.ceil(filteredTotal / limit)),
      },
      summary: {
        totalActive,
        verifiedCount,
        premiumCount,
        activeLast7d,
        suspendedCount,
        suspiciousCount,
        qcmBlockedCount,
      },
      users,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/users", requireAdmin, validateQuery(listAdminUsersQuerySchema), listUsersForAdmin);

const adminUserActionSelect = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  status: true,
  qcmBlockedAt: true,
  qcmBlockedReason: true,
  emailVerifiedAt: true,
  lastActiveAt: true,
  createdAt: true,
} as const;

// POST /api/admin/users/:id/verify-email — idempotently marks a user's email as verified.
async function adminVerifyUserEmail(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const updated = await prisma.$transaction(async (tx) => {
      const target = await lockAndAuthorizeUserMutation(tx, req.auth!.userId, id, "verify-email");
      if (target.status === "deleted") {
        throw new ApiError(409, "INVALID_STATUS", "Cannot verify a deleted account.");
      }
      const existing = await tx.user.findUniqueOrThrow({ where: { id }, select: adminUserActionSelect });
      if (existing.emailVerifiedAt) return existing;
      return tx.user.update({
        where: { id },
        data: {
          emailVerifiedAt: new Date(),
          verificationTokenHash: null,
          verificationTokenExpiresAt: null,
        },
        select: adminUserActionSelect,
      });
    });
    res.status(200).json({ user: updated });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/users/:id/verify-email",
  requireAdmin,
  validateParams(uuidParam("id")),
  adminVerifyUserEmail
);

const adminUserStatusSchema = z.object({
  status: z.enum(["active", "suspended"]),
});

// POST /api/admin/users/:id/status — suspend or reactivate a user account.
// Suspending bumps tokenVersion (revoking every active JWT immediately) and evicts
// the auth account-state cache so a scraper/abuser is logged out on their next request.
async function adminUpdateUserStatus(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id.toLowerCase();
    const { status } = req.body as z.infer<typeof adminUserStatusSchema>;

    if (id === req.auth!.userId.toLowerCase() && status === "suspended") {
      throw new ApiError(400, "SELF_SUSPEND_NOT_ALLOWED", "You cannot suspend your own account.");
    }

    const updated = await prisma.$transaction(async (tx) => {
      const action = status === "suspended" ? "suspend" : "reactivate";
      const target = await lockAndAuthorizeUserMutation(tx, req.auth!.userId, id, action);
      if (target.status === "deleted") {
        throw new ApiError(409, "INVALID_STATUS", "Cannot modify the status of a deleted account.");
      }
      return tx.user.update({
        where: { id },
        data:
          status === "suspended"
            ? { status: "suspended", suspendedUntil: null, tokenVersion: { increment: 1 } }
            : { status: "active", suspendedUntil: null },
        select: adminUserActionSelect,
      });
    });

    invalidateAccountState(id);

    res.status(200).json({ user: updated });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/users/:id/status",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(adminUserStatusSchema),
  adminUpdateUserStatus
);

const adminQcmBlockSchema = z.object({
  blocked: z.boolean(),
  reason: z.string().trim().max(200).optional(),
});

// POST /api/admin/users/:id/qcm-block — scoped QCM content block/unblock.
// Blocks only QCM endpoints (403 QCM_CONTENT_BLOCKED); login/profile/billing stay open.
async function adminUpdateQcmBlock(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id.toLowerCase();
    const { blocked, reason } = req.body as z.infer<typeof adminQcmBlockSchema>;

    if (blocked && id === req.auth!.userId.toLowerCase()) {
      throw new ApiError(400, "SELF_BLOCK_NOT_ALLOWED", "You cannot QCM-block your own account.");
    }

    const updated = await prisma.$transaction(async (tx) => {
      const action = blocked ? "qcm-block" : "qcm-unblock";
      const target = await lockAndAuthorizeUserMutation(tx, req.auth!.userId, id, action);
      if (target.status === "deleted") {
        throw new ApiError(409, "INVALID_STATUS", "Cannot modify QCM access for a deleted account.");
      }
      return tx.user.update({
        where: { id },
        data: blocked
          ? {
              qcmBlockedAt: new Date(),
              qcmBlockedReason: reason && reason.length > 0 ? reason : "ADMIN_MANUAL_BLOCK",
            }
          : { qcmBlockedAt: null, qcmBlockedReason: null },
        select: adminUserActionSelect,
      });
    });

    invalidateQcmBlockCache(id);

    res.status(200).json({ user: updated });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/users/:id/qcm-block",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(adminQcmBlockSchema),
  adminUpdateQcmBlock
);

const rolloutStatusSchema = z.object({
  rolloutStatus: z.enum(["planned", "beta", "live"]),
});

// GET /api/admin/faculties — every faculty regardless of rolloutStatus.
//
// The public GET /api/faculties only returns beta/live rows, so an admin UI
// built on it could never see (or graduate) a `planned` faculty, and a row
// flipped to `planned` would vanish from the list with no confirmation. This
// endpoint returns all rows (id/name/slug/rolloutStatus, name-ordered) for the
// admin UI. Role-gated to Admins/Super Admins like everything else here.
async function listAllFacultiesForAdmin(req: Request, res: Response, next: NextFunction) {
  try {
    const faculties = await prisma.faculty.findMany({
      select: { id: true, name: true, slug: true, rolloutStatus: true },
      orderBy: { name: "asc" },
    });
    res.status(200).json({ faculties });
  } catch (err) {
    next(err);
  }
}

router.get("/faculties", requireAdmin, listAllFacultiesForAdmin);

// GET /api/admin/faculties/:id/years — years of ANY faculty (incl. `planned`).
// The public GET /api/faculties/:id/years 404s for hidden faculties, so admin
// forms (simulations, activation codes) could never target a planned faculty's
// years without this. Same row shape as the public endpoint, minus module counts.
async function listYearsForFacultyAdmin(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const faculty = await prisma.faculty.findUnique({
      where: { id },
      select: { id: true, name: true, rolloutStatus: true },
    });
    if (!faculty) {
      throw new ApiError(404, "FACULTY_NOT_FOUND", "No faculty exists with this id.");
    }
    const years = await prisma.year.findMany({
      where: { facultyId: id },
      orderBy: { orderIndex: "asc" },
    });
    res.status(200).json({ context: { faculty }, years });
  } catch (err) {
    next(err);
  }
}

router.get("/faculties/:id/years", requireAdmin, validateParams(uuidParam("id")), listYearsForFacultyAdmin);

// PUT /api/admin/faculties/:id/rollout-status — FR-64, BR-15.
//
// Can flip a faculty's public visibility (curriculum.routes.ts only shows
// 'beta'/'live') — role-gated to Admins/Super Admins via requireRole below (see the
// top-of-file comment).
async function setFacultyRolloutStatus(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const { rolloutStatus } = req.body as z.infer<typeof rolloutStatusSchema>;

    const faculty = await prisma.faculty.findUnique({ where: { id } });
    if (!faculty) {
      throw new ApiError(404, "FACULTY_NOT_FOUND", "No faculty exists with this id.");
    }

    const updated = await prisma.faculty.update({ where: { id }, data: { rolloutStatus } });
    invalidateResponseCache("curriculum:");
    invalidateResponseCache("counts:");
    invalidateResponseCache("sim:list:");
    invalidatePacksCaches();
    invalidatePublicStatsCache();

    res.status(200).json({ faculty: updated });
  } catch (err) {
    next(err);
  }
}

router.put(
  "/faculties/:id/rollout-status",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(rolloutStatusSchema),
  setFacultyRolloutStatus
);

// PUT /api/admin/faculties/:id/trailer — course trailer URL (medspark.online
// hosts Bunny.net MP4 teasers per faculty; this is the Hamame shape). https
// only; an explicit {"trailerUrl": null} clears it (same explicit-null-to-clear
// rule as users/me nullable fields). Stored verbatim, rendered as <video>.
const trailerSchema = z.object({
  trailerUrl: z
    .string()
    .url()
    .max(2000)
    .regex(/^https:\/\//i)
    .nullable(),
});

async function setFacultyTrailer(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const { trailerUrl } = req.body as z.infer<typeof trailerSchema>;

    const faculty = await prisma.faculty.findUnique({ where: { id }, select: { id: true } });
    if (!faculty) {
      throw new ApiError(404, "FACULTY_NOT_FOUND", "No faculty exists with this id.");
    }

    const updated = await prisma.faculty.update({
      where: { id },
      data: { trailerUrl },
      select: { id: true, trailerUrl: true },
    });
    invalidateResponseCache("curriculum:");

    res.status(200).json({ faculty: updated });
  } catch (err) {
    next(err);
  }
}

router.put(
  "/faculties/:id/trailer",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(trailerSchema),
  setFacultyTrailer
);

const planFeaturesPatchSchema = z
  .object({
    dailyQuestionLimit: z.number().int().min(0).max(5000).optional(),
    unlimitedFreeAccess: z.boolean().optional(),
    residanatAllFaculties: z.boolean().optional(),
    aiCredits: z
      .object({
        dailyAllowance: z.number().int().min(0).max(5000),
        monthlyAllowance: z.number().int().min(0).max(150000),
      })
      .optional(),
  })
  .passthrough();

const updatePlanSchema = z.object({
  name: z.string().min(1).optional(),
  priceDzd: z.number().nonnegative().nullable().optional(),
  billingPeriod: z.enum(["monthly", "yearly"]).nullable().optional(),
  features: planFeaturesPatchSchema.optional(),
  isActive: z.boolean().optional(),
});

// GET /api/admin/plans — every plan (inactive included), uncached. The public GET /plans
// sits behind a 5-minute cache, so an admin editing limits must not read from it.
async function listAdminPlans(_req: Request, res: Response, next: NextFunction) {
  try {
    const plans = await prisma.plan.findMany({ orderBy: [{ priceDzd: "asc" }, { name: "asc" }] });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ plans: plans.map(serializePlan) });
  } catch (err) {
    next(err);
  }
}

router.get("/plans", requireAdmin, listAdminPlans);

// Keeps plans.features.description in sync when an admin updates daily AI credit allowances
// without explicitly supplying a replacement description.
export function syncPlanFeaturesDescription(
  existingFeatures: Record<string, unknown>,
  patchFeatures: z.infer<typeof planFeaturesPatchSchema>
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existingFeatures, ...patchFeatures };
  const dailyAllowance = patchFeatures.aiCredits?.dailyAllowance;
  const descriptionExplicitlySet = Object.prototype.hasOwnProperty.call(patchFeatures, "description");
  if (
    typeof dailyAllowance === "number" &&
    !descriptionExplicitlySet &&
    typeof merged.description === "string"
  ) {
    const label = `${dailyAllowance} ${dailyAllowance === 1 ? "crédit" : "crédits"} IA par jour`;
    merged.description = merged.description.replace(
      /\b\d+\s*cr[eé]dits?\s+IA\s+par\s+jour\b/gi,
      label
    );
  }
  return merged;
}

// PUT / PATCH /api/admin/plans/:id — BR-1, BR-6 to BR-9 monetization config.
//
// Can reconfigure pricing/plan features platform-wide — role-gated to Admins/Super
// Admins via requireRole below (see the top-of-file comment).
export async function updatePlan(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const { name, priceDzd, billingPeriod, features, isActive } = req.body as z.infer<typeof updatePlanSchema>;

    const plan = await prisma.plan.findUnique({ where: { id } });
    if (!plan) {
      throw new ApiError(404, "PLAN_NOT_FOUND", "No plan exists with this id.");
    }

    const existingFeatures = parsePlanFeatures(plan.features) ?? {};
    const mergedFeatures =
      features !== undefined ? syncPlanFeaturesDescription(existingFeatures, features) : undefined;

    const updated = await prisma.plan.update({
      where: { id },
      data: {
        name,
        priceDzd,
        billingPeriod,
        features: mergedFeatures as Prisma.InputJsonValue | undefined,
        isActive,
      },
    });
    invalidateActivePlansCache();
    invalidatePublicStatsCache();

    res.status(200).json({ plan: serializePlan(updated) });
  } catch (err) {
    next(err);
  }
}

router.put(
  "/plans/:id",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(updatePlanSchema),
  updatePlan
);

router.patch(
  "/plans/:id",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(updatePlanSchema),
  updatePlan
);

// GET / PATCH /api/admin/users/:id/limits — per-student quota overrides.
const userLimitsPatchSchema = z.object({
  dailyQuestionLimitOverride: z.number().int().min(0).max(5000).nullable().optional(),
  unlimitedQuestionsOverride: z.boolean().optional(),
  aiDailyAllowanceOverride: z.number().int().min(0).max(5000).nullable().optional(),
});

async function getUserLimits(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        fullName: true,
        dailyQuestionLimitOverride: true,
        unlimitedQuestionsOverride: true,
        aiDailyAllowanceOverride: true,
      },
    });
    if (!user) {
      throw new ApiError(404, "USER_NOT_FOUND", "No user exists with this id.");
    }
    const dailyQuestions = await getDailyQuestionsView(prisma, id);
    const aiCredits = await resolveAiCreditAllowances(prisma, id);
    res.status(200).json({ user, effective: { dailyQuestions, aiCredits } });
  } catch (err) {
    next(err);
  }
}

async function patchUserLimits(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const body = req.body as z.infer<typeof userLimitsPatchSchema>;
    const user = await prisma.$transaction(async (tx) => {
      await lockAndAuthorizeUserMutation(tx, req.auth!.userId, id, "limits");
      return tx.user.update({
        where: { id },
        data: {
          ...(body.dailyQuestionLimitOverride !== undefined
            ? { dailyQuestionLimitOverride: body.dailyQuestionLimitOverride }
            : {}),
          ...(body.unlimitedQuestionsOverride !== undefined
            ? { unlimitedQuestionsOverride: body.unlimitedQuestionsOverride }
            : {}),
          ...(body.aiDailyAllowanceOverride !== undefined
            ? { aiDailyAllowanceOverride: body.aiDailyAllowanceOverride }
            : {}),
        },
        select: {
          id: true,
          email: true,
          fullName: true,
          dailyQuestionLimitOverride: true,
          unlimitedQuestionsOverride: true,
          aiDailyAllowanceOverride: true,
        },
      });
    });
    const dailyQuestions = await getDailyQuestionsView(prisma, id);
    const aiCredits = await resolveAiCreditAllowances(prisma, id);
    await ensureAiCreditBalance(prisma, id, aiCredits);
    res.status(200).json({ user, effective: { dailyQuestions, aiCredits } });
  } catch (err) {
    next(err);
  }
}

const revokeUserGrantsBodySchema = z.object({
  reason: z.string().trim().max(500).nullable().optional(),
});

async function revokeUserGrants(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as z.infer<typeof revokeUserGrantsBodySchema>;
    const now = new Date();
    const trimmedReason = body.reason?.trim() || "";

    const result = await prisma.$transaction(
      async (tx) => {
        await lockAndAuthorizeUserMutation(tx, req.auth!.userId, id, "revoke-grants");
        return revokeUserActiveGrantsTx(tx, { userId: id, now });
      },
      { maxWait: 10000, timeout: 30000 }
    );

    invalidateAccountState(id);
    invalidatePacksCaches();
    const aiCredits = await resolveAiCreditAllowances(prisma, id);
    await ensureAiCreditBalance(prisma, id, aiCredits);

    console.info("[admin:audit] revoke_user_grants", {
      userId: id,
      deciderId: req.auth!.userId,
      revokedSubscriptions: result.revokedSubscriptions,
      revokedUserPacks: result.revokedUserPacks,
      reason: trimmedReason || null,
    });

    if (result.revokedSubscriptions > 0 || result.revokedUserPacks > 0) {
      await createNotificationBestEffort({
        userId: id,
        category: "prix",
        title: "Accès pack révoqué",
        body: trimmedReason
          ? `Vos accès Premium actifs ont été révoqués. Motif : ${trimmedReason}`
          : "Vos accès Premium actifs ont été révoqués par l'administration.",
      });
    }

    res.status(200).json({
      userId: id,
      revokedSubscriptions: result.revokedSubscriptions,
      revokedUserPacks: result.revokedUserPacks,
      effectiveAiCredits: aiCredits,
    });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/users/:id/revoke-grants",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(revokeUserGrantsBodySchema),
  revokeUserGrants
);

router.get("/users/:id/limits", requireAdmin, validateParams(uuidParam("id")), getUserLimits);
router.patch(
  "/users/:id/limits",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(userLimitsPatchSchema),
  patchUserLimits
);

// PromoCode.type is a plain String in the schema ('referral' | 'discount') — validate the
// known values here so junk types never reach the DB.
const promoCodeType = z.enum(["referral", "discount"]);

// PromoCode.value is JsonB — the schema stores the grant configuration in it (there is no
// dedicated grantsDays column). POST /api/promo-codes/redeem reads value.grantsDays to
// extend the user's premium Subscription, so creation REQUIRES a positive-integer
// grantsDays. benefitType is optional metadata; .passthrough() keeps legacy payloads like
// { "type": "discount", "amountDzd": 500 } valid.
const promoCodeValueSchema = z
  .object({
    grantsDays: z.number().int().min(1),
    benefitType: z.string().optional(),
  })
  .passthrough();

const createPromoCodeSchema = z.object({
  code: z.string().min(1),
  type: promoCodeType,
  value: promoCodeValueSchema,
  maxUsesPerAccount: z.number().int().min(1).optional().default(1),
  expiresAt: z.coerce.date().optional(),
});

// POST /api/admin/promo-codes — create a promo code (V2 monetization).
//
// Codes are stored normalized to UPPERCASE (see handler below) so the @unique code column
// is case-insensitive in practice: create and redeem both normalize before
// findUnique, so "Welcome30" and "welcome30" can never collide or bypass the check.
// `value` MUST contain grantsDays (positive integer) — that is how many days of Premium
// the code grants when redeemed. `maxUsesPerAccount` defaults to 1 (BR-16); there is no
// global maxUses column, so codes are globally unlimited by design. `expiresAt` accepts an
// ISO date string and is stored as a timestamp. Role-gated to Admins/Super Admins via
// requireRole below (see the top-of-file comment).
async function createPromoCode(req: Request, res: Response, next: NextFunction) {
  try {
    const { code, type, value, maxUsesPerAccount, expiresAt } = req.body as z.infer<
      typeof createPromoCodeSchema
    >;

    const normalizedCode = code.trim().toUpperCase();

    const existing = await prisma.promoCode.findUnique({ where: { code: normalizedCode } });
    if (existing) {
      throw new ApiError(409, "PROMO_CODE_ALREADY_EXISTS", "A promo code with this code already exists.");
    }

    const promoCode = await prisma.promoCode.create({
      data: {
        code: normalizedCode,
        type,
        value: value as Prisma.InputJsonValue,
        maxUsesPerAccount,
        expiresAt,
      },
    });

    res.status(201).json({ promoCode });
  } catch (err) {
    next(err);
  }
}

router.post("/promo-codes", requireAdmin, validateBody(createPromoCodeSchema), createPromoCode);

// GET /api/admin/promo-codes — list all promo codes with redemption counts.
//
// Two sequential queries (all codes, then one grouped aggregate across all redemptions) —
// no per-code count loop and no Promise.all, respecting the known pooler concurrency
// limit (~10 connections).
async function listPromoCodes(req: Request, res: Response, next: NextFunction) {
  try {
    const promoCodes = await prisma.promoCode.findMany({ orderBy: { code: "asc" } });
    const counts = await prisma.promoCodeRedemption.groupBy({
      by: ["promoCodeId"],
      _count: { _all: true },
    });
    const redemptionCounts = new Map(counts.map((row) => [row.promoCodeId, row._count._all]));

    res.status(200).json({
      promoCodes: promoCodes.map((code) => ({
        ...code,
        redemptionCount: redemptionCounts.get(code.id) ?? 0,
      })),
    });
  } catch (err) {
    next(err);
  }
}

router.get("/promo-codes", requireAdmin, listPromoCodes);

// PATCH /api/admin/promo-codes/:id — update expiresAt only.
//
// `code` is immutable after creation and there is no isActive column (a code is "active"
// while unexpired), so expiresAt is the only editable field. Sending null clears the
// expiry; omitting the field leaves it unchanged. Role-gated via requireRole below (see
// the top-of-file comment).
const updatePromoCodeSchema = z.object({
  expiresAt: z.coerce.date().nullish(),
});

async function updatePromoCode(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const { expiresAt } = req.body as z.infer<typeof updatePromoCodeSchema>;

    const promoCode = await prisma.promoCode.findUnique({ where: { id } });
    if (!promoCode) {
      throw new ApiError(404, "PROMO_CODE_NOT_FOUND", "No promo code exists with this id.");
    }

    const updated = await prisma.promoCode.update({
      where: { id },
      data: { ...(expiresAt === undefined ? {} : { expiresAt }) },
    });

    res.status(200).json({ promoCode: updated });
  } catch (err) {
    next(err);
  }
}

router.patch(
  "/promo-codes/:id",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(updatePromoCodeSchema),
  updatePromoCode
);

const createBadgeSchema = z.object({
  name: z.string().min(1),
  criteria: jsonObject,
});

// POST /api/admin/badges — create a badge in the catalog (V2 gamification).
//
// Catalog management, not awarding (that's POST /api/admin/users/:id/badges below).
// `criteria` is any plain JSON object (e.g. { "type": "streak", "days": 30 }) — the
// shape is a frontend/definition concern, this only validates it's an object. Role-gated
// to Admins/Super Admins via requireRole below (see the top-of-file comment).
async function createBadge(req: Request, res: Response, next: NextFunction) {
  try {
    const { name, criteria } = req.body as z.infer<typeof createBadgeSchema>;

    const badge = await prisma.badge.create({
      data: { name, criteria: criteria as Prisma.InputJsonValue },
    });

    res.status(201).json({ badge });
  } catch (err) {
    next(err);
  }
}

router.post("/badges", requireAdmin, validateBody(createBadgeSchema), createBadge);

// POST /api/admin/jobs/expire-subscriptions — BR-7 manual trigger.
//
// Exposes the exact same expireSubscriptions() that the node-cron daily job in
// src/server.ts runs, so lapsed 'active' subscriptions can be repaired on demand instead
// of waiting for the next 03:00 tick (or the boot-time run). No business logic lives
// here — it's purely a manual invocation of that function for testing. Role-gated to
// Admins/Super Admins via requireRole below (see the top-of-file comment).
async function runExpireSubscriptionsJob(req: Request, res: Response, next: NextFunction) {
  try {
    const expiredSubscriptions = await expireSubscriptions();
    res.status(200).json({ message: "Job executed", expiredSubscriptions });
  } catch (err) {
    next(err);
  }
}

router.post("/jobs/expire-subscriptions", requireAdmin, runExpireSubscriptionsJob);

// POST /api/admin/jobs/unsuspend-users — time-based unsuspension manual trigger.
//
// Exposes the exact same unsuspendUsers() that the node-cron daily job in src/server.ts
// runs, so users whose suspendedUntil has passed can be lifted on demand instead of
// waiting for the next 03:00 tick (or the boot-time run). No business logic lives here —
// it's purely a manual invocation of that function for testing. Role-gated to
// Admins/Super Admins via requireRole below (see the top-of-file comment).
async function runUnsuspendUsersJob(req: Request, res: Response, next: NextFunction) {
  try {
    const unsuspendedUsers = await unsuspendUsers();
    res.status(200).json({ message: "Job executed", unsuspendedUsers });
  } catch (err) {
    next(err);
  }
}

router.post("/jobs/unsuspend-users", requireAdmin, runUnsuspendUsersJob);

// POST /api/admin/jobs/generate-leaderboard — BR-12 manual trigger.
//
// Exposes the exact same generateLeaderboardSnapshots() that the node-cron daily job in
// src/server.ts runs, so a stale leaderboard can be rebuilt on demand instead of waiting
// for the next 03:00 tick (or the boot-time run). No business logic lives here — it's
// purely a manual invocation of that function for testing. Role-gated to Admins/Super
// Admins via requireRole below (see the top-of-file comment).
async function runGenerateLeaderboardJob(req: Request, res: Response, next: NextFunction) {
  try {
    const insertedRows = await generateLeaderboardSnapshots();
    res.status(200).json({ message: "Job executed", insertedRows });
  } catch (err) {
    next(err);
  }
}

router.post("/jobs/generate-leaderboard", requireAdmin, runGenerateLeaderboardJob);

// POST /api/admin/jobs/generate-contributors-leaderboard — BR-12 manual trigger for the
// participation-based board.
//
// Same pattern as runGenerateLeaderboardJob: a pure manual invocation of the same
// generateContributorsLeaderboardSnapshots() the node-cron daily job in src/server.ts
// runs, so a stale contributors board can be rebuilt on demand. Role-gated to
// Admins/Super Admins via requireRole below (see the top-of-file comment).
async function runGenerateContributorsLeaderboardJob(req: Request, res: Response, next: NextFunction) {
  try {
    const insertedRows = await generateContributorsLeaderboardSnapshots();
    res.status(200).json({ message: "Job executed", insertedRows });
  } catch (err) {
    next(err);
  }
}

router.post("/jobs/generate-contributors-leaderboard", requireAdmin, runGenerateContributorsLeaderboardJob);

// POST /api/admin/jobs/send-daily-push-reminders — push notifications manual trigger.
//
// Exposes the exact same sendDailyPushReminders() that the node-cron job in
// src/server.ts runs at 19:00 UTC daily (deliberately NOT run at boot — see that job's
// doc comment). No business logic lives here — it's purely a manual invocation for
// testing. Role-gated to Admins/Super Admins via requireRole below (see the top-of-file
// comment).
async function runSendDailyPushRemindersJob(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await sendDailyPushReminders();
    res.status(200).json({ message: "Job executed", result });
  } catch (err) {
    next(err);
  }
}

router.post("/jobs/send-daily-push-reminders", requireAdmin, runSendDailyPushRemindersJob);

// ============================================================================
// Admin role management — POST/DELETE /api/admin/users/:id/roles(/:roleName).
//
// Both routes require an admin. Only super_admin may change admin-level roles
// or manage accounts holding either of them. Authorized changes are idempotent:
// granting an already-held role or revoking a never-held one
// returns 200 with the unchanged list rather than erroring.
// ============================================================================

// Authoritative list from prisma/seed.ts ROLE_NAMES (mirrors the Role.name comment in
// prisma/schema.prisma). Single source shared by the grant body and the revoke path
// param so the two endpoints can never drift apart.
const roleNameSchema = z.enum([
  "guest",
  "student_free",
  "student_premium",
  "instructor",
  "academic_reviewer",
  "moderator",
  "support_agent",
  "institution_admin",
  "admin",
  "super_admin",
]);

const grantRoleSchema = z.object({ roleName: roleNameSchema });

const revokeRoleParamsSchema = z.object({
  id: z.string().uuid(),
  roleName: roleNameSchema,
});

// Current role names for a user (join userRoles -> role, alphabetical). Both endpoints
// respond with this after mutating so the caller always sees the authoritative state.
async function getRoleNames(userId: string): Promise<string[]> {
  const userRoles = await prisma.userRole.findMany({
    where: { userId },
    include: { role: true },
    orderBy: { role: { name: "asc" } },
  });
  return userRoles.map((userRole) => userRole.role.name);
}

// Shared role-grant helper: grants `roleName` to `userId` unless already held —
// idempotent, no-op when the user already has the role. Used by the POST
// /users/:id/roles endpoint AND the instructor-application approve flow (which grants
// inside its status-update transaction), so the lookup-or-create business rule lives in
// exactly one place. Authorize in the same transaction for both paths.
// Returns true when the row was created, false when the role was already granted.
async function grantRoleByName(
  db: Prisma.TransactionClient,
  actorId: string,
  userId: string,
  roleName: string
): Promise<boolean> {
  await lockAndAuthorizeUserMutation(db, actorId, userId, { type: "grant", roleName });
  const role = await db.role.findUnique({ where: { name: roleName } });
  if (!role) {
    // Shouldn't happen post-seed (name is @unique and ROLE_NAMES is seeded), but a
    // missing row would otherwise surface as a confusing FK error on create.
    throw new ApiError(404, "ROLE_NOT_FOUND", `No role named '${roleName}' exists.`);
  }

  const existing = await db.userRole.findUnique({
    where: { userId_roleId: { userId, roleId: role.id } },
  });
  if (existing) {
    return false;
  }

  await db.userRole.create({ data: { userId, roleId: role.id } });
  return true;
}

// GET /api/admin/users/:id/roles — read-only lookup of a user's current roles, so the
// /admin/roles UI can show the authoritative list as soon as a user is selected
// (instead of only after the first grant/revoke). Same shape as the mutation responses.
async function getUserRoles(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true, fullName: true, email: true } });
    if (!user) {
      throw new ApiError(404, "USER_NOT_FOUND", "No user exists with this id.");
    }
    const roles = await getRoleNames(id);
    res.status(200).json({ user: { id, fullName: user.fullName, email: user.email, roles } });
  } catch (err) {
    next(err);
  }
}

router.get("/users/:id/roles", requireAdmin, validateParams(uuidParam("id")), getUserRoles);

// POST /api/admin/users/:id/roles — grant a role.
async function grantRole(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id.toLowerCase();
    const { roleName } = req.body as z.infer<typeof grantRoleSchema>;

    const granted = await prisma.$transaction((tx) => grantRoleByName(tx, req.auth!.userId, id, roleName));
    invalidateAccountState(id);

    const roles = await getRoleNames(id);
    // granted=true → role was just added (201); granted=false → already held (200).
    res.status(granted ? 201 : 200).json({ user: { id, roles } });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/users/:id/roles",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(grantRoleSchema),
  grantRole
);

// DELETE /api/admin/users/:id/roles/:roleName — revoke a role.
async function revokeRole(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id.toLowerCase();
    const { roleName } = req.params;

    // Even a super_admin must not be able to strip their own gate.
    if (req.auth!.userId.toLowerCase() === id && isAdminRole(roleName)) {
      throw new ApiError(
        400,
        "CANNOT_SELF_REVOKE_ADMIN",
        "You cannot remove your own admin or super_admin role via this endpoint."
      );
    }

    await prisma.$transaction(async (tx) => {
      await lockAndAuthorizeUserMutation(tx, req.auth!.userId, id, { type: "revoke", roleName });
      const role = await tx.role.findUnique({ where: { name: roleName } });
      if (!role) {
        throw new ApiError(404, "ROLE_NOT_FOUND", `No role named '${roleName}' exists.`);
      }
      // Unique pair: deleting zero rows is an idempotent success.
      await tx.userRole.deleteMany({ where: { userId: id, roleId: role.id } });
    });
    invalidateAccountState(id);

    const roles = await getRoleNames(id);
    res.status(200).json({ user: { id, roles } });
  } catch (err) {
    next(err);
  }
}

router.delete(
  "/users/:id/roles/:roleName",
  requireAdmin,
  validateParams(revokeRoleParamsSchema),
  revokeRole
);

// ============================================================================
// Admin review of instructor applications — GET list, POST approve/reject.
//
// These close the loop on the self-service application flow (instructorApplications
// .routes.ts): a regular user submits, an admin reviews here. Approving flips the
// application to 'approved' AND grants the 'instructor' role in the same transaction —
// reusing grantRoleByName above, so the role-grant logic is not duplicated. All three
// routes are role-gated to Admins/Super Admins via requireRole below (see the
// top-of-file comment).
// ============================================================================

const instructorApplicationStatusSchema = z.enum(["pending", "approved", "rejected"]);

const instructorApplicationListQuerySchema = z.object({
  status: instructorApplicationStatusSchema.optional().default("pending"),
});

// Basic applicant info only — deliberately a small explicit select (id/email/fullName)
// rather than a full safe-user profile; there's no richer profile worth exposing here.
const applicantSelect = {
  id: true,
  email: true,
  fullName: true,
} as const;

// GET /api/admin/instructor-applications?status=pending — list, newest first.
async function listInstructorApplications(req: Request, res: Response, next: NextFunction) {
  try {
    const { status } = req.query as unknown as z.infer<typeof instructorApplicationListQuerySchema>;

    const applications = await prisma.instructorApplication.findMany({
      where: { status },
      orderBy: { createdAt: "desc" },
      include: { user: { select: applicantSelect } },
    });

    res.status(200).json({ applications });
  } catch (err) {
    next(err);
  }
}

router.get(
  "/instructor-applications",
  requireAdmin,
  validateQuery(instructorApplicationListQuerySchema),
  listInstructorApplications
);

// POST /api/admin/instructor-applications/:id/approve — grant the role.
async function approveInstructorApplication(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const reviewerId = req.auth!.userId;

    const application = await prisma.instructorApplication.findUnique({ where: { id } });
    if (!application) {
      throw new ApiError(404, "INSTRUCTOR_APPLICATION_NOT_FOUND", "No instructor application exists with this id.");
    }
    if (application.status !== "pending") {
      throw new ApiError(
        409,
        "INVALID_STATUS",
        `This application cannot be approved from status '${application.status}'.`
      );
    }

    // Grant the 'instructor' role in the same transaction as the status flip. grantRoleByName
    // is idempotent, so even an already-instructor applicant (edge case) approves cleanly.
    const updated = await prisma.$transaction(async (tx) => {
      await grantRoleByName(tx, reviewerId, application.userId, "instructor");
      return tx.instructorApplication.update({
        where: { id },
        data: { status: "approved", reviewedBy: reviewerId, reviewedAt: new Date() },
      });
    });
    invalidateAccountState(application.userId);

    res.status(200).json({ application: updated });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/instructor-applications/:id/approve",
  requireAdmin,
  validateParams(uuidParam("id")),
  approveInstructorApplication
);

// POST /api/admin/instructor-applications/:id/reject — mandatory review comment, same
// pattern as the content-review reject endpoints (review.routes.ts).
const rejectApplicationSchema = z.object({
  reviewComment: z.string().min(1),
});

async function rejectInstructorApplication(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const { reviewComment } = req.body as z.infer<typeof rejectApplicationSchema>;
    const reviewerId = req.auth!.userId;

    const application = await prisma.instructorApplication.findUnique({ where: { id } });
    if (!application) {
      throw new ApiError(404, "INSTRUCTOR_APPLICATION_NOT_FOUND", "No instructor application exists with this id.");
    }
    if (application.status !== "pending") {
      throw new ApiError(
        409,
        "INVALID_STATUS",
        `This application cannot be rejected from status '${application.status}'.`
      );
    }

    const updated = await prisma.instructorApplication.update({
      where: { id },
      data: { status: "rejected", reviewedBy: reviewerId, reviewedAt: new Date(), reviewComment },
    });

    res.status(200).json({ application: updated });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/instructor-applications/:id/reject",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(rejectApplicationSchema),
  rejectInstructorApplication
);

const awardBadgeSchema = z.object({ badgeId: z.string().uuid() });

// POST /api/admin/users/:id/badges — manually award a badge to a user.
//
// Idempotent, mirroring the role-grant endpoints: an already-awarded badge returns the
// existing UserBadge row as-is (200) instead of erroring. FK guards on both user and
// badge so a bad id surfaces as a clean 404 rather than a confusing P2003 FK error on
// create. Role-gated to Admins/Super Admins via requireRole below (see the top-of-file
// comment).
//
// Uses the same awardBadgeIdempotent primitive as the automatic award trigger in
// src/lib/badge-awards.ts (finalizeSession, sessions.routes.ts), so a manual award racing
// an automatic one for the same (user, badge) can't produce inconsistent 200-vs-201
// semantics between the two paths — both resolve through the identical
// `ON CONFLICT DO NOTHING` insert.
async function awardBadge(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;
    const { badgeId } = req.body as z.infer<typeof awardBadgeSchema>;

    const { userBadge, created } = await prisma.$transaction(async (tx) => {
      await lockAndAuthorizeUserMutation(tx, req.auth!.userId, id, "badge");
      const badge = await tx.badge.findUnique({ where: { id: badgeId }, select: { id: true } });
      if (!badge) {
        throw new ApiError(404, "BADGE_NOT_FOUND", "No badge exists with this id.");
      }
      return awardBadgeIdempotent(tx, id, badgeId);
    });
    // Same badge-earned push hook as the automatic trigger (sessions.routes.ts) — see
    // notifyBadgeEarned's doc comment in src/lib/badge-awards.ts for why both call sites
    // trigger it themselves rather than it living inside awardBadgeIdempotent. Only on
    // `created`, matching the same "no duplicate award" semantics as the 200-vs-201 above
    // — a re-award of an already-earned badge must not re-notify.
    if (created) {
      await notifyBadgeEarned(prisma, id, badgeId);
    }
    res.status(created ? 201 : 200).json({ userBadge });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/users/:id/badges",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(awardBadgeSchema),
  awardBadge
);

// ---------------------------------------------------------------------------
// Scheduled simulations (P12 big half) — admin management. Students interact
// through /api/simulations (list/register/start); everything here is
// Admin/Super Admin only via requireAdmin.
// ---------------------------------------------------------------------------

const simulationWriteSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().max(1000).nullable().optional(),
  facultyId: z.string().uuid(),
  yearId: z.string().uuid().nullable().optional(),
  scheduledAt: z.coerce.date(),
  durationMinutes: z.number().int().min(1).max(600),
  questionCount: z.number().int().min(1).max(200),
  accessMode: z.enum(["public_free", "pack_required"]).optional(),
  scope: z.enum(["all", "annales"]).optional(),
  moduleIds: z.array(z.string().uuid()).max(30).optional(),
});

const SIM_TITLE_CONFLICT_WINDOW_MS = 24 * 60 * 60 * 1000;
const SIM_SESSION_WINDOW_PAD_MS = 5 * 60_000;

// Shared existence check: the faculty must exist; a given year must exist AND
// belong to that faculty (same YEAR_FACULTY_MISMATCH convention as the
// activation-code issuance path).
async function assertSimulationScope(facultyId: string, yearId: string | null | undefined) {
  const faculty = await prisma.faculty.findUnique({ where: { id: facultyId }, select: { id: true } });
  if (!faculty) {
    throw new ApiError(404, "FACULTY_NOT_FOUND", "No faculty exists with this id.");
  }
  if (yearId) {
    const year = await prisma.year.findUnique({ where: { id: yearId }, select: { id: true, facultyId: true } });
    if (!year) {
      throw new ApiError(404, "YEAR_NOT_FOUND", "No year exists with this id.");
    }
    if (year.facultyId !== facultyId) {
      throw new ApiError(400, "YEAR_FACULTY_MISMATCH", "The year does not belong to the given faculty.");
    }
  }
}

async function assertNoSimulationTitleConflict(
  title: string,
  scheduledAt: Date,
  excludeId?: string
): Promise<void> {
  const from = new Date(scheduledAt.getTime() - SIM_TITLE_CONFLICT_WINDOW_MS);
  const to = new Date(scheduledAt.getTime() + SIM_TITLE_CONFLICT_WINDOW_MS);
  const conflict = await prisma.simulation.findFirst({
    where: {
      title,
      cancelledAt: null,
      scheduledAt: { gte: from, lte: to },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  });
  if (conflict) {
    throw new ApiError(
      409,
      "SIMULATION_TITLE_CONFLICT",
      "Une autre simulation avec le même titre est déjà planifiée à moins de 24h."
    );
  }
}

function formatSimulationResponse(sim: {
  id: string;
  title: string;
  description: string | null;
  facultyId: string;
  yearId: string | null;
  scheduledAt: Date;
  durationMinutes: number;
  questionCount: number;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  const { description, config } = parseSimulationDescription(sim.description);
  return { simulation: { ...sim, description, config } };
}

// GET /api/admin/simulations/pool-count — live preview of approved questions for a draft simulation.
const adminPoolCountQuerySchema = z.object({
  facultyId: z.string().uuid().optional(),
  yearId: z.string().uuid().optional(),
  scope: z.enum(["all", "annales"]).optional().default("all"),
  moduleIds: z.preprocess((value) => {
    if (value === undefined || value === "") return undefined;
    const parts = Array.isArray(value) ? value : String(value).split(",");
    const cleaned = parts.map((p) => String(p).trim()).filter((p) => p.length > 0);
    return cleaned.length > 0 ? cleaned : undefined;
  }, z.array(z.string().uuid()).max(30).optional()),
});

async function getAdminSimulationPoolCount(req: Request, res: Response, next: NextFunction) {
  try {
    const { facultyId, yearId, scope, moduleIds } = req.query as unknown as z.infer<
      typeof adminPoolCountQuerySchema
    >;
    const pool = await buildSimulationPoolWhere(prisma, {
      facultyId: facultyId ?? null,
      yearId: yearId ?? null,
      moduleIds: moduleIds ?? null,
      scope,
      includePlanned: true,
    });
    const availableCount = await prisma.question.count({ where: pool.where });
    res.status(200).json({ availableCount });
  } catch (err) {
    next(err);
  }
}

router.get(
  "/simulations/pool-count",
  requireAdmin,
  validateQuery(adminPoolCountQuerySchema),
  getAdminSimulationPoolCount
);

// GET /api/admin/faculties/:id/modules — modules for a faculty (optionally scoped to yearId),
// regardless of faculty rolloutStatus, for the admin simulation module picker.
const adminFacultyModulesQuerySchema = z.object({
  yearId: z.string().uuid().optional(),
});

async function listModulesForAdminFaculty(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const { yearId } = req.query as z.infer<typeof adminFacultyModulesQuerySchema>;
    const modules = await prisma.module.findMany({
      where: {
        year: { facultyId: id },
        ...(yearId ? { yearId } : {}),
      },
      orderBy: [{ year: { orderIndex: "asc" } }, { orderIndex: "asc" }],
      select: {
        id: true,
        name: true,
        yearId: true,
        year: { select: { label: true } },
      },
    });
    res.status(200).json({ modules });
  } catch (err) {
    next(err);
  }
}

router.get(
  "/faculties/:id/modules",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateQuery(adminFacultyModulesQuerySchema),
  listModulesForAdminFaculty
);

// GET /api/admin/simulations — every simulation regardless of the faculty's
// rolloutStatus. Includes parsed clean description + config + finishedCount.
async function listSimulationsForAdmin(_req: Request, res: Response, next: NextFunction) {
  try {
    const sims = await prisma.simulation.findMany({
      include: {
        faculty: { select: { id: true, name: true, rolloutStatus: true } },
        year: { select: { id: true, label: true } },
        _count: { select: { registrations: true } },
      },
      orderBy: { scheduledAt: "asc" },
    });

    const simTitles = [...new Set(sims.map((s) => s.title))];
    const completedMockSessions =
      simTitles.length > 0
        ? await prisma.studySession.findMany({
            where: {
              isOfficialMock: true,
              completedAt: { not: null },
              name: { in: simTitles },
            },
            select: { name: true, userId: true, startedAt: true },
          })
        : [];

    const rank = { live: 0, scheduled: 1, completed: 2, cancelled: 3 } as const;
    const items = sims
      .map((sim) => {
        const { status, endsAt } = simulationStatusOf(sim);
        const { description, config } = parseSimulationDescription(sim.description);
        const windowStart = sim.scheduledAt.getTime() - SIM_SESSION_WINDOW_PAD_MS;
        const windowEnd = endsAt.getTime() + SIM_SESSION_WINDOW_PAD_MS;
        const finishedUsers = new Set<string>();
        for (const sess of completedMockSessions) {
          if (sess.name !== sim.title) continue;
          const t = sess.startedAt.getTime();
          if (t >= windowStart && t <= windowEnd) {
            finishedUsers.add(sess.userId);
          }
        }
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
          status,
          cancelledAt: sim.cancelledAt,
          registeredCount: sim._count.registrations,
          finishedCount: finishedUsers.size,
        };
      })
      .sort((a, b) => rank[a.status] - rank[b.status] || a.scheduledAt.getTime() - b.scheduledAt.getTime());
    res.status(200).json({ simulations: items });
  } catch (err) {
    next(err);
  }
}

router.get("/simulations", requireAdmin, listSimulationsForAdmin);

// POST /api/admin/simulations — schedule a new simulation. Past datetimes are
// allowed deliberately (backfills, and the verify harness builds live/past
// fixtures through this same endpoint rather than raw SQL).
async function createSimulation(req: Request, res: Response, next: NextFunction) {
  try {
    const body = req.body as z.infer<typeof simulationWriteSchema>;
    await assertSimulationScope(body.facultyId, body.yearId);
    await assertNoSimulationTitleConflict(body.title, body.scheduledAt);
    const encodedDescription = serializeSimulationDescription(body.description ?? null, {
      accessMode: body.accessMode,
      scope: body.scope,
      moduleIds: body.moduleIds,
    });
    const sim = await prisma.simulation.create({
      data: {
        title: body.title,
        description: encodedDescription,
        facultyId: body.facultyId,
        yearId: body.yearId ?? null,
        scheduledAt: body.scheduledAt,
        durationMinutes: body.durationMinutes,
        questionCount: body.questionCount,
        createdBy: req.auth!.userId,
      },
    });
    invalidateResponseCache("sim:lb:");
    invalidateResponseCache("sim:list:");
    res.status(201).json(formatSimulationResponse(sim));
  } catch (err) {
    next(err);
  }
}

router.post("/simulations", requireAdmin, validateBody(simulationWriteSchema), createSimulation);

const simulationPatchSchema = simulationWriteSchema.partial().extend({
  cancelledAt: z.coerce.date().nullable().optional(),
});

// PATCH /api/admin/simulations/:id — partial update (reschedule, retitle,
// cancel via {"cancelledAt": "<iso>"} or un-cancel via {"cancelledAt": null}).
async function updateSimulation(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const body = req.body as z.infer<typeof simulationPatchSchema>;

    const existing = await prisma.simulation.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        description: true,
        facultyId: true,
        yearId: true,
        scheduledAt: true,
        cancelledAt: true,
      },
    });
    if (!existing) {
      throw new ApiError(404, "SIMULATION_NOT_FOUND", "No simulation exists with this id.");
    }

    const nextFacultyId = body.facultyId ?? existing.facultyId;
    const nextYearId = body.yearId !== undefined ? body.yearId : existing.yearId;
    await assertSimulationScope(nextFacultyId, nextYearId);

    const nextTitle = body.title ?? existing.title;
    const nextScheduledAt = body.scheduledAt ?? existing.scheduledAt;
    const nextCancelledAt = body.cancelledAt !== undefined ? body.cancelledAt : existing.cancelledAt;
    if (
      nextCancelledAt === null &&
      (body.title !== undefined || body.scheduledAt !== undefined || body.cancelledAt === null)
    ) {
      await assertNoSimulationTitleConflict(nextTitle, nextScheduledAt, id);
    }

    let nextDescription: string | null | undefined = undefined;
    if (
      body.description !== undefined ||
      body.accessMode !== undefined ||
      body.scope !== undefined ||
      body.moduleIds !== undefined
    ) {
      const prevParsed = parseSimulationDescription(existing.description);
      nextDescription = serializeSimulationDescription(
        body.description !== undefined ? body.description : prevParsed.description,
        {
          accessMode: body.accessMode ?? prevParsed.config.accessMode,
          scope: body.scope ?? prevParsed.config.scope,
          moduleIds: body.moduleIds ?? prevParsed.config.moduleIds,
        }
      );
    }

    const sim = await prisma.simulation.update({
      where: { id },
      data: {
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(nextDescription !== undefined ? { description: nextDescription } : {}),
        ...(body.facultyId !== undefined ? { facultyId: body.facultyId } : {}),
        ...(body.yearId !== undefined ? { yearId: body.yearId } : {}),
        ...(body.scheduledAt !== undefined ? { scheduledAt: body.scheduledAt } : {}),
        ...(body.durationMinutes !== undefined ? { durationMinutes: body.durationMinutes } : {}),
        ...(body.questionCount !== undefined ? { questionCount: body.questionCount } : {}),
        ...(body.cancelledAt !== undefined ? { cancelledAt: body.cancelledAt } : {}),
      },
    });
    invalidateResponseCache(`sim:lb:${id}`);
    invalidateResponseCache("sim:list:");
    res.status(200).json(formatSimulationResponse(sim));
  } catch (err) {
    next(err);
  }
}

router.patch(
  "/simulations/:id",
  requireAdmin,
  validateParams(uuidParam("id")),
  validateBody(simulationPatchSchema),
  updateSimulation
);

// DELETE /api/admin/simulations/:id — removes the sim and its registrations
// (FK cascade). Already-created StudySessions stay — they are independent rows.
async function deleteSimulation(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const existing = await prisma.simulation.findUnique({ where: { id }, select: { id: true } });
    if (!existing) {
      throw new ApiError(404, "SIMULATION_NOT_FOUND", "No simulation exists with this id.");
    }
    await prisma.simulation.delete({ where: { id } });
    invalidateResponseCache(`sim:lb:${id}`);
    invalidateResponseCache("sim:list:");
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

router.delete("/simulations/:id", requireAdmin, validateParams(uuidParam("id")), deleteSimulation);

// ---------------------------------------------------------------------------
// /api/admin/associations — curation for the public association directory
// (medspark.online community parity). Only admins create/edit rows; the
// public group in associations.routes.ts is read-only. Same explicit-null-to-
// clear convention as the nullable lesson fields. verifiedAt is stamped
// server-side to NOW on verify-unverify:false clears it — a row the team has
// actually contacted gets the stamp the moment an admin flips the toggle.
// ---------------------------------------------------------------------------
const associationInputSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  wilaya: z.string().trim().min(1).max(60).optional(),
  type: z.enum(["student_union", "charity", "club", "network"]).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  contactEmail: z.string().trim().email().max(200).nullable().optional(),
  contactPhone: z.string().trim().max(40).nullable().optional(),
  socialUrl: z
    .string()
    .trim()
    .max(300)
    .regex(/^https:\/\//i, "Social URL must be https.")
    .nullable()
    .optional(),
  verified: z.boolean().optional(),
});

async function createAssociation(req: Request, res: Response, next: NextFunction) {
  try {
    const body = req.body as {
      name: string;
      wilaya: string;
      type: "student_union" | "charity" | "club" | "network";
      description?: string | null;
      contactEmail?: string | null;
      contactPhone?: string | null;
      socialUrl?: string | null;
      verified?: boolean;
    };
    const duplicate = await prisma.studentAssociation.findUnique({ where: { name: body.name }, select: { id: true } });
    if (duplicate) {
      throw new ApiError(409, "ASSOCIATION_EXISTS", "An association with this name already exists.");
    }
    const row = await prisma.studentAssociation.create({
      data: {
        name: body.name,
        wilaya: body.wilaya,
        type: body.type,
        description: body.description ?? null,
        contactEmail: body.contactEmail ?? null,
        contactPhone: body.contactPhone ?? null,
        socialUrl: body.socialUrl ?? null,
        verifiedAt: body.verified ? new Date() : null,
      },
    });
    res.status(201).json({ association: { ...row, verified: row.verifiedAt !== null } });
  } catch (err) {
    next(err);
  }
}

type AssociationPatch = z.infer<typeof associationInputSchema>;

async function updateAssociation(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const body = req.body as AssociationPatch;
    const existing = await prisma.studentAssociation.findUnique({ where: { id }, select: { id: true, name: true } });
    if (!existing) {
      throw new ApiError(404, "ASSOCIATION_NOT_FOUND", "No association exists with this id.");
    }
    if (body.name !== undefined && body.name !== null && body.name !== existing.name) {
      const duplicate = await prisma.studentAssociation.findUnique({ where: { name: body.name }, select: { id: true } });
      if (duplicate) {
        throw new ApiError(409, "ASSOCIATION_EXISTS", "An association with this name already exists.");
      }
    }
    const row = await prisma.studentAssociation.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.wilaya !== undefined ? { wilaya: body.wilaya } : {}),
        ...(body.type !== undefined ? { type: body.type } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.contactEmail !== undefined ? { contactEmail: body.contactEmail } : {}),
        ...(body.contactPhone !== undefined ? { contactPhone: body.contactPhone } : {}),
        ...(body.socialUrl !== undefined ? { socialUrl: body.socialUrl } : {}),
        ...(body.verified !== undefined ? { verifiedAt: body.verified ? new Date() : null } : {}),
      },
    });
    res.status(200).json({ association: { ...row, verified: row.verifiedAt !== null } });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/associations",
  requireAdmin,
  validateBody(associationInputSchema.extend({
    name: z.string().trim().min(2).max(120),
    wilaya: z.string().trim().min(1).max(60),
    type: z.enum(["student_union", "charity", "club", "network"]),
  })),
  createAssociation
);
router.patch("/associations/:id", requireAdmin, validateParams(uuidParam("id")), validateBody(associationInputSchema), updateAssociation);

// ---------------------------------------------------------------------------
// Admin Pack Control (/api/admin/packs)
// Controls per-pack accessibility ("free" | "premium" | "hidden") and
// direct DA (DZD) prices for 1m / 3m / 1y.
// ---------------------------------------------------------------------------

const packConfigKeyParamSchema = z.object({
  configKey: z
    .string()
    .trim()
    .min(3)
    .max(80)
    .regex(
      /^(annales-(national|fac-[a-z0-9-]+)|residanat-(national|fac-[a-z0-9-]+)|externat-y[1-6](:fac-[a-z0-9-]+)?)$/,
      "Invalid pack configKey."
    ),
});

const upsertPackConfigSchema = z.object({
  accessMode: z.enum(["free", "premium", "hidden"]),
  price1MonthDzd: z.number().int().min(0).max(500_000).nullable().optional(),
  price3MonthsDzd: z.number().int().min(0).max(500_000).nullable().optional(),
  price1YearDzd: z.number().int().min(0).max(500_000).nullable().optional(),
  cascadeToChildren: z.boolean().optional(),
});

function childKeyPrefixForParent(configKey: string): string | null {
  if (configKey === "annales-national") return "annales-fac-";
  if (configKey === "residanat-national") return "residanat-fac-";
  if (/^externat-y[1-6]$/.test(configKey)) return `${configKey}:fac-`;
  return null;
}

const upsertPackConfigBodySchema = upsertPackConfigSchema.extend({
  configKey: packConfigKeyParamSchema.shape.configKey,
});

const bulkUpsertPackConfigSchema = z.object({
  items: z.array(upsertPackConfigBodySchema).min(1).max(100),
});

function decodeConfigKeyParam(req: Request, _res: Response, next: NextFunction) {
  if (typeof req.params.configKey === "string") {
    try {
      req.params.configKey = decodeURIComponent(req.params.configKey);
    } catch {
      // Leave malformed percent-encoding intact so Zod validation returns 400.
    }
  }
  next();
}

const ADMIN_EXTERNAT_YEARS = [
  { yearNumber: 1, yearLabel: "Year 1", frLabel: "1ère année" },
  { yearNumber: 2, yearLabel: "Year 2", frLabel: "2ème année" },
  { yearNumber: 3, yearLabel: "Year 3", frLabel: "3ème année" },
  { yearNumber: 4, yearLabel: "Year 4", frLabel: "4ème année" },
  { yearNumber: 5, yearLabel: "Year 5", frLabel: "5ème année" },
  { yearNumber: 6, yearLabel: "Year 6", frLabel: "6ème année" },
] as const;

async function listAdminPacks(_req: Request, res: Response, next: NextFunction) {
  try {
    const faculties = await prisma.faculty.findMany({
      where: { rolloutStatus: { in: ["beta", "live"] }, slug: { startsWith: "fac-" } },
      select: { id: true, slug: true, name: true },
      orderBy: { name: "asc" },
    });
    const configRows = await prisma.packConfig.findMany();
    const configByKey = new Map(configRows.map((c) => [c.configKey, c]));
    const pricingSettings = await loadPricingSettings(prisma);

    // Single SQL pass to compute question counts for every configurable pack.
    const excludedCategories = [...EXCLUDED_RESIDANAT_EXTERNAT_MODULES];
    const facSlugs = faculties.map((f) => f.slug);
    const facSittings = faculties.map(
      (f) => SLUG_TO_SITTING_FACULTY[f.slug] ?? facultyShortName(f.name)
    );

    const countRows = await prisma.$queryRaw<
      Array<{ bucket: string; k1: string | null; k2: string | null; total: number }>
    >(Prisma.sql`
      WITH base AS MATERIALIZED (
        SELECT
          y.label AS year_label,
          f.slug AS faculty_slug,
          q.sitting_label,
          q.pack_faculties,
          q.category,
          q.exam_year
        FROM questions q
        INNER JOIN units u ON u.id = q.unit_id
        INNER JOIN modules m ON m.id = u.module_id
        INNER JOIN years y ON y.id = m.year_id
        INNER JOIN faculties f ON f.id = y.faculty_id
        WHERE q.status = 'approved'
          AND f.rollout_status IN ('beta', 'live')
          AND q.university_id IS NULL
      )
      SELECT 'annales_nat'::text AS bucket, NULL::text AS k1, NULL::text AS k2, COUNT(*)::int AS total
      FROM base WHERE year_label = 'Résidanat' AND exam_year IS NOT NULL

      UNION ALL

      SELECT 'annales_fac'::text AS bucket, faculty_slug AS k1, NULL::text AS k2, COUNT(*)::int AS total
      FROM base WHERE year_label = 'Résidanat' AND exam_year IS NOT NULL AND faculty_slug <> 'medicine'
      GROUP BY faculty_slug

      UNION ALL

      SELECT 'ext_year'::text AS bucket, year_label AS k1, NULL::text AS k2, COUNT(*)::int AS total
      FROM base WHERE year_label <> 'Résidanat'
      GROUP BY year_label

      UNION ALL

      SELECT 'ext_year_sitting'::text AS bucket, year_label AS k1, sitting_label AS k2, COUNT(*)::int AS total
      FROM base WHERE year_label <> 'Résidanat' AND sitting_label IS NOT NULL
      GROUP BY year_label, sitting_label

      UNION ALL

      SELECT 'res_nat'::text AS bucket, NULL::text AS k1, NULL::text AS k2, COUNT(*)::int AS total
      FROM base
      WHERE year_label = 'Résidanat'
         OR (year_label <> 'Résidanat' AND COALESCE(btrim(category), '') <> ALL(${excludedCategories}::text[]))

      UNION ALL

      SELECT 'res_fac'::text AS bucket, fac.faculty_slug AS k1, NULL::text AS k2, COUNT(*)::int AS total
      FROM unnest(${facSlugs}::text[], ${facSittings}::text[]) AS fac(faculty_slug, sitting_fac)
      INNER JOIN base b ON (
        (b.year_label = 'Résidanat' AND b.faculty_slug = fac.faculty_slug)
        OR (
          b.year_label <> 'Résidanat'
          AND COALESCE(btrim(b.category), '') <> ALL(${excludedCategories}::text[])
          AND (b.sitting_label = fac.sitting_fac OR b.sitting_label LIKE fac.sitting_fac || ' %' OR fac.sitting_fac = ANY(b.pack_faculties))
        )
      )
      GROUP BY fac.faculty_slug
    `);

    const countByKey = new Map<string, number>();
    for (const r of countRows) {
      if (r.bucket === "annales_nat") {
        countByKey.set("annales-national", r.total);
      } else if (r.bucket === "annales_fac" && r.k1) {
        countByKey.set(`annales-${r.k1}`, r.total);
      } else if (r.bucket === "ext_year" && r.k1) {
        const yDef = ADMIN_EXTERNAT_YEARS.find((y) => y.yearLabel === r.k1);
        if (yDef) countByKey.set(`externat-y${yDef.yearNumber}`, r.total);
      } else if (r.bucket === "ext_year_sitting" && r.k1 && r.k2) {
        const yDef = ADMIN_EXTERNAT_YEARS.find((y) => y.yearLabel === r.k1);
        const sittingFac = extractSittingFacultyFromLabel(r.k2);
        const slug = sittingFac ? SITTING_FACULTY_TO_SLUG[sittingFac] : null;
        if (yDef && slug) {
          const key = `externat-y${yDef.yearNumber}:${slug}`;
          countByKey.set(key, (countByKey.get(key) ?? 0) + r.total);
        }
      } else if (r.bucket === "res_nat") {
        countByKey.set("residanat-national", r.total);
      } else if (r.bucket === "res_fac" && r.k1) {
        countByKey.set(`residanat-${r.k1}`, r.total);
      }
    }

    const configsMap = new Map<string, PackConfigRow>();
    for (const c of configRows) {
      const mode: PackAccessMode =
        c.accessMode === "free" || c.accessMode === "premium" || c.accessMode === "hidden"
          ? c.accessMode
          : defaultAccessModeForPackKey(c.configKey);
      configsMap.set(c.configKey, {
        configKey: c.configKey,
        accessMode: mode,
        price1MonthDzd: c.price1MonthDzd ?? null,
        price3MonthsDzd: c.price3MonthsDzd ?? null,
        price1YearDzd: c.price1YearDzd ?? null,
      });
    }

    const buildRow = (opts: {
      configKey: string;
      group: "annales" | "externat" | "residanat";
      label: string;
      facultySlug?: string | null;
      facultyName?: string | null;
      yearNumber?: number | null;
      isFacultyOverride?: boolean;
      parentKey?: string | null;
      groupSummary?: ParentGroupSummary | null;
    }) => {
      const stored = configByKey.get(opts.configKey);
      const defaultMode = defaultAccessModeForPackKey(opts.configKey);
      const parentKey =
        opts.parentKey !== undefined
          ? opts.parentKey
          : opts.configKey.startsWith("annales-fac-")
            ? "annales-national"
            : opts.configKey.startsWith("residanat-fac-")
              ? "residanat-national"
              : opts.configKey.startsWith("externat-") && opts.configKey.includes(":")
                ? opts.configKey.slice(0, opts.configKey.indexOf(":"))
                : null;
      const resolved = resolvePackConfig(configsMap, opts.configKey);
      const inheritedFrom = !stored && parentKey ? parentKey : null;
      const defaults = defaultPricesForPackSlug(opts.configKey);
      return {
        configKey: opts.configKey,
        group: opts.group,
        label: opts.label,
        facultySlug: opts.facultySlug ?? null,
        facultyName: opts.facultyName ?? null,
        yearNumber: opts.yearNumber ?? null,
        isFacultyOverride: Boolean(opts.isFacultyOverride),
        parentKey,
        isParent: parentKey === null,
        groupSummary: opts.groupSummary ?? null,
        defaultAccessMode: defaultMode,
        accessMode: resolved.accessMode,
        inheritedFrom,
        price1MonthDzd: resolved.price1MonthDzd,
        price3MonthsDzd: resolved.price3MonthsDzd,
        price1YearDzd: resolved.price1YearDzd,
        defaultPrice1MonthDzd: defaults["1m"],
        defaultPrice3MonthsDzd: defaults["3m"],
        defaultPrice1YearDzd: defaults["1y"],
        isCustomized: Boolean(stored),
        questionCount: countByKey.get(opts.configKey) ?? 0,
        updatedAt: stored?.updatedAt.toISOString() ?? null,
      };
    };

    const packs = [];

    // 1. Annales Officielles (National parent + per faculty children)
    const annalesChildModes = faculties.map(
      (f) => resolvePackConfig(configsMap, `annales-${f.slug}`).accessMode
    );
    packs.push(
      buildRow({
        configKey: "annales-national",
        group: "annales",
        label: "Annales Officielles — National",
        parentKey: null,
        groupSummary: summarizeParentGroupModes(annalesChildModes),
      })
    );
    for (const fac of faculties) {
      packs.push(
        buildRow({
          configKey: `annales-${fac.slug}`,
          group: "annales",
          label: `Annales Officielles — ${facultyShortName(fac.name)}`,
          facultySlug: fac.slug,
          facultyName: fac.name,
          parentKey: "annales-national",
        })
      );
    }

    // 2. Externat Y1–Y6 (Year parent + per-faculty children)
    for (const yr of ADMIN_EXTERNAT_YEARS) {
      const parentKey = `externat-y${yr.yearNumber}`;
      const extChildModes = faculties.map(
        (f) => resolvePackConfig(configsMap, parentKey, f.slug).accessMode
      );
      packs.push(
        buildRow({
          configKey: parentKey,
          group: "externat",
          label: `Externat ${yr.frLabel} (Toutes facultés)`,
          yearNumber: yr.yearNumber,
          parentKey: null,
          groupSummary: summarizeParentGroupModes(extChildModes),
        })
      );
      for (const fac of faculties) {
        packs.push(
          buildRow({
            configKey: `${parentKey}:${fac.slug}`,
            group: "externat",
            label: `Externat ${yr.frLabel} — ${facultyShortName(fac.name)}`,
            facultySlug: fac.slug,
            facultyName: fac.name,
            yearNumber: yr.yearNumber,
            isFacultyOverride: true,
            parentKey,
          })
        );
      }
    }

    // 3. Résidanat (National parent + per faculty children)
    const resChildModes = faculties.map(
      (f) => resolvePackConfig(configsMap, `residanat-${f.slug}`).accessMode
    );
    packs.push(
      buildRow({
        configKey: "residanat-national",
        group: "residanat",
        label: "Résidanat — Défaut (par faculté)",
        parentKey: null,
        groupSummary: summarizeParentGroupModes(resChildModes),
      })
    );
    for (const fac of faculties) {
      packs.push(
        buildRow({
          configKey: `residanat-${fac.slug}`,
          group: "residanat",
          label: `Résidanat — ${facultyShortName(fac.name)}`,
          facultySlug: fac.slug,
          facultyName: fac.name,
          parentKey: "residanat-national",
        })
      );
    }

    res.status(200).json({ defaultPrices: DEFAULT_PACK_PRICES_DZD, pricingSettings, packs });
  } catch (err) {
    next(err);
  }
}

async function upsertAdminPackConfig(req: Request, res: Response, next: NextFunction) {
  try {
    const body = req.body as z.infer<typeof upsertPackConfigSchema> & { configKey?: string };
    const configKey = (req.params as { configKey?: string }).configKey ?? body.configKey;
    if (!configKey) {
      throw new ApiError(400, "VALIDATION_ERROR", "configKey: Required");
    }
    const childPrefix =
      body.cascadeToChildren === true ? childKeyPrefixForParent(configKey) : null;
    const row = await prisma.$transaction(async (tx) => {
      const upserted = await tx.packConfig.upsert({
        where: { configKey },
        create: {
          configKey,
          accessMode: body.accessMode,
          price1MonthDzd: body.price1MonthDzd ?? null,
          price3MonthsDzd: body.price3MonthsDzd ?? null,
          price1YearDzd: body.price1YearDzd ?? null,
          updatedBy: req.auth!.userId,
        },
        update: {
          accessMode: body.accessMode,
          ...(body.price1MonthDzd !== undefined ? { price1MonthDzd: body.price1MonthDzd } : {}),
          ...(body.price3MonthsDzd !== undefined ? { price3MonthsDzd: body.price3MonthsDzd } : {}),
          ...(body.price1YearDzd !== undefined ? { price1YearDzd: body.price1YearDzd } : {}),
          updatedBy: req.auth!.userId,
        },
      });
      if (childPrefix) {
        await tx.packConfig.updateMany({
          where: { configKey: { startsWith: childPrefix } },
          data: { accessMode: body.accessMode, updatedBy: req.auth!.userId },
        });
      }
      return upserted;
    });
    invalidatePackConfigCache();
    invalidatePublicStatsCache();
    invalidatePacksCaches();
    invalidateQuestionCountsCache();
    res.status(200).json({ packConfig: row });
  } catch (err) {
    next(err);
  }
}

async function bulkUpsertAdminPackConfigs(req: Request, res: Response, next: NextFunction) {
  try {
    const { items } = req.body as z.infer<typeof bulkUpsertPackConfigSchema>;
    // Deduplicate by configKey (last write wins) so a batch never upserts the same key twice.
    const byKey = new Map<string, z.infer<typeof upsertPackConfigBodySchema>>();
    for (const item of items) {
      byKey.set(item.configKey, item);
    }
    const deduped = Array.from(byKey.values());
    const explicitKeys = Array.from(byKey.keys());
    const userId = req.auth!.userId;

    const rows = await prisma.$transaction(async (tx) => {
      const saved = [];
      for (const item of deduped) {
        const upserted = await tx.packConfig.upsert({
          where: { configKey: item.configKey },
          create: {
            configKey: item.configKey,
            accessMode: item.accessMode,
            price1MonthDzd: item.price1MonthDzd ?? null,
            price3MonthsDzd: item.price3MonthsDzd ?? null,
            price1YearDzd: item.price1YearDzd ?? null,
            updatedBy: userId,
          },
          update: {
            accessMode: item.accessMode,
            ...(item.price1MonthDzd !== undefined ? { price1MonthDzd: item.price1MonthDzd } : {}),
            ...(item.price3MonthsDzd !== undefined ? { price3MonthsDzd: item.price3MonthsDzd } : {}),
            ...(item.price1YearDzd !== undefined ? { price1YearDzd: item.price1YearDzd } : {}),
            updatedBy: userId,
          },
        });
        saved.push(upserted);

        if (item.cascadeToChildren === true) {
          const childPrefix = childKeyPrefixForParent(item.configKey);
          if (childPrefix) {
            await tx.packConfig.updateMany({
              where: {
                configKey: { startsWith: childPrefix, notIn: explicitKeys },
              },
              data: { accessMode: item.accessMode, updatedBy: userId },
            });
          }
        }
      }
      return saved;
    });

    invalidatePackConfigCache();
    invalidatePublicStatsCache();
    invalidatePacksCaches();
    invalidateQuestionCountsCache();
    res.status(200).json({ updatedCount: rows.length, packConfigs: rows });
  } catch (err) {
    next(err);
  }
}

async function deleteAdminPackConfig(req: Request, res: Response, next: NextFunction) {
  try {
    let configKey = (req.params as { configKey?: string }).configKey;
    if (!configKey) {
      const rawKey =
        (req.body as { configKey?: unknown } | undefined)?.configKey ??
        (typeof req.query.configKey === "string" ? req.query.configKey : undefined);
      const parsed = packConfigKeyParamSchema.shape.configKey.safeParse(rawKey);
      if (!parsed.success) {
        const msg = parsed.error.issues.map((i) => `configKey: ${i.message}`).join("; ");
        throw new ApiError(400, "VALIDATION_ERROR", msg);
      }
      configKey = parsed.data;
    }
    const result = await prisma.packConfig.deleteMany({ where: { configKey } });
    invalidatePackConfigCache();
    invalidatePublicStatsCache();
    invalidatePacksCaches();
    invalidateQuestionCountsCache();
    res.status(200).json({ deleted: result.count > 0, configKey });
  } catch (err) {
    next(err);
  }
}

router.get("/packs", requireAdmin, listAdminPacks);
router.put(
  "/packs/bulk",
  requireAdmin,
  validateBody(bulkUpsertPackConfigSchema),
  bulkUpsertAdminPackConfigs
);
router.put(
  "/packs",
  requireAdmin,
  validateBody(upsertPackConfigBodySchema),
  upsertAdminPackConfig
);
router.delete(
  "/packs",
  requireAdmin,
  deleteAdminPackConfig
);
router.put(
  "/packs/:configKey",
  requireAdmin,
  decodeConfigKeyParam,
  validateParams(packConfigKeyParamSchema),
  validateBody(upsertPackConfigSchema),
  upsertAdminPackConfig
);
router.delete(
  "/packs/:configKey",
  requireAdmin,
  decodeConfigKeyParam,
  validateParams(packConfigKeyParamSchema),
  deleteAdminPackConfig
);

// ---------------------------------------------------------------------------
// Admin Global Pricing Settings (/api/admin/pricing-settings)
// Controls Group Discount (enabled, minSize, discountPercent) & Student Referral.
// ---------------------------------------------------------------------------

const updatePricingSettingsSchema = z.object({
  groupEnabled: z.boolean().optional(),
  groupMinSize: z.number().int().min(2).max(50).optional(),
  groupDiscountPercent: z.number().int().min(1).max(90).optional(),
  referralEnabled: z.boolean().optional(),
  referralDiscountPercent: z.number().int().min(1).max(90).optional(),
  referralRewardDays: z.number().int().min(0).max(365).optional(),
  referralRewardAiCredits: z.number().int().min(0).max(1000).optional(),
});

async function getAdminPricingSettings(_req: Request, res: Response, next: NextFunction) {
  try {
    const settings = await loadPricingSettings(prisma);
    res.status(200).json({ settings });
  } catch (err) {
    next(err);
  }
}

async function updateAdminPricingSettings(req: Request, res: Response, next: NextFunction) {
  try {
    const body = req.body as z.infer<typeof updatePricingSettingsSchema>;
    const row = await prisma.pricingSettings.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        groupEnabled: body.groupEnabled ?? true,
        groupMinSize: body.groupMinSize ?? 4,
        groupDiscountPercent: body.groupDiscountPercent ?? 20,
        referralEnabled: body.referralEnabled ?? true,
        referralDiscountPercent: body.referralDiscountPercent ?? 10,
        referralRewardDays: body.referralRewardDays ?? 15,
        referralRewardAiCredits: body.referralRewardAiCredits ?? 20,
        updatedBy: req.auth!.userId,
      },
      update: {
        ...(body.groupEnabled !== undefined ? { groupEnabled: body.groupEnabled } : {}),
        ...(body.groupMinSize !== undefined ? { groupMinSize: body.groupMinSize } : {}),
        ...(body.groupDiscountPercent !== undefined ? { groupDiscountPercent: body.groupDiscountPercent } : {}),
        ...(body.referralEnabled !== undefined ? { referralEnabled: body.referralEnabled } : {}),
        ...(body.referralDiscountPercent !== undefined ? { referralDiscountPercent: body.referralDiscountPercent } : {}),
        ...(body.referralRewardDays !== undefined ? { referralRewardDays: body.referralRewardDays } : {}),
        ...(body.referralRewardAiCredits !== undefined ? { referralRewardAiCredits: body.referralRewardAiCredits } : {}),
        updatedBy: req.auth!.userId,
      },
    });
    invalidatePricingSettingsCache();
    invalidatePublicStatsCache();
    invalidatePacksCaches();
    res.status(200).json({ settings: row });
  } catch (err) {
    next(err);
  }
}

router.get("/pricing-settings", requireAdmin, getAdminPricingSettings);
router.put(
  "/pricing-settings",
  requireAdmin,
  validateBody(updatePricingSettingsSchema),
  updateAdminPricingSettings
);

// ---------------------------------------------------------------------------
// Admin Unified Promo Codes CRUD (/api/admin/promos)
// Supports percent & fixed_dzd checkout discounts with maxUses, onePerUser,
// allowedPackSlugs, allowedDurations, and isActive toggle.
// ---------------------------------------------------------------------------

const createCheckoutPromoSchema = z.object({
  code: z.string().trim().min(2).max(40),
  type: z.enum(["percent", "fixed_dzd"]),
  value: z.number().int().min(1).max(500_000),
  isActive: z.boolean().optional().default(true),
  expiresAt: z.string().datetime().nullable().optional(),
  maxUses: z.number().int().min(1).max(1_000_000).nullable().optional(),
  onePerUser: z.boolean().optional().default(true),
  allowedPackSlugs: z.array(z.string().trim().min(1).max(80)).nullable().optional(),
  allowedDurations: z.array(z.enum(["1m", "3m", "1y"])).nullable().optional(),
});

const updateCheckoutPromoSchema = createCheckoutPromoSchema.omit({ code: true }).partial();

async function listCheckoutPromos(_req: Request, res: Response, next: NextFunction) {
  try {
    const rows = await prisma.promoCode.findMany({
      where: { type: { in: ["percent", "fixed_dzd"] } },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({
      promos: rows.map((p) => ({
        id: p.id,
        code: p.code,
        type: p.type,
        value: p.discountValue ?? 0,
        isActive: p.isActive,
        expiresAt: p.expiresAt,
        maxUses: p.maxUses,
        usedCount: p.usedCount,
        onePerUser: p.onePerUser,
        allowedPackSlugs: Array.isArray(p.allowedPackSlugs) ? p.allowedPackSlugs : null,
        allowedDurations: Array.isArray(p.allowedDurations) ? p.allowedDurations : null,
        createdAt: p.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
}

async function createCheckoutPromo(req: Request, res: Response, next: NextFunction) {
  try {
    const body = req.body as z.infer<typeof createCheckoutPromoSchema>;
    if (body.type === "percent" && body.value > 100) {
      throw new ApiError(400, "INVALID_PERCENT", "Le pourcentage de réduction doit être entre 1 et 100.");
    }
    const normalized = body.code.trim().toUpperCase();
    const existing = await prisma.promoCode.findUnique({ where: { code: normalized } });
    if (existing) {
      throw new ApiError(409, "PROMO_CODE_ALREADY_EXISTS", "Un code promo avec ce nom existe déjà.");
    }
    const created = await prisma.promoCode.create({
      data: {
        code: normalized,
        type: body.type,
        discountValue: body.value,
        value: { [body.type]: body.value },
        isActive: body.isActive,
        expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
        maxUses: body.maxUses ?? null,
        onePerUser: body.onePerUser,
        maxUsesPerAccount: body.onePerUser ? 1 : 999,
        allowedPackSlugs:
          body.allowedPackSlugs && body.allowedPackSlugs.length > 0
            ? body.allowedPackSlugs
            : Prisma.JsonNull,
        allowedDurations:
          body.allowedDurations && body.allowedDurations.length > 0
            ? body.allowedDurations
            : Prisma.JsonNull,
      },
    });
    res.status(201).json({
      promo: {
        id: created.id,
        code: created.code,
        type: created.type,
        value: created.discountValue ?? 0,
        isActive: created.isActive,
        expiresAt: created.expiresAt,
        maxUses: created.maxUses,
        usedCount: created.usedCount,
        onePerUser: created.onePerUser,
        allowedPackSlugs: Array.isArray(created.allowedPackSlugs) ? created.allowedPackSlugs : null,
        allowedDurations: Array.isArray(created.allowedDurations) ? created.allowedDurations : null,
        createdAt: created.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
}

async function updateCheckoutPromo(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const body = req.body as z.infer<typeof updateCheckoutPromoSchema>;
    const existing = await prisma.promoCode.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "PROMO_CODE_NOT_FOUND", "Code promo introuvable.");
    }
    const effectiveType = body.type ?? existing.type;
    if (effectiveType === "percent" && body.value !== undefined && body.value > 100) {
      throw new ApiError(400, "INVALID_PERCENT", "Le pourcentage de réduction doit être entre 1 et 100.");
    }
    const updated = await prisma.promoCode.update({
      where: { id },
      data: {
        ...(body.type !== undefined ? { type: body.type } : {}),
        ...(body.value !== undefined ? { discountValue: body.value, value: { [effectiveType]: body.value } } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt ? new Date(body.expiresAt) : null } : {}),
        ...(body.maxUses !== undefined ? { maxUses: body.maxUses } : {}),
        ...(body.onePerUser !== undefined ? { onePerUser: body.onePerUser, maxUsesPerAccount: body.onePerUser ? 1 : 999 } : {}),
        ...(body.allowedPackSlugs !== undefined
          ? {
              allowedPackSlugs:
                body.allowedPackSlugs && body.allowedPackSlugs.length > 0
                  ? body.allowedPackSlugs
                  : Prisma.JsonNull,
            }
          : {}),
        ...(body.allowedDurations !== undefined
          ? {
              allowedDurations:
                body.allowedDurations && body.allowedDurations.length > 0
                  ? body.allowedDurations
                  : Prisma.JsonNull,
            }
          : {}),
      },
    });
    res.status(200).json({
      promo: {
        id: updated.id,
        code: updated.code,
        type: updated.type,
        value: updated.discountValue ?? 0,
        isActive: updated.isActive,
        expiresAt: updated.expiresAt,
        maxUses: updated.maxUses,
        usedCount: updated.usedCount,
        onePerUser: updated.onePerUser,
        allowedPackSlugs: Array.isArray(updated.allowedPackSlugs) ? updated.allowedPackSlugs : null,
        allowedDurations: Array.isArray(updated.allowedDurations) ? updated.allowedDurations : null,
        createdAt: updated.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
}

async function deleteCheckoutPromo(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const existing = await prisma.promoCode.findUnique({ where: { id }, select: { id: true } });
    if (!existing) {
      throw new ApiError(404, "PROMO_CODE_NOT_FOUND", "Code promo introuvable.");
    }
    const orderCount = await prisma.packOrder.count({ where: { promoCodeId: id } });
    const redemptionCount = await prisma.promoCodeRedemption.count({ where: { promoCodeId: id } });
    if (orderCount > 0 || redemptionCount > 0) {
      throw new ApiError(
        409,
        "PROMO_CODE_IN_USE",
        "Ce code promo a déjà été utilisé dans des commandes ; désactivez-le plutôt que de le supprimer."
      );
    }
    await prisma.promoCode.delete({ where: { id } });
    res.status(200).json({ deleted: true, id });
  } catch (err) {
    next(err);
  }
}

router.get("/promos", requireAdmin, listCheckoutPromos);
router.post("/promos", requireAdmin, validateBody(createCheckoutPromoSchema), createCheckoutPromo);
router.patch("/promos/:id", requireAdmin, validateParams(uuidParam("id")), validateBody(updateCheckoutPromoSchema), updateCheckoutPromo);
router.delete("/promos/:id", requireAdmin, validateParams(uuidParam("id")), deleteCheckoutPromo);

// ---------------------------------------------------------------------------
// Admin Pack Orders Approval (/api/admin/orders)
// Atomic approval grants strict-locked Subscription for buyer OR ALL 4+ group
// members, increments PromoCode.usedCount, and rewards referrer once.
// ---------------------------------------------------------------------------

const listAdminOrdersQuerySchema = z.object({
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  method: z
    .enum(["all", "slickpay", "baridimob", "ccp", "edahabia_cib", "activation_code", "promo_100"])
    .optional(),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const ABANDONED_ONLINE_ORDER_MINUTES = 30;

export function buildAdminOrdersWhere(
  params: {
    status?: "pending" | "approved" | "rejected";
    method?: "all" | "slickpay" | "baridimob" | "ccp" | "edahabia_cib" | "activation_code" | "promo_100";
    q?: string;
  },
  now: Date = new Date()
): Prisma.PackOrderWhereInput {
  const clauses: Prisma.PackOrderWhereInput[] = [];
  const searchTerm = params.q?.trim() ?? "";

  if (params.status) {
    clauses.push({ status: params.status });
  }

  if (params.method && params.method !== "all") {
    clauses.push({ paymentMethod: params.method });
  }

  // Exclude abandoned unpaid online checkout attempts (>30 min old) from the default
  // pending queue when not explicitly searching, so manual BaridiMob/CCP receipts
  // waiting for admin approval never get buried.
  if (
    params.status === "pending" &&
    searchTerm.length === 0 &&
    (!params.method || params.method === "all")
  ) {
    const cutoff = new Date(now.getTime() - ABANDONED_ONLINE_ORDER_MINUTES * 60 * 1000);
    clauses.push({
      NOT: {
        status: "pending",
        paymentMethod: { in: ["slickpay", "edahabia_cib"] },
        createdAt: { lt: cutoff },
      },
    });
  }

  if (searchTerm.length > 0) {
    clauses.push({
      OR: [
        { orderRef: { contains: searchTerm, mode: "insensitive" } },
        { providerCheckoutId: { contains: searchTerm, mode: "insensitive" } },
        { packSlug: { contains: searchTerm, mode: "insensitive" } },
        { user: { fullName: { contains: searchTerm, mode: "insensitive" } } },
        { user: { email: { contains: searchTerm, mode: "insensitive" } } },
      ],
    });
  }

  if (clauses.length === 0) return {};
  if (clauses.length === 1) return clauses[0];
  return { AND: clauses };
}

async function listAdminOrders(req: Request, res: Response, next: NextFunction) {
  try {
    const { status, method, q, page, limit } = req.query as unknown as z.infer<
      typeof listAdminOrdersQuerySchema
    >;
    const where = buildAdminOrdersWhere({ status, method, q });
    const total = await prisma.packOrder.count({ where });
    const approvedSumAgg = await prisma.packOrder.aggregate({
      where: { AND: [where, { status: "approved" }] },
      _sum: { finalPriceDzd: true },
    });
    const rows = await prisma.packOrder.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        user: { select: { id: true, email: true, fullName: true, phone: true } },
        faculty: { select: { id: true, name: true, slug: true } },
        year: { select: { id: true, label: true } },
        promoCode: { select: { id: true, code: true } },
        referralUser: { select: { id: true, email: true, fullName: true, referralCode: true } },
        decider: { select: { fullName: true } },
      },
    });
    res.status(200).json({
      orders: rows.map((o) => ({
        id: o.id,
        orderRef: o.orderRef,
        userId: o.userId,
        userName: o.user.fullName,
        userEmail: o.user.email,
        userPhone: o.user.phone ?? null,
        packSlug: o.packSlug,
        facultyName: o.faculty?.name ?? null,
        facultySlug: o.faculty?.slug ?? null,
        yearLabel: o.year?.label ?? null,
        duration: o.duration,
        paymentMethod: o.paymentMethod,
        providerCheckoutId: o.providerCheckoutId ?? null,
        originalPriceDzd: o.originalPriceDzd,
        discountDzd: o.discountDzd,
        finalPriceDzd: o.finalPriceDzd,
        discountReason: o.discountReason,
        promoCode: o.promoCode?.code ?? null,
        referralCode: o.referralUser?.referralCode ?? null,
        referrerName: o.referralUser?.fullName ?? o.referralUser?.email ?? null,
        referralRewardedAt: o.referralRewardedAt,
        groupMemberIds: Array.isArray(o.groupMemberIds) ? o.groupMemberIds : null,
        groupMemberEmails: Array.isArray(o.groupMemberEmails) ? o.groupMemberEmails : null,
        hasReceipt: Boolean(o.receiptUrl),
        receiptUrl: o.receiptUrl,
        status: o.status,
        decisionNote: o.decisionNote,
        decidedBy: o.decider?.fullName ?? null,
        createdAt: o.createdAt,
        approvedAt: o.approvedAt,
        rejectedAt: o.rejectedAt,
      })),
      summary: {
        totalMatchingOrders: total,
        totalApprovedDzd: approvedSumAgg._sum.finalPriceDzd ?? 0,
      },
      pagination: { page, limit, total },
    });
  } catch (err) {
    next(err);
  }
}

async function getAdminOrderReceipt(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const row = await prisma.packOrder.findUnique({ where: { id }, select: { receiptUrl: true } });
    if (!row || !row.receiptUrl) {
      throw new ApiError(404, "RECEIPT_NOT_FOUND", "Aucun reçu n'est associé à cette commande.");
    }
    if (row.receiptUrl.startsWith("inline-receipt:")) {
      return res.status(200).json({ url: null, note: "Receipt stored in dev fallback mode." });
    }
    const url = await signedReceiptUrl(row.receiptUrl);
    if (!url) throw new ApiError(503, "RECEIPT_STORAGE_NOT_CONFIGURED", "Stockage des reçus indisponible.");
    res.status(200).json({ url });
  } catch (err) {
    next(err);
  }
}

const orderDecisionBodySchema = z.object({
  decisionNote: z.string().trim().max(500).nullable().optional(),
});

async function approveAdminOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as z.infer<typeof orderDecisionBodySchema>;
    const result = await approvePackOrder(prisma, {
      orderId: id,
      deciderId: req.auth!.userId,
      decisionNote: body.decisionNote ?? null,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function rejectAdminOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as z.infer<typeof orderDecisionBodySchema>;
    const existing = await prisma.packOrder.findUnique({ where: { id } });
    if (!existing) throw new ApiError(404, "ORDER_NOT_FOUND", "Commande introuvable.");
    if (existing.status !== "pending") {
      throw new ApiError(409, "ORDER_ALREADY_DECIDED", "Cette commande a déjà été traitée.");
    }
    const now = new Date();
    const flipped = await prisma.packOrder.updateMany({
      where: { id, status: "pending" },
      data: {
        status: "rejected",
        rejectedAt: now,
        decidedBy: req.auth!.userId,
        decisionNote: body.decisionNote ?? null,
      },
    });
    if (flipped.count !== 1) {
      throw new ApiError(409, "ORDER_ALREADY_DECIDED", "Cette commande a déjà été traitée.");
    }
    await createNotificationBestEffort({
      userId: existing.userId,
      category: "prix",
      title: "Commande non validée",
      body: body.decisionNote
        ? `Votre commande ${existing.orderRef} n'a pas été validée. Motif : ${body.decisionNote}`
        : `Votre commande ${existing.orderRef} n'a pas été validée. Veuillez vérifier votre justificatif ou contacter le support.`,
    });
    const updated = await prisma.packOrder.findUnique({ where: { id } });
    res.status(200).json({ order: updated });
  } catch (err) {
    next(err);
  }
}

async function revokeAdminOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as z.infer<typeof orderDecisionBodySchema>;
    const result = await revokePackOrder(
      prisma,
      {
        orderId: id,
        deciderId: req.auth!.userId,
        decisionNote: body.decisionNote ?? null,
      },
      {
        onUsersRevoked: async (userIds) => {
          invalidatePacksCaches();
          for (const uid of userIds) {
            invalidateAccountState(uid);
            const aiCredits = await resolveAiCreditAllowances(prisma, uid);
            await ensureAiCreditBalance(prisma, uid, aiCredits);
          }
        },
      }
    );
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

router.get("/orders", requireAdmin, validateQuery(listAdminOrdersQuerySchema), listAdminOrders);
router.get("/orders/:id/receipt", requireAdmin, validateParams(uuidParam("id")), getAdminOrderReceipt);
router.post("/orders/:id/approve", requireAdmin, validateParams(uuidParam("id")), validateBody(orderDecisionBodySchema), approveAdminOrder);
router.post("/orders/:id/reject", requireAdmin, validateParams(uuidParam("id")), validateBody(orderDecisionBodySchema), rejectAdminOrder);
router.post("/orders/:id/revoke", requireAdmin, validateParams(uuidParam("id")), validateBody(orderDecisionBodySchema), revokeAdminOrder);

export {
  bulkUpsertAdminPackConfigs,
  setFacultyRolloutStatus,
  updateAdminPricingSettings,
  upsertAdminPackConfig,
};
export default router;
