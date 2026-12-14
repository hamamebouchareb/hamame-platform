import { randomBytes } from "crypto";
import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { paginationQuery, uuidParam } from "../lib/common-schemas";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { limitWalletActions } from "../middleware/rateLimit";
import { ApiError } from "../lib/errors";
import { normalizeYearScope } from "../lib/pack-scope";
import { prisma } from "../lib/prisma";
import { createNotificationBestEffort } from "./notifications.routes";

// FR-65/BR-18 — activation codes: the MVP's manual-payment bridge. A Support
// Agent/Admin confirms payment off-platform, issues a single-use code scoped to
// exactly one faculty-year, and the student redeems it in-app.
//
// Premium access is granted through the SAME mechanism every other manual path
// uses (an active premium Subscription — what /api/subscriptions/me and the AI
// credit bootstrap read), never a parallel gating system. The faculty-year scope
// lives on the activation_codes row as the audit record (BR-18/NFR-10) alongside
// the Payment row created at redemption.
//
// Grant duration: the PRD fixes no per-code duration, so redemption grants a
// fixed 30-day premium period (one monthly billing period — the premium plan's
// billingPeriod). Change ACTIVATION_GRANT_DAYS here if pricing later needs it.

// Sequential awaits throughout — Supabase session pooler concurrency limit
// (see HAMAME_MASTER_HANDOFF.md Section 1).

const ACTIVATION_GRANT_DAYS = 30;

const router = Router();
router.use(requireAuth);

// Codes are stored uppercase (hex is case-insensitive anyway); redeeming with any
// casing works via the same normalization the admin issue path applies.
function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

function serializeDecimal(value: { toNumber: () => number } | null): number | null {
  return value === null ? null : value.toNumber();
}

// ---------------------------------------------------------------------------
// Student-facing redemption
// ---------------------------------------------------------------------------

const redeemSchema = z.object({ code: z.string().min(1) });

