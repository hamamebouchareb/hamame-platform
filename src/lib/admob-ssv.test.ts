import test from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "crypto";
import type { PrismaClient } from "@prisma/client";
import {
  BONUS_QUESTIONS_PER_AD,
  MAX_ADS_PER_DAY,
  grantAdQcmReward,
  parseAdMobSsvQuery,
  verifyAdMobSsvSignature,
} from "./admob-ssv";

function createFakePrisma() {
  const rows: { id: string; userId: string; transactionId: string; rewardDate: string; bonusQuestions: number }[] = [];
  const tx = {
    $executeRaw: async () => 0,
    adQcmReward: {
      findUnique: async ({ where }: { where: { transactionId: string } }) =>
        rows.find((r) => r.transactionId === where.transactionId) ?? null,
      count: async ({ where }: { where: { userId: string; rewardDate: string } }) =>
        rows.filter((r) => r.userId === where.userId && r.rewardDate === where.rewardDate).length,
      create: async ({
        data,
      }: {
        data: { id: string; userId: string; transactionId: string; rewardDate: string; bonusQuestions: number };
      }) => {
        rows.push(data);
        return data;
      },
    },
  };
  const prisma = {
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
  } as unknown as PrismaClient;
  return { prisma, rows };
}

test("grantAdQcmReward enforces max 4 ads/day (+60 QCMs) and transactionId idempotency", async () => {
  const { prisma, rows } = createFakePrisma();
  const userId = "11111111-1111-4111-8111-111111111111";
  const rewardDate = "2026-12-02";

  for (let i = 1; i <= MAX_ADS_PER_DAY; i += 1) {
    const res = await grantAdQcmReward(prisma, { userId, transactionId: `tx-${i}`, rewardDate });
    assert.equal(res.granted, true);
    assert.equal(res.bonusQuestions, BONUS_QUESTIONS_PER_AD);
    assert.equal(res.todayAdsWatched, i);
  }

  // Duplicate transactionId must be idempotent and not grant again.
  const dup = await grantAdQcmReward(prisma, { userId, transactionId: "tx-2", rewardDate });
  assert.equal(dup.granted, false);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.todayAdsWatched, MAX_ADS_PER_DAY);

  // 5th distinct transaction on the same day must be rejected by the daily cap.
  const fifth = await grantAdQcmReward(prisma, { userId, transactionId: "tx-5", rewardDate });
  assert.equal(fifth.granted, false);
  assert.equal(fifth.capReached, true);
  assert.equal(fifth.todayAdsWatched, MAX_ADS_PER_DAY);

  const totalBonus = rows.reduce((sum, r) => sum + r.bonusQuestions, 0);
  assert.equal(totalBonus, 60);
});

test("verifyAdMobSsvSignature validates ECDSA-SHA256 SSV callbacks and rejects tampering", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const keyId = 3335741209;

  const unsignedQuery =
    "ad_network=5450213213286189855&ad_unit=12345&reward_amount=15&reward_item=QCM&timestamp=1733170000&transaction_id=tx-abc-1&user_id=11111111-1111-4111-8111-111111111111";

  const signer = createSign("SHA256");
  signer.update(unsignedQuery, "utf8");
  signer.end();
  const sigBase64Url = signer.sign(privateKey, "base64url");

  const fullUrl = `/api/ads/admob/ssv?${unsignedQuery}&signature=${sigBase64Url}&key_id=${keyId}`;
  const parsed = parseAdMobSsvQuery(fullUrl);
  assert.ok(parsed);
  assert.equal(verifyAdMobSsvSignature({ ...parsed, keys: [{ keyId, pem }] }), true);

  // Tampered user_id fails verification.
  const tampered = parseAdMobSsvQuery(
    `/api/ads/admob/ssv?${unsignedQuery.replace("11111111", "22222222")}&signature=${sigBase64Url}&key_id=${keyId}`
  );
  assert.ok(tampered);
  assert.equal(verifyAdMobSsvSignature({ ...tampered, keys: [{ keyId, pem }] }), false);

  // Unknown key_id fails verification.
  assert.equal(verifyAdMobSsvSignature({ ...parsed, keyId: 999999, keys: [{ keyId, pem }] }), false);

  // Missing signature fails parsing.
  assert.equal(parseAdMobSsvQuery(`/api/ads/admob/ssv?${unsignedQuery}`), null);
});
