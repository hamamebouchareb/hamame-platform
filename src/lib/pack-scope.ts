import { Prisma, PrismaClient } from "@prisma/client";
import { EXCLUDED_RESIDANAT_EXTERNAT_MODULES } from "./question-filters";

type PackConfigClient = PrismaClient | Prisma.TransactionClient;

export type PackAccessMode = "free" | "premium" | "hidden";

export interface PackConfigRow {
  configKey: string;
  accessMode: PackAccessMode;
  price1MonthDzd: number | null;
  price3MonthsDzd: number | null;
  price1YearDzd: number | null;
}

export interface ResolvedPackConfig {
  accessMode: PackAccessMode;
  price1MonthDzd: number | null;
  price3MonthsDzd: number | null;
  price1YearDzd: number | null;
  isCustomized: boolean;
}

// Canonical mapping between Faculty.slug and Externat sitting_label faculty prefix.
export const SLUG_TO_SITTING_FACULTY: Record<string, string> = {
  "fac-alger": "Alger",
  "fac-annaba": "Annaba",
  "fac-batna": "Batna",
  "fac-bejaia": "Béjaïa",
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

export function matchesPackFaculty(
  q: { sittingLabel?: string | null; packFaculties?: readonly string[] | null },
  sittingFaculty: string
): boolean {
  if (!sittingFaculty) return false;
  if (matchesSittingFaculty(q.sittingLabel, sittingFaculty)) return true;
  return Array.isArray(q.packFaculties) && q.packFaculties.includes(sittingFaculty);
}

export function buildFacultyWhereClause(sittingFaculty: string): Prisma.QuestionWhereInput {
  return {
    OR: [
      { sittingLabel: sittingFaculty },
      { sittingLabel: { startsWith: `${sittingFaculty} ` } },
      { packFaculties: { has: sittingFaculty } },
    ],
  };
}

export function buildFacultySqlClause(sittingFaculty: string, colPrefix = "q."): Prisma.Sql {
  const sittingCol = Prisma.raw(`${colPrefix}sitting_label`);
  const packFacCol = Prisma.raw(`${colPrefix}pack_faculties`);
  return Prisma.sql`(${sittingCol} = ${sittingFaculty} OR ${sittingCol} LIKE ${`${sittingFaculty} %`} OR ${sittingFaculty} = ANY(${packFacCol}))`;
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
      price1MonthDzd: true,
      price3MonthsDzd: true,
      price1YearDzd: true,
    },
  });
  const map = new Map<string, PackConfigRow>();
  for (const r of rows) {
    map.set(r.configKey, {
      configKey: r.configKey,
      accessMode: normalizeAccessMode(r.accessMode, defaultAccessModeForPackKey(r.configKey)),
      price1MonthDzd: r.price1MonthDzd ?? null,
      price3MonthsDzd: r.price3MonthsDzd ?? null,
      price1YearDzd: r.price1YearDzd ?? null,
    });
  }
  packConfigCache = { expiresAt: now + PACK_CONFIG_CACHE_TTL_MS, map };
  return map;
}

export function resolveResidanatFacultyConfig(
  configsMap: Map<string, PackConfigRow>,
  facultySlug: string
): ResolvedPackConfig {
  const exact = configsMap.get(`residanat-${facultySlug}`);
  const nat = configsMap.get("residanat-national");
  return {
    accessMode: exact?.accessMode ?? nat?.accessMode ?? "premium",
    price1MonthDzd: exact?.price1MonthDzd ?? nat?.price1MonthDzd ?? null,
    price3MonthsDzd: exact?.price3MonthsDzd ?? nat?.price3MonthsDzd ?? null,
    price1YearDzd: exact?.price1YearDzd ?? nat?.price1YearDzd ?? null,
    isCustomized: Boolean(exact || nat),
  };
}

