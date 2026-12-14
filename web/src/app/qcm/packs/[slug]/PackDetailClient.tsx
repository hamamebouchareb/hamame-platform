"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import type { I18nKey } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  Button,
  Card,
  DailyQuestionsBanner,
  ErrorState,
  Icon,
  Input,
  isDailyLimitError,
  LoadingSkeleton,
  PageShell,
  RewardedQcmAdCard,
  SessionBuilder,
  type SessionConfig,
} from "@/components";
import {
  UNSPECIFIED_SITTING_FACULTY,
  type Entitlements,
  type PackDetail,
  type PackModuleEntry,
  type PackProgress,
  type PacksCatalogResponse,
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

const SESSION_SIZE_PRESETS = [20, 40, 60, 100];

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
          ? "border-accent-qcm bg-accent-qcm text-white"
          : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
      )}
    >
      <span className="truncate">{children}</span>
      {count !== undefined ? (
        <span
          className={cx(
            "shrink-0 rounded-pill px-1.5 py-0.5 text-caption font-semibold tabular-nums",
            selected ? "bg-white/20 text-white" : "bg-surface-3 text-text-secondary"
          )}
        >
          {count.toLocaleString()}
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
}: {
  packKey: string;
  initialFacultySlug?: string | null;
  initialResTab?: ResidanatTab;
}) {
  const router = useRouter();
  const { logout } = useAuth();
  const { user, isHydrated } = useRequireAuth();
  const { t } = useLanguage();

  const [packView, setPackView] = useState<"modules" | "custom">("modules");
  const [resTab, setResTab] = useState<ResidanatTab>(initialResTab);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("unanswered");
  const [questionTypes, setQuestionTypes] = useState<QuestionType[]>(["QCS", "QCM"]);
  const [sittingFaculties, setSittingFaculties] = useState<string[]>([]);
  const [expandedAllFaculties, setExpandedAllFaculties] = useState(false);
  const [periods, setPeriods] = useState<string[]>([]);
  const [examYears, setExamYears] = useState<number[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sessionSize, setSessionSize] = useState<number>(40);
  const [search, setSearch] = useState("");
  const [expandedCategories, setExpandedCategories] = useState<string[]>([]);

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
    return null;
  }, [catalogMeta.data, initialFacultySlug, packKey, userFacultyId]);

  // Apply initial ?faculty= query filter once on Externat packs, auto-scope to the student's
  // unlocked packAccess faculty when !initialFacultySlug, and default faculty-scoped Pack
  // Résidanat Complet Tab 2 to that faculty's sittingFaculty when opened directly on Tab 2.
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
  const hasFullPro = Boolean(
    entitlements.data?.dailyQuestions.isUnlimited === true ||
      entitlements.data?.premium?.unrestricted === true ||
      access?.isFullPro === true
  );
  const hasResidanatAll = Boolean(
    hasFullPro || entitlements.data?.premium?.allResidanatFaculties === true
  );

  const yearMatchesPremium = Boolean(
    pack?.kind === "externat" &&
      packAccess?.kind === "externat" &&
      pack.yearNumber === packAccess.yearNumber
  );
  const packMatchesResidanatPremium = Boolean(
    pack?.kind === "residanat" &&
      (hasResidanatAll ||
        (packAccess?.kind === "residanat" &&
          pack.facultyId !== null &&
          pack.facultyId === packAccess.facultyId))
  );

  const sittingMatchesPackAccess = Boolean(
    packAccess &&
      sittingFaculties.length === 1 &&
      sittingFaculties[0]?.toLowerCase() === packAccess.sittingFaculty.toLowerCase()
  );

  const isUnlimited = useMemo(() => {
    if (!entitlements.data) return true;
    if (pack?.isFree || pack?.kind === "annales") return true;
    if (hasFullPro) return true;
    if (pack?.kind === "residanat") {
      if (resTab === "annales") return packMatchesResidanatPremium;
      return hasResidanatAll || (packMatchesResidanatPremium && sittingMatchesPackAccess);
    }
    if (pack?.kind === "externat") {
      return yearMatchesPremium && sittingMatchesPackAccess;
    }
    return false;
  }, [
    entitlements.data,
    pack,
    hasFullPro,
    hasResidanatAll,
    resTab,
    packMatchesResidanatPremium,
    yearMatchesPremium,
    sittingMatchesPackAccess,
  ]);

  const showOtherFacultyQuotaNote = Boolean(
    !hasFullPro &&
      packAccess &&
      ((yearMatchesPremium && !sittingMatchesPackAccess) ||
        (pack?.kind === "residanat" &&
          resTab === "externat_program" &&
          packMatchesResidanatPremium &&
          !hasResidanatAll &&
          !sittingMatchesPackAccess))
  );

  const canUseSmartFilters = Boolean(entitlements.data && isUnlimited);

  // Under the 20 Q/day free-tier rules, uncovered packs remain playable on the Modules tab
  // within the daily quota (never hard-blocked). Custom multi-module builder stays Premium-only
  // on non-free packs.
  const isModulesTabLocked = false;
  const isCustomTabLocked = Boolean(
    pack && !pack.isFree && entitlements.data && !isUnlimited
  );

  const upgradeHref = useMemo(() => {
    const targetFacultyId = pack?.facultyId ?? myFaculty?.facultyId ?? null;
    const targetYearLabel =
      pack?.kind === "residanat"
        ? "Résidanat"
        : pack?.kind === "externat" && pack.yearLabel
          ? pack.yearLabel
          : null;
    const params = new URLSearchParams();
    if (targetFacultyId) params.set("facultyId", targetFacultyId);
    if (targetYearLabel) params.set("yearLabel", targetYearLabel);
    const qs = params.toString();
    return qs ? `/subscription?${qs}` : "/subscription";
  }, [pack, myFaculty]);

  const ownedExternatLockedSittingFaculty =
    pack?.kind === "externat" && yearMatchesPremium && packAccess
      ? packAccess.sittingFaculty
      : initialFacultySlug
        ? myFaculty?.sittingFaculty ?? undefined
        : undefined;

  const isFacultyLockedPack = false;
  const lockedFacultyDisplayName: string | null = null;

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!canUseSmartFilters && statusFilter !== "all") {
      setStatusFilter("all");
    }
  }, [canUseSmartFilters, statusFilter]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const maxQuota = isUnlimited
    ? 5000
    : Math.min(20, Math.max(0, entitlements.data?.dailyQuestions.remaining ?? 20));

  const activeExtraFiltersCount =
    sittingFaculties.length +
    periods.length +
    (examYears.length > 0 ? 1 : 0) +
    (questionTypes.length !== 2 || !questionTypes.includes("QCS") || !questionTypes.includes("QCM") ? 1 : 0);

  // Determine whether "Ma faculté" toggle is currently active for this pack + tab
  const isMyFacultyActive = useMemo(() => {
    if (!myFaculty || !pack) return false;
    if (pack.kind === "externat") {
      return sittingFaculties.length === 1 && sittingFaculties[0] === myFaculty.sittingFaculty;
    }
    if (pack.kind === "residanat" && resTab === "externat_program") {
      if (sittingFaculties.length > 0) {
        return sittingFaculties.length === 1 && sittingFaculties[0] === myFaculty.sittingFaculty;
      }
      return isFacultyResidanatPack && !expandedAllFaculties && pack.facultySlug === myFaculty.slug;
    }
    return pack.facultySlug === myFaculty.slug;
  }, [myFaculty, pack, resTab, sittingFaculties, isFacultyResidanatPack, expandedAllFaculties]);

  function handleScopeToggle(targetScope: "mine" | "all") {
    if (!myFaculty || !pack) return;
    if (pack.kind === "externat" || (pack.kind === "residanat" && resTab === "externat_program")) {
      setExpandedAllFaculties(targetScope === "all");
      setSittingFaculties(targetScope === "mine" ? [myFaculty.sittingFaculty] : []);
      return;
    }
    if (pack.kind === "residanat") {
      const nextKey = targetScope === "mine" ? `residanat-${myFaculty.slug}` : "residanat-national";
      if (nextKey !== packKey) router.push(`/qcm/packs/${nextKey}`);
      return;
    }
    if (pack.kind === "annales") {
      const nextKey = targetScope === "mine" ? `annales-${myFaculty.slug}` : "annales-national";
      if (nextKey !== packKey) router.push(`/qcm/packs/${nextKey}`);
    }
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
    total: number;
    progress: PackProgress;
  }) {
    if (!pack || startingKey !== null) return;
    const useOnlyIncorrect = statusFilter === "incorrect";
    const useOnlyUnanswered = statusFilter === "unanswered" && opts.progress.unanswered > 0;
    const poolCount = eligibleCountFor(statusFilter, opts.total, opts.progress);
    if (poolCount <= 0) return;

    const effectiveCap = isUnlimited ? sessionSize : Math.min(sessionSize, Math.max(1, maxQuota));
    const size = Math.max(1, Math.min(effectiveCap, poolCount));

    const nameParts = [packTitle, opts.label, opts.subcategory].filter(Boolean);
    setStartingKey(opts.targetKey);
    setStartError(null);

    const isProgramTab = pack.kind === "residanat" && resTab === "externat_program";

    const payload: Record<string, unknown> = {
      name: nameParts.join(" · "),
      packKey: pack.packKey,
      mode: "practice",
      questionTypes,
      size,
      ...(examYears.length > 0 ? { examYears } : {}),
      ...(opts.categories && opts.categories.length > 0 ? { categories: opts.categories } : {}),
      ...(opts.subcategory ? { subcategories: [opts.subcategory] } : {}),
      ...(canUseSmartFilters && useOnlyUnanswered ? { onlyUnanswered: true } : {}),
      ...(canUseSmartFilters && useOnlyIncorrect ? { onlyIncorrect: true } : {}),
    };

    if (pack.kind === "externat") {
      payload.yearLabel = pack.yearLabel;
      if (sittingFaculties.length > 0) payload.sittingFaculties = sittingFaculties;
    } else if (pack.kind === "residanat") {
      if (isProgramTab) {
        payload.yearLabels = EXTERNAT_YEAR_LABELS;
        payload.excludeCategories = EXCLUDED_RESIDANAT_EXTERNAT_MODULES;
        if (sittingFaculties.length > 0) {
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

    try {
      const { session } = await apiFetch<{ session: { id: string } }>("/sessions", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      router.push(`/sessions/${session.id}`);
    } catch (err) {
      if (isDailyLimitError(err)) {
        setStartError(t("quota.reachedDesc"));
        setQuotaKey((k) => k + 1);
      } else {
        setStartError(err instanceof ApiError ? err.message : t("qcmBuilder.startError"));
      }
      setStartingKey(null);
    }
  }

  async function handleCustomSessionStart(config: SessionConfig) {
    if (!pack || startingKey !== null) return;
    setStartingKey("__custom__");
    setStartError(null);
    try {
      const { session } = await apiFetch<{ session: { id: string } }>("/sessions", {
        method: "POST",
        body: JSON.stringify({
          name: config.name,
          packKey: pack.packKey,
          mode: config.mode,
          yearLabel: config.yearLabel,
          ...(pack.kind === "annales" ? { hasExamYear: true } : {}),
          ...(config.facultyIds.length > 0 ? { facultyIds: config.facultyIds } : {}),
          ...(config.sittingFaculties.length > 0 ? { sittingFaculties: config.sittingFaculties } : {}),
          ...(config.examYears.length > 0 ? { examYears: config.examYears } : {}),
          ...(config.periods.length > 0 ? { periods: config.periods } : {}),
          ...(config.categories.length > 0 ? { categories: config.categories } : {}),
          ...(config.subcategories.length > 0 ? { subcategories: config.subcategories } : {}),
          questionTypes: config.questionTypes,
          size: config.size,
          sort: config.resultSort,
          showStats: config.showStats,
          ...(config.mode === "exam" && config.timeLimitSeconds
            ? { timeLimitSeconds: config.timeLimitSeconds }
            : {}),
        }),
      });
      router.push(`/sessions/${session.id}`);
    } catch (err) {
      if (isDailyLimitError(err)) {
        setStartError(t("quota.reachedDesc"));
        setQuotaKey((k) => k + 1);
      } else {
        setStartError(err instanceof ApiError ? err.message : t("qcmBuilder.startError"));
      }
      setStartingKey(null);
    }
  }

  const packPct =
    pack && pack.totalQuestions > 0
      ? Math.min(100, Math.round((pack.progress.resolved / pack.totalQuestions) * 100))
      : 0;
  const heroPoolCount = pack ? eligibleCountFor(statusFilter, pack.totalQuestions, pack.progress) : 0;
  const heroLaunchCount = Math.min(
    heroPoolCount,
    isUnlimited ? sessionSize : Math.min(sessionSize, Math.max(1, maxQuota))
  );
  const canLaunchHero =
    !!pack &&
    !isModulesTabLocked &&
    startingKey === null &&
    heroPoolCount > 0 &&
    (isUnlimited || maxQuota > 0);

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
                <span className="truncate font-display text-body font-semibold text-text-primary">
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
                    resolved: mod.progress.resolved.toLocaleString(),
                    total: mod.total.toLocaleString(),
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
            disabled={isModulesTabLocked || startingKey !== null || modPool <= 0 || (!isUnlimited && maxQuota <= 0)}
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
                    <p className="truncate text-meta font-medium text-text-primary">
                      {c.subcategory}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-caption text-text-secondary tabular-nums">
                      <span>
                        {c.progress.resolved.toLocaleString()} / {c.total.toLocaleString()}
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
                    disabled={isModulesTabLocked || startingKey !== null || cPool <= 0 || (!isUnlimited && maxQuota <= 0)}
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

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      back={{ href: "/qcm", label: t("packs.backToPacks") }}
      title={packTitle || t("qcm.tabPacks")}
    >
      {() => (
        <>
          {!isUnlimited && !pack?.isFree ? (
            <>
              <DailyQuestionsBanner refreshKey={quotaKey} upgradeHref={upgradeHref} className="mt-section-gap" />
              <RewardedQcmAdCard
                refreshKey={quotaKey}
                onRewarded={() => setQuotaKey((k) => k + 1)}
                className="mt-3"
              />
            </>
          ) : null}

          {showOtherFacultyQuotaNote && packAccess ? (
            <div
              role="status"
              className="mt-3 rounded-control border border-accent-primary/30 bg-surface-2 px-4 py-3 text-meta text-text-secondary"
            >
              {t("packs.otherFacultyQuotaNote", { faculty: packAccess.facultyName })}
            </div>
          ) : null}

          {/* SUPER RÉSIDANAT 2-TAB SWITCHER */}
          {isResidanatPack ? (
            <div
              role="tablist"
              aria-label={t("packs.resTabAria")}
              className="mt-section-gap grid grid-cols-1 gap-1 rounded-card border border-border bg-surface-2 p-1 sm:grid-cols-2 sm:rounded-pill"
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
                      setExpandedAllFaculties(false);
                      if (tabKey === "externat_program" && myFaculty && packKey !== "residanat-national") {
                        setSittingFaculties([myFaculty.sittingFaculty]);
                      } else {
                        setSittingFaculties([]);
                      }
                    }}
                    className={cx(
                      "min-h-touch-target truncate rounded-pill px-4 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                      active
                        ? "bg-accent-secondary text-white shadow-glow-secondary"
                        : "text-text-secondary hover:text-text-primary"
                    )}
                  >
                    {t(tabKey === "annales" ? "packs.resTabAnnales" : "packs.resTabProgram")}
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* FACULTY SCOPE: Read-only locked badge on faculty-specific paid packs; switcher ONLY on Free Annales / National */}
          {pack && isFacultyLockedPack && lockedFacultyDisplayName ? (
            <div className="mt-3 inline-flex min-h-touch-target items-center gap-2 rounded-pill border border-accent-qcm/40 bg-accent-qcm/10 px-3.5 text-meta font-semibold text-accent-soft">
              <span>{t("packs.lockedFacultyBadge", { faculty: lockedFacultyDisplayName })}</span>
            </div>
          ) : myFaculty && pack && (pack.isFree || !isFacultyLockedPack) ? (
            <div
              role="group"
              aria-label={t("packs.scopeToggleAria")}
              className="mt-3 inline-flex max-w-full flex-wrap items-center gap-1 rounded-pill border border-border bg-surface-2 p-1"
            >
              <button
                type="button"
                aria-pressed={isMyFacultyActive}
                onClick={() => handleScopeToggle("mine")}
                className={cx(
                  "min-h-touch-target rounded-pill px-3.5 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                  isMyFacultyActive
                    ? "bg-accent-qcm text-white"
                    : "text-text-secondary hover:text-text-primary"
                )}
              >
                {t("packs.scopeMyFaculty", { faculty: myFaculty.shortName })}
              </button>
              <button
                type="button"
                aria-pressed={!isMyFacultyActive}
                onClick={() => handleScopeToggle("all")}
                className={cx(
                  "min-h-touch-target rounded-pill px-3.5 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                  !isMyFacultyActive
                    ? "bg-accent-qcm text-white"
                    : "text-text-secondary hover:text-text-primary"
                )}
              >
                {t("packs.scopeAllFaculties")}
              </button>
            </div>
          ) : null}

          {packRes.isLoading && !pack ? (
            <div className="mt-section-gap flex flex-col gap-3" aria-busy="true">
              <LoadingSkeleton className="h-44 w-full rounded-card-lg" />
              <LoadingSkeleton className="h-24 w-full rounded-card" />
              <LoadingSkeleton className="h-24 w-full rounded-card" />
            </div>
          ) : null}

          {packRes.error ? (
            <ErrorState className="mt-section-gap" message={packRes.error} onRetry={packRes.refetch} />
          ) : null}

          {pack ? (
            <div className="mt-4 flex flex-col gap-4">
              {/* PACK WORKSPACE VIEW SWITCHER: Modules & Cours | Session personnalisée */}
              <div
                role="tablist"
                aria-label={t("packs.viewModeAria")}
                className="grid max-w-md grid-cols-2 gap-1 rounded-pill border border-border bg-surface-2 p-1"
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
                        "min-h-touch-target truncate rounded-pill px-4 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                        active
                          ? "bg-accent-qcm text-white shadow-glow-qcm"
                          : "text-text-secondary hover:text-text-primary"
                      )}
                    >
                      {t(viewKey === "modules" ? "packs.viewModules" : "packs.viewCustomSession")}
                    </button>
                  );
                })}
              </div>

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
                ) : !entitlements.data ? (
                  <LoadingSkeleton className="h-44 w-full rounded-card-lg" />
                ) : (
                  <SessionBuilder
                    embeddedInPack
                    packKey={pack.packKey}
                    lockedYearLabel={pack.kind === "externat" ? pack.yearLabel : "Résidanat"}
                    lockedFacultyId={
                      pack.kind === "residanat" && isFacultyLockedPack && pack.facultyId
                        ? pack.facultyId
                        : undefined
                    }
                    lockedSittingFaculty={
                      pack.kind === "externat" && isFacultyLockedPack
                        ? ownedExternatLockedSittingFaculty
                        : undefined
                    }
                    allowAllFaculties={pack.isFree}
                    hasExamYear={pack.kind === "annales"}
                    entitlements={entitlements.data}
                    onStart={handleCustomSessionStart}
                    isStarting={startingKey === "__custom__"}
                    startError={startError}
                  />
                )
              ) : (
                <>
              {isModulesTabLocked ? (
                <Card className="border-accent-qcm/40 bg-accent-qcm/5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <h2 className="font-display text-body font-semibold text-text-primary">
                        🔒 {t("packs.lockedPackTitle")}
                      </h2>
                      <p className="mt-1 text-meta text-text-secondary">{t("packs.lockedPackDesc")}</p>
                    </div>
                    <Link
                      href={upgradeHref}
                      className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-pill bg-accent-qcm px-5 text-meta font-semibold text-white transition hover:opacity-95"
                    >
                      {t("packs.upgradeCta")}
                    </Link>
                  </div>
                </Card>
              ) : null}
              {/* PACK HERO PROGRESS + CONTINUER CTA */}
              <Card
                className={cx(
                  "bg-surface-1",
                  pack.isFree ? "border-success/50" : "border-border-strong"
                )}
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-meta text-text-secondary">
                      {pack.isFree ? (
                        <span className="rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-semibold text-success">
                          {t("packs.freeBadge")}
                        </span>
                      ) : null}
                      <span className="rounded-pill bg-surface-2 px-2.5 py-0.5 font-semibold tabular-nums text-text-primary">
                        {t("packs.totalQcm", { count: pack.totalQuestions.toLocaleString() })}
                      </span>
                      <span>·</span>
                      <span>
                        {t(
                          (pack.kind === "residanat" && resTab === "annales") || pack.kind === "annales"
                            ? "packs.specialtiesCount"
                            : "packs.modulesCount",
                          { count: pack.modules.length }
                        )}
                      </span>
                      {pack.progress.accuracy !== null ? (
                        <>
                          <span>·</span>
                          <span className="font-semibold text-accent-soft tabular-nums">
                            {t("packs.progressAccuracy", { pct: pack.progress.accuracy })}
                          </span>
                        </>
                      ) : null}
                    </div>

                    {isResidanatPack && resTab === "externat_program" ? (
                      <p className="mt-2 text-meta text-text-secondary">{t("packs.resTabProgramSub")}</p>
                    ) : null}

                    <div className="mt-3 flex items-center justify-between gap-2 text-meta font-medium text-text-primary tabular-nums">
                      <span>
                        {t("packs.progressSolved", {
                          resolved: pack.progress.resolved.toLocaleString(),
                          total: pack.totalQuestions.toLocaleString(),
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

              {/* STATUS FILTER PILLS + LIVE PER-TYPE CHIPS */}
              <section className="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-card-padding shadow-card">
                <div
                  role="group"
                  aria-label={t("packs.filterStatusAria")}
                  className="flex flex-wrap gap-2"
                >
                  <Pill
                    selected={statusFilter === "unanswered"}
                    onClick={() => {
                      if (canUseSmartFilters) setStatusFilter("unanswered");
                    }}
                    disabled={startingKey !== null || !canUseSmartFilters}
                  >
                    {!canUseSmartFilters ? "🔒 " : ""}
                    {t("packs.filterUnanswered", {
                      count: pack.progress.unanswered.toLocaleString(),
                    })}
                  </Pill>
                  <Pill
                    selected={statusFilter === "all"}
                    onClick={() => setStatusFilter("all")}
                    disabled={startingKey !== null}
                  >
                    {t("packs.filterAll", {
                      count: pack.totalQuestions.toLocaleString(),
                    })}
                  </Pill>
                  <Pill
                    selected={statusFilter === "incorrect"}
                    onClick={() => {
                      if (canUseSmartFilters) setStatusFilter("incorrect");
                    }}
                    disabled={startingKey !== null || !canUseSmartFilters}
                  >
                    {!canUseSmartFilters ? "🔒 " : ""}
                    {t("packs.filterIncorrect", {
                      count: pack.progress.incorrect.toLocaleString(),
                    })}
                  </Pill>
                </div>
                {!canUseSmartFilters ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-border bg-surface-2 px-3 py-2 text-caption text-text-secondary">
                    <span>🔒 {t("packs.smartFiltersLocked")}</span>
                    <Link href="/offres" className="font-semibold text-accent-soft hover:underline">
                      {t("packs.upgradeCta")}
                    </Link>
                  </div>
                ) : null}

                {/* Live QCS / QCM / QROC chips with exact counts */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                  <div className="flex flex-wrap gap-2">
                    {TYPE_OPTIONS.filter((opt) => opt.value !== "QROC" || hasQroc).map((opt) => (
                      <Pill
                        key={opt.value}
                        selected={questionTypes.includes(opt.value)}
                        title={t(opt.labelKey)}
                        count={typeCountMap.get(opt.value) ?? 0}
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

                  <button
                    type="button"
                    aria-expanded={filtersOpen}
                    onClick={() => setFiltersOpen((prev) => !prev)}
                    className="inline-flex min-h-touch-target items-center gap-1.5 rounded-pill border border-border bg-surface-2 px-3 text-meta font-semibold text-text-secondary transition hover:bg-surface-3 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    <Icon name="settings" size={16} />
                    <span>{t("packs.filtersToggle")}</span>
                    {activeExtraFiltersCount > 0 ? (
                      <span className="rounded-pill bg-accent-qcm/20 px-1.5 py-0.5 text-caption font-semibold text-accent-soft">
                        {t("packs.filtersActiveCount", { count: activeExtraFiltersCount })}
                      </span>
                    ) : null}
                  </button>
                </div>

                {/* Pack Annales Officielles: direct Année du concours & Épreuve pickers always visible */}
                {pack.kind === "annales" && (pack.byExamYear.length > 0 || pack.byPeriod.length > 0) ? (
                  <div className="flex flex-col gap-3 border-t border-border pt-3">
                    {pack.byExamYear.length > 0 ? (
                      <fieldset>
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

                    {pack.byPeriod.length > 0 ? (
                      <fieldset>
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
                  </div>
                ) : null}

                {filtersOpen ? (
                  <div className="flex flex-col gap-4 border-t border-border pt-3">
                    {/* Sitting faculty chips: hidden on faculty-locked packs so other faculties never appear */}
                    {!isFacultyLockedPack && pack.bySittingFaculty.length > 0 ? (
                      <fieldset>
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

                    {/* Résidanat Épreuve chips (Tab 1; Annales renders this directly above) */}
                    {pack.kind !== "annales" && pack.byPeriod.length > 0 ? (
                      <fieldset>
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

                    {/* Exam Year chips (Annales renders this directly above) */}
                    {pack.kind !== "annales" && pack.byExamYear.length > 0 ? (
                      <fieldset>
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

                    {/* Session size preset */}
                    <fieldset>
                      <legend className="mb-2 text-meta font-medium text-text-secondary">
                        {t("packs.sessionSizeLabel")}
                      </legend>
                      <div className="flex flex-wrap gap-2">
                        {SESSION_SIZE_PRESETS.map((preset) => (
                          <Pill
                            key={preset}
                            selected={sessionSize === preset}
                            onClick={() => setSessionSize(preset)}
                            disabled={startingKey !== null || (!isUnlimited && preset > Math.max(20, maxQuota))}
                          >
                            {preset}
                          </Pill>
                        ))}
                      </div>
                    </fieldset>
                  </div>
                ) : null}
              </section>

              {entitlements.data && !isUnlimited && maxQuota === 0 ? (
                <p className="rounded-panel border border-danger/40 bg-danger/10 px-3 py-2 text-meta text-danger">
                  {t("qcmBuilder.quotaZeroNote")}{" "}
                  <Link href="/offres" className="font-semibold underline">
                    {t("qcmBuilder.quotaUpgradeLink")}
                  </Link>
                </p>
              ) : null}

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
                                  resolved: pillar.progress.resolved.toLocaleString(),
                                  total: pillar.total.toLocaleString(),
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
                            disabled={
                              isModulesTabLocked ||
                              startingKey !== null ||
                              pillarPool <= 0 ||
                              (!isUnlimited && maxQuota <= 0)
                            }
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
            </div>
          ) : null}
        </>
      )}
    </PageShell>
  );
}
