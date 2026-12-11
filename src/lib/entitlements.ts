import { Prisma, PrismaClient } from "@prisma/client";
import { utcDateString } from "./admob-ssv";
import { UNSPECIFIED_SITTING_FACULTY } from "./question-filters";

// Premium = an active, unexpired subscription on a paid plan. It unlocks every
// question and resource of ONE faculty-year (Subscription.facultyId/yearId).
// Grants without a stored scope (promo codes, points shop) fall back to the
// student's profile faculty/year. Free students get a daily question limit
// (plans.features.dailyQuestionLimit on the free plan), counted only on
// questions outside their Premium year.

type Client = PrismaClient | Prisma.TransactionClient;

export const FALLBACK_DAILY_QUESTION_LIMIT = 20;

export interface PremiumScope {
  subscriptionId: string;
  planName: string;
  facultyId: string | null;
  yearId: string | null;
  currentPeriodEnd: Date;
  /** Admin and super-admin: every question and resource is unlocked. */
  unrestricted?: boolean;
  /** Paid plan flag: Résidanat subscription covers all 10 Résidanat faculties. */
  allResidanatFaculties?: boolean;
}

export function parsePlanFeatures(features: Prisma.JsonValue | undefined): Record<string, unknown> | null {
  if (!features || typeof features !== "object" || Array.isArray(features)) return null;
  return features as Record<string, unknown>;
}

const UNRESTRICTED_ROLES = ["admin", "super_admin"] as const;

export async function hasUnrestrictedAccess(client: Client, userId: string): Promise<boolean> {
  const row = await client.userRole.findFirst({
    where: { userId, role: { name: { in: [...UNRESTRICTED_ROLES] } } },
    select: { userId: true },
  });
  return row !== null;
}

export async function resolvePremiumScope(client: Client, userId: string): Promise<PremiumScope | null> {
  if (await hasUnrestrictedAccess(client, userId)) {
    return {
      subscriptionId: "admin",
      planName: "Admin",
      facultyId: null,
      yearId: null,
      currentPeriodEnd: new Date("2999-01-01T00:00:00.000Z"),
      unrestricted: true,
      allResidanatFaculties: true,
    };
  }

  const subscription = await client.subscription.findFirst({
    where: {
      userId,
      status: "active",
      currentPeriodEnd: { gt: new Date() },
      plan: { priceDzd: { gt: 0 } },
    },
    orderBy: { currentPeriodEnd: "desc" },
    select: {
      id: true,
      facultyId: true,
      yearId: true,
      currentPeriodEnd: true,
      plan: { select: { name: true, features: true } },
    },
  });
  if (!subscription) return null;

  let { facultyId, yearId } = subscription;
  if (!yearId) {
    const profile = await client.user.findUnique({ where: { id: userId }, select: { facultyId: true, yearId: true } });
    facultyId = facultyId ?? profile?.facultyId ?? null;
    yearId = profile?.yearId ?? null;
  }

  const planFeatures = parsePlanFeatures(subscription.plan.features);

  return {
    subscriptionId: subscription.id,
    planName: subscription.plan.name,
    facultyId,
    yearId,
    currentPeriodEnd: subscription.currentPeriodEnd,
    allResidanatFaculties: planFeatures?.residanatAllFaculties === true,
  };
}

// Resources: year-scoped ones need the same year; faculty-wide ones the same
// faculty; global ones are covered by any scoped Premium.
export function premiumCoversResource(
  scope: PremiumScope | null,
  resource: { facultyId: string | null; yearId: string | null }
): boolean {
  if (!scope) return false;
  if (scope.unrestricted) return true;
  if (!scope.yearId) return false;
  if (resource.yearId) return resource.yearId === scope.yearId;
  if (resource.facultyId) return resource.facultyId === scope.facultyId;
  return true;
}

export interface DailyQuestionPolicy {
  limit: number;
  isUnlimited: boolean;
}

