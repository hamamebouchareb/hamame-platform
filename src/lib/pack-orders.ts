import { Prisma, PrismaClient } from "@prisma/client";
import { ApiError } from "./errors";
import type { ChargilyCheckoutStatus } from "./chargily";
import {
  extractSlickPayWebhookIds,
  getSlickPayInvoice,
  type SlickPayInvoiceStatus,
} from "./slickpay";
import { sendPackOrderReceiptEmail } from "./email";
import {
  computeDurationEndDate,
  loadPricingSettings,
  resolvePackTarget,
  type PackDuration,
} from "./pack-pricing";
import { createNotificationBestEffort } from "../routes/notifications.routes";

type TxClient = Prisma.TransactionClient;

function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

export function extractGroupMemberIds(raw: Prisma.JsonValue | null | undefined, leaderId: string): string[] {
  if (!Array.isArray(raw)) return [leaderId];
  const ids = raw.filter((v): v is string => typeof v === "string" && v.length > 0);
  if (ids.length === 0) return [leaderId];
  return Array.from(new Set([leaderId, ...ids]));
}

export async function grantStrictPackSubscriptionTx(
  tx: TxClient,
  opts: {
    userId: string;
    premiumPlanId: string;
    facultyId: string;
    yearId: string;
    duration: PackDuration;
    amountDzd: number;
    method: string;
    externalRef: string;
    now: Date;
  }
) {
  const subscription = await upsertStrictPackSubscriptionTx(tx, {
    ...opts,
    computeEnd: (base) => computeDurationEndDate(base, opts.duration),
  });

  await tx.payment.create({
    data: {
      subscriptionId: subscription.id,
      amountDzd: opts.amountDzd,
      method: opts.method,
      status: "succeeded",
      externalRef: opts.externalRef,
    },
  });

  return subscription;
}

/**
 * Multi-pack subscription upsert (no payment row). `computeEnd` receives the running
 * same-pack end date when extending, otherwise `now`.
 */
