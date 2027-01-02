"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type I18nKey } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { clampSessionName } from "@/lib/session-name";
import { cx } from "@/lib/cx";
import {
  Button,
  Card,
  ErrorState,
  Icon,
  Input,
  LoadingSkeleton,
  PageShell,
} from "@/components";
import {
  UNSPECIFIED_SITTING_FACULTY,
  type Entitlements,
  type PackDetail,
  type PackModuleEntry,
  type PackProgress,
  type PacksCatalogResponse,
  type QuestionCountsResponse,
  type QuestionType,
  type ResidanatPillarKey,
} from "@/lib/types";

type StatusFilter = "unanswered" | "all" | "incorrect";
type ResidanatTab = "annales" | "externat_program";

const EXTERNAT_YEAR_LABELS = [
  "Year 1",
  "Year 2",
  "Year 3",
  "Year 4",
  "Year 5",
  "Year 6",
  "Externat Général",
];

// Non-Résidanat Year 1 foundational modules excluded from Pack Résidanat Tab 2
// (kept in sync with EXCLUDED_RESIDANAT_EXTERNAT_MODULES in src/lib/question-filters.ts).
const EXCLUDED_RESIDANAT_EXTERNAT_MODULES = [
  "SSH",
  "Chimie",
  "Physique / Biophysique",
  "Physique",
  "Biostatistiques",
];

const EXTERNAT_TITLE_KEYS: Record<number, I18nKey> = {
  1: "packs.externatYear1",
  2: "packs.externatYear2",
  3: "packs.externatYear3",
  4: "packs.externatYear4",
  5: "packs.externatYear5",
  6: "packs.externatYear6",
};

const PILLAR_TITLE_KEYS: Record<ResidanatPillarKey, I18nKey> = {
  fondamentales: "packs.pillarFondamentales",
  medicale: "packs.pillarMedicale",
  chirurgicale: "packs.pillarChirurgicale",
};

const TYPE_OPTIONS: { value: QuestionType; labelKey: I18nKey }[] = [
  { value: "QCS", labelKey: "rb.typeQcs" },
  { value: "QCM", labelKey: "rb.typeQcm" },
  { value: "QROC", labelKey: "rb.typeQroc" },
];

const SESSION_SIZE_PRESETS = [10, 20, 40, 100, 500, 1000] as const;
const MAX_SESSION_SIZE = 1000;
const EXAM_SECONDS_PER_QUESTION = 90;
type ExamTimerChoice = "auto" | "none" | number;
const EXAM_TIMER_PRESETS: readonly ExamTimerChoice[] = ["auto", 15, 30, 45, 60, 90, 120, "none"];

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

function Pill({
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
  const { lang } = useLanguage();
  return (
    <button
      type="button"
      aria-pressed={selected}
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "inline-flex min-h-touch-target max-w-full items-center gap-2 rounded-pill border px-3 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
        selected
          ? "border-accent-qcm bg-accent-qcm text-on-accent"
          : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
      )}
    >
      <span className="truncate">{children}</span>
      {count !== undefined ? (
        <span
          className={cx(
            "shrink-0 rounded-pill px-1.5 py-0.5 text-caption font-semibold tabular-nums",
            selected ? "bg-on-accent/20 text-on-accent" : "bg-surface-3 text-text-secondary"
          )}
        >
          {count.toLocaleString(localeFor(lang))}
        </span>
      ) : null}
    </button>
  );
}

