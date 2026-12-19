import test from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { normalizePathname, rateLimit, rateLimitByUser } from "./rateLimit";

function mockReq(originalUrl: string, ip = "203.0.113.10"): Request {
  return {
    originalUrl,
    headers: { "x-forwarded-for": ip },
    socket: { remoteAddress: "127.0.0.1" },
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

test("normalizePathname collapses slashes, decodes percent-encoding, strips query, and lowercases", () => {
  assert.equal(normalizePathname("/api/auth/LOGIN/?foo=1"), "/api/auth/login");
  assert.equal(normalizePathname("/api/auth/log%69n///"), "/api/auth/login");
  assert.equal(normalizePathname("/"), "/");
});

test("rateLimit shares bucket across URL case, trailing slash, and percent-encoding variants", () => {
  const limiter = rateLimit(60_000, 2);
  let nextCount = 0;

  for (const url of ["/api/auth/login", "/api/auth/LOGIN/", "/api/auth/log%69n"]) {
    const { res, getStatus } = mockRes();
    limiter(mockReq(url), res, () => {
      nextCount += 1;
    });
    if (nextCount < 3 && url !== "/api/auth/log%69n") {
      assert.equal(getStatus(), 200);
    }
  }

  assert.equal(nextCount, 2);
  const fourth = mockRes();
  limiter(mockReq("/api/auth/login"), fourth.res, () => {
    nextCount += 1;
  });
  assert.equal(fourth.getStatus(), 429);
});

test("rateLimit instances use dedicated Maps so limits do not collide across instances", () => {
  const limiterA = rateLimit(60_000, 1);
  const limiterB = rateLimit(60_000, 1);

  let aPassed = 0;
  let bPassed = 0;
  limiterA(mockReq("/api/test"), mockRes().res, () => {
    aPassed += 1;
  });
  limiterB(mockReq("/api/test"), mockRes().res, () => {
    bPassed += 1;
  });

  assert.equal(aPassed, 1);
  assert.equal(bPassed, 1);
});

test("rateLimit prioritizes cf-connecting-ip over x-forwarded-for and falls back when empty", () => {
  const limiter = rateLimit(60_000, 1);

  const studentA = {
    originalUrl: "/api/auth/login",
    headers: { "cf-connecting-ip": "198.51.100.1", "x-forwarded-for": "172.70.0.1" },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as Request;

  const studentB = {
    originalUrl: "/api/auth/login",
    headers: { "cf-connecting-ip": "198.51.100.2", "x-forwarded-for": "172.70.0.1" },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as Request;

  const fallbackReq = {
    originalUrl: "/api/auth/login",
    headers: { "cf-connecting-ip": "   ", "x-forwarded-for": "203.0.113.55, 172.70.0.1" },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as Request;

  const resA1 = mockRes();
  limiter(studentA, resA1.res, () => {});
  assert.equal(resA1.getStatus(), 200);

  // Different cf-connecting-ip sharing the same x-forwarded-for edge IP gets its own bucket.
  const resB1 = mockRes();
  limiter(studentB, resB1.res, () => {});
  assert.equal(resB1.getStatus(), 200);

  // Same cf-connecting-ip hits the limit.
  const resA2 = mockRes();
  limiter(studentA, resA2.res, () => {});
  assert.equal(resA2.getStatus(), 429);

  // Whitespace cf-connecting-ip falls back to last x-forwarded-for entry (172.70.0.1).
  const resFallback1 = mockRes();
  limiter(fallbackReq, resFallback1.res, () => {});
  assert.equal(resFallback1.getStatus(), 200);
  const resFallback2 = mockRes();
  limiter(fallbackReq, resFallback2.res, () => {});
  assert.equal(resFallback2.getStatus(), 429);
});

test("rateLimitByUser isolates different users sharing the same IP and blocks a single user exceeding the cap", () => {
  const limiter = rateLimitByUser(60_000, 2, "session_create");
  const sharedIp = "198.51.100.42";

  const makeUserReq = (userId: string, ip = sharedIp, roles?: string[]): Request =>
    ({
      originalUrl: "/api/sessions",
      headers: { "x-forwarded-for": ip },
      socket: { remoteAddress: "127.0.0.1" },
      auth: { userId, tokenVersion: 1, ...(roles ? { roles } : {}) },
    }) as unknown as Request;

  // User A uses their 2 allowed requests.
  let userAPassed = 0;
  for (let i = 0; i < 2; i++) {
    const r = mockRes();
    limiter(makeUserReq("user-a"), r.res, () => {
      userAPassed += 1;
    });
    assert.equal(r.getStatus(), 200);
  }
  assert.equal(userAPassed, 2);

  // User A's 3rd request is blocked even when rotating IP.
  const blockedA = mockRes();
  limiter(makeUserReq("user-a", "203.0.113.99"), blockedA.res, () => {
    userAPassed += 1;
  });
  assert.equal(blockedA.getStatus(), 429);
  assert.equal(userAPassed, 2);

  // User B on the exact same campus IP still gets their full allowance.
  let userBPassed = 0;
  for (let i = 0; i < 2; i++) {
    const r = mockRes();
    limiter(makeUserReq("user-b", sharedIp), r.res, () => {
      userBPassed += 1;
    });
    assert.equal(r.getStatus(), 200);
  }
  assert.equal(userBPassed, 2);

  // Admin / super_admin accounts bypass the anti-scraping limiter.
  let adminPassed = 0;
  for (let i = 0; i < 5; i++) {
    const r = mockRes();
    limiter(makeUserReq("admin-1", sharedIp, ["admin"]), r.res, () => {
      adminPassed += 1;
    });
    assert.equal(r.getStatus(), 200);
  }
  assert.equal(adminPassed, 5);
});
