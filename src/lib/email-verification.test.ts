import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { resetMxCacheForTests, validateEmailRealness } from "./email-guard";
import {
  issueEmailOtp,
  OTP_MAX_ATTEMPTS,
  OTP_MAX_SENDS_PER_24H,
  resetEmailOtpStoreForTests,
  verifyEmailOtp,
} from "./email-otp";
import {
  register,
  registerSchema,
  resendVerification,
  updateUnverifiedEmail,
  updateUnverifiedEmailSchema,
  verifyCode,
} from "../routes/auth.routes";
import { requireVerifiedEmail } from "../middleware/requireVerifiedEmail";
import { invalidateAccountState } from "../middleware/auth";
import { resetDeviceSessionStoreForTests } from "./device-session";
import { prisma } from "./prisma";
import { ApiError } from "./errors";

const STUDENT_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "22222222-2222-4222-8222-222222222222";

function makeReq(overrides: Partial<Request> = {}): Request {
  return {
    body: {},
    params: {},
    query: {},
    headers: {},
    ...overrides,
  } as unknown as Request;
}

function makeRes() {
  let statusCode = 0;
  let body: unknown = undefined;
  const headers = new Map<string, string>();
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), String(value));
      return res;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
    getHeader: (name: string) => headers.get(name.toLowerCase()),
  };
}

function makeNext() {
  let capturedError: unknown = null;
  let called = false;
  const next: NextFunction = (err?: unknown) => {
    called = true;
    if (err) capturedError = err;
  };
  return {
    next,
    wasCalled: () => called,
    getError: () => capturedError,
  };
}

async function withTempJwtSecret(fn: () => Promise<void>): Promise<void> {
  const prevSecret = process.env.JWT_SECRET;
  const prevNodeEnv = process.env.NODE_ENV;
  if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = "test-jwt-secret-email-verification";
  }
  process.env.NODE_ENV = "test";
  try {
    await fn();
  } finally {
    if (prevSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prevSecret;
    }
    if (prevNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = prevNodeEnv;
    }
  }
}

async function withPrismaStubs(
  stubs: Record<string, Record<string, unknown>>,
  fn: () => Promise<void>
): Promise<void> {
  const target = prisma as unknown as Record<string, unknown>;
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const [model, stub] of Object.entries(stubs)) {
    prevDescriptors.set(model, Object.getOwnPropertyDescriptor(target, model));
    Object.defineProperty(target, model, {
      value: stub,
      configurable: true,
      writable: true,
    });
  }
  try {
    await fn();
  } finally {
    for (const [model, desc] of prevDescriptors.entries()) {
      if (desc) {
        Object.defineProperty(target, model, desc);
      } else {
        delete target[model];
      }
    }
  }
}

test("1. Typo detection returns EMAIL_TYPO_SUGGESTION with suggestedEmail", async () => {
  resetMxCacheForTests();
  const res = await validateEmailRealness("ahmed@gmaill.com", { skipMxCheck: true });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.code, "EMAIL_TYPO_SUGGESTION");
    if (res.code === "EMAIL_TYPO_SUGGESTION") {
      assert.equal(res.suggestedEmail, "ahmed@gmail.com");
    }
  }

  const hotmailTypo = await validateEmailRealness("sara@hotmal.com", { skipMxCheck: true });
  assert.equal(hotmailTypo.ok, false);
  if (!hotmailTypo.ok && hotmailTypo.code === "EMAIL_TYPO_SUGGESTION") {
    assert.equal(hotmailTypo.suggestedEmail, "sara@hotmail.com");
  }
});

test("2. Disposable domain shield blocks exact domains and subdomains", async () => {
  resetMxCacheForTests();
  const exact = await validateEmailRealness("test@yopmail.com", { skipMxCheck: true });
  assert.equal(exact.ok, false);
  if (!exact.ok) {
    assert.equal(exact.code, "DISPOSABLE_EMAIL_NOT_ALLOWED");
  }

  const sub = await validateEmailRealness("test@foo.yopmail.com", { skipMxCheck: true });
  assert.equal(sub.ok, false);
  if (!sub.ok) {
    assert.equal(sub.code, "DISPOSABLE_EMAIL_NOT_ALLOWED");
  }

  const valid = await validateEmailRealness("ahmed@gmail.com", { skipMxCheck: true });
  assert.deepEqual(valid, { ok: true });
});