/**
 * Resolves effective accessibility & per-tier price overrides for a pack:
 * - Externat ("externat-yN" + optional facultySlug, or "externat-yN:<facultySlug>"):
 *   checks "externat-yN:<facultySlug>" first, then "externat-yN", then default "premium".
 * - Annales ("annales-fac-<slug>"): checks "annales-fac-<slug>" -> "annales-national" -> "free".
 * - Résidanat ("residanat-fac-<slug>"): checks "residanat-fac-<slug>" -> "residanat-national" -> "premium".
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
    const colonIdx = packKey.indexOf(":");
    const baseKey = colonIdx > 0 ? packKey.slice(0, colonIdx) : packKey;
    const keyFacSlug = colonIdx > 0 ? packKey.slice(colonIdx + 1) : validFacSlug;
    const specific = keyFacSlug ? configsMap.get(`${baseKey}:${keyFacSlug}`) : undefined;
    const packLevel = configsMap.get(baseKey);
    return {
      accessMode: specific?.accessMode ?? packLevel?.accessMode ?? defaultMode,
      price1MonthDzd: specific?.price1MonthDzd ?? packLevel?.price1MonthDzd ?? null,
      price3MonthsDzd: specific?.price3MonthsDzd ?? packLevel?.price3MonthsDzd ?? null,
      price1YearDzd: specific?.price1YearDzd ?? packLevel?.price1YearDzd ?? null,
      isCustomized: Boolean(specific || packLevel),
    };
  }

  if (packKey.startsWith("annales-") && packKey !== "annales-national") {
    const exact = configsMap.get(packKey);
    const nat = configsMap.get("annales-national");
    return {
      accessMode: exact?.accessMode ?? nat?.accessMode ?? defaultMode,
      price1MonthDzd: exact?.price1MonthDzd ?? nat?.price1MonthDzd ?? null,
      price3MonthsDzd: exact?.price3MonthsDzd ?? nat?.price3MonthsDzd ?? null,
      price1YearDzd: exact?.price1YearDzd ?? nat?.price1YearDzd ?? null,
      isCustomized: Boolean(exact || nat),
    };
  }

  if (packKey.startsWith("residanat-fac-")) {
    return resolveResidanatFacultyConfig(configsMap, packKey.slice("residanat-".length));
  }

  const exact = configsMap.get(packKey);
  return {
    accessMode: exact?.accessMode ?? defaultMode,
    price1MonthDzd: exact?.price1MonthDzd ?? null,
    price3MonthsDzd: exact?.price3MonthsDzd ?? null,
    price1YearDzd: exact?.price1YearDzd ?? null,
    isCustomized: Boolean(exact),
  };
}

export type ParentGroupState = "free" | "premium" | "hidden" | "mixed";

export interface ParentGroupSummary {
  state: ParentGroupState;
  freeCount: number;
  premiumCount: number;
  hiddenCount: number;
  totalCount: number;
}

export function summarizeParentGroupModes(
  childModes: readonly PackAccessMode[]
): ParentGroupSummary {
  let freeCount = 0;
  let premiumCount = 0;
  let hiddenCount = 0;
  for (const mode of childModes) {
    if (mode === "free") freeCount += 1;
    else if (mode === "hidden") hiddenCount += 1;
    else premiumCount += 1;
  }
  const totalCount = childModes.length;
  let state: ParentGroupState = "mixed";
  if (totalCount === 0 || premiumCount === totalCount) {
    state = "premium";
  } else if (freeCount === totalCount) {
    state = "free";
  } else if (hiddenCount === totalCount) {
    state = "hidden";
  }
  return { state, freeCount, premiumCount, hiddenCount, totalCount };
}

/**
 * Single source of truth for deriving effective pack accessMode / isFree / isPartialFree
 * from an optional parent group summary (when no specific faculty is selected) and a
 * fallback per-pack / per-faculty accessMode from `resolvePackConfig`.
 *
 * A mixed parent group (some faculties free, some paid) is NEVER reported as globally free:
 * `effectiveAccessMode` is `"premium"`, `isFree` is `false`, and `isPartialFree` is `true`
 * whenever `freeCount > 0`.
 */
export function resolveEffectiveGroupAccess(
  groupSummary: ParentGroupSummary | null,
  fallbackMode: PackAccessMode
): { effectiveAccessMode: PackAccessMode; isFree: boolean; isPartialFree: boolean } {
  if (!groupSummary) {
    return {
      effectiveAccessMode: fallbackMode,
      isFree: fallbackMode === "free",
      isPartialFree: false,
    };
  }
  if (groupSummary.state === "hidden") {
    return { effectiveAccessMode: "hidden", isFree: false, isPartialFree: false };
  }
  if (groupSummary.state === "free") {
    return { effectiveAccessMode: "free", isFree: true, isPartialFree: false };
  }
  if (groupSummary.state === "premium") {
    return { effectiveAccessMode: "premium", isFree: false, isPartialFree: false };
  }
  return {
    effectiveAccessMode: "premium",
    isFree: false,
    isPartialFree: groupSummary.freeCount > 0,
  };
}

export function isPackKeyFree(
  configsMap: Map<string, PackConfigRow>,
  packKey: string,
  facultySlug?: string | null
): boolean {
  return resolvePackConfig(configsMap, packKey, facultySlug).accessMode === "free";
}

