import { randomBytes } from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { ApiError } from "./errors";
import {
  facultyShortName,
  normalizeYearScope,
  SLUG_TO_SITTING_FACULTY,
  type ResolvedPackConfig,
} from "./pack-scope";

type DbClient = PrismaClient | Prisma.TransactionClient;

export type PackDuration = "1m" | "3m" | "1y";

export const PACK_DURATIONS: readonly PackDuration[] = ["1m", "3m", "1y"] as const;

export const DURATION_META: Record<
  PackDuration,
  { months: number; days: number; labelFr: string; labelEn: string }
> = {
  "1m": { months: 1, days: 30, labelFr: "1 mois", labelEn: "1 month" },
  "3m": { months: 3, days: 90, labelFr: "3 mois", labelEn: "3 months" },
  "1y": { months: 12, days: 365, labelFr: "1 an", labelEn: "1 year" },
};

// Default DA (DZD) prices when PackConfig has null overrides.
export const DEFAULT_PACK_PRICES_DZD: Record<
  "externat" | "residanat" | "annales",
  Record<PackDuration, number>
> = {
  externat: { "1m": 500, "3m": 1200, "1y": 2500 },
  residanat: { "1m": 700, "3m": 1700, "1y": 3500 },
  annales: { "1m": 500, "3m": 1200, "1y": 2500 },
};

export interface PricingSettingsData {
  groupEnabled: boolean;
  groupMinSize: number;
  groupDiscountPercent: number;
  referralEnabled: boolean;
  referralDiscountPercent: number;
  referralRewardDays: number;
  referralRewardAiCredits: number;
}

export const DEFAULT_PRICING_SETTINGS: PricingSettingsData = {
  groupEnabled: true,
  groupMinSize: 4,
  groupDiscountPercent: 20,
  referralEnabled: true,
  referralDiscountPercent: 10,
  referralRewardDays: 15,
  referralRewardAiCredits: 20,
};

const SETTINGS_CACHE_TTL_MS = 30_000;
let settingsCache: { expiresAt: number; data: PricingSettingsData } | null = null;

export function invalidatePricingSettingsCache(): void {
  settingsCache = null;
}

export async function loadPricingSettings(client: DbClient): Promise<PricingSettingsData> {
  const now = Date.now();
  if (settingsCache && now < settingsCache.expiresAt) {
    return settingsCache.data;
  }
  const row = await client.pricingSettings.findUnique({ where: { id: "default" } });
  const data: PricingSettingsData = row
    ? {
        groupEnabled: row.groupEnabled,
        groupMinSize: row.groupMinSize,
        groupDiscountPercent: row.groupDiscountPercent,
        referralEnabled: row.referralEnabled,
        referralDiscountPercent: row.referralDiscountPercent,
        referralRewardDays: row.referralRewardDays,
        referralRewardAiCredits: row.referralRewardAiCredits,
      }
    : { ...DEFAULT_PRICING_SETTINGS };
  settingsCache = { expiresAt: now + SETTINGS_CACHE_TTL_MS, data };
  return data;
}

export function packKindFromSlug(packSlug: string): "externat" | "residanat" | "annales" {
  if (packSlug.startsWith("annales-")) return "annales";
  if (packSlug.startsWith("residanat-")) return "residanat";
  return "externat";
}

export function defaultPricesForPackSlug(packSlug: string): Record<PackDuration, number> {
  return DEFAULT_PACK_PRICES_DZD[packKindFromSlug(packSlug)];
}

export function computeDurationEndDate(from: Date, duration: PackDuration): Date {
  const end = new Date(from);
  if (duration === "1m") {
    end.setMonth(end.getMonth() + 1);
  } else if (duration === "3m") {
    end.setMonth(end.getMonth() + 3);
  } else {
    end.setFullYear(end.getFullYear() + 1);
  }
  return end;
}

export interface DurationPriceBreakdown {
  originalDzd: number;
  finalDzd: number;
  perMonthDzd: number;
  endDate: string;
}

