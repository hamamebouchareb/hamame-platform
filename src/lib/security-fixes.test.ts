import test from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import { resolveAiCreditAllowances } from "./ai/credits";
import { isPrivateOrReservedIp, isSafePushEndpoint } from "./push/endpoint";
import { verifyTelegramWebhookSecret } from "./telegram";
import { consumeOAuthState, frontendLoginRedirect, mintOAuthState } from "./oauth-google";

test("resolveAiCreditAllowances filters active non-expired subscriptions ordered by currentPeriodEnd desc", async () => {
  let capturedArgs: Record<string, unknown> | null = null;
  const fakePrisma = {
    subscription: {
      findFirst: async (args: Record<string, unknown>) => {
        capturedArgs = args;
        return null;
      },
    },
    plan: {
      findFirst: async () => ({ features: { aiCredits: { dailyAllowance: 5, monthlyAllowance: 150 } } }),
    },
    user: {
      findUnique: async () => ({ aiDailyAllowanceOverride: null }),
    },
  } as unknown as PrismaClient;

  const allowances = await resolveAiCreditAllowances(fakePrisma, "user-123");
  assert.deepEqual(allowances, { dailyAllowance: 5, monthlyAllowance: 150 });
  assert.ok(capturedArgs);
  const where = (capturedArgs as { where: Record<string, unknown> }).where;
  assert.equal(where.userId, "user-123");
  assert.equal(where.status, "active");
  assert.ok(where.currentPeriodEnd && typeof (where.currentPeriodEnd as { gt?: unknown }).gt === "object");
  assert.deepEqual((capturedArgs as { orderBy: unknown }).orderBy, { currentPeriodEnd: "desc" });
});

test("resolveAiCreditAllowances applies aiDailyAllowanceOverride and scales monthly allowance", async () => {
  const fakePrisma = {
    subscription: { findFirst: async () => null },
    plan: {
      findFirst: async () => ({ features: { aiCredits: { dailyAllowance: 5, monthlyAllowance: 150 } } }),
    },
    user: {
      findUnique: async () => ({ aiDailyAllowanceOverride: 50 }),
    },
  } as unknown as PrismaClient;

  const allowances = await resolveAiCreditAllowances(fakePrisma, "user-override");
  assert.deepEqual(allowances, { dailyAllowance: 50, monthlyAllowance: 1500 });
});

test("isSafePushEndpoint allows public HTTPS push URLs and blocks SSRF targets", () => {
  assert.equal(isSafePushEndpoint("https://fcm.googleapis.com/fcm/send/token-123"), true);
  assert.equal(isSafePushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc"), true);
  assert.equal(isSafePushEndpoint("https://verify-push.example/ep/123"), true);

  assert.equal(isSafePushEndpoint("http://fcm.googleapis.com/fcm/send/token-123"), false);
  assert.equal(isSafePushEndpoint("https://user:pass@fcm.googleapis.com/fcm/send/token-123"), false);
  assert.equal(isSafePushEndpoint("https://fcm.googleapis.com:8443/fcm/send/token-123"), false);
  assert.equal(isSafePushEndpoint("https://localhost/hook"), false);
  assert.equal(isSafePushEndpoint("https://service.internal/hook"), false);
  assert.equal(isSafePushEndpoint("https://printer.local/hook"), false);
  assert.equal(isSafePushEndpoint("https://127.0.0.1/hook"), false);
  assert.equal(isSafePushEndpoint("https://169.254.169.254/latest/meta-data/"), false);
  assert.equal(isSafePushEndpoint("https://10.0.0.1/hook"), false);
  assert.equal(isSafePushEndpoint("https://[::1]/hook"), false);

  assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
  assert.equal(isPrivateOrReservedIp("192.168.1.1"), true);
  assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("8.8.8.8"), false);
});

test("verifyTelegramWebhookSecret performs constant-time comparison and rejects invalid header types", () => {
  assert.equal(verifyTelegramWebhookSecret("super-secret-token", "super-secret-token"), true);
  assert.equal(verifyTelegramWebhookSecret("wrong-secret", "super-secret-token"), false);
  assert.equal(verifyTelegramWebhookSecret("short", "super-secret-token"), false);
  assert.equal(verifyTelegramWebhookSecret("", "super-secret-token"), false);
  assert.equal(verifyTelegramWebhookSecret(undefined, "super-secret-token"), false);
  assert.equal(verifyTelegramWebhookSecret(["super-secret-token"], "super-secret-token"), false);
  assert.equal(verifyTelegramWebhookSecret("anything", undefined), false);
});

test("OAuth state uses 256-bit hex and frontendLoginRedirect uses URL fragment", () => {
  const state = mintOAuthState();
  assert.match(state, /^[0-9a-f]{64}$/);
  assert.equal(consumeOAuthState(state), true);
  assert.equal(consumeOAuthState(state), false);

  const redirect = frontendLoginRedirect("jwt.token.value");
  assert.ok(redirect.includes("#google_token=jwt.token.value"));
  assert.ok(!redirect.includes("?google_token="));
});