function filterModuleList(mods: PackModuleEntry[], searchTerm: string) {
  const needle = searchTerm.trim().toLowerCase();
  return mods
    .map((mod) => {
      if (!needle) return { mod, matchingCours: mod.cours, forceExpand: false };
      const catMatches = mod.category.toLowerCase().includes(needle);
      const matchingCours = catMatches
        ? mod.cours
        : mod.cours.filter((c) => c.subcategory.toLowerCase().includes(needle));
      if (!catMatches && matchingCours.length === 0) return null;
      return { mod, matchingCours, forceExpand: !catMatches && matchingCours.length > 0 };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

function eligibleCountFor(statusFilter: StatusFilter, total: number, progress: PackProgress): number {
  if (statusFilter === "incorrect") return progress.incorrect;
  if (statusFilter === "unanswered") return progress.unanswered > 0 ? progress.unanswered : total;
  return total;
}

export default function PackDetailClient({
  packKey,
  initialFacultySlug = null,
  initialResTab = "annales",
  embedded = false,
}: {
  packKey: string;
  initialFacultySlug?: string | null;
  initialResTab?: ResidanatTab;
  embedded?: boolean;
}) {
  const router = useRouter();
  const { logout } = useAuth();
  const { user, isHydrated } = useRequireAuth();
  const { lang, t } = useLanguage();
  const numLocale = localeFor(lang);

  const [packView, setPackView] = useState<"modules" | "custom">("modules");
  const [resTab, setResTab] = useState<ResidanatTab>(initialResTab);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("unanswered");
  const [withImagesOnly, setWithImagesOnly] = useState(false);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [questionTypes, setQuestionTypes] = useState<QuestionType[]>(["QCS", "QCM"]);
  const [sittingFaculties, setSittingFaculties] = useState<string[]>([]);
  const [expandedAllFaculties, setExpandedAllFaculties] = useState(false);
  const [periods, setPeriods] = useState<string[]>([]);
  const [examYears, setExamYears] = useState<number[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sessionSize, setSessionSize] = useState<number>(20);
  const [sessionMode, setSessionMode] = useState<"practice" | "exam">("practice");
  const [examTimerChoice, setExamTimerChoice] = useState<ExamTimerChoice>("auto");
  const [customModules, setCustomModules] = useState<string[]>([]);
  const [customCours, setCustomCours] = useState<string[]>([]);
  const [customModuleSearch, setCustomModuleSearch] = useState("");
  const [search, setSearch] = useState("");
  const [expandedCategories, setExpandedCategories] = useState<string[]>([]);
  const [previewSearch, setPreviewSearch] = useState("");
  const launchAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      launchAbortRef.current?.abort();
    };
  }, []);
  const [previewExpanded, setPreviewExpanded] = useState<string[] | null>(null);

  const [startingKey, setStartingKey] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [quotaKey, setQuotaKey] = useState(0);

  const entitlements = useApiResource<Entitlements>(
    isHydrated && user ? `/subscriptions/me/entitlements?_k=${quotaKey}` : null
  );
  const catalogMeta = useApiResource<PacksCatalogResponse>(isHydrated && user ? "/packs" : null);

  const userFacultyId = user?.facultyId ?? null;

  // Resolve student's "Ma faculté" option from ?faculty= param, pack's own facultySlug, or user profile facultyId.
  const myFaculty = useMemo(() => {
    const list = catalogMeta.data?.faculties ?? [];
    if (initialFacultySlug) {
      const m = list.find((f) => f.slug === initialFacultySlug);
      if (m) return m;
    }
    if (packKey.startsWith("residanat-fac-")) {
      const slug = packKey.slice("residanat-".length);
      const m = list.find((f) => f.slug === slug);
      if (m) return m;
    }
    if (packKey.startsWith("annales-fac-")) {
      const slug = packKey.slice("annales-".length);
      const m = list.find((f) => f.slug === slug);
      if (m) return m;
    }
    if (userFacultyId) {
      const m = list.find((f) => f.facultyId === userFacultyId);
      if (m) return m;
    }
    if (packKey.startsWith("externat-") && list.length > 0) {
      return list[0]!;
    }
    return null;
  }, [catalogMeta.data, initialFacultySlug, packKey, userFacultyId]);

  // Apply initial ?faculty= query filter once on Externat packs, auto-scope to the student's
  // unlocked packAccess faculty or profile/default faculty (Externat is always single-faculty),
  // and default faculty-scoped Pack Résidanat Complet Tab 2 to that faculty's sittingFaculty.
  const initialSittingApplied = useRef(false);
  const packAccessForInit = entitlements.data?.premium?.packAccess ?? null;
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (initialSittingApplied.current) return;
    if (packKey.startsWith("externat-")) {
      if (initialFacultySlug && myFaculty) {
        initialSittingApplied.current = true;
        setSittingFaculties([myFaculty.sittingFaculty]);
      } else if (
        !initialFacultySlug &&
        packAccessForInit?.kind === "externat" &&
        packAccessForInit.packKey === packKey
      ) {
        initialSittingApplied.current = true;
        setSittingFaculties([packAccessForInit.sittingFaculty]);
      } else if (!initialFacultySlug && myFaculty) {
        initialSittingApplied.current = true;
        setSittingFaculties([myFaculty.sittingFaculty]);
      }
    } else if (
      packKey.startsWith("residanat-fac-") &&
      initialResTab === "externat_program" &&
      !expandedAllFaculties
    ) {
      const targetSitting =
        myFaculty?.sittingFaculty ??
        (packAccessForInit?.kind === "residanat" && packAccessForInit.packKey === packKey
          ? packAccessForInit.sittingFaculty
          : null);
      if (targetSitting) {
        initialSittingApplied.current = true;
        setSittingFaculties([targetSitting]);
      }
    }
  }, [myFaculty, packAccessForInit, packKey, initialFacultySlug, initialResTab, expandedAllFaculties]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const isResidanatPack = packKey.startsWith("residanat-");
  const isFacultyResidanatPack = packKey.startsWith("residanat-fac-");

  const packQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (isResidanatPack) params.append("tab", resTab);
    if (packKey.startsWith("externat-") && initialFacultySlug && sittingFaculties.length === 0) {
      params.append("faculty", initialFacultySlug);
    }
    for (const type of questionTypes) params.append("types", type);
    for (const fac of sittingFaculties) params.append("sittingFaculties", fac);
    if (
      isFacultyResidanatPack &&
      resTab === "externat_program" &&
      sittingFaculties.length === 0 &&
      expandedAllFaculties
    ) {
      params.append("allFaculties", "true");
    }
    for (const period of periods) params.append("periods", period);
    if (examYears.length > 0) params.append("examYears", examYears.join(","));
    params.append("_k", String(quotaKey));
    return params.toString();
  }, [
    packKey,
    initialFacultySlug,
    isResidanatPack,
    isFacultyResidanatPack,
    resTab,
    questionTypes,
    sittingFaculties,
    expandedAllFaculties,
    periods,
    examYears,
    quotaKey,
  ]);

  const packRes = useApiResource<{ pack: PackDetail }>(
    isHydrated && user ? `/packs/${encodeURIComponent(packKey)}?${packQuery}` : null
  );
  const pack = packRes.data?.pack ?? null;

  function handleLogout() {
    logout();
    router.push("/login");
  }

  const packTitle = useMemo(() => {
    if (!pack) return "";
    if (pack.kind === "annales") {
      return pack.shortFacultyName
        ? t("packs.annalesFaculty", { faculty: pack.shortFacultyName })
        : t("packs.annalesNational");
    }
    if (pack.kind === "externat" && pack.yearNumber && EXTERNAT_TITLE_KEYS[pack.yearNumber]) {
      return t(EXTERNAT_TITLE_KEYS[pack.yearNumber]);
    }
    if (pack.packKey === "residanat-national") {
      return t("packs.residanatNational");
    }
    return t("packs.residanatFaculty", {
      faculty: pack.shortFacultyName ?? pack.facultyName ?? "",
    });
  }, [pack, t]);

  const typeCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of pack?.byType ?? []) {
      map.set(entry.type, entry.count);
    }
    return map;
  }, [pack]);
  const hasQroc = (typeCountMap.get("QROC") ?? 0) > 0;

  const access = entitlements.data?.access;
  const packAccess = entitlements.data?.premium?.packAccess ?? null;
  // Decoupled from dailyQuestions.isUnlimited: only admin/super_admin or full-pro
  // bypass pack locking.
  const isUnrestricted = Boolean(
    entitlements.data?.premium?.unrestricted === true || access?.isFullPro === true
  );

  const isPackFree = Boolean(
    pack && !pack.isPartialFree && (pack.access === "free" || pack.isFree || pack.accessMode === "free")
  );
  const isPackLocked = Boolean(!isUnrestricted && !isPackFree && pack && pack.access === "locked");
  const lockedCollege = !isUnrestricted ? (pack?.lockedToSittingFaculty ?? null) : null;
  // Multi-faculty filter chips are ONLY shown on explicitly national multi-faculty packs,
  // never on faculty-specific packs or Externat packs with a selected faculty.
  const isNationalMultiFacultyPack = Boolean(
    pack && (pack.packKey === "annales-national" || pack.packKey === "residanat-national")
  );
  const canPickSittingFaculties = Boolean(
    isNationalMultiFacultyPack &&
      !lockedCollege &&
      (isPackFree || isUnrestricted) &&
      pack &&
      pack.bySittingFaculty.length > 0
  );

  // Enforce lockedCollege in state whenever the backend locks this unlocked Premium pack to one college.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!lockedCollege || !pack) return;
    if (pack.kind === "externat" || (pack.kind === "residanat" && resTab === "externat_program")) {
      if (sittingFaculties.length !== 1 || sittingFaculties[0] !== lockedCollege) {
        setSittingFaculties([lockedCollege]);
      }
      if (expandedAllFaculties) {
        setExpandedAllFaculties(false);
      }
    }
  }, [lockedCollege, pack, resTab, sittingFaculties, expandedAllFaculties]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const canUseSmartFilters = Boolean(
    pack && (!isPackLocked || isPackFree || entitlements.data?.allPacksFree)
  );
  const isCustomTabLocked = isPackLocked;

  const packAccessLabel = useMemo(() => {
    if (!packAccess) return null;
    if (packAccess.kind === "residanat") {
      return t("prem.packResidanatShort", { faculty: packAccess.facultyName });
    }
    const yr = entitlements.data?.premium?.year ?? packAccess.yearLabel;
    return t("prem.packExternatShort", { year: yr, faculty: packAccess.facultyName });
  }, [packAccess, entitlements.data, t]);

  const upgradeHref = useMemo(() => {
    const slug = pack?.packKey ?? packKey;
    const facSlug =
      pack?.kind === "externat"
        ? (initialFacultySlug ?? myFaculty?.slug ?? null)
        : null;
    const qs = facSlug ? `?faculty=${encodeURIComponent(facSlug)}` : "";
    return `/qcm/packs/${encodeURIComponent(slug)}/acheter${qs}`;
  }, [pack, packKey, initialFacultySlug, myFaculty]);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!canUseSmartFilters) {
      if (statusFilter !== "all") setStatusFilter("all");
      if (withImagesOnly) setWithImagesOnly(false);
      if (onlyFavorites) setOnlyFavorites(false);
    }
  }, [canUseSmartFilters, statusFilter, withImagesOnly, onlyFavorites]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const activeExtraFiltersCount =
    (canPickSittingFaculties ? sittingFaculties.length : 0) +
    periods.length +
    (examYears.length > 0 ? 1 : 0) +
    (questionTypes.length !== 2 || !questionTypes.includes("QCS") || !questionTypes.includes("QCM") ? 1 : 0) +
    (sessionMode === "exam" ? 1 : 0) +
    (sessionSize !== 20 ? 1 : 0);

  function resetAllFilters() {
    setStatusFilter(canUseSmartFilters ? "unanswered" : "all");
    setWithImagesOnly(false);
    setOnlyFavorites(false);
    setQuestionTypes(["QCS", "QCM"]);
    if (canPickSittingFaculties) {
      setSittingFaculties([]);
      setExpandedAllFaculties(false);
    }
    setPeriods([]);
    setExamYears([]);
    setSessionMode("practice");
    setSessionSize(20);
    setExamTimerChoice("auto");
  }

  const filteredModules = useMemo(
    () => (pack ? filterModuleList(pack.modules, search) : []),
    [pack, search]
  );

  async function launchPackSession(opts: {
    targetKey: string;
    label?: string;
    categories?: string[];
    subcategory?: string;
    subcategories?: string[];
    mode?: "practice" | "exam";
    timeLimitSeconds?: number | null;
    total: number;
    progress: PackProgress;
  }) {
    if (!pack || isPackLocked || startingKey !== null) return;
    const useOnlyIncorrect = statusFilter === "incorrect";
    const useOnlyUnanswered = statusFilter === "unanswered" && opts.progress.unanswered > 0;
    const poolCount =
      canUseSmartFilters && (onlyFavorites || withImagesOnly)
        ? (smartCountsRes.data?.total ?? opts.total)
        : eligibleCountFor(statusFilter, opts.total, opts.progress);
    if (poolCount <= 0) return;

    const size = Math.max(1, Math.min(sessionSize, poolCount, MAX_SESSION_SIZE));
    const effectiveMode = opts.mode ?? sessionMode;
    const effectiveTimeLimit =
      opts.timeLimitSeconds !== undefined ? opts.timeLimitSeconds : computedExamTimeLimitSeconds;
    const mergedSubcategories =
      opts.subcategories && opts.subcategories.length > 0
        ? opts.subcategories
        : opts.subcategory
          ? [opts.subcategory]
          : [];

    const nameParts = [
      packTitle,
      opts.label,
      mergedSubcategories.length === 1 ? mergedSubcategories[0] : undefined,
    ].filter(Boolean);
    setStartingKey(opts.targetKey);
    setStartError(null);

    const isProgramTab = pack.kind === "residanat" && resTab === "externat_program";

    const payload: Record<string, unknown> = {
      name: clampSessionName(nameParts.join(" · ")),
      packKey: pack.packKey,
      mode: effectiveMode,
      ...(effectiveMode === "exam" && effectiveTimeLimit && effectiveTimeLimit > 0
        ? { timeLimitSeconds: effectiveTimeLimit }
        : {}),
      questionTypes,
      size,
      ...(examYears.length > 0 ? { examYears } : {}),
      ...(opts.categories && opts.categories.length > 0 ? { categories: opts.categories } : {}),
      ...(mergedSubcategories.length > 0 ? { subcategories: mergedSubcategories } : {}),
      ...(canUseSmartFilters && useOnlyUnanswered ? { onlyUnanswered: true } : {}),
      ...(canUseSmartFilters && useOnlyIncorrect ? { onlyIncorrect: true } : {}),
      ...(canUseSmartFilters && onlyFavorites ? { onlyFavorites: true } : {}),
      ...(canUseSmartFilters && withImagesOnly ? { withImagesOnly: true } : {}),
    };

    if (pack.kind === "externat") {
      payload.yearLabel = pack.yearLabel;
      if (lockedCollege) {
        payload.sittingFaculties = [lockedCollege];
      } else if (sittingFaculties.length > 0) {
        payload.sittingFaculties = sittingFaculties;
      }
    } else if (pack.kind === "residanat") {
      if (isProgramTab) {
        payload.yearLabels = EXTERNAT_YEAR_LABELS;
        payload.excludeCategories = EXCLUDED_RESIDANAT_EXTERNAT_MODULES;
        if (lockedCollege) {
          payload.sittingFaculties = [lockedCollege];
        } else if (sittingFaculties.length > 0) {
          payload.sittingFaculties = sittingFaculties;
        } else if (!expandedAllFaculties && pack.sittingFaculty) {
          payload.sittingFaculties = [pack.sittingFaculty];
        }
      } else {
        payload.yearLabel = "Résidanat";
        if (pack.facultyId) payload.facultyIds = [pack.facultyId];
        if (periods.length > 0) payload.periods = periods;
      }
    } else if (pack.kind === "annales") {
      payload.yearLabel = "Résidanat";
      payload.hasExamYear = true;
      if (pack.facultyId) payload.facultyIds = [pack.facultyId];
      if (periods.length > 0) payload.periods = periods;
    }

    launchAbortRef.current?.abort();
    const controller = new AbortController();
    launchAbortRef.current = controller;

    try {
      const { session } = await apiFetch<{ session: { id: string } }>("/sessions", {
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify(payload),
      });
      if (controller.signal.aborted) return;
      router.push(`/sessions/${session.id}`);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return;
      }
      if (err instanceof ApiError && err.code === "PACK_LOCKED") {
        setStartError(t("packs.lockedFreeDesc"));
        setQuotaKey((k) => k + 1);
      } else {
        setStartError(err instanceof ApiError ? err.message : t("qcmBuilder.startError"));
      }
      setStartingKey(null);
    }
  }

  // Pack-scoped custom session derived state (strictly bounded to pack.modules).
  const activeCustomModules = useMemo(() => {
    if (!pack) return [];
    const valid = new Set(pack.modules.map((m) => m.category));
    return customModules.filter((c) => valid.has(c));
  }, [pack, customModules]);

  const availableCustomCours = useMemo(() => {
    if (!pack || activeCustomModules.length === 0) return [];
    const picked = new Set(activeCustomModules);
    const out: { category: string; subcategory: string; total: number; progress: PackProgress }[] = [];
    for (const mod of pack.modules) {
      if (!picked.has(mod.category)) continue;
      for (const c of mod.cours) {
        out.push({ category: mod.category, subcategory: c.subcategory, total: c.total, progress: c.progress });
      }
    }
    return out;
  }, [pack, activeCustomModules]);

  const activeCustomCours = useMemo(() => {
    const valid = new Set(availableCustomCours.map((c) => c.subcategory));
    return customCours.filter((c) => valid.has(c));
  }, [availableCustomCours, customCours]);

  const filteredCustomModuleList = useMemo(() => {
    if (!pack) return [];
    const needle = customModuleSearch.trim().toLowerCase();
    if (!needle) return pack.modules;
    return pack.modules.filter((m) => m.category.toLowerCase().includes(needle));
  }, [pack, customModuleSearch]);

  const customTypeCountMap = useMemo(() => {
    if (!pack || activeCustomModules.length === 0) return typeCountMap;
    const picked = new Set(activeCustomModules);
    const map = new Map<string, number>();
    let hasPerModuleTypes = false;
    for (const mod of pack.modules) {
      if (!picked.has(mod.category)) continue;
      if (mod.byType && mod.byType.length > 0) {
        hasPerModuleTypes = true;
        for (const entry of mod.byType) {
          map.set(entry.type, (map.get(entry.type) ?? 0) + entry.count);
        }
      }
    }
    return hasPerModuleTypes ? map : typeCountMap;
  }, [pack, activeCustomModules, typeCountMap]);
  const hasCustomQroc = (customTypeCountMap.get("QROC") ?? 0) > 0;

  const customSelectionStats = useMemo(() => {
    if (!pack || activeCustomModules.length === 0) {
      return {
        total: 0,
        progress: { resolved: 0, correct: 0, incorrect: 0, unanswered: 0, accuracy: null } as PackProgress,
        eligibleCount: 0,
        launchCount: 0,
      };
    }
    let total = 0;
    let resolved = 0;
    let correct = 0;
    let incorrect = 0;
    let unanswered = 0;
    if (activeCustomCours.length > 0) {
      const pickedCours = new Set(activeCustomCours);
      for (const c of availableCustomCours) {
        if (!pickedCours.has(c.subcategory)) continue;
        total += c.total;
        resolved += c.progress.resolved;
        correct += c.progress.correct;
        incorrect += c.progress.incorrect;
        unanswered += c.progress.unanswered;
      }
    } else {
      const pickedMods = new Set(activeCustomModules);
      for (const m of pack.modules) {
        if (!pickedMods.has(m.category)) continue;
        total += m.total;
        resolved += m.progress.resolved;
        correct += m.progress.correct;
        incorrect += m.progress.incorrect;
        unanswered += m.progress.unanswered;
      }
    }
    const progress: PackProgress = {
      resolved,
      correct,
      incorrect,
      unanswered,
      accuracy: resolved > 0 ? Math.round((correct / resolved) * 100) : null,
    };
    const eligibleCount = eligibleCountFor(statusFilter, total, progress);
    const launchCount = Math.min(eligibleCount, sessionSize, MAX_SESSION_SIZE);
    return { total, progress, eligibleCount, launchCount };
  }, [pack, activeCustomModules, activeCustomCours, availableCustomCours, statusFilter, sessionSize]);

  const smartCountsQuery = useMemo(() => {
    if (!pack || isPackLocked || !canUseSmartFilters || (!onlyFavorites && !withImagesOnly)) {
      return null;
    }
    const params = new URLSearchParams();
    params.append("packKey", pack.packKey);
    const isProgramTab = pack.kind === "residanat" && resTab === "externat_program";
    if (pack.kind === "externat") {
      if (pack.yearLabel) params.append("yearLabel", pack.yearLabel);
      const facs = lockedCollege ? [lockedCollege] : sittingFaculties;
      for (const fac of facs) params.append("sittingFaculties", fac);
    } else if (pack.kind === "residanat") {
      if (isProgramTab) {
        const facs = lockedCollege
          ? [lockedCollege]
          : sittingFaculties.length > 0
            ? sittingFaculties
            : !expandedAllFaculties && pack.sittingFaculty
              ? [pack.sittingFaculty]
              : [];
        for (const fac of facs) params.append("sittingFaculties", fac);
      } else {
        params.append("yearLabel", "Résidanat");
        if (pack.facultyId) params.append("facultyIds", pack.facultyId);
        for (const period of periods) params.append("periods", period);
      }
    } else if (pack.kind === "annales") {
      params.append("yearLabel", "Résidanat");
      params.append("hasExamYear", "true");
      if (pack.facultyId) params.append("facultyIds", pack.facultyId);
      for (const period of periods) params.append("periods", period);
    }
    for (const type of questionTypes) params.append("types", type);
    if (examYears.length > 0) params.append("examYears", examYears.join(","));
    if (packView === "custom" && activeCustomModules.length > 0) {
      for (const cat of activeCustomModules) params.append("categories", cat);
      for (const sub of activeCustomCours) params.append("subcategories", sub);
    }
    if (statusFilter === "unanswered") params.append("onlyUnanswered", "true");
    if (statusFilter === "incorrect") params.append("onlyIncorrect", "true");
    if (onlyFavorites) params.append("onlyFavorites", "true");
    if (withImagesOnly) params.append("withImagesOnly", "true");
    return `/questions/counts?${params.toString()}`;
  }, [
    pack,
    isPackLocked,
    canUseSmartFilters,
    onlyFavorites,
    withImagesOnly,
    resTab,
    lockedCollege,
    sittingFaculties,
    expandedAllFaculties,
    periods,
    questionTypes,
    examYears,
    packView,
    activeCustomModules,
    activeCustomCours,
    statusFilter,
  ]);

  const smartCountsRes = useApiResource<QuestionCountsResponse>(smartCountsQuery);
  const usingSmartCounts = Boolean(smartCountsQuery);

  const computedExamTimeLimitSeconds: number | null =
    sessionMode !== "exam"
      ? null
      : examTimerChoice === "none"
        ? null
        : examTimerChoice === "auto"
          ? Math.max(1, (packView === "custom" ? customSelectionStats.launchCount : sessionSize) || sessionSize) *
            EXAM_SECONDS_PER_QUESTION
          : examTimerChoice * 60;

  const packPct =
    pack && pack.totalQuestions > 0
      ? Math.min(100, Math.round((pack.progress.resolved / pack.totalQuestions) * 100))
      : 0;
  const heroPoolCount = pack
    ? usingSmartCounts
      ? (smartCountsRes.data?.total ?? 0)
      : eligibleCountFor(statusFilter, pack.totalQuestions, pack.progress)
    : 0;
  const heroLaunchCount = Math.min(heroPoolCount, sessionSize, MAX_SESSION_SIZE);
  const canLaunchHero =
    !!pack &&
    !isPackLocked &&
    startingKey === null &&
    !(usingSmartCounts && smartCountsRes.isLoading) &&
    heroPoolCount > 0;

  const effectiveCustomPoolCount =
    activeCustomModules.length === 0
      ? 0
      : usingSmartCounts
        ? (smartCountsRes.data?.total ?? 0)
        : customSelectionStats.eligibleCount;
  const effectiveCustomLaunchCount = Math.min(effectiveCustomPoolCount, sessionSize, MAX_SESSION_SIZE);

  const activeSummaryPills = useMemo(() => {
    const pills: Array<{ key: string; label: string; onRemove: () => void }> = [];
    if (canUseSmartFilters && onlyFavorites) {
      pills.push({
        key: "smart:favorites",
        label: t("qcm.chipFavorites"),
        onRemove: () => setOnlyFavorites(false),
      });
    }
    if (canUseSmartFilters && withImagesOnly) {
      pills.push({
        key: "smart:images",
        label: t("qcm.chipWithImages"),
        onRemove: () => setWithImagesOnly(false),
      });
    }
    if (
      questionTypes.length !== 2 ||
      !questionTypes.includes("QCS") ||
      !questionTypes.includes("QCM")
    ) {
      pills.push({
        key: "types",
        label: questionTypes.join(" + "),
        onRemove: () => setQuestionTypes(["QCS", "QCM"]),
      });
    }
    if (canPickSittingFaculties) {
      for (const fac of sittingFaculties) {
        pills.push({
          key: `fac:${fac}`,
          label: fac === UNSPECIFIED_SITTING_FACULTY ? t("rb.facultyUnspecified") : fac,
          onRemove: () =>
            setSittingFaculties((prev) => {
              const next = prev.filter((item) => item !== fac);
              setExpandedAllFaculties(next.length === 0);
              return next;
            }),
        });
      }
    }
    for (const period of periods) {
      pills.push({
        key: `period:${period}`,
        label: period,
        onRemove: () => setPeriods((prev) => prev.filter((p) => p !== period)),
      });
    }
    for (const yr of examYears) {
      pills.push({
        key: `year:${yr}`,
        label: String(yr),
        onRemove: () => setExamYears((prev) => prev.filter((y) => y !== yr)),
      });
    }
    if (sessionMode === "exam") {
      pills.push({
        key: "mode:exam",
        label: t("qcm.launchModeExam"),
        onRemove: () => setSessionMode("practice"),
      });
    }
    return pills;
  }, [
    canUseSmartFilters,
    onlyFavorites,
    withImagesOnly,
    questionTypes,
    canPickSittingFaculties,
    sittingFaculties,
    periods,
    examYears,
    sessionMode,
    t,
  ]);

  function renderSessionSizePicker(poolCount: number) {
    const allTarget = poolCount > 0 ? Math.min(poolCount, MAX_SESSION_SIZE) : MAX_SESSION_SIZE;
    const isAllSelected = poolCount > 0 && sessionSize === allTarget;
    return (
      <fieldset className="border-t border-border pt-3">
        <legend className="mb-2 text-meta font-medium text-text-secondary">
          {t("packs.sessionSizeLabel")}
        </legend>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="no-scrollbar -mx-1 flex flex-nowrap items-center gap-2 overflow-x-auto px-1 pb-1">
            {SESSION_SIZE_PRESETS.map((preset) => (
              <div key={preset} className="shrink-0">
                <Pill
                  selected={sessionSize === preset}
                  onClick={() => setSessionSize(preset)}
                  disabled={startingKey !== null || isPackLocked}
                >
                  {preset.toLocaleString(numLocale)}
                </Pill>
              </div>
            ))}
            <div className="shrink-0">
              <Pill
                selected={isAllSelected}
                onClick={() => setSessionSize(allTarget)}
                disabled={startingKey !== null || isPackLocked || poolCount <= 0}
                title={allTarget.toLocaleString(numLocale)}
              >
                {t("packs.sessionSizeAll")}
                {poolCount > 0 ? ` (${allTarget.toLocaleString(numLocale)})` : ""}
              </Pill>
            </div>
          </div>

          <label className="flex shrink-0 items-center gap-2 text-caption text-text-secondary">
            <span className="sr-only">{t("packs.sessionSizeCustomLabel")}</span>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_SESSION_SIZE}
              value={sessionSize}
              disabled={startingKey !== null || isPackLocked}
              aria-label={t("packs.sessionSizeCustomAria")}
              onChange={(e) => {
                const raw = Number.parseInt(e.target.value, 10);
                if (!Number.isFinite(raw)) return;
                setSessionSize(Math.max(1, Math.min(raw, MAX_SESSION_SIZE)));
              }}
              className="min-h-touch-target w-24 rounded-input border border-border bg-surface-2 px-3 text-base font-semibold tabular-nums text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50"
            />
            <span className="text-caption text-text-tertiary">QCM</span>
          </label>
        </div>
      </fieldset>
    );
  }

  function renderModuleRow(
    item: { mod: PackModuleEntry; matchingCours: PackModuleEntry["cours"]; forceExpand: boolean },
    isResAccent: boolean
  ) {
    const { mod, matchingCours, forceExpand } = item;
    const expanded = forceExpand || expandedCategories.includes(mod.category);
    const modPct =
      mod.total > 0 ? Math.min(100, Math.round((mod.progress.resolved / mod.total) * 100)) : 0;
    const modPool = eligibleCountFor(statusFilter, mod.total, mod.progress);
    const modTargetKey = `mod:${mod.category}`;
    const modDone = mod.total > 0 && mod.progress.unanswered === 0;

    return (
      <li key={mod.category} className="rounded-card border border-border bg-surface-1 shadow-card">
        <div className="flex items-center justify-between gap-2 p-card-padding">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpandedCategories((prev) => toggle(prev, mod.category))}
            className="flex min-h-touch-target min-w-0 flex-1 items-start gap-2.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            <span className="mt-1 shrink-0 text-text-secondary" aria-hidden>
              <Icon name={expanded ? "chevronDown" : "chevronRight"} size={18} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="line-clamp-2 break-words font-display text-body font-semibold text-text-primary sm:truncate">
                  {mod.category}
                </span>
                {modDone ? (
                  <span className="rounded-pill bg-success/15 px-2 py-0.5 text-caption font-semibold text-success">
                    {t("packs.completedBadge")}
                  </span>
                ) : null}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-text-secondary tabular-nums">
                <span>
                  {t(mod.cours.length === 1 ? "packs.coursCountOne" : "packs.coursCountMany", {
                    count: mod.cours.length,
                  })}
                </span>
                <span aria-hidden>·</span>
                <span>
                  {t("packs.progressSolved", {
                    resolved: mod.progress.resolved.toLocaleString(numLocale),
                    total: mod.total.toLocaleString(numLocale),
                  })}
                </span>
                {mod.progress.accuracy !== null ? (
                  <>
                    <span aria-hidden>·</span>
                    <span className="text-accent-soft">{mod.progress.accuracy} %</span>
                  </>
                ) : null}
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-pill bg-surface-3" aria-hidden>
                <div
                  className={cx(
                    "h-full rounded-pill transition-all duration-300",
                    isResAccent ? "bg-accent-secondary" : "bg-accent-qcm"
                  )}
                  style={{ width: `${modPct}%` }}
                />
              </div>
            </div>
          </button>

          <Button
            type="button"
            size="sm"
            variant={modDone && statusFilter === "unanswered" ? "outline" : "primary"}
            disabled={isPackLocked || startingKey !== null || modPool <= 0}
            onClick={() =>
              launchPackSession({
                targetKey: modTargetKey,
                label: mod.category,
                categories: [mod.category],
                total: mod.total,
                progress: mod.progress,
              })
            }
            className="shrink-0 rounded-pill"
          >
            {isPackLocked ? "🔒 " : ""}
            {startingKey === modTargetKey ? t("packs.starting") : t("packs.startModule")}
          </Button>
        </div>

        {expanded ? (
          <ul className="flex flex-col divide-y divide-border border-t border-border bg-surface-2/40">
            {matchingCours.map((c) => {
              const cPct =
                c.total > 0 ? Math.min(100, Math.round((c.progress.resolved / c.total) * 100)) : 0;
              const cPool = eligibleCountFor(statusFilter, c.total, c.progress);
              const cTargetKey = `cours:${mod.category}||${c.subcategory}`;
              return (
                <li
                  key={c.subcategory}
                  className="flex items-center justify-between gap-2 px-card-padding py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 break-words text-meta font-medium text-text-primary sm:truncate">
                      {c.subcategory}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-caption text-text-secondary tabular-nums">
                      <span>
                        {c.progress.resolved.toLocaleString(numLocale)} / {c.total.toLocaleString(numLocale)}
                      </span>
                      {c.progress.accuracy !== null ? (
                        <>
                          <span aria-hidden>·</span>
                          <span className="text-accent-soft">{c.progress.accuracy} %</span>
                        </>
                      ) : null}
                    </div>
                    <div className="mt-1.5 h-1 max-w-xs overflow-hidden rounded-pill bg-surface-3" aria-hidden>
                      <div
                        className={cx(
                          "h-full rounded-pill",
                          isResAccent ? "bg-accent-secondary" : "bg-accent-qcm"
                        )}
                        style={{ width: `${cPct}%` }}
                      />
                    </div>
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isPackLocked || startingKey !== null || cPool <= 0}
                    onClick={() =>
                      launchPackSession({
                        targetKey: cTargetKey,
                        label: mod.category,
                        categories: [mod.category],
                        subcategory: c.subcategory,
                        total: c.total,
                        progress: c.progress,
                      })
                    }
                    className="shrink-0 rounded-pill"
                  >
                    {isPackLocked ? "🔒 " : ""}
                    {startingKey === cTargetKey ? t("packs.starting") : t("packs.startCours")}
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </li>
    );
  }

  let body: ReactNode = null;
  if (packRes.isLoading && !pack) {
    body = (
      <div className={cx(embedded ? "mt-2" : "mt-section-gap", "flex flex-col gap-3")} aria-busy="true">
        <LoadingSkeleton className="h-44 w-full rounded-card-lg" />
        <LoadingSkeleton className="h-24 w-full rounded-card" />
        <LoadingSkeleton className="h-24 w-full rounded-card" />
      </div>
    );
  } else if (packRes.error) {
    body = (
      <ErrorState className={embedded ? "mt-2" : "mt-section-gap"} message={packRes.error} onRetry={packRes.refetch} />
    );
  } else if (pack && isPackLocked) {
        // Direct-URL read-only syllabus preview for locked Premium packs:
        // shows modules, courses, and counts to boost conversions without ever
        // exposing questions, stems, options, answers, or session launchers.
          const fmt = (n: number) => new Intl.NumberFormat(localeFor(lang)).format(n);
          const startingPriceDzd =
            pack.pricing?.startingPriceDzd ?? (pack.kind === "residanat" ? 700 : 500);
          const isAnnalesPack =
            pack.packKey.startsWith("annales-") || packKey.startsWith("annales-");
          const sortedExamYears = [...pack.byExamYear].sort((a, b) => b.examYear - a.examYear);
          const minExamYear =
            sortedExamYears.length > 0 ? sortedExamYears[sortedExamYears.length - 1].examYear : null;
          const maxExamYear = sortedExamYears.length > 0 ? sortedExamYears[0].examYear : null;
          const visibleTypeChips = pack.byType.filter((entry) => entry.count > 0);
          const previewFiltered = filterModuleList(pack.modules, previewSearch);
          const isPreviewSearching = previewSearch.trim().length > 0;
          const defaultExpandedCategories = pack.modules.slice(0, 2).map((m) => m.category);
          const activePreviewExpanded = previewExpanded ?? defaultExpandedCategories;
          const totalPreviewCours = pack.modules.reduce((acc, m) => acc + m.cours.length, 0);

          const includedFeatures: Array<{
            icon: "library" | "progress" | "revision" | "simulations";
            label: string;
          }> = [
            { icon: "library", label: t("packs.previewFeatureExplanations") },
            { icon: "progress", label: t("packs.previewFeatureTracking") },
            { icon: "revision", label: t("packs.previewFeatureSrs") },
            { icon: "simulations", label: t("packs.previewFeatureExam") },
          ];

          body = (
            <div
              data-pack-syllabus-preview
              className={cx(
                embedded ? "mt-2 gap-4" : "mt-section-gap gap-5",
                "flex flex-col overflow-x-clip pb-20 sm:pb-8"
              )}
            >
              {/* a) Compact Top Unlock Banner */}
              <Card
                data-pack-lock-banner
                className="flex flex-col gap-4 border-accent-qcm/40 bg-surface-1"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-pill border border-accent-qcm/40 bg-accent-qcm/15 px-3 py-1 text-caption font-semibold text-accent-soft">
                      <svg
                        viewBox="0 0 24 24"
                        width={13}
                        height={13}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden
                        focusable="false"
                        className="shrink-0"
                      >
                        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                      </svg>
                      <span>{t("packs.lockedPackTitle")}</span>
                    </span>
                    <span className="inline-flex rounded-pill border border-border bg-surface-2 px-2.5 py-1 text-caption font-medium text-text-secondary">
                      {t("packs.previewBadge")}
                    </span>
                  </div>

                  <h2 className="mt-3 break-words font-display text-h2 font-semibold text-text-primary">
                    {packTitle}
                  </h2>

                  <div className="mt-2.5 flex flex-wrap items-center gap-2 text-caption tabular-nums">
                    <span className="rounded-pill bg-surface-2 px-2.5 py-1 font-semibold text-text-primary">
                      {t("packs.totalQcm", { count: pack.totalQuestions.toLocaleString(numLocale) })}
                    </span>
                    <span className="rounded-pill border border-border bg-surface-2/60 px-2.5 py-1 font-medium text-text-secondary">
                      {t(
                        pack.kind === "residanat" || pack.kind === "annales"
                          ? "packs.specialtiesCount"
                          : "packs.modulesCount",
                        { count: pack.modules.length.toLocaleString(numLocale) }
                      )}
                    </span>
                    {minExamYear !== null && maxExamYear !== null ? (
                      <span className="rounded-pill border border-border bg-surface-2/60 px-2.5 py-1 font-medium text-text-secondary">
                        {minExamYear === maxExamYear
                          ? t("packs.yearsSingle", { year: minExamYear })
                          : t("packs.yearsRange", { min: minExamYear, max: maxExamYear })}
                      </span>
                    ) : null}
                    {visibleTypeChips.map((entry) => (
                      <span
                        key={entry.type}
                        className="rounded-pill border border-border bg-surface-2/40 px-2.5 py-1 font-medium text-text-secondary"
                      >
                        {entry.type} · {entry.count.toLocaleString(numLocale)}
                      </span>
                    ))}
                  </div>

                  <p className="mt-3 text-meta text-text-secondary">
                    {packAccessLabel
                      ? t("packs.lockedOtherSubDesc", { scope: packAccessLabel })
                      : t("packs.lockedFreeDesc")}
                  </p>
                </div>

                <div className="flex flex-col gap-3 rounded-card border border-border bg-surface-2/70 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-display text-h3 font-bold text-text-primary tabular-nums">
                      {t("packs.fromPricePerMonth", { price: fmt(startingPriceDzd) })}
                    </p>
                    {pack.pricing?.durations ? (
                      <p className="mt-1 text-caption text-text-secondary tabular-nums">
                        1 mois : {fmt(pack.pricing.durations["1m"].finalDzd)} DA · 3 mois :{" "}
                        {fmt(pack.pricing.durations["3m"].finalDzd)} DA · 1 an :{" "}
                        {fmt(pack.pricing.durations["1y"].finalDzd)} DA
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={upgradeHref}
                      data-pack-detail-buy-cta
                      className="inline-flex min-h-touch-target w-full shrink-0 items-center justify-center rounded-pill bg-accent-qcm px-5 text-meta font-semibold text-on-accent transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:w-auto"
                    >
                      {t("packs.buyPack")}
                    </Link>
                    <Link
                      href="/qcm"
                      className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-pill border border-border bg-surface-1 px-4 text-meta font-semibold text-text-primary transition hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      {t("packs.backToPacks")}
                    </Link>
                    {!isAnnalesPack ? (
                      <Link
                        href="/qcm/packs/annales-national"
                        className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-pill border border-border bg-surface-1 px-4 text-meta font-semibold text-text-secondary transition hover:bg-surface-3 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                      >
                        {t("rb.tryFreeAnnalesCta")}
                      </Link>
                    ) : null}
                  </div>
                </div>
              </Card>

              {/* b) Value Strip ("Ce qui est inclus") */}
              <section aria-label={t("packs.previewIncludedTitle")} className="flex flex-col gap-2.5">
                <h3 className="text-caption font-semibold uppercase tracking-wide text-text-tertiary">
                  {t("packs.previewIncludedTitle")}
                </h3>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  {includedFeatures.map((feat) => (
                    <div
                      key={feat.label}
                      className="flex min-w-0 items-center gap-3 rounded-card border border-border bg-surface-1 px-3.5 py-3 shadow-card"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-input bg-surface-2 text-accent-soft">
                        <Icon name={feat.icon} size={16} />
                      </span>
                      <span className="min-w-0 break-words text-meta font-medium text-text-primary">
                        {feat.label}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              {/* c) Exam Years Strip */}
              {sortedExamYears.length > 0 ? (
                <section aria-label={t("packs.previewExamYearsTitle")} className="flex flex-col gap-2">
                  <h3 className="text-caption font-semibold uppercase tracking-wide text-text-tertiary">
                    {t("packs.previewExamYearsTitle")}
                  </h3>
                  <div className="no-scrollbar -mx-1 flex flex-nowrap items-center gap-2 overflow-x-auto px-1 pb-1">
                    {sortedExamYears.map((entry) => (
                      <span
                        key={entry.examYear}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-pill border border-border bg-surface-2 px-3 py-1.5 text-caption font-semibold tabular-nums text-text-primary"
                      >
                        <span>{entry.examYear}</span>
                        <span className="text-text-secondary">
                          ({entry.count.toLocaleString(numLocale)})
                        </span>
                      </span>
                    ))}
                  </div>
                </section>
              ) : null}

              {/* d) Searchable, Expandable Read-Only Module & Course Explorer */}
              <section
                aria-label={t("packs.previewSyllabusTitle")}
                className="flex flex-col gap-3"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-display text-h3 font-semibold text-text-primary">
                    {t("packs.previewSyllabusTitle")}
                  </h3>
                  <span className="text-caption tabular-nums text-text-secondary">
                    {t(
                      pack.kind === "residanat" || pack.kind === "annales"
                        ? "packs.specialtiesCount"
                        : "packs.modulesCount",
                      { count: pack.modules.length.toLocaleString(numLocale) }
                    )}
                    {totalPreviewCours > 0 ? (
                      <>
                        {" · "}
                        {t(
                          totalPreviewCours === 1 ? "packs.coursCountOne" : "packs.coursCountMany",
                          { count: totalPreviewCours.toLocaleString(numLocale) }
                        )}
                      </>
                    ) : null}
                  </span>
                </div>

                {/* Live search input (text-[16px] prevents iOS Safari zoom) */}
                <div className="relative">
                  <label htmlFor="locked-pack-syllabus-search" className="sr-only">
                    {t("packs.previewSearchLabel")}
                  </label>
                  <span
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0 start-3.5 flex items-center text-text-tertiary"
                  >
                    <Icon name="search" size={16} />
                  </span>
                  <input
                    id="locked-pack-syllabus-search"
                    type="search"
                    value={previewSearch}
                    onChange={(e) => setPreviewSearch(e.target.value)}
                    placeholder={t("packs.previewSearchPlaceholder")}
                    className="min-h-touch-target w-full rounded-input border border-border bg-surface-2 ps-10 pe-10 text-[16px] text-text-primary placeholder:text-text-tertiary transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  />
                  {isPreviewSearching ? (
                    <button
                      type="button"
                      onClick={() => setPreviewSearch("")}
                      aria-label={t("packs.previewClearSearch")}
                      className="absolute inset-y-0 end-2 flex min-w-touch-target items-center justify-center text-text-tertiary transition hover:text-text-primary"
                    >
                      <Icon name="close" size={16} />
                    </button>
                  ) : null}
                </div>

                {previewFiltered.length === 0 ? (
                  <Card className="flex flex-col items-start gap-3 bg-surface-1">
                    <p className="text-meta text-text-secondary">
                      {isPreviewSearching
                        ? t("packs.previewSearchEmpty")
                        : t("packs.emptyModules")}
                    </p>
                    {isPreviewSearching ? (
                      <button
                        type="button"
                        onClick={() => setPreviewSearch("")}
                        className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border bg-surface-2 px-4 text-meta font-semibold text-text-primary transition hover:bg-surface-3"
                      >
                        {t("packs.previewClearSearch")}
                      </button>
                    ) : null}
                  </Card>
                ) : (
                  <ul className="flex flex-col gap-2.5">
                    {previewFiltered.map(({ mod, matchingCours, forceExpand }) => {
                      const expanded =
                        isPreviewSearching ||
                        forceExpand ||
                        activePreviewExpanded.includes(mod.category);

                      return (
                        <li
                          key={mod.category}
                          className="overflow-hidden rounded-card border border-border bg-surface-1 shadow-card"
                        >
                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() =>
                              setPreviewExpanded((prev) =>
                                toggle(prev ?? defaultExpandedCategories, mod.category)
                              )
                            }
                            className="flex min-h-touch-target w-full items-center justify-between gap-3 px-4 py-3 text-start transition hover:bg-surface-2/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                          >
                            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                              <span className="mt-0.5 shrink-0 text-text-secondary" aria-hidden>
                                <Icon name={expanded ? "chevronDown" : "chevronRight"} size={18} />
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="break-words font-display text-body font-semibold text-text-primary">
                                  {mod.category}
                                </p>
                                <p className="mt-0.5 text-caption tabular-nums text-text-secondary">
                                  {t(
                                    mod.cours.length === 1
                                      ? "packs.coursCountOne"
                                      : "packs.coursCountMany",
                                    { count: mod.cours.length.toLocaleString(numLocale) }
                                  )}
                                </p>
                              </div>
                            </div>
                            <span className="shrink-0 rounded-pill bg-surface-2 px-2.5 py-1 text-caption font-semibold tabular-nums text-text-primary">
                              {t("packs.totalQcm", { count: mod.total.toLocaleString(numLocale) })}
                            </span>
                          </button>

                          {expanded ? (
                            <div className="border-t border-border bg-surface-2/35">
                              {matchingCours.length > 0 ? (
                                <ul className="divide-y divide-border">
                                  {matchingCours.map((c) => (
                                    <li key={c.subcategory}>
                                      <Link
                                        href={upgradeHref}
                                        className="flex min-h-touch-target items-center justify-between gap-3 px-4 py-2.5 transition hover:bg-surface-2/80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                                      >
                                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                          <svg
                                            viewBox="0 0 24 24"
                                            width={14}
                                            height={14}
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth={2}
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                            aria-hidden
                                            focusable="false"
                                            className="shrink-0 text-text-tertiary"
                                          >
                                            <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                                            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                                          </svg>
                                          <span className="min-w-0 break-words text-meta font-medium text-text-primary">
                                            {c.subcategory}
                                          </span>
                                        </div>
                                        <span className="shrink-0 rounded-pill border border-border bg-surface-1 px-2.5 py-0.5 text-caption font-semibold tabular-nums text-text-secondary">
                                          {t("packs.totalQcm", {
                                            count: c.total.toLocaleString(numLocale),
                                          })}
                                        </span>
                                      </Link>
                                    </li>
                                  ))}
                                </ul>
                              ) : null}

                              <div className="flex items-center justify-end border-t border-border/70 bg-surface-1/60 px-4 py-2">
                                <Link
                                  href={upgradeHref}
                                  className="inline-flex min-h-touch-target items-center gap-1.5 text-caption font-semibold text-accent-soft transition hover:underline"
                                >
                                  <span>{t("packs.unlockToPractice")}</span>
                                  <Icon name="arrowRight" size={14} />
                                </Link>
                              </div>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* Bottom conversion bar */}
              <Card className="flex flex-col gap-3 border-accent-qcm/35 bg-surface-1 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-meta text-text-secondary">{t("packs.previewFooterHint")}</p>
                <Link
                  href={upgradeHref}
                  className="inline-flex min-h-touch-target w-full shrink-0 items-center justify-center rounded-pill bg-accent-qcm px-5 text-meta font-semibold text-on-accent transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:w-auto"
                >
                  {t("packs.unlockToPractice")}
                </Link>
              </Card>
            </div>
          );
  } else if (pack) {
        body = (
        <>
          {/* SUPER RÉSIDANAT 2-TAB SWITCHER */}
          {isResidanatPack ? (
            <div
              role="tablist"
              aria-label={t("packs.resTabAria")}
              className={cx(
                embedded ? "mt-2" : "mt-section-gap",
                "grid grid-cols-1 gap-1 rounded-card border border-border bg-surface-2 p-1 sm:grid-cols-2 sm:rounded-pill"
              )}
            >
              {(["annales", "externat_program"] as const).map((tabKey) => {
                const active = resTab === tabKey;
                return (
                  <button
                    key={tabKey}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setResTab(tabKey);
                      setPeriods([]);
                      setExamYears([]);
                      setCustomModules([]);
                      setCustomCours([]);
                      setExpandedAllFaculties(false);
                      if (tabKey === "externat_program") {
                        if (lockedCollege) {
                          setSittingFaculties([lockedCollege]);
                        } else if (myFaculty && packKey !== "residanat-national") {
                          setSittingFaculties([myFaculty.sittingFaculty]);
                        } else {
                          setSittingFaculties([]);
                        }
                      } else {
                        setSittingFaculties([]);
                      }
                    }}
                    className={cx(
                      "min-h-touch-target truncate rounded-pill px-4 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                      active
                        ? "bg-accent-qcm text-on-accent shadow-glow-qcm"
                        : "text-text-secondary hover:text-text-primary"
                    )}
                  >
                    {t(tabKey === "annales" ? "packs.resTabAnnales" : "packs.resTabProgram")}
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* FACULTY SCOPE: Static locked badge on unlocked Premium packs */}
          {lockedCollege ? (
            <div
              data-locked-college-badge
              className="mt-2.5 inline-flex min-h-touch-target items-center gap-2 rounded-pill border border-accent-qcm/40 bg-accent-qcm/10 px-3.5 text-meta font-semibold text-accent-soft"
            >
              <span>{t("packs.includedFacultyBadge", { faculty: lockedCollege })}</span>
            </div>
          ) : null}

          <div className={cx(embedded ? "mt-2.5 flex flex-col gap-3" : "mt-4 flex flex-col gap-4", "pb-24 sm:pb-6")}>
              {/* PACK WORKSPACE VIEW SWITCHER: Modules & Cours | Session personnalisée */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label={t("packs.viewModeAria")}
                  className="grid w-full max-w-md grid-cols-2 gap-1 rounded-pill border border-border bg-surface-2 p-1"
                >
                  {(["modules", "custom"] as const).map((viewKey) => {
                    const active = packView === viewKey;
                    return (
                      <button
                        key={viewKey}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          setPackView(viewKey);
                          setStartError(null);
                        }}
                        className={cx(
                          "min-h-touch-target truncate rounded-pill border px-2.5 text-caption font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:px-4 sm:text-meta",
                          active
                            ? "border-border-strong bg-surface-1 text-text-primary shadow-sm"
                            : "border-transparent text-text-secondary hover:text-text-primary"
                        )}
                      >
                        {t(viewKey === "modules" ? "packs.viewModules" : "packs.viewCustomSession")}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 1-TAP SMART STUDY CHIPS + COMPACT FILTERS TRIGGER */}
              <section
                aria-label={t("qcm.smartChipsAria")}
                className="flex flex-col gap-2.5 rounded-card border border-border bg-surface-1 p-3 shadow-card"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="group"
                    aria-label={t("qcm.smartChipsAria")}
                    className="no-scrollbar -mx-1 flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto px-1 py-0.5 sm:flex-wrap sm:overflow-visible"
                  >
                    {/* Jamais vues */}
                    <button
                      type="button"
                      aria-pressed={statusFilter === "unanswered"}
                      disabled={startingKey !== null || !canUseSmartFilters}
                      onClick={() => {
                        if (!canUseSmartFilters) return;
                        setStatusFilter((prev) => (prev === "unanswered" ? "all" : "unanswered"));
                      }}
                      className={cx(
                        "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border px-3 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
                        statusFilter === "unanswered"
                          ? "border-accent-qcm bg-accent-qcm text-on-accent"
                          : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                      )}
                    >
                      {!canUseSmartFilters ? <span aria-hidden>🔒</span> : null}
                      <span>{t("qcm.chipUnanswered")}</span>
                      <span
                        className={cx(
                          "rounded-pill px-1.5 py-0.5 text-caption font-semibold tabular-nums",
                          statusFilter === "unanswered"
                            ? "bg-on-accent/20 text-on-accent"
                            : "bg-surface-3 text-text-secondary"
                        )}
                      >
                        {(packView === "custom" && activeCustomModules.length > 0
                          ? customSelectionStats.progress.unanswered
                          : pack.progress.unanswered
                        ).toLocaleString(numLocale)}
                      </span>
                    </button>

                    {/* Mes erreurs */}
                    <button
                      type="button"
                      aria-pressed={statusFilter === "incorrect"}
                      disabled={startingKey !== null || !canUseSmartFilters}
                      onClick={() => {
                        if (!canUseSmartFilters) return;
                        setStatusFilter((prev) => (prev === "incorrect" ? "all" : "incorrect"));
                      }}
                      className={cx(
                        "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border px-3 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
                        statusFilter === "incorrect"
                          ? "border-accent-qcm bg-accent-qcm text-on-accent"
                          : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                      )}
                    >
                      {!canUseSmartFilters ? <span aria-hidden>🔒</span> : null}
                      <span>{t("qcm.chipIncorrect")}</span>
                      <span
                        className={cx(
                          "rounded-pill px-1.5 py-0.5 text-caption font-semibold tabular-nums",
                          statusFilter === "incorrect"
                            ? "bg-on-accent/20 text-on-accent"
                            : "bg-surface-3 text-text-secondary"
                        )}
                      >
                        {(packView === "custom" && activeCustomModules.length > 0
                          ? customSelectionStats.progress.incorrect
                          : pack.progress.incorrect
                        ).toLocaleString(numLocale)}
                      </span>
                    </button>

                    {/* Favoris */}
                    <button
                      type="button"
                      aria-pressed={onlyFavorites}
                      disabled={startingKey !== null || !canUseSmartFilters}
                      onClick={() => {
                        if (!canUseSmartFilters) return;
                        setOnlyFavorites((prev) => !prev);
                      }}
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

                    {/* Avec images */}
                    <button
                      type="button"
                      aria-pressed={withImagesOnly}
                      disabled={startingKey !== null || !canUseSmartFilters}
                      onClick={() => {
                        if (!canUseSmartFilters) return;
                        setWithImagesOnly((prev) => !prev);
                      }}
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

                    {/* QROC 1-tap toggle */}
                    {(packView === "custom" ? hasCustomQroc : hasQroc) ? (
                      <button
                        type="button"
                        aria-pressed={questionTypes.includes("QROC")}
                        disabled={startingKey !== null}
                        onClick={() => {
                          setQuestionTypes((prev) => {
                            if (prev.includes("QROC")) {
                              const without = prev.filter((x) => x !== "QROC");
                              return without.length > 0 ? without : prev;
                            }
                            return [...prev, "QROC"];
                          });
                        }}
                        className={cx(
                          "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border px-3 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
                          questionTypes.includes("QROC")
                            ? "border-accent-qcm bg-accent-qcm text-on-accent"
                            : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                        )}
                      >
                        <span>{t("qcm.chipQroc")}</span>
                        <span
                          className={cx(
                            "rounded-pill px-1.5 py-0.5 text-caption font-semibold tabular-nums",
                            questionTypes.includes("QROC")
                              ? "bg-on-accent/20 text-on-accent"
                              : "bg-surface-3 text-text-secondary"
                          )}
                        >
                          {((packView === "custom" ? customTypeCountMap : typeCountMap).get("QROC") ?? 0).toLocaleString(numLocale)}
                        </span>
                      </button>
                    ) : null}
                  </div>

                  {/* Compact Collapsible Filters Drawer Toggle */}
                  <button
                    type="button"
                    aria-expanded={filtersOpen}
                    onClick={() => setFiltersOpen((prev) => !prev)}
                    className={cx(
                      "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 rounded-pill border px-3.5 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                      filtersOpen || activeExtraFiltersCount > 0
                        ? "border-accent-qcm/60 bg-accent-qcm/10 text-accent-soft"
                        : "border-border bg-surface-2 text-text-secondary hover:bg-surface-3 hover:text-text-primary"
                    )}
                  >
                    <Icon name="settings" size={16} />
                    <span>
                      {t("qcm.filtersButton")}
                      {activeExtraFiltersCount > 0 ? ` · ${activeExtraFiltersCount}` : ""}
                    </span>
                  </button>
                </div>

                {!canUseSmartFilters ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-border bg-surface-2 px-3 py-2 text-caption text-text-secondary">
                    <span>🔒 {t("packs.smartFiltersLocked")}</span>
                    <Link href="/offres" className="font-semibold text-accent-soft hover:underline">
                      {t("packs.upgradeCta")}
                    </Link>
                  </div>
                ) : null}

                {/* Removable Active Filter Summary Pills */}
                {activeSummaryPills.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2">
                    {activeSummaryPills.map((pill) => (
                      <button
                        key={pill.key}
                        type="button"
                        disabled={startingKey !== null}
                        onClick={pill.onRemove}
                        aria-label={t("rb.removeFilterAria", { label: pill.label })}
                        className="inline-flex min-h-[34px] max-w-[14rem] items-center gap-1.5 rounded-pill border border-accent-qcm/40 bg-accent-qcm/10 px-2.5 py-1 text-caption font-semibold text-accent-soft transition hover:bg-accent-qcm/20"
                      >
                        <span className="truncate">{pill.label}</span>
                        <span aria-hidden>×</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={startingKey !== null}
                      onClick={resetAllFilters}
                      className="ml-auto text-caption font-semibold text-text-secondary underline underline-offset-2 transition hover:text-text-primary"
                    >
                      {t("qcm.filtersReset")}
                    </button>
                  </div>
                ) : null}
              </section>

              {/* COLLAPSIBLE FILTER DRAWER (Mobile Bottom Sheet / Desktop Collapsible Card) */}
              {filtersOpen ? (
                <div
                  className="fixed inset-0 z-50 flex items-end bg-black/50 sm:static sm:inset-auto sm:z-auto sm:block sm:bg-transparent"
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setFiltersOpen(false);
                  }}
                >
                  <div
                    role="region"
                    aria-label={t("qcm.filtersDrawerTitle")}
                    className="flex max-h-[85vh] w-full flex-col gap-4 overflow-y-auto rounded-t-card-lg border-t border-border-strong bg-surface-1 p-card-padding shadow-card sm:max-h-none sm:overflow-visible sm:rounded-card sm:border"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
                      <h2 className="font-display text-h3 font-semibold text-text-primary">
                        {t("qcm.filtersDrawerTitle")}
                      </h2>
                      <button
                        type="button"
                        aria-label={t("qcm.filtersClose")}
                        onClick={() => setFiltersOpen(false)}
                        className="inline-flex min-h-touch-target min-w-touch-target items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                      >
                        <Icon name="close" size={18} />
                      </button>
                    </div>

                    {/* Question Types */}
                    <fieldset>
                      <legend className="mb-2 text-meta font-medium text-text-secondary">
                        {t("packs.customTypesLabel")}
                      </legend>
                      <div className="flex flex-wrap gap-2">
                        {TYPE_OPTIONS.filter(
                          (opt) => opt.value !== "QROC" || (packView === "custom" ? hasCustomQroc : hasQroc)
                        ).map((opt) => (
                          <Pill
                            key={opt.value}
                            selected={questionTypes.includes(opt.value)}
                            title={t(opt.labelKey)}
                            count={(packView === "custom" ? customTypeCountMap : typeCountMap).get(opt.value) ?? 0}
                            onClick={() => {
                              const next = toggle(questionTypes, opt.value);
                              if (next.length > 0) setQuestionTypes(next);
                            }}
                            disabled={startingKey !== null}
                          >
                            {opt.value}
                          </Pill>
                        ))}
                      </div>
                    </fieldset>

                    {/* Sitting Faculty (when national multi-faculty pack or locked badge) */}
                    {lockedCollege &&
                    (pack.kind === "externat" ||
                      (pack.kind === "residanat" && resTab === "externat_program")) ? (
                      <div className="flex flex-col gap-1.5 border-t border-border pt-3">
                        <span className="text-meta font-medium text-text-secondary">
                          {t("rb.sittingFacultyLabel")}
                        </span>
                        <span
                          data-filter-locked-college
                          className="inline-flex w-fit items-center gap-1.5 rounded-pill border border-accent-qcm/40 bg-accent-qcm/10 px-3 py-1.5 text-meta font-semibold text-accent-soft"
                        >
                          {t("packs.includedFacultyBadge", { faculty: lockedCollege })}
                        </span>
                      </div>
                    ) : canPickSittingFaculties ? (
                      <fieldset className="border-t border-border pt-3">
                        <legend className="mb-2 text-meta font-medium text-text-secondary">
                          {t("rb.sittingFacultyLabel")}
                        </legend>
                        <div className="flex flex-wrap gap-2">
                          <Pill
                            selected={
                              sittingFaculties.length === 0 &&
                              (!isFacultyResidanatPack || resTab !== "externat_program" || expandedAllFaculties)
                            }
                            onClick={() => {
                              setExpandedAllFaculties(true);
                              setSittingFaculties([]);
                            }}
                            disabled={startingKey !== null}
                          >
                            {t("rb.allFaculties")}
                          </Pill>
                          {pack.bySittingFaculty.map((entry) => (
                            <Pill
                              key={entry.faculty}
                              selected={
                                sittingFaculties.includes(entry.faculty) ||
                                (sittingFaculties.length === 0 &&
                                  isFacultyResidanatPack &&
                                  resTab === "externat_program" &&
                                  !expandedAllFaculties &&
                                  pack.sittingFaculty === entry.faculty)
                              }
                              count={entry.count}
                              onClick={() => {
                                const baseList =
                                  sittingFaculties.length === 0 &&
                                  isFacultyResidanatPack &&
                                  resTab === "externat_program" &&
                                  !expandedAllFaculties &&
                                  pack.sittingFaculty
                                    ? [pack.sittingFaculty]
                                    : sittingFaculties;
                                const next = toggle(baseList, entry.faculty);
                                setSittingFaculties(next);
                                setExpandedAllFaculties(next.length === 0);
                              }}
                              disabled={startingKey !== null}
                            >
                              {entry.faculty === UNSPECIFIED_SITTING_FACULTY
                                ? t("rb.facultyUnspecified")
                                : entry.faculty}
                            </Pill>
                          ))}
                        </div>
                      </fieldset>
                    ) : null}

                    {/* Periods / Épreuves */}
                    {pack.byPeriod.length > 0 ? (
                      <fieldset className="border-t border-border pt-3">
                        <legend className="mb-2 text-meta font-medium text-text-secondary">
                          {t("rb.stepPaper")}
                        </legend>
                        <div className="flex flex-wrap gap-2">
                          <Pill
                            selected={periods.length === 0}
                            onClick={() => setPeriods([])}
                            disabled={startingKey !== null}
                          >
                            {t("rb.allPaper")}
                          </Pill>
                          {pack.byPeriod.map((entry) => (
                            <Pill
                              key={entry.period}
                              selected={periods.includes(entry.period)}
                              count={entry.count}
                              onClick={() => setPeriods(toggle(periods, entry.period))}
                              disabled={startingKey !== null}
                            >
                              {entry.period}
                            </Pill>
                          ))}
                        </div>
                      </fieldset>
                    ) : null}

                    {/* Exam Years */}
                    {pack.byExamYear.length > 0 ? (
                      <fieldset className="border-t border-border pt-3">
                        <legend className="mb-2 text-meta font-medium text-text-secondary">
                          {t("rb.examYearLabel")}
                        </legend>
                        <div className="flex flex-wrap gap-2">
                          <Pill
                            selected={examYears.length === 0}
                            onClick={() => setExamYears([])}
                            disabled={startingKey !== null}
                          >
                            {t("rb.allYears")}
                          </Pill>
                          {pack.byExamYear.map((entry) => (
                            <Pill
                              key={entry.examYear}
                              selected={examYears.includes(entry.examYear)}
                              count={entry.count}
                              onClick={() => setExamYears(toggle(examYears, entry.examYear))}
                              disabled={startingKey !== null}
                            >
                              {entry.examYear}
                            </Pill>
                          ))}
                        </div>
                      </fieldset>
                    ) : null}

                    {/* Session Mode (Practice / Exam) + Exam Timer */}
                    <fieldset className="border-t border-border pt-3">
                      <legend className="mb-2 text-meta font-medium text-text-secondary">
                        {t("packs.customModeTitle")}
                      </legend>
                      <div
                        role="radiogroup"
                        aria-label={t("packs.customModeTitle")}
                        className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                      >
                        <button
                          type="button"
                          role="radio"
                          aria-checked={sessionMode === "practice"}
                          data-custom-mode="practice"
                          onClick={() => setSessionMode("practice")}
                          className={cx(
                            "flex flex-col items-start gap-1 rounded-card border p-3 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                            sessionMode === "practice"
                              ? "border-accent-qcm bg-accent-qcm/10"
                              : "border-border bg-surface-2 hover:bg-surface-3"
                          )}
                        >
                          <span className="font-display text-body font-semibold text-text-primary">
                            {t("packs.modePractice")}
                          </span>
                          <span className="text-caption text-text-secondary">
                            {t("packs.modePracticeDesc")}
                          </span>
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={sessionMode === "exam"}
                          data-custom-mode="exam"
                          onClick={() => setSessionMode("exam")}
                          className={cx(
                            "flex flex-col items-start gap-1 rounded-card border p-3 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                            sessionMode === "exam"
                              ? "border-accent-secondary bg-accent-secondary/10"
                              : "border-border bg-surface-2 hover:bg-surface-3"
                          )}
                        >
                          <span className="font-display text-body font-semibold text-text-primary">
                            {t("packs.modeExam")}
                          </span>
                          <span className="text-caption text-text-secondary">
                            {t("packs.modeExamDesc")}
                          </span>
                        </button>
                      </div>

                      {sessionMode === "exam" ? (
                        <div className="mt-3">
                          <p className="mb-2 text-meta font-medium text-text-secondary">
                            {t("packs.examTimerLabel")}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {EXAM_TIMER_PRESETS.map((preset) => (
                              <Pill
                                key={String(preset)}
                                selected={examTimerChoice === preset}
                                onClick={() => setExamTimerChoice(preset)}
                                disabled={startingKey !== null}
                              >
                                {preset === "auto"
                                  ? t("packs.examTimerAuto", {
                                      mins: Math.max(
                                        1,
                                        Math.round(
                                          (((packView === "custom" ? effectiveCustomLaunchCount : heroLaunchCount) ||
                                            sessionSize) *
                                            EXAM_SECONDS_PER_QUESTION) /
                                            60
                                        )
                                      ),
                                    })
                                  : preset === "none"
                                    ? t("packs.examTimerNone")
                                    : `${preset} min`}
                              </Pill>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </fieldset>

                    {/* Session Size */}
                    {renderSessionSizePicker(packView === "custom" ? effectiveCustomPoolCount : heroPoolCount)}

                    {/* Drawer Footer Actions */}
                    <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={resetAllFilters}
                        disabled={startingKey !== null}
                      >
                        {t("qcm.filtersReset")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => setFiltersOpen(false)}
                        className="rounded-pill px-5"
                      >
                        {t("qcm.filtersApply")}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}

              {packView === "custom" ? (
                isCustomTabLocked ? (
                  <Card className="border-accent-qcm/40 bg-accent-qcm/5">
                    <h2 className="font-display text-body font-semibold text-text-primary">
                      🔒 {t("packs.lockedPackTitle")}
                    </h2>
                    <p className="mt-1.5 text-meta text-text-secondary">{t("packs.lockedPackDesc")}</p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Link
                        href={upgradeHref}
                        className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-qcm px-5 text-meta font-semibold text-white transition hover:opacity-95"
                      >
                        {t("packs.upgradeCta")}
                      </Link>
                      <Link
                        href="/qcm/packs/annales-national"
                        className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border bg-surface-1 px-4 text-meta font-semibold text-text-primary transition hover:bg-surface-2"
                      >
                        {t("rb.tryFreeAnnalesCta")}
                      </Link>
                    </div>
                  </Card>
                ) : (
                  <div data-pack-custom-builder className="flex flex-col gap-4">
                    {/* Multi-select Modules (& optional Cours) scoped strictly to this pack */}
                    <Card className="flex flex-col gap-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h2 className="font-display text-h3 font-semibold text-text-primary">
                            {t(
                              (pack.kind === "residanat" && resTab === "annales") || pack.kind === "annales"
                                ? "rb.stepSpecialties"
                                : "rb.stepModules"
                            )}
                          </h2>
                          <p className="mt-0.5 text-caption text-text-secondary">
                            {t("packs.customModulesHint")}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={startingKey !== null || pack.modules.length === 0}
                            onClick={() => setCustomModules(pack.modules.map((m) => m.category))}
                          >
                            {t("packs.selectAllModules")}
                          </Button>
                          {activeCustomModules.length > 0 ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={startingKey !== null}
                              onClick={() => {
                                setCustomModules([]);
                                setCustomCours([]);
                              }}
                            >
                              {t("packs.clearSelection")}
                            </Button>
                          ) : null}
                        </div>
                      </div>

                      {pack.modules.length > 8 ? (
                        <Input
                          id="custom-module-search"
                          label={t("packs.searchModulePh")}
                          placeholder={t("packs.searchModulePh")}
                          value={customModuleSearch}
                          onChange={(e) => setCustomModuleSearch(e.target.value)}
                        />
                      ) : null}

                      <div className="flex flex-wrap gap-2">
                        {filteredCustomModuleList.map((mod) => {
                          const pool = eligibleCountFor(statusFilter, mod.total, mod.progress);
                          return (
                            <Pill
                              key={mod.category}
                              selected={activeCustomModules.includes(mod.category)}
                              count={pool}
                              disabled={startingKey !== null}
                              onClick={() =>
                                setCustomModules((prev) => toggle(prev, mod.category))
                              }
                            >
                              {mod.category}
                            </Pill>
                          );
                        })}
                      </div>

                      {availableCustomCours.length > 0 ? (
                        <fieldset className="border-t border-border pt-3">
                          <legend className="mb-2 text-meta font-medium text-text-secondary">
                            {t("packs.customCoursOptional")}
                          </legend>
                          <div className="flex max-h-56 flex-wrap gap-2 overflow-y-auto pr-1">
                            <Pill
                              selected={activeCustomCours.length === 0}
                              onClick={() => setCustomCours([])}
                              disabled={startingKey !== null}
                            >
                              {t("packs.allCours")}
                            </Pill>
                            {availableCustomCours.map((c) => (
                              <Pill
                                key={`${c.category}::${c.subcategory}`}
                                selected={activeCustomCours.includes(c.subcategory)}
                                count={eligibleCountFor(statusFilter, c.total, c.progress)}
                                disabled={startingKey !== null}
                                onClick={() =>
                                  setCustomCours((prev) => toggle(prev, c.subcategory))
                                }
                              >
                                {c.subcategory}
                              </Pill>
                            ))}
                          </div>
                        </fieldset>
                      ) : null}
                    </Card>

                    {startError ? <ErrorState message={startError} /> : null}
                  </div>
                )
              ) : (
                <>
              {/* PACK HERO PROGRESS + CONTINUER CTA */}
              <Card
                className={cx(
                  "bg-surface-1",
                  pack.isFree ? "border-success/50" : "border-border-strong"
                )}
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-meta text-text-secondary">
                      {pack.isPartialFree ? (
                        <span className="rounded-pill border border-warning/40 bg-warning/15 px-2.5 py-0.5 text-caption font-semibold text-warning">
                          {t("packs.partialFreeBadge", {
                            free: pack.freeFacultyCount ?? 0,
                            total: pack.totalFacultyCount ?? 0,
                          })}
                        </span>
                      ) : pack.isFree ? (
                        <span className="rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-semibold text-success">
                          {t("packs.freeBadge")}
                        </span>
                      ) : null}
                      <span className="rounded-pill bg-surface-2 px-2.5 py-0.5 font-semibold tabular-nums text-text-primary">
                        {t("packs.totalQcm", { count: pack.totalQuestions.toLocaleString(numLocale) })}
                      </span>
                      <span className="rounded-pill border border-border bg-surface-2/60 px-2.5 py-0.5 text-caption font-medium tabular-nums text-text-secondary">
                        {t(
                          (pack.kind === "residanat" && resTab === "annales") || pack.kind === "annales"
                            ? "packs.specialtiesCount"
                            : "packs.modulesCount",
                          { count: pack.modules.length.toLocaleString(numLocale) }
                        )}
                      </span>
                      {pack.progress.accuracy !== null ? (
                        <span className="rounded-pill border border-accent-primary/30 bg-accent-primary/10 px-2.5 py-0.5 text-caption font-semibold tabular-nums text-accent-soft">
                          {t("packs.progressAccuracy", { pct: pack.progress.accuracy })}
                        </span>
                      ) : null}
                    </div>

                    {isResidanatPack && resTab === "externat_program" ? (
                      <p className="mt-2 text-meta text-text-secondary">{t("packs.resTabProgramSub")}</p>
                    ) : null}

                    <div className="mt-3 flex items-center justify-between gap-2 text-meta font-medium text-text-primary tabular-nums">
                      <span>
                        {t("packs.progressSolved", {
                          resolved: pack.progress.resolved.toLocaleString(numLocale),
                          total: pack.totalQuestions.toLocaleString(numLocale),
                        })}
                      </span>
                      <span>{packPct} %</span>
                    </div>
                    <div className="mt-1.5 h-2.5 overflow-hidden rounded-pill bg-surface-3" aria-hidden>
                      <div
                        className={cx(
                          "h-full rounded-pill transition-all duration-300",
                          pack.isFree
                            ? "bg-success"
                            : pack.kind === "residanat"
                              ? "bg-accent-secondary"
                              : "bg-accent-qcm"
                        )}
                        style={{ width: `${packPct}%` }}
                      />
                    </div>
                  </div>

                  <Button
                    type="button"
                    disabled={!canLaunchHero}
                    onClick={() =>
                      launchPackSession({
                        targetKey: "__pack__",
                        total: pack.totalQuestions,
                        progress: pack.progress,
                      })
                    }
                    className="w-full shrink-0 rounded-pill px-6 sm:w-auto"
                  >
                    {isPackLocked ? "🔒 " : ""}
                    {startingKey === "__pack__"
                      ? t("packs.starting")
                      : statusFilter === "incorrect"
                        ? t("packs.reviewErrorsCta", { count: heroLaunchCount })
                        : statusFilter === "unanswered" && pack.progress.unanswered > 0
                          ? t("packs.continueCta", { count: heroLaunchCount })
                          : t("packs.restartAllCta", { count: heroLaunchCount })}
                  </Button>
                </div>

                {statusFilter === "unanswered" &&
                pack.totalQuestions > 0 &&
                pack.progress.unanswered === 0 ? (
                  <p className="mt-3 text-meta text-success">{t("packs.allSolvedNotice")}</p>
                ) : null}
                {statusFilter === "incorrect" && pack.progress.incorrect === 0 ? (
                  <p className="mt-3 text-meta text-text-secondary">{t("packs.noIncorrectYet")}</p>
                ) : null}
              </Card>

              {startError ? <ErrorState message={startError} /> : null}

              {/* MODULE / COURS SEARCH */}
              <Input
                id="pack-module-search"
                label={t(
                  (pack.kind === "residanat" && resTab === "annales") || pack.kind === "annales"
                    ? "rb.stepSpecialties"
                    : "rb.stepModules"
                )}
                placeholder={t("packs.searchModulePh")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />

              {/* SUPER RÉSIDANAT TAB 2: 3 SYLLABUS PILLARS (Fondamentales / Médicale / Chirurgicale) */}
              {pack.programPillars && pack.programPillars.length > 0 ? (
                <div className="flex flex-col gap-6">
                  {pack.programPillars.map((pillar) => {
                    const pillarMods = filterModuleList(pillar.modules, search);
                    if (pillarMods.length === 0) return null;
                    const pillarPct =
                      pillar.total > 0
                        ? Math.min(100, Math.round((pillar.progress.resolved / pillar.total) * 100))
                        : 0;
                    const pillarPool = eligibleCountFor(statusFilter, pillar.total, pillar.progress);
                    const pillarKey = `pillar:${pillar.key}`;
                    const pillarTitle = t(PILLAR_TITLE_KEYS[pillar.key]);

                    return (
                      <section key={pillar.key} className="flex flex-col gap-3">
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border-strong bg-surface-2/60 p-card-padding">
                          <div className="min-w-0 flex-1">
                            <h2 className="font-display text-h3 font-semibold text-text-primary">
                              {pillarTitle}
                            </h2>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-meta text-text-secondary tabular-nums">
                              <span>
                                {t("packs.modulesCount", { count: pillar.modules.length })}
                              </span>
                              <span aria-hidden>·</span>
                              <span>
                                {t("packs.progressSolved", {
                                  resolved: pillar.progress.resolved.toLocaleString(numLocale),
                                  total: pillar.total.toLocaleString(numLocale),
                                })}
                              </span>
                              {pillar.progress.accuracy !== null ? (
                                <>
                                  <span aria-hidden>·</span>
                                  <span className="text-accent-soft">
                                    {pillar.progress.accuracy} %
                                  </span>
                                </>
                              ) : null}
                            </div>
                            <div className="mt-2 h-1.5 max-w-md overflow-hidden rounded-pill bg-surface-3" aria-hidden>
                              <div
                                className="h-full rounded-pill bg-accent-secondary transition-all duration-300"
                                style={{ width: `${pillarPct}%` }}
                              />
                            </div>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            disabled={isPackLocked || startingKey !== null || pillarPool <= 0}
                            onClick={() =>
                              launchPackSession({
                                targetKey: pillarKey,
                                label: pillarTitle,
                                categories: pillar.modules.map((m) => m.category),
                                total: pillar.total,
                                progress: pillar.progress,
                              })
                            }
                            className="shrink-0 rounded-pill"
                          >
                            {isPackLocked ? "🔒 " : ""}
                            {startingKey === pillarKey
                              ? t("packs.starting")
                              : t("packs.startPillar")}
                          </Button>
                        </div>

                        <ul className="flex flex-col gap-3">
                          {pillarMods.map((item) => renderModuleRow(item, true))}
                        </ul>
                      </section>
                    );
                  })}
                </div>
              ) : filteredModules.length === 0 ? (
                <Card>
                  <p className="text-body text-text-secondary">{t("packs.emptyModules")}</p>
                </Card>
              ) : (
                <ul className="flex flex-col gap-3">
                  {filteredModules.map((item) =>
                    renderModuleRow(item, pack.kind === "residanat")
                  )}
                </ul>
              )}
                </>
              )}

              {/* STICKY BOTTOM LAUNCH BAR */}
              {!(packView === "custom" && isCustomTabLocked) ? (
                <div className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] z-20 rounded-card-lg border border-border-strong bg-surface-1/95 p-3 shadow-card backdrop-blur-md md:bottom-2">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-body font-semibold tabular-nums text-text-primary">
                          {packView === "custom" && activeCustomModules.length === 0
                            ? t("qcm.launchPickModule")
                            : usingSmartCounts && smartCountsRes.isLoading
                              ? t("rb.availableCountLoading")
                              : t("qcm.launchAvailable", {
                                  count: (packView === "custom"
                                    ? effectiveCustomPoolCount
                                    : heroPoolCount
                                  ).toLocaleString(numLocale),
                                })}
                        </p>
                        <span className="inline-flex shrink-0 items-center rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-semibold tabular-nums text-text-secondary">
                          {(packView === "custom" ? effectiveCustomLaunchCount : heroLaunchCount) || sessionSize} Q ·{" "}
                          {t(sessionMode === "exam" ? "qcm.launchModeExam" : "qcm.launchModePractice")}
                          {sessionMode === "exam" && computedExamTimeLimitSeconds
                            ? ` · ${Math.round(computedExamTimeLimitSeconds / 60)} min`
                            : ""}
                        </span>
                      </div>
                    </div>

                    <Button
                      type="button"
                      size="md"
                      data-launch-custom-session-btn={packView === "custom" ? "" : undefined}
                      disabled={
                        isPackLocked ||
                        startingKey !== null ||
                        (usingSmartCounts && smartCountsRes.isLoading) ||
                        (packView === "custom"
                          ? activeCustomModules.length === 0 || effectiveCustomPoolCount <= 0
                          : heroPoolCount <= 0)
                      }
                      onClick={() => {
                        if (packView === "custom") {
                          launchPackSession({
                            targetKey: "__custom__",
                            label:
                              activeCustomModules.length === 1
                                ? activeCustomModules[0]
                                : t("packs.customSessionLabel", { count: activeCustomModules.length }),
                            categories: activeCustomModules,
                            subcategories: activeCustomCours,
                            mode: sessionMode,
                            timeLimitSeconds: computedExamTimeLimitSeconds,
                            total: customSelectionStats.total,
                            progress: customSelectionStats.progress,
                          });
                        } else {
                          launchPackSession({
                            targetKey: "__pack__",
                            mode: sessionMode,
                            timeLimitSeconds: computedExamTimeLimitSeconds,
                            total: pack.totalQuestions,
                            progress: pack.progress,
                          });
                        }
                      }}
                      className="shrink-0 rounded-pill px-5"
                    >
                      {isPackLocked ? "🔒 " : ""}
                      {startingKey === "__custom__" || startingKey === "__pack__"
                        ? t("packs.starting")
                        : t("qcm.launchCta")}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
        </>
        );
  }

  if (embedded) {
    return body;
  }

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      back={{ href: "/qcm", label: t("packs.backToPacks") }}
      title={packTitle || t("qcm.tabPacks")}
    >
      {() => body}
    </PageShell>
  );
}
