import test from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import {
  createQcmBurstLimiter,
  createRequireQcmAccess,
  detectQcmAbuseReason,
  evaluateQcmAbuse,
  invalidateQcmBlockCache,
  isIpBurstHalved,
  recordBurstQuestionsServed,
  recordIpAbuseEvent,
  resetQcmGuardStateForTests,
} from "./qcmGuard";

// Layer D only acts on IPs vouched for by the Vercel proxy.
process.env.PROXY_SHARED_SECRET = "test-proxy-secret";

function mockReq(userId: string, ip = "198.51.100.10", roles?: string[]): Request {
  return {
    originalUrl: "/api/sessions",
    ip: "192.0.2.1",
    headers: { "x-client-ip": ip, "x-proxy-secret": "test-proxy-secret" },
    socket: { remoteAddress: "127.0.0.1" },
    auth: { userId, tokenVersion: 1, ...(roles ? { roles } : {}) },
  } as unknown as Request;
}

function mockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown = null;
  const res = {
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;
  return { res, getStatus: () => statusCode, getBody: () => body, headers };
}

test("Layer B: burst limiter returns 429 QCM_RATE_LIMIT with Retry-After (90-120s) on request burst or question burst", () => {
  resetQcmGuardStateForTests();
  const limiter = createQcmBurstLimiter({ kind: "content", maxRequests: 2, maxQuestions: 100 });

  let passed = 0;
  for (let i = 0; i < 2; i++) {
    const r = mockRes();
    limiter(mockReq("u-burst"), r.res, () => {
      passed += 1;
    });
    assert.equal(r.getStatus(), 200);
  }
  assert.equal(passed, 2);

  const blocked = mockRes();
  limiter(mockReq("u-burst"), blocked.res, () => {
    passed += 1;
  });
  assert.equal(blocked.getStatus(), 429);
  assert.equal(passed, 2);
  const payload = blocked.getBody() as { error: { code: string; retryAfter: number } };
  assert.equal(payload.error.code, "QCM_RATE_LIMIT");
  assert.ok(payload.error.retryAfter >= 90 && payload.error.retryAfter <= 120);
  assert.equal(blocked.headers["Retry-After"], String(payload.error.retryAfter));

  // Question-volume burst: even on request #1, serving > maxQuestions trips 429.
  recordBurstQuestionsServed("u-qvol", 150);
  const blockedByQ = mockRes();
  limiter(mockReq("u-qvol"), blockedByQ.res, () => {
    passed += 1;
  });
  assert.equal(blockedByQ.getStatus(), 429);
});

test("Layer A: requireQcmAccess returns 403 QCM_CONTENT_BLOCKED for blocked accounts and respects cache invalidation", async () => {
  resetQcmGuardStateForTests();
  let dbBlocked = true;
  let dbCalls = 0;

  const middleware = createRequireQcmAccess({
    fetchUserBlockState: async () => {
      dbCalls += 1;
      return dbBlocked
        ? { qcmBlockedAt: new Date(), qcmBlockedReason: "ADMIN_MANUAL_BLOCK" }
        : { qcmBlockedAt: null, qcmBlockedReason: null };
    },
  });

  // First call hits DB and blocks with 403 QCM_CONTENT_BLOCKED.
  let nextCalled = 0;
  const r1 = mockRes();
  await middleware(mockReq("u-blocked"), r1.res, () => {
    nextCalled += 1;
  });
  assert.equal(r1.getStatus(), 403);
  assert.equal((r1.getBody() as { error: { code: string } }).error.code, "QCM_CONTENT_BLOCKED");
  assert.equal(nextCalled, 0);
  assert.equal(dbCalls, 1);

  // Second call within 30s uses cache (still 1 DB call).
  const r2 = mockRes();
  await middleware(mockReq("u-blocked"), r2.res, () => {
    nextCalled += 1;
  });
  assert.equal(r2.getStatus(), 403);
  assert.equal(dbCalls, 1);

  // Admin unblocks and invalidates cache -> next call passes immediately.
  dbBlocked = false;
  invalidateQcmBlockCache("u-blocked");
  const r3 = mockRes();
  await middleware(mockReq("u-blocked"), r3.res, () => {
    nextCalled += 1;
  });
  assert.equal(r3.getStatus(), 200);
  assert.equal(nextCalled, 1);
  assert.equal(dbCalls, 2);
});

test("Layer C: 500/1000-question sessions are never flagged, even unanswered", async () => {
  resetQcmGuardStateForTests();
  for (const opened of [500, 1000, 1500]) {
    assert.equal(detectQcmAbuseReason(opened, 0), null);
    const result = await evaluateQcmAbuse(`u-${opened}`, opened, {
      countUniqueOpened24h: async () => opened,
      countUniqueAnswered24h: async () => 0,
      reportWarning: () => assert.fail("normal use must not warn"),
      force: true,
    });
    assert.equal(result.flagged, false);
  }
});

