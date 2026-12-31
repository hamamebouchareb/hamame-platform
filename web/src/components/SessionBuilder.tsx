"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { cx } from "@/lib/cx";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import type { I18nKey } from "@/lib/i18n";
import { useAllPaidPacksFree } from "@/lib/pack-free-mode";
import { useApiResource } from "@/lib/useApiResource";
import { Button } from "@/components/Button";
import { ErrorState } from "@/components/ErrorState";
import { Input, Select } from "@/components/Field";
import { Icon } from "@/components/Icon";
import {
  UNSPECIFIED_SITTING_FACULTY,
  type Entitlements,
  type Faculty,
  type QuestionCountsResponse,
  type QuestionType,
  type Year,
} from "@/lib/types";

export type ResultSort = "by_year" | "by_course" | "random";

/** Stage label every Résidanat question lives under. */
export const RESIDANAT_YEAR_LABEL = "Résidanat";

type BuilderTab = "externat" | "residanat";
type ResidanatSubMode = "annale" | "specialty";

const EXTERNAT_YEAR_PILLS: { value: string; pillKey: I18nKey; fullKey: I18nKey }[] = [
  { value: "Year 1", pillKey: "rb.yearPill1", fullKey: "rb.stageYear1" },
  { value: "Year 2", pillKey: "rb.yearPill2", fullKey: "rb.stageYear2" },
  { value: "Year 3", pillKey: "rb.yearPill3", fullKey: "rb.stageYear3" },
  { value: "Year 4", pillKey: "rb.yearPill4", fullKey: "rb.stageYear4" },
  { value: "Year 5", pillKey: "rb.yearPill5", fullKey: "rb.stageYear5" },
  { value: "Year 6", pillKey: "rb.yearPill6", fullKey: "rb.stageYear6" },
  { value: "Externat Général", pillKey: "rb.yearPillGeneral", fullKey: "rb.stageExternatGeneral" },
];

export interface SessionConfig {
  mode: "practice" | "exam";
  name: string;
  yearLabel: string;
  /** Résidanat faculties; empty = every faculty. */
  facultyIds: string[];
  /** Externat faculty prefixes matched against sittingLabel; empty = all faculties. */
  sittingFaculties: string[];
  /** Sitting years; empty = every year. */
  examYears: number[];
  /** Épreuves (Résidanat); empty = the whole paper. */
  periods: string[];
  /** Canonical modules / specialties; empty = every module/specialty. */
  categories: string[];
  /** Lectures inside picked modules/specialties; empty = all lectures. */
  subcategories: string[];
  questionTypes: QuestionType[];
  size: number;
  timeLimitSeconds?: number | null;
  resultSort: ResultSort;
  showStats: boolean;
  packKey?: string;
  hasExamYear?: boolean;
  onlyUnanswered?: boolean;
  onlyIncorrect?: boolean;
  onlyFavorites?: boolean;
  withImagesOnly?: boolean;
}

/** "Repeat my last quiz" hydration (the session echo carries settings, not scope). */
export interface SessionBuilderPrefill {
  mode: "practice" | "exam";
  size: number;
  timeLimitSeconds?: number | null;
  resultSort: ResultSort;
  showStats: boolean;
  questionTypes: QuestionType[];
}

export interface SessionBuilderProps {
  initialMode?: "practice" | "exam";
  initialFacultyId?: string | null;
  initialYearId?: string | null;
  /** Lock builder strictly to one Externat sitting faculty (paid faculty pack). */
  lockedSittingFaculty?: string;
  /** Lock builder strictly to one Résidanat faculty id (paid faculty pack). */
  lockedFacultyId?: string;
  /** Pre-scope and lock the study year (e.g. "Year 4" or "Résidanat") inside a Pack view. */
  lockedYearLabel?: string;
  /** Pack key when embedded inside a Pack workspace (sent to counts + session creation). */
  packKey?: string;
  /** Restrict to official concours papers with examYear IS NOT NULL (Annales Gratuit). */
  hasExamYear?: boolean;
  /** Embedded inside a Pack workspace: hides Externat/Résidanat switcher and year picker. */
  embeddedInPack?: boolean;
  /** Annales Gratuit mode: allows picking any faculty with > 0 questions. */
  allowAllFaculties?: boolean;
  /** Active pack is explicitly free (`access === "free"` or `isFree`). */
  isPackFree?: boolean;
  entitlements?: Entitlements | null;
  prefill?: SessionBuilderPrefill | null;
  onStart: (config: SessionConfig) => void;
  isStarting?: boolean;
  startError?: string | null;
  className?: string;
}

const MAX_SIZE = 5000;
const SIZE_PRESETS = [10, 20, 40, 60, 100];
const TIME_LIMIT_VALUES_MINUTES: (number | null)[] = [null, 10, 15, 30, 45, 60, 90, 120];
const COUNTS_DEBOUNCE_MS = 180;

const TYPE_OPTIONS: { value: QuestionType; labelKey: I18nKey }[] = [
  { value: "QCS", labelKey: "rb.typeQcs" },
  { value: "QCM", labelKey: "rb.typeQcm" },
  { value: "QROC", labelKey: "rb.typeQroc" },
  { value: "CLINICAL_CASE", labelKey: "rb.typeClinicalCase" },
];

const ORDER_OPTIONS: { value: ResultSort; labelKey: I18nKey }[] = [
  { value: "random", labelKey: "rb.orderRandom" },
  { value: "by_year", labelKey: "rb.orderYear" },
  { value: "by_course", labelKey: "rb.orderCourse" },
];

interface QuickPreset {
  id: "express" | "standard" | "intensif" | "mock";
  labelKey: I18nKey;
  descKey: I18nKey;
  size: number;
  mode: "practice" | "exam";
  timeLimitSeconds: number | null;
  resultSort: ResultSort;
}

const QUICK_PRESETS: readonly QuickPreset[] = [
  {
    id: "express",
    labelKey: "rb.presetExpress",
    descKey: "rb.presetExpressDesc",
    size: 10,
    mode: "practice",
    timeLimitSeconds: null,
    resultSort: "random",
  },
  {
    id: "standard",
    labelKey: "rb.presetStandard",
    descKey: "rb.presetStandardDesc",
    size: 20,
    mode: "practice",
    timeLimitSeconds: null,
    resultSort: "random",
  },
  {
    id: "intensif",
    labelKey: "rb.presetIntensif",
    descKey: "rb.presetIntensifDesc",
    size: 40,
    mode: "practice",
    timeLimitSeconds: null,
    resultSort: "random",
  },
  {
    id: "mock",
    labelKey: "rb.presetMock",
    descKey: "rb.presetMockDesc",
    size: 60,
    mode: "exam",
    timeLimitSeconds: 60 * 60,
    resultSort: "random",
  },
];

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
}

function facultyShortName(name: string): string {
  return name.replace(/^Facult[ée] de M[ée]decine\s*(—\s*|d'|de\s+)/i, "").trim() || name;
}

function digitsReplacing(previous: string, next: string): string {
  const digits = next.replace(/\D/g, "").slice(0, 4);
  if (!previous || digits.length !== previous.length + 1) return digits.replace(/^0+(?=\d)/, "");
  let index = 0;
  let extra = "";
  for (const char of digits) {
    if (index < previous.length && char === previous[index]) index += 1;
    else extra += char;
  }
  if (index === previous.length && extra.length === 1) return extra === "0" ? "0" : extra.replace(/^0+/, "");
  return digits.replace(/^0+(?=\d)/, "");
}

function yearsLabel(years: number[]): string {
  const sorted = [...years].sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  if (sorted.length <= 4) return sorted.join(", ");
  return `${sorted[0]}–${sorted[sorted.length - 1]}`;
}

function Chip({
  selected,
  onClick,
  disabled,
  count,
  title,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  disabled?: boolean;
  count?: number;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "inline-flex min-h-touch-target max-w-full items-center gap-2 rounded-pill border px-3 text-body transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
        selected
          ? "border-accent-qcm bg-accent-qcm text-white"
          : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
      )}
    >
      <span className="truncate">{children}</span>
      {count !== undefined ? (
        <span
          className={cx(
            "shrink-0 rounded-pill px-1.5 text-meta font-semibold tabular-nums",
            selected ? "bg-white/20 text-white" : "bg-surface-3 text-text-secondary"
          )}
        >
          {count.toLocaleString()}
        </span>
      ) : null}
    </button>
  );
}