/** Pure policy resolver so unit tests can verify every override/global switch without DB. */
export function computeDailyQuestionPolicy(opts: {
  freePlanFeatures: Prisma.JsonValue | undefined;
  isAdmin?: boolean;
  userOverride?: {
    dailyQuestionLimitOverride: number | null;
    unlimitedQuestionsOverride: boolean;
  } | null;
}): DailyQuestionPolicy {
  const features = parsePlanFeatures(opts.freePlanFeatures);
  const rawPlanLimit = features?.dailyQuestionLimit;
  const planLimit =
    typeof rawPlanLimit === "number" && Number.isInteger(rawPlanLimit) && rawPlanLimit >= 0
      ? rawPlanLimit
      : FALLBACK_DAILY_QUESTION_LIMIT;
  const globalUnlimited = features?.unlimitedFreeAccess === true;
  const overrideLimit = opts.userOverride?.dailyQuestionLimitOverride;
  const limit =
    typeof overrideLimit === "number" && Number.isInteger(overrideLimit) && overrideLimit >= 0
      ? overrideLimit
      : planLimit;
  const isUnlimited =
    Boolean(opts.isAdmin) || globalUnlimited || Boolean(opts.userOverride?.unlimitedQuestionsOverride);
  return { limit, isUnlimited };
}

export async function resolveDailyQuestionPolicy(client: Client, userId?: string): Promise<DailyQuestionPolicy> {
  const freePlan = await client.plan.findFirst({ where: { name: "free", isActive: true }, select: { features: true } });
  let isAdmin = false;
  let userOverride: { dailyQuestionLimitOverride: number | null; unlimitedQuestionsOverride: boolean } | null = null;
  if (userId) {
    isAdmin = await hasUnrestrictedAccess(client, userId);
    if (!isAdmin) {
      userOverride = await client.user.findUnique({
        where: { id: userId },
        select: { dailyQuestionLimitOverride: true, unlimitedQuestionsOverride: true },
      });
    }
  }
  return computeDailyQuestionPolicy({
    freePlanFeatures: freePlan?.features,
    isAdmin,
    userOverride,
  });
}

export async function resolveDailyQuestionLimit(client: Client, userId?: string): Promise<number> {
  const policy = await resolveDailyQuestionPolicy(client, userId);
  return policy.limit;
}

export function utcDay(from: Date = new Date()): Date {
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
}

export function nextUtcDay(from: Date = new Date()): Date {
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + 1));
}

export async function questionsUsedToday(client: Client, userId: string): Promise<number> {
  const row = await client.dailyQuestionUsage.findUnique({
    where: { userId_day: { userId, day: utcDay() } },
    select: { used: true },
  });
  return row?.used ?? 0;
}

export interface DailyQuestionsView {
  limit: number;
  usedToday: number;
  remaining: number;
  resetAt: string;
  isUnlimited: boolean;
}

export async function adBonusQuestionsToday(client: Client, userId: string, day: Date = new Date()): Promise<number> {
  const agg = await client.adQcmReward.aggregate({
    where: { userId, rewardDate: utcDateString(day) },
    _sum: { bonusQuestions: true },
  });
  return agg._sum.bonusQuestions ?? 0;
}

export async function getDailyQuestionsView(client: Client, userId: string): Promise<DailyQuestionsView> {
  const { limit: baseLimit, isUnlimited } = await resolveDailyQuestionPolicy(client, userId);
  const bonusToday = isUnlimited ? 0 : await adBonusQuestionsToday(client, userId);
  const limit = isUnlimited ? baseLimit : baseLimit + bonusToday;
  const usedToday = await questionsUsedToday(client, userId);
  return {
    limit,
    usedToday,
    remaining: isUnlimited ? limit : Math.max(limit - usedToday, 0),
    resetAt: nextUtcDay().toISOString(),
    isUnlimited,
  };
}

// ---------------------------------------------------------------------------
// Unified Pack + Subscription + Session Personnalisée Entitlements
// ---------------------------------------------------------------------------

export const FREE_MAX_SESSION_SIZE = 20;
export const FREE_MAX_MODULES = 1;

export const SLUG_TO_SITTING_FACULTY: Record<string, string> = {
  "fac-alger": "Alger",
  "fac-annaba": "Annaba",
  "fac-batna": "Batna",
  "fac-blida": "Blida",
  "fac-constantine": "Constantine",
  "fac-oran": "Oran",
  "fac-setif": "Sétif",
  "fac-sidi-bel-abbes": "Sidi Bel Abbès",
  "fac-tizi-ouzou": "Tizi Ouzou",
  "fac-tlemcen": "Tlemcen",
};