export interface PackPricingPayload {
  currency: "DZD";
  startingPriceDzd: number;
  isTotalDiscount: boolean;
  discountPercent: number;
  durations: Record<PackDuration, DurationPriceBreakdown>;
}

export function buildPackPricing(
  packSlug: string,
  cfg: Pick<ResolvedPackConfig, "accessMode" | "price1MonthDzd" | "price3MonthsDzd" | "price1YearDzd">,
  now: Date = new Date()
): PackPricingPayload {
  const defaults = defaultPricesForPackSlug(packSlug);
  const original1m = cfg.price1MonthDzd ?? defaults["1m"];
  const original3m = cfg.price3MonthsDzd ?? defaults["3m"];
  const original1y = cfg.price1YearDzd ?? defaults["1y"];

  const isFree = cfg.accessMode === "free";
  const isTotalDiscount = isFree && original1m > 0;
  const discountPercent = isTotalDiscount ? 100 : 0;

  const makeEntry = (duration: PackDuration, originalDzd: number): DurationPriceBreakdown => {
    const finalDzd = isFree ? 0 : originalDzd;
    const months = DURATION_META[duration].months;
    return {
      originalDzd,
      finalDzd,
      perMonthDzd: Math.round(finalDzd / months),
      endDate: computeDurationEndDate(now, duration).toISOString(),
    };
  };

  return {
    currency: "DZD",
    startingPriceDzd: original1m,
    isTotalDiscount,
    discountPercent,
    durations: {
      "1m": makeEntry("1m", original1m),
      "3m": makeEntry("3m", original3m),
      "1y": makeEntry("1y", original1y),
    },
  };
}

// ---------------------------------------------------------------------------
// Student Referral Code generator (HAM-XXXXXX)
// ---------------------------------------------------------------------------

const REFERRAL_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomReferralCode(): string {
  const bytes = randomBytes(6);
  let suffix = "";
  for (let i = 0; i < 6; i++) {
    suffix += REFERRAL_ALPHABET[bytes[i] % REFERRAL_ALPHABET.length];
  }
  return `HAM-${suffix}`;
}

export async function ensureUserReferralCode(client: DbClient, userId: string): Promise<string> {
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { referralCode: true },
  });
  if (user?.referralCode) return user.referralCode;

  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = randomReferralCode();
    try {
      const updated = await client.user.update({
        where: { id: userId },
        data: { referralCode: candidate },
        select: { referralCode: true },
      });
      if (updated.referralCode) return updated.referralCode;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        continue;
      }
      throw err;
    }
  }
  throw new ApiError(500, "REFERRAL_CODE_GENERATION_FAILED", "Could not generate a unique referral code.");
}

// ---------------------------------------------------------------------------
// Pack -> strict (Faculty, Year) resolver for subscriptions & orders
// ---------------------------------------------------------------------------

export interface ResolvedPackTarget {
  packSlug: string;
  facultyId: string;
  facultySlug: string;
  facultyName: string;
  yearId: string;
  yearLabel: string;
}

