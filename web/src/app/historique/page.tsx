"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type I18nKey, type UiLanguage } from "@/lib/i18n";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  Icon,
  LoadingSkeleton,
  PageShell,
  ProgressBar,
} from "@/components";
import type { SessionHistoryEntry } from "@/lib/types";

const PAGE_LIMIT = 20;
const COLLAPSED_UNITS_LIMIT = 3;

type ModeFilter = "" | "practice" | "exam";
type StatusFilter = "all" | "in_progress" | "completed";
type GroupMode = "date" | "curriculum";

interface HistoryResponse {
  sessions: SessionHistoryEntry[];
  pagination: { page: number; limit: number; total: number };
}

function formatDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleString(localeFor(lang), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatShortDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleDateString(localeFor(lang), {
    day: "numeric",
    month: "short",
  });
}

function accuracyPct(answered: number, correct: number | null): number | null {
  if (correct === null || answered <= 0) return null;
  return Math.round((correct / answered) * 100);
}

function formatAccuracy(answered: number, correct: number | null): string {
  const pct = accuracyPct(answered, correct);
  return pct === null ? "—" : `${pct} %`;
}

function scoreToneClass(pct: number | null): { text: string; badge: string } {
  if (pct === null) {
    return {
      text: "text-text-tertiary",
      badge: "border-border bg-surface-2 text-text-secondary",
    };
  }
  if (pct >= 80) {
    return {
      text: "text-emerald-600 dark:text-emerald-400",
      badge: "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
    };
  }
  if (pct >= 50) {
    return {
      text: "text-amber-600 dark:text-amber-400",
      badge: "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
    };
  }
  return {
    text: "text-rose-600 dark:text-rose-400",
    badge: "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300",
  };
}

function formatDuration(
  startedAt: string,
  completedAt: string | null,
  t: (key: I18nKey, vars?: Record<string, string | number>) => string
): string | null {
  if (!completedAt) return null;
  const diffMs = new Date(completedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return null;
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) return t("history.durationLessThanMin");
  if (totalMinutes < 60) return t("history.durationMin", { m: totalMinutes });
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return t("history.durationHourMin", { h, m });
}

function getDateBucketKey(iso: string, now: Date): I18nKey {
  const d = new Date(iso);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfItem = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.floor((startOfToday - startOfItem) / 86_400_000);

  if (dayDiff <= 0) return "history.dateToday";
  if (dayDiff === 1) return "history.dateYesterday";
  if (dayDiff < 7) return "history.dateThisWeek";
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) {
    return "history.dateThisMonth";
  }
  return "history.dateOlder";
}

