import { Prisma, PrismaClient } from "@prisma/client";
import { utcDateString } from "./admob-ssv";
import { UNSPECIFIED_SITTING_FACULTY } from "./question-filters";
import {
  buildPackAccess,
  EXTERNAT_YEAR_LABELS,
  getExcludedFreeAnnalesFacultySlugs,
  getFreeAnnalesFacultySlugs,
  isQuestionAllowedForUser,
  isQuestionPackHidden,
  normalizeYearScope,
  resolvePackConfig,
  SITTING_FACULTY_TO_SLUG,
  SLUG_TO_SITTING_FACULTY,
  type PackAccess,
  type PackConfigRow,
} from "./pack-scope";

export { SITTING_FACULTY_TO_SLUG, SLUG_TO_SITTING_FACULTY, type PackAccess };

// Premium = an active, unexpired subscription on a paid plan, or one or more
// active UserPack grants. Each grant is strictly scoped as a tuple:
//   - Externat: (yearLabel = Year N) AND (sitting_label matches faculty OR generic Externat of Year N)
//   - Résidanat: fac-<faculty> ONLY (or all fac-* for residanat-national)
// Subscriptions without an explicit city faculty fall back strictly to the
// student's profile (year + non-medicine city faculty) and fail closed if missing.

type Client = PrismaClient | Prisma.TransactionClient;

export const FALLBACK_DAILY_QUESTION_LIMIT = 0;
export const FREE_MAX_SESSION_SIZE = 20;
export const FREE_MAX_MODULES = 1;

/** One active paid pack subscription, scoped to a single (faculty, year). */
export interface PremiumPackScope {
  subscriptionId: string;
  planName: string;
  facultyId: string | null;
  yearId: string | null;
  currentPeriodEnd: Date;
  packAccess: PackAccess | null;
}

export interface PremiumScope {
  /** Top-level fields mirror the pack with the latest currentPeriodEnd (`packs[0]`). */
  subscriptionId: string;
  planName: string;
  facultyId: string | null;
  yearId: string | null;
  currentPeriodEnd: Date;
  /** Resolved canonical pack scope (Externat Y1..6 + faculty, or Résidanat + faculty). */
  packAccess: PackAccess | null;
  /** Every active paid pack, latest currentPeriodEnd first. */
  packs: PremiumPackScope[];
  /** Deduplicated non-null `packs[].packAccess` — all unlocked (faculty, year) packs. */
  packAccesses: PackAccess[];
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
      packAccess: null,
      packs: [],
      packAccesses: [],
      unrestricted: true,
      allResidanatFaculties: true,
    };
  }

  const subscriptions = await client.subscription.findMany({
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
      faculty: { select: { id: true, slug: true, name: true } },
      year: {
        select: {
          id: true,
          label: true,
          faculty: { select: { id: true, slug: true, name: true } },
        },
      },
      plan: { select: { name: true, features: true } },
    },
  });
  if (subscriptions.length === 0) return null;

  type ProfileScope = {
    facultyId: string | null;
    yearId: string | null;
    faculty: { id: string; slug: string; name: string } | null;
    year: { id: string; label: string } | null;
  } | null;
  let profilePromise: Promise<ProfileScope> | null = null;
  const loadProfile = () =>
    (profilePromise ??= client.user.findUnique({
      where: { id: userId },
      select: {
        facultyId: true,
        yearId: true,
        faculty: { select: { id: true, slug: true, name: true } },
        year: { select: { id: true, label: true } },
      },
    }));

  const packs: PremiumPackScope[] = [];
  let anyFullPro = false;
  let anyAllResidanat = false;

  for (const subscription of subscriptions) {
    const planFeatures = parsePlanFeatures(subscription.plan.features);
    const fullPro = planFeatures?.fullPro === true || planFeatures?.allFaculties === true;
    const allResidanatFaculties = planFeatures?.residanatAllFaculties === true;

    // Never treat the shared `medicine` curriculum container (~87k Externat Qs) as a city faculty.
    const subFac =
      subscription.faculty && subscription.faculty.slug !== "medicine"
        ? subscription.faculty
        : subscription.year?.faculty && subscription.year.faculty.slug !== "medicine"
          ? subscription.year.faculty
          : null;

    let facultyId = subFac?.id ?? null;
    let facultySlug = subFac?.slug ?? null;
    let facultyName = subFac?.name ?? null;
    let yearId = subscription.yearId ?? null;
    let yearLabel = subscription.year?.label ?? null;

    if ((!yearId || !facultyId || !yearLabel || !facultySlug || !facultyName) && !fullPro && !allResidanatFaculties) {
      const profile = await loadProfile();
      const profileFac =
        profile?.faculty && profile.faculty.slug !== "medicine" && SLUG_TO_SITTING_FACULTY[profile.faculty.slug]
          ? profile.faculty
          : null;
      if (!facultyId && profileFac) {
        facultyId = profileFac.id;
        facultySlug = profileFac.slug;
        facultyName = profileFac.name;
      }
      if (!yearId && profile?.yearId) {
        yearId = profile.yearId;
        yearLabel = profile.year?.label ?? null;
      }
    }

    // Fail closed when a scoped subscription lacks either city faculty or study year.
    if (!fullPro && !allResidanatFaculties && (!facultyId || !yearId)) {
      continue;
    }

    anyFullPro ||= fullPro;
    anyAllResidanat ||= allResidanatFaculties;
    packs.push({
      subscriptionId: subscription.id,
      planName: subscription.plan.name,
      facultyId,
      yearId,
      currentPeriodEnd: subscription.currentPeriodEnd,
      packAccess:
        facultyId && facultySlug && facultyName && yearLabel
          ? buildPackAccess({ facultyId, facultySlug, facultyName, yearLabel })
          : null,
    });
  }

  if (packs.length === 0) return null;

  const packAccesses: PackAccess[] = [];
  for (const pack of packs) {
    const pa = pack.packAccess;
    if (pa && !packAccesses.some((x) => x.packKey === pa.packKey && x.facultyId === pa.facultyId)) {
      packAccesses.push(pa);
    }
  }

  const primary = packs[0]!;
  return {
    ...primary,
    packs,
    packAccesses,
    ...(anyFullPro ? { unrestricted: true } : {}),
    allResidanatFaculties: anyAllResidanat,
  };
}

// Resources: match canonical year scope (so fac-* "4ème année" matches medicine "Year 4")
// + facultyId when both are specified; global ones are covered by any scoped Premium.
export function premiumCoversResource(
  scope: PremiumScope | null,
  resource: {
    facultyId: string | null;
    yearId: string | null;
    yearLabel?: string | null;
    year?: { label: string } | null;
  }
): boolean {
  if (!scope) return false;
  if (scope.unrestricted) return true;
  const packs: Array<Pick<PremiumPackScope, "facultyId" | "yearId" | "packAccess">> =
    scope.packs && scope.packs.length > 0 ? scope.packs : [scope];
  return packs.some((pack) => packCoversResource(pack, resource));
}