export async function resolvePackTarget(
  client: DbClient,
  packSlug: string,
  facultySlug?: string | null
): Promise<ResolvedPackTarget> {
  const validFacSlug =
    facultySlug && facultySlug.startsWith("fac-") && facultySlug !== "medicine" ? facultySlug : null;

  if (packSlug === "residanat-national" || packSlug === "annales-national") {
    if (!validFacSlug) {
      throw new ApiError(
        400,
        "FACULTY_REQUIRED",
        "Veuillez sélectionner votre faculté pour acheter ce pack."
      );
    }
    const effectiveSlug =
      packSlug === "residanat-national" ? `residanat-${validFacSlug}` : `annales-${validFacSlug}`;
    return resolvePackTarget(client, effectiveSlug, validFacSlug);
  }

  if (packSlug.startsWith("residanat-fac-") || packSlug.startsWith("annales-fac-")) {
    const slug = packSlug.startsWith("residanat-fac-")
      ? packSlug.slice("residanat-".length)
      : packSlug.slice("annales-".length);
    const fac = await client.faculty.findFirst({
      where: { slug, rolloutStatus: { in: ["beta", "live"] } },
      select: { id: true, slug: true, name: true },
    });
    if (!fac) throw new ApiError(404, "FACULTY_NOT_FOUND", "Faculté introuvable pour ce pack.");
    const years = await client.year.findMany({
      where: { facultyId: fac.id },
      select: { id: true, label: true },
    });
    const resYear = years.find((y) => normalizeYearScope(y.label)?.kind === "residanat");
    if (!resYear) {
      throw new ApiError(400, "YEAR_NOT_FOUND", "L'année Résidanat n'est pas configurée pour cette faculté.");
    }
    return {
      packSlug,
      facultyId: fac.id,
      facultySlug: fac.slug,
      facultyName: fac.name,
      yearId: resYear.id,
      yearLabel: resYear.label,
    };
  }

  const extMatch = /^externat-y([1-6])$/.exec(packSlug);
  if (extMatch) {
    const yearNumber = Number(extMatch[1]);
    if (!validFacSlug) {
      throw new ApiError(
        400,
        "FACULTY_REQUIRED",
        "Veuillez sélectionner votre faculté pour acheter ce pack d'Externat."
      );
    }
    const fac = await client.faculty.findFirst({
      where: { slug: validFacSlug, rolloutStatus: { in: ["beta", "live"] } },
      select: { id: true, slug: true, name: true },
    });
    if (!fac) throw new ApiError(404, "FACULTY_NOT_FOUND", "Faculté sélectionnée introuvable.");
    const years = await client.year.findMany({
      where: { facultyId: fac.id },
      select: { id: true, label: true },
    });
    const targetYear = years.find((y) => {
      const norm = normalizeYearScope(y.label);
      return norm?.kind === "externat" && norm.yearNumber === yearNumber;
    });
    if (!targetYear) {
      throw new ApiError(
        400,
        "YEAR_NOT_FOUND",
        `L'année ${yearNumber} n'est pas configurée pour ${facultyShortName(fac.name)}.`
      );
    }
    return {
      packSlug,
      facultyId: fac.id,
      facultySlug: fac.slug,
      facultyName: fac.name,
      yearId: targetYear.id,
      yearLabel: targetYear.label,
    };
  }

  throw new ApiError(
    400,
    "PACK_NOT_PURCHASABLE",
    "Ce pack ne nécessite pas d'achat individuel ou veuillez choisir une faculté précise."
  );
}

// ---------------------------------------------------------------------------
// Single Server-Side Quote Calculator
// ---------------------------------------------------------------------------

export interface GroupMemberVerified {
  userId: string;
  email: string;
  fullName: string | null;
  isLeader: boolean;
}

export interface ComputedPackQuote {
  packSlug: string;
  duration: PackDuration;
  endDate: string;
  isFree: boolean;
  isTotalDiscount: boolean;
  unitPriceDzd: number;
  originalPriceDzd: number;
  discountDzd: number;
  finalPriceDzd: number;
  discountPercent: number;
  discountReason: "free" | "group" | "promo" | "referral" | null;
  appliedLabel: string | null;
  stackingNotice: string | null;
  promoCodeId: string | null;
  promoCode: string | null;
  referralUserId: string | null;
  referralCode: string | null;
  group: {
    memberCount: number;
    minSize: number;
    discountPercent: number;
    perStudentDzd: number;
    totalOriginalDzd: number;
    totalDiscountDzd: number;
    totalFinalDzd: number;
    members: GroupMemberVerified[];
  } | null;
}

function asStringArray(value: Prisma.JsonValue | null | undefined): string[] | null {
  if (!Array.isArray(value)) return null;
  const arr = value.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  return arr.length > 0 ? arr : null;
}