// POST /api/activation-codes/redeem — validate, claim, grant.
//
// Validation order (one specific error per case):
//   1. code exists                → 404 ACTIVATION_CODE_NOT_FOUND
//   2. status 'redeemed'          → 409 ACTIVATION_CODE_ALREADY_REDEEMED
//   3. expiresAt in the past      → 409 ACTIVATION_CODE_EXPIRED
//   4. status 'revoked'           → 409 ACTIVATION_CODE_REVOKED
//   5. no active premium plan     → 500 ACTIVATION_PLAN_MISSING (server misconfig)
//
// The claim is a conditional updateMany (`WHERE id = ... AND status = 'active'`)
// inside the grant transaction — two concurrent redemptions of the same code can
// only ever flip one row, and the loser's whole transaction (subscription +
// payment included) rolls back instead of double-granting. Same
// atomic-conditional-claim discipline as the AI-credit reserve (BR-6).
async function redeemActivationCode(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { code } = req.body as z.infer<typeof redeemSchema>;

    const activationCode = await prisma.activationCode.findUnique({
      where: { code: normalizeCode(code) },
      include: { faculty: { select: { name: true, slug: true } }, year: { select: { label: true } } },
    });
    if (!activationCode) {
      throw new ApiError(404, "ACTIVATION_CODE_NOT_FOUND", "No activation code exists with this code.");
    }
    if (activationCode.faculty.slug === "medicine" || normalizeYearScope(activationCode.year.label) === null) {
      throw new ApiError(
        400,
        "INVALID_YEAR_FOR_PREMIUM",
        "This activation code targets a faculty or year that cannot unlock a Premium pack."
      );
    }
    if (activationCode.status === "redeemed") {
      throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REDEEMED", "This code has already been redeemed.");
    }
    const now = new Date();
    if (activationCode.expiresAt && activationCode.expiresAt < now) {
      throw new ApiError(409, "ACTIVATION_CODE_EXPIRED", "This code has expired.");
    }
    if (activationCode.status === "revoked") {
      throw new ApiError(409, "ACTIVATION_CODE_REVOKED", "This code has been revoked.");
    }

    const premiumPlan = await prisma.plan.findFirst({ where: { name: "premium", isActive: true } });
    if (!premiumPlan) {
      throw new ApiError(500, "ACTIVATION_PLAN_MISSING", "No active premium plan is configured.");
    }

    const { subscription, payment } = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`subscription:${userId}`}))`;

      const profile = await tx.user.findUnique({ where: { id: userId }, select: { yearId: true } });
      const activeSubscription = await tx.subscription.findFirst({
        where: { userId, status: "active" },
        orderBy: { currentPeriodEnd: "desc" },
        include: { plan: { select: { priceDzd: true } } },
      });

      const runningPaid =
        activeSubscription !== null &&
        activeSubscription.plan.priceDzd !== null &&
        activeSubscription.plan.priceDzd.toNumber() > 0 &&
        activeSubscription.currentPeriodEnd > now;
      if (runningPaid) {
        const runningYearId = activeSubscription.yearId ?? profile?.yearId ?? null;
        if (runningYearId !== null && runningYearId !== activationCode.yearId) {
          throw new ApiError(409, "PREMIUM_OTHER_YEAR", "Your current Premium covers another year. Wait until it ends.", {
            yearId: runningYearId,
            currentPeriodEnd: activeSubscription.currentPeriodEnd.toISOString(),
          });
        }
      }

      // Atomic claim — must be the first write so a lost race aborts everything below.
      const claimed = await tx.activationCode.updateMany({
        where: { id: activationCode.id, status: "active" },
        data: { status: "redeemed", redeemedBy: userId, redeemedAt: now },
      });
      if (claimed.count !== 1) {
        throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REDEEMED", "This code has already been redeemed.");
      }

      // Extend from max(currentPeriodEnd, now) — same stacking rule as promo-code
      // redemption: a healthy future expiry extends from itself; a stale
      // still-'active' row still gets a full period instead of a negative one.
      // When the active row is NOT on the premium plan (e.g. a free-plan row),
      // switch it onto the premium plan as well — extending the date alone
      // would leave the user on the wrong plan with Premium never granted.
      let subscriptionResult;
      if (activeSubscription) {
        // A free-plan row's currentPeriodEnd is ~100 years out; only a running
        // Premium period is extended from.
        const base =
          activeSubscription.planId === premiumPlan.id && activeSubscription.currentPeriodEnd > now
            ? activeSubscription.currentPeriodEnd
            : now;
        subscriptionResult = await tx.subscription.update({
          where: { id: activeSubscription.id },
          data: {
            ...(activeSubscription.planId !== premiumPlan.id ? { planId: premiumPlan.id } : {}),
            currentPeriodEnd: addDays(base, ACTIVATION_GRANT_DAYS),
            facultyId: activationCode.facultyId,
            yearId: activationCode.yearId,
            autoRenew: false,
            cancelledAt: null,
          },
          include: { plan: true },
        });
      } else {
        subscriptionResult = await tx.subscription.create({
          data: {
            userId,
            planId: premiumPlan.id,
            status: "active",
            startedAt: now,
            currentPeriodEnd: addDays(now, ACTIVATION_GRANT_DAYS),
            autoRenew: false,
            cancelledAt: null,
            facultyId: activationCode.facultyId,
            yearId: activationCode.yearId,
          },
          include: { plan: true },
        });
      }

      // BR-18/NFR-10: the redemption is logged alongside the payment record it
      // corresponds to. The money moved off-platform, so the in-system record is a
      // zero-amount succeeded manual_assisted payment on the granted subscription.
      const createdPayment = await tx.payment.create({
        data: {
          subscriptionId: subscriptionResult.id,
          amountDzd: 0,
          method: "manual_assisted",
          status: "succeeded",
        },
      });

      await tx.activationCode.update({
        where: { id: activationCode.id },
        data: { paymentId: createdPayment.id },
      });

      return { subscription: subscriptionResult, payment: createdPayment };
      // Explicit budget (same P2034-under-latency class as submit/redeem).
    }, { maxWait: 10000, timeout: 20000 });

    // Billing notification for the redeemer (best-effort, never fails redemption).
    await createNotificationBestEffort({
      userId,
      category: "prix",
      title: "Premium activé",
      body: `Votre accès Premium est actif (${activationCode.faculty.name} — ${activationCode.year.label}).`,
    });

    res.status(200).json({
      message: "Activation code redeemed successfully. Premium access has been granted.",
      unlocked: { faculty: activationCode.faculty.name, year: activationCode.year.label },
      grantedDays: ACTIVATION_GRANT_DAYS,
      subscription: {
        ...subscription,
        plan: { ...subscription.plan, priceDzd: serializeDecimal(subscription.plan.priceDzd) },
      },
      payment: { id: payment.id, amountDzd: serializeDecimal(payment.amountDzd), method: payment.method },
    });
  } catch (err) {
    next(err);
  }
}

router.post("/redeem", limitWalletActions, validateBody(redeemSchema), redeemActivationCode);

// ---------------------------------------------------------------------------
// Support Agent / Admin — issue + list (mounted at /api/admin/activation-codes;
// see routes/index.ts for why this is its own router rather than part of
// admin.routes.ts, whose router-level gate is admin-only)
// ---------------------------------------------------------------------------

const adminActivationCodesRouter = Router();
adminActivationCodesRouter.use(requireAuth);
const requireSupportAgentOrAdmin = requireRole("support_agent", "admin", "super_admin");

const ISSUE_CODE_SCHEMA = z.object({
  facultyId: z.string().uuid(),
  yearId: z.string().uuid(),
  expiresAt: z.string().datetime().optional(),
});

// POST /api/admin/activation-codes — issue one code after manual payment
// confirmation. The code is opaque (crypto.randomBytes hex), stored uppercase,
// and can never be guessed/enumerated from issued ones.
async function issueActivationCode(req: Request, res: Response, next: NextFunction) {
  try {
    const issuerId = req.auth!.userId;
    const { facultyId, yearId, expiresAt } = req.body as z.infer<typeof ISSUE_CODE_SCHEMA>;

    const year = await prisma.year.findUnique({ where: { id: yearId }, select: { id: true, facultyId: true } });
    if (!year) {
      throw new ApiError(404, "YEAR_NOT_FOUND", "No year exists with this id.");
    }
    if (year.facultyId !== facultyId) {
      throw new ApiError(400, "YEAR_FACULTY_MISMATCH", "This year does not belong to the selected faculty.");
    }

    const code = `AC-${randomBytes(10).toString("hex").toUpperCase()}`;

    const activationCode = await prisma.activationCode.create({
      data: {
        code,
        facultyId,
        yearId,
        issuedBy: issuerId,
        status: "active",
        expiresAt: expiresAt ? new Date(expiresAt) : null,
      },
      include: { faculty: { select: { name: true } }, year: { select: { label: true } } },
    });

    res.status(201).json({
      activationCode: {
        id: activationCode.id,
        code: activationCode.code,
        status: activationCode.status,
        expiresAt: activationCode.expiresAt,
        faculty: activationCode.faculty.name,
        year: activationCode.year.label,
      },
    });
  } catch (err) {
    next(err);
  }
}

adminActivationCodesRouter.post(
  "/",
  requireSupportAgentOrAdmin,
  validateBody(ISSUE_CODE_SCHEMA),
  issueActivationCode
);

// GET /api/admin/activation-codes?status=&facultyId=&page=&limit= — issued codes
// with redemption/audit info (NFR-10).
const LIST_QUERY_SCHEMA = paginationQuery.extend({
  status: z.enum(["active", "redeemed", "expired", "revoked"]).optional(),
  facultyId: z.string().uuid().optional(),
});

async function listActivationCodes(req: Request, res: Response, next: NextFunction) {
  try {
    const { page, limit, status, facultyId } = req.query as unknown as z.infer<typeof LIST_QUERY_SCHEMA>;

    const where: Prisma.ActivationCodeWhereInput = {
      ...(status === "expired"
        ? { status: "active", expiresAt: { lt: new Date() } }
        : status
          ? { status }
          : {}),
      ...(facultyId ? { facultyId } : {}),
    };

    // Sequential, not Promise.all — pooler concurrency limit.
    const total = await prisma.activationCode.count({ where });
    const codes = await prisma.activationCode.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        faculty: { select: { name: true } },
        year: { select: { label: true } },
        issuer: { select: { fullName: true } },
        redeemer: { select: { fullName: true, email: true } },
        payment: { select: { id: true, method: true, status: true } },
      },
    });

    res.status(200).json({
      activationCodes: codes.map((code) => ({
        id: code.id,
        code: code.code,
        status: code.status,
        faculty: code.faculty.name,
        year: code.year.label,
        issuedBy: code.issuer.fullName,
        issuedAt: code.createdAt,
        expiresAt: code.expiresAt,
        redeemedBy: code.redeemer?.fullName ?? null,
        redeemedByEmail: code.redeemer?.email ?? null,
        redeemedAt: code.redeemedAt,
        payment: code.payment,
      })),
      pagination: { page, limit, total },
    });
  } catch (err) {
    next(err);
  }
}

adminActivationCodesRouter.get("/", requireSupportAgentOrAdmin, validateQuery(LIST_QUERY_SCHEMA), listActivationCodes);

// POST /api/admin/activation-codes/:id/revoke — kill an issued code (typos,
// duplicate issues). Transition `active` → `revoked` ONLY via a conditional
// updateMany (`WHERE id AND status = 'active'`, count-checked — same atomic
// discipline as the redeem claim above), so a concurrent redemption wins the
// race instead of silently revoking a just-claimed code. Never a delete: the
// audit row survives. No migration: `status` is a plain String column and
// `'revoked'` is already anticipated by the list filter and the redeem path.
async function revokeActivationCode(req: Request, res: Response, next: NextFunction) {
  try {
    const { id } = req.params;

    const existing = await prisma.activationCode.findUnique({
      where: { id },
      select: { id: true, status: true, expiresAt: true },
    });
    if (!existing) {
      throw new ApiError(404, "ACTIVATION_CODE_NOT_FOUND", "No activation code exists with this id.");
    }
    if (existing.status === "redeemed") {
      throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REDEEMED", "This code has already been redeemed.");
    }
    if (existing.status === "revoked") {
      throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REVOKED", "This code has already been revoked.");
    }
    if (existing.expiresAt && existing.expiresAt < new Date()) {
      throw new ApiError(409, "ACTIVATION_CODE_EXPIRED", "This code has expired.");
    }

    const revoked = await prisma.activationCode.updateMany({
      where: { id, status: "active" },
      data: { status: "revoked" },
    });
    if (revoked.count !== 1) {
      // Lost a race (redeemed between the checks above) — re-read and report
      // the now-true state rather than a stale one.
      const current = await prisma.activationCode.findUnique({ where: { id }, select: { status: true } });
      if (current?.status === "redeemed") {
        throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REDEEMED", "This code has already been redeemed.");
      }
      throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REVOKED", "This code has already been revoked.");
    }

    res.status(200).json({ activationCode: { id, status: "revoked" } });
  } catch (err) {
    next(err);
  }
}

adminActivationCodesRouter.post(
  "/:id/revoke",
  requireSupportAgentOrAdmin,
  validateParams(uuidParam("id")),
  revokeActivationCode
);

export { adminActivationCodesRouter };
export default router;