function packCoversResource(
  scope: Pick<PremiumPackScope, "facultyId" | "yearId" | "packAccess">,
  resource: {
    facultyId: string | null;
    yearId: string | null;
    yearLabel?: string | null;
    year?: { label: string } | null;
  }
): boolean {
  if (!scope.yearId && !scope.packAccess) return false;

  const resYearLabel = resource.yearLabel ?? resource.year?.label ?? null;
  const resNorm = normalizeYearScope(resYearLabel);

  if (resource.yearId || resNorm) {
    const yearMatches =
      (resource.yearId !== null && scope.yearId !== null && resource.yearId === scope.yearId) ||
      (resNorm !== null &&
        scope.packAccess !== null &&
        resNorm.kind === scope.packAccess.kind &&
        resNorm.yearLabel === scope.packAccess.yearLabel);
    if (!yearMatches) return false;
    if (resource.facultyId && scope.facultyId && resource.facultyId !== scope.facultyId) {
      // Allow canonical medicine-container resources when year scope matches; block other city faculties.
      return false;
    }
    return true;
  }

  if (resource.facultyId) return resource.facultyId === scope.facultyId;
  return true;
}

export interface DailyQuestionPolicy {
  limit: number;
  isUnlimited: boolean;
}

/**
 * Pure policy resolver for free-tier daily question quota.
 * QCM practice on accessible/free packs is unlimited by default (no 20 QCM/day cap;
 * only daily AI credit limits apply). A numeric daily cap is only enforced when an
 * admin explicitly sets a per-user `dailyQuestionLimitOverride` without
 * `unlimitedQuestionsOverride`.
 */
export function computeDailyQuestionPolicy(opts: {
  freePlanFeatures: Prisma.JsonValue | undefined;
  isAdmin?: boolean;
  userOverride?: {
    dailyQuestionLimitOverride: number | null;
    unlimitedQuestionsOverride: boolean;
  } | null;
}): DailyQuestionPolicy {
  const isAdminOrUnlimited =
    Boolean(opts.isAdmin) || Boolean(opts.userOverride?.unlimitedQuestionsOverride);
  const overrideLimit = opts.userOverride?.dailyQuestionLimitOverride;
  if (
    !isAdminOrUnlimited &&
    typeof overrideLimit === "number" &&
    Number.isInteger(overrideLimit) &&
    overrideLimit >= 0
  ) {
    return { limit: overrideLimit, isUnlimited: false };
  }
  return { limit: 0, isUnlimited: true };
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
// Strict Scoped Tuple Entitlements (Faculty AND Year)
// ---------------------------------------------------------------------------

export function extractSittingFacultyPrefix(label: string | null | undefined): string | null {
  if (!label) return null;
  const trimmed = label.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/\s+\d{4}$/, "").trim();
  if (!cleaned) return null;
  if (/^(externat|r[eé]sidanat)\b/i.test(cleaned)) return null;
  return cleaned;
}

export function isGenericExternatSitting(label: string | null | undefined): boolean {
  if (label === null || label === undefined) return true;
  const trimmed = label.trim();
  if (trimmed === "") return true;
  return /^externat(\s|$)/i.test(trimmed);
}

export type EntitlementGrant =
  | {
      kind: "externat_year_faculty";
      /** Matching Year UUIDs for this Externat yearLabel (includes medicine's Year row). */
      yearIds: string[];
      yearLabel: string;
      sittingFaculty: string;
      moduleIds: string[];
    }
  | {
      kind: "residanat_faculty";
      facultyId: string;
      facultySlug: string;
      sittingFaculty: string;
      moduleIds: string[];
    }
  | {
      kind: "residanat_all";
    };

export interface UserEntitlements {
  isFullPro: boolean;
  /** Strict `(track, year, faculty)` tuple grants — authoritative for all checks. */
  grants: EntitlementGrant[];
  unlockedYearIds: string[];
  unlockedModuleIds: string[];
  /** Résidanat `fac-*` faculty IDs ONLY — never includes `medicine` and never populated by Externat packs. */
  unlockedFacultyIds: string[];
  /** Sitting faculties unlocked by at least one grant, or ["*"] for Full Pro. */
  unlockedSittingFaculties: string[];
  dailyQuotaRemaining: number;
  dailyQuotaLimit: number;
  dailyQuotaUsed: number;
  canUseAdvancedFilters: boolean;
}

function resolveCanonicalSittingFaculty(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  for (const canonical of Object.values(SLUG_TO_SITTING_FACULTY)) {
    if (canonical.toLowerCase() === lower) return canonical;
  }
  return trimmed;
}