export const SITTING_FACULTY_TO_SLUG: Record<string, string> = Object.fromEntries(
  Object.entries(SLUG_TO_SITTING_FACULTY).map(([slug, name]) => [name, slug])
);

export function extractSittingFacultyPrefix(label: string | null | undefined): string | null {
  if (!label) return null;
  const trimmed = label.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/\s+\d{4}$/, "").trim();
  if (!cleaned) return null;
  if (/^(externat|r[eé]sidanat)\b/i.test(cleaned)) return null;
  return cleaned;
}

export interface UserEntitlements {
  isFullPro: boolean;
  unlockedYearIds: string[];
  unlockedModuleIds: string[];
  unlockedFacultyIds: string[];
  /** e.g. ["Sétif"] for a Pack Résidanat Sétif holder, or ["*"] only for Full Pro. */
  unlockedSittingFaculties: string[];
  dailyQuotaRemaining: number;
  dailyQuotaLimit: number;
  dailyQuotaUsed: number;
  canUseAdvancedFilters: boolean;
}

export async function getUserEntitlements(client: Client, userId: string): Promise<UserEntitlements> {
  const now = new Date();
  const [userRow, freePlan, adBonus, usedToday] = await Promise.all([
    client.user.findUnique({
      where: { id: userId },
      select: {
        facultyId: true,
        yearId: true,
        dailyQuestionLimitOverride: true,
        unlimitedQuestionsOverride: true,
        userRoles: { select: { role: { select: { name: true } } } },
        subscriptions: {
          where: {
            status: "active",
            currentPeriodEnd: { gt: now },
            plan: { priceDzd: { gt: 0 } },
          },
          orderBy: { currentPeriodEnd: "desc" },
          select: {
            facultyId: true,
            yearId: true,
            faculty: { select: { id: true, slug: true } },
            year: { select: { id: true, label: true, facultyId: true, faculty: { select: { id: true, slug: true } } } },
            plan: { select: { name: true, features: true } },
          },
        },
        userPacks: {
          where: {
            status: "active",
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            pack: { isActive: true },
          },
          select: {
            pack: {
              select: {
                isFreeAnnales: true,
                yearId: true,
                moduleIds: true,
                sittingFaculty: true,
                year: { select: { facultyId: true, faculty: { select: { slug: true } } } },
              },
            },
          },
        },
      },
    }),
    client.plan.findFirst({ where: { name: "free", isActive: true }, select: { features: true } }),
    adBonusQuestionsToday(client, userId, now),
    questionsUsedToday(client, userId),
  ]);

  const isAdmin = Boolean(
    userRow?.userRoles.some((ur) => ur.role.name === "admin" || ur.role.name === "super_admin")
  );
  const policy = computeDailyQuestionPolicy({
    freePlanFeatures: freePlan?.features,
    isAdmin,
    userOverride: userRow
      ? {
          dailyQuestionLimitOverride: userRow.dailyQuestionLimitOverride,
          unlimitedQuestionsOverride: userRow.unlimitedQuestionsOverride,
        }
      : null,
  });

  const activeSubs = userRow?.subscriptions ?? [];
  const activePaidPacks = (userRow?.userPacks ?? []).filter((up) => !up.pack.isFreeAnnales);

  // isFullPro is strictly Admin, explicit per-user unlimited override, or a Full Pro subscription
  // — never the free plan's global beta `unlimitedFreeAccess` switch.
  let isFullPro = isAdmin || Boolean(userRow?.unlimitedQuestionsOverride);
  const unlockedYearIds = new Set<string>();
  const unlockedModuleIds = new Set<string>();
  const unlockedFacultyIds = new Set<string>();
  const unlockedSittingFaculties = new Set<string>();
  let needsAllResidanatFacs = false;
  const sittingFacsNeedingFacultyId = new Set<string>();

  for (const sub of activeSubs) {
    const features = parsePlanFeatures(sub.plan.features);
    if (features?.fullPro === true || features?.allFaculties === true) {
      isFullPro = true;
    }
    if (features?.residanatAllFaculties === true) {
      needsAllResidanatFacs = true;
    }
    const yId = sub.yearId ?? userRow?.yearId ?? null;
    if (yId) unlockedYearIds.add(yId);
    const fId = sub.facultyId ?? sub.year?.facultyId ?? userRow?.facultyId ?? null;
    if (fId) unlockedFacultyIds.add(fId);
    const fSlug = sub.faculty?.slug ?? sub.year?.faculty?.slug ?? null;
    if (fSlug && SLUG_TO_SITTING_FACULTY[fSlug]) {
      unlockedSittingFaculties.add(SLUG_TO_SITTING_FACULTY[fSlug]);
    }
  }

  for (const up of activePaidPacks) {
    const p = up.pack;
    if (p.yearId) unlockedYearIds.add(p.yearId);
    for (const mid of p.moduleIds) unlockedModuleIds.add(mid);
    if (p.sittingFaculty) {
      unlockedSittingFaculties.add(p.sittingFaculty);
      sittingFacsNeedingFacultyId.add(p.sittingFaculty);
    }
    if (p.year?.facultyId) {
      unlockedFacultyIds.add(p.year.facultyId);
      if (p.year.faculty?.slug && SLUG_TO_SITTING_FACULTY[p.year.faculty.slug]) {
        unlockedSittingFaculties.add(SLUG_TO_SITTING_FACULTY[p.year.faculty.slug]);
      }
    }
  }

  // Resolve slugs -> facultyIds for sittingFaculty-based packs or all-Résidanat plans.
  if (!isFullPro && (needsAllResidanatFacs || sittingFacsNeedingFacultyId.size > 0)) {
    const targetSlugs = [...sittingFacsNeedingFacultyId]
      .map((sf) => SITTING_FACULTY_TO_SLUG[sf])
      .filter((s): s is string => Boolean(s));
    const facs = await client.faculty.findMany({
      where: needsAllResidanatFacs
        ? { rolloutStatus: { in: ["beta", "live"] }, slug: { startsWith: "fac-" } }
        : { slug: { in: targetSlugs } },
      select: { id: true, slug: true },
    });
    for (const f of facs) {
      unlockedFacultyIds.add(f.id);
      if (SLUG_TO_SITTING_FACULTY[f.slug]) {
        unlockedSittingFaculties.add(SLUG_TO_SITTING_FACULTY[f.slug]);
      }
    }
  }

  const dailyQuotaLimit = policy.isUnlimited ? policy.limit : policy.limit + adBonus;
  const dailyQuotaRemaining = policy.isUnlimited
    ? dailyQuotaLimit
    : Math.max(dailyQuotaLimit - usedToday, 0);

  return {
    isFullPro,
    unlockedYearIds: [...unlockedYearIds],
    unlockedModuleIds: [...unlockedModuleIds],
    unlockedFacultyIds: [...unlockedFacultyIds],
    unlockedSittingFaculties: isFullPro ? ["*"] : [...unlockedSittingFaculties],
    dailyQuotaRemaining,
    dailyQuotaLimit,
    dailyQuotaUsed: usedToday,
    canUseAdvancedFilters: isFullPro || activeSubs.length > 0 || activePaidPacks.length > 0,
  };
}