test("3. 6-digit OTP generation, valid verification setting emailVerifiedAt, and single-use replay rejection", async () => {
  resetEmailOtpStoreForTests();
  resetDeviceSessionStoreForTests();
  invalidateAccountState(STUDENT_ID);

  const userState: Record<string, unknown> = {
    id: STUDENT_ID,
    email: "ahmed@gmail.com",
    phone: null,
    fullName: "Ahmed Benali",
    facultyId: null,
    yearId: null,
    university: null,
    wilaya: null,
    profilePhotoUrl: null,
    uiLanguage: "fr",
    theme: "dark",
    status: "active",
    emailVerifiedAt: null as Date | null,
    phoneVerifiedAt: null,
    tokenVersion: 1,
    createdAt: new Date(),
  };

  await withTempJwtSecret(() =>
    withPrismaStubs(
      {
        user: {
          findFirst: async () => null,
          create: async (args: { data: { email?: string; fullName: string } }) => {
            userState.email = args.data.email ?? null;
            userState.fullName = args.data.fullName;
            return { ...userState };
          },
          findUnique: async () => ({ ...userState }),
          update: async (args: { data: Record<string, unknown> }) => {
            if ("emailVerifiedAt" in args.data) {
              userState.emailVerifiedAt = args.data.emailVerifiedAt;
            }
            return { ...userState };
          },
        },
        role: {
          findUnique: async () => ({ id: "role-free", name: "student_free" }),
        },
        userRole: {
          create: async () => ({}),
        },
      },
      async () => {
        const regBody = registerSchema.parse({
          email: "ahmed@gmail.com",
          password: "Password123!",
          fullName: "Ahmed Benali",
        });
        const regReq = makeReq({ body: regBody });
        const regRes = makeRes();
        const regNext = makeNext();
        await register(regReq, regRes.res, regNext.next);

        assert.equal(regNext.getError(), null);
        assert.equal(regRes.getStatus(), 201);
        const body = regRes.getBody() as { verificationCode?: string; verificationToken?: string };
        assert.ok(body.verificationCode && /^\d{6}$/.test(body.verificationCode));
        assert.ok(body.verificationToken);

        // Verify with the issued 6-digit code (with formatting space)
        const formatted = `${body.verificationCode.slice(0, 3)} ${body.verificationCode.slice(3)}`;
        const verifyReq = makeReq({
          auth: { userId: STUDENT_ID, tokenVersion: 1, roles: ["student_free"] },
          body: { code: formatted },
        });
        const verifyRes = makeRes();
        const verifyNext = makeNext();
        await verifyCode(verifyReq, verifyRes.res, verifyNext.next);

        assert.equal(verifyNext.getError(), null);
        assert.equal(verifyRes.getStatus(), 200);
        assert.ok(userState.emailVerifiedAt instanceof Date);

        // Single-use replay check at OTP store level
        const replay = verifyEmailOtp(STUDENT_ID, "ahmed@gmail.com", body.verificationCode);
        assert.deepEqual(replay, { ok: false, code: "OTP_EXPIRED_OR_MISSING" });
      }
    )
  );
});

test("4. Wrong code attempt counter decrements and auto-burns after 5 failed attempts", () => {
  resetEmailOtpStoreForTests();
  const issued = issueEmailOtp(STUDENT_ID, "student@gmail.com", { bypassCooldown: true });
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  const wrongCode = issued.code === "000000" ? "111111" : "000000";

  for (let attempt = 1; attempt < OTP_MAX_ATTEMPTS; attempt++) {
    const res = verifyEmailOtp(STUDENT_ID, "student@gmail.com", wrongCode);
    assert.deepEqual(res, {
      ok: false,
      code: "OTP_INVALID",
      remainingAttempts: OTP_MAX_ATTEMPTS - attempt,
    });
  }

  // 5th wrong attempt burns the active code
  const burned = verifyEmailOtp(STUDENT_ID, "student@gmail.com", wrongCode);
  assert.deepEqual(burned, { ok: false, code: "OTP_TOO_MANY_ATTEMPTS" });

  // Even the real code no longer works once burned
  const afterBurn = verifyEmailOtp(STUDENT_ID, "student@gmail.com", issued.code);
  assert.deepEqual(afterBurn, { ok: false, code: "OTP_EXPIRED_OR_MISSING" });
});

