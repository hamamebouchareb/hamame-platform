import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import {
  checkRequestedFacultyAccess,
  computeDailyQuestionPolicy,
  isQuestionEntitled,
  premiumCoversResource,
  resolvePremiumScope,
  type UserEntitlements,
} from "./entitlements";
import { isQuestionAllowedForUser } from "./pack-scope";
import { requireAuth } from "../middleware/auth";
import questionsRouter from "../routes/questions.routes";

describe("computeDailyQuestionPolicy", () => {
  it("ignores retired unlimitedFreeAccess beta flag on free plan so UI and session enforcement agree", () => {
    const policy = computeDailyQuestionPolicy({
      freePlanFeatures: { dailyQuestionLimit: 20, unlimitedFreeAccess: true },
    });
    assert.deepEqual(policy, { limit: 20, isUnlimited: false });
  });

  it("applies per-user dailyQuestionLimitOverride (e.g. 39)", () => {
    const policy = computeDailyQuestionPolicy({
      freePlanFeatures: { dailyQuestionLimit: 20 },
      userOverride: { dailyQuestionLimitOverride: 39, unlimitedQuestionsOverride: false },
    });
    assert.deepEqual(policy, { limit: 39, isUnlimited: false });
  });

  it("applies per-user unlimitedQuestionsOverride", () => {
    const policy = computeDailyQuestionPolicy({
      freePlanFeatures: { dailyQuestionLimit: 20 },
      userOverride: { dailyQuestionLimitOverride: null, unlimitedQuestionsOverride: true },
    });
    assert.deepEqual(policy, { limit: 20, isUnlimited: true });
  });
});

describe("resolvePremiumScope", () => {
  it("propagates residanatAllFaculties as allResidanatFaculties", async () => {
    const fakeClient = {
      userRole: { findFirst: async () => null },
      subscription: {
        findMany: async () => [
          {
            id: "sub-1",
            facultyId: "fac-alger",
            yearId: "year-res",
            currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
            faculty: { slug: "fac-alger" },
            plan: { name: "premium", features: { residanatAllFaculties: true } },
          },
        ],
      },
    } as unknown as PrismaClient;

    const scope = await resolvePremiumScope(fakeClient, "user-1");
    assert.ok(scope);
    assert.equal(scope.allResidanatFaculties, true);
    assert.equal(scope.yearId, "year-res");
  });

  it("fails closed when subscription has no city faculty and profile faculty is generic medicine", async () => {
    const fakeClient = {
      userRole: { findFirst: async () => null },
      subscription: {
        findMany: async () => [
          {
            id: "sub-2",
            facultyId: null,
            yearId: null,
            currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
            faculty: null,
            plan: { name: "premium", features: {} },
          },
        ],
      },
      user: {
        findUnique: async () => ({
          facultyId: "med-fac-uuid",
          yearId: "y1-uuid",
          faculty: { slug: "medicine" },
        }),
      },
    } as unknown as PrismaClient;

    const scope = await resolvePremiumScope(fakeClient, "user-2");
    assert.equal(scope, null);
  });

  it("unlocks every active paid pack when a student owns several (faculty, year) packs", async () => {
    const fakeClient = {
      userRole: { findFirst: async () => null },
      subscription: {
        findMany: async () => [
          {
            id: "sub-y1-setif",
            facultyId: "fac-setif-uuid",
            yearId: "y1-setif",
            currentPeriodEnd: new Date("2027-06-01T00:00:00.000Z"),
            faculty: { id: "fac-setif-uuid", slug: "fac-setif", name: "Faculté de Médecine de Sétif" },
            year: { id: "y1-setif", label: "Year 1", faculty: null },
            plan: { name: "premium", features: {} },
          },
          {
            id: "sub-res-alger",
            facultyId: "fac-alger-uuid",
            yearId: "res-alger",
            currentPeriodEnd: new Date("2027-03-01T00:00:00.000Z"),
            faculty: { id: "fac-alger-uuid", slug: "fac-alger", name: "Faculté de Médecine d'Alger" },
            year: { id: "res-alger", label: "Résidanat", faculty: null },
            plan: { name: "premium", features: {} },
          },
        ],
      },
    } as unknown as PrismaClient;

    const scope = await resolvePremiumScope(fakeClient, "user-3");
    assert.ok(scope);
    // Backward-compatible top-level fields mirror the latest-ending pack.
    assert.equal(scope.subscriptionId, "sub-y1-setif");
    assert.equal(scope.packAccess?.packKey, "externat-y1");
    assert.deepEqual(
      scope.packAccesses.map((pa) => `${pa.packKey}:${pa.facultySlug}`),
      ["externat-y1:fac-setif", "residanat-fac-alger:fac-alger"]
    );
    assert.equal(scope.packs.length, 2);

    const configs = new Map();
    const y1Setif = { yearLabel: "Year 1", facultyId: null, examYear: null, sittingLabel: "Sétif 2023", category: null };
    const resAlger = {
      yearLabel: "Résidanat",
      facultyId: "fac-alger-uuid",
      facultySlug: "fac-alger",
      examYear: null,
      sittingLabel: null,
      category: null,
    };
    const y2Setif = { ...y1Setif, yearLabel: "Year 2" };
    assert.equal(isQuestionAllowedForUser(y1Setif, scope.packAccesses, configs), true);
    assert.equal(isQuestionAllowedForUser(resAlger, scope.packAccesses, configs), true);
    assert.equal(isQuestionAllowedForUser(y2Setif, scope.packAccesses, configs), false);
    // Single-pack callers keep the old behaviour.
    assert.equal(isQuestionAllowedForUser(resAlger, scope.packAccess, configs), false);

    assert.equal(premiumCoversResource(scope, { facultyId: "fac-alger-uuid", yearId: "res-alger" }), true);
    assert.equal(premiumCoversResource(scope, { facultyId: "fac-setif-uuid", yearId: "y1-setif" }), true);
    assert.equal(premiumCoversResource(scope, { facultyId: "fac-oran-uuid", yearId: "y3-oran" }), false);
  });
});