export function isFacultyEntitled(
  entitlements: UserEntitlements,
  scope: { facultyId?: string | null; sittingFaculty?: string | null }
): boolean {
  if (entitlements.isFullPro || entitlements.unlockedSittingFaculties.includes("*")) return true;
  if (scope.facultyId && entitlements.unlockedFacultyIds.includes(scope.facultyId)) return true;
  if (scope.sittingFaculty) {
    const needle = scope.sittingFaculty.trim().toLowerCase();
    if (entitlements.unlockedSittingFaculties.some((f) => f.toLowerCase() === needle)) return true;
  }
  return false;
}

export function isQuestionEntitled(
  entitlements: UserEntitlements,
  q: {
    yearId?: string | null;
    moduleId?: string | null;
    facultyId?: string | null;
    sittingLabel?: string | null;
  }
): boolean {
  if (entitlements.isFullPro || entitlements.unlockedSittingFaculties.includes("*")) return true;
  if (q.yearId && entitlements.unlockedYearIds.includes(q.yearId)) return true;
  if (q.moduleId && entitlements.unlockedModuleIds.includes(q.moduleId)) return true;
  if (q.facultyId && entitlements.unlockedFacultyIds.includes(q.facultyId)) return true;
  const prefix = extractSittingFacultyPrefix(q.sittingLabel);
  if (prefix) {
    const needle = prefix.toLowerCase();
    if (entitlements.unlockedSittingFaculties.some((f) => f.toLowerCase() === needle)) return true;
  }
  return false;
}

