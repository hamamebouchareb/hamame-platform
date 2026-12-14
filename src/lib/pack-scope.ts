import { EXCLUDED_RESIDANAT_EXTERNAT_MODULES } from "./question-filters";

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
  // Rule 1: Free Annales (Résidanat questions with examYear !== null) are ALWAYS free and unlimited.
  if (q.yearLabel === "Résidanat" && q.examYear !== null) {
    return true;
  }
  if (!packAccess) return false;

  if (packAccess.kind === "externat") {
    return (
      q.yearLabel === packAccess.yearLabel &&
      matchesSittingFaculty(q.sittingLabel, packAccess.sittingFaculty)
    );
  }

  // packAccess.kind === "residanat"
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