test("5. Resend enforces 60s cooldown (OTP_COOLDOWN) and 5/24h daily cap (OTP_DAILY_LIMIT)", async () => {
  resetEmailOtpStoreForTests();

  const first = issueEmailOtp(STUDENT_ID, "student@gmail.com");
  assert.equal(first.ok, true);

  // Immediate resend hits 60s cooldown
  const cooldownHit = issueEmailOtp(STUDENT_ID, "student@gmail.com");
  assert.equal(cooldownHit.ok, false);
  if (!cooldownHit.ok) {
    assert.equal(cooldownHit.code, "OTP_COOLDOWN");
    assert.ok(cooldownHit.retryAfterSeconds > 0 && cooldownHit.retryAfterSeconds <= 60);
  }

  // Route-level resendVerification also returns 429 OTP_COOLDOWN
  await withPrismaStubs(
    {
      user: {
        findUnique: async () => ({
          id: STUDENT_ID,
          email: "student@gmail.com",
          phone: null,
          fullName: "Test Student",
          status: "active",
          emailVerifiedAt: null,
          phoneVerifiedAt: null,
        }),
      },
    },
    async () => {
      const req = makeReq({
        auth: { userId: STUDENT_ID, tokenVersion: 1, roles: ["student_free"] },
      });
      const res = makeRes();
      const next = makeNext();
      await resendVerification(req, res.res, next.next);

      const err = next.getError();
      assert.ok(err instanceof ApiError);
      assert.equal(err.statusCode, 429);
      assert.equal(err.code, "OTP_COOLDOWN");
      assert.ok(res.getHeader("retry-after"));
    }
  );

  // Exhaust the 5/24h daily cap (bypassCooldown simulates 60s having passed between sends)
  for (let i = 2; i <= OTP_MAX_SENDS_PER_24H; i++) {
    const okSend = issueEmailOtp(STUDENT_ID, "student@gmail.com", { bypassCooldown: true });
    assert.equal(okSend.ok, true);
  }

  const sixth = issueEmailOtp(STUDENT_ID, "student@gmail.com", { bypassCooldown: true });
  assert.equal(sixth.ok, false);
  if (!sixth.ok) {
    assert.equal(sixth.code, "OTP_DAILY_LIMIT");
    assert.ok(sixth.retryAfterSeconds > 0);
  }
});

test("6. POST /api/auth/update-unverified-email rejects verified accounts, disposable/typo emails, and issues a fresh OTP on success", async () => {
  resetEmailOtpStoreForTests();
  invalidateAccountState(STUDENT_ID);

  const userState: {
    id: string;
    email: string;
    phone: string | null;
    fullName: string;
    facultyId: null;
    yearId: null;
    university: null;
    wilaya: null;
    profilePhotoUrl: null;
    uiLanguage: string;
    theme: string;
    status: string;
    emailVerifiedAt: Date | null;
    phoneVerifiedAt: null;
    createdAt: Date;
  } = {
    id: STUDENT_ID,
    email: "old@gmail.com",
    phone: null,
    fullName: "Ahmed",
    facultyId: null,
    yearId: null,
    university: null,
    wilaya: null,
    profilePhotoUrl: null,
    uiLanguage: "fr",
    theme: "dark",
    status: "active",
    emailVerifiedAt: new Date(),
    phoneVerifiedAt: null,
    createdAt: new Date(),
  };

  await withTempJwtSecret(() =>
    withPrismaStubs(
      {
        user: {
          findUnique: async () => ({ ...userState }),
          findFirst: async () => null,
          update: async (args: { data: { email: string } }) => {
            userState.email = args.data.email;
            return { ...userState };
          },
        },
      },
      async () => {
        // 6a. Rejects already-verified account
        const reqVerified = makeReq({
          auth: { userId: STUDENT_ID, tokenVersion: 1, roles: ["student_free"] },
          body: updateUnverifiedEmailSchema.parse({ email: "new@gmail.com" }),
        });
        const resVerified = makeRes();
        const nextVerified = makeNext();
        await updateUnverifiedEmail(reqVerified, resVerified.res, nextVerified.next);
        const errVerified = nextVerified.getError();
        assert.ok(errVerified instanceof ApiError);
        assert.equal(errVerified.statusCode, 400);
        assert.equal(errVerified.code, "EMAIL_ALREADY_VERIFIED");

        // Flip to unverified
        userState.emailVerifiedAt = null;

        // 6b. Rejects typo email with suggestion
        const reqTypo = makeReq({
          auth: { userId: STUDENT_ID, tokenVersion: 1, roles: ["student_free"] },
          body: updateUnverifiedEmailSchema.parse({ email: "ahmed@gmaill.com" }),
        });
        const resTypo = makeRes();
        const nextTypo = makeNext();
        await updateUnverifiedEmail(reqTypo, resTypo.res, nextTypo.next);
        const errTypo = nextTypo.getError();
        assert.ok(errTypo instanceof ApiError);
        assert.equal(errTypo.statusCode, 400);
        assert.equal(errTypo.code, "EMAIL_TYPO_SUGGESTION");
        assert.deepEqual(errTypo.details, { suggestedEmail: "ahmed@gmail.com" });

        // 6c. Rejects disposable email
        const reqDisp = makeReq({
          auth: { userId: STUDENT_ID, tokenVersion: 1, roles: ["student_free"] },
          body: updateUnverifiedEmailSchema.parse({ email: "temp@yopmail.com" }),
        });
        const resDisp = makeRes();
        const nextDisp = makeNext();
        await updateUnverifiedEmail(reqDisp, resDisp.res, nextDisp.next);
        const errDisp = nextDisp.getError();
        assert.ok(errDisp instanceof ApiError);
        assert.equal(errDisp.statusCode, 400);
        assert.equal(errDisp.code, "DISPOSABLE_EMAIL_NOT_ALLOWED");

        // 6d. Valid email updates user and issues fresh 6-digit OTP
        const reqOk = makeReq({
          auth: { userId: STUDENT_ID, tokenVersion: 1, roles: ["student_free"] },
          body: updateUnverifiedEmailSchema.parse({ email: "ahmed.fixed@gmail.com" }),
        });
        const resOk = makeRes();
        const nextOk = makeNext();
        await updateUnverifiedEmail(reqOk, resOk.res, nextOk.next);

        assert.equal(nextOk.getError(), null);
        assert.equal(resOk.getStatus(), 200);
        assert.equal(userState.email, "ahmed.fixed@gmail.com");
        const okBody = resOk.getBody() as { verificationCode?: string; cooldownSeconds: number };
        assert.ok(okBody.verificationCode && /^\d{6}$/.test(okBody.verificationCode));
        assert.equal(okBody.cooldownSeconds, 60);

        // Fresh OTP verifies for the new email address
        const verifyRes = verifyEmailOtp(STUDENT_ID, "ahmed.fixed@gmail.com", okBody.verificationCode);
        assert.deepEqual(verifyRes, { ok: true });
      }
    )
  );
});

