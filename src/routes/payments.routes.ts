import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { requireVerifiedEmail } from "../middleware/requireVerifiedEmail";
import { validateBody, validateParams } from "../middleware/validate";
import { limitWalletActions } from "../middleware/rateLimit";
import { uuidParam } from "../lib/common-schemas";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { isChargilyConfigured } from "../lib/chargily";
import { getSlickPayMode, isSlickPayConfigured } from "../lib/slickpay";
import {
  enrichPackOrderForResponse,
  handleSlickPayWebhookPayload,
  verifyAndFulfillSlickPayOrder,
} from "../lib/pack-orders";
import { createPackOrder } from "./packs.routes";

const router = Router();

// GET /api/payments/config — public payment provider availability
function getPaymentsConfig(_req: Request, res: Response) {
  res.status(200).json({
    chargily: {
      isConfigured: isChargilyConfigured(),
    },
    slickpay: {
      isConfigured: isSlickPayConfigured(),
      mode: getSlickPayMode(),
    },
  });
}

const slickPayCheckoutBodySchema = z.object({
  packKey: z.string().trim().min(1).max(80),
  duration: z.enum(["1m", "3m", "1y"]),
  facultySlug: z.string().trim().min(1).max(60).optional(),
  promoCode: z.string().trim().max(64).optional(),
  groupMemberEmails: z.array(z.string().trim().email().max(160)).max(25).optional(),
});

// POST /api/payments/slickpay/checkout — authenticated student checkout creation
// Delegates directly to createPackOrder with paymentMethod = "slickpay" so it
// reuses the exact same server-side quote calculation, free-pack guards, and
// PackOrder persistence as Chargily.
async function createSlickPayCheckoutRoute(req: Request, res: Response, next: NextFunction) {
  const body = req.body as z.infer<typeof slickPayCheckoutBodySchema>;
  req.params.packKey = body.packKey;
  req.body = {
    duration: body.duration,
    facultySlug: body.facultySlug,
    promoCode: body.promoCode,
    groupMemberEmails: body.groupMemberEmails,
    paymentMethod: "slickpay",
  };
  return createPackOrder(req, res, next);
}

// POST /api/payments/slickpay/webhook — public, unauthenticated
// Never trusts the webhook payload alone: always verifies the invoice status
// and amount server-side via GET {baseUrl}/users/invoices/:id before fulfilling.
async function slickPayWebhook(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isSlickPayConfigured()) {
      throw new ApiError(503, "SLICKPAY_NOT_CONFIGURED", "Slick-Pay is not configured.");
    }
    const result = await handleSlickPayWebhookPayload(prisma, req.body);
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

// GET /api/payments/slickpay/verify/:orderId — authenticated return URL check
// Triggers the exact same server-side Slick-Pay invoice verification and
// idempotent fulfillment in case the webhook arrives late or is unreachable
// during local sandbox testing.
async function verifySlickPayOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { orderId } = req.params as { orderId: string };
    const order = await prisma.packOrder.findUnique({ where: { id: orderId } });
    if (!order || order.userId !== userId) {
      throw new ApiError(404, "ORDER_NOT_FOUND", "Commande introuvable.");
    }
    if (order.paymentMethod !== "slickpay") {
      throw new ApiError(400, "INVALID_PAYMENT_METHOD", "Cette commande n'utilise pas Slick-Pay.");
    }
    if (order.status === "approved") {
      const enriched = await enrichPackOrderForResponse(prisma, order);
      return res.status(200).json({ status: "approved", order: enriched });
    }
    if (!isSlickPayConfigured()) {
      throw new ApiError(
        503,
        "SLICKPAY_NOT_CONFIGURED",
        "Le paiement par carte (CIB / Edahabia) n'est pas configuré sur cet environnement."
      );
    }

    const result = await verifyAndFulfillSlickPayOrder(prisma, order);
    if (result.status === "amount_mismatch") {
      throw new ApiError(
        400,
        "PAYMENT_AMOUNT_MISMATCH",
        "Le montant payé ne correspond pas au montant de la commande."
      );
    }
    const enriched = await enrichPackOrderForResponse(prisma, result.order);
    res.status(200).json({ status: result.status, order: enriched });
  } catch (err) {
    next(err);
  }
}

router.get("/config", getPaymentsConfig);
router.post("/slickpay/webhook", slickPayWebhook);
router.post(
  "/slickpay/checkout",
  requireAuth,
  requireVerifiedEmail,
  limitWalletActions,
  validateBody(slickPayCheckoutBodySchema),
  createSlickPayCheckoutRoute
);
router.get(
  "/slickpay/verify/:orderId",
  requireAuth,
  validateParams(uuidParam("orderId")),
  verifySlickPayOrder
);

export { slickPayWebhook, verifySlickPayOrder };
export default router;