describe("strict (Faculty AND Year) tuple entitlements", () => {
  const externatY1SetifEnt: UserEntitlements = {
    isFullPro: false,
    grants: [
      {
        kind: "externat_year_faculty",
        yearIds: ["y1-med"],
        yearLabel: "Year 1",
        sittingFaculty: "Sétif",
        moduleIds: [],
      },
    ],
    unlockedYearIds: ["y1-med"],
    unlockedModuleIds: [],
    unlockedFacultyIds: [],
    unlockedSittingFaculties: ["Sétif"],
    dailyQuotaRemaining: 20,
    dailyQuotaLimit: 20,
    dailyQuotaUsed: 0,
    canUseAdvancedFilters: true,
  };

  it("Externat Year 1 Sétif unlocks Year 1 Sétif + Year 1 generic Externat ONLY", () => {
    assert.equal(
      isQuestionEntitled(externatY1SetifEnt, { yearId: "y1-med", sittingLabel: "Sétif 2023" }),
      true
    );
    assert.equal(
      isQuestionEntitled(externatY1SetifEnt, { yearId: "y1-med", sittingLabel: null }),
      true
    );
    // Blocks Year 2 Sétif, Year 2 generic Externat, Year 1 Alger, and Résidanat Sétif
    assert.equal(
      isQuestionEntitled(externatY1SetifEnt, { yearId: "y2-med", sittingLabel: "Sétif 2023" }),
      false
    );
    assert.equal(
      isQuestionEntitled(externatY1SetifEnt, { yearId: "y2-med", sittingLabel: null }),
      false
    );
    assert.equal(
      isQuestionEntitled(externatY1SetifEnt, { yearId: "y1-med", sittingLabel: "Alger 2023" }),
      false
    );
    assert.equal(
      isQuestionEntitled(externatY1SetifEnt, {
        yearId: "res-setif",
        yearLabel: "Résidanat",
        facultyId: "fac-setif-uuid",
        sittingLabel: "Sétif 2023",
      }),
      false
    );

    assert.equal(
      checkRequestedFacultyAccess(externatY1SetifEnt, { yearLabel: "Year 1", sittingFaculties: ["Sétif"] }),
      null
    );
    assert.ok(
      checkRequestedFacultyAccess(externatY1SetifEnt, { yearLabel: "Year 2", sittingFaculties: ["Sétif"] }) !== null
    );
    assert.ok(
      checkRequestedFacultyAccess(externatY1SetifEnt, { yearLabel: "Résidanat", facultyIds: ["fac-setif-uuid"] }) !==
        null
    );
  });

  it("Free user is allowed on Free Externat and Annales Gratuit with explanations locked", () => {
    const freeEnt: UserEntitlements = {
      isFullPro: false,
      grants: [],
      unlockedYearIds: [],
      unlockedModuleIds: [],
      unlockedFacultyIds: [],
      unlockedSittingFaculties: [],
      dailyQuotaRemaining: 20,
      dailyQuotaLimit: 20,
      dailyQuotaUsed: 0,
      canUseAdvancedFilters: false,
    };

    assert.equal(checkRequestedFacultyAccess(freeEnt, { yearLabel: "Year 1" }), null);
    assert.equal(checkRequestedFacultyAccess(freeEnt, { packKey: "externat-y3", yearLabel: "Year 3" }), null);
    assert.equal(
      checkRequestedFacultyAccess(freeEnt, { packKey: "annales-national", yearLabel: "Résidanat", hasExamYear: true }),
      null
    );
    assert.ok(
      checkRequestedFacultyAccess(freeEnt, { yearLabel: "Résidanat", facultyIds: ["fac-alger-uuid"] }) !== null
    );
    assert.equal(isQuestionEntitled(freeEnt, { yearId: "y1-med", sittingLabel: "Sétif 2023" }), false);
  });
});

describe("GET /api/questions auth gate", () => {
  it("requires requireAuth middleware on /questions", () => {
    const layer = (
      questionsRouter as unknown as {
        stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } }>;
      }
    ).stack.find((entry) => entry.route?.path === "/questions" && entry.route.methods.get);
    assert.ok(layer?.route);
    const handles = layer.route.stack.map((s) => s.handle);
    assert.ok(handles.includes(requireAuth), "GET /questions must include requireAuth");
  });
});
