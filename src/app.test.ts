import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import type { Request, Response } from "express";
import { createApp } from "./app";
import { ApiError } from "./lib/errors";
import { prisma } from "./lib/prisma";
import { validateBody } from "./middleware/validate";
import { createSessionSchema } from "./routes/sessions.routes";
import { updateProfileSchema } from "./routes/users.routes";

process.env.JWT_SECRET = "unit-test-secret";
process.env.PROXY_SHARED_SECRET = "test-proxy-secret";

let server: Server;
let base: string;
const originalFindFirst = prisma.user.findFirst;

before(async () => {
  const passwordHash = await bcrypt.hash("correct-password", 4);
  // Every account exists, with the same password. No database is contacted.
  (prisma.user as unknown as { findFirst: unknown }).findFirst = async () => ({
    id: "u1",
    status: "active",
    suspendedUntil: null,
    passwordHash,
  });
  server = createApp().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(() => {
  (prisma.user as unknown as { findFirst: unknown }).findFirst = originalFindFirst;
  server.close();
  server.closeAllConnections();
});

let nextIp = 0;
/** Each call comes from a new client IP, like an attacker rotating addresses. */
async function post(path: string, body: unknown) {
  nextIp += 1;
  const response = await fetch(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-proxy-secret": "test-proxy-secret",
      "x-client-ip": `198.51.100.${nextIp}`,
    },
    body: JSON.stringify(body),
  });
  const json = (await response.json()) as { error?: { code: string; message: string } };
  return { status: response.status, code: json.error?.code, message: json.error?.message, headers: response.headers };
}

for (const [label, target, other] of [
  ["email", { email: "victim@example.dz" }, { email: "classmate@example.dz" }],
  ["phone", { phone: "0555123456" }, { phone: "0555999999" }],
] as const) {
  test(`login by ${label}: blocked after 10 failures from different IPs, other accounts unaffected`, async () => {
    for (let i = 0; i < 10; i++) {
      const failed = await post("/auth/login", { ...target, password: "wrong" });
      assert.equal(failed.status, 401);
    }
    const blocked = await post("/auth/login", { ...target, password: "wrong" });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.code, "RATE_LIMITED");
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);

    const classmate = await post("/auth/login", { ...other, password: "wrong" });
    assert.equal(classmate.status, 401);
  });
}

test("a body over 256 KB is refused on unauthenticated routes", async () => {
  const big = await post("/auth/login", { email: "a@example.dz", password: "x".repeat(300 * 1024) });
  assert.equal(big.status, 413);
  assert.equal(big.code, "PAYLOAD_TOO_LARGE");
});

test("upload routes ask for a login before reading a large body", async () => {
  const receiptBase64 = "x".repeat(300 * 1024);
  for (const path of ["/wallet/transfer-deposits", "/packs/externat-y1/orders"]) {
    const anonymous = await post(path, { receiptBase64 });
    assert.equal(anonymous.status, 401, path);
  }
});

test("registration refuses a name over 80 characters with 400", async () => {
  const result = await post("/auth/register", {
    email: "long@example.dz",
    password: "long-enough",
    fullName: "a".repeat(81),
  });
  assert.equal(result.status, 400);
  assert.match(result.message ?? "", /fullName/);
});

function validationStatus(schema: Parameters<typeof validateBody>[0], body: unknown): number {
  let status = 200;
  validateBody(schema)({ body } as Request, {} as Response, (err?: unknown) => {
    if (err instanceof ApiError) status = err.statusCode;
  });
  return status;
}

test("session names are capped at 120 characters", () => {
  const session = (name: string) => ({ name, mode: "practice", size: 20 });
  assert.equal(validationStatus(createSessionSchema, session("a".repeat(120))), 200);
  assert.equal(validationStatus(createSessionSchema, session("a".repeat(121))), 400);
  assert.equal(validationStatus(createSessionSchema, session("   ")), 400);
});

test("profile edits cap free text and normalize the phone number", () => {
  assert.equal(validationStatus(updateProfileSchema, { fullName: "a".repeat(80) }), 200);
  assert.equal(validationStatus(updateProfileSchema, { fullName: "a".repeat(81) }), 400);
  assert.equal(validationStatus(updateProfileSchema, { university: "a".repeat(121) }), 400);
  assert.equal(validationStatus(updateProfileSchema, { wilaya: "a".repeat(81) }), 400);
  assert.equal(validationStatus(updateProfileSchema, { fullName: null, phone: null }), 200);
  assert.equal(updateProfileSchema.parse({ phone: "+213 555 12 34 56" }).phone, "0555123456");
});
