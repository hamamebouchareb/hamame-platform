import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import {
  MAX_DAILY_TAKEOVERS,
  parseDeviceLabel,
  resetDeviceSessionStoreForTests,
} from "./device-session";
import { confirmGoogleTakeover, login, logout } from "../routes/auth.routes";
import { invalidateAccountState, requireAuth } from "../middleware/auth";
import { signGoogleTakeoverToken } from "./jwt";
import { prisma } from "./prisma";
import { ApiError } from "./errors";

const STUDENT_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "22222222-2222-4222-8222-222222222222";
const PASSWORD = "Password123!";
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);

const UA_IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1";
const UA_ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const UA_WINDOWS_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const UA_MAC_SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_2) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15";
const UA_LINUX_FIREFOX =
  "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0";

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
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

function makeNext() {
  let capturedError: unknown = null;
  const next: NextFunction = (err?: unknown) => {
    if (err) capturedError = err;
  };
  return {
    next,
    getError: () => capturedError,
  };
}

function withJwtSecret(fn: () => Promise<void>): Promise<void> {
  const prev = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "test-jwt-secret-for-single-device-sessions";
  return fn().finally(() => {
    if (prev === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prev;
    }
  });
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

interface MockUserState {
  id: string;
  email: string;
  phone: string | null;
  passwordHash: string;
  fullName: string;
  facultyId: string | null;
  yearId: string | null;
  university: string | null;
  wilaya: string | null;
  profilePhotoUrl: string | null;
  uiLanguage: string;
  theme: string;
  status: string;
  suspendedUntil: Date | null;
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  tokenVersion: number;
  lastActiveAt: Date | null;
  createdAt: Date;
  roles: string[];
}

function makeMockUser(overrides: Partial<MockUserState> = {}): MockUserState {
  return {
    id: STUDENT_ID,
    email: "student@example.com",
    phone: null,
    passwordHash: PASSWORD_HASH,
    fullName: "Test Student",
    facultyId: null,
    yearId: null,
    university: null,
    wilaya: null,
    profilePhotoUrl: null,
    uiLanguage: "fr",
    theme: "dark",
    status: "active",
    suspendedUntil: null,
    emailVerifiedAt: new Date(),
    phoneVerifiedAt: null,
    tokenVersion: 1,
    lastActiveAt: null,
    createdAt: new Date(),
    roles: ["student_free"],
    ...overrides,
  };
}

function createAuthPrismaStubs(
  userState: MockUserState,
  options: {
    hasActiveStudySession?: boolean;
    adminNotifications?: Array<{ userId: string; title: string; body: string }>;
  } = {}
) {
  const adminNotifications = options.adminNotifications ?? [];

  return {
    user: {
      findFirst: async () => ({ ...userState }),
      findUnique: async () => ({
        ...userState,
        userRoles: userState.roles.map((name) => ({ role: { name } })),
      }),
      update: async (args: {
        where: { id: string };
        data: { tokenVersion?: { increment: number }; lastActiveAt?: Date | null };
      }) => {
        if (args.data.tokenVersion?.increment) {
          userState.tokenVersion += args.data.tokenVersion.increment;
        }
        if ("lastActiveAt" in args.data) {
          userState.lastActiveAt = args.data.lastActiveAt ?? null;
        }
        return { ...userState };
      },
    },
    userRole: {
      findFirst: async (args: {
        where: { userId: string; role: { name: { in: string[] } } };
      }) => {
        const match = userState.roles.some((r) => args.where.role.name.in.includes(r));
        return match ? { roleId: "role-admin" } : null;
      },
      findMany: async () => [{ userId: ADMIN_ID }],
    },
    studySession: {
      findFirst: async () =>
        options.hasActiveStudySession ? { id: "session-1", mode: "exam" } : null,
    },
    notification: {
      create: async (args: { data: { userId: string; title: string; body: string } }) => {
        adminNotifications.push(args.data);
        return { id: "notif-1", ...args.data };
      },
    },
  };
}

test("1. parseDeviceLabel extracts clean labels for common UAs and unknown fallback", () => {
  assert.equal(parseDeviceLabel(UA_IPHONE_SAFARI), "iPhone · Safari");
  assert.equal(parseDeviceLabel(UA_ANDROID_CHROME), "Android · Chrome");
  assert.equal(parseDeviceLabel(UA_WINDOWS_CHROME), "Windows · Chrome");
  assert.equal(parseDeviceLabel(UA_MAC_SAFARI), "Mac · Safari");
  assert.equal(parseDeviceLabel(UA_LINUX_FIREFOX), "Linux · Firefox");
  assert.equal(parseDeviceLabel(null), "Appareil inconnu");
  assert.equal(parseDeviceLabel(""), "Appareil inconnu");
  assert.equal(parseDeviceLabel("curl/8.4.0"), "Appareil inconnu");
});

test("2. Same-device login with matching deviceId succeeds without 409", async () => {
  resetDeviceSessionStoreForTests();
  invalidateAccountState(STUDENT_ID);
  const userState = makeMockUser();

  await withJwtSecret(() =>
    withPrismaStubs(createAuthPrismaStubs(userState), async () => {
      // First login on device A
      const req1 = makeReq({
        headers: { "user-agent": UA_IPHONE_SAFARI },
        body: { email: userState.email, password: PASSWORD, deviceId: "device-A-uuid" },
      });
      const res1 = makeRes();
      const next1 = makeNext();
      await login(req1, res1.res, next1.next);

      assert.equal(next1.getError(), null);
      assert.equal(res1.getStatus(), 200);
      assert.equal(userState.tokenVersion, 1);

      // Re-login on the same device A
      const req2 = makeReq({
        headers: { "user-agent": UA_IPHONE_SAFARI },
        body: { email: userState.email, password: PASSWORD, deviceId: "device-A-uuid" },
      });
      const res2 = makeRes();
      const next2 = makeNext();
      await login(req2, res2.res, next2.next);

      assert.equal(next2.getError(), null);
      assert.equal(res2.getStatus(), 200);
      assert.equal(userState.tokenVersion, 1);
    })
  );
});

test("3. Different-device login while active returns 409 ACTIVE_SESSION_EXISTS with details and does NOT rotate tokenVersion", async () => {
  resetDeviceSessionStoreForTests();
  invalidateAccountState(STUDENT_ID);
  const userState = makeMockUser();

  await withJwtSecret(() =>
    withPrismaStubs(
      createAuthPrismaStubs(userState, { hasActiveStudySession: true }),
      async () => {
        // Device A signs in
        const req1 = makeReq({
          headers: { "user-agent": UA_IPHONE_SAFARI },
          body: { email: userState.email, password: PASSWORD, deviceId: "device-A-uuid" },
        });
        const res1 = makeRes();
        const next1 = makeNext();
        await login(req1, res1.res, next1.next);
        assert.equal(res1.getStatus(), 200);
        const versionBefore = userState.tokenVersion;

        // Device B attempts sign in without forceTakeover
        const req2 = makeReq({
          headers: { "user-agent": UA_WINDOWS_CHROME },
          body: { email: userState.email, password: PASSWORD, deviceId: "device-B-uuid" },
        });
        const res2 = makeRes();
        const next2 = makeNext();
        await login(req2, res2.res, next2.next);

        const err = next2.getError();
        assert.ok(err instanceof ApiError);
        assert.equal(err.statusCode, 409);
        assert.equal(err.code, "ACTIVE_SESSION_EXISTS");
        const details = err.details as {
          deviceLabel: string;
          lastActiveAt: string;
          hasActiveStudySession: boolean;
          switchesUsedToday: number;
          maxSwitchesPerDay: number;
        };
        assert.equal(details.deviceLabel, "iPhone · Safari");
        assert.equal(details.hasActiveStudySession, true);
        assert.equal(details.switchesUsedToday, 0);
        assert.equal(details.maxSwitchesPerDay, MAX_DAILY_TAKEOVERS);
        assert.equal(userState.tokenVersion, versionBefore);
      }
    )
  );
});

test("4. Retrying with forceTakeover returns 200, increments tokenVersion, revokes previous token with replacedByDevice, and reports switchesUsedToday", async () => {
  resetDeviceSessionStoreForTests();
  invalidateAccountState(STUDENT_ID);
  const userState = makeMockUser();

  await withJwtSecret(() =>
    withPrismaStubs(createAuthPrismaStubs(userState), async () => {
      // Device A logs in
      const reqA = makeReq({
        headers: { "user-agent": UA_IPHONE_SAFARI },
        body: { email: userState.email, password: PASSWORD, deviceId: "device-A-uuid" },
      });
      const resA = makeRes();
      const nextA = makeNext();
      await login(reqA, resA.res, nextA.next);
      assert.equal(resA.getStatus(), 200);
      const tokenA = (resA.getBody() as { accessToken: string }).accessToken;

      // Device B forces takeover
      const reqB = makeReq({
        headers: { "user-agent": UA_WINDOWS_CHROME },
        body: {
          email: userState.email,
          password: PASSWORD,
          deviceId: "device-B-uuid",
          forceTakeover: true,
        },
      });
      const resB = makeRes();
      const nextB = makeNext();
      await login(reqB, resB.res, nextB.next);

      assert.equal(nextB.getError(), null);
      assert.equal(resB.getStatus(), 200);
      assert.equal(userState.tokenVersion, 2);

      const bodyB = resB.getBody() as {
        accessToken: string;
        switchesUsedToday: number;
        maxSwitchesPerDay: number;
        takeoverWarning: boolean;
      };
      assert.ok(bodyB.accessToken);
      assert.equal(bodyB.switchesUsedToday, 1);
      assert.equal(bodyB.maxSwitchesPerDay, MAX_DAILY_TAKEOVERS);
      assert.equal(bodyB.takeoverWarning, false);

      // Device A's previous token is immediately revoked with replacedByDevice
      const authReqA = makeReq({
        headers: {
          authorization: `Bearer ${tokenA}`,
          "user-agent": UA_IPHONE_SAFARI,
        },
      });
      const authResA = makeRes();
      const authNextA = makeNext();
      await requireAuth(authReqA, authResA.res, authNextA.next);

      const authErr = authNextA.getError();
      assert.ok(authErr instanceof ApiError);
      assert.equal(authErr.statusCode, 401);
      assert.equal(authErr.code, "TOKEN_REVOKED");
      assert.deepEqual(authErr.details, { replacedByDevice: "Windows · Chrome" });
    })
  );
});

test("5. Exceeding 5 forced takeovers in 24h returns 429 TOO_MANY_DEVICE_SWITCHES and alerts admins", async () => {
  resetDeviceSessionStoreForTests();
  invalidateAccountState(STUDENT_ID);
  const userState = makeMockUser();
  const adminNotifications: Array<{ userId: string; title: string; body: string }> = [];

  await withJwtSecret(() =>
    withPrismaStubs(
      createAuthPrismaStubs(userState, { adminNotifications }),
      async () => {
        // Initial login on device 0
        const initReq = makeReq({
          headers: { "user-agent": UA_IPHONE_SAFARI },
          body: { email: userState.email, password: PASSWORD, deviceId: "device-0" },
        });
        const initRes = makeRes();
        const initNext = makeNext();
        await login(initReq, initRes.res, initNext.next);
        assert.equal(initRes.getStatus(), 200);

        // Perform 5 allowed forced takeovers
        for (let i = 1; i <= MAX_DAILY_TAKEOVERS; i++) {
          const req = makeReq({
            headers: { "user-agent": i % 2 === 0 ? UA_IPHONE_SAFARI : UA_ANDROID_CHROME },
            body: {
              email: userState.email,
              password: PASSWORD,
              deviceId: `device-${i}`,
              forceTakeover: true,
            },
          });
          const res = makeRes();
          const next = makeNext();
          await login(req, res.res, next.next);
          assert.equal(next.getError(), null);
          assert.equal(res.getStatus(), 200);
          const body = res.getBody() as { switchesUsedToday: number; takeoverWarning: boolean };
          assert.equal(body.switchesUsedToday, i);
          assert.equal(body.takeoverWarning, i >= 4);
        }

        // 6th takeover must be rejected with 429
        const blockedReq = makeReq({
          headers: { "user-agent": UA_WINDOWS_CHROME },
          body: {
            email: userState.email,
            password: PASSWORD,
            deviceId: "device-6",
            forceTakeover: true,
          },
        });
        const blockedRes = makeRes();
        const blockedNext = makeNext();
        await login(blockedReq, blockedRes.res, blockedNext.next);

        const err = blockedNext.getError();
        assert.ok(err instanceof ApiError);
        assert.equal(err.statusCode, 429);
        assert.equal(err.code, "TOO_MANY_DEVICE_SWITCHES");
        const details = err.details as { nextAllowedAt: string; maxSwitchesPerDay: number };
        assert.ok(details.nextAllowedAt);
        assert.equal(details.maxSwitchesPerDay, MAX_DAILY_TAKEOVERS);
        assert.equal(adminNotifications.length, 1);
        assert.equal(adminNotifications[0].userId, ADMIN_ID);
        assert.match(adminNotifications[0].title, /partage suspecte/i);
      }
    )
  );
});

test("6. POST /api/auth/logout clears active session so next login on another device succeeds without 409", async () => {
  resetDeviceSessionStoreForTests();
  invalidateAccountState(STUDENT_ID);
  const userState = makeMockUser();

  await withJwtSecret(() =>
    withPrismaStubs(createAuthPrismaStubs(userState), async () => {
      // Device A logs in
      const reqA = makeReq({
        headers: { "user-agent": UA_IPHONE_SAFARI },
        body: { email: userState.email, password: PASSWORD, deviceId: "device-A-uuid" },
      });
      const resA = makeRes();
      const nextA = makeNext();
      await login(reqA, resA.res, nextA.next);
      assert.equal(resA.getStatus(), 200);

      // Device A logs out
      const logoutReq = makeReq({
        auth: { userId: STUDENT_ID, tokenVersion: userState.tokenVersion, roles: ["student_free"] },
      });
      const logoutRes = makeRes();
      const logoutNext = makeNext();
      await logout(logoutReq, logoutRes.res, logoutNext.next);

      assert.equal(logoutNext.getError(), null);
      assert.equal(logoutRes.getStatus(), 200);
      assert.deepEqual(logoutRes.getBody(), { ok: true });
      assert.equal(userState.lastActiveAt, null);

      // Device B logs in without forceTakeover -> 200 cleanly
      const reqB = makeReq({
        headers: { "user-agent": UA_WINDOWS_CHROME },
        body: { email: userState.email, password: PASSWORD, deviceId: "device-B-uuid" },
      });
      const resB = makeRes();
      const nextB = makeNext();
      await login(reqB, resB.res, nextB.next);

      assert.equal(nextB.getError(), null);
      assert.equal(resB.getStatus(), 200);
    })
  );
});

test("7. Admin and super_admin accounts are exempt from 409 and 429 single-device limits", async () => {
  for (const role of ["admin", "super_admin"]) {
    resetDeviceSessionStoreForTests();
    invalidateAccountState(ADMIN_ID);
    const adminState = makeMockUser({
      id: ADMIN_ID,
      email: `${role}@hamame.app`,
      roles: [role],
      lastActiveAt: new Date(),
    });

    await withJwtSecret(() =>
      withPrismaStubs(createAuthPrismaStubs(adminState), async () => {
        for (let i = 0; i < MAX_DAILY_TAKEOVERS + 3; i++) {
          const req = makeReq({
            headers: { "user-agent": UA_WINDOWS_CHROME },
            body: {
              email: adminState.email,
              password: PASSWORD,
              deviceId: `admin-device-${i}`,
            },
          });
          const res = makeRes();
          const next = makeNext();
          await login(req, res.res, next.next);

          assert.equal(next.getError(), null, `${role} should never receive an error`);
          assert.equal(res.getStatus(), 200);
        }
      })
    );
  }
});

test("8. Google confirm-takeover accepts valid 2-minute takeover token and increments tokenVersion", async () => {
  resetDeviceSessionStoreForTests();
  invalidateAccountState(STUDENT_ID);
  const userState = makeMockUser({ lastActiveAt: new Date() });

  await withJwtSecret(() =>
    withPrismaStubs(createAuthPrismaStubs(userState), async () => {
      const takeoverToken = signGoogleTakeoverToken(STUDENT_ID);
      const req = makeReq({
        headers: { "user-agent": UA_ANDROID_CHROME },
        body: { takeoverToken, deviceId: "google-device-B" },
      });
      const res = makeRes();
      const next = makeNext();
      await confirmGoogleTakeover(req, res.res, next.next);

      assert.equal(next.getError(), null);
      assert.equal(res.getStatus(), 200);
      assert.equal(userState.tokenVersion, 2);
      const body = res.getBody() as {
        accessToken: string;
        switchesUsedToday: number;
        maxSwitchesPerDay: number;
      };
      assert.ok(body.accessToken);
      assert.equal(body.switchesUsedToday, 1);
      assert.equal(body.maxSwitchesPerDay, MAX_DAILY_TAKEOVERS);
    })
  );
});