export function isAnnalesFreeScope(opts: {
  packKey?: string;
  hasExamYear?: boolean;
  yearLabel?: string;
}): boolean {
  if (opts.packKey && opts.packKey.startsWith("annales-")) return true;
  if (opts.hasExamYear === true && (!opts.yearLabel || opts.yearLabel === "Résidanat")) return true;
  return false;
}

export function hasFullFacultyAccess(entitlements: UserEntitlements): boolean {
  return entitlements.isFullPro || entitlements.unlockedSittingFaculties.includes("*");
}

export function hasAnyPaidEntitlement(entitlements: UserEntitlements): boolean {
  return (
    hasFullFacultyAccess(entitlements) ||
    entitlements.unlockedFacultyIds.length > 0 ||
    entitlements.unlockedSittingFaculties.length > 0 ||
    entitlements.unlockedYearIds.length > 0 ||
    entitlements.unlockedModuleIds.length > 0
  );
}

/**
 * Validates that any explicitly requested faculties / sittingFaculties / sittingLabel
 * are allowed under the user's entitlements. Returns an error message string if blocked,
 * or `null` when permitted.
 */
export function checkRequestedFacultyAccess(
  entitlements: UserEntitlements,
  req: {
    facultyId?: string;
    facultyIds?: string[];
    sittingFaculty?: string;
    lockedSittingFaculty?: string;
    sittingFaculties?: string[];
    sittingLabel?: string;
    packKey?: string;
    hasExamYear?: boolean;
    yearLabel?: string;
    yearLabels?: string[];
    yearId?: string;
  }
): string | null {
  if (hasFullFacultyAccess(entitlements)) return null;
  if (isAnnalesFreeScope(req)) return null;

  const hasPaid = hasAnyPaidEntitlement(entitlements);

  const requestedFacIds = [
    ...(req.facultyId ? [req.facultyId] : []),
    ...(req.facultyIds ?? []),
  ];
  for (const fid of requestedFacIds) {
    if (!isFacultyEntitled(entitlements, { facultyId: fid })) {
      return "Cette faculté nécessite un pack actif ou l'abonnement Pro.";
    }
  }

  const requestedSittingFacs = [
    ...(req.lockedSittingFaculty ? [req.lockedSittingFaculty] : []),
    ...(req.sittingFaculty ? [req.sittingFaculty] : []),
    ...(req.sittingFaculties ?? []),
  ];
  if (req.sittingLabel) {
    const prefix = extractSittingFacultyPrefix(req.sittingLabel);
    if (prefix) requestedSittingFacs.push(prefix);
  }
  for (const sf of requestedSittingFacs) {
    if (sf === UNSPECIFIED_SITTING_FACULTY) {
      if (!hasPaid) {
        return "Ce contenu nécessite un pack actif ou l'abonnement Pro.";
      }
      continue;
    }
    if (!isFacultyEntitled(entitlements, { sittingFaculty: sf })) {
      return `La faculté ${sf} nécessite un pack actif ou l'abonnement Pro.`;
    }
  }

  // A free user with zero paid packs/subscriptions cannot access non-Annales scopes
  // (e.g. Externat years or paid Résidanat packs) outside Annales Gratuit.
  if (!hasPaid) {
    return "Cette session personnalisée nécessite un pack actif ou l'abonnement Pro (les Annales Officielles restent gratuites).";
  }

  return null;
}

/**
 * Builds an extra Prisma `QuestionWhereInput` restriction that constrains queries
 * (when faculty filters are omitted or broad) strictly to the user's unlocked faculties
 * plus National/shared questions belonging to their unlocked Pack.
 * Returns `null` for Full Pro / Admin or Free Annales scope.
 */