test("Layer C: extreme volume or ratio only warns (once per 24h) and leaves QCM access open", async () => {
  resetQcmGuardStateForTests();
  const start = 1_700_000_000_000;
  const warnings: string[] = [];
  const check = (userId: string, opened: number, answered: number, now: number) =>
    evaluateQcmAbuse(userId, 50, {
      countUniqueOpened24h: async () => opened,
      countUniqueAnswered24h: async () => answered,
      reportWarning: (p) => warnings.push(p.reason),
      now: () => now,
      force: true,
    });

  assert.equal((await check("u-vol", 5000, 4900, start)).flagged, true);
  assert.equal((await check("u-ratio", 2000, 20, start)).flagged, true);
  assert.deepEqual(warnings, ["DAILY_VOLUME_THRESHOLD", "ABNORMAL_OPEN_TO_ANSWER_RATIO"]);

  await check("u-vol", 5000, 4900, start + 60_000);
  assert.equal(warnings.length, 2);
  await check("u-vol", 5000, 4900, start + 24 * 60 * 60 * 1000);
  assert.equal(warnings.length, 3);

  const access = createRequireQcmAccess({
    fetchUserBlockState: async () => ({ qcmBlockedAt: null, qcmBlockedReason: null }),
  });
  let passed = 0;
  const r = mockRes();
  await access(mockReq("u-vol"), r.res, () => {
    passed += 1;
  });
  assert.equal(passed, 1);
  // Two flagged accounts must not throttle the IP they share (campus Wi-Fi, CGNAT).
  assert.equal(isIpBurstHalved("198.51.100.10", start), false);
});

test("Layer B: creating and reloading 500/1000-question sessions stays under the default burst limit", () => {
  for (const size of [500, 1000]) {
    resetQcmGuardStateForTests();
    const now = 1_700_000_000_000;
    const create = createQcmBurstLimiter({ kind: "session_create", now: () => now });
    const read = createQcmBurstLimiter({ kind: "content", now: () => now });
    let passed = 0;
    const next = () => {
      passed += 1;
    };
    create(mockReq("u-big"), mockRes().res, next);
    recordBurstQuestionsServed("u-big", size, now, "session-1");
    for (let i = 0; i < 20; i++) {
      read(mockReq("u-big"), mockRes().res, next);
      recordBurstQuestionsServed("u-big", size, now, "session-1");
    }
    create(mockReq("u-big"), mockRes().res, next);
    assert.equal(passed, 22);
  }
});

test("Admin & super_admin roles bypass both requireQcmAccess and limitQcmBurst", async () => {
  resetQcmGuardStateForTests();

  const accessMw = createRequireQcmAccess({
    fetchUserBlockState: async () => {
      throw new Error("DB should never be queried for admin bypass");
    },
  });
  const burstMw = createQcmBurstLimiter({ kind: "content", maxRequests: 1, maxQuestions: 1 });

  let passed = 0;
  for (const role of ["admin", "super_admin"]) {
    for (let i = 0; i < 4; i++) {
      const rA = mockRes();
      await accessMw(mockReq(`u-${role}`, "198.51.100.1", [role]), rA.res, () => {
        passed += 1;
      });
      assert.equal(rA.getStatus(), 200);

      const rB = mockRes();
      burstMw(mockReq(`u-${role}`, "198.51.100.1", [role]), rB.res, () => {
        passed += 1;
      });
      assert.equal(rB.getStatus(), 200);
    }
  }
  assert.equal(passed, 16);
});

test("Layer D: multi-account same-IP correlation fires alert and halves burst threshold for 1 hour", () => {
  resetQcmGuardStateForTests();
  const sharedIp = "198.51.100.99";
  const now = 1_700_000_000_000;
  const alerts: Array<{ ip: string; userIds: string[]; distinctAccounts: number }> = [];

  // 1st account hits abuse event -> no multi-account correlation yet.
  const first = recordIpAbuseEvent(sharedIp, "acc-1", now, (p) => alerts.push(p));
  assert.equal(first.distinctAccounts, 1);
  assert.equal(first.throttled, false);
  assert.equal(alerts.length, 0);
  assert.equal(isIpBurstHalved(sharedIp, now), false);

  // 2nd distinct account from the same IP hits abuse event -> alert + 1h halved burst.
  const second = recordIpAbuseEvent(sharedIp, "acc-2", now + 1000, (p) => alerts.push(p));
  assert.equal(second.distinctAccounts, 2);
  assert.equal(second.throttled, true);
  assert.equal(second.alertSent, true);
  assert.equal(alerts.length, 1);
  assert.deepEqual(alerts[0].userIds.sort(), ["acc-1", "acc-2"]);
  assert.equal(isIpBurstHalved(sharedIp, now + 2000), true);

  // Verify burst threshold is halved (base maxRequests=4 -> effective 2).
  const limiter = createQcmBurstLimiter({ kind: "content", maxRequests: 4, now: () => now + 3000 });
  let passed = 0;
  for (let i = 0; i < 3; i++) {
    const r = mockRes();
    limiter(mockReq("acc-3", sharedIp), r.res, () => {
      passed += 1;
    });
    if (i < 2) assert.equal(r.getStatus(), 200);
    else assert.equal(r.getStatus(), 429);
  }
  assert.equal(passed, 2);

  // Unverified traffic all shares Vercel's address, so it is never halved.
  const unverified = { ...mockReq("acc-4", sharedIp), ip: sharedIp, headers: {} } as unknown as Request;
  for (let i = 0; i < 4; i++) {
    const r = mockRes();
    limiter(unverified, r.res, () => undefined);
    assert.equal(r.getStatus(), 200);
  }

  // After 1 hour from the last abuse event (now + 3000), the temporary halving expires (campus-safe).
  assert.equal(isIpBurstHalved(sharedIp, now + 60 * 60 * 1000 + 3001), false);
});