export async function getUserEntitlements(client: Client, userId: string): Promise<UserEntitlements> {
  const now = new Date();
  const userRow = await client.user.findUnique({
    where: { id: userId },
    select: {
      facultyId: true,
      yearId: true,
      faculty: { select: { id: true, slug: true } },
      year: { select: { id: true, label: true, facultyId: true, faculty: { select: { id: true, slug: true } } } },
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
              slug: true,
              track: true,
              isFreeAnnales: true,
              yearId: true,
              moduleIds: true,
              sittingFaculty: true,
              year: {
                select: {
                  id: true,
                  label: true,
                  facultyId: true,
                  faculty: { select: { id: true, slug: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  const freePlan = await client.plan.findFirst({ where: { name: "free", isActive: true }, select: { features: true } });
  const adBonus = await adBonusQuestionsToday(client, userId, now);
  const usedToday = await questionsUsedToday(client, userId);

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

  let isFullPro = isAdmin || Boolean(userRow?.unlimitedQuestionsOverride);

  // Pending grant descriptors before resolving DB faculty/year IDs in one batch.
  const pendingExternat: Array<{
    seedYearId: string;
    yearLabel: string;
    sittingFaculty: string;
    moduleIds: string[];
  }> = [];
  const pendingResidanatSlugs: Array<{
    slug: string;
    sittingFaculty: string;
    moduleIds: string[];
  }> = [];
  let hasResidanatAll = false;

  // 1. Subscriptions (strict fallback: NEVER fall back to `medicine` ~87k row).
  for (const sub of activeSubs) {
    const features = parsePlanFeatures(sub.plan.features);
    if (features?.fullPro === true || features?.allFaculties === true) {
      isFullPro = true;
      continue;
    }
    if (features?.residanatAllFaculties === true) {
      hasResidanatAll = true;
      continue;
    }

    const effectiveYear = sub.year ?? userRow?.year ?? null;
    // Resolve city faculty slug strictly from non-`medicine` fac-* slugs.
    const candidateSlugs = [
      sub.faculty?.slug,
      sub.year?.faculty?.slug,
      userRow?.faculty?.slug,
    ];
    const citySlug =
      candidateSlugs.find((s): s is string => Boolean(s && s !== "medicine" && SLUG_TO_SITTING_FACULTY[s])) ?? null;

    if (!effectiveYear || !citySlug) {
      // Fail closed: never unlock the global `medicine` faculty when scope is incomplete.
      continue;
    }

    const sittingFac = SLUG_TO_SITTING_FACULTY[citySlug]!;
    const normalizedYear = normalizeYearScope(effectiveYear.label);
    if (!normalizedYear) continue;
    if (normalizedYear.kind === "residanat") {
      pendingResidanatSlugs.push({ slug: citySlug, sittingFaculty: sittingFac, moduleIds: [] });
    } else {
      pendingExternat.push({
        seedYearId: effectiveYear.id,
        yearLabel: normalizedYear.yearLabel,
        sittingFaculty: sittingFac,
        moduleIds: [],
      });
    }
  }

  // 2. Paid UserPacks (strictly Externat (Year N + Faculty) OR Résidanat (fac-*)).
  for (const up of activePaidPacks) {
    const p = up.pack;
    if (p.slug === "residanat-national" || (p.track === "residanat" && p.sittingFaculty === "*")) {
      hasResidanatAll = true;
      continue;
    }

    const isExternatPack =
      p.track === "externat" || Boolean(p.year && p.year.label !== "Résidanat");

    if (isExternatPack) {
      if (!p.year || p.year.label === "Résidanat") {
        // Externat pack without a concrete Externat year fails closed.
        continue;
      }
      const sittingFac =
        resolveCanonicalSittingFaculty(p.sittingFaculty) ??
        (p.year.faculty?.slug && p.year.faculty.slug !== "medicine"
          ? SLUG_TO_SITTING_FACULTY[p.year.faculty.slug] ?? null
          : null);
      if (!sittingFac) {
        // Externat pack without a specific sitting faculty fails closed.
        continue;
      }
      pendingExternat.push({
        seedYearId: p.year.id,
        yearLabel: p.year.label,
        sittingFaculty: sittingFac,
        moduleIds: p.moduleIds,
      });
    } else {
      // Résidanat faculty pack: unlocks fac-<city> Résidanat ONLY, never Externat.
      const sittingFac =
        resolveCanonicalSittingFaculty(p.sittingFaculty) ??
        (p.year?.faculty?.slug && p.year.faculty.slug !== "medicine"
          ? SLUG_TO_SITTING_FACULTY[p.year.faculty.slug] ?? null
          : null);
      const citySlug =
        (p.year?.faculty?.slug && p.year.faculty.slug !== "medicine" ? p.year.faculty.slug : null) ??
        (sittingFac ? SITTING_FACULTY_TO_SLUG[sittingFac] ?? null : null);
      if (!citySlug || !sittingFac) {
        continue;
      }
      pendingResidanatSlugs.push({
        slug: citySlug,
        sittingFaculty: sittingFac,
        moduleIds: p.moduleIds,
      });
    }
  }

  const grants: EntitlementGrant[] = [];
  const unlockedYearIds = new Set<string>();
  const unlockedModuleIds = new Set<string>();
  const unlockedFacultyIds = new Set<string>();
  const unlockedSittingFaculties = new Set<string>();

  if (!isFullPro) {
    if (hasResidanatAll) {
      grants.push({ kind: "residanat_all" });
      const resFacs = await client.faculty.findMany({
        where: { rolloutStatus: { in: ["beta", "live"] }, slug: { startsWith: "fac-" } },
        select: { id: true, slug: true },
      });
      for (const f of resFacs) {
        unlockedFacultyIds.add(f.id);
        if (SLUG_TO_SITTING_FACULTY[f.slug]) {
          unlockedSittingFaculties.add(SLUG_TO_SITTING_FACULTY[f.slug]);
        }
      }
    }

    if (pendingResidanatSlugs.length > 0) {
      const uniqueSlugs = [...new Set(pendingResidanatSlugs.map((r) => r.slug))];
      const facRows = await client.faculty.findMany({
        where: { slug: { in: uniqueSlugs }, rolloutStatus: { in: ["beta", "live"] } },
        select: { id: true, slug: true },
      });
      const facBySlug = new Map(facRows.map((f) => [f.slug, f]));
      for (const item of pendingResidanatSlugs) {
        const fac = facBySlug.get(item.slug);
        if (!fac) continue;
        grants.push({
          kind: "residanat_faculty",
          facultyId: fac.id,
          facultySlug: fac.slug,
          sittingFaculty: item.sittingFaculty,
          moduleIds: item.moduleIds,
        });
        unlockedFacultyIds.add(fac.id);
        unlockedSittingFaculties.add(item.sittingFaculty);
        for (const mid of item.moduleIds) unlockedModuleIds.add(mid);
      }
    }

    if (pendingExternat.length > 0) {
      const uniqueLabels = [...new Set(pendingExternat.map((e) => e.yearLabel))];
      const yearRows = await client.year.findMany({
        where: { label: { in: uniqueLabels } },
        select: { id: true, label: true },
      });
      const yearIdsByLabel = new Map<string, string[]>();
      for (const yr of yearRows) {
        const list = yearIdsByLabel.get(yr.label) ?? [];
        list.push(yr.id);
        yearIdsByLabel.set(yr.label, list);
      }
      for (const item of pendingExternat) {
        const allIds = [...new Set([item.seedYearId, ...(yearIdsByLabel.get(item.yearLabel) ?? [])])];
        grants.push({
          kind: "externat_year_faculty",
          yearIds: allIds,
          yearLabel: item.yearLabel,
          sittingFaculty: item.sittingFaculty,
          moduleIds: item.moduleIds,
        });
        for (const yid of allIds) unlockedYearIds.add(yid);
        unlockedSittingFaculties.add(item.sittingFaculty);
        for (const mid of item.moduleIds) unlockedModuleIds.add(mid);
      }
    }
  }

  const dailyQuotaLimit = policy.isUnlimited ? policy.limit : policy.limit + adBonus;
  const dailyQuotaRemaining = policy.isUnlimited
    ? dailyQuotaLimit
    : Math.max(dailyQuotaLimit - usedToday, 0);

  return {
    isFullPro,
    grants,
    unlockedYearIds: [...unlockedYearIds],
    unlockedModuleIds: [...unlockedModuleIds],
    unlockedFacultyIds: [...unlockedFacultyIds],
    unlockedSittingFaculties: isFullPro ? ["*"] : [...unlockedSittingFaculties],
    dailyQuotaRemaining,
    dailyQuotaLimit,
    dailyQuotaUsed: usedToday,
    canUseAdvancedFilters: isFullPro || grants.length > 0,
  };
}

export function hasFullFacultyAccess(entitlements: UserEntitlements): boolean {
  return entitlements.isFullPro || entitlements.unlockedSittingFaculties.includes("*");
}

export function hasAnyPaidEntitlement(entitlements: UserEntitlements): boolean {
  return hasFullFacultyAccess(entitlements) || entitlements.grants.length > 0;
}

/**
 * Checks whether a specific `(faculty / sittingFaculty, yearLabel / yearId)` scope
 * is covered by at least one grant in `entitlements`.
 */
export function isFacultyEntitled(
  entitlements: UserEntitlements,
  scope: {
    facultyId?: string | null;
    sittingFaculty?: string | null;
    yearLabel?: string | null;
    yearId?: string | null;
  }
): boolean {
  if (hasFullFacultyAccess(entitlements)) return true;

  for (const grant of entitlements.grants) {
    if (grant.kind === "residanat_all") {
      if (scope.yearLabel && scope.yearLabel !== "Résidanat") continue;
      if (scope.facultyId && entitlements.unlockedFacultyIds.includes(scope.facultyId)) return true;
      if (!scope.facultyId && (!scope.yearLabel || scope.yearLabel === "Résidanat") && !scope.sittingFaculty) {
        return true;
      }
      if (
        scope.sittingFaculty &&
        (!scope.yearLabel || scope.yearLabel === "Résidanat") &&
        Boolean(SITTING_FACULTY_TO_SLUG[scope.sittingFaculty])
      ) {
        return true;
      }
    } else if (grant.kind === "residanat_faculty") {
      if (scope.yearLabel && scope.yearLabel !== "Résidanat") continue;
      if (scope.facultyId && grant.facultyId === scope.facultyId) return true;
      if (
        !scope.facultyId &&
        scope.sittingFaculty &&
        (!scope.yearLabel || scope.yearLabel === "Résidanat") &&
        grant.sittingFaculty.toLowerCase() === scope.sittingFaculty.trim().toLowerCase()
      ) {
        return true;
      }
    } else if (grant.kind === "externat_year_faculty") {
      if (scope.facultyId) continue; // Externat grants never unlock fac-* Résidanat faculties
      if (scope.yearLabel && scope.yearLabel !== grant.yearLabel) continue;
      if (scope.yearId && !grant.yearIds.includes(scope.yearId)) continue;
      if (
        scope.sittingFaculty &&
        (scope.sittingFaculty === UNSPECIFIED_SITTING_FACULTY ||
          grant.sittingFaculty.toLowerCase() === scope.sittingFaculty.trim().toLowerCase())
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Strict tuple question entitlement check (controls full explanations and quota exemption):
 *   - Externat grant: (year matches Year N) AND (sittingLabel matches faculty OR generic Externat of Year N)
 *   - Résidanat grant: (facultyId matches fac-<city> OR residanat_all on fac-*)
 */
export function isQuestionEntitled(
  entitlements: UserEntitlements,
  q: {
    yearId?: string | null;
    yearLabel?: string | null;
    moduleId?: string | null;
    facultyId?: string | null;
    sittingLabel?: string | null;
    packFaculties?: readonly string[] | null;
  }
): boolean {
  if (hasFullFacultyAccess(entitlements)) return true;

  const sittingPrefix = extractSittingFacultyPrefix(q.sittingLabel);
  const genericExternat = isGenericExternatSitting(q.sittingLabel);

  for (const grant of entitlements.grants) {
    if (grant.kind === "residanat_all") {
      if (q.yearLabel && q.yearLabel !== "Résidanat") continue;
      if (q.facultyId && entitlements.unlockedFacultyIds.includes(q.facultyId)) return true;
    } else if (grant.kind === "residanat_faculty") {
      if (q.yearLabel && q.yearLabel !== "Résidanat") continue;
      if (q.facultyId !== grant.facultyId) continue;
      if (grant.moduleIds.length > 0 && (!q.moduleId || !grant.moduleIds.includes(q.moduleId))) continue;
      return true;
    } else if (grant.kind === "externat_year_faculty") {
      if (q.yearLabel === "Résidanat") continue;
      const yearMatches =
        (q.yearLabel != null && q.yearLabel === grant.yearLabel) ||
        (q.yearId != null && grant.yearIds.includes(q.yearId));
      if (!yearMatches) continue;
      if (grant.moduleIds.length > 0 && (!q.moduleId || !grant.moduleIds.includes(q.moduleId))) continue;
      const sittingMatches =
        genericExternat ||
        (sittingPrefix !== null && sittingPrefix.toLowerCase() === grant.sittingFaculty.toLowerCase()) ||
        (Array.isArray(q.packFaculties) &&
          q.packFaculties.some((pf) => pf.toLowerCase() === grant.sittingFaculty.toLowerCase()));
      if (sittingMatches) return true;
    }
  }
  return false;
}

export function canAccessQuestion(params: {
  userEnt: UserEntitlements;
  premiumScope: PremiumScope | null;
  configsMap: Map<string, PackConfigRow>;
  q: {
    yearId?: string | null;
    yearLabel?: string | null;
    moduleId?: string | null;
    facultyId?: string | null;
    facultySlug?: string | null;
    examYear?: number | null;
    sittingLabel?: string | null;
    packFaculties?: readonly string[] | null;
    category?: string | null;
  };
}): boolean {
  const { userEnt, premiumScope, configsMap, q } = params;

  // (a) Admin / Full Pro unrestricted access.
  if (hasFullFacultyAccess(userEnt) || Boolean(premiumScope?.unrestricted)) {
    return true;
  }

  const normalizedQ = {
    yearLabel: q.yearLabel ?? null,
    facultyId: q.facultyId ?? null,
    facultySlug: q.facultySlug ?? null,
    examYear: q.examYear ?? null,
    sittingLabel: q.sittingLabel ?? null,
    packFaculties: q.packFaculties ?? null,
    category: q.category ?? null,
  };

  // (b) Canonical PackConfig + PremiumScope check.
  if (
    isQuestionAllowedForUser(normalizedQ, premiumScope?.packAccesses ?? [], configsMap, {
      allResidanatFaculties: Boolean(premiumScope?.allResidanatFaculties),
    })
  ) {
    return true;
  }

  // (c) Legacy UserPack / module-scoped grants — blocked if the question's pack is hidden.
  if (isQuestionPackHidden(normalizedQ, configsMap)) {
    return false;
  }

  return isQuestionEntitled(userEnt, q);
}

export function isAnnalesFreeScope(
  opts: {
    packKey?: string;
    hasExamYear?: boolean;
    yearLabel?: string;
    facultySlug?: string | null;
  },
  configsMap?: Map<string, PackConfigRow>
): boolean {
  if (opts.packKey && opts.packKey.startsWith("annales-")) {
    if (!configsMap) return true;
    return resolvePackConfig(configsMap, opts.packKey).accessMode === "free";
  }
  if (opts.hasExamYear === true && (!opts.yearLabel || opts.yearLabel === "Résidanat")) {
    if (!configsMap) return true;
    const facSlug =
      opts.facultySlug && opts.facultySlug !== "medicine" && opts.facultySlug !== "national"
        ? opts.facultySlug
        : null;
    const packKey = facSlug ? `annales-${facSlug}` : "annales-national";
    return resolvePackConfig(configsMap, packKey).accessMode === "free";
  }
  return false;
}

/**
 * Free-tier Externat practice scope: when `configsMap` is provided, an Externat pack is
 * only treated as free if its effective `PackConfig` accessMode is `"free"` (never pretends
 * a `"premium"` or `"hidden"` pack is free, so counts and session creation never disagree).
 */
export function isFreeExternatScope(
  entitlements: UserEntitlements,
  opts: {
    packKey?: string;
    yearLabel?: string;
    yearLabels?: string[];
    facultyId?: string;
    facultyIds?: string[];
    sittingFaculty?: string;
    lockedSittingFaculty?: string;
    facultySlug?: string | null;
  },
  configsMap?: Map<string, PackConfigRow>
): boolean {
  if (hasAnyPaidEntitlement(entitlements)) return false;
  if (opts.packKey && !opts.packKey.startsWith("externat-")) return false;
  if (opts.facultyId || (opts.facultyIds && opts.facultyIds.length > 0)) return false;

  if (configsMap) {
    const sittingFac = opts.lockedSittingFaculty ?? opts.sittingFaculty ?? null;
    const facSlug =
      opts.facultySlug ?? (sittingFac ? SITTING_FACULTY_TO_SLUG[sittingFac] ?? null : null);

    if (opts.packKey && opts.packKey.startsWith("externat-")) {
      return resolvePackConfig(configsMap, opts.packKey, facSlug).accessMode === "free";
    }
    if (opts.yearLabel && opts.yearLabel !== "Résidanat") {
      const norm = normalizeYearScope(opts.yearLabel);
      if (norm?.kind === "externat") {
        return resolvePackConfig(configsMap, norm.packKey, facSlug).accessMode === "free";
      }
      return false;
    }
    if (opts.yearLabels && opts.yearLabels.length > 0) {
      return opts.yearLabels.every((yl) => {
        const norm = normalizeYearScope(yl);
        return (
          norm?.kind === "externat" &&
          resolvePackConfig(configsMap, norm.packKey, facSlug).accessMode === "free"
        );
      });
    }
    return false;
  }

  if (opts.packKey && opts.packKey.startsWith("externat-")) return true;
  if (opts.yearLabel && opts.yearLabel !== "Résidanat") return true;
  if (opts.yearLabels && opts.yearLabels.length > 0 && opts.yearLabels.every((yl) => yl !== "Résidanat")) {
    return true;
  }
  return false;
}

/**
 * Validates whether a requested scope (faculty, sittingFaculty, study year, packKey)
 * is permitted for this user. Returns an error message string if blocked (403 PACK_REQUIRED),
 * or `null` if permitted (either as an entitled paid grant OR under an active free pack).
 */
export function checkRequestedFacultyAccess(
  entitlements: UserEntitlements,
  req: {
    facultyId?: string;
    facultyIds?: string[];
    facultySlug?: string | null;
    sittingFaculty?: string;
    lockedSittingFaculty?: string;
    sittingFaculties?: string[];
    sittingLabel?: string;
    packKey?: string;
    hasExamYear?: boolean;
    yearLabel?: string;
    yearLabels?: string[];
    yearId?: string;
    moduleIds?: string[];
  },
  configsMap?: Map<string, PackConfigRow>
): string | null {
  if (hasFullFacultyAccess(entitlements)) return null;

  const inferredSittingFac =
    req.lockedSittingFaculty ??
    req.sittingFaculty ??
    (req.sittingFaculties && req.sittingFaculties.length === 1 ? req.sittingFaculties[0] : undefined) ??
    (req.sittingLabel ? extractSittingFacultyPrefix(req.sittingLabel) ?? undefined : undefined);
  const facSlug =
    req.facultySlug ??
    (inferredSittingFac ? SITTING_FACULTY_TO_SLUG[inferredSittingFac] ?? null : null);

  if (configsMap) {
    if (req.packKey) {
      const reqCfg = resolvePackConfig(configsMap, req.packKey, facSlug);
      if (reqCfg.accessMode === "hidden") {
        return "Ce pack n'est pas disponible.";
      }
      if (reqCfg.accessMode === "free") {
        return null;
      }
    } else {
      if (isAnnalesFreeScope({ ...req, facultySlug: facSlug }, configsMap)) {
        return null;
      }
      const normYear = normalizeYearScope(req.yearLabel);
      if (normYear?.kind === "externat") {
        const extCfg = resolvePackConfig(configsMap, normYear.packKey, facSlug);
        if (extCfg.accessMode === "hidden") {
          return "Ce pack n'est pas disponible.";
        }
        if (extCfg.accessMode === "free") {
          return null;
        }
      } else if (
        req.yearLabel === "Résidanat" ||
        Boolean(req.facultyId) ||
        Boolean(req.facultySlug && req.facultySlug !== "medicine")
      ) {
        if (facSlug) {
          const resCfg = resolvePackConfig(configsMap, `residanat-${facSlug}`);
          if (resCfg.accessMode === "hidden") {
            return "Ce pack n'est pas disponible.";
          }
          if (resCfg.accessMode === "free") {
            return null;
          }
        } else if (req.yearLabel === "Résidanat") {
          const resNatCfg = resolvePackConfig(configsMap, "residanat-national");
          if (resNatCfg.accessMode === "hidden") {
            return "Ce pack n'est pas disponible.";
          }
          if (resNatCfg.accessMode === "free") {
            return null;
          }
        }
      }
    }
  } else if (isAnnalesFreeScope(req)) {
    return null;
  }

  // Free user (zero paid grants): allow only when explicitly free in PackConfig (or legacy
  // no-configsMap fallback); block paid Résidanat / Externat / fac-* requests.
  if (!hasAnyPaidEntitlement(entitlements)) {
    if (isFreeExternatScope(entitlements, { ...req, sittingFaculty: inferredSittingFac, facultySlug: facSlug }, configsMap)) {
      return null;
    }
    return "Ce contenu nécessite un pack actif ou l'abonnement Pro.";
  }

  const requestedFacIds = [
    ...(req.facultyId ? [req.facultyId] : []),
    ...(req.facultyIds ?? []),
  ];
  const requestedSittingFacs = [
    ...(req.lockedSittingFaculty ? [req.lockedSittingFaculty] : []),
    ...(req.sittingFaculty ? [req.sittingFaculty] : []),
    ...(req.sittingFaculties ?? []),
  ];
  if (req.sittingLabel) {
    const prefix = extractSittingFacultyPrefix(req.sittingLabel);
    if (prefix) requestedSittingFacs.push(prefix);
  }

  const targetsResidanat =
    Boolean(req.packKey && req.packKey.startsWith("residanat-")) ||
    req.yearLabel === "Résidanat" ||
    Boolean(req.yearLabels && req.yearLabels.includes("Résidanat")) ||
    requestedFacIds.length > 0;

  const targetsExternat =
    Boolean(req.packKey && req.packKey.startsWith("externat-")) ||
    Boolean(req.yearLabel && req.yearLabel !== "Résidanat") ||
    Boolean(req.yearLabels && req.yearLabels.some((yl) => yl !== "Résidanat")) ||
    (!targetsResidanat && (requestedSittingFacs.length > 0 || Boolean(req.yearId)));

  if (targetsResidanat && targetsExternat) {
    // Mixed Résidanat + Externat in one request requires matching grants on both sides; verify each.
  }

  if (targetsResidanat) {
    const hasResAll = entitlements.grants.some((g) => g.kind === "residanat_all");
    const resFacGrants = entitlements.grants.filter(
      (g): g is Extract<EntitlementGrant, { kind: "residanat_faculty" }> => g.kind === "residanat_faculty"
    );
    if (!hasResAll && resFacGrants.length === 0) {
      return "Le Résidanat nécessite un pack Résidanat actif ou l'abonnement Pro.";
    }
    if (req.packKey === "residanat-national" && !hasResAll) {
      return "Le Pack Résidanat National nécessite l'offre Résidanat Toutes Facultés ou Pro.";
    }
    if (!hasResAll) {
      for (const fid of requestedFacIds) {
        if (!resFacGrants.some((g) => g.facultyId === fid)) {
          return "Cette faculté Résidanat nécessite un pack actif ou l'abonnement Pro.";
        }
      }
      for (const sf of requestedSittingFacs) {
        if (
          sf !== UNSPECIFIED_SITTING_FACULTY &&
          !resFacGrants.some((g) => g.sittingFaculty.toLowerCase() === sf.toLowerCase())
        ) {
          return `La faculté ${sf} nécessite un pack Résidanat actif ou l'abonnement Pro.`;
        }
      }
    }
  }

  if (targetsExternat) {
    const extGrants = entitlements.grants.filter(
      (g): g is Extract<EntitlementGrant, { kind: "externat_year_faculty" }> =>
        g.kind === "externat_year_faculty"
    );
    if (extGrants.length === 0) {
      return "L'Externat nécessite un pack Externat actif pour votre année et faculté.";
    }

    // Filter grants to the requested Externat year(s) — NEVER cross-match Year 1 to Year 2..6!
    let matchingYearGrants = extGrants;
    if (req.yearLabel && req.yearLabel !== "Résidanat") {
      matchingYearGrants = matchingYearGrants.filter((g) => g.yearLabel === req.yearLabel);
    }
    if (req.yearLabels && req.yearLabels.length > 0) {
      const extLabels = req.yearLabels.filter((yl) => yl !== "Résidanat");
      for (const yl of extLabels) {
        if (!extGrants.some((g) => g.yearLabel === yl)) {
          return `L'année ${yl} n'est pas incluse dans votre pack actif.`;
        }
      }
      matchingYearGrants = matchingYearGrants.filter((g) => extLabels.includes(g.yearLabel));
    }
    if (req.yearId) {
      matchingYearGrants = matchingYearGrants.filter((g) => g.yearIds.includes(req.yearId!));
    }

    if (matchingYearGrants.length === 0) {
      return "Cette année d'étude n'est pas incluse dans votre pack actif.";
    }

    for (const sf of requestedSittingFacs) {
      if (sf === UNSPECIFIED_SITTING_FACULTY) continue;
      if (!matchingYearGrants.some((g) => g.sittingFaculty.toLowerCase() === sf.toLowerCase())) {
        return `La faculté ${sf} n'est pas débloquée pour cette année d'étude.`;
      }
    }
  }

  return null;
}

/**
 * Builds a strict tuple-scoped Prisma `QuestionWhereInput` filter so queries
 * only ever match `(Year N AND (Faculty OR generic Externat of Year N))` for Externat
 * grants, `fac-<city>` for Résidanat grants, and any packs configured as `"free"` in `PackConfig`.
 */
export function buildEntitledQuestionPrismaFilter(
  entitlements: UserEntitlements,
  opts?: {
    packKey?: string;
    hasExamYear?: boolean;
    yearLabel?: string;
    yearLabels?: string[];
    facultyId?: string;
    facultyIds?: string[];
    facultySlug?: string | null;
    sittingFaculty?: string;
    lockedSittingFaculty?: string;
  },
  configsMap?: Map<string, PackConfigRow>
): Prisma.QuestionWhereInput | null {
  if (hasFullFacultyAccess(entitlements)) return null;

  const sittingFac = opts?.lockedSittingFaculty ?? opts?.sittingFaculty ?? null;
  const facSlug =
    opts?.facultySlug ?? (sittingFac ? SITTING_FACULTY_TO_SLUG[sittingFac] ?? null : null);

  if (opts && isAnnalesFreeScope({ ...opts, facultySlug: facSlug }, configsMap)) {
    if (configsMap) {
      if (opts.packKey && opts.packKey.startsWith("annales-fac-")) {
        const slug = opts.packKey.slice("annales-".length);
        return {
          examYear: { not: null },
          unit: { module: { year: { label: "Résidanat", faculty: { slug } } } },
        };
      }
      if (resolvePackConfig(configsMap, "annales-national").accessMode === "free") {
        const excluded = getExcludedFreeAnnalesFacultySlugs(configsMap);
        return {
          examYear: { not: null },
          unit: {
            module: {
              year: {
                label: "Résidanat",
                ...(excluded.length > 0 ? { faculty: { slug: { notIn: excluded } } } : {}),
              },
            },
          },
        };
      }
      if (facSlug) {
        return {
          examYear: { not: null },
          unit: { module: { year: { label: "Résidanat", faculty: { slug: facSlug } } } },
        };
      }
      const freeSlugs = getFreeAnnalesFacultySlugs(configsMap);
      return freeSlugs.length > 0
        ? {
            examYear: { not: null },
            unit: { module: { year: { label: "Résidanat", faculty: { slug: { in: freeSlugs } } } } },
          }
        : { id: { in: [] } };
    }
    return {
      examYear: { not: null },
      unit: { module: { year: { label: "Résidanat" } } },
    };
  }

  if (opts && configsMap && opts.packKey) {
    const reqCfg = resolvePackConfig(configsMap, opts.packKey, facSlug);
    if (reqCfg.accessMode === "hidden") {
      return { id: { in: [] } };
    }
    if (reqCfg.accessMode === "free") {
      if (opts.packKey.startsWith("externat-")) {
        const yearNum = Number(opts.packKey.replace("externat-y", ""));
        if (Number.isInteger(yearNum) && yearNum >= 1 && yearNum <= 6) {
          return { unit: { module: { year: { label: `Year ${yearNum}` } } } };
        }
      } else if (opts.packKey === "residanat-national") {
        return {
          OR: [
            { unit: { module: { year: { label: "Résidanat", faculty: { slug: { startsWith: "fac-" } } } } } },
            { unit: { module: { year: { label: { in: [...EXTERNAT_YEAR_LABELS] } } } } },
          ],
        };
      } else if (opts.packKey.startsWith("residanat-fac-")) {
        const slug = opts.packKey.slice("residanat-".length);
        return {
          OR: [
            { unit: { module: { year: { label: "Résidanat", faculty: { slug } } } } },
            { unit: { module: { year: { label: { in: [...EXTERNAT_YEAR_LABELS] } } } } },
          ],
        };
      }
    }
  }

  if (opts && isFreeExternatScope(entitlements, { ...opts, sittingFaculty: sittingFac ?? undefined, facultySlug: facSlug }, configsMap)) {
    return {
      unit: { module: { year: { label: { not: "Résidanat" } } } },
    };
  }

  const orClauses: Prisma.QuestionWhereInput[] = [];
  for (const grant of entitlements.grants) {
    if (grant.kind === "residanat_all") {
      orClauses.push({
        unit: {
          module: {
            year: {
              label: "Résidanat",
              faculty: { slug: { startsWith: "fac-" } },
            },
          },
        },
      });
    } else if (grant.kind === "residanat_faculty") {
      orClauses.push({
        unit: {
          module: {
            ...(grant.moduleIds.length > 0 ? { id: { in: grant.moduleIds } } : {}),
            year: {
              label: "Résidanat",
              facultyId: grant.facultyId,
            },
          },
        },
      });
    } else if (grant.kind === "externat_year_faculty") {
      orClauses.push({
        AND: [
          {
            unit: {
              module: {
                ...(grant.moduleIds.length > 0 ? { id: { in: grant.moduleIds } } : {}),
                year: { label: grant.yearLabel },
              },
            },
          },
          {
            OR: [
              { sittingLabel: grant.sittingFaculty },
              { sittingLabel: { startsWith: `${grant.sittingFaculty} ` } },
              { packFaculties: { has: grant.sittingFaculty } },
              { sittingLabel: null },
              { sittingLabel: "" },
              { sittingLabel: "Externat" },
              { sittingLabel: { startsWith: "Externat " } },
            ],
          },
        ],
      });
    }
  }

  if (configsMap) {
    if (resolvePackConfig(configsMap, "annales-national").accessMode === "free") {
      const excluded = getExcludedFreeAnnalesFacultySlugs(configsMap);
      orClauses.push({
        examYear: { not: null },
        unit: {
          module: {
            year: {
              label: "Résidanat",
              ...(excluded.length > 0 ? { faculty: { slug: { notIn: excluded } } } : {}),
            },
          },
        },
      });
    } else {
      const freeSlugs = getFreeAnnalesFacultySlugs(configsMap);
      if (freeSlugs.length > 0) {
        orClauses.push({
          examYear: { not: null },
          unit: { module: { year: { label: "Résidanat", faculty: { slug: { in: freeSlugs } } } } },
        });
      }
    }

    for (let i = 0; i < EXTERNAT_YEAR_LABELS.length; i++) {
      const yearLabel = EXTERNAT_YEAR_LABELS[i]!;
      const packKey = `externat-y${i + 1}`;
      if (resolvePackConfig(configsMap, packKey).accessMode === "free") {
        orClauses.push({ unit: { module: { year: { label: yearLabel } } } });
      }
    }
    for (const [key, row] of configsMap.entries()) {
      if (row.accessMode !== "free") continue;
      const colonIdx = key.indexOf(":");
      if (key.startsWith("externat-y") && colonIdx > 0) {
        const baseKey = key.slice(0, colonIdx);
        const slug = key.slice(colonIdx + 1);
        const yearNum = Number(baseKey.replace("externat-y", ""));
        const sittingName = SLUG_TO_SITTING_FACULTY[slug];
        if (Number.isInteger(yearNum) && yearNum >= 1 && yearNum <= 6 && sittingName) {
          orClauses.push({
            AND: [
              { unit: { module: { year: { label: `Year ${yearNum}` } } } },
              {
                OR: [
                  { sittingLabel: sittingName },
                  { sittingLabel: { startsWith: `${sittingName} ` } },
                  { packFaculties: { has: sittingName } },
                ],
              },
            ],
          });
        }
      } else if (key === "residanat-national") {
        orClauses.push({
          unit: { module: { year: { label: "Résidanat", faculty: { slug: { startsWith: "fac-" } } } } },
        });
      } else if (key.startsWith("residanat-fac-")) {
        const slug = key.slice("residanat-".length);
        orClauses.push({
          unit: { module: { year: { label: "Résidanat", faculty: { slug } } } },
        });
      }
    }
  }

  if (orClauses.length === 0) {
    if (configsMap) {
      return { id: { in: [] } };
    }
    // Legacy fallback when configsMap is not provided: restrict to Free Annales only.
    return {
      examYear: { not: null },
      unit: { module: { year: { label: "Résidanat" } } },
    };
  }

  return orClauses.length === 1 ? orClauses[0]! : { OR: orClauses };
}

/**
 * Builds a strict tuple-scoped SQL predicate for `computeQuestionCounts` CTE `baseClauses`.
 */
export function buildEntitledCountsSqlClause(
  entitlements: UserEntitlements,
  opts: {
    packKey?: string;
    hasExamYear?: boolean;
    yearLabel?: string;
    facultyId?: string;
    facultyIds?: string[];
    facultySlug?: string | null;
    sittingFaculty?: string;
    lockedSittingFaculty?: string;
  },
  configsMap?: Map<string, PackConfigRow>
): Prisma.Sql | null {
  if (hasFullFacultyAccess(entitlements)) return null;

  const sittingFac = opts.lockedSittingFaculty ?? opts.sittingFaculty ?? null;
  const facSlug =
    opts.facultySlug ?? (sittingFac ? SITTING_FACULTY_TO_SLUG[sittingFac] ?? null : null);

  if (isAnnalesFreeScope({ ...opts, facultySlug: facSlug }, configsMap)) {
    if (configsMap) {
      if (opts.packKey && opts.packKey.startsWith("annales-fac-")) {
        const slug = opts.packKey.slice("annales-".length);
        return Prisma.sql`(q.exam_year IS NOT NULL AND y.label = 'Résidanat' AND f.slug = ${slug})`;
      }
      if (resolvePackConfig(configsMap, "annales-national").accessMode === "free") {
        const excluded = getExcludedFreeAnnalesFacultySlugs(configsMap);
        return excluded.length > 0
          ? Prisma.sql`(q.exam_year IS NOT NULL AND y.label = 'Résidanat' AND f.slug <> ALL(${excluded}::text[]))`
          : Prisma.sql`(q.exam_year IS NOT NULL AND y.label = 'Résidanat')`;
      }
      if (facSlug) {
        return Prisma.sql`(q.exam_year IS NOT NULL AND y.label = 'Résidanat' AND f.slug = ${facSlug})`;
      }
      const freeSlugs = getFreeAnnalesFacultySlugs(configsMap);
      return freeSlugs.length > 0
        ? Prisma.sql`(q.exam_year IS NOT NULL AND y.label = 'Résidanat' AND f.slug = ANY(${freeSlugs}::text[]))`
        : Prisma.sql`FALSE`;
    }
    return Prisma.sql`(q.exam_year IS NOT NULL AND y.label = 'Résidanat')`;
  }

  if (configsMap && opts.packKey) {
    const reqCfg = resolvePackConfig(configsMap, opts.packKey, facSlug);
    if (reqCfg.accessMode === "hidden") {
      return Prisma.sql`FALSE`;
    }
    if (reqCfg.accessMode === "free") {
      if (opts.packKey.startsWith("externat-")) {
        const yearNum = Number(opts.packKey.replace("externat-y", ""));
        if (Number.isInteger(yearNum) && yearNum >= 1 && yearNum <= 6) {
          const yl = `Year ${yearNum}`;
          return Prisma.sql`(y.label = ${yl} AND y.label <> 'Résidanat')`;
        }
      } else if (opts.packKey === "residanat-national") {
        return Prisma.sql`(y.label = 'Résidanat' AND f.slug LIKE 'fac-%')`;
      } else if (opts.packKey.startsWith("residanat-fac-")) {
        const slug = opts.packKey.slice("residanat-".length);
        return Prisma.sql`(y.label = 'Résidanat' AND f.slug = ${slug})`;
      }
    }
  }

  if (isFreeExternatScope(entitlements, { ...opts, sittingFaculty: sittingFac ?? undefined, facultySlug: facSlug }, configsMap)) {
    return Prisma.sql`(y.label <> 'Résidanat')`;
  }

  const orClauses: Prisma.Sql[] = [];
  for (const grant of entitlements.grants) {
    if (grant.kind === "residanat_all") {
      orClauses.push(Prisma.sql`(y.label = 'Résidanat' AND f.slug LIKE 'fac-%')`);
    } else if (grant.kind === "residanat_faculty") {
      const modSql =
        grant.moduleIds.length > 0
          ? Prisma.sql` AND u.module_id = ANY(${grant.moduleIds}::uuid[])`
          : Prisma.empty;
      orClauses.push(Prisma.sql`(y.label = 'Résidanat' AND y.faculty_id = ${grant.facultyId}::uuid${modSql})`);
    } else if (grant.kind === "externat_year_faculty") {
      const modSql =
        grant.moduleIds.length > 0
          ? Prisma.sql` AND u.module_id = ANY(${grant.moduleIds}::uuid[])`
          : Prisma.empty;
      orClauses.push(
        Prisma.sql`(y.label = ${grant.yearLabel} AND y.label <> 'Résidanat'${modSql} AND (q.sitting_label = ${grant.sittingFaculty} OR q.sitting_label LIKE ${`${grant.sittingFaculty} %`} OR ${grant.sittingFaculty} = ANY(q.pack_faculties) OR q.sitting_label IS NULL OR btrim(q.sitting_label) = '' OR q.sitting_label = 'Externat' OR q.sitting_label LIKE 'Externat %'))`
      );
    }
  }

  if (configsMap) {
    if (resolvePackConfig(configsMap, "annales-national").accessMode === "free") {
      const excluded = getExcludedFreeAnnalesFacultySlugs(configsMap);
      orClauses.push(
        excluded.length > 0
          ? Prisma.sql`(q.exam_year IS NOT NULL AND y.label = 'Résidanat' AND f.slug <> ALL(${excluded}::text[]))`
          : Prisma.sql`(q.exam_year IS NOT NULL AND y.label = 'Résidanat')`
      );
    } else {
      const freeSlugs = getFreeAnnalesFacultySlugs(configsMap);
      if (freeSlugs.length > 0) {
        orClauses.push(
          Prisma.sql`(q.exam_year IS NOT NULL AND y.label = 'Résidanat' AND f.slug = ANY(${freeSlugs}::text[]))`
        );
      }
    }

    for (let i = 0; i < EXTERNAT_YEAR_LABELS.length; i++) {
      const yearLabel = EXTERNAT_YEAR_LABELS[i]!;
      const packKey = `externat-y${i + 1}`;
      if (resolvePackConfig(configsMap, packKey).accessMode === "free") {
        orClauses.push(Prisma.sql`(y.label = ${yearLabel} AND y.label <> 'Résidanat')`);
      }
    }
    for (const [key, row] of configsMap.entries()) {
      if (row.accessMode !== "free") continue;
      const colonIdx = key.indexOf(":");
      if (key.startsWith("externat-y") && colonIdx > 0) {
        const baseKey = key.slice(0, colonIdx);
        const slug = key.slice(colonIdx + 1);
        const yearNum = Number(baseKey.replace("externat-y", ""));
        const sittingName = SLUG_TO_SITTING_FACULTY[slug];
        if (Number.isInteger(yearNum) && yearNum >= 1 && yearNum <= 6 && sittingName) {
          const yl = `Year ${yearNum}`;
          orClauses.push(
            Prisma.sql`(y.label = ${yl} AND y.label <> 'Résidanat' AND (q.sitting_label = ${sittingName} OR q.sitting_label LIKE ${`${sittingName} %`} OR ${sittingName} = ANY(q.pack_faculties)))`
          );
        }
      } else if (key === "residanat-national") {
        orClauses.push(Prisma.sql`(y.label = 'Résidanat' AND f.slug LIKE 'fac-%')`);
      } else if (key.startsWith("residanat-fac-")) {
        const slug = key.slice("residanat-".length);
        orClauses.push(Prisma.sql`(y.label = 'Résidanat' AND f.slug = ${slug})`);
      }
    }
  }

  if (orClauses.length === 0) {
    return Prisma.sql`FALSE`;
  }

  return Prisma.sql`(${Prisma.join(orClauses, " OR ")})`;
}