export function buildEntitledQuestionPrismaFilter(
  entitlements: UserEntitlements,
  opts?: { packKey?: string; hasExamYear?: boolean; yearLabel?: string }
): Prisma.QuestionWhereInput | null {
  if (hasFullFacultyAccess(entitlements)) return null;
  if (opts && isAnnalesFreeScope(opts)) {
    return {
      examYear: { not: null },
      unit: { module: { year: { label: "Résidanat" } } },
    };
  }

  const orClauses: Prisma.QuestionWhereInput[] = [];
  if (entitlements.unlockedFacultyIds.length > 0) {
    orClauses.push({
      unit: { module: { year: { facultyId: { in: entitlements.unlockedFacultyIds } } } },
    });
  }
  for (const sf of entitlements.unlockedSittingFaculties) {
    if (sf === "*") return null;
    orClauses.push({ sittingLabel: sf });
    orClauses.push({ sittingLabel: { startsWith: `${sf} ` } });
  }
  if (entitlements.unlockedYearIds.length > 0) {
    orClauses.push({ unit: { module: { yearId: { in: entitlements.unlockedYearIds } } } });
  }
  if (entitlements.unlockedModuleIds.length > 0) {
    orClauses.push({ unit: { moduleId: { in: entitlements.unlockedModuleIds } } });
  }

  if (orClauses.length === 0) {
    // Pure free user outside Annales Gratuit: restrict strictly to Free Annales.
    return {
      examYear: { not: null },
      unit: { module: { year: { label: "Résidanat" } } },
    };
  }

  // Paid Pack holder: also include National / unspecified-faculty shared Externat questions
  // that belong to the shared curriculum alongside their unlocked faculty.
  if (entitlements.unlockedSittingFaculties.length > 0 || entitlements.unlockedFacultyIds.length > 0) {
    orClauses.push({
      AND: [
        { unit: { module: { year: { label: { not: "Résidanat" } } } } },
        {
          OR: [
            { sittingLabel: null },
            { sittingLabel: "" },
            { sittingLabel: "Externat" },
            { sittingLabel: { startsWith: "Externat " } },
          ],
        },
      ],
    });
  }

  return { OR: orClauses };
}

/**
 * Builds an extra SQL predicate for `computeQuestionCounts` CTE `baseClauses` so
 * locked faculties' questions are never counted for non-Pro users outside Free Annales.
 */
export function buildEntitledCountsSqlClause(
  entitlements: UserEntitlements,
  opts: { packKey?: string; hasExamYear?: boolean; yearLabel?: string }
): Prisma.Sql | null {
  if (hasFullFacultyAccess(entitlements)) return null;
  if (isAnnalesFreeScope(opts)) {
    return Prisma.sql`(q.exam_year IS NOT NULL AND y.label = 'Résidanat')`;
  }

  const orClauses: Prisma.Sql[] = [];
  if (entitlements.unlockedFacultyIds.length > 0) {
    orClauses.push(Prisma.sql`y.faculty_id = ANY(${entitlements.unlockedFacultyIds}::uuid[])`);
  }
  for (const sf of entitlements.unlockedSittingFaculties) {
    if (sf === "*") return null;
    orClauses.push(Prisma.sql`(q.sitting_label = ${sf} OR q.sitting_label LIKE ${`${sf} %`})`);
  }
  if (entitlements.unlockedYearIds.length > 0) {
    orClauses.push(Prisma.sql`y.id = ANY(${entitlements.unlockedYearIds}::uuid[])`);
  }
  if (entitlements.unlockedModuleIds.length > 0) {
    orClauses.push(Prisma.sql`u.module_id = ANY(${entitlements.unlockedModuleIds}::uuid[])`);
  }

  if (orClauses.length === 0) {
    // Pure free user outside Annales Gratuit -> zero locked counts.
    return Prisma.sql`FALSE`;
  }

  // Include National/shared Externat questions (unspecified sitting_label) alongside unlocked faculty.
  if (entitlements.unlockedSittingFaculties.length > 0 || entitlements.unlockedFacultyIds.length > 0) {
    orClauses.push(
      Prisma.sql`(y.label <> 'Résidanat' AND (q.sitting_label IS NULL OR btrim(q.sitting_label) = '' OR q.sitting_label = 'Externat' OR q.sitting_label LIKE 'Externat %'))`
    );
  }

  return Prisma.sql`(${Prisma.join(orClauses, " OR ")})`;
}
