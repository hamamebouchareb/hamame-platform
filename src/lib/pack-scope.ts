import { Prisma, PrismaClient } from "@prisma/client";
import { EXCLUDED_RESIDANAT_EXTERNAT_MODULES } from "./question-filters";

type PackConfigClient = PrismaClient | Prisma.TransactionClient;

export type PackAccessMode = "free" | "premium" | "hidden";

export interface PackConfigRow {
  configKey: string;
  accessMode: PackAccessMode;
  priceMonthlyJetons: number | null;
  priceSemesterJetons: number | null;
  priceAnnualJetons: number | null;
}

export interface ResolvedPackConfig {
  accessMode: PackAccessMode;
  priceMonthlyJetons: number | null;
  priceSemesterJetons: number | null;
  priceAnnualJetons: number | null;
  isCustomized: boolean;
}

// Canonical mapping between Faculty.slug and Externat sitting_label faculty prefix.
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

export const EXTERNAT_YEAR_LABELS: readonly string[] = [
  "Year 1",
  "Year 2",
  "Year 3",
  "Year 4",
  "Year 5",
  "Year 6",
];

export function facultyShortName(name: string): string {
  return name.replace(/^Facult[ée] de M[ée]decine\s*(—\s*|d'|de\s+)/i, "").trim() || name;
}

export function matchesSittingFaculty(
  sittingLabel: string | null | undefined,
  sittingFaculty: string
): boolean {
  if (!sittingLabel || !sittingFaculty) return false;
  const trimmed = sittingLabel.trim();
  return trimmed === sittingFaculty || trimmed.startsWith(`${sittingFaculty} `);
}

export type NormalizedYearScope =
  | {
      kind: "externat";
      yearNumber: number;
      yearLabel: string; // "Year 1".."Year 6"
      packKey: string; // "externat-y1".."externat-y6"
    }
  | {
      kind: "residanat";
      yearNumber: null;
      yearLabel: "Résidanat";
    };

export function normalizeYearScope(label: string | null | undefined): NormalizedYearScope | null {
  if (!label) return null;
  const trimmed = label.trim();
  if (!trimmed) return null;

  if (/^r[ée]sidanat$/i.test(trimmed)) {
    return { kind: "residanat", yearNumber: null, yearLabel: "Résidanat" };
  }

  const enMatch = /^year\s*([1-6])$/i.exec(trimmed);
  if (enMatch) {
    const yearNumber = Number(enMatch[1]);
    return {
      kind: "externat",
      yearNumber,
      yearLabel: `Year ${yearNumber}`,
      packKey: `externat-y${yearNumber}`,
    };
  }

  const frMatch = /^([1-6])\s*(?:ère|ere|ème|eme|e)?\s*ann[ée]e$/i.exec(trimmed);
  if (frMatch) {
    const yearNumber = Number(frMatch[1]);
    return {
      kind: "externat",
      yearNumber,
      yearLabel: `Year ${yearNumber}`,
      packKey: `externat-y${yearNumber}`,
    };
  }

  return null;
}

export interface PackAccess {
  kind: "externat" | "residanat";
  packKey: string; // "externat-y4" or "residanat-fac-alger"
  yearNumber: number | null;
  yearLabel: string; // "Year 1".."Year 6" or "Résidanat"
  facultyId: string;
  facultySlug: string;
  facultyName: string;
  sittingFaculty: string; // e.g. "Alger"
}

export function buildPackAccess(input: {
  facultyId: string;
  facultySlug: string;
  facultyName: string;
  yearLabel: string;
}): PackAccess | null {
  if (!input.facultyId || !input.facultySlug || input.facultySlug === "medicine") {
    return null;
  }
  const normalized = normalizeYearScope(input.yearLabel);
  if (!normalized) return null;

  const sittingFaculty =
    SLUG_TO_SITTING_FACULTY[input.facultySlug] ?? facultyShortName(input.facultyName);

  if (normalized.kind === "externat") {
    return {
      kind: "externat",
      packKey: normalized.packKey,
      yearNumber: normalized.yearNumber,
      yearLabel: normalized.yearLabel,
      facultyId: input.facultyId,
      facultySlug: input.facultySlug,
      facultyName: input.facultyName,
      sittingFaculty,
    };
  }

  return {
    kind: "residanat",
    packKey: `residanat-${input.facultySlug}`,
    yearNumber: null,
    yearLabel: "Résidanat",
    facultyId: input.facultyId,
    facultySlug: input.facultySlug,
    facultyName: input.facultyName,
    sittingFaculty,
  };
}

export function extractSittingFacultyFromLabel(label: string | null | undefined): string | null {
  if (!label) return null;
  const trimmed = label.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/\s+\d{4}$/, "").trim();
  if (!cleaned) return null;
  if (/^(externat|r[eé]sidanat)\b/i.test(cleaned)) return null;
  return cleaned;
}

function normalizeAccessMode(raw: string | null | undefined, fallback: PackAccessMode): PackAccessMode {
  if (raw === "free" || raw === "premium" || raw === "hidden") return raw;
  return fallback;
}

export function defaultAccessModeForPackKey(packKey: string): PackAccessMode {
  return packKey.startsWith("annales-") ? "free" : "premium";
}

// Short in-memory TTL cache for PackConfig rows so every request doesn't hit Postgres,
// while admin updates immediately invalidate it via invalidatePackConfigCache().
const PACK_CONFIG_CACHE_TTL_MS = 30_000;
let packConfigCache: { expiresAt: number; map: Map<string, PackConfigRow> } | null = null;

export function invalidatePackConfigCache(): void {
  packConfigCache = null;
}

export async function loadPackConfigsMap(client: PackConfigClient): Promise<Map<string, PackConfigRow>> {
  const now = Date.now();
  if (packConfigCache && now < packConfigCache.expiresAt) {
    return packConfigCache.map;
  }
  const rows = await client.packConfig.findMany({
    select: {
      configKey: true,
      accessMode: true,
      priceMonthlyJetons: true,
      priceSemesterJetons: true,
      priceAnnualJetons: true,
    },
  });
  const map = new Map<string, PackConfigRow>();
  for (const r of rows) {
    map.set(r.configKey, {
      configKey: r.configKey,
      accessMode: normalizeAccessMode(r.accessMode, defaultAccessModeForPackKey(r.configKey)),
      priceMonthlyJetons: r.priceMonthlyJetons ?? null,
      priceSemesterJetons: r.priceSemesterJetons ?? null,
      priceAnnualJetons: r.priceAnnualJetons ?? null,
    });
  }
  packConfigCache = { expiresAt: now + PACK_CONFIG_CACHE_TTL_MS, map };
  return map;
}

/**
 * Resolves effective accessibility & per-tier price overrides for a pack:
 * - Externat ("externat-yN" + optional facultySlug): checks "externat-yN:<facultySlug>" first,
 *   then pack-level "externat-yN", then default "premium".
 * - Résidanat / Annales: checks exact packKey ("residanat-fac-alger", "annales-fac-alger",
 *   "annales-national"), then default ("free" for annales-*, "premium" for residanat-*).
 */
export function resolvePackConfig(
  configsMap: Map<string, PackConfigRow>,
  packKey: string,
  facultySlug?: string | null
): ResolvedPackConfig {
  const defaultMode = defaultAccessModeForPackKey(packKey);
  const validFacSlug =
    facultySlug && facultySlug !== "national" && facultySlug !== "medicine" ? facultySlug : null;

  if (packKey.startsWith("externat-")) {
    const specific = validFacSlug ? configsMap.get(`${packKey}:${validFacSlug}`) : undefined;
    const packLevel = configsMap.get(packKey);
    return {
      accessMode: specific?.accessMode ?? packLevel?.accessMode ?? defaultMode,
      priceMonthlyJetons: specific?.priceMonthlyJetons ?? packLevel?.priceMonthlyJetons ?? null,
      priceSemesterJetons: specific?.priceSemesterJetons ?? packLevel?.priceSemesterJetons ?? null,
      priceAnnualJetons: specific?.priceAnnualJetons ?? packLevel?.priceAnnualJetons ?? null,
      isCustomized: Boolean(specific || packLevel),
    };
  }

  const exact = configsMap.get(packKey);
  return {
    accessMode: exact?.accessMode ?? defaultMode,
    priceMonthlyJetons: exact?.priceMonthlyJetons ?? null,
    priceSemesterJetons: exact?.priceSemesterJetons ?? null,
    priceAnnualJetons: exact?.priceAnnualJetons ?? null,
    isCustomized: Boolean(exact),
  };
}

export type OfferDurationTier = "monthly" | "semester" | "annual";

export function offerTierForDuration(durationDays: number): OfferDurationTier {
  if (durationDays <= 45) return "monthly";
  if (durationDays <= 200) return "semester";
  return "annual";
}

export function resolveEffectiveOfferPrice(
  offer: { durationDays: number; priceJetons: number },
  packConfig: Pick<ResolvedPackConfig, "priceMonthlyJetons" | "priceSemesterJetons" | "priceAnnualJetons"> | null
): { priceJetons: number; isCustomPrice: boolean } {
  if (!packConfig) return { priceJetons: offer.priceJetons, isCustomPrice: false };
  const tier = offerTierForDuration(offer.durationDays);
  const override =
    tier === "monthly"
      ? packConfig.priceMonthlyJetons
      : tier === "semester"
        ? packConfig.priceSemesterJetons
        : packConfig.priceAnnualJetons;
  if (override !== null && override !== undefined) {
    return { priceJetons: override, isCustomPrice: true };
  }
  return { priceJetons: offer.priceJetons, isCustomPrice: false };
}

export function resolveEffectiveOfferPrices<
  T extends { durationDays: number; priceJetons: number }
>(
  offers: T[],
  packConfig: Pick<ResolvedPackConfig, "priceMonthlyJetons" | "priceSemesterJetons" | "priceAnnualJetons"> | null,
  dzdPerJeton: number
): Array<T & { priceJetons: number; priceDzd: number; isCustomPrice: boolean }> {
  return offers.map((offer) => {
    const { priceJetons, isCustomPrice } = resolveEffectiveOfferPrice(offer, packConfig);
    return {
      ...offer,
      priceJetons,
      priceDzd: priceJetons * dzdPerJeton,
      isCustomPrice,
    };
  });
}

/**
 * Single source of truth for whether a non-admin user is allowed to receive a given question
 * in a study session (ZERO 20 Q/day fallback on locked paid packs).
 */
export function isQuestionAllowedForUser(
  q: {
    yearLabel: string | null;
    facultyId: string | null;
    facultySlug?: string | null;
    examYear: number | null;
    sittingLabel: string | null;
    category: string | null;
  },
  packAccess: PackAccess | null,
  configsMap: Map<string, PackConfigRow>,
  opts?: { allResidanatFaculties?: boolean }
): boolean {
  const facSlug = q.facultySlug && q.facultySlug !== "medicine" ? q.facultySlug : null;

  // 1. Check if the question belongs to a pack configured as "free" (or default-free Annales).
  if (q.yearLabel === "Résidanat" && q.examYear !== null) {
    const facAnnalesCfg = facSlug ? configsMap.get(`annales-${facSlug}`) : undefined;
    const natAnnalesCfg = configsMap.get("annales-national");
    const effectiveAnnalesMode = facAnnalesCfg?.accessMode ?? natAnnalesCfg?.accessMode ?? "free";
    if (effectiveAnnalesMode === "free") {
      return true;
    }
  }

  const normalizedYear = normalizeYearScope(q.yearLabel);
  if (normalizedYear?.kind === "externat") {
    const sittingFac = extractSittingFacultyFromLabel(q.sittingLabel);
    const sittingSlug = sittingFac ? SITTING_FACULTY_TO_SLUG[sittingFac] ?? null : null;
    const extCfg = resolvePackConfig(configsMap, normalizedYear.packKey, sittingSlug);
    if (extCfg.accessMode === "free") {
      return true;
    }
    if (extCfg.accessMode === "hidden") {
      return false;
    }
  }

  if (q.yearLabel === "Résidanat") {
    if (facSlug) {
      const resFacCfg = resolvePackConfig(configsMap, `residanat-${facSlug}`);
      if (resFacCfg.accessMode === "free") {
        return true;
      }
      if (resFacCfg.accessMode === "hidden") {
        return false;
      }
    }
    const resNatCfg = resolvePackConfig(configsMap, "residanat-national");
    if (resNatCfg.accessMode === "free") {
      return true;
    }
  }

  // 2. Plan-level all-Résidanat-faculties flag.
  if (opts?.allResidanatFaculties && q.yearLabel === "Résidanat") {
    return true;
  }

  // 3. No active paid packAccess -> strictly denied.
  if (!packAccess) return false;

  // 4. Externat Premium: strictly their chosen year AND their chosen college.
  if (packAccess.kind === "externat") {
    return (
      q.yearLabel === packAccess.yearLabel &&
      matchesSittingFaculty(q.sittingLabel, packAccess.sittingFaculty)
    );
  }

  // 5. Résidanat Premium: strictly their chosen faculty's Résidanat papers OR their chosen college's non-excluded Externat program.
  if (q.yearLabel === "Résidanat" && q.facultyId === packAccess.facultyId) {
    return true;
  }
  if (
    q.yearLabel !== null &&
    EXTERNAT_YEAR_LABELS.includes(q.yearLabel) &&
    !(EXCLUDED_RESIDANAT_EXTERNAT_MODULES as readonly string[]).includes((q.category ?? "").trim()) &&
    matchesSittingFaculty(q.sittingLabel, packAccess.sittingFaculty)
  ) {
    return true;
  }

  return false;
}

/** @deprecated Use isQuestionAllowedForUser instead. */
export function isQuestionExemptFromDailyLimit(
  q: {
    yearLabel: string | null;
    facultyId: string | null;
    examYear: number | null;
    sittingLabel: string | null;
    category: string | null;
  },
  packAccess: PackAccess | null
): boolean {
  return isQuestionAllowedForUser(q, packAccess, new Map());
}