export function isAnyAnnalesFree(configsMap: Map<string, PackConfigRow>): boolean {
  if (resolvePackConfig(configsMap, "annales-national").accessMode === "free") {
    return true;
  }
  for (const [key, row] of configsMap.entries()) {
    if (key.startsWith("annales-") && row.accessMode === "free") {
      return true;
    }
  }
  return false;
}

export function areAllVisiblePacksFree(
  configsMap: Map<string, PackConfigRow>,
  activeFacultySlugs?: readonly string[]
): boolean {
  const facSlugs = (
    activeFacultySlugs && activeFacultySlugs.length > 0
      ? activeFacultySlugs
      : Object.keys(SLUG_TO_SITTING_FACULTY)
  ).filter((slug) => Boolean(slug) && slug !== "medicine" && slug !== "national");

  const visibleModes: PackAccessMode[] = [];

  for (const slug of facSlugs) {
    const annalesMode = resolvePackConfig(configsMap, `annales-${slug}`).accessMode;
    if (annalesMode !== "hidden") visibleModes.push(annalesMode);

    const resMode = resolveResidanatFacultyConfig(configsMap, slug).accessMode;
    if (resMode !== "hidden") visibleModes.push(resMode);

    for (let y = 1; y <= 6; y++) {
      const extMode = resolvePackConfig(configsMap, `externat-y${y}`, slug).accessMode;
      if (extMode !== "hidden") visibleModes.push(extMode);
    }
  }

  return visibleModes.length > 0 && visibleModes.every((mode) => mode === "free");
}

export function getExcludedFreeResidanatFacultySlugs(
  configsMap: Map<string, PackConfigRow>,
  activeFacultySlugs?: readonly string[]
): string[] {
  const facSlugs = (
    activeFacultySlugs && activeFacultySlugs.length > 0
      ? activeFacultySlugs
      : Object.keys(SLUG_TO_SITTING_FACULTY)
  ).filter((slug) => Boolean(slug) && slug !== "medicine" && slug !== "national");
  const excluded: string[] = [];
  for (const slug of facSlugs) {
    if (resolveResidanatFacultyConfig(configsMap, slug).accessMode !== "free") {
      excluded.push(slug);
    }
  }
  return excluded.sort();
}

export function getExcludedFreeAnnalesFacultySlugs(
  configsMap: Map<string, PackConfigRow>
): string[] {
  if (resolvePackConfig(configsMap, "annales-national").accessMode !== "free") {
    return [];
  }
  const excluded = new Set<string>();
  for (const [key, row] of configsMap.entries()) {
    if (key.startsWith("annales-fac-") && row.accessMode !== "free") {
      excluded.add(key.slice("annales-".length));
    } else if (key.startsWith("residanat-fac-") && row.accessMode === "hidden") {
      excluded.add(key.slice("residanat-".length));
    }
  }
  return [...excluded].sort();
}

export function getFreeAnnalesFacultySlugs(
  configsMap: Map<string, PackConfigRow>
): string[] {
  const free = new Set<string>();
  for (const [key, row] of configsMap.entries()) {
    if (!key.startsWith("annales-fac-") || row.accessMode !== "free") continue;
    const slug = key.slice("annales-".length);
    if (resolvePackConfig(configsMap, `residanat-${slug}`).accessMode !== "hidden") {
      free.add(slug);
    }
  }
  return [...free].sort();
}

/**
 * Returns true if the question's governing pack is explicitly configured as "hidden"
 * in PackConfig.
 */
