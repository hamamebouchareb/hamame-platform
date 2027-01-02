import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { normalizeEmail } from "./normalize-email";
import { normalizePhone } from "./normalize-phone";
import { prisma } from "./prisma";
import {
  login,
  loginSchema,
  register,
  registerSchema,
} from "../routes/auth.routes";

describe("normalizeEmail", () => {
  it("trims padding and lowercases", () => {
    assert.equal(normalizeEmail("  ALICE@Example.DZ "), "alice@example.dz");
  });

  it("leaves an already-clean address alone", () => {
    assert.equal(normalizeEmail("bob@example.dz"), "bob@example.dz");
  });
});

describe("normalizePhone & phone auth", () => {
  it("strips spaces/punctuation and normalizes +213 / 00213 to leading 0", () => {
    assert.equal(normalizePhone("+213 555-12-34-56"), "0555123456");
    assert.equal(normalizePhone("00213 (555) 12.34.56"), "0555123456");
    assert.equal(normalizePhone("0555 12 34 56"), "0555123456");
    assert.equal(normalizePhone("+2130555123456"), "0555123456");
  });

  it("registering with '0555 12 34 56' and logging in with '+213555123456' succeeds", async () => {
    const storedUsers: Array<{
      id: string;
      email: string | null;
      phone: string | null;
      passwordHash: string;
      fullName: string;
      facultyId: string | null;
      yearId: string | null;
      university: string | null;
      wilaya: string | null;
      status: string;
      suspendedUntil: Date | null;
      emailVerifiedAt: Date | null;
      phoneVerifiedAt: Date | null;
      tokenVersion: number;
      createdAt: Date;
    }> = [];

    const target = prisma as unknown as Record<string, unknown>;
    const prevJwtSecret = process.env.JWT_SECRET;
    if (!process.env.JWT_SECRET) {
      process.env.JWT_SECRET = "test-jwt-secret-for-unit-tests-only-32chars";
    }
    const prevUser = Object.getOwnPropertyDescriptor(target, "user");
    const prevRole = Object.getOwnPropertyDescriptor(target, "role");
    const prevUserRole = Object.getOwnPropertyDescriptor(target, "userRole");

    Object.defineProperty(target, "user", {
      configurable: true,
      writable: true,
      value: {
        findFirst: async ({ where }: { where: { OR?: Array<{ phone?: { in?: string[] } }> } }) => {
          const phoneClauses = (where.OR ?? []).flatMap((c) => c.phone?.in ?? []);
          return storedUsers.find((u) => u.phone !== null && phoneClauses.includes(u.phone)) ?? null;
        },
        create: async ({ data }: { data: { email?: string; phone?: string; passwordHash: string; fullName: string } }) => {
          const row = {
            id: "11111111-1111-4111-8111-111111111111",
            email: data.email ?? null,
            phone: data.phone ?? null,
            passwordHash: data.passwordHash,
            fullName: data.fullName,
            facultyId: null,
            yearId: null,
            university: null,
            wilaya: null,
            status: "active",
            suspendedUntil: null,
            emailVerifiedAt: null,
            phoneVerifiedAt: null,
            tokenVersion: 1,
            createdAt: new Date("2026-12-23T00:00:00Z"),
          };
          storedUsers.push(row);
          return row;
        },
        update: async () => storedUsers[0],
      },
    });
    Object.defineProperty(target, "role", {
      configurable: true,
      writable: true,
      value: { findUnique: async () => ({ id: "role-1", name: "student_free" }) },
    });
    Object.defineProperty(target, "userRole", {
      configurable: true,
      writable: true,
      value: { create: async () => ({}), findFirst: async () => null },
    });

    try {
      const regParsed = registerSchema.parse({
        phone: "0555 12 34 56",
        password: "Password123!",
        fullName: "Test Student",
        deviceId: "test-phone-device-1",
      });
      assert.equal(regParsed.phone, "0555123456");

      let regStatus = 0;
      let regErr: unknown = null;
      const regRes = {
        status(code: number) {
          regStatus = code;
          return regRes;
        },
        json() {
          return regRes;
        },
      } as unknown as Response;
      await register(
        { body: regParsed, headers: {} } as unknown as Request,
        regRes,
        ((e?: unknown) => {
          if (e) regErr = e;
        }) as NextFunction
      );
      assert.equal(regErr, null);
      assert.equal(regStatus, 201);
      assert.equal(storedUsers[0]?.phone, "0555123456");

      const loginParsed = loginSchema.parse({
        phone: "+213555123456",
        password: "Password123!",
        deviceId: "test-phone-device-1",
      });
      assert.equal(loginParsed.phone, "0555123456");

      let loginStatus = 0;
      let loginBody: Record<string, unknown> | null = null;
      let loginErr: unknown = null;
      const loginRes = {
        status(code: number) {
          loginStatus = code;
          return loginRes;
        },
        json(payload: Record<string, unknown>) {
          loginBody = payload;
          return loginRes;
        },
      } as unknown as Response;
      await login(
        { body: loginParsed, rawPhone: "+213555123456", headers: {} } as unknown as Request,
        loginRes,
        ((e?: unknown) => {
          if (e) loginErr = e;
        }) as NextFunction
      );
      assert.equal(loginErr, null);
      assert.equal(loginStatus, 200);
      assert.ok((loginBody as { accessToken?: string } | null)?.accessToken);
    } finally {
      if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwtSecret;
      if (prevUser) Object.defineProperty(target, "user", prevUser);
      if (prevRole) Object.defineProperty(target, "role", prevRole);
      if (prevUserRole) Object.defineProperty(target, "userRole", prevUserRole);
    }
  });
});