export async function computePackQuote(
  client: DbClient,
  opts: {
    buyerUserId: string;
    packSlug: string;
    cfg: ResolvedPackConfig;
    duration: PackDuration;
    promoCode?: string | null;
    groupMemberEmails?: string[] | null;
    now?: Date;
  }
): Promise<ComputedPackQuote> {
  const now = opts.now ?? new Date();
  const pricing = buildPackPricing(opts.packSlug, opts.cfg, now);
  const durPricing = pricing.durations[opts.duration];
  const unitPriceDzd = durPricing.originalDzd;
  const endDate = durPricing.endDate;

  // 1. Free pack (100% total discount)
  if (opts.cfg.accessMode === "free") {
    return {
      packSlug: opts.packSlug,
      duration: opts.duration,
      endDate,
      isFree: true,
      isTotalDiscount: true,
      unitPriceDzd,
      originalPriceDzd: unitPriceDzd,
      discountDzd: unitPriceDzd,
      finalPriceDzd: 0,
      discountPercent: 100,
      discountReason: "free",
      appliedLabel: "Offre gratuite (-100%)",
      stackingNotice: null,
      promoCodeId: null,
      promoCode: null,
      referralUserId: null,
      referralCode: null,
      group: null,
    };
  }

  if (opts.cfg.accessMode === "hidden") {
    throw new ApiError(404, "PACK_NOT_FOUND", "Ce pack n'est pas disponible.");
  }

  const settings = await loadPricingSettings(client);
  const rawGroupEmails = (opts.groupMemberEmails ?? [])
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);
  const rawPromo = opts.promoCode?.trim().toUpperCase() || null;

  // 2. Group purchase (4+ students)
  if (rawGroupEmails.length > 0) {
    if (!settings.groupEnabled) {
      throw new ApiError(400, "GROUP_DISCOUNT_DISABLED", "L'offre groupe est actuellement désactivée.");
    }

    const leader = await client.user.findUnique({
      where: { id: opts.buyerUserId },
      select: { id: true, email: true, fullName: true, status: true },
    });
    if (!leader || leader.status === "deleted") {
      throw new ApiError(404, "USER_NOT_FOUND", "Compte utilisateur introuvable.");
    }

    const leaderEmailLower = leader.email?.trim().toLowerCase() ?? "";
    const uniqueOtherEmails = Array.from(
      new Set(rawGroupEmails.filter((e) => e !== leaderEmailLower))
    );

    const totalMemberCount = 1 + uniqueOtherEmails.length;
    if (totalMemberCount < settings.groupMinSize) {
      throw new ApiError(
        400,
        "GROUP_MIN_SIZE_NOT_MET",
        `L'offre groupe nécessite au moins ${settings.groupMinSize} étudiants (vous + ${settings.groupMinSize - 1} camarades inscrits).`
      );
    }

    // Lookup classmates case-insensitively
    const matchedUsers = await client.user.findMany({
      where: {
        status: { not: "deleted" },
        OR: uniqueOtherEmails.map((email) => ({
          email: { equals: email, mode: "insensitive" as const },
        })),
      },
      select: { id: true, email: true, fullName: true },
    });

    const foundByEmail = new Map(
      matchedUsers
        .filter((u) => u.email)
        .map((u) => [u.email!.trim().toLowerCase(), u])
    );

    const missingEmails = uniqueOtherEmails.filter((e) => !foundByEmail.has(e));
    if (missingEmails.length > 0) {
      throw new ApiError(
        400,
        "GROUP_MEMBER_NOT_FOUND",
        `Compte introuvable pour : ${missingEmails.join(", ")}. Chaque membre du groupe doit avoir un compte Hamame.`
      );
    }

    const members: GroupMemberVerified[] = [
      {
        userId: leader.id,
        email: leader.email ?? "",
        fullName: leader.fullName,
        isLeader: true,
      },
      ...uniqueOtherEmails.map((email) => {
        const u = foundByEmail.get(email)!;
        return {
          userId: u.id,
          email: u.email ?? email,
          fullName: u.fullName,
          isLeader: false,
        };
      }),
    ];

    const totalOriginalDzd = totalMemberCount * unitPriceDzd;
    const totalDiscountDzd = Math.round((totalOriginalDzd * settings.groupDiscountPercent) / 100);
    const totalFinalDzd = Math.max(0, totalOriginalDzd - totalDiscountDzd);
    const perStudentDzd = Math.round(totalFinalDzd / totalMemberCount);

    const stackingNotice = rawPromo
      ? "L'offre groupe n'est pas cumulable avec un code promo ou de parrainage ; la remise groupe a été appliquée."
      : null;

    return {
      packSlug: opts.packSlug,
      duration: opts.duration,
      endDate,
      isFree: false,
      isTotalDiscount: false,
      unitPriceDzd,
      originalPriceDzd: totalOriginalDzd,
      discountDzd: totalDiscountDzd,
      finalPriceDzd: totalFinalDzd,
      discountPercent: settings.groupDiscountPercent,
      discountReason: "group",
      appliedLabel: `Offre Groupe (${totalMemberCount} étudiants · -${settings.groupDiscountPercent}%)`,
      stackingNotice,
      promoCodeId: null,
      promoCode: null,
      referralUserId: null,
      referralCode: null,
      group: {
        memberCount: totalMemberCount,
        minSize: settings.groupMinSize,
        discountPercent: settings.groupDiscountPercent,
        perStudentDzd,
        totalOriginalDzd,
        totalDiscountDzd,
        totalFinalDzd,
        members,
      },
    };
  }

  // 3. PromoCode OR Student ReferralCode
  if (rawPromo) {
    // 3a. Check Admin PromoCode first
    const promo = await client.promoCode.findUnique({ where: { code: rawPromo } });
    if (promo) {
      if (!promo.isActive) {
        throw new ApiError(400, "PROMO_CODE_INACTIVE", "Ce code promo n'est plus actif.");
      }
      if (promo.expiresAt && promo.expiresAt < now) {
        throw new ApiError(400, "PROMO_CODE_EXPIRED", "Ce code promo a expiré.");
      }
      if (promo.maxUses !== null && promo.usedCount >= promo.maxUses) {
        throw new ApiError(400, "PROMO_CODE_MAX_USES", "Ce code promo a atteint sa limite d'utilisation.");
      }

      const allowedSlugs = asStringArray(promo.allowedPackSlugs);
      if (allowedSlugs && !allowedSlugs.includes(opts.packSlug)) {
        throw new ApiError(
          400,
          "PROMO_CODE_PACK_NOT_ELIGIBLE",
          "Ce code promo n'est pas valable pour ce pack."
        );
      }

      const allowedDurations = asStringArray(promo.allowedDurations);
      if (allowedDurations && !allowedDurations.includes(opts.duration)) {
        throw new ApiError(
          400,
          "PROMO_CODE_DURATION_NOT_ELIGIBLE",
          "Ce code promo n'est pas valable pour cette durée."
        );
      }

      if (promo.onePerUser) {
        const priorOrderCount = await client.packOrder.count({
          where: {
            userId: opts.buyerUserId,
            promoCodeId: promo.id,
            status: { in: ["pending", "approved"] },
          },
        });
        if (priorOrderCount > 0) {
          throw new ApiError(
            409,
            "PROMO_CODE_ALREADY_USED",
            "Vous avez déjà utilisé ce code promo."
          );
        }
      }

      let discountDzd = 0;
      let appliedLabel = `Code promo ${promo.code}`;
      if (promo.type === "percent" && promo.discountValue && promo.discountValue > 0) {
        const pct = Math.min(100, promo.discountValue);
        discountDzd = Math.round((unitPriceDzd * pct) / 100);
        appliedLabel = `Code promo ${promo.code} (-${pct}%)`;
      } else if (promo.type === "fixed_dzd" && promo.discountValue && promo.discountValue > 0) {
        discountDzd = Math.min(unitPriceDzd, promo.discountValue);
        appliedLabel = `Code promo ${promo.code} (-${discountDzd} DA)`;
      } else {
        throw new ApiError(
          400,
          "PROMO_CODE_NOT_CHECKOUT_DISCOUNT",
          "Ce code promo n'est pas applicable à une réduction de commande."
        );
      }

      const finalPriceDzd = Math.max(0, unitPriceDzd - discountDzd);
      const discountPercent =
        unitPriceDzd > 0 ? Math.round((discountDzd / unitPriceDzd) * 100) : 0;

      return {
        packSlug: opts.packSlug,
        duration: opts.duration,
        endDate,
        isFree: false,
        isTotalDiscount: false,
        unitPriceDzd,
        originalPriceDzd: unitPriceDzd,
        discountDzd,
        finalPriceDzd,
        discountPercent,
        discountReason: "promo",
        appliedLabel,
        stackingNotice: null,
        promoCodeId: promo.id,
        promoCode: promo.code,
        referralUserId: null,
        referralCode: null,
        group: null,
      };
    }

    // 3b. Check Student ReferralCode
    const referrer = await client.user.findUnique({
      where: { referralCode: rawPromo },
      select: { id: true, fullName: true, status: true, referralCode: true },
    });
    if (referrer && referrer.status !== "deleted") {
      if (!settings.referralEnabled) {
        throw new ApiError(400, "REFERRAL_DISABLED", "Le programme de parrainage est actuellement désactivé.");
      }
      if (referrer.id === opts.buyerUserId) {
        throw new ApiError(
          400,
          "SELF_REFERRAL_FORBIDDEN",
          "Vous ne pouvez pas utiliser votre propre code de parrainage."
        );
      }
      const buyer = await client.user.findUnique({
        where: { id: opts.buyerUserId },
        select: { referredById: true },
      });
      if (buyer?.referredById) {
        throw new ApiError(
          409,
          "REFERRAL_ALREADY_USED",
          "Vous avez déjà bénéficié d'une remise de parrainage."
        );
      }
      const priorReferralOrder = await client.packOrder.findFirst({
        where: {
          userId: opts.buyerUserId,
          referralUserId: { not: null },
          status: { in: ["pending", "approved"] },
        },
        select: { id: true },
      });
      if (priorReferralOrder) {
        throw new ApiError(
          409,
          "REFERRAL_ALREADY_USED",
          "Vous avez déjà bénéficié d'une remise de parrainage."
        );
      }

      const pct = Math.min(100, settings.referralDiscountPercent);
      const discountDzd = Math.round((unitPriceDzd * pct) / 100);
      const finalPriceDzd = Math.max(0, unitPriceDzd - discountDzd);

      return {
        packSlug: opts.packSlug,
        duration: opts.duration,
        endDate,
        isFree: false,
        isTotalDiscount: false,
        unitPriceDzd,
        originalPriceDzd: unitPriceDzd,
        discountDzd,
        finalPriceDzd,
        discountPercent: pct,
        discountReason: "referral",
        appliedLabel: `Parrainage ${referrer.referralCode} (-${pct}%)`,
        stackingNotice: null,
        promoCodeId: null,
        promoCode: null,
        referralUserId: referrer.id,
        referralCode: referrer.referralCode,
        group: null,
      };
    }

    throw new ApiError(
      404,
      "PROMO_OR_REFERRAL_NOT_FOUND",
      "Code promo ou code de parrainage invalide."
    );
  }

  // 4. Standard price (no discount)
  return {
    packSlug: opts.packSlug,
    duration: opts.duration,
    endDate,
    isFree: false,
    isTotalDiscount: false,
    unitPriceDzd,
    originalPriceDzd: unitPriceDzd,
    discountDzd: 0,
    finalPriceDzd: unitPriceDzd,
    discountPercent: 0,
    discountReason: null,
    appliedLabel: null,
    stackingNotice: null,
    promoCodeId: null,
    promoCode: null,
    referralUserId: null,
    referralCode: null,
    group: null,
  };
}

export function generateOrderRef(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const rnd = randomBytes(3).toString("hex").toUpperCase();
  return `HM-${ymd}-${rnd}`;
}

export function isFacultySlugSupported(slug: string | null | undefined): slug is string {
  return Boolean(slug && SLUG_TO_SITTING_FACULTY[slug]);
}
