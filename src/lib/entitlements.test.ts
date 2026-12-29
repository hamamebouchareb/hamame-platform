import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import {
  canAccessQuestion,
  checkRequestedFacultyAccess,
  computeDailyQuestionPolicy,
  isAnnalesFreeScope,
  isFreeExternatScope,
  isQuestionEntitled,
  premiumCoversResource,
  resolvePremiumScope,
  type PremiumScope,
  type UserEntitlements,
} from "./entitlements";
import {
  areAllVisiblePacksFree,
  buildPackAccess,
  getExcludedFreeAnnalesFacultySlugs,
  getExcludedFreeResidanatFacultySlugs,
  getFreeAnnalesFacultySlugs,
  isAnyAnnalesFree,
  isPackKeyFree,
  isQuestionAllowedForUser,
  resolvePackConfig,
  resolveResidanatFacultyConfig,
  summarizeParentGroupModes,
  type PackConfigRow,
} from "./pack-scope";
import { resolvePackTarget } from "./pack-pricing";
import { requireAuth } from "../middleware/auth";
import questionsRouter from "../routes/questions.routes";

describe("computeDailyQuestionPolicy", () => {
  it("grants unlimited QCMs by default for free users, ignoring legacy dailyQuestionLimit: 20 on the free plan", () => {
    const policy = computeDailyQuestionPolicy({
      freePlanFeatures: { dailyQuestionLimit: 20, unlimitedFreeAccess: false },
    });
    assert.deepEqual(policy, { limit: 0, isUnlimited: true });
  });

  it("applies explicit per-user dailyQuestionLimitOverride (e.g. 39)", () => {
    const policy = computeDailyQuestionPolicy({
      freePlanFeatures: { dailyQuestionLimit: 20 },
      userOverride: { dailyQuestionLimitOverride: 39, unlimitedQuestionsOverride: false },
    });
    assert.deepEqual(policy, { limit: 39, isUnlimited: false });
  });

  it("applies per-user unlimitedQuestionsOverride even when dailyQuestionLimitOverride is set", () => {
    const policy = computeDailyQuestionPolicy({
      freePlanFeatures: { dailyQuestionLimit: 20 },
      userOverride: { dailyQuestionLimitOverride: 39, unlimitedQuestionsOverride: true },
    });
    assert.deepEqual(policy, { limit: 0, isUnlimited: true });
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

describe("Unified PackConfig + entitlements (Gratuit / Premium / Hidden)", () => {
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

  const adminEnt: UserEntitlements = {
    ...freeEnt,
    isFullPro: true,
    unlockedSittingFaculties: ["*"],
    canUseAdvancedFilters: true,
  };

  const adminScope: PremiumScope = {
    subscriptionId: "admin",
    planName: "Admin",
    facultyId: null,
    yearId: null,
    currentPeriodEnd: new Date("2999-01-01T00:00:00.000Z"),
    packAccess: null,
    packs: [],
    packAccesses: [],
    unrestricted: true,
    allResidanatFaculties: true,
  };

  function makeConfig(configKey: string, accessMode: PackConfigRow["accessMode"]): [string, PackConfigRow] {
    return [
      configKey,
      {
        configKey,
        accessMode,
        price1MonthDzd: null,
        price3MonthsDzd: null,
        price1YearDzd: null,
      },
    ];
  }

  const extY4AlgerQ = {
    yearId: "y4-med",
    yearLabel: "Year 4",
    moduleId: "mod-cardio",
    facultyId: "med-fac",
    facultySlug: "medicine",
    examYear: null,
    sittingLabel: "Alger 2024",
    category: "Cardiologie",
  };

  const resAlgerAnnaleQ = {
    yearId: "res-alger",
    yearLabel: "Résidanat",
    moduleId: "mod-res",
    facultyId: "fac-alger-uuid",
    facultySlug: "fac-alger",
    examYear: 2024,
    sittingLabel: "Alger 2024",
    category: "Cardiologie",
  };

  it("Free pack unlocks BOTH questions AND explanations for non-paid users", () => {
    const configs = new Map<string, PackConfigRow>([makeConfig("externat-y4", "free")]);

    assert.equal(isPackKeyFree(configs, "externat-y4"), true);
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: extY4AlgerQ }),
      true
    );
    assert.equal(
      checkRequestedFacultyAccess(
        freeEnt,
        { packKey: "externat-y4", yearLabel: "Year 4", sittingFaculty: "Alger" },
        configs
      ),
      null
    );
    assert.equal(
      isFreeExternatScope(freeEnt, { packKey: "externat-y4", yearLabel: "Year 4" }, configs),
      true
    );
  });

  it("Premium pack blocks non-paid users (questions & explanations) and unlocks for matching paid pack holder", () => {
    const configs = new Map<string, PackConfigRow>([makeConfig("externat-y4", "premium")]);

    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: extY4AlgerQ }),
      false
    );
    assert.equal(
      isFreeExternatScope(freeEnt, { packKey: "externat-y4", yearLabel: "Year 4" }, configs),
      false
    );
    assert.ok(
      checkRequestedFacultyAccess(
        freeEnt,
        { packKey: "externat-y4", yearLabel: "Year 4", sittingFaculty: "Alger" },
        configs
      ) !== null
    );

    const paidPackAccess = buildPackAccess({
      facultyId: "fac-alger-uuid",
      facultySlug: "fac-alger",
      facultyName: "Faculté de Médecine d'Alger",
      yearLabel: "Year 4",
    })!;
    const paidScope: PremiumScope = {
      subscriptionId: "sub-y4-alger",
      planName: "Externat Y4",
      facultyId: "fac-alger-uuid",
      yearId: "y4-med",
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
      packAccess: paidPackAccess,
      packs: [],
      packAccesses: [paidPackAccess],
    };
    const paidEnt: UserEntitlements = {
      ...freeEnt,
      grants: [
        {
          kind: "externat_year_faculty",
          yearIds: ["y4-med"],
          yearLabel: "Year 4",
          sittingFaculty: "Alger",
          moduleIds: [],
        },
      ],
      unlockedYearIds: ["y4-med"],
      unlockedSittingFaculties: ["Alger"],
      canUseAdvancedFilters: true,
    };

    assert.equal(
      canAccessQuestion({ userEnt: paidEnt, premiumScope: paidScope, configsMap: configs, q: extY4AlgerQ }),
      true
    );
  });

  it("Hidden pack blocks non-paid users (and does not leak via annales-national) while allowing admins", () => {
    const configs = new Map<string, PackConfigRow>([
      makeConfig("externat-y4", "hidden"),
      makeConfig("residanat-fac-alger", "hidden"),
    ]);

    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: extY4AlgerQ }),
      false
    );
    assert.equal(
      checkRequestedFacultyAccess(freeEnt, { packKey: "externat-y4", yearLabel: "Year 4" }, configs),
      "Ce pack n'est pas disponible."
    );

    // Hidden residanat-fac-alger must NOT leak via default-free annales-national
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: resAlgerAnnaleQ }),
      false
    );
    assert.equal(
      isQuestionAllowedForUser(resAlgerAnnaleQ, [], configs),
      false
    );

    // Admins still have full access
    assert.equal(
      canAccessQuestion({ userEnt: adminEnt, premiumScope: adminScope, configsMap: configs, q: extY4AlgerQ }),
      true
    );
    assert.equal(
      canAccessQuestion({ userEnt: adminEnt, premiumScope: adminScope, configsMap: configs, q: resAlgerAnnaleQ }),
      true
    );
    assert.equal(
      checkRequestedFacultyAccess(adminEnt, { packKey: "externat-y4", yearLabel: "Year 4" }, configs),
      null
    );
  });

  it("Turning annales-national to premium blocks non-paid users across isAnnalesFreeScope, canAccessQuestion, and faculty check", () => {
    const configs = new Map<string, PackConfigRow>([makeConfig("annales-national", "premium")]);

    assert.equal(isAnyAnnalesFree(configs), false);
    assert.equal(isAnnalesFreeScope({ packKey: "annales-national" }, configs), false);
    assert.equal(isAnnalesFreeScope({ packKey: "annales-fac-alger" }, configs), false);
    assert.equal(isAnnalesFreeScope({ hasExamYear: true, yearLabel: "Résidanat" }, configs), false);
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: resAlgerAnnaleQ }),
      false
    );
    assert.ok(
      checkRequestedFacultyAccess(
        freeEnt,
        { packKey: "annales-national", yearLabel: "Résidanat", hasExamYear: true },
        configs
      ) !== null
    );
  });

  it("Free annales-national cannot bypass access checks for a locked externat-y4 question", () => {
    const configs = new Map<string, PackConfigRow>([
      makeConfig("annales-national", "free"),
      makeConfig("externat-y4", "premium"),
    ]);

    assert.equal(isAnnalesFreeScope({ packKey: "annales-national" }, configs), true);
    // Even if a request passes packKey: "annales-national", every candidate question is still
    // checked with isQuestionAllowedForUser / canAccessQuestion — externat-y4 must be denied!
    assert.equal(isQuestionAllowedForUser(extY4AlgerQ, [], configs), false);
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: extY4AlgerQ }),
      false
    );
  });

  it("areAllVisiblePacksFree ignores hidden packs and requires all visible packs to be free", () => {
    const allFreeConfigs = new Map<string, PackConfigRow>([
      makeConfig("annales-national", "free"),
      makeConfig("externat-y1", "free"),
      makeConfig("externat-y2", "free"),
      makeConfig("externat-y3", "free"),
      makeConfig("externat-y4", "free"),
      makeConfig("externat-y5", "free"),
      makeConfig("externat-y6", "free"),
      makeConfig("residanat-national", "free"),
      makeConfig("residanat-fac-alger", "free"),
      makeConfig("residanat-fac-oran", "hidden"),
    ]);
    assert.equal(areAllVisiblePacksFree(allFreeConfigs, ["fac-alger", "fac-oran"]), true);

    const onePremium = new Map(allFreeConfigs);
    onePremium.set(...makeConfig("externat-y6", "premium"));
    assert.equal(areAllVisiblePacksFree(onePremium, ["fac-alger", "fac-oran"]), false);
  });

  const resSetifAnnaleQ = {
    yearId: "res-setif",
    yearLabel: "Résidanat",
    moduleId: "mod-res-setif",
    facultyId: "fac-setif-uuid",
    facultySlug: "fac-setif",
    examYear: 2024,
    sittingLabel: "Sétif 2024",
    category: "Cardiologie",
  };

  const extY1AlgerQ = {
    yearId: "y1-med",
    yearLabel: "Year 1",
    moduleId: "mod-anat",
    facultyId: "med-fac",
    facultySlug: "medicine",
    examYear: null,
    sittingLabel: "Alger 2024",
    category: "Anatomie",
  };

  const extY1SetifQ = { ...extY1AlgerQ, sittingLabel: "Sétif 2024" };
  const extY2SetifQ = { ...extY1SetifQ, yearId: "y2-med", yearLabel: "Year 2" };
  const extY3SetifQ = { ...extY1SetifQ, yearId: "y3-med", yearLabel: "Year 3" };

  it("1. annales-national=free + annales-fac-setif=premium excludes Sétif for free users, keeps Alger free, unlocks for Sétif buyer", () => {
    const configs = new Map<string, PackConfigRow>([
      makeConfig("annales-national", "free"),
      makeConfig("annales-fac-setif", "premium"),
    ]);

    assert.deepEqual(getExcludedFreeAnnalesFacultySlugs(configs), ["fac-setif"]);
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: resSetifAnnaleQ }),
      false
    );
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: resAlgerAnnaleQ }),
      true
    );

    const setifResPack = buildPackAccess({
      facultyId: "fac-setif-uuid",
      facultySlug: "fac-setif",
      facultyName: "Faculté de Médecine de Sétif",
      yearLabel: "Résidanat",
    })!;
    const setifBuyerScope: PremiumScope = {
      subscriptionId: "sub-res-setif",
      planName: "Résidanat Sétif",
      facultyId: "fac-setif-uuid",
      yearId: "res-setif",
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
      packAccess: setifResPack,
      packs: [],
      packAccesses: [setifResPack],
    };
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: setifBuyerScope, configsMap: configs, q: resSetifAnnaleQ }),
      true
    );
  });

  it("2. annales-national=free + residanat-fac-setif=hidden blocks Sétif completely with no leak", () => {
    const configs = new Map<string, PackConfigRow>([
      makeConfig("annales-national", "free"),
      makeConfig("residanat-fac-setif", "hidden"),
    ]);

    assert.deepEqual(getExcludedFreeAnnalesFacultySlugs(configs), ["fac-setif"]);
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: resSetifAnnaleQ }),
      false
    );
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: resAlgerAnnaleQ }),
      true
    );
  });

  it("3. annales-national=premium + annales-fac-alger=free allows Alger Annales and blocks Sétif Annales", () => {
    const configs = new Map<string, PackConfigRow>([
      makeConfig("annales-national", "premium"),
      makeConfig("annales-fac-alger", "free"),
    ]);

    assert.deepEqual(getFreeAnnalesFacultySlugs(configs), ["fac-alger"]);
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: resAlgerAnnaleQ }),
      true
    );
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: resSetifAnnaleQ }),
      false
    );
  });

  it("4. externat-y1=free + externat-y1:fac-setif=premium allows Alger Y1 and blocks Sétif Y1 until purchased", () => {
    const configs = new Map<string, PackConfigRow>([
      makeConfig("externat-y1", "free"),
      makeConfig("externat-y1:fac-setif", "premium"),
    ]);

    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: extY1AlgerQ }),
      true
    );
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: extY1SetifQ }),
      false
    );

    const setifY1Pack = buildPackAccess({
      facultyId: "fac-setif-uuid",
      facultySlug: "fac-setif",
      facultyName: "Faculté de Médecine de Sétif",
      yearLabel: "Year 1",
    })!;
    const setifY1Scope: PremiumScope = {
      subscriptionId: "sub-y1-setif",
      planName: "Externat Y1 Sétif",
      facultyId: "fac-setif-uuid",
      yearId: "y1-med",
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
      packAccess: setifY1Pack,
      packs: [],
      packAccesses: [setifY1Pack],
    };
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: setifY1Scope, configsMap: configs, q: extY1SetifQ }),
      true
    );
  });

  it("5. externat-y1=premium + externat-y1:fac-setif=free allows Sétif Y1 and blocks Alger Y1", () => {
    const configs = new Map<string, PackConfigRow>([
      makeConfig("externat-y1", "premium"),
      makeConfig("externat-y1:fac-setif", "free"),
    ]);

    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: extY1SetifQ }),
      true
    );
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: null, configsMap: configs, q: extY1AlgerQ }),
      false
    );
  });

  it("6. Multi-pack ownership: owning externat-y1 + externat-y2 (Sétif) unlocks both while externat-y3 stays locked", () => {
    const configs = new Map<string, PackConfigRow>();
    const y1Setif = buildPackAccess({
      facultyId: "fac-setif-uuid",
      facultySlug: "fac-setif",
      facultyName: "Faculté de Médecine de Sétif",
      yearLabel: "Year 1",
    })!;
    const y2Setif = buildPackAccess({
      facultyId: "fac-setif-uuid",
      facultySlug: "fac-setif",
      facultyName: "Faculté de Médecine de Sétif",
      yearLabel: "Year 2",
    })!;
    const multiScope: PremiumScope = {
      subscriptionId: "sub-y2-setif",
      planName: "Externat Y2 Sétif",
      facultyId: "fac-setif-uuid",
      yearId: "y2-med",
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
      packAccess: y2Setif,
      packs: [],
      packAccesses: [y1Setif, y2Setif],
    };

    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: multiScope, configsMap: configs, q: extY1SetifQ }),
      true
    );
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: multiScope, configsMap: configs, q: extY2SetifQ }),
      true
    );
    assert.equal(
      canAccessQuestion({ userEnt: freeEnt, premiumScope: multiScope, configsMap: configs, q: extY3SetifQ }),
      false
    );
  });

  it("7. resolvePackTarget supports annales-fac-setif, residanat-national + fac-setif, annales-national + fac-setif, and rejects national without faculty", async () => {
    const fakeClient = {
      faculty: {
        findFirst: async ({ where }: { where: { slug: string } }) =>
          where.slug === "fac-setif"
            ? { id: "fac-setif-uuid", slug: "fac-setif", name: "Faculté de Médecine de Sétif" }
            : null,
      },
      year: {
        findMany: async () => [
          { id: "res-setif-uuid", label: "Résidanat" },
          { id: "y1-setif-uuid", label: "1ère année" },
        ],
      },
    } as unknown as PrismaClient;

    const annalesSetif = await resolvePackTarget(fakeClient, "annales-fac-setif");
    assert.equal(annalesSetif.packSlug, "annales-fac-setif");
    assert.equal(annalesSetif.facultySlug, "fac-setif");
    assert.equal(annalesSetif.yearId, "res-setif-uuid");

    const resNatSetif = await resolvePackTarget(fakeClient, "residanat-national", "fac-setif");
    assert.equal(resNatSetif.packSlug, "residanat-fac-setif");
    assert.equal(resNatSetif.facultyId, "fac-setif-uuid");
    assert.equal(resNatSetif.yearId, "res-setif-uuid");

    const annalesNatSetif = await resolvePackTarget(fakeClient, "annales-national", "fac-setif");
    assert.equal(annalesNatSetif.packSlug, "annales-fac-setif");
    assert.equal(annalesNatSetif.facultyId, "fac-setif-uuid");
    assert.equal(annalesNatSetif.yearId, "res-setif-uuid");

    await assert.rejects(
      () => resolvePackTarget(fakeClient, "residanat-national", null),
      (err: unknown) => (err as { code?: string }).code === "FACULTY_REQUIRED"
    );
    await assert.rejects(
      () => resolvePackTarget(fakeClient, "annales-national", undefined),
      (err: unknown) => (err as { code?: string }).code === "FACULTY_REQUIRED"
    );
  });

  it("Parent <-> Faculty hierarchy: annales-fac-setif=premium makes annales-national mixed and allPacksFree=false", () => {
    const facs = ["fac-alger", "fac-oran", "fac-setif"];
    const configs = new Map<string, PackConfigRow>([
      makeConfig("annales-national", "free"),
      makeConfig("annales-fac-setif", "premium"),
      makeConfig("externat-y1", "free"),
      makeConfig("externat-y2", "free"),
      makeConfig("externat-y3", "free"),
      makeConfig("externat-y4", "free"),
      makeConfig("externat-y5", "free"),
      makeConfig("externat-y6", "free"),
      makeConfig("residanat-national", "free"),
    ]);

    const summary = summarizeParentGroupModes(
      facs.map((slug) => resolvePackConfig(configs, `annales-${slug}`).accessMode)
    );
    assert.equal(summary.state, "mixed");
    assert.equal(summary.freeCount, 2);
    assert.equal(summary.premiumCount, 1);
    assert.equal(areAllVisiblePacksFree(configs, facs), false);
  });

  it("Parent <-> Faculty hierarchy: all annales-fac-*=premium makes parent effective state premium (not free)", () => {
    const facs = ["fac-alger", "fac-oran", "fac-setif"];
    const configs = new Map<string, PackConfigRow>([
      makeConfig("annales-national", "free"),
      makeConfig("annales-fac-alger", "premium"),
      makeConfig("annales-fac-oran", "premium"),
      makeConfig("annales-fac-setif", "premium"),
    ]);

    const summary = summarizeParentGroupModes(
      facs.map((slug) => resolvePackConfig(configs, `annales-${slug}`).accessMode)
    );
    assert.equal(summary.state, "premium");
    assert.equal(summary.freeCount, 0);
    assert.equal(summary.premiumCount, 3);
  });

  it("Parent <-> Faculty hierarchy: residanat-national=free cascades unless a faculty overrides to premium/hidden", () => {
    const facs = ["fac-alger", "fac-oran", "fac-setif"];
    const configs = new Map<string, PackConfigRow>([
      makeConfig("residanat-national", "free"),
      makeConfig("residanat-fac-setif", "premium"),
      makeConfig("residanat-fac-oran", "hidden"),
    ]);

    assert.equal(resolveResidanatFacultyConfig(configs, "fac-alger").accessMode, "free");
    assert.equal(resolveResidanatFacultyConfig(configs, "fac-setif").accessMode, "premium");
    assert.equal(resolveResidanatFacultyConfig(configs, "fac-oran").accessMode, "hidden");
    assert.deepEqual(getExcludedFreeResidanatFacultySlugs(configs, facs), ["fac-oran", "fac-setif"]);

    const summary = summarizeParentGroupModes(
      facs.map((slug) => resolveResidanatFacultyConfig(configs, slug).accessMode)
    );
    assert.equal(summary.state, "mixed");
    assert.equal(summary.freeCount, 1);
    assert.equal(summary.premiumCount, 1);
    assert.equal(summary.hiddenCount, 1);

    // Non-annales Résidanat question: Alger is free (inherited from residanat-national), Sétif is blocked!
    assert.equal(
      isQuestionAllowedForUser({ ...resAlgerAnnaleQ, examYear: null }, [], configs),
      true
    );
    assert.equal(
      isQuestionAllowedForUser({ ...resSetifAnnaleQ, examYear: null }, [], configs),
      false
    );
  });

  it("Parent <-> Faculty hierarchy: externat-y1:fac-setif=premium makes externat-y1 mixed and allPacksFree=false", () => {
    const facs = ["fac-alger", "fac-setif"];
    const configs = new Map<string, PackConfigRow>([
      makeConfig("annales-national", "free"),
      makeConfig("externat-y1", "free"),
      makeConfig("externat-y1:fac-setif", "premium"),
      makeConfig("externat-y2", "free"),
      makeConfig("externat-y3", "free"),
      makeConfig("externat-y4", "free"),
      makeConfig("externat-y5", "free"),
      makeConfig("externat-y6", "free"),
      makeConfig("residanat-national", "free"),
    ]);

    const summary = summarizeParentGroupModes(
      facs.map((slug) => resolvePackConfig(configs, "externat-y1", slug).accessMode)
    );
    assert.equal(summary.state, "mixed");
    assert.equal(summary.freeCount, 1);
    assert.equal(summary.premiumCount, 1);
    assert.equal(areAllVisiblePacksFree(configs, facs), false);
  });
});