export async function upsertStrictPackSubscriptionTx(
  tx: TxClient,
  opts: {
    userId: string;
    premiumPlanId: string;
    facultyId: string;
    yearId: string;
    now: Date;
    computeEnd: (base: Date) => Date;
  }
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`subscription:${opts.userId}`}))`;

  const activeSubs = await tx.subscription.findMany({
    where: { userId: opts.userId, status: "active" },
    orderBy: { currentPeriodEnd: "desc" },
    include: { plan: { select: { priceDzd: true } } },
  });

  const isPaid = (s: (typeof activeSubs)[number]) =>
    s.plan.priceDzd !== null && s.plan.priceDzd.toNumber() > 0;
  const isLivePaid = (s: (typeof activeSubs)[number]) => isPaid(s) && s.currentPeriodEnd > opts.now;

  // A user may hold several paid packs at once (one row per (facultyId, yearId)).
  // Only the row for the SAME pack is extended; a running pack for another
  // (faculty, year) is never overwritten. Free-plan or lapsed rows are reused.
  const samePack = activeSubs.find(
    (s) => isPaid(s) && s.facultyId === opts.facultyId && s.yearId === opts.yearId
  );
  const reusable = samePack ?? activeSubs.find((s) => !isLivePaid(s)) ?? null;
  const isRunningSamePack = samePack !== undefined && isLivePaid(samePack);

  const baseDate = isRunningSamePack ? samePack!.currentPeriodEnd : opts.now;
  const currentPeriodEnd = opts.computeEnd(baseDate);

  const scope = {
    planId: opts.premiumPlanId,
    facultyId: opts.facultyId,
    yearId: opts.yearId,
    currentPeriodEnd,
    autoRenew: false,
    cancelledAt: null,
  };

  const subscription = reusable
    ? await tx.subscription.update({
        where: { id: reusable.id },
        data: {
          ...scope,
          ...(isRunningSamePack ? {} : { startedAt: opts.now }),
        },
      })
    : await tx.subscription.create({
        data: {
          ...scope,
          userId: opts.userId,
          status: "active",
          startedAt: opts.now,
        },
      });

  return subscription;
}

export const ACTIVATION_GRANT_DAYS = 30;

export function formatReferrerRewardNotificationBody(opts: {
  daysGranted: number;
  aiCredits: number;
}): string {
  const { daysGranted, aiCredits } = opts;
  if (daysGranted > 0 && aiCredits > 0) {
    return `Un ami a validé son pack avec votre code. Vous avez reçu +${daysGranted} jours ajoutés à votre pack et +${aiCredits} Crédits IA crédités.`;
  }
  if (daysGranted > 0) {
    return `Un ami a validé son pack avec votre code. Vous avez reçu +${daysGranted} jours ajoutés à votre pack.`;
  }
  return `Un ami a validé son pack avec votre code. Vous avez reçu +${aiCredits} Crédits IA crédités.`;
}

/**
 * Single source of truth for activation code redemption (used by both
 * POST /api/activation-codes/redeem and POST /api/packs/:packKey/orders with
 * paymentMethod: "activation_code"): claims the code atomically (enforcing
 * both active status and non-expired), grants `durationDays` (default
 * ACTIVATION_GRANT_DAYS = 30) on the code's (faculty, year) pack alongside any
 * other active packs, creates the Payment row with the real `amountDzd`, links
 * activationCode.paymentId, and optionally creates an approved PackOrder audit row.
 */
export async function redeemActivationCodeGrantTx(
  tx: TxClient,
  opts: {
    userId: string;
    activationCodeId: string;
    facultyId: string;
    yearId: string;
    premiumPlanId: string;
    now: Date;
    durationDays?: number;
    amountDzd?: number | Prisma.Decimal;
    auditOrder?: {
      orderRef: string;
      packSlug: string;
    };
  }
) {
  const rawDuration = opts.durationDays ?? ACTIVATION_GRANT_DAYS;
  const grantDays = Number.isFinite(rawDuration) ? Math.max(1, Math.floor(rawDuration)) : ACTIVATION_GRANT_DAYS;

  const rawAmount =
    opts.amountDzd === undefined
      ? 0
      : typeof opts.amountDzd === "number"
        ? opts.amountDzd
        : opts.amountDzd.toNumber();
  const amountDzd = Number.isFinite(rawAmount) && rawAmount >= 0 ? rawAmount : 0;

  // Atomic claim — must be the first write so a lost race aborts everything below.
  // Enforces BOTH status === "active" AND non-expired at claim time.
  const claimed = await tx.activationCode.updateMany({
    where: {
      id: opts.activationCodeId,
      status: "active",
      OR: [{ expiresAt: null }, { expiresAt: { gte: opts.now } }],
    },
    data: { status: "redeemed", redeemedBy: opts.userId, redeemedAt: opts.now },
  });
  if (claimed.count !== 1) {
    const current =
      typeof tx.activationCode.findUnique === "function"
        ? await tx.activationCode.findUnique({
            where: { id: opts.activationCodeId },
            select: { status: true, expiresAt: true },
          })
        : null;
    if (current?.status === "revoked") {
      throw new ApiError(409, "ACTIVATION_CODE_REVOKED", "Ce code a été révoqué.");
    }
    if (current?.status === "expired" || (current?.expiresAt && current.expiresAt < opts.now)) {
      throw new ApiError(409, "ACTIVATION_CODE_EXPIRED", "Ce code a expiré.");
    }
    throw new ApiError(409, "ACTIVATION_CODE_ALREADY_REDEEMED", "Ce code a déjà été utilisé.");
  }

  const granted = await upsertStrictPackSubscriptionTx(tx, {
    userId: opts.userId,
    premiumPlanId: opts.premiumPlanId,
    facultyId: opts.facultyId,
    yearId: opts.yearId,
    now: opts.now,
    computeEnd: (base) => addDays(base, grantDays),
  });

  const payment = await tx.payment.create({
    data: {
      subscriptionId: granted.id,
      amountDzd,
      method: opts.auditOrder ? "activation_code" : "manual_assisted",
      status: "succeeded",
      ...(opts.auditOrder ? { externalRef: `pack_order:${opts.auditOrder.orderRef}` } : {}),
    },
  });

  await tx.activationCode.update({
    where: { id: opts.activationCodeId },
    data: { paymentId: payment.id },
  });

  const roundedAmountDzd = Math.round(amountDzd);
  const auditDuration = grantDays >= 360 ? "1y" : grantDays >= 85 ? "3m" : "1m";

  const order = opts.auditOrder
    ? await tx.packOrder.create({
        data: {
          orderRef: opts.auditOrder.orderRef,
          userId: opts.userId,
          packSlug: opts.auditOrder.packSlug,
          facultyId: opts.facultyId,
          yearId: opts.yearId,
          duration: auditDuration,
          paymentMethod: "activation_code",
          originalPriceDzd: roundedAmountDzd,
          discountDzd: 0,
          finalPriceDzd: roundedAmountDzd,
          discountReason: null,
          status: "approved",
          approvedAt: opts.now,
        },
      })
    : null;

  const subscription = await tx.subscription.findUniqueOrThrow({
    where: { id: granted.id },
    include: { plan: true },
  });
  return { subscription, payment, order, grantedDays: grantDays };
}

const CHARGILY_TERMINAL_FAILURE_STATUSES: ReadonlySet<ChargilyCheckoutStatus> = new Set([
  "failed",
  "canceled",
  "expired",
]);

export function isChargilyTerminalFailure(status: ChargilyCheckoutStatus): boolean {
  return CHARGILY_TERMINAL_FAILURE_STATUSES.has(status);
}

/**
 * Atomically flips a still-pending Chargily PackOrder to `rejected` when the hosted
 * checkout ended in failed / canceled / expired, so it never lingers in the admin queue.
 * Returns true when this call performed the flip.
 */
const FRENCH_YEAR_ORDINALS: Record<number, string> = {
  1: "1ère année",
  2: "2ème année",
  3: "3ème année",
  4: "4ème année",
  5: "5ème année",
  6: "6ème année",
};

export function formatFrenchYearLabel(yearLabel: string | null | undefined): string {
  const trimmed = yearLabel?.trim() ?? "";
  if (!trimmed) return "";
  const match = trimmed.match(/^year\s*([1-6])$/i);
  if (match) {
    return FRENCH_YEAR_ORDINALS[Number(match[1])] ?? trimmed;
  }
  return trimmed;
}

export function formatFrenchPackLabel(opts: {
  packSlug?: string | null;
  facultyName?: string | null;
  yearLabel?: string | null;
}): string {
  const slug = opts.packSlug?.trim() ?? "";
  const facultyName = opts.facultyName?.trim() || null;
  const normalizedYear = formatFrenchYearLabel(opts.yearLabel);

  let base = "";
  const extMatch = slug.match(/^externat-y([1-6])$/i);
  if (extMatch) {
    const n = Number(extMatch[1]);
    base = `Externat ${FRENCH_YEAR_ORDINALS[n] ?? `${n}ème année`}`;
  } else if (/^residanat(?:-[a-z0-9-]+)?$/i.test(slug)) {
    base = "Résidanat";
  } else if (/^annales(?:-[a-z0-9-]+)?$/i.test(slug)) {
    base = "Annales Officielles";
  } else if (normalizedYear) {
    base = normalizedYear;
  } else {
    base = slug;
  }

  if (facultyName) {
    return base ? `${base} · ${facultyName}` : facultyName;
  }
  return base || slug;
}

export async function rejectFailedChargilyPackOrder(
  prisma: PrismaClient,
  orderId: string,
  status: ChargilyCheckoutStatus
): Promise<boolean> {
  if (!isChargilyTerminalFailure(status)) return false;
  const flipped = await prisma.packOrder.updateMany({
    where: { id: orderId, status: "pending" },
    data: {
      status: "rejected",
      rejectedAt: new Date(),
      decisionNote: "Paiement Chargily échoué ou annulé",
    },
  });
  return flipped.count === 1;
}

export async function rejectFailedSlickPayPackOrder(
  prisma: PrismaClient,
  orderId: string,
  _status: string | null
): Promise<boolean> {
  const flipped = await prisma.packOrder.updateMany({
    where: { id: orderId, status: "pending" },
    data: {
      status: "rejected",
      rejectedAt: new Date(),
      decisionNote: "Paiement Slick-Pay échoué ou annulé",
    },
  });
  return flipped.count === 1;
}

export const SLICKPAY_AMOUNT_TOLERANCE_DZD = 1;

/**
 * Enriches a PackOrder with human-readable faculty/year labels and (when approved)
 * the student's active subscription end date so Step 3 never renders raw slugs.
 */
export async function enrichPackOrderForResponse<
  TOrder extends {
    id: string;
    userId?: string;
    facultyId?: string | null;
    yearId?: string | null;
    status: string;
    [key: string]: unknown;
  }
>(prisma: PrismaClient, order: TOrder) {
  const withRelations = await prisma.packOrder.findUnique({
    where: { id: order.id },
    include: {
      faculty: { select: { name: true, slug: true } },
      year: { select: { label: true } },
    },
  });

  const base = withRelations ?? order;
  const facultyName = withRelations?.faculty?.name ?? null;
  const facultySlug = withRelations?.faculty?.slug ?? null;
  const yearLabel = withRelations?.year?.label ?? null;

  let currentPeriodEnd: Date | null = null;
  if (base.status === "approved" && base.userId) {
    const sub = await prisma.subscription.findFirst({
      where: {
        userId: String(base.userId),
        status: "active",
        ...(base.facultyId ? { facultyId: String(base.facultyId) } : {}),
        ...(base.yearId ? { yearId: String(base.yearId) } : {}),
      },
      orderBy: { currentPeriodEnd: "desc" },
      select: { currentPeriodEnd: true },
    });
    currentPeriodEnd = sub?.currentPeriodEnd ?? null;
  }

  return {
    ...base,
    facultyName,
    facultySlug,
    yearLabel,
    currentPeriodEnd,
    subscriptionEndDate: currentPeriodEnd,
  };
}

export interface SlickPayOrderVerificationResult {
  status: "approved" | "pending" | "rejected" | "amount_mismatch";
  order: {
    id: string;
    orderRef: string;
    packSlug: string;
    duration: string;
    paymentMethod: string;
    finalPriceDzd: number;
    status: string;
    providerCheckoutId: string | null;
    [key: string]: unknown;
  };
  alreadyApproved: boolean;
  paidAmount?: number | null;
}

export async function verifyAndFulfillSlickPayOrder<
  TOrder extends {
    id: string;
    orderRef: string;
    packSlug: string;
    duration: string;
    paymentMethod: string;
    finalPriceDzd: number;
    status: string;
    providerCheckoutId: string | null;
  }
>(
  prisma: PrismaClient,
  order: TOrder,
  deps: {
    getInvoice?: (invoiceId: string) => Promise<SlickPayInvoiceStatus>;
    approveOrder?: typeof approvePackOrder;
    rejectOrder?: typeof rejectFailedSlickPayPackOrder;
    decisionNote?: string;
  } = {}
): Promise<SlickPayOrderVerificationResult> {
  if (order.status === "approved") {
    return { status: "approved", order, alreadyApproved: true };
  }
  if (!order.providerCheckoutId) {
    return { status: "pending", order, alreadyApproved: false };
  }

  const getInvoice = deps.getInvoice ?? getSlickPayInvoice;
  const approveOrder = deps.approveOrder ?? approvePackOrder;
  const rejectOrder = deps.rejectOrder ?? rejectFailedSlickPayPackOrder;

  const invoice = await getInvoice(order.providerCheckoutId);

  if (invoice.isPaid) {
    const paidAmount = invoice.amount;
    if (
      paidAmount === null ||
      !Number.isFinite(paidAmount) ||
      Math.abs(paidAmount - order.finalPriceDzd) > SLICKPAY_AMOUNT_TOLERANCE_DZD
    ) {
      console.warn(
        `[slickpay] amount mismatch blocked (order=${order.id}, expected=${order.finalPriceDzd}, got=${paidAmount})`
      );
      return {
        status: "amount_mismatch",
        order,
        alreadyApproved: false,
        paidAmount,
      };
    }

    try {
      const result = await approveOrder(prisma, {
        orderId: order.id,
        deciderId: null,
        decisionNote: deps.decisionNote ?? "Payé via Slick-Pay (CIB / Edahabia)",
        paymentCaptured: true,
        idempotentIfApproved: true,
      });
      return {
        status: "approved",
        order: result.order as unknown as TOrder,
        alreadyApproved: result.alreadyApproved,
      };
    } catch (err) {
      if (err instanceof ApiError && err.code === "ORDER_ALREADY_DECIDED") {
        const latest = await prisma.packOrder.findUnique({ where: { id: order.id } });
        if (latest?.status === "approved") {
          return {
            status: "approved",
            order: latest as unknown as TOrder,
            alreadyApproved: true,
          };
        }
      }
      throw err;
    }
  }

  if (invoice.isFailed) {
    if (order.status === "pending") {
      await rejectOrder(prisma, order.id, invoice.status);
    }
    const latest = await prisma.packOrder.findUnique({ where: { id: order.id } });
    return {
      status: "rejected",
      order: (latest ?? order) as unknown as TOrder,
      alreadyApproved: false,
    };
  }

  return { status: "pending", order, alreadyApproved: false };
}

export async function handleSlickPayWebhookPayload(
  prisma: PrismaClient,
  payload: unknown,
  deps: {
    getInvoice?: (invoiceId: string) => Promise<SlickPayInvoiceStatus>;
    approveOrder?: typeof approvePackOrder;
    rejectOrder?: typeof rejectFailedSlickPayPackOrder;
  } = {}
): Promise<{
  received: true;
  ignored?: boolean;
  status?: "approved" | "pending" | "rejected" | "amount_mismatch";
  alreadyApproved?: boolean;
}> {
  const { invoiceId, orderId } = extractSlickPayWebhookIds(payload);
  if (!invoiceId && !orderId) {
    return { received: true, ignored: true };
  }

  let order = invoiceId
    ? await prisma.packOrder.findUnique({
        where: { providerCheckoutId: invoiceId },
      })
    : null;

  if (!order && orderId) {
    order = await prisma.packOrder.findUnique({
      where: { id: orderId },
    });
  }

  if (!order || order.paymentMethod !== "slickpay") {
    return { received: true, ignored: true };
  }

  // Prevent invoiceId spoofing if both are present and disagree.
  if (invoiceId && order.providerCheckoutId && order.providerCheckoutId !== invoiceId) {
    console.warn(
      `[slickpay-webhook] invoiceId mismatch ignored (order=${order.id}, expected=${order.providerCheckoutId}, got=${invoiceId})`
    );
    return { received: true, ignored: true };
  }

  const effectiveOrder =
    !order.providerCheckoutId && invoiceId
      ? { ...order, providerCheckoutId: invoiceId }
      : order;

  const result = await verifyAndFulfillSlickPayOrder(prisma, effectiveOrder, {
    ...deps,
    decisionNote: "Payé automatiquement via webhook Slick-Pay (CIB / Edahabia)",
  });

  return {
    received: true,
    status: result.status,
    alreadyApproved: result.alreadyApproved,
  };
}

export function formatPaymentMethodFrench(
  method: string,
  finalPriceDzd?: number,
  discountReason?: string | null
): string {
  if (finalPriceDzd === 0 || method === "promo_100" || discountReason === "free") {
    return "Offre gratuite (0 DA)";
  }
  if (method === "slickpay") return "Carte CIB / Edahabia (Slick-Pay)";
  if (method === "edahabia_cib") return "Edahabia / CIB (Chargily)";
  if (method === "baridimob") return "BaridiMob";
  if (method === "ccp") return "CCP";
  if (method === "activation_code") return "Code d'activation";
  return method;
}

export async function approvePackOrder(
  prisma: PrismaClient,
  opts: {
    orderId: string;
    deciderId: string | null;
    decisionNote?: string | null;
    /**
     * Set ONLY when Chargily has confirmed the checkout as `paid`. Allows recovering a
     * transiently auto-rejected Chargily order and ensures an exhausted promo cap does
     * not block approval of an online order the student already paid.
     */
    paymentCaptured?: boolean;
    /**
     * When true, an order that is ALREADY `approved` returns cleanly instead of throwing
     * 409 ORDER_ALREADY_DECIDED (used by concurrent Chargily webhook + return /confirm).
     */
    idempotentIfApproved?: boolean;
  },
  deps: {
    notify?: typeof createNotificationBestEffort;
    sendReceiptEmail?: typeof sendPackOrderReceiptEmail;
  } = {}
) {
  const notify = deps.notify ?? createNotificationBestEffort;
  const sendReceiptEmail = deps.sendReceiptEmail ?? sendPackOrderReceiptEmail;
  const existing = await prisma.packOrder.findUnique({
    where: { id: opts.orderId },
    include: {
      faculty: { select: { id: true, name: true, slug: true } },
      year: { select: { id: true, label: true } },
      promoCode: { select: { code: true } },
    },
  });
  if (!existing) {
    throw new ApiError(404, "ORDER_NOT_FOUND", "Commande introuvable.");
  }
  if (existing.status === "approved" && opts.idempotentIfApproved) {
    return {
      order: existing,
      grantedCount: 0,
      grantedSubscriptions: [] as Array<{ userId: string; currentPeriodEnd: Date }>,
      referrerRewarded: false,
      alreadyApproved: true,
    };
  }
  const canRecoverRejectedOnline =
    (existing.paymentMethod === "edahabia_cib" || existing.paymentMethod === "slickpay") &&
    opts.paymentCaptured === true;
  if (existing.status !== "pending" && !(canRecoverRejectedOnline && existing.status === "rejected")) {
    throw new ApiError(409, "ORDER_ALREADY_DECIDED", "Cette commande a déjà été traitée.");
  }

  const premiumPlan = await prisma.plan.findFirst({ where: { name: "premium", isActive: true } });
  if (!premiumPlan) {
    throw new ApiError(500, "PREMIUM_PLAN_MISSING", "No active premium plan is configured.");
  }

  // Ensure facultyId & yearId are resolved for strict locking
  let facultyId = existing.facultyId;
  let yearId = existing.yearId;
  let facultyName = existing.faculty?.name ?? "";
  let yearLabel = existing.year?.label ?? "";

  if (!facultyId || !yearId) {
    const resolved = await resolvePackTarget(prisma, existing.packSlug, existing.faculty?.slug ?? null);
    facultyId = resolved.facultyId;
    yearId = resolved.yearId;
    facultyName = resolved.facultyName;
    yearLabel = resolved.yearLabel;
  }

  const duration = existing.duration as PackDuration;
  const memberIds = extractGroupMemberIds(existing.groupMemberIds, existing.userId);
  const perMemberDzd = Math.round(existing.finalPriceDzd / Math.max(1, memberIds.length));
  const settings = await loadPricingSettings(prisma);
  const now = new Date();

  const txResult = await prisma.$transaction(
    async (tx) => {
      // 1. Atomic pending (or rejected-online-recovery) -> approved flip
      const flipped = await tx.packOrder.updateMany({
        where: {
          id: existing.id,
          status: canRecoverRejectedOnline ? { in: ["pending", "rejected"] } : "pending",
        },
        data: {
          status: "approved",
          approvedAt: now,
          decidedBy: opts.deciderId,
          decisionNote: opts.decisionNote ?? null,
          facultyId,
          yearId,
        },
      });
      if (flipped.count !== 1) {
        if (opts.idempotentIfApproved) {
          const current = await tx.packOrder.findUnique({ where: { id: existing.id } });
          if (current?.status === "approved") {
            return {
              grantedSubscriptions: [] as Array<{ userId: string; currentPeriodEnd: Date }>,
              referrerRewarded: false,
              daysGranted: 0,
              alreadyApproved: true,
            };
          }
        }
        throw new ApiError(409, "ORDER_ALREADY_DECIDED", "Cette commande a déjà été traitée.");
      }

      // 2. Grant strict-locked subscription to buyer OR all verified group members sequentially
      const grantedSubscriptions: Array<{ userId: string; currentPeriodEnd: Date }> = [];
      for (const memberId of memberIds) {
        const sub = await grantStrictPackSubscriptionTx(tx, {
          userId: memberId,
          premiumPlanId: premiumPlan.id,
          facultyId: facultyId!,
          yearId: yearId!,
          duration,
          amountDzd: perMemberDzd,
          method: existing.paymentMethod,
          externalRef: `pack_order:${existing.orderRef}`,
          now,
        });
        grantedSubscriptions.push({ userId: memberId, currentPeriodEnd: sub.currentPeriodEnd });
      }

      // 3. Increment PromoCode.usedCount if an admin promo was used
      if (existing.promoCodeId) {
        // Pending orders do not reserve a promo slot, so the cap is enforced here,
        // atomically, at approval time.
        const claimedPromo = await tx.promoCode.updateMany({
          where: {
            id: existing.promoCodeId,
            OR: [{ maxUses: null }, { usedCount: { lt: tx.promoCode.fields.maxUses } }],
          },
          data: { usedCount: { increment: 1 } },
        });
        const paidOnline =
          opts.paymentCaptured === true &&
          (existing.paymentMethod === "edahabia_cib" || existing.paymentMethod === "slickpay");
        if (claimedPromo.count !== 1 && paidOnline) {
          console.warn(
            `[pack-orders] promo maxUses reached after Chargily payment was captured; approving anyway (order=${existing.id}, promoCode=${existing.promoCode?.code ?? existing.promoCodeId})`
          );
        } else if (claimedPromo.count !== 1) {
          throw new ApiError(
            409,
            "PROMO_CODE_EXHAUSTED",
            "Ce code promo a atteint son nombre maximal d'utilisations."
          );
        }
        await tx.promoCodeRedemption.create({
          data: { promoCodeId: existing.promoCodeId, userId: existing.userId },
        });
      }

      // 4. Credit referrer ONLY ONCE per referred buyer
      let referrerRewarded = false;
      let daysGranted = 0;
      if (existing.referralUserId && existing.referralUserId !== existing.userId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`referral_buyer:${existing.userId}`}))`;
        const alreadyRewarded = await tx.packOrder.findFirst({
          where: {
            userId: existing.userId,
            referralRewardedAt: { not: null },
            id: { not: existing.id },
          },
          select: { id: true },
        });

        if (!alreadyRewarded) {
          // Stamp referredById on buyer if not already set
          await tx.user.updateMany({
            where: { id: existing.userId, referredById: null },
            data: { referredById: existing.referralUserId },
          });

          // Mark this order as rewarded
          await tx.packOrder.update({
            where: { id: existing.id },
            data: { referralRewardedAt: now },
          });

          // Reward referrer: extend active paid pack by +referralRewardDays if active
          if (settings.referralRewardDays > 0) {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`subscription:${existing.referralUserId}`}))`;
            const refSub = await tx.subscription.findFirst({
              where: {
                userId: existing.referralUserId,
                status: "active",
                currentPeriodEnd: { gt: now },
                plan: { priceDzd: { gt: 0 } },
              },
              orderBy: { currentPeriodEnd: "desc" },
            });
            if (refSub) {
              await tx.subscription.update({
                where: { id: refSub.id },
                data: {
                  currentPeriodEnd: addDays(refSub.currentPeriodEnd, settings.referralRewardDays),
                },
              });
              daysGranted = settings.referralRewardDays;
            }
          }

          // Also grant Crédits IA bonus to referrer
          if (settings.referralRewardAiCredits > 0) {
            const nextReset = new Date(now);
            nextReset.setUTCDate(nextReset.getUTCDate() + 1);
            nextReset.setUTCHours(0, 0, 0, 0);
            await tx.aiCreditBalance.upsert({
              where: { userId: existing.referralUserId },
              create: {
                userId: existing.referralUserId,
                dailyAllowance: 5,
                monthlyAllowance: 150,
                purchasedCredits: settings.referralRewardAiCredits,
                resetAt: nextReset,
              },
              update: {
                purchasedCredits: { increment: settings.referralRewardAiCredits },
              },
            });
          }

          referrerRewarded = true;
        }
      }

      return { grantedSubscriptions, referrerRewarded, daysGranted, alreadyApproved: false };
    },
    { maxWait: 10000, timeout: 30000 }
  );

  if (txResult.alreadyApproved) {
    const current = await prisma.packOrder.findUnique({ where: { id: existing.id } });
    return {
      order: current ?? existing,
      grantedCount: 0,
      grantedSubscriptions: [] as Array<{ userId: string; currentPeriodEnd: Date }>,
      referrerRewarded: false,
      alreadyApproved: true,
    };
  }

  // Best-effort notifications (outside transaction)
  const humanPackLabel = formatFrenchPackLabel({
    packSlug: existing.packSlug,
    facultyName,
    yearLabel,
  });
  for (const granted of txResult.grantedSubscriptions) {
    await notify({
      userId: granted.userId,
      category: "prix",
      title: "Pack activé !",
      body: `Votre pack ${humanPackLabel} est actif jusqu'au ${granted.currentPeriodEnd.toLocaleDateString("fr-FR")}.`,
    });
  }
  if (txResult.referrerRewarded && existing.referralUserId) {
    await notify({
      userId: existing.referralUserId,
      category: "prix",
      title: "Récompense de parrainage créditée !",
      body: formatReferrerRewardNotificationBody({
        daysGranted: txResult.daysGranted,
        aiCredits: settings.referralRewardAiCredits,
      }),
    });
  }

  // Best-effort confirmation receipt email (outside transaction — never fails approval)
  try {
    if (typeof prisma.user?.findUnique === "function") {
      const buyer = await prisma.user.findUnique({
        where: { id: existing.userId },
        select: { email: true, fullName: true },
      });
      if (buyer?.email) {
        const buyerGrant =
          txResult.grantedSubscriptions.find((g) => g.userId === existing.userId) ??
          txResult.grantedSubscriptions[0] ??
          null;
        await sendReceiptEmail({
          to: buyer.email,
          fullName: buyer.fullName ?? null,
          orderRef: existing.orderRef,
          packLabel: humanPackLabel,
          duration: existing.duration,
          expiresAt: buyerGrant?.currentPeriodEnd ?? null,
          amountDzd: existing.finalPriceDzd,
          paymentMethodLabel: formatPaymentMethodFrench(
            existing.paymentMethod,
            existing.finalPriceDzd,
            existing.discountReason
          ),
          providerCheckoutId: existing.providerCheckoutId ?? null,
        });
      }
    }
  } catch (err) {
    console.warn(
      `[pack-orders] best-effort receipt email failed (order=${existing.id}):`,
      err instanceof Error ? err.message : err
    );
  }

  const updated = await prisma.packOrder.findUnique({ where: { id: existing.id } });
  return {
    order: updated!,
    grantedCount: txResult.grantedSubscriptions.length,
    grantedSubscriptions: txResult.grantedSubscriptions,
    referrerRewarded: txResult.referrerRewarded,
    alreadyApproved: false,
  };
}

