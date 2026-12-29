import { randomBytes } from "crypto";
import { NextFunction, Request, Response, Router } from "express";
import { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { paginationQuery, uuidParam } from "../lib/common-schemas";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { limitWalletActions } from "../middleware/rateLimit";
import { ApiError } from "../lib/errors";
import { normalizeYearScope } from "../lib/pack-scope";
import { ACTIVATION_GRANT_DAYS, redeemActivationCodeGrantTx } from "../lib/pack-orders";
import { prisma } from "../lib/prisma";
import { createNotificationBestEffort } from "./notifications.routes";

// FR-65/BR-18 — activation codes: manual-payment bridge & bulk batch issuance.
// A Support Agent/Admin confirms payment off-platform, issues one or more
// single-use codes scoped to a faculty-year with custom duration, DZD amount,
// optional batch label/note/expiry, and the student redeems a code in-app.
//
// Sequential awaits throughout — Supabase session pooler concurrency limit
// (see HAMAME_MASTER_HANDOFF.md Section 1).

export function normalizeActivationCode(code: string): string {
  return code.replace(/\s+/g, "").toUpperCase();
}

export function computeEffectiveStatus(status: string, expiresAt: Date | null, now: Date): string {
  if (status === "active" && expiresAt && expiresAt < now) {
    return "expired";
  }
  return status;
}

function serializeDecimal(value: { toNumber: () => number } | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  return value.toNumber();
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const redeemSchema = z.object({ code: z.string().min(1) });

export const ISSUE_CODE_SCHEMA = z.object({
  facultyId: z.string().uuid(),
  yearId: z.string().uuid(),
  durationDays: z.coerce.number().int().min(1).max(730).default(ACTIVATION_GRANT_DAYS),
  quantity: z.coerce.number().int().min(1).max(100).default(1),
  amountDzd: z.coerce.number().min(0).max(500000).default(0),
  note: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  batchLabel: z
    .string()
    .trim()
    .max(80)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  expiresAt: z.string().datetime().optional(),
});

export const LIST_QUERY_SCHEMA = paginationQuery.extend({
  status: z.enum(["active", "redeemed", "expired", "revoked"]).optional(),
  facultyId: z.string().uuid().optional(),
  yearId: z.string().uuid().optional(),
  batchLabel: z.string().trim().max(80).optional(),
  search: z.string().trim().max(100).optional(),
});

export const REVOKE_BATCH_SCHEMA = z.object({
  batchLabel: z.string().trim().min(1).max(80),
});

// ---------------------------------------------------------------------------
// Handlers factory (enables unit testing with a mock PrismaClient)
// ---------------------------------------------------------------------------

export function createActivationCodeHandlers(
  db: PrismaClient = prisma,
  deps: { notify?: typeof createNotificationBestEffort } = {}
) {
  const notify = deps.notify ?? createNotificationBestEffort;

  // POST /api/activation-codes/redeem — validate, claim, grant.
  async function redeemActivationCode(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.auth!.userId;
      const { code } = req.body as z.infer<typeof redeemSchema>;
      const normalized = normalizeActivationCode(code);
      if (!normalized) {
        throw new ApiError(404, "ACTIVATION_CODE_NOT_FOUND", "Code d'activation introuvable.");
      }

      const activationCode = await db.activationCode.findUnique({
        where: { code: normalized },
        include: { faculty: { select: { name: true, slug: true } }, year: { select: { label: true } } },
      });
      if (!activationCode) {
        throw new ApiError(404, "ACTIVATION_CODE_NOT_FOUND", "Code d'activation introuvable.");
      }
      if (activationCode.faculty.slug === "medicine" || normalizeYearScope(activationCode.year.label) === null) {
        throw new ApiError(
          400,
          "INVALID_YEAR_FOR_PREMIUM",
          "Ce code d'activation cible une faculté ou une année non éligible au pack Premium."
        );
      }
      if (activationCode.status === "redeemed") {
        throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REDEEMED", "Ce code a déjà été utilisé.");
      }
      const now = new Date();
      if (activationCode.status === "expired" || (activationCode.expiresAt && activationCode.expiresAt < now)) {
        throw new ApiError(409, "ACTIVATION_CODE_EXPIRED", "Ce code a expiré.");
      }
      if (activationCode.status === "revoked") {
        throw new ApiError(409, "ACTIVATION_CODE_REVOKED", "Ce code a été révoqué.");
      }

      const premiumPlan = await db.plan.findFirst({ where: { name: "premium", isActive: true } });
      if (!premiumPlan) {
        throw new ApiError(500, "ACTIVATION_PLAN_MISSING", "Aucun plan Premium actif n'est configuré.");
      }

      const { subscription, payment, grantedDays } = await db.$transaction(
        (tx) =>
          redeemActivationCodeGrantTx(tx, {
            userId,
            activationCodeId: activationCode.id,
            facultyId: activationCode.facultyId,
            yearId: activationCode.yearId,
            premiumPlanId: premiumPlan.id,
            now,
            durationDays: activationCode.durationDays,
            amountDzd: activationCode.amountDzd,
          }),
        { maxWait: 10000, timeout: 20000 }
      );

      await notify({
        userId,
        category: "prix",
        title: "Premium activé",
        body: `Votre accès Premium (${activationCode.faculty.name} — ${activationCode.year.label}) est actif pour ${grantedDays} jours (jusqu'au ${subscription.currentPeriodEnd.toLocaleDateString("fr-FR")}).`,
      });

      res.status(200).json({
        message: "Activation code redeemed successfully. Premium access has been granted.",
        unlocked: { faculty: activationCode.faculty.name, year: activationCode.year.label },
        grantedDays,
        currentPeriodEnd: subscription.currentPeriodEnd,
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

  // POST /api/admin/activation-codes — issue 1..100 opaque single-use codes.
  async function issueActivationCode(req: Request, res: Response, next: NextFunction) {
    try {
      const issuerId = req.auth!.userId;
      const { facultyId, yearId, durationDays, quantity, amountDzd, note, batchLabel, expiresAt } =
        req.body as z.infer<typeof ISSUE_CODE_SCHEMA>;

      const year = await db.year.findUnique({
        where: { id: yearId },
        select: {
          id: true,
          label: true,
          facultyId: true,
          faculty: { select: { slug: true, name: true } },
        },
      });
      if (!year) {
        throw new ApiError(404, "YEAR_NOT_FOUND", "No year exists with this id.");
      }
      if (year.facultyId !== facultyId) {
        throw new ApiError(400, "YEAR_FACULTY_MISMATCH", "This year does not belong to the selected faculty.");
      }
      if (year.faculty.slug === "medicine" || normalizeYearScope(year.label) === null) {
        throw new ApiError(
          400,
          "INVALID_YEAR_FOR_PREMIUM",
          "Cannot issue activation codes for a faculty or year that does not unlock a Premium pack."
        );
      }

      const parsedExpiry = expiresAt ? new Date(expiresAt) : null;
      const now = new Date();
      if (parsedExpiry && parsedExpiry <= now) {
        throw new ApiError(400, "INVALID_EXPIRY", "Expiration date must be in the future.");
      }

      const generatedCodes: string[] = [];
      const seen = new Set<string>();
      while (generatedCodes.length < quantity) {
        const candidate = `AC-${randomBytes(10).toString("hex").toUpperCase()}`;
        if (!seen.has(candidate)) {
          seen.add(candidate);
          generatedCodes.push(candidate);
        }
      }

      const createdRows = await db.$transaction(
        async (tx) => {
          await tx.activationCode.createMany({
            data: generatedCodes.map((code) => ({
              code,
              facultyId,
              yearId,
              issuedBy: issuerId,
              status: "active",
              durationDays,
              amountDzd,
              note: note ?? null,
              batchLabel: batchLabel ?? null,
              expiresAt: parsedExpiry,
            })),
          });
          return tx.activationCode.findMany({
            where: { code: { in: generatedCodes } },
            orderBy: { createdAt: "asc" },
            include: {
              faculty: { select: { name: true } },
              year: { select: { label: true } },
            },
          });
        },
        { maxWait: 10000, timeout: 25000 }
      );

      const serialized = createdRows.map((row) => ({
        id: row.id,
        code: row.code,
        status: row.status,
        effectiveStatus: computeEffectiveStatus(row.status, row.expiresAt, now),
        durationDays: row.durationDays,
        amountDzd: serializeDecimal(row.amountDzd) ?? 0,
        note: row.note,
        batchLabel: row.batchLabel,
        expiresAt: row.expiresAt,
        faculty: row.faculty.name,
        year: row.year.label,
        issuedAt: row.createdAt,
      }));

      res.status(201).json({
        activationCode: serialized[0],
        activationCodes: serialized,
      });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/admin/activation-codes — list + effective status + search + summary KPIs.
  async function listActivationCodes(req: Request, res: Response, next: NextFunction) {
    try {
      const { page, limit, status, facultyId, yearId, batchLabel, search } =
        req.query as unknown as z.infer<typeof LIST_QUERY_SCHEMA>;

      const now = new Date();
      const andClauses: Prisma.ActivationCodeWhereInput[] = [];

      if (status === "active") {
        andClauses.push({
          status: "active",
          OR: [{ expiresAt: null }, { expiresAt: { gte: now } }],
        });
      } else if (status === "expired") {
        andClauses.push({
          OR: [{ status: "expired" }, { status: "active", expiresAt: { lt: now } }],
        });
      } else if (status === "redeemed" || status === "revoked") {
        andClauses.push({ status });
      }

      if (facultyId) andClauses.push({ facultyId });
      if (yearId) andClauses.push({ yearId });
      if (batchLabel) andClauses.push({ batchLabel });

      if (search) {
        const compactCodeSearch = normalizeActivationCode(search);
        andClauses.push({
          OR: [
            { code: { contains: search, mode: "insensitive" } },
            ...(compactCodeSearch && compactCodeSearch !== search.toUpperCase()
              ? [{ code: { contains: compactCodeSearch, mode: "insensitive" as const } }]
              : []),
            { note: { contains: search, mode: "insensitive" } },
            { batchLabel: { contains: search, mode: "insensitive" } },
            { redeemer: { fullName: { contains: search, mode: "insensitive" } } },
            { redeemer: { email: { contains: search, mode: "insensitive" } } },
            { issuer: { fullName: { contains: search, mode: "insensitive" } } },
            { issuer: { email: { contains: search, mode: "insensitive" } } },
          ],
        });
      }

      const where: Prisma.ActivationCodeWhereInput = andClauses.length > 0 ? { AND: andClauses } : {};

      // Sequential awaits — Supabase session pooler concurrency limit.
      const total = await db.activationCode.count({ where });
      const codes = await db.activationCode.findMany({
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

      // Global summary KPIs (sequential awaits for pooler safety)
      const summaryTotal = await db.activationCode.count();
      const summaryActive = await db.activationCode.count({
        where: { status: "active", OR: [{ expiresAt: null }, { expiresAt: { gte: now } }] },
      });
      const summaryRedeemed = await db.activationCode.count({ where: { status: "redeemed" } });
      const summaryExpired = await db.activationCode.count({
        where: { OR: [{ status: "expired" }, { status: "active", expiresAt: { lt: now } }] },
      });
      const summaryRevoked = await db.activationCode.count({ where: { status: "revoked" } });
      const redeemedSum = await db.activationCode.aggregate({
        where: { status: "redeemed" },
        _sum: { amountDzd: true },
      });
      const batchRows = await db.activationCode.findMany({
        where: { batchLabel: { not: null } },
        select: { batchLabel: true },
        distinct: ["batchLabel"],
        orderBy: { createdAt: "desc" },
        take: 50,
      });

      const batches = batchRows
        .map((r) => r.batchLabel)
        .filter((b): b is string => typeof b === "string" && b.length > 0);

      res.status(200).json({
        activationCodes: codes.map((code) => {
          const effectiveStatus = computeEffectiveStatus(code.status, code.expiresAt, now);
          return {
            id: code.id,
            code: code.code,
            status: effectiveStatus,
            rawStatus: code.status,
            durationDays: code.durationDays,
            amountDzd: serializeDecimal(code.amountDzd) ?? 0,
            note: code.note,
            batchLabel: code.batchLabel,
            faculty: code.faculty.name,
            facultyId: code.facultyId,
            year: code.year.label,
            yearId: code.yearId,
            issuedBy: code.issuer.fullName,
            issuedAt: code.createdAt,
            expiresAt: code.expiresAt,
            redeemedBy: code.redeemer?.fullName ?? null,
            redeemedByEmail: code.redeemer?.email ?? null,
            redeemedAt: code.redeemedAt,
            payment: code.payment,
          };
        }),
        summary: {
          total: summaryTotal,
          active: summaryActive,
          redeemed: summaryRedeemed,
          expired: summaryExpired,
          revoked: summaryRevoked,
          totalRedeemedDzd: serializeDecimal(redeemedSum._sum.amountDzd) ?? 0,
          batches,
        },
        pagination: { page, limit, total },
      });
    } catch (err) {
      next(err);
    }
  }

  // POST /api/admin/activation-codes/:id/revoke — atomic conditional revoke.
  async function revokeActivationCode(req: Request, res: Response, next: NextFunction) {
    try {
      const { id } = req.params;
      const now = new Date();

      const existing = await db.activationCode.findUnique({
        where: { id },
        select: { id: true, status: true, expiresAt: true },
      });
      if (!existing) {
        throw new ApiError(404, "ACTIVATION_CODE_NOT_FOUND", "Code d'activation introuvable.");
      }
      if (existing.status === "redeemed") {
        throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REDEEMED", "Ce code a déjà été utilisé.");
      }
      if (existing.status === "revoked") {
        throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REVOKED", "Ce code a déjà été révoqué.");
      }
      if (existing.status === "expired" || (existing.expiresAt && existing.expiresAt < now)) {
        throw new ApiError(409, "ACTIVATION_CODE_EXPIRED", "Ce code a expiré.");
      }

      const revoked = await db.activationCode.updateMany({
        where: {
          id,
          status: "active",
          OR: [{ expiresAt: null }, { expiresAt: { gte: now } }],
        },
        data: { status: "revoked" },
      });
      if (revoked.count !== 1) {
        const current = await db.activationCode.findUnique({
          where: { id },
          select: { status: true, expiresAt: true },
        });
        if (current?.status === "redeemed") {
          throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REDEEMED", "Ce code a déjà été utilisé.");
        }
        if (current?.status === "expired" || (current?.expiresAt && current.expiresAt < now)) {
          throw new ApiError(409, "ACTIVATION_CODE_EXPIRED", "Ce code a expiré.");
        }
        throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REVOKED", "Ce code a déjà été révoqué.");
      }

      res.status(200).json({ activationCode: { id, status: "revoked" } });
    } catch (err) {
      next(err);
    }
  }

  // POST /api/admin/activation-codes/revoke-batch — atomically revokes ONLY active,
  // non-expired codes in the given batchLabel (never touches redeemed codes).
  async function revokeActivationCodeBatch(req: Request, res: Response, next: NextFunction) {
    try {
      const { batchLabel } = req.body as z.infer<typeof REVOKE_BATCH_SCHEMA>;
      const now = new Date();

      const revoked = await db.activationCode.updateMany({
        where: {
          batchLabel,
          status: "active",
          OR: [{ expiresAt: null }, { expiresAt: { gte: now } }],
        },
        data: { status: "revoked" },
      });

      res.status(200).json({ batchLabel, revokedCount: revoked.count });
    } catch (err) {
      next(err);
    }
  }

  return {
    redeemActivationCode,
    issueActivationCode,
    listActivationCodes,
    revokeActivationCode,
    revokeActivationCodeBatch,
  };
}

// ---------------------------------------------------------------------------
// Routers
// ---------------------------------------------------------------------------

const handlers = createActivationCodeHandlers(prisma);

const router = Router();
router.use(requireAuth);
router.post("/redeem", limitWalletActions, validateBody(redeemSchema), handlers.redeemActivationCode);

const adminActivationCodesRouter = Router();
adminActivationCodesRouter.use(requireAuth);
const requireSupportAgentOrAdmin = requireRole("support_agent", "admin", "super_admin");
const requireAdminOnly = requireRole("admin", "super_admin");

adminActivationCodesRouter.post(
  "/",
  requireSupportAgentOrAdmin,
  validateBody(ISSUE_CODE_SCHEMA),
  handlers.issueActivationCode
);

adminActivationCodesRouter.get(
  "/",
  requireSupportAgentOrAdmin,
  validateQuery(LIST_QUERY_SCHEMA),
  handlers.listActivationCodes
);

adminActivationCodesRouter.post(
  "/revoke-batch",
  requireAdminOnly,
  validateBody(REVOKE_BATCH_SCHEMA),
  handlers.revokeActivationCodeBatch
);

adminActivationCodesRouter.post(
  "/:id/revoke",
  requireSupportAgentOrAdmin,
  validateParams(uuidParam("id")),
  handlers.revokeActivationCode
);

export { adminActivationCodesRouter };
export default router;
