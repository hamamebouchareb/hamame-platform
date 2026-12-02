import { randomUUID } from "crypto";
import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { resolvePremiumScope } from "../lib/entitlements";
import {
  fetchAdMobVerifierKeys,
  getAdRewardStatus,
  grantAdQcmReward,
  parseAdMobSsvQuery,
  verifyAdMobSsvSignature,
} from "../lib/admob-ssv";

const router = Router();
const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/ads/reward-status — authenticated user's daily ad reward status.
async function rewardStatus(req: Request, res: Response, next: NextFunction) {
  try {
    const status = await getAdRewardStatus(prisma, req.auth!.userId);
    res.status(200).json(status);
  } catch (err) {
    next(err);
  }
}

router.get("/reward-status", requireAuth, rewardStatus);

// GET /api/ads/admob/ssv — public Google AdMob Server-Side Verification callback.
// Authenticates solely via Google's ECDSA signature against verifier-keys.json.
async function admobSsv(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = parseAdMobSsvQuery(req.originalUrl);
    if (!parsed) {
      throw new ApiError(400, "INVALID_SSV_QUERY", "Missing AdMob SSV signature parameters.");
    }

    let keys = await fetchAdMobVerifierKeys(false);
    let valid = verifyAdMobSsvSignature({ ...parsed, keys });
    if (!valid && !keys.some((k) => k.keyId === parsed.keyId)) {
      // Key rotation: refresh once if keyId was not in the cached set.
      keys = await fetchAdMobVerifierKeys(true);
      valid = verifyAdMobSsvSignature({ ...parsed, keys });
    }
    if (!valid) {
      throw new ApiError(403, "INVALID_SSV_SIGNATURE", "AdMob SSV signature verification failed.");
    }

    const userId = typeof req.query.user_id === "string" ? req.query.user_id.trim() : "";
    const transactionId = typeof req.query.transaction_id === "string" ? req.query.transaction_id.trim() : "";
    if (!uuidRegex.test(userId) || transactionId.length === 0 || transactionId.length > 200) {
      throw new ApiError(400, "INVALID_SSV_PARAMS", "Invalid user_id or transaction_id.");
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, status: true },
    });
    if (!user || user.status !== "active") {
      res.status(200).json({ ok: true, ignored: "inactive_user" });
      return;
    }

    const premium = await resolvePremiumScope(prisma, userId);
    if (premium) {
      res.status(200).json({ ok: true, ignored: "premium_user" });
      return;
    }

    const result = await grantAdQcmReward(prisma, { userId, transactionId });
    res.status(200).json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
}

router.get("/admob/ssv", admobSsv);

// POST /api/ads/test-grant — dev/test helper gated strictly behind ALLOW_TEST_AD_REWARDS=true.
const testGrantSchema = z.object({
  transactionId: z.string().min(1).max(200).optional(),
});

async function testGrant(req: Request, res: Response, next: NextFunction) {
  try {
    if (process.env.ALLOW_TEST_AD_REWARDS !== "true") {
      throw new ApiError(404, "NOT_FOUND", "Route not found.");
    }
    const parsed = testGrantSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", "Invalid test-grant payload.");
    }

    const userId = req.auth!.userId;
    const premium = await resolvePremiumScope(prisma, userId);
    if (premium) {
      throw new ApiError(409, "PREMIUM_NO_AD_REWARDS", "Premium accounts do not use ad rewards.");
    }

    const txId = parsed.data.transactionId ?? `test-${randomUUID()}`;
    const result = await grantAdQcmReward(prisma, { userId, transactionId: txId });
    const status = await getAdRewardStatus(prisma, userId);
    res.status(200).json({ ...result, ...status });
  } catch (err) {
    next(err);
  }
}

router.post("/test-grant", requireAuth, testGrant);

export default router;