function dedupeById(prev: SessionHistoryEntry[], incoming: SessionHistoryEntry[]): SessionHistoryEntry[] {
  const seen = new Set(prev.map((s) => s.id));
  const merged = [...prev];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

interface SparklinePoint {
  id: string;
  name: string;
  pct: number;
  dateLabel: string;
}

function ScoreSparklineCard({
  points,
  title,
  subtitle,
  ariaLabel,
}: {
  points: SparklinePoint[];
  title: string;
  subtitle: string;
  ariaLabel: string;
}) {
  const gradId = useId();
  const width = 360;
  const height = 96;
  const padX = 14;
  const padY = 12;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const coords = points.map((pt, idx) => {
    const x = points.length === 1 ? padX + innerW / 2 : padX + (idx / (points.length - 1)) * innerW;
    const clamped = Math.max(0, Math.min(100, pt.pct));
    const y = padY + innerH - (clamped / 100) * innerH;
    return { ...pt, x, y };
  });

  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaPath =
    coords.length > 0
      ? `M ${coords[0].x.toFixed(1)},${(padY + innerH).toFixed(1)} ` +
        coords.map((c) => `L ${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ") +
        ` L ${coords[coords.length - 1].x.toFixed(1)},${(padY + innerH).toFixed(1)} Z`
      : "";

  const split = Math.floor(points.length / 2);
  const earlierAvg =
    points.slice(0, split).reduce((sum, p) => sum + p.pct, 0) / Math.max(1, split);
  const recentAvg =
    points.slice(split).reduce((sum, p) => sum + p.pct, 0) / Math.max(1, points.length - split);
  const delta = Math.round(recentAvg - earlierAvg);
  const deltaLabel = `${delta > 0 ? "+" : ""}${delta} %`;

  const y80 = padY + innerH * 0.2;
  const y50 = padY + innerH * 0.5;

  return (
    <Card className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-h3 font-semibold text-text-primary">{title}</h2>
          <p className="text-caption text-text-tertiary">{subtitle}</p>
        </div>
        <span
          className={cx(
            "inline-flex items-center rounded-pill border px-2.5 py-0.5 text-caption font-bold tabular-nums",
            delta > 0
              ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
              : delta < 0
                ? "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300"
                : "border-border bg-surface-2 text-text-secondary"
          )}
        >
          {deltaLabel}
        </span>
      </div>

      <div className="mt-3 w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={ariaLabel}
          className="h-24 w-full text-accent-primary"
          preserveAspectRatio="none"
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          <line
            x1={padX}
            y1={y80}
            x2={width - padX}
            y2={y80}
            stroke="currentColor"
            strokeOpacity="0.16"
            strokeDasharray="3 4"
            strokeWidth="1"
          />
          <line
            x1={padX}
            y1={y50}
            x2={width - padX}
            y2={y50}
            stroke="currentColor"
            strokeOpacity="0.14"
            strokeDasharray="3 4"
            strokeWidth="1"
          />

          {areaPath ? <path d={areaPath} fill={`url(#${gradId})`} /> : null}
          {polyline ? (
            <polyline
              fill="none"
              stroke="currentColor"
              strokeWidth="2.25"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={polyline}
            />
          ) : null}

          {coords.map((c) => (
            <circle
              key={c.id}
              cx={c.x}
              cy={c.y}
              r="3.75"
              className="fill-surface-1 stroke-accent-primary"
              strokeWidth="2"
            >
              <title>{`${c.name} — ${c.pct} % · ${c.dateLabel}`}</title>
            </circle>
          ))}
        </svg>
        <div className="mt-1 flex items-center justify-between text-[11px] text-text-tertiary">
          <span>{points[0]?.dateLabel}</span>
          <span>{points[points.length - 1]?.dateLabel}</span>
        </div>
      </div>
    </Card>
  );
}

export default function HistoryPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();

  const [sessions, setSessions] = useState<SessionHistoryEntry[]>([]);
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [loadedMode, setLoadedMode] = useState<ModeFilter | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedPage, setFailedPage] = useState<number | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const [modeFilter, setModeFilter] = useState<ModeFilter>("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [groupMode, setGroupMode] = useState<GroupMode>("date");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedUnits, setExpandedUnits] = useState<Record<string, boolean>>({});

  const reqIdRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  // Page 1 fetch — clean AbortController + reqId guard, zero synchronous setState in effect.
  useEffect(() => {
    if (!isHydrated || !user) return;
    const reqId = ++reqIdRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    const modeQuery = modeFilter ? `&mode=${modeFilter}` : "";
    apiFetch<HistoryResponse>(`/sessions?page=1&limit=${PAGE_LIMIT}${modeQuery}`, {
      signal: controller.signal,
    })
      .then((response) => {
        if (reqId !== reqIdRef.current) return;
        setSessions(dedupeById([], response.sessions));
        setPage(response.pagination.page);
        setTotal(response.pagination.total);
        setLoadedMode(modeFilter);
        setFailedPage(null);
        setError(null);
      })
      .catch((err) => {
        if (reqId !== reqIdRef.current || controller.signal.aborted) return;
        setFailedPage(1);
        setError(err instanceof ApiError ? err.message : t("history.loadError"));
      });

    return () => {
      controller.abort();
    };
  }, [isHydrated, user, modeFilter, retryNonce, t]);

  const loadMore = useCallback(
    async (targetPage: number) => {
      const reqId = ++reqIdRef.current;
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;

      setIsLoadingMore(true);
      setError(null);
      setFailedPage(null);
      try {
        const modeQuery = modeFilter ? `&mode=${modeFilter}` : "";
        const response = await apiFetch<HistoryResponse>(
          `/sessions?page=${targetPage}&limit=${PAGE_LIMIT}${modeQuery}`,
          { signal: controller.signal }
        );
        if (reqId !== reqIdRef.current) return;
        setSessions((prev) => dedupeById(prev, response.sessions));
        setPage(response.pagination.page);
        setTotal(response.pagination.total);
      } catch (err) {
        if (reqId !== reqIdRef.current || controller.signal.aborted) return;
        setFailedPage(targetPage);
        setError(err instanceof ApiError ? err.message : t("history.loadError"));
      } finally {
        if (reqId === reqIdRef.current) {
          setIsLoadingMore(false);
        }
      }
    },
    [modeFilter, t]
  );

  function handleModeChange(nextMode: ModeFilter) {
    if (nextMode === modeFilter) return;
    setModeFilter(nextMode);
    setError(null);
    setFailedPage(null);
    setIsLoadingMore(false);
  }

  function handleRetry() {
    if (failedPage && failedPage > 1 && loadedMode === modeFilter) {
      void loadMore(failedPage);
      return;
    }
    setError(null);
    setFailedPage(null);
    setRetryNonce((n) => n + 1);
  }

  function toggleUnitsExpanded(sessionId: string) {
    setExpandedUnits((prev) => ({ ...prev, [sessionId]: !prev[sessionId] }));
  }

  const isInitialLoading = Boolean(isHydrated && user && loadedMode !== modeFilter && !error);
  const activeSessions = loadedMode === modeFilter ? sessions : [];

  // Summary KPIs across loaded sessions (excluding correct === null from accuracy average).
  let totalAnswered = 0;
  let gradableAnswered = 0;
  let gradableCorrect = 0;
  let inProgressCount = 0;
  let latestUnfinished: SessionHistoryEntry | null = null;

  for (const s of activeSessions) {
    totalAnswered += s.stats.answered;
    if (s.stats.correct !== null) {
      gradableAnswered += s.stats.answered;
      gradableCorrect += s.stats.correct;
    }
    if (s.completedAt === null) {
      inProgressCount += 1;
      if (!latestUnfinished) {
        latestUnfinished = s;
      }
    }
  }

  const avgAccuracyPct = accuracyPct(gradableAnswered, gradableAnswered > 0 ? gradableCorrect : null);
  const avgAccuracyTone = scoreToneClass(avgAccuracyPct);

  // Sparkline points: last 12 completed sessions with a valid score or accuracy, oldest -> newest.
  const sparklinePoints: SparklinePoint[] = activeSessions
    .filter((s) => s.completedAt !== null)
    .map((s) => {
      const pct =
        s.score !== null ? Math.round(s.score) : accuracyPct(s.stats.answered, s.stats.correct);
      if (pct === null) return null;
      return {
        id: s.id,
        name: s.name,
        pct,
        dateLabel: formatShortDate(s.completedAt ?? s.startedAt, lang),
      };
    })
    .filter((pt): pt is SparklinePoint => pt !== null)
    .slice(0, 12)
    .reverse();

  // Client-side status + search filtering over loaded sessions.
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredSessions = activeSessions.filter((s) => {
    if (statusFilter === "in_progress" && s.completedAt !== null) return false;
    if (statusFilter === "completed" && s.completedAt === null) return false;
    if (!normalizedQuery) return true;
    if (s.name.toLowerCase().includes(normalizedQuery)) return true;
    return s.units.some(
      (u) =>
        u.unitName.toLowerCase().includes(normalizedQuery) ||
        u.moduleName.toLowerCase().includes(normalizedQuery) ||
        u.facultyName.toLowerCase().includes(normalizedQuery) ||
        u.yearLabel.toLowerCase().includes(normalizedQuery)
    );
  });

  // Grouping: by date bucket (default) or by dominant curriculum scope (faculty · year).
  const now = new Date();
  const groupMap = new Map<string, SessionHistoryEntry[]>();
  for (const session of filteredSessions) {
    let key: string;
    if (groupMode === "date") {
      key = t(getDateBucketKey(session.startedAt, now));
    } else {
      const first = session.units[0];
      key = first ? `${first.facultyName} · ${first.yearLabel}` : t("history.others");
    }
    const list = groupMap.get(key) ?? [];
    list.push(session);
    groupMap.set(key, list);
  }
  const groups = [...groupMap.entries()];

  const hasMore = loadedMode === modeFilter && page > 0 && activeSessions.length < total;
  const isEmpty = loadedMode === modeFilter && activeSessions.length === 0 && !isInitialLoading && !error;
  const isFilteredEmpty =
    loadedMode === modeFilter && activeSessions.length > 0 && filteredSessions.length === 0;
  const hasClientFilter = statusFilter !== "all" || normalizedQuery.length > 0;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      back={{ href: "/dashboard", label: t("classement.backToDashboard") }}
      title={t("history.title")}
      description={t("history.subtitle")}
    >
      <>
        {/* 1. Quick-Resume Banner when at least one session is unfinished */}
        {!isInitialLoading && latestUnfinished ? (
          <div className="mt-4 flex flex-col gap-3 rounded-card border border-accent-qcm/40 bg-accent-qcm/10 p-4 shadow-card sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-caption font-semibold uppercase tracking-wide text-accent-soft">
                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent-qcm" aria-hidden />
                <span>{t("history.resumeBadge")}</span>
              </div>
              <p className="mt-1 truncate text-body font-semibold text-text-primary">
                {latestUnfinished.name}
              </p>
              <p className="text-meta text-text-secondary">
                {t("history.answered", {
                  a: latestUnfinished.stats.answered,
                  t: latestUnfinished.stats.total,
                })}{" "}
                · {formatDate(latestUnfinished.startedAt, lang)}
              </p>
            </div>
            <ButtonLink
              href={`/sessions/${latestUnfinished.id}`}
              variant="primary"
              className="w-full shrink-0 sm:w-auto"
            >
              {t("history.resumeCta")} →
            </ButtonLink>
          </div>
        ) : null}

        {/* 2. Top Summary KPI Strip */}
        {!isInitialLoading && activeSessions.length > 0 ? (
          <section
            aria-label={t("history.title")}
            className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4"
          >
            <div className="rounded-card border border-border bg-surface-1 p-3.5 shadow-card">
              <p className="text-caption font-medium text-text-tertiary">{t("history.kpiTotalSessions")}</p>
              <p className="mt-1 font-display text-h2 font-bold tabular-nums text-text-primary">
                {total}
              </p>
            </div>
            <div className="rounded-card border border-border bg-surface-1 p-3.5 shadow-card">
              <p className="text-caption font-medium text-text-tertiary">{t("history.kpiQuestionsAnswered")}</p>
              <p className="mt-1 font-display text-h2 font-bold tabular-nums text-text-primary">
                {totalAnswered}
              </p>
            </div>
            <div className="rounded-card border border-border bg-surface-1 p-3.5 shadow-card">
              <p className="text-caption font-medium text-text-tertiary">{t("history.kpiAvgAccuracy")}</p>
              <p className={cx("mt-1 font-display text-h2 font-bold tabular-nums", avgAccuracyTone.text)}>
                {avgAccuracyPct === null ? "—" : `${avgAccuracyPct} %`}
              </p>
            </div>
            {inProgressCount > 0 ? (
              <button
                type="button"
                onClick={() =>
                  setStatusFilter((prev) => (prev === "in_progress" ? "all" : "in_progress"))
                }
                aria-pressed={statusFilter === "in_progress"}
                aria-label={t("history.kpiFilterInProgress")}
                className={cx(
                  "rounded-card border p-3.5 text-left shadow-card transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                  statusFilter === "in_progress"
                    ? "border-accent-qcm bg-accent-qcm/12"
                    : "border-border bg-surface-1 hover:border-border-strong hover:bg-surface-2"
                )}
              >
                <p className="flex items-center gap-1.5 text-caption font-medium text-text-tertiary">
                  <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent-qcm" aria-hidden />
                  <span>{t("history.kpiInProgress")}</span>
                </p>
                <p className="mt-1 font-display text-h2 font-bold tabular-nums text-accent-soft">
                  {inProgressCount}
                </p>
              </button>
            ) : (
              <div className="rounded-card border border-border bg-surface-1 p-3.5 shadow-card">
                <p className="text-caption font-medium text-text-tertiary">{t("history.kpiInProgress")}</p>
                <p className="mt-1 font-display text-h2 font-bold tabular-nums text-text-tertiary">0</p>
              </div>
            )}
          </section>
        ) : null}

        {/* 3. Score Trend Sparkline Card (>= 3 completed sessions with valid score) */}
        {!isInitialLoading && sparklinePoints.length >= 3 ? (
          <ScoreSparklineCard
            points={sparklinePoints}
            title={t("history.trendTitle")}
            subtitle={t("history.trendSubtitle", { count: sparklinePoints.length })}
            ariaLabel={t("history.trendAria")}
          />
        ) : null}

        {/* 4. Smart Controls Bar */}
        <div className="mt-4 flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-3.5 shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Mode tabs */}
            <div className="flex flex-1 flex-wrap gap-1.5 sm:flex-none" role="group" aria-label={t("history.filterMode")}>
              {(
                [
                  { value: "", labelKey: "history.tabAll" },
                  { value: "practice", labelKey: "history.tabPractice" },
                  { value: "exam", labelKey: "history.tabExams" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.labelKey}
                  type="button"
                  onClick={() => handleModeChange(tab.value)}
                  aria-pressed={modeFilter === tab.value}
                  className={cx(
                    "inline-flex min-h-touch-target flex-1 items-center justify-center rounded-pill border px-3.5 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:flex-none",
                    modeFilter === tab.value
                      ? "border-accent-qcm bg-accent-qcm/15 text-text-primary"
                      : "border-border bg-surface-2 text-text-secondary hover:border-border-strong hover:text-text-primary"
                  )}
                >
                  {t(tab.labelKey)}
                </button>
              ))}
            </div>

            {/* Grouping toggle */}
            <div className="flex items-center gap-1 rounded-pill border border-border bg-surface-2 p-0.5" role="group" aria-label={t("history.groupToggleAria")}>
              {(
                [
                  { value: "date", labelKey: "history.groupByDate" },
                  { value: "curriculum", labelKey: "history.groupByCurriculum" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setGroupMode(opt.value)}
                  aria-pressed={groupMode === opt.value}
                  className={cx(
                    "inline-flex min-h-[36px] items-center rounded-pill px-3 text-caption font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                    groupMode === opt.value
                      ? "bg-surface-1 text-text-primary shadow-sm"
                      : "text-text-secondary hover:text-text-primary"
                  )}
                >
                  {t(opt.labelKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            {/* Search input (16px on mobile to avoid iOS zoom) */}
            <div className="relative min-w-0 flex-1">
              <Icon
                name="search"
                size={16}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("history.searchPlaceholder")}
                aria-label={t("history.searchPlaceholder")}
                className="min-h-touch-target w-full rounded-control border border-border bg-surface-2 pl-9 pr-9 text-[16px] text-text-primary placeholder:text-text-tertiary focus:border-accent-primary focus:outline-none sm:text-meta"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label={t("history.searchClear")}
                  className="absolute right-1.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-pill text-text-tertiary hover:bg-surface-3 hover:text-text-primary"
                >
                  <Icon name="close" size={14} />
                </button>
              ) : null}
            </div>

            {/* Status pills */}
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("history.filterStatus")}>
              {(
                [
                  { value: "all", labelKey: "history.statusAll" },
                  { value: "in_progress", labelKey: "history.statusInProgress" },
                  { value: "completed", labelKey: "history.statusCompleted" },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.value}
                  type="button"
                  onClick={() => setStatusFilter(pill.value)}
                  aria-pressed={statusFilter === pill.value}
                  className={cx(
                    "inline-flex min-h-touch-target items-center rounded-pill border px-3 text-caption font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                    statusFilter === pill.value
                      ? "border-accent-primary/50 bg-accent-primary/12 text-accent-soft"
                      : "border-border bg-surface-2 text-text-secondary hover:border-border-strong hover:text-text-primary"
                  )}
                >
                  {t(pill.labelKey)}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Error banner (preserves already-loaded sessions and retries exact failed page) */}
        {error ? (
          <ErrorState className="mt-4" message={error} onRetry={handleRetry} />
        ) : null}

        {/* Initial loading skeleton */}
        {isInitialLoading ? (
          <div className="mt-4 flex flex-col gap-3" aria-busy="true">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <LoadingSkeleton key={i} className="h-20 w-full rounded-card" />
              ))}
            </div>
            {[0, 1, 2].map((i) => (
              <LoadingSkeleton key={i} className="h-32 w-full rounded-card" />
            ))}
          </div>
        ) : null}

        {/* Empty state (no sessions on server for selected mode) */}
        {isEmpty ? (
          <div className="mt-section-gap">
            <EmptyState
              title={t(modeFilter === "exam" ? "history.emptyExam" : "history.emptySessions")}
              description={t(modeFilter === "exam" ? "history.emptyExamDesc" : "history.emptySessionsDesc")}
              action={{ label: t("dashboard.createQcm"), href: "/qcm" }}
            />
          </div>
        ) : null}

        {/* Filtered-empty state */}
        {isFilteredEmpty ? (
          <div className="mt-4 rounded-card border border-border bg-surface-1 p-6 text-center shadow-card">
            <p className="font-display text-h3 font-semibold text-text-primary">
              {t("history.emptyFilteredTitle")}
            </p>
            <p className="mt-1 text-meta text-text-secondary">{t("history.emptyFilteredDesc")}</p>
            {hasClientFilter ? (
              <Button
                variant="outline"
                onClick={() => {
                  setStatusFilter("all");
                  setSearchQuery("");
                }}
                className="mt-4"
              >
                {t("history.resetFilters")}
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* Grouped session cards */}
        {!isInitialLoading &&
          groups.map(([groupLabel, groupSessions]) => {
            let groupAnswered = 0;
            let groupCorrect = 0;
            for (const s of groupSessions) {
              if (s.stats.correct !== null) {
                groupAnswered += s.stats.answered;
                groupCorrect += s.stats.correct;
              }
            }
            const groupAccLabel = formatAccuracy(
              groupAnswered,
              groupAnswered > 0 ? groupCorrect : null
            );

            return (
              <section key={groupLabel} aria-label={groupLabel} className="mt-section-gap first:mt-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="font-display text-h3 font-semibold text-text-primary">
                    {groupLabel}
                  </h2>
                  <p className="text-meta tabular-nums text-text-tertiary">
                    {t(groupSessions.length === 1 ? "history.groupOne" : "history.groupMany", {
                      count: groupSessions.length,
                    })}
                    {" · "}
                    {groupAccLabel} {t("history.groupOverall")}
                  </p>
                </div>

                <ul className="mt-3 flex flex-col gap-3">
                  {groupSessions.map((session) => {
                    const completed = session.completedAt !== null;
                    const examHidden = session.stats.correct === null;
                    const displayPct =
                      completed && session.score !== null
                        ? Math.round(session.score)
                        : accuracyPct(session.stats.answered, session.stats.correct);
                    const tone = scoreToneClass(examHidden ? null : displayPct);
                    const duration = formatDuration(session.startedAt, session.completedAt, t);
                    const progressPct =
                      session.stats.total > 0
                        ? Math.round((session.stats.answered / session.stats.total) * 100)
                        : 0;
                    const isUnitsExpanded = Boolean(expandedUnits[session.id]);
                    const visibleUnits = isUnitsExpanded
                      ? session.units
                      : session.units.slice(0, COLLAPSED_UNITS_LIMIT);
                    const hiddenUnitCount = session.units.length - visibleUnits.length;

                    return (
                      <Card as="li" key={session.id} className="flex flex-col gap-3">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={cx(
                                  "inline-flex items-center rounded-pill border px-2 py-0.5 text-[11px] font-semibold",
                                  session.mode === "exam"
                                    ? "border-accent-secondary/40 bg-accent-secondary/12 text-accent-soft"
                                    : "border-accent-qcm/40 bg-accent-qcm/12 text-accent-soft"
                                )}
                              >
                                {session.mode === "exam"
                                  ? t("builder.nameExam")
                                  : t("builder.namePractice")}
                              </span>

                              {completed ? (
                                <span className="inline-flex items-center gap-1 rounded-pill border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  {t("history.done")}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 rounded-pill border border-amber-500/40 bg-amber-500/12 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                                  <span
                                    className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500"
                                    aria-hidden
                                  />
                                  {t("dashboard.inProgress")}
                                </span>
                              )}

                              {duration ? (
                                <span className="inline-flex items-center rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium tabular-nums text-text-secondary">
                                  {duration}
                                </span>
                              ) : null}
                            </div>

                            <p className="mt-1.5 break-words text-body font-semibold text-text-primary">
                              {session.name}
                            </p>
                            <p className="mt-0.5 text-caption text-text-tertiary">
                              {formatDate(session.startedAt, lang)}
                            </p>
                          </div>

                          {/* Right score / accuracy pill */}
                          <div className="flex shrink-0 items-center sm:flex-col sm:items-end">
                            <span
                              className={cx(
                                "inline-flex items-center rounded-pill border px-3 py-1 font-display text-meta font-bold tabular-nums",
                                tone.badge
                              )}
                            >
                              {examHidden
                                ? t("history.examHiddenScore")
                                : displayPct === null
                                  ? "—"
                                  : `${displayPct} %`}
                            </span>
                          </div>
                        </div>

                        {/* Progress bar */}
                        <div>
                          <div className="mb-1 flex items-center justify-between text-caption text-text-secondary">
                            <span>
                              {t("history.answered", {
                                a: session.stats.answered,
                                t: session.stats.total,
                              })}
                            </span>
                            <span className="tabular-nums text-text-tertiary">{progressPct} %</span>
                          </div>
                          <ProgressBar
                            value={progressPct}
                            label={t("history.answered", {
                              a: session.stats.answered,
                              t: session.stats.total,
                            })}
                            tone={completed ? "success" : "primary"}
                          />
                        </div>

                        {/* Collapsible per-unit breakdown */}
                        {session.units.length > 0 ? (
                          <div className="border-t border-border pt-2.5">
                            <ul className="flex flex-col gap-1.5">
                              {visibleUnits.map((unit) => (
                                <li
                                  key={unit.unitId}
                                  className="flex flex-wrap items-baseline justify-between gap-2 text-meta"
                                >
                                  <span className="min-w-0 text-text-secondary">
                                    {unit.unitName}{" "}
                                    <span className="text-text-tertiary">— {unit.moduleName}</span>
                                  </span>
                                  <span className="shrink-0 tabular-nums text-text-tertiary">
                                    {unit.answered}/{unit.total} ·{" "}
                                    {formatAccuracy(unit.answered, unit.correct)}
                                  </span>
                                </li>
                              ))}
                            </ul>

                            {session.units.length > COLLAPSED_UNITS_LIMIT ? (
                              <button
                                type="button"
                                onClick={() => toggleUnitsExpanded(session.id)}
                                className="mt-2 inline-flex min-h-[36px] items-center rounded-control px-2 text-caption font-semibold text-accent-soft transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                              >
                                {isUnitsExpanded
                                  ? t("history.unitsShowLess")
                                  : t(
                                      hiddenUnitCount === 1
                                        ? "history.unitsShowMore"
                                        : "history.unitsShowMorePlural",
                                      { count: hiddenUnitCount }
                                    )}
                              </button>
                            ) : null}
                          </div>
                        ) : null}

                        {/* Action row */}
                        <div className="flex items-center justify-end pt-0.5">
                          <ButtonLink
                            href={
                              completed
                                ? `/sessions/${session.id}/results`
                                : `/sessions/${session.id}`
                            }
                            variant={completed ? "outline" : "primary"}
                            className="w-full sm:w-auto"
                          >
                            {completed ? t("history.review") : `${t("history.continue")} →`}
                          </ButtonLink>
                        </div>
                      </Card>
                    );
                  })}
                </ul>
              </section>
            );
          })}

        {hasMore ? (
          <div className="mt-4 flex justify-center">
            <Button
              variant="outline"
              width="full-mobile"
              onClick={() => void loadMore(page + 1)}
              disabled={isLoadingMore}
            >
              {isLoadingMore ? t("common.loadingMore") : t("history.loadMore")}
            </Button>
          </div>
        ) : null}
      </>
    </PageShell>
  );
}