export async function revokePackOrder(
  prisma: PrismaClient,
  opts: {
    orderId: string;
    deciderId: string;
    decisionNote?: string | null;
  },
  deps: {
    notify?: typeof createNotificationBestEffort;
    onUsersRevoked?: (userIds: string[]) => Promise<void> | void;
  } = {}
) {
  const notify = deps.notify ?? createNotificationBestEffort;
  const existing = await prisma.packOrder.findUnique({
    where: { id: opts.orderId },
    include: {
      faculty: { select: { id: true, name: true, slug: true } },
      year: { select: { id: true, label: true } },
    },
  });
  if (!existing) {
    throw new ApiError(404, "ORDER_NOT_FOUND", "Commande introuvable.");
  }
  if (existing.status !== "approved") {
    throw new ApiError(
      409,
      "ORDER_NOT_APPROVED",
      "Seule une commande validée peut être révoquée."
    );
  }

  const memberIds = extractGroupMemberIds(existing.groupMemberIds, existing.userId);
  const now = new Date();
  const trimmedNote = opts.decisionNote?.trim() || "";
  const formattedNote = trimmedNote
    ? /^r[ée]voqu[ée]e?\b/i.test(trimmedNote)
      ? trimmedNote
      : `Révoquée : ${trimmedNote}`
    : "Accès révoqué par l'administrateur.";

  const txResult = await prisma.$transaction(
    async (tx) => {
      const flipped = await tx.packOrder.updateMany({
        where: { id: existing.id, status: "approved" },
        data: {
          status: "rejected",
          rejectedAt: now,
          decidedBy: opts.deciderId,
          decisionNote: formattedNote,
        },
      });
      if (flipped.count !== 1) {
        throw new ApiError(
          409,
          "ORDER_NOT_APPROVED",
          "Seule une commande validée peut être révoquée."
        );
      }

      let revokedSubscriptions = 0;
      let revokedUserPacks = 0;

      for (const memberId of memberIds) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`subscription:${memberId}`}))`;

        const subWhere: Prisma.SubscriptionWhereInput = {
          userId: memberId,
          status: "active",
          currentPeriodEnd: { gt: now },
          plan: { priceDzd: { gt: 0 } },
          ...(existing.facultyId && existing.yearId
            ? { facultyId: existing.facultyId, yearId: existing.yearId }
            : {}),
        };
        const subUpdated = await tx.subscription.updateMany({
          where: subWhere,
          data: {
            status: "cancelled",
            cancelledAt: now,
            currentPeriodEnd: now,
            autoRenew: false,
          },
        });
        revokedSubscriptions += subUpdated.count;

        const packUpdated = await tx.userPack.updateMany({
          where: {
            userId: memberId,
            status: "active",
            pack: {
              isFreeAnnales: false,
              ...(existing.packSlug ? { slug: existing.packSlug } : {}),
            },
          },
          data: {
            status: "revoked",
            expiresAt: now,
          },
        });
        revokedUserPacks += packUpdated.count;
      }

      return { revokedSubscriptions, revokedUserPacks };
    },
    { maxWait: 10000, timeout: 30000 }
  );

  if (deps.onUsersRevoked) {
    await deps.onUsersRevoked(memberIds);
  }

  console.info("[admin:audit] revoke_pack_order", {
    orderId: existing.id,
    orderRef: existing.orderRef,
    deciderId: opts.deciderId,
    memberIds,
    revokedSubscriptions: txResult.revokedSubscriptions,
    revokedUserPacks: txResult.revokedUserPacks,
    decisionNote: formattedNote,
  });

  const packLabel = formatFrenchPackLabel({
    packSlug: existing.packSlug,
    facultyName: existing.faculty?.name,
    yearLabel: existing.year?.label,
  });

  for (const memberId of memberIds) {
    await notify({
      userId: memberId,
      category: "prix",
      title: "Accès pack révoqué",
      body: trimmedNote
        ? `Votre accès au pack ${packLabel} (commande ${existing.orderRef}) a été révoqué. Motif : ${trimmedNote}`
        : `Votre accès au pack ${packLabel} (commande ${existing.orderRef}) a été révoqué par l'administration.`,
    });
  }

  const updated = await prisma.packOrder.findUnique({ where: { id: existing.id } });
  return {
    order: updated!,
    revokedSubscriptions: txResult.revokedSubscriptions,
    revokedUserPacks: txResult.revokedUserPacks,
    affectedUsers: memberIds.length,
  };
}

export async function revokeUserActiveGrantsTx(
  tx: TxClient,
  opts: {
    userId: string;
    now: Date;
  }
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`subscription:${opts.userId}`}))`;

  const subUpdated = await tx.subscription.updateMany({
    where: {
      userId: opts.userId,
      status: "active",
      currentPeriodEnd: { gt: opts.now },
      plan: { priceDzd: { gt: 0 } },
    },
    data: {
      status: "cancelled",
      cancelledAt: opts.now,
      currentPeriodEnd: opts.now,
      autoRenew: false,
    },
  });

  const packUpdated = await tx.userPack.updateMany({
    where: {
      userId: opts.userId,
      status: "active",
      pack: { isFreeAnnales: false },
    },
    data: {
      status: "revoked",
      expiresAt: opts.now,
    },
  });

  return {
    revokedSubscriptions: subUpdated.count,
    revokedUserPacks: packUpdated.count,
  };
}
