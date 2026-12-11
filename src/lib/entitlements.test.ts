import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import {
  checkRequestedFacultyAccess,
  computeDailyQuestionPolicy,
  isQuestionEntitled,
  resolvePremiumScope,
  type UserEntitlements,
} from "./entitlements";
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
        findFirst: async () => ({
          id: "sub-1",
          facultyId: "fac-alger",
          yearId: "year-res",
          currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
          faculty: { slug: "fac-alger" },
          plan: { name: "premium", features: { residanatAllFaculties: true } },
        }),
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
        findFirst: async () => ({
          id: "sub-2",
          facultyId: null,
          yearId: null,
          currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
          faculty: null,
          plan: { name: "premium", features: {} },
        }),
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
