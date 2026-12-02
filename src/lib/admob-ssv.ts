import { createVerify, randomUUID } from "crypto";
import type { PrismaClient } from "@prisma/client";

export const MAX_ADS_PER_DAY = 4;
export const BONUS_QUESTIONS_PER_AD = 15;
export const ADMOB_VERIFIER_KEYS_URL = "https://www.gstatic.com/admob/reward/verifier-keys.json";
const KEY_CACHE_TTL_MS = 60 * 60 * 1000;

export interface AdMobVerifierKey {
  keyId: number;
  pem: string;
}

let cachedKeys: { fetchedAt: number; keys: AdMobVerifierKey[] } | null = null;

export function utcDateString(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Extracts the exact signed query substring and signature/key_id from an
 * AdMob SSV callback URL. Per Google's SSV spec, the signed message is the
 * UTF-8 bytes of the query string up to (not including) `&signature=`.
 */
export function parseAdMobSsvQuery(originalUrl: string): {
  signedPayload: string;
  signature: string;
  keyId: number;
} | null {
  const qIdx = originalUrl.indexOf("?");
  if (qIdx < 0) return null;
  const rawQuery = originalUrl.slice(qIdx + 1);
  const sigMarker = "&signature=";
  const sigIdx = rawQuery.indexOf(sigMarker);
  if (sigIdx <= 0) return null;

  const signedPayload = rawQuery.slice(0, sigIdx);
  const params = new URLSearchParams(rawQuery);
  const signature = params.get("signature");
  const rawKeyId = params.get("key_id");
  if (!signature || !rawKeyId) return null;
  const keyId = Number(rawKeyId);
  if (!Number.isSafeInteger(keyId)) return null;

  return { signedPayload, signature, keyId };
}

/**
 * Verifies an AdMob SSV ECDSA-SHA256 signature against a list of verifier keys.
 * Pure so unit tests can verify valid/invalid signatures offline.
 */
export function verifyAdMobSsvSignature(args: {
  signedPayload: string;
  signature: string;
  keyId: number;
  keys: readonly AdMobVerifierKey[];
}): boolean {
  const key = args.keys.find((k) => k.keyId === args.keyId);
  if (!key) return false;
  try {
    const normalizedSig = args.signature.replace(/-/g, "+").replace(/_/g, "/");
    const verifier = createVerify("SHA256");
    verifier.update(args.signedPayload, "utf8");
    verifier.end();
    return verifier.verify(key.pem, normalizedSig, "base64");
  } catch {
    return false;
  }
}

export async function fetchAdMobVerifierKeys(forceRefresh = false): Promise<AdMobVerifierKey[]> {
  const now = Date.now();
  if (!forceRefresh && cachedKeys && now - cachedKeys.fetchedAt < KEY_CACHE_TTL_MS) {
    return cachedKeys.keys;
  }
  const res = await fetch(ADMOB_VERIFIER_KEYS_URL, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch AdMob verifier keys: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { keys?: { keyId?: unknown; pem?: unknown }[] };
  const keys: AdMobVerifierKey[] = [];
  for (const entry of body.keys ?? []) {
    if (typeof entry.keyId === "number" && typeof entry.pem === "string" && entry.pem.length > 0) {
      keys.push({ keyId: entry.keyId, pem: entry.pem });
    }
  }
  if (keys.length === 0) {
    throw new Error("AdMob verifier keys response contained no valid keys");
  }
  cachedKeys = { fetchedAt: now, keys };
  return keys;
}

export interface GrantRewardResult {
  granted: boolean;
  duplicate?: boolean;
  capReached?: boolean;
  bonusQuestions: number;
  todayAdsWatched: number;
}

/**
 * Atomically grants +15 bonus QCMs for a verified AdMob SSV transaction (or test
 * grant), serialized per user with a transaction advisory lock and capped at 4/day.
 */
export async function grantAdQcmReward(
  client: PrismaClient,
  args: { userId: string; transactionId: string; rewardDate?: string }
): Promise<GrantRewardResult> {
  const rewardDate = args.rewardDate ?? utcDateString();
  return client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ad-reward:${args.userId}`}))`;

    const existing = await tx.adQcmReward.findUnique({
      where: { transactionId: args.transactionId },
      select: { id: true },
    });
    const currentCount = await tx.adQcmReward.count({
      where: { userId: args.userId, rewardDate },
    });

    if (existing) {
      return {
        granted: false,
        duplicate: true,
        bonusQuestions: 0,
        todayAdsWatched: currentCount,
      };
    }

    if (currentCount >= MAX_ADS_PER_DAY) {
      return {
        granted: false,
        capReached: true,
        bonusQuestions: 0,
        todayAdsWatched: currentCount,
      };
    }

    await tx.adQcmReward.create({
      data: {
        id: randomUUID(),
        userId: args.userId,
        transactionId: args.transactionId,
        rewardDate,
        bonusQuestions: BONUS_QUESTIONS_PER_AD,
      },
    });

    return {
      granted: true,
      bonusQuestions: BONUS_QUESTIONS_PER_AD,
      todayAdsWatched: currentCount + 1,
    };
  });
}

export async function getAdRewardStatus(
  client: Pick<PrismaClient, "adQcmReward">,
  userId: string,
  rewardDate: string = utcDateString()
): Promise<{
  todayAdsWatched: number;
  maxAdsPerDay: number;
  bonusQuestionsPerAd: number;
  bonusQuestionsToday: number;
}> {
  const agg = await client.adQcmReward.aggregate({
    where: { userId, rewardDate },
    _count: { _all: true },
    _sum: { bonusQuestions: true },
  });
  return {
    todayAdsWatched: agg._count._all,
    maxAdsPerDay: MAX_ADS_PER_DAY,
    bonusQuestionsPerAd: BONUS_QUESTIONS_PER_AD,
    bonusQuestionsToday: agg._sum.bonusQuestions ?? 0,
  };
}