export function isQuestionPackHidden(
  q: {
    yearLabel: string | null;
    facultySlug?: string | null;
    examYear: number | null;
    sittingLabel: string | null;
  },
  configsMap: Map<string, PackConfigRow>
): boolean {
  const facSlug = q.facultySlug && q.facultySlug !== "medicine" ? q.facultySlug : null;

  const normalizedYear = normalizeYearScope(q.yearLabel);
  if (normalizedYear?.kind === "externat") {
    const sittingFac = extractSittingFacultyFromLabel(q.sittingLabel);
    const sittingSlug = sittingFac ? SITTING_FACULTY_TO_SLUG[sittingFac] ?? null : null;
    return resolvePackConfig(configsMap, normalizedYear.packKey, sittingSlug).accessMode === "hidden";
  }

  if (q.yearLabel === "Résidanat") {
    if (facSlug) {
      if (resolvePackConfig(configsMap, `residanat-${facSlug}`).accessMode === "hidden") {
        return true;
      }
      if (q.examYear !== null && configsMap.get(`annales-${facSlug}`)?.accessMode === "hidden") {
        return true;
      }
    } else {
      const resNatMode = resolvePackConfig(configsMap, "residanat-national").accessMode;
      if (resNatMode === "hidden") {
        const natAnnalesMode = resolvePackConfig(configsMap, "annales-national").accessMode;
        if (q.examYear !== null && natAnnalesMode === "free") {
          return false;
        }
        return true;
      }
    }
  }

  return false;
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
    packFaculties?: readonly string[] | null;
    category: string | null;
  },
  packAccess: PackAccess | readonly PackAccess[] | null,
  configsMap: Map<string, PackConfigRow>,
  opts?: { allResidanatFaculties?: boolean }
): boolean {
  const packAccesses: readonly PackAccess[] =
    packAccess === null ? [] : Array.isArray(packAccess) ? packAccess : [packAccess as PackAccess];
  const facSlug = q.facultySlug && q.facultySlug !== "medicine" ? q.facultySlug : null;

  // 1. Check Externat pack config (free / hidden / premium).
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
    // A free Résidanat pack also unlocks its college's non-excluded Externat program modules.
    const isExcludedResMod = (EXCLUDED_RESIDANAT_EXTERNAT_MODULES as readonly string[]).includes(
      (q.category ?? "").trim()
    );
    if (!isExcludedResMod) {
      if (resolvePackConfig(configsMap, "residanat-national").accessMode === "free") {
        return true;
      }
      const candidateSlugs = new Set<string>();
      if (sittingSlug) candidateSlugs.add(sittingSlug);
      if (Array.isArray(q.packFaculties)) {
        for (const pf of q.packFaculties) {
          const s = SITTING_FACULTY_TO_SLUG[pf];
          if (s) candidateSlugs.add(s);
        }
      }
      for (const s of candidateSlugs) {
        if (resolvePackConfig(configsMap, `residanat-${s}`).accessMode === "free") {
          return true;
        }
      }
    }
  }

  // 2. Check Résidanat + Annales pack configs consistently.
  if (q.yearLabel === "Résidanat") {
    const resFacMode = facSlug ? resolvePackConfig(configsMap, `residanat-${facSlug}`).accessMode : null;
    const resNatMode = resolvePackConfig(configsMap, "residanat-national").accessMode;

    // 2a. Hidden faculty (either residanat-<fac> hidden OR annales-<fac> hidden for exam questions)
    //     never leaks through annales-national or residanat-national.
    if (resFacMode === "hidden") {
      return false;
    }
    if (facSlug && q.examYear !== null && configsMap.get(`annales-${facSlug}`)?.accessMode === "hidden") {
      return false;
    }

    // 2b. Official exam questions (examYear !== null): faculty override beats annales-national.
    if (q.examYear !== null) {
      const facAnnalesCfg = facSlug ? configsMap.get(`annales-${facSlug}`) : undefined;
      const natAnnalesCfg = configsMap.get("annales-national");
      const effectiveAnnalesMode = facAnnalesCfg?.accessMode ?? natAnnalesCfg?.accessMode ?? "free";
      if (effectiveAnnalesMode === "free") {
        return true;
      }
    }

    // 2c. Free Résidanat pack (resFacMode already inherits from residanat-national when facSlug is set).
    if (facSlug ? resFacMode === "free" : resNatMode === "free") {
      return true;
    }
    if (!facSlug && resNatMode === "hidden") {
      return false;
    }
  }

  // 3. Plan-level all-Résidanat-faculties flag.
  if (opts?.allResidanatFaculties && q.yearLabel === "Résidanat") {
    return true;
  }

  // 4. No active paid packAccess -> strictly denied. Otherwise any owned pack may unlock it.
  return packAccesses.some((pa) => isQuestionCoveredByPack(q, pa));
}

function isQuestionCoveredByPack(
  q: {
    yearLabel: string | null;
    facultyId: string | null;
    sittingLabel: string | null;
    packFaculties?: readonly string[] | null;
    category: string | null;
  },
  packAccess: PackAccess
): boolean {
  // 4. Externat Premium: strictly their chosen year AND their chosen college.
  if (packAccess.kind === "externat") {
    return (
      q.yearLabel === packAccess.yearLabel &&
      matchesPackFaculty(q, packAccess.sittingFaculty)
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
    matchesPackFaculty(q, packAccess.sittingFaculty)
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