test("7. requireVerifiedEmail blocks unverified students with 403 EMAIL_NOT_VERIFIED and allows verified students and admins", async () => {
  // 7a. Unverified student -> 403 EMAIL_NOT_VERIFIED
  await withPrismaStubs(
    {
      user: {
        findUnique: async () => ({
          email: "unverified@gmail.com",
          emailVerifiedAt: null,
          userRoles: [{ role: { name: "student_free" } }],
        }),
      },
    },
    async () => {
      const req = makeReq({
        auth: { userId: STUDENT_ID, tokenVersion: 1, roles: ["student_free"] },
      });
      const res = makeRes();
      const next = makeNext();
      await requireVerifiedEmail(req, res.res, next.next);

      const err = next.getError();
      assert.ok(err instanceof ApiError);
      assert.equal(err.statusCode, 403);
      assert.equal(err.code, "EMAIL_NOT_VERIFIED");
      assert.deepEqual(err.details, { email: "unverified@gmail.com" });
    }
  );

  // 7b. Verified student -> allowed
  await withPrismaStubs(
    {
      user: {
        findUnique: async () => ({
          email: "verified@gmail.com",
          emailVerifiedAt: new Date(),
          userRoles: [{ role: { name: "student_free" } }],
        }),
      },
    },
    async () => {
      const req = makeReq({
        auth: { userId: STUDENT_ID, tokenVersion: 1, roles: ["student_free"] },
      });
      const res = makeRes();
      const next = makeNext();
      await requireVerifiedEmail(req, res.res, next.next);

      assert.equal(next.wasCalled(), true);
      assert.equal(next.getError(), null);
    }
  );

  // 7c. Admin / super_admin (even with emailVerifiedAt: null) -> allowed
  for (const role of ["admin", "super_admin"]) {
    const req = makeReq({
      auth: { userId: ADMIN_ID, tokenVersion: 1, roles: [role] },
    });
    const res = makeRes();
    const next = makeNext();
    await requireVerifiedEmail(req, res.res, next.next);

    assert.equal(next.wasCalled(), true);
    assert.equal(next.getError(), null);
  }
});