function Step({
  index,
  title,
  done,
  hint,
  aside,
  children,
}: {
  index: number;
  title: string;
  done: boolean;
  hint?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-card border border-border bg-surface-1 p-card-padding shadow-card">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-meta font-semibold uppercase tracking-wide text-text-secondary">
          <span
            aria-hidden
            className={cx(
              "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-meta font-bold",
              done ? "bg-accent-qcm text-white" : "bg-surface-3 text-text-secondary"
            )}
          >
            {done ? "✓" : index}
          </span>
          {title}
        </h2>
        {aside}
      </header>
      {children}
      {hint ? <p className="mt-2 text-meta text-text-tertiary">{hint}</p> : null}
    </section>
  );
}

/**
 * Unified mobile-first QCM Session Builder supporting both Externat (Years 1–6
 * + General) and Résidanat (By Past Paper / By Specialty), with debounced live
 * counts, collapsible advanced filters, and a sticky bottom launch bar.
 */
export function SessionBuilder({
  initialMode = "practice",
  initialFacultyId = null,
  initialYearId = null,
  lockedSittingFaculty,
  lockedFacultyId,
  lockedYearLabel,
  packKey,
  hasExamYear = false,
  embeddedInPack = false,
  allowAllFaculties = false,
  isPackFree = false,
  entitlements = null,
  prefill = null,
  onStart,
  isStarting = false,
  startError,
  className,
}: SessionBuilderProps) {
  const effectiveLockedSittingFaculty = !allowAllFaculties && lockedSittingFaculty ? lockedSittingFaculty : null;
  const effectiveLockedFacultyId = !allowAllFaculties && lockedFacultyId ? lockedFacultyId : null;
  const isYearLocked = Boolean(lockedYearLabel);
  const { t } = useLanguage();
  const { user } = useAuth();
  const isAdmin = Boolean(user?.roles?.some((r) => r === "admin" || r === "super_admin"));
  const allPaidPacksFree = useAllPaidPacksFree() && !isAdmin;
  const [tab, setTab] = useState<BuilderTab>(
    lockedYearLabel
      ? lockedYearLabel === RESIDANAT_YEAR_LABEL
        ? "residanat"
        : "externat"
      : effectiveLockedFacultyId
        ? "residanat"
        : "externat"
  );
  const [externatYear, setExternatYear] = useState<string>(
    lockedYearLabel && lockedYearLabel !== RESIDANAT_YEAR_LABEL ? lockedYearLabel : "Year 4"
  );
  const [resSubMode, setResSubMode] = useState<ResidanatSubMode>("annale");
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [mode, setMode] = useState<"practice" | "exam">(initialMode);
  const [facultyIds, setFacultyIds] = useState<string[]>(effectiveLockedFacultyId ? [effectiveLockedFacultyId] : []);
  const [sittingFaculties, setSittingFaculties] = useState<string[]>(
    effectiveLockedSittingFaculty ? [effectiveLockedSittingFaculty] : []
  );
  const [examYears, setExamYears] = useState<number[]>([]);
  const [periods, setPeriods] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [subcategories, setSubcategories] = useState<string[]>([]);
  const [specialtySearch, setSpecialtySearch] = useState("");
  const [topicSearch, setTopicSearch] = useState("");
  const [questionTypes, setQuestionTypes] = useState<QuestionType[]>(["QCS", "QCM"]);
  const [onlyUnanswered, setOnlyUnanswered] = useState(false);
  const [onlyIncorrect, setOnlyIncorrect] = useState(false);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [withImagesOnly, setWithImagesOnly] = useState(false);
  const [size, setSize] = useState(40);
  const [timeLimitSeconds, setTimeLimitSeconds] = useState<number | null>(null);
  const [resultSort, setResultSort] = useState<ResultSort>("random");
  const [showStats, setShowStats] = useState(true);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);

  const yearLabel = tab === "residanat" ? RESIDANAT_YEAR_LABEL : externatYear;
  const isResidanat = tab === "residanat";

  // Hydrate default tab/year from the logged-in student's profile year once (skip when locked to a Pack).
  const profileYears = useApiResource<{ years: Year[] }>(
    !isYearLocked && initialFacultyId && initialYearId ? `/faculties/${initialFacultyId}/years` : null
  );
  const profileHydrated = useRef(false);
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (isYearLocked || profileHydrated.current || !initialYearId || !profileYears.data?.years) return;
    const match = profileYears.data.years.find((y) => y.id === initialYearId);
    if (!match) return;
    profileHydrated.current = true;
    if (match.label === RESIDANAT_YEAR_LABEL) {
      setTab("residanat");
    } else if (EXTERNAT_YEAR_PILLS.some((pill) => pill.value === match.label)) {
      setTab("externat");
      setExternatYear(match.label);
    }
  }, [isYearLocked, initialYearId, profileYears.data]);
  /* eslint-enable react-hooks/set-state-in-effect */

  function resetScopeFilters() {
    setFacultyIds(effectiveLockedFacultyId ? [effectiveLockedFacultyId] : []);
    setSittingFaculties(effectiveLockedSittingFaculty ? [effectiveLockedSittingFaculty] : []);
    setExamYears([]);
    setPeriods([]);
    setCategories([]);
    setSubcategories([]);
    setSpecialtySearch("");
    setTopicSearch("");
    setOnlyUnanswered(false);
    setOnlyIncorrect(false);
    setOnlyFavorites(false);
    setWithImagesOnly(false);
  }

  function handleSelectTab(nextTab: BuilderTab) {
    if (nextTab === tab) return;
    setTab(nextTab);
    resetScopeFilters();
  }

  function handleSelectExternatYear(nextYear: string) {
    if (nextYear === externatYear) return;
    setExternatYear(nextYear);
    resetScopeFilters();
  }

  const access = entitlements?.access;
  const grants = useMemo(() => access?.grants ?? [], [access]);
  const hasFullAccess = Boolean(
    access?.isFullPro === true ||
      entitlements?.premium?.unrestricted === true ||
      access?.unlockedSittingFaculties.includes("*")
  );
  const hasResidanatAll = Boolean(
    hasFullAccess ||
      entitlements?.premium?.allResidanatFaculties === true ||
      grants.some((g) => g.kind === "residanat_all")
  );
  const hasPaidEntitlement = hasFullAccess || grants.length > 0;
  const isFreeTier = Boolean(entitlements && !hasPaidEntitlement);

  const unlockedExternatYearLabels = useMemo(
    () =>
      new Set(
        grants
          .filter(
            (g): g is Extract<(typeof grants)[number], { kind: "externat_year_faculty" }> =>
              g.kind === "externat_year_faculty"
          )
          .map((g) => g.yearLabel)
      ),
    [grants]
  );

  // Determine whether THIS exact active tab + year (+ locked faculty) is unlocked by the user's grants.
  const ownsCurrentScope = useMemo(() => {
    if (!entitlements) return false;
    if (hasFullAccess) return true;
    if (isResidanat) {
      if (hasResidanatAll) return true;
      if (effectiveLockedFacultyId) {
        return grants.some(
          (g) => g.kind === "residanat_faculty" && g.facultyId === effectiveLockedFacultyId
        );
      }
      return grants.some((g) => g.kind === "residanat_faculty");
    }
    const yearGrants = grants.filter(
      (g): g is Extract<(typeof grants)[number], { kind: "externat_year_faculty" }> =>
        g.kind === "externat_year_faculty" && g.yearLabel === externatYear
    );
    if (effectiveLockedSittingFaculty) {
      return yearGrants.some(
        (g) => g.sittingFaculty.toLowerCase() === effectiveLockedSittingFaculty.toLowerCase()
      );
    }
    return yearGrants.length > 0;
  }, [entitlements, hasFullAccess, isResidanat, hasResidanatAll, effectiveLockedFacultyId, grants, externatYear, effectiveLockedSittingFaculty]);

  const isFreeModeForBuilder = Boolean(isPackFree || entitlements?.allPacksFree);
  const canUseAdvancedFilters = Boolean(
    hasFullAccess ||
      isFreeModeForBuilder ||
      allowAllFaculties ||
      ownsCurrentScope ||
      access?.canUseAdvancedFilters
  );

  // Free users on standalone Résidanat tab browse Free Annales when annales-national is free
  // and live Free-Mode isn't unlocking all packs anyway.
  const freeAnnalesEnabled = entitlements?.freeAnnalesUnlimited !== false;
  const effectiveHasExamYear =
    hasExamYear ||
    Boolean(isResidanat && isFreeTier && !embeddedInPack && !isFreeModeForBuilder && freeAnnalesEnabled);
  const effectiveAllowAllFaculties =
    allowAllFaculties ||
    isFreeModeForBuilder ||
    Boolean(isResidanat && isFreeTier && !embeddedInPack && freeAnnalesEnabled);
  // Locked when: a paid Pack holder views a track/year they do NOT own (outside Free packs),
  // OR an embedded paid Pack builder is mounted for an unowned pack.
  const isLockedCustomBuilder = Boolean(
    entitlements &&
      !effectiveAllowAllFaculties &&
      !ownsCurrentScope &&
      !(isFreeTier && !embeddedInPack && freeAnnalesEnabled)
  );

  // Auto-align standalone builder default tab/year to the user's first owned grant once.
  const grantHydrated = useRef(false);
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (grantHydrated.current || isYearLocked || embeddedInPack || !entitlements || hasFullAccess || grants.length === 0) {
      return;
    }
    grantHydrated.current = true;
    const first = grants[0]!;
    if (first.kind === "externat_year_faculty") {
      setTab("externat");
      if (EXTERNAT_YEAR_PILLS.some((p) => p.value === first.yearLabel)) {
        setExternatYear(first.yearLabel);
      }
    } else {
      setTab("residanat");
    }
  }, [isYearLocked, embeddedInPack, entitlements, hasFullAccess, grants]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const faculties = useApiResource<{ faculties: Faculty[] }>(isResidanat && !isLockedCustomBuilder ? "/faculties" : null);

  const rawCountsQuery = useMemo(() => {
    const params = new URLSearchParams();
    params.append("yearLabel", yearLabel);
    if (packKey) params.append("packKey", packKey);
    if (effectiveHasExamYear) params.append("hasExamYear", "true");
    if (isResidanat) {
      const effectiveFacIds = effectiveLockedFacultyId ? [effectiveLockedFacultyId] : facultyIds;
      if (effectiveFacIds.length > 0) params.append("facultyIds", effectiveFacIds.join(","));
    } else if (effectiveLockedSittingFaculty) {
      params.append("lockedSittingFaculty", effectiveLockedSittingFaculty);
    } else if (sittingFaculties.length > 0) {
      for (const fac of sittingFaculties) params.append("sittingFaculties", fac);
    }
    if (examYears.length > 0) params.append("examYears", examYears.join(","));
    if (isResidanat) {
      for (const period of periods) params.append("periods", period);
    }
    for (const category of categories) params.append("categories", category);
    for (const subcategory of subcategories) params.append("subcategories", subcategory);
    for (const type of questionTypes) params.append("types", type);
    if (onlyUnanswered) params.append("onlyUnanswered", "true");
    if (onlyIncorrect) params.append("onlyIncorrect", "true");
    if (onlyFavorites) params.append("onlyFavorites", "true");
    if (withImagesOnly) params.append("withImagesOnly", "true");
    return params.toString();
  }, [
    yearLabel,
    packKey,
    effectiveHasExamYear,
    isResidanat,
    effectiveLockedFacultyId,
    effectiveLockedSittingFaculty,
    facultyIds,
    sittingFaculties,
    examYears,
    periods,
    categories,
    subcategories,
    questionTypes,
    onlyUnanswered,
    onlyIncorrect,
    onlyFavorites,
    withImagesOnly,
  ]);

  // Debounce counts queries by 180ms so rapid multi-taps don't flood the API.
  const [debouncedQuery, setDebouncedQuery] = useState(rawCountsQuery);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(rawCountsQuery), COUNTS_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [rawCountsQuery]);

  const counts = useApiResource<QuestionCountsResponse>(
    isLockedCustomBuilder ? null : `/questions/counts?${debouncedQuery}`
  );
  const data = counts.data;
  const typeCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of data?.byType ?? []) {
      map.set(entry.type, entry.count);
    }
    return map;
  }, [data]);
  const hasQrocInBank = data?.byType ? (typeCountMap.get("QROC") ?? 0) > 0 : true;

  const facultyById = useMemo(
    () => new Map((faculties.data?.faculties ?? []).map((faculty) => [faculty.id, faculty])),
    [faculties.data]
  );
  const facultyChips = useMemo(
    () =>
      (data?.byFaculty ?? [])
        .filter((entry) => entry.count > 0 && facultyById.has(entry.facultyId))
        .map((entry) => {
          const fac = facultyById.get(entry.facultyId)!;
          return {
            id: entry.facultyId,
            label: fac.slug === "medicine" ? t("rb.facultyOther") : facultyShortName(fac.name),
            count: entry.count,
            locked: Boolean(entry.locked),
          };
        }),
    [data, facultyById, t]
  );
  const sittingFacultyChips = useMemo(
    () => (data?.bySittingFaculty ?? []).filter((entry) => entry.count > 0),
    [data]
  );
  const yearChips = useMemo(() => data?.byExamYear ?? [], [data]);
  const availableYears = useMemo(() => yearChips.map((entry) => entry.examYear), [yearChips]);
  const periodChips = useMemo(() => data?.byPeriod ?? [], [data]);
  const specialtyChips = useMemo(() => {
    const needle = specialtySearch.trim().toLowerCase();
    return (data?.byCategory ?? []).filter(
      (entry) => categories.includes(entry.category) || entry.category.toLowerCase().includes(needle)
    );
  }, [data, specialtySearch, categories]);
  const topicChips = useMemo(() => {
    const needle = topicSearch.trim().toLowerCase();
    return (data?.bySubcategory ?? []).filter(
      (entry) => subcategories.includes(entry.subcategory) || entry.subcategory.toLowerCase().includes(needle)
    );
  }, [data, topicSearch, subcategories]);

  const total = data?.total;
  const isUnlimited =
    !entitlements ||
    hasFullAccess ||
    (!effectiveAllowAllFaculties && ownsCurrentScope) ||
    (isResidanat &&
      facultyIds.length > 0 &&
      facultyIds.every((fid) =>
        hasResidanatAll || grants.some((g) => g.kind === "residanat_faculty" && g.facultyId === fid)
      ));
  const maxAllowed = isUnlimited
    ? MAX_SIZE
    : Math.min(20, Math.max(0, entitlements.dailyQuestions.remaining));
  const effectiveMax = isUnlimited ? MAX_SIZE : Math.max(1, maxAllowed);
  const effectiveSize = Math.max(1, Math.min(size, effectiveMax, total ?? effectiveMax));
  const sizeTouched = useRef(false);
  const [sizeDraft, setSizeDraft] = useState<string | null>(null);
  const isPresetSize =
    SIZE_PRESETS.includes(effectiveSize) || (total !== undefined && effectiveSize === Math.min(total, effectiveMax));

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!entitlements || isUnlimited || sizeTouched.current) return;
    setSize(Math.min(20, Math.max(1, maxAllowed)));
  }, [entitlements, isUnlimited, maxAllowed]);

  const prefillApplied = useRef(false);
  useEffect(() => {
    if (!prefill || prefillApplied.current) return;
    prefillApplied.current = true;
    setMode(prefill.mode);
    setSize(Math.min(Math.max(prefill.size, 1), MAX_SIZE));
    setResultSort(prefill.resultSort);
    setShowStats(prefill.showStats);
    const types = prefill.questionTypes.filter((type) => TYPE_OPTIONS.some((option) => option.value === type));
    if (types.length > 0) setQuestionTypes(types);
    if (prefill.timeLimitSeconds) setTimeLimitSeconds(prefill.timeLimitSeconds);
  }, [prefill]);

  useEffect(() => {
    if (categories.length === 0 && subcategories.length > 0) setSubcategories([]);
  }, [categories, subcategories.length]);

  useEffect(() => {
    if (!data) return;
    if (data.byExamYear && examYears.length > 0) {
      const validYears = new Set(data.byExamYear.map((entry) => entry.examYear));
      const nextYears = examYears.filter((year) => validYears.has(year));
      if (nextYears.length !== examYears.length) setExamYears(nextYears);
    }
    if (data.byCategory && categories.length > 0) {
      const validCategories = new Set(data.byCategory.map((entry) => entry.category));
      const nextCategories = categories.filter((category) => validCategories.has(category));
      if (nextCategories.length !== categories.length) setCategories(nextCategories);
    }
    if (categories.length > 0 && data.bySubcategory && subcategories.length > 0) {
      const validSubcategories = new Set(data.bySubcategory.map((entry) => entry.subcategory));
      const nextSubcategories = subcategories.filter((sub) => validSubcategories.has(sub));
      if (nextSubcategories.length !== subcategories.length) setSubcategories(nextSubcategories);
    }
    if (!isResidanat && !effectiveLockedSittingFaculty && data.bySittingFaculty && sittingFaculties.length > 0) {
      const validSittingFacs = new Set(data.bySittingFaculty.map((entry) => entry.faculty));
      const nextSittingFacs = sittingFaculties.filter((fac) => validSittingFacs.has(fac));
      if (nextSittingFacs.length !== sittingFaculties.length) setSittingFaculties(nextSittingFacs);
    }
    if (isResidanat && data.byPeriod && periods.length > 0) {
      const validPeriods = new Set(data.byPeriod.map((entry) => entry.period));
      const nextPeriods = periods.filter((period) => validPeriods.has(period));
      if (nextPeriods.length !== periods.length) setPeriods(nextPeriods);
    }
  }, [data, isResidanat, effectiveLockedSittingFaculty, examYears, categories, subcategories, sittingFaculties, periods]);

  useEffect(() => {
    if (!hasQrocInBank && questionTypes.includes("QROC")) {
      setQuestionTypes((prev) => prev.filter((type) => type !== "QROC"));
    }
  }, [hasQrocInBank, questionTypes]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const activeExternatPill = EXTERNAT_YEAR_PILLS.find((p) => p.value === externatYear);
  const stageDisplayLabel = isResidanat
    ? t("rb.stageResidanat")
    : activeExternatPill
      ? t(activeExternatPill.fullKey)
      : externatYear;

  const facultyLabel = isResidanat
    ? facultyIds
        .map((id) => {
          const fac = facultyById.get(id);
          if (!fac) return "";
          return fac.slug === "medicine" ? t("rb.facultyOther") : facultyShortName(fac.name);
        })
        .filter(Boolean)
        .join(" + ")
    : sittingFaculties
        .map((fac) => (fac === UNSPECIFIED_SITTING_FACULTY ? t("rb.facultyUnspecified") : fac))
        .join(" + ");

  const modulesPreview =
    categories.length === 1
      ? categories[0]
      : categories.length > 1
        ? `${categories[0]} +${categories.length - 1}`
        : "";

  const autoName = [stageDisplayLabel, modulesPreview, facultyLabel, yearsLabel(examYears)]
    .filter(Boolean)
    .join(" · ");
  const sessionName = nameTouched && name.trim() ? name.trim() : autoName;

  function pickLastYears(n: number | null) {
    setExamYears(n === null ? [] : availableYears.slice(0, n));
  }

  const yearPreset =
    examYears.length === 0
      ? "all"
      : [3, 5].find(
          (n) => examYears.length === n && availableYears.slice(0, n).every((year) => examYears.includes(year))
        ) ?? null;

  // Active advanced-filter count badge (only counts options inside the collapsible accordion)
  const advancedBadgeCount =
    (!isResidanat && !effectiveLockedSittingFaculty ? sittingFaculties.length : 0) +
    (!isResidanat && examYears.length > 0 ? 1 : 0) +
    (isResidanat && resSubMode === "specialty"
      ? (!effectiveLockedFacultyId && facultyIds.length > 0 ? 1 : 0) +
        (examYears.length > 0 ? 1 : 0) +
        (periods.length > 0 ? 1 : 0)
      : 0) +
    (resultSort !== "random" ? 1 : 0) +
    (nameTouched && name.trim().length > 0 ? 1 : 0) +
    (!showStats ? 1 : 0);

  const isCountRefreshing = counts.isLoading || debouncedQuery !== rawCountsQuery;

  // Removable active scope filter pills for the summary strip
  const activeFilterPills = useMemo(() => {
    const pills: Array<{ key: string; label: string; onRemove: () => void }> = [];
    if (isResidanat && !effectiveLockedFacultyId) {
      for (const fid of facultyIds) {
        const fac = facultyById.get(fid);
        const label = fac ? (fac.slug === "medicine" ? t("rb.facultyOther") : facultyShortName(fac.name)) : fid;
        pills.push({
          key: `fac:${fid}`,
          label,
          onRemove: () => setFacultyIds((prev) => prev.filter((id) => id !== fid)),
        });
      }
    }
    if (!isResidanat && !effectiveLockedSittingFaculty) {
      for (const sf of sittingFaculties) {
        pills.push({
          key: `sf:${sf}`,
          label: sf === UNSPECIFIED_SITTING_FACULTY ? t("rb.facultyUnspecified") : sf,
          onRemove: () => setSittingFaculties((prev) => prev.filter((x) => x !== sf)),
        });
      }
    }
    for (const yr of examYears) {
      pills.push({
        key: `yr:${yr}`,
        label: String(yr),
        onRemove: () => setExamYears((prev) => prev.filter((y) => y !== yr)),
      });
    }
    if (isResidanat) {
      for (const period of periods) {
        pills.push({
          key: `per:${period}`,
          label: period,
          onRemove: () => setPeriods((prev) => prev.filter((p) => p !== period)),
        });
      }
    }
    for (const cat of categories) {
      pills.push({
        key: `cat:${cat}`,
        label: cat,
        onRemove: () => setCategories((prev) => prev.filter((c) => c !== cat)),
      });
    }
    for (const sub of subcategories) {
      pills.push({
        key: `sub:${sub}`,
        label: sub,
        onRemove: () => setSubcategories((prev) => prev.filter((s) => s !== sub)),
      });
    }
    if (onlyUnanswered) {
      pills.push({
        key: "smart:unanswered",
        label: t("qcm.chipUnanswered"),
        onRemove: () => setOnlyUnanswered(false),
      });
    }
    if (onlyIncorrect) {
      pills.push({
        key: "smart:incorrect",
        label: t("qcm.chipIncorrect"),
        onRemove: () => setOnlyIncorrect(false),
      });
    }
    if (onlyFavorites) {
      pills.push({
        key: "smart:favorites",
        label: t("qcm.chipFavorites"),
        onRemove: () => setOnlyFavorites(false),
      });
    }
    if (withImagesOnly) {
      pills.push({
        key: "smart:images",
        label: t("qcm.chipWithImages"),
        onRemove: () => setWithImagesOnly(false),
      });
    }
    return pills;
  }, [
    isResidanat,
    effectiveLockedFacultyId,
    effectiveLockedSittingFaculty,
    facultyIds,
    facultyById,
    sittingFaculties,
    examYears,
    periods,
    categories,
    subcategories,
    onlyUnanswered,
    onlyIncorrect,
    onlyFavorites,
    withImagesOnly,
    t,
  ]);

  function applyQuickPreset(preset: QuickPreset) {
    sizeTouched.current = true;
    setSizeDraft(null);
    setMode(preset.mode);
    setSize(Math.min(preset.size, effectiveMax));
    setTimeLimitSeconds(preset.timeLimitSeconds);
    setResultSort(preset.resultSort);
  }

  function isQuickPresetActive(preset: QuickPreset): boolean {
    const targetSize = Math.min(preset.size, effectiveMax, total ?? effectiveMax);
    return (
      mode === preset.mode &&
      resultSort === preset.resultSort &&
      effectiveSize === Math.max(1, targetSize) &&
      (preset.mode === "exam" ? timeLimitSeconds === preset.timeLimitSeconds : true)
    );
  }

  const estimatedMinutes =
    mode === "exam" && timeLimitSeconds !== null
      ? Math.max(1, Math.round(timeLimitSeconds / 60))
      : Math.max(1, Math.round((effectiveSize * 45) / 60));

  const config: SessionConfig = {
    mode,
    name: sessionName,
    yearLabel,
    facultyIds: isResidanat ? facultyIds : [],
    sittingFaculties: isResidanat ? [] : sittingFaculties,
    examYears,
    periods: isResidanat ? periods : [],
    categories,
    subcategories,
    questionTypes,
    size: effectiveSize,
    resultSort,
    showStats,
    ...(packKey ? { packKey } : {}),
    ...(effectiveHasExamYear ? { hasExamYear: true } : {}),
    ...(onlyUnanswered ? { onlyUnanswered: true } : {}),
    ...(onlyIncorrect ? { onlyIncorrect: true } : {}),
    ...(onlyFavorites ? { onlyFavorites: true } : {}),
    ...(withImagesOnly ? { withImagesOnly: true } : {}),
    ...(mode === "exam" ? { timeLimitSeconds } : {}),
  };

  const canStart =
    !isStarting &&
    !isLockedCustomBuilder &&
    !isCountRefreshing &&
    questionTypes.length > 0 &&
    (total ?? 0) > 0 &&
    (isUnlimited || maxAllowed > 0);
  const formattedTotal = total !== undefined ? total.toLocaleString() : "—";

  const moduleSection = (stepIndex: number) => (
    <Step
      index={stepIndex}
      title={t(isResidanat ? "rb.stepSpecialties" : "rb.stepModules")}
      done={categories.length > 0}
      hint={t(isResidanat ? "rb.specialtiesHint" : "rb.modulesHint")}
      aside={
        categories.length > 0 ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setCategories([])} disabled={isStarting}>
            {t("rb.clear")}
          </Button>
        ) : null
      }
    >
      <Input
        id="builder-specialty-search"
        label={t(isResidanat ? "rb.searchSpecialty" : "rb.searchModule")}
        value={specialtySearch}
        onChange={(event) => setSpecialtySearch(event.target.value)}
        disabled={isStarting}
      />
      <div className="mt-3 grid max-h-80 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
        {specialtyChips.length === 0 && specialtySearch.trim().length > 0 ? (
          <div className="col-span-full flex flex-col items-center justify-center gap-2 rounded-panel border border-border bg-surface-2/60 px-4 py-6 text-center">
            <p className="text-meta text-text-secondary">{t("rb.noSearchResults")}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSpecialtySearch("")}
            >
              {t("rb.clearSearch")}
            </Button>
          </div>
        ) : (
          specialtyChips.map((entry) => {
            const selected = categories.includes(entry.category);
            const blockedByFreeMulti = !isUnlimited && !selected && categories.length >= 1;
            return (
              <button
                key={entry.category}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  if (blockedByFreeMulti) return;
                  setCategories(toggle(categories, entry.category));
                }}
                disabled={isStarting || blockedByFreeMulti}
                className={cx(
                  "flex min-h-touch-target items-center justify-between gap-2 rounded-control border px-3 py-2 text-left text-body transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
                  selected
                    ? "border-accent-qcm bg-accent-qcm text-white"
                    : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                )}
              >
                <span className="truncate font-medium">
                  {blockedByFreeMulti ? "🔒 " : ""}
                  {entry.category}
                </span>
                <span
                  className={cx(
                    "shrink-0 rounded-pill px-2 py-0.5 text-meta font-semibold tabular-nums",
                    selected ? "bg-white/20 text-white" : "bg-surface-3 text-text-secondary"
                  )}
                >
                  {entry.count.toLocaleString()}
                </span>
              </button>
            );
          })
        )}
      </div>
      {!isUnlimited ? (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-input border border-border bg-surface-2 px-3 py-2 text-caption text-text-secondary">
          <span>🔒 {t("rb.freeMultiModuleHint")}</span>
          <Link href="/offres" className="font-semibold text-accent-soft hover:underline">
            {allPaidPacksFree ? t("freeMode.claimFreePackCta") : t("rb.unlockPackCta")}
          </Link>
        </div>
      ) : null}
    </Step>
  );

  const topicSection = (stepIndex: number) =>
    categories.length > 0 ? (
      <Step
        index={stepIndex}
        title={t("rb.stepTopics")}
        done={subcategories.length > 0}
        hint={t("rb.topicsHint")}
        aside={
          <div className="flex gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setSubcategories(topicChips.map((entry) => entry.subcategory))}
              disabled={isStarting || topicChips.length === 0}
            >
              {t("rb.selectAll")}
            </Button>
            {subcategories.length > 0 ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setSubcategories([])} disabled={isStarting}>
                {t("rb.clear")}
              </Button>
            ) : null}
          </div>
        }
      >
        <div className="mb-3 flex flex-wrap gap-2">
          <Chip selected={subcategories.length === 0} onClick={() => setSubcategories([])} disabled={isStarting}>
            {t("rb.allTopics")}
          </Chip>
        </div>
        <Input
          id="builder-topic-search"
          label={t("rb.searchTopic")}
          value={topicSearch}
          onChange={(event) => setTopicSearch(event.target.value)}
          disabled={isStarting}
        />
        <div className="mt-3 flex max-h-72 flex-col gap-1.5 overflow-y-auto">
          {topicChips.length === 0 && topicSearch.trim().length > 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-panel border border-border bg-surface-2/60 px-4 py-5 text-center">
              <p className="text-meta text-text-secondary">{t("rb.noSearchResults")}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setTopicSearch("")}
              >
                {t("rb.clearSearch")}
              </Button>
            </div>
          ) : (
            topicChips.map((entry) => {
              const checked = subcategories.includes(entry.subcategory);
              return (
                <label
                  key={entry.subcategory}
                  className={cx(
                    "flex min-h-touch-target cursor-pointer items-center justify-between gap-2 rounded-control border px-3 py-2 text-body transition",
                    checked
                      ? "border-accent-qcm bg-accent-qcm/10 text-text-primary"
                      : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => setSubcategories(toggle(subcategories, entry.subcategory))}
                      disabled={isStarting}
                      className="h-4 w-4 shrink-0 accent-accent-qcm"
                    />
                    <span className="truncate">{entry.subcategory}</span>
                  </span>
                  <span className="shrink-0 rounded-pill bg-surface-3 px-2 py-0.5 text-meta font-semibold tabular-nums text-text-secondary">
                    {entry.count}
                  </span>
                </label>
              );
            })
          )}
        </div>
      </Step>
    ) : null;

  const unlockedFacultyChipCount = facultyChips.filter((c) => effectiveAllowAllFaculties || !c.locked).length;
  const residanatFacultyBlock = effectiveLockedFacultyId ? (
    <div className="inline-flex min-h-touch-target items-center gap-2 rounded-pill border border-accent-qcm/40 bg-accent-qcm/10 px-3.5 text-meta font-semibold text-accent-soft">
      <span>
        {t("rb.lockedFacultyBadge", {
          faculty: (() => {
            const fac = facultyById.get(effectiveLockedFacultyId);
            return fac ? facultyShortName(fac.name) : effectiveLockedFacultyId;
          })(),
        })}
      </span>
    </div>
  ) : (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {effectiveAllowAllFaculties || hasFullAccess || unlockedFacultyChipCount > 1 ? (
          <Chip selected={facultyIds.length === 0} onClick={() => setFacultyIds([])} disabled={isStarting}>
            {t("rb.allFaculties")}
          </Chip>
        ) : null}
        {facultyChips.map((chip) => {
          const isChipLocked = !effectiveAllowAllFaculties && chip.locked;
          return (
            <Chip
              key={chip.id}
              selected={facultyIds.includes(chip.id)}
              onClick={() => {
                if (isChipLocked) return;
                setFacultyIds(toggle(facultyIds, chip.id));
              }}
              count={chip.count}
              disabled={isStarting || isChipLocked}
            >
              {isChipLocked ? "🔒 " : ""}
              {chip.label}
            </Chip>
          );
        })}
      </div>
      {!effectiveAllowAllFaculties && !hasFullAccess && hasPaidEntitlement ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-border bg-surface-2 px-3 py-2 text-caption text-text-secondary">
          <span>🔒 {t("rb.unlockOtherFacultiesHint")}</span>
          <Link href="/offres" className="font-semibold text-accent-soft hover:underline">
            {allPaidPacksFree ? t("freeMode.claimFreePackCta") : t("rb.unlockPackCta")}
          </Link>
        </div>
      ) : null}
    </div>
  );

  const examYearBlock = (
    <>
      <div className="mb-2.5 flex flex-wrap gap-2">
        <Chip selected={yearPreset === 3} onClick={() => pickLastYears(3)} disabled={isStarting}>
          {t("rb.last3")}
        </Chip>
        <Chip selected={yearPreset === 5} onClick={() => pickLastYears(5)} disabled={isStarting}>
          {t("rb.last5")}
        </Chip>
        <Chip selected={yearPreset === "all"} onClick={() => pickLastYears(null)} disabled={isStarting}>
          {t("rb.allYears")}
        </Chip>
      </div>
      <div className="flex flex-wrap gap-2">
        {yearChips.map((entry) => (
          <Chip
            key={entry.examYear}
            selected={examYears.includes(entry.examYear)}
            onClick={() => setExamYears(toggle(examYears, entry.examYear))}
            count={entry.count}
            disabled={isStarting}
          >
            {entry.examYear}
          </Chip>
        ))}
      </div>
    </>
  );

  const periodBlock = (
    <div className="flex flex-wrap gap-2">
      <Chip selected={periods.length === 0} onClick={() => setPeriods([])} disabled={isStarting}>
        {t("rb.allPaper")}
      </Chip>
      {periodChips.map((entry) => (
        <Chip
          key={entry.period}
          selected={periods.includes(entry.period)}
          onClick={() => setPeriods(toggle(periods, entry.period))}
          count={entry.count}
          disabled={isStarting}
        >
          {entry.period}
        </Chip>
      ))}
    </div>
  );

  return (
    <form
      className={cx("flex flex-col gap-4 pb-24", className)}
      onSubmit={(event) => {
        event.preventDefault();
        if (canStart) onStart(config);
      }}
    >
      {/* Top 2-tab segmented toggle: Externat | Résidanat (hidden when embedded in a Pack) */}
      {!embeddedInPack && !isYearLocked ? (
        <div
          role="tablist"
          aria-label={t("rb.stepStage")}
          className="grid grid-cols-2 gap-1 rounded-pill border border-border bg-surface-2 p-1"
        >
          {(["externat", "residanat"] as const).map((tabKey) => {
            const active = tab === tabKey;
            return (
              <button
                key={tabKey}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSelectTab(tabKey)}
                disabled={isStarting}
                className={cx(
                  "min-h-touch-target rounded-pill px-4 text-body font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                  active
                    ? "bg-accent-qcm text-white shadow-glow-qcm"
                    : "text-text-secondary hover:text-text-primary"
                )}
              >
                {t(tabKey === "externat" ? "rb.tabExternat" : "rb.tabResidanat")}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Locked scope card (when a paid Pack holder views a track/year not included in their pack) */}
      {isLockedCustomBuilder ? (
        <section className="rounded-card border border-accent-qcm/40 bg-accent-qcm/5 p-card-padding shadow-card">
          <h2 className="font-display text-body font-semibold text-text-primary">
            🔒 {t("packs.lockedPackTitle")}
          </h2>
          <p className="mt-1.5 text-meta text-text-secondary">
            {allPaidPacksFree ? t("packs.lockedPackDescFreeMode") : t("packs.lockedPackDesc")}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link
              href="/offres"
              className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-qcm px-4 text-meta font-semibold text-white transition hover:opacity-95"
            >
              {allPaidPacksFree ? t("freeMode.claimFreePackCta") : t("rb.unlockPackCta")}
            </Link>
            <Link
              href="/qcm/packs/annales-national"
              className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border bg-surface-1 px-4 text-meta font-semibold text-text-primary transition hover:bg-surface-2"
            >
              {t("rb.tryFreeAnnalesCta")}
            </Link>
          </div>
        </section>
      ) : (
      <>
      {/* 1-Tap Quick Presets Strip */}
      <div
        role="group"
        aria-label={t("rb.presetsAria")}
        className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1"
      >
        {QUICK_PRESETS.map((preset) => {
          const active = isQuickPresetActive(preset);
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              disabled={isStarting || (!isUnlimited && maxAllowed === 0)}
              onClick={() => applyQuickPreset(preset)}
              className={cx(
                "flex min-h-touch-target shrink-0 flex-col items-start justify-center rounded-panel border px-3.5 py-2 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
                active
                  ? "border-accent-qcm bg-accent-qcm/15 text-text-primary shadow-card"
                  : "border-border bg-surface-1 text-text-secondary hover:border-border-strong hover:bg-surface-2 hover:text-text-primary"
              )}
            >
              <span className="text-meta font-semibold text-text-primary">{t(preset.labelKey)}</span>
              <span className="text-caption text-text-tertiary">{t(preset.descKey)}</span>
            </button>
          );
        })}
      </div>

      {/* 1-Tap Smart Study Chips Row */}
      <div
        role="group"
        aria-label={t("qcm.smartChipsAria")}
        className="no-scrollbar -mx-1 flex flex-nowrap items-center gap-2 overflow-x-auto px-1 py-0.5 sm:flex-wrap sm:overflow-visible"
      >
        <button
          type="button"
          aria-pressed={onlyUnanswered}
          disabled={isStarting}
          onClick={() => {
            setOnlyUnanswered((prev) => {
              const next = !prev;
              if (next) setOnlyIncorrect(false);
              return next;
            });
          }}
          className={cx(
            "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border px-3 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
            onlyUnanswered
              ? "border-accent-qcm bg-accent-qcm text-on-accent"
              : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
          )}
        >
          <span>{t("qcm.chipUnanswered")}</span>
        </button>

        <button
          type="button"
          aria-pressed={onlyIncorrect}
          disabled={isStarting}
          onClick={() => {
            setOnlyIncorrect((prev) => {
              const next = !prev;
              if (next) setOnlyUnanswered(false);
              return next;
            });
          }}
          className={cx(
            "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border px-3 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
            onlyIncorrect
              ? "border-accent-qcm bg-accent-qcm text-on-accent"
              : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
          )}
        >
          <span>{t("qcm.chipIncorrect")}</span>
        </button>

        <button
          type="button"
          aria-pressed={onlyFavorites}
          disabled={isStarting}
          onClick={() => setOnlyFavorites((prev) => !prev)}
          className={cx(
            "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border px-3 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
            onlyFavorites
              ? "border-accent-qcm bg-accent-qcm text-on-accent"
              : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
          )}
        >
          <Icon name="bookmark" size={14} />
          <span>{t("qcm.chipFavorites")}</span>
        </button>

        <button
          type="button"
          aria-pressed={withImagesOnly}
          disabled={isStarting}
          onClick={() => setWithImagesOnly((prev) => !prev)}
          className={cx(
            "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border px-3 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
            withImagesOnly
              ? "border-accent-qcm bg-accent-qcm text-on-accent"
              : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
          )}
        >
          <Icon name="image" size={14} />
          <span>{t("qcm.chipWithImages")}</span>
        </button>
      </div>

      {/* Active Filters Summary Strip */}
      {activeFilterPills.length > 0 ? (
        <div
          aria-label={t("rb.activeFiltersAria")}
          className="flex flex-wrap items-center gap-1.5 rounded-panel border border-border bg-surface-1 px-3 py-2"
        >
          {activeFilterPills.map((pill) => (
            <button
              key={pill.key}
              type="button"
              disabled={isStarting}
              onClick={pill.onRemove}
              aria-label={t("rb.removeFilterAria", { label: pill.label })}
              className="inline-flex min-h-[34px] max-w-[14rem] items-center gap-1.5 rounded-pill border border-accent-qcm/40 bg-accent-qcm/10 px-2.5 py-1 text-caption font-medium text-accent-soft transition hover:bg-accent-qcm/20"
            >
              <span className="truncate">{pill.label}</span>
              <span aria-hidden className="text-text-tertiary">×</span>
            </button>
          ))}
          <button
            type="button"
            disabled={isStarting}
            onClick={resetScopeFilters}
            className="ml-auto text-caption font-semibold text-text-secondary underline underline-offset-2 transition hover:text-text-primary"
          >
            {t("rb.clearAllFilters")}
          </button>
        </div>
      ) : null}

      {/* TAB 1: EXTERNAT */}
      {!isResidanat ? (
        <>
          {!embeddedInPack && !isYearLocked ? (
            <Step index={1} title={t("rb.stepExternatYear")} done={true}>
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                {EXTERNAT_YEAR_PILLS.map((pill) => {
                  const selected = externatYear === pill.value;
                  const pillLocked =
                    !hasFullAccess &&
                    hasPaidEntitlement &&
                    !unlockedExternatYearLabels.has(pill.value);
                  return (
                    <button
                      key={pill.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        if (pillLocked) return;
                        handleSelectExternatYear(pill.value);
                      }}
                      disabled={isStarting || pillLocked}
                      className={cx(
                        "min-h-touch-target shrink-0 rounded-pill border px-4 text-body font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
                        selected
                          ? "border-accent-qcm bg-accent-qcm text-white"
                          : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                      )}
                    >
                      {pillLocked ? "🔒 " : ""}
                      {t(pill.pillKey)}
                    </button>
                  );
                })}
              </div>
            </Step>
          ) : null}

          {moduleSection(embeddedInPack || isYearLocked ? 1 : 2)}
          {topicSection(embeddedInPack || isYearLocked ? 2 : 3)}
        </>
      ) : (
        /* TAB 2: RÉSIDANAT */
        <>
          <div className="flex flex-wrap items-center gap-2">
            {(["annale", "specialty"] as const).map((sub) => (
              <Chip
                key={sub}
                selected={resSubMode === sub}
                onClick={() => setResSubMode(sub)}
                disabled={isStarting}
              >
                {t(sub === "annale" ? "rb.resModeAnnale" : "rb.resModeSpecialty")}
              </Chip>
            ))}
          </div>

          {resSubMode === "annale" ? (
            (() => {
              let stepNum = 1;
              const facultyStep = stepNum++;
              const yearStep = yearChips.length > 0 ? stepNum++ : 0;
              const periodStep = periodChips.length > 0 ? stepNum++ : 0;
              const modStep = stepNum++;
              const topStep = stepNum++;
              return (
                <>
                  <Step
                    index={facultyStep}
                    title={t("rb.stepFaculty")}
                    done={facultyIds.length > 0}
                    hint={facultyIds.length > 0 ? facultyLabel : t("rb.facultyMultiHint")}
                  >
                    {residanatFacultyBlock}
                    {faculties.error ? (
                      <ErrorState className="mt-2" message={t("builder.facultiesError")} onRetry={faculties.refetch} />
                    ) : null}
                  </Step>

                  {yearChips.length > 0 ? (
                    <Step
                      index={yearStep}
                      title={t("rb.stepYears")}
                      done={examYears.length > 0}
                      hint={examYears.length > 0 ? yearsLabel(examYears) : t("rb.noYear")}
                    >
                      {examYearBlock}
                    </Step>
                  ) : null}

                  {periodChips.length > 0 ? (
                    <Step index={periodStep} title={t("rb.stepPaper")} done={periods.length > 0}>
                      {periodBlock}
                    </Step>
                  ) : null}

                  {moduleSection(modStep)}
                  {topicSection(topStep)}
                </>
              );
            })()
          ) : (
            <>
              {moduleSection(1)}
              {topicSection(2)}
            </>
          )}
        </>
      )}

      {/* Transparent per-type chips (always visible so students see exact QCS / QCM / QROC breakdown) */}
      <section className="rounded-card border border-border bg-surface-1 p-card-padding shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-meta font-semibold uppercase tracking-wide text-text-secondary">
            {t("rb.types")}
          </span>
          <div className="flex flex-wrap gap-2">
            {TYPE_OPTIONS.filter((opt) => opt.value !== "QROC" || hasQrocInBank).map((opt) => (
              <Chip
                key={opt.value}
                selected={questionTypes.includes(opt.value)}
                title={t(opt.labelKey)}
                count={data?.byType ? (typeCountMap.get(opt.value) ?? 0) : undefined}
                onClick={() => {
                  const next = toggle(questionTypes, opt.value);
                  if (next.length > 0) setQuestionTypes(next);
                }}
                disabled={isStarting}
              >
                {opt.value}
              </Chip>
            ))}
          </div>
        </div>
      </section>

      {/* ALWAYS-VISIBLE SESSION SETTINGS CARD (Mode, Count & Exam Timer) */}
      <section className="flex flex-col gap-5 rounded-card border border-border bg-surface-1 p-card-padding shadow-card">
        <h2 className="text-meta font-semibold uppercase tracking-wide text-text-secondary">
          {t("rb.sessionSettingsTitle")}
        </h2>

        {/* Study mode */}
        <fieldset>
          <legend className="mb-2 text-meta font-medium text-text-secondary">{t("rb.mode")}</legend>
          <div className="grid grid-cols-2 gap-2">
            {(["practice", "exam"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                onClick={() => setMode(value)}
                disabled={isStarting}
                className={cx(
                  "flex min-h-touch-target flex-col items-start gap-1 rounded-control border px-3 py-2.5 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
                  mode === value
                    ? "border-accent-qcm bg-accent-qcm/15 text-text-primary"
                    : "border-border bg-surface-2 text-text-secondary hover:bg-surface-3"
                )}
              >
                <span className="inline-flex items-center gap-2 text-body font-semibold">
                  <Icon name={value === "practice" ? "qcm" : "simulations"} size={18} />
                  {t(value === "practice" ? "rb.practice" : "rb.exam")}
                </span>
                <span className="text-caption">{t(value === "practice" ? "rb.practiceDesc" : "rb.examDesc")}</span>
              </button>
            ))}
          </div>
          {mode === "exam" ? (
            <p className="mt-2 rounded-panel border border-border bg-surface-2 px-3 py-2 text-meta text-text-secondary">
              {t("builder.examTrust")}
            </p>
          ) : null}
        </fieldset>

        {/* Question count */}
        <fieldset>
          <legend className="mb-2 text-meta font-medium text-text-secondary">{t("rb.count")}</legend>
          <div className="flex flex-wrap items-center gap-2">
            {SIZE_PRESETS.map((preset) => (
              <Chip
                key={preset}
                selected={sizeDraft === null && effectiveSize === preset}
                onClick={() => {
                  sizeTouched.current = true;
                  setSizeDraft(null);
                  setSize(preset);
                }}
                disabled={isStarting || (total !== undefined && preset > total) || (!isUnlimited && preset > maxAllowed)}
              >
                {preset}
              </Chip>
            ))}
            {total !== undefined && total > 0 ? (
              <Chip
                selected={sizeDraft === null && effectiveSize === Math.min(total, effectiveMax)}
                onClick={() => {
                  sizeTouched.current = true;
                  setSizeDraft(null);
                  setSize(Math.min(total, effectiveMax));
                }}
                disabled={isStarting || (!isUnlimited && maxAllowed === 0)}
              >
                {t("rb.countAll", { count: Math.min(total, effectiveMax) })}
              </Chip>
            ) : null}
            <label
              htmlFor="builder-size"
              className={cx(
                "inline-flex min-h-touch-target items-center gap-2 rounded-pill border px-3 text-body transition focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus-ring",
                sizeDraft !== null || !isPresetSize
                  ? "border-accent-qcm bg-accent-qcm text-white"
                  : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
              )}
            >
              <span>{t("rb.countCustom")}</span>
              <input
                id="builder-size"
                inputMode="numeric"
                autoComplete="off"
                value={sizeDraft ?? (isPresetSize ? "" : String(effectiveSize))}
                placeholder="…"
                onKeyDown={(event) => {
                  if (sizeDraft !== null || event.ctrlKey || event.metaKey || event.altKey) return;
                  if (/^\d$/.test(event.key)) {
                    event.preventDefault();
                    sizeTouched.current = true;
                    setSizeDraft(event.key);
                    const next = Number(event.key);
                    if (next > 0) setSize(Math.min(next, effectiveMax));
                  } else if (event.key === "Backspace" || event.key === "Delete") {
                    event.preventDefault();
                    sizeTouched.current = true;
                    setSizeDraft("");
                  }
                }}
                onPaste={(event) => {
                  event.preventDefault();
                  sizeTouched.current = true;
                  const digits = event.clipboardData.getData("text").replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 4);
                  setSizeDraft(digits);
                  const next = Number(digits);
                  if (digits !== "" && next > 0) setSize(Math.min(next, effectiveMax));
                }}
                onChange={(event) => {
                  sizeTouched.current = true;
                  const digits =
                    sizeDraft === null
                      ? digitsReplacing(isPresetSize ? "" : String(effectiveSize), event.target.value)
                      : event.target.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 4);
                  setSizeDraft(digits);
                  const next = Number(digits);
                  if (digits !== "" && next > 0) setSize(Math.min(next, effectiveMax));
                }}
                onBlur={() => setSizeDraft(null)}
                disabled={isStarting || (!isUnlimited && maxAllowed === 0)}
                className="w-14 bg-transparent text-center text-[16px] tabular-nums text-inherit outline-none placeholder:text-current/60 sm:text-body"
              />
            </label>
          </div>
        </fieldset>

        {/* Exam timer (when exam mode is selected) */}
        {mode === "exam" ? (
          <Select
            id="builder-timer"
            label={t("builder.timerLabel")}
            value={timeLimitSeconds === null ? "" : String(Math.round(timeLimitSeconds / 60))}
            onChange={(event) => {
              const raw = event.target.value;
              setTimeLimitSeconds(raw === "" ? null : Number(raw) * 60);
            }}
            disabled={isStarting}
          >
            {TIME_LIMIT_VALUES_MINUTES.map((minutes) => (
              <option key={String(minutes)} value={minutes === null ? "" : String(minutes)}>
                {minutes === null ? t("builder.timerNone") : t("builder.timerMinutes", { n: minutes })}
              </option>
            ))}
          </Select>
        ) : null}
      </section>

      {/* COLLAPSIBLE ADVANCED FILTERS ACCORDION (optional refinements only) */}
      <section className="rounded-card border border-border bg-surface-1 shadow-card">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          className="flex min-h-touch-target w-full items-center justify-between gap-3 px-card-padding py-3.5 text-left transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          <span className="inline-flex items-center gap-2 text-body font-semibold text-text-primary">
            <Icon name="settings" size={18} />
            {t("rb.advancedFilters")}
            {advancedBadgeCount > 0 ? (
              <span className="rounded-pill bg-accent-qcm/15 px-2 py-0.5 text-caption font-semibold text-accent-soft">
                {t("rb.advancedFiltersCount", { count: advancedBadgeCount })}
              </span>
            ) : null}
          </span>
          <span aria-hidden className="text-meta font-semibold text-text-tertiary">
            {advancedOpen ? "▲" : "▼"}
          </span>
        </button>

        {advancedOpen ? (
          <div className="flex flex-col gap-5 border-t border-border p-card-padding">
            {/* Externat Faculty filter (from sittingLabel): locked badge in faculty packs, all chips in Annales / custom */}
            {!isResidanat && effectiveLockedSittingFaculty ? (
              <div className="inline-flex min-h-touch-target w-fit items-center gap-2 rounded-pill border border-accent-qcm/40 bg-accent-qcm/10 px-3.5 text-meta font-semibold text-accent-soft">
                <span>{t("rb.lockedFacultyBadge", { faculty: effectiveLockedSittingFaculty })}</span>
              </div>
            ) : !isResidanat && sittingFacultyChips.length > 0 ? (
              <fieldset>
                <legend className="mb-2 text-meta font-medium text-text-secondary">
                  {t("rb.sittingFacultyLabel")}
                </legend>
                <div className="flex flex-wrap gap-2">
                  {effectiveAllowAllFaculties ||
                  canUseAdvancedFilters && sittingFacultyChips.filter((e) => !e.locked).length > 1 ||
                  hasFullAccess ? (
                    <Chip
                      selected={sittingFaculties.length === 0}
                      onClick={() => setSittingFaculties([])}
                      disabled={isStarting}
                    >
                      {t("rb.allFaculties")}
                    </Chip>
                  ) : null}
                  {sittingFacultyChips.map((entry) => {
                    const isEntryLocked = !effectiveAllowAllFaculties && Boolean(entry.locked);
                    return (
                      <Chip
                        key={entry.faculty}
                        selected={sittingFaculties.includes(entry.faculty)}
                        onClick={() => {
                          if (isEntryLocked) return;
                          setSittingFaculties(toggle(sittingFaculties, entry.faculty));
                        }}
                        count={entry.count}
                        disabled={isStarting || isEntryLocked}
                      >
                        {isEntryLocked ? "🔒 " : ""}
                        {entry.faculty === UNSPECIFIED_SITTING_FACULTY
                          ? t("rb.facultyUnspecified")
                          : entry.faculty}
                      </Chip>
                    );
                  })}
                </div>
                {!effectiveAllowAllFaculties && !hasFullAccess && hasPaidEntitlement ? (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-input border border-border bg-surface-2 px-3 py-2 text-caption text-text-secondary">
                    <span>🔒 {t("rb.unlockOtherFacultiesHint")}</span>
                    <Link href="/offres" className="font-semibold text-accent-soft hover:underline">
                      {t("rb.unlockPackCta")}
                    </Link>
                  </div>
                ) : null}
              </fieldset>
            ) : null}

            {/* Résidanat "Par Spécialité" optional paper filters */}
            {isResidanat && resSubMode === "specialty" ? (
              <>
                {facultyChips.length > 0 ? (
                  <fieldset>
                    <legend className="mb-2 text-meta font-medium text-text-secondary">{t("rb.stepFaculty")}</legend>
                    {residanatFacultyBlock}
                  </fieldset>
                ) : null}
                {periodChips.length > 0 ? (
                  <fieldset>
                    <legend className="mb-2 text-meta font-medium text-text-secondary">{t("rb.stepPaper")}</legend>
                    {periodBlock}
                  </fieldset>
                ) : null}
              </>
            ) : null}

            {/* Exam Year filter (Externat or Résidanat Par Spécialité) */}
            {(!isResidanat || resSubMode === "specialty") && yearChips.length > 0 ? (
              <fieldset>
                <legend className="mb-2 text-meta font-medium text-text-secondary">{t("rb.examYearLabel")}</legend>
                {examYearBlock}
              </fieldset>
            ) : null}

            {/* Sort order */}
            <fieldset>
              <legend className="mb-2 text-meta font-medium text-text-secondary">{t("rb.order")}</legend>
              <div className="flex flex-wrap gap-2">
                {ORDER_OPTIONS.map((opt) => (
                  <Chip
                    key={opt.value}
                    selected={resultSort === opt.value}
                    onClick={() => setResultSort(opt.value)}
                    disabled={isStarting}
                  >
                    {t(opt.labelKey)}
                  </Chip>
                ))}
              </div>
            </fieldset>

            {/* Quiz name */}
            <Input
              id="builder-name"
              label={t("rb.quizName")}
              value={nameTouched ? name : autoName}
              onChange={(event) => {
                setNameTouched(true);
                setName(event.target.value);
              }}
              disabled={isStarting}
            />

            {/* Show stats toggle */}
            <label className="flex min-h-touch-target cursor-pointer items-center gap-3 text-body text-text-primary">
              <input
                type="checkbox"
                checked={showStats}
                onChange={(event) => setShowStats(event.target.checked)}
                disabled={isStarting}
                className="h-4 w-4 accent-accent-qcm"
              />
              <span>{t("builder.showStatsLabel")}</span>
            </label>
          </div>
        ) : null}
      </section>

      {entitlements && !isUnlimited && maxAllowed === 0 ? (
        <p className="rounded-panel border border-danger/40 bg-danger/10 px-3 py-2 text-meta text-danger">
          {t("qcmBuilder.quotaZeroNote")}{" "}
          <Link href="/offres" className="font-semibold underline">
            {allPaidPacksFree ? t("freeMode.claimFreePackCta") : t("qcmBuilder.quotaUpgradeLink")}
          </Link>
        </p>
      ) : null}

      {startError ? <ErrorState message={startError} /> : null}
      {counts.error ? <ErrorState message={counts.error} onRetry={counts.refetch} /> : null}

      {/* STICKY BOTTOM ACTION BAR (mobile + desktop) */}
      <div className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] z-20 rounded-card-lg border border-border-strong bg-surface-1/95 p-3 shadow-card backdrop-blur-md md:bottom-2">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-body font-semibold text-text-primary tabular-nums">
                {counts.isLoading && total === undefined
                  ? t("rb.availableCountLoading")
                  : t("qcm.launchAvailable", { count: formattedTotal })}
              </p>
              {isCountRefreshing ? (
                <span className="inline-flex items-center gap-1 rounded-pill border border-accent-qcm/40 bg-accent-qcm/10 px-2 py-0.5 text-[11px] font-medium text-accent-soft">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-qcm" aria-hidden />
                  {t("rb.updatingCount")}
                </span>
              ) : (total ?? 0) > 0 ? (
                <span className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-text-secondary">
                  {effectiveSize} Q · {t(mode === "exam" ? "qcm.launchModeExam" : "qcm.launchModePractice")} · ⏱{" "}
                  {mode === "exam" && timeLimitSeconds !== null
                    ? t("rb.timedDuration", { min: estimatedMinutes })
                    : t("rb.estimatedDuration", { min: estimatedMinutes })}
                </span>
              ) : null}
            </div>
            <p className="truncate text-caption text-text-secondary">{sessionName}</p>
          </div>
          <Button
            type="submit"
            disabled={!canStart}
            className="shrink-0 rounded-pill px-5"
          >
            {isStarting ? t("builder.starting") : t("qcm.launchCta")}
          </Button>
        </div>
      </div>
      </>
      )}
    </form>
  );
}
