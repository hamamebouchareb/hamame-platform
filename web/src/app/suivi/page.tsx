"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, readinessLabel, type UiLanguage } from "@/lib/i18n";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useApiResource } from "@/lib/useApiResource";
import { useApiList } from "@/lib/useApiList";
import { cx } from "@/lib/cx";
import {
  Card,
  EmptyState,
  ErrorState,
  LoadingSkeleton,
  MetricCard,
  PageShell,
  ProgressBar,
  WeeklyActivity,
} from "@/components";
import type {
  CurriculumModule,
  ExamReadiness,
  ProgressSummary,
  QcmStats,
  Year,
} from "@/lib/types";

/** Mobile-accessible click/tap-toggleable tooltip popover (closes on second tap, Esc, or outside click). */
function InfoTooltip({ tooltip, className }: { tooltip: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent | TouchEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <span ref={containerRef} className={cx("relative inline-flex items-center", className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={tooltip}
        className={cx(
          "inline-flex h-6 w-6 items-center justify-center rounded-pill border text-[11px] font-bold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
          open
            ? "border-accent-primary bg-accent-primary text-on-accent"
            : "border-border bg-surface-3 text-text-tertiary hover:bg-surface-2 hover:text-text-secondary"
        )}
      >
        ?
      </button>
      {open ? (
        <span
          role="tooltip"
          className="absolute bottom-full left-0 z-30 mb-2 w-60 max-w-[calc(100vw-3rem)] rounded-panel border border-border-strong bg-surface-2 px-3 py-2 text-caption leading-snug text-text-primary shadow-card-lg"
        >
          {tooltip}
        </span>
      ) : null}
    </span>
  );
}

/** Crisp SVG circular progress ring (0–100), color-coded by readiness band. */
function ReadinessRing({ score }: { score: number }) {
  const clamped = Math.min(100, Math.max(0, score));
  const size = 120;
  const strokeWidth = 10;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - clamped / 100);

  const strokeColor =
    clamped >= 75
      ? "var(--color-success)"
      : clamped >= 50
        ? "var(--color-accent-primary)"
        : "var(--color-warning)";

  return (
    <div className="relative flex h-[120px] w-[120px] shrink-0 items-center justify-center">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--color-surface-3)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          style={{ transition: "stroke-dashoffset 400ms cubic-bezier(0.4, 0, 0.2, 1)" }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="font-display text-kpi font-bold leading-none tabular-nums text-text-primary">
          {clamped}
        </span>
        <span className="mt-0.5 text-caption font-medium text-text-tertiary">/ 100</span>
      </div>
    </div>
  );
}

function formatDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleString(localeFor(lang), { dateStyle: "medium", timeStyle: "short" });
}

function formatDurationShort(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins === 0) return `${rem}s`;
  return `${mins}m ${rem.toString().padStart(2, "0")}s`;
}

interface ModulePerformance {
  moduleId: string;
  moduleName: string;
  yearId: string;
  yearLabel: string;
  totalLessons: number;
  completedLessons: number;
  completionPercentage: number;
  answered: number;
  correct: number;
  incorrect: number;
  accuracy: number | null;
}

type ModuleFilter = "all" | "weak" | "progress" | "mastered" | "unpracticed";
type ModuleSort = "priority" | "best" | "most_practiced" | "program";
type ActivityFilter = "all" | "session" | "lesson";

export default function SuiviPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();
  const canFetch = isHydrated && !!user;

  // 4 core parallel endpoints — zero N+1 waterfall when user.facultyId && user.yearId are set.
  const progress = useApiResource<ProgressSummary>(canFetch ? "/progress/me" : null);
  const readiness = useApiResource<ExamReadiness>(canFetch ? "/progress/readiness" : null);
  const qcmStats = useApiResource<QcmStats>(canFetch ? "/progress/qcm-stats" : null);
  const performance = useApiResource<{ modules: ModulePerformance[] }>(
    canFetch ? "/progress/by-module" : null
  );

  // Fallback curriculum discovery ONLY when user has a facultyId without a yearId.
  const needsFacultyFallback = canFetch && Boolean(user?.facultyId) && !user?.yearId;
  const fallbackYears = useApiResource<{ years: Year[] }>(
    needsFacultyFallback ? `/faculties/${user!.facultyId}/years` : null
  );
  const fallbackYearList = useMemo(() => fallbackYears.data?.years ?? [], [fallbackYears.data]);
  const fallbackModulePaths = useMemo(
    () => (needsFacultyFallback ? fallbackYearList.map((y) => `/years/${y.id}/modules`) : []),
    [needsFacultyFallback, fallbackYearList]
  );
  const { data: fallbackModuleBatches, isLoading: fallbackModulesLoading } = useApiList<{
    modules: CurriculumModule[];
  }>(fallbackModulePaths.length > 0 ? fallbackModulePaths : null);

  // Unified module list: primary from /progress/by-module, fallback to faculty years/modules.
  const unifiedModules = useMemo<ModulePerformance[]>(() => {
    const perf = performance.data?.modules ?? [];
    if (perf.length > 0) return perf;
    if (!needsFacultyFallback) return [];
    const list: ModulePerformance[] = [];
    fallbackYearList.forEach((yr, idx) => {
      const mods = fallbackModuleBatches[idx]?.modules ?? [];
      for (const mod of mods) {
        list.push({
          moduleId: mod.id,
          moduleName: mod.name,
          yearId: yr.id,
          yearLabel: yr.label,
          totalLessons: mod._count?.lessons ?? 0,
          completedLessons: 0,
          completionPercentage: 0,
          answered: 0,
          correct: 0,
          incorrect: 0,
          accuracy: null,
        });
      }
    });
    return list;
  }, [performance.data, needsFacultyFallback, fallbackYearList, fallbackModuleBatches]);

  // Interactive module mastery filter & sort state
  const [moduleFilter, setModuleFilter] = useState<ModuleFilter>("all");
  const [moduleSort, setModuleSort] = useState<ModuleSort>("priority");
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>("all");

  const filteredModules = useMemo(() => {
    const filtered = unifiedModules.filter((mod) => {
      switch (moduleFilter) {
        case "weak":
          return mod.accuracy !== null && mod.accuracy < 60;
        case "progress":
          return mod.accuracy !== null && mod.accuracy >= 60 && mod.accuracy < 80;
        case "mastered":
          return mod.accuracy !== null && mod.accuracy >= 80;
        case "unpracticed":
          return mod.answered === 0;
        default:
          return true;
      }
    });

    if (moduleSort === "program") return filtered;

    return [...filtered].sort((a, b) => {
      if (moduleSort === "priority") {
        // Practiced modules with lowest accuracy first, then unpracticed
        const aPracticed = a.accuracy !== null;
        const bPracticed = b.accuracy !== null;
        if (aPracticed && bPracticed) return (a.accuracy ?? 0) - (b.accuracy ?? 0);
        if (aPracticed !== bPracticed) return aPracticed ? -1 : 1;
        return a.completionPercentage - b.completionPercentage;
      }
      if (moduleSort === "best") {
        const aAcc = a.accuracy ?? -1;
        const bAcc = b.accuracy ?? -1;
        return bAcc - aAcc;
      }
      // most_practiced
      return b.answered - a.answered;
    });
  }, [unifiedModules, moduleFilter, moduleSort]);

  const moduleCounts = useMemo(() => {
    let weak = 0;
    let inProgress = 0;
    let mastered = 0;
    let unpracticed = 0;
    for (const mod of unifiedModules) {
      if (mod.answered === 0) unpracticed++;
      else if (mod.accuracy !== null && mod.accuracy < 60) weak++;
      else if (mod.accuracy !== null && mod.accuracy < 80) inProgress++;
      else if (mod.accuracy !== null && mod.accuracy >= 80) mastered++;
    }
    return { all: unifiedModules.length, weak, progress: inProgress, mastered, unpracticed };
  }, [unifiedModules]);

  const filteredActivity = useMemo(() => {
    const items = progress.data?.recentActivity ?? [];
    if (activityFilter === "all") return items;
    return items.filter((item) => item.type === activityFilter);
  }, [progress.data, activityFilter]);

  const modulesLoading =
    performance.isLoading || (needsFacultyFallback && (fallbackYears.isLoading || fallbackModulesLoading));
  const readinessData = readiness.data && !readiness.data.insufficientData ? readiness.data : null;
  const recommendedNext = readiness.data?.recommendedNextSession ?? null;
  const dailyGoal = progress.data?.dailyGoal;
  const dailyGoalPct =
    dailyGoal && dailyGoal.dailyGoalMinutes > 0
      ? Math.min(100, Math.round((dailyGoal.minutesStudiedToday / dailyGoal.dailyGoalMinutes) * 100))
      : 0;

  const qcmTotalAnswered = qcmStats.data?.totalQuestionsAnswered ?? 0;
  const qcmCorrect = qcmStats.data?.correctCount ?? 0;
  const qcmIncorrect = qcmStats.data?.incorrectCount ?? 0;
  const qcmGradedTotal = qcmCorrect + qcmIncorrect;
  const qcmCorrectPct = qcmGradedTotal > 0 ? Math.round((qcmCorrect / qcmGradedTotal) * 100) : 0;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      loadingLabel={t("common.loading")}
    >
      {(authed) => (
        <>
          {/* Hero */}
          <section aria-label={t("suivi.heroAria")} className="mx-auto max-w-3xl text-center">
            <p className="text-meta font-medium uppercase tracking-wide text-accent-soft">
              {t("suivi.heroKicker")}
            </p>
            <h1 className="mt-2 font-display text-h1 font-bold leading-tight text-text-primary md:text-hero">
              {t("suivi.heroTitle")}
            </h1>
            <p className="mx-auto mt-3 max-w-xl text-body text-text-secondary">
              {t("suivi.heroSubtitle")}
            </p>
          </section>

          {/* 1. Overview metrics + Daily Study Goal */}
          <section
            aria-label={t("suivi.metricsAria")}
            className="mx-auto mt-section-gap flex max-w-5xl flex-col gap-card-gap"
          >
            <div className="grid grid-cols-2 gap-card-gap md:grid-cols-4">
              <MetricCard
                label={t("suivi.streakDays")}
                value={progress.data?.streak.currentStreakDays ?? 0}
                subtitle={t("suivi.streakRecord", {
                  days: progress.data?.streak.longestStreakDays ?? 0,
                })}
                loading={progress.isLoading}
                error={progress.error ? t("suivi.streakError") : null}
                onRetry={progress.refetch}
                tone="primary"
              />
              <MetricCard
                label={t("suivi.accuracy")}
                value={
                  progress.data?.accuracy !== null && progress.data?.accuracy !== undefined
                    ? `${progress.data.accuracy}%`
                    : "—"
                }
                subtitle={t("suivi.accuracySubtitle")}
                loading={progress.isLoading}
                error={progress.error ? t("suivi.accuracyError") : null}
                onRetry={progress.refetch}
                tone="primary"
              />
              <MetricCard
                label={t("suivi.avgScore")}
                value={
                  progress.data?.averageScore !== null && progress.data?.averageScore !== undefined
                    ? `${progress.data.averageScore}%`
                    : "—"
                }
                subtitle={t("suivi.avgScoreSubtitle")}
                loading={progress.isLoading}
                error={progress.error ? t("suivi.scoreError") : null}
                onRetry={progress.refetch}
                tone="qcm"
              />
              <MetricCard
                label={t("suivi.sessionsDone")}
                value={progress.data?.totalCompletedSessions ?? 0}
                subtitle={t("common.total")}
                loading={progress.isLoading}
                error={progress.error ? t("suivi.sessionsError") : null}
                onRetry={progress.refetch}
                tone="library"
              />
            </div>

            {dailyGoal ? (
              <Card className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-meta font-semibold text-text-primary">
                      {t("suivi.dailyGoalTitle")}
                    </p>
                    {dailyGoal.goalMet ? (
                      <span className="rounded-pill border border-success/50 bg-success/15 px-2.5 py-0.5 text-caption font-semibold text-success">
                        ✓ {t("suivi.dailyGoalMet")}
                      </span>
                    ) : null}
                    <span className="ml-auto text-meta font-semibold tabular-nums text-text-secondary">
                      {dailyGoal.minutesStudiedToday} / {dailyGoal.dailyGoalMinutes} min
                    </span>
                  </div>
                  <ProgressBar
                    className="mt-2"
                    value={dailyGoalPct}
                    label={t("suivi.dailyGoalTitle")}
                    tone={dailyGoal.goalMet ? "success" : "primary"}
                  />
                </div>
              </Card>
            ) : null}
          </section>

          {/* 2. Exam Readiness Gauge + Recommended Next Step */}
          <section
            aria-label={t("suivi.examPrep")}
            className="mx-auto mt-section-gap max-w-5xl"
          >
            <h2 className="font-display text-h2 font-semibold text-text-primary">
              {t("suivi.examPrep")}
            </h2>

            {readiness.isLoading ? (
              <div className="mt-4">
                <LoadingSkeleton className="h-44 w-full rounded-card" ariaLabel={t("common.loading")} />
              </div>
            ) : readiness.error ? (
              <ErrorState
                className="mt-4"
                message={readiness.error}
                onRetry={readiness.refetch}
              />
            ) : (
              <div className="mt-4 flex flex-col gap-card-gap">
                {readinessData ? (
                  <Card accentTone="suivi">
                    <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-center">
                      <div className="flex flex-col items-center gap-2">
                        <ReadinessRing score={readinessData.score ?? 0} />
                        <span className="rounded-pill border border-accent-suivi/40 bg-accent-suivi/15 px-3 py-0.5 text-caption font-semibold text-accent-soft">
                          {readinessLabel(lang, readinessData.label)}
                        </span>
                      </div>

                      <ul className="flex w-full min-w-0 flex-1 flex-col gap-3.5">
                        <li className="flex flex-col gap-1.5">
                          <div className="flex items-center gap-1.5 text-meta text-text-secondary">
                            <InfoTooltip tooltip={t("suivi.accuracyTip")} />
                            <span className="font-medium text-text-primary">{t("suivi.recentAccuracy")}</span>
                            <span className="text-caption text-text-tertiary">{t("suivi.recentAccuracyHint")}</span>
                            <span className="ml-auto font-semibold tabular-nums text-text-primary">
                              {readinessData.components.recentAccuracy ?? 0}%
                            </span>
                          </div>
                          <ProgressBar
                            value={readinessData.components.recentAccuracy ?? 0}
                            tone="primary"
                            label={t("suivi.recentAccuracy")}
                          />
                        </li>

                        <li className="flex flex-col gap-1.5">
                          <div className="flex items-center gap-1.5 text-meta text-text-secondary">
                            <InfoTooltip tooltip={t("suivi.coverageTip")} />
                            <span className="font-medium text-text-primary">{t("suivi.coverage")}</span>
                            <span className="text-caption text-text-tertiary">{t("suivi.coverageHint")}</span>
                            <span className="ml-auto font-semibold tabular-nums text-text-primary">
                              {readinessData.components.curriculumCoverage}%
                            </span>
                          </div>
                          <ProgressBar
                            value={readinessData.components.curriculumCoverage}
                            tone="secondary"
                            label={t("suivi.coverage")}
                          />
                        </li>

                        <li className="flex flex-col gap-1.5">
                          <div className="flex items-center gap-1.5 text-meta text-text-secondary">
                            <InfoTooltip tooltip={t("suivi.consistencyTip")} />
                            <span className="font-medium text-text-primary">{t("suivi.consistency")}</span>
                            <span className="text-caption text-text-tertiary">{t("suivi.consistencyHint")}</span>
                            <span className="ml-auto font-semibold tabular-nums text-text-primary">
                              {readinessData.components.consistency}%
                            </span>
                          </div>
                          <ProgressBar
                            value={readinessData.components.consistency}
                            tone="primary"
                            label={t("suivi.consistency")}
                          />
                        </li>
                      </ul>
                    </div>

                    <p className="mt-4 border-t border-border/60 pt-3 text-caption text-text-tertiary">
                      {t("suivi.compositeNote")}
                    </p>
                  </Card>
                ) : (
                  <EmptyState
                    title={t("suivi.insufficientTitle")}
                    description={t("suivi.insufficientDesc", {
                      min: readiness.data?.minAttemptsRequired ?? 5,
                    })}
                    action={{ label: t("suivi.startSession"), href: "/qcm" }}
                  />
                )}

                {recommendedNext ? (
                  <Card className="border-accent-qcm/45 bg-gradient-to-r from-accent-qcm/12 via-surface-1 to-surface-1">
                    <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
                      <div className="min-w-0">
                        <p className="text-caption font-semibold uppercase tracking-wide text-accent-soft">
                          ✦ {t("suivi.recommendedNextTitle")}
                        </p>
                        <p className="mt-1 font-display text-body font-bold text-text-primary">
                          {recommendedNext.moduleName}{" "}
                          <span className="font-normal text-text-tertiary">→</span>{" "}
                          <span className="text-accent-soft">{recommendedNext.unitName}</span>
                        </p>
                      </div>
                      <Link
                        href="/qcm"
                        className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-control bg-accent-qcm px-4 text-meta font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110"
                      >
                        {t("suivi.recommendedNextCta")}
                      </Link>
                    </div>
                  </Card>
                ) : null}
              </div>
            )}
          </section>

          {/* 3. QCM Deep-Dive Strip */}
          <section
            aria-label={t("suivi.qcmDeepDiveAria")}
            className="mx-auto mt-section-gap max-w-5xl"
          >
            <h2 className="font-display text-h2 font-semibold text-text-primary">
              {t("suivi.qcmDeepDiveTitle")}
            </h2>
            {qcmStats.isLoading ? (
              <div className="mt-4">
                <LoadingSkeleton className="h-28 w-full rounded-card" ariaLabel={t("common.loading")} />
              </div>
            ) : qcmStats.error ? (
              <ErrorState
                className="mt-4"
                message={qcmStats.error}
                onRetry={qcmStats.refetch}
              />
            ) : qcmStats.data ? (
              <Card className="mt-4">
                <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                  <div>
                    <p className="text-caption text-text-tertiary">{t("suivi.qcmTotalAnswered")}</p>
                    <p className="mt-1 font-display text-h2 font-bold tabular-nums text-text-primary">
                      {qcmTotalAnswered}
                    </p>
                  </div>
                  <div>
                    <p className="text-caption text-text-tertiary">{t("suivi.qcmRecent20")}</p>
                    <p className="mt-1 font-display text-h2 font-bold tabular-nums text-accent-soft">
                      {qcmStats.data.accuracyRecent20 !== null ? `${qcmStats.data.accuracyRecent20}%` : "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-caption text-text-tertiary">{t("suivi.qcmMockExams")}</p>
                    <p className="mt-1 font-display text-h2 font-bold tabular-nums text-text-primary">
                      {qcmStats.data.mockExamsCompleted}
                    </p>
                  </div>
                  <div>
                    <p className="text-caption text-text-tertiary">{t("suivi.qcmAvgDuration")}</p>
                    <p className="mt-1 font-display text-h2 font-bold tabular-nums text-text-primary">
                      {qcmStats.data.averageSessionDurationSeconds > 0
                        ? formatDurationShort(qcmStats.data.averageSessionDurationSeconds)
                        : "—"}
                    </p>
                  </div>
                </div>

                {/* Segmented green/red correct vs incorrect ratio bar */}
                {qcmGradedTotal > 0 ? (
                  <div className="mt-4 border-t border-border/60 pt-3">
                    <div className="mb-1.5 flex items-center justify-between text-caption">
                      <span className="font-semibold text-success">
                        ✓ {t("suivi.qcmCorrectCount", { count: qcmCorrect, pct: qcmCorrectPct })}
                      </span>
                      <span className="font-semibold text-danger">
                        ✕ {t("suivi.qcmIncorrectCount", { count: qcmIncorrect, pct: 100 - qcmCorrectPct })}
                      </span>
                    </div>
                    <div
                      className="flex h-2.5 w-full overflow-hidden rounded-pill bg-surface-3"
                      role="img"
                      aria-label={t("suivi.qcmRatioAria", { correct: qcmCorrect, incorrect: qcmIncorrect })}
                    >
                      <div
                        className="h-full bg-success transition-[width] duration-300"
                        style={{ width: `${qcmCorrectPct}%` }}
                      />
                      <div
                        className="h-full bg-danger transition-[width] duration-300"
                        style={{ width: `${100 - qcmCorrectPct}%` }}
                      />
                    </div>
                  </div>
                ) : null}
              </Card>
            ) : null}
          </section>

          {/* 4. Unified Interactive Module Mastery Section */}
          <section
            aria-label={t("suivi.moduleMasteryTitle")}
            className="mx-auto mt-section-gap max-w-5xl"
          >
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="font-display text-h2 font-semibold text-text-primary">
                  {t("suivi.moduleMasteryTitle")}
                </h2>
                <p className="mt-1 text-meta text-text-secondary">
                  {t("suivi.moduleMasteryDesc")}
                </p>
              </div>

              {unifiedModules.length > 0 ? (
                <div className="flex items-center gap-2">
                  <label htmlFor="suivi-module-sort" className="sr-only">
                    {t("suivi.sortLabel")}
                  </label>
                  <select
                    id="suivi-module-sort"
                    value={moduleSort}
                    onChange={(e) => setModuleSort(e.target.value as ModuleSort)}
                    className="min-h-touch-target rounded-input border border-border bg-surface-2 px-3 py-2 text-meta font-medium text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
                  >
                    <option value="priority">{t("suivi.sortPriority")}</option>
                    <option value="best">{t("suivi.sortBest")}</option>
                    <option value="most_practiced">{t("suivi.sortMostPracticed")}</option>
                    <option value="program">{t("suivi.sortProgram")}</option>
                  </select>
                </div>
              ) : null}
            </div>

            {/* Filter pills */}
            {unifiedModules.length > 0 ? (
              <div
                className="mt-3 flex flex-wrap gap-1.5"
                role="group"
                aria-label={t("suivi.filterModulesAria")}
              >
                {(
                  [
                    { id: "all", label: t("suivi.filterAll"), count: moduleCounts.all },
                    { id: "weak", label: t("suivi.filterWeak"), count: moduleCounts.weak },
                    { id: "progress", label: t("suivi.filterProgress"), count: moduleCounts.progress },
                    { id: "mastered", label: t("suivi.filterMastered"), count: moduleCounts.mastered },
                    { id: "unpracticed", label: t("suivi.filterUnpracticed"), count: moduleCounts.unpracticed },
                  ] as Array<{ id: ModuleFilter; label: string; count: number }>
                ).map((pill) => {
                  const active = moduleFilter === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setModuleFilter(pill.id)}
                      className={cx(
                        "inline-flex h-9 items-center gap-1.5 rounded-pill border px-3 text-caption font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring",
                        active
                          ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                          : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                      )}
                    >
                      <span>{pill.label}</span>
                      <span className="rounded-pill bg-surface-3 px-1.5 py-0.5 text-[10px] tabular-nums text-text-tertiary">
                        {pill.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {modulesLoading ? (
              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2" aria-busy="true">
                {[0, 1, 2, 3].map((i) => (
                  <LoadingSkeleton key={i} className="h-36 w-full rounded-card" />
                ))}
              </div>
            ) : performance.error ? (
              <ErrorState
                className="mt-4"
                message={performance.error}
                onRetry={performance.refetch}
              />
            ) : unifiedModules.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  title={authed.yearId ? t("suivi.noModules") : t("suivi.noTrack")}
                  description={authed.yearId ? t("suivi.noModulesDesc") : t("suivi.noTrackDesc")}
                  action={
                    authed.yearId
                      ? { label: t("suivi.startSession"), href: "/qcm" }
                      : { label: t("suivi.chooseTrack"), href: "/faculties" }
                  }
                />
              </div>
            ) : filteredModules.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  title={t("suivi.filterEmptyTitle")}
                  description={t("suivi.filterEmptyDesc")}
                  action={{
                    label: t("notes.clearFilters"),
                    onClick: () => setModuleFilter("all"),
                  }}
                />
              </div>
            ) : (
              <ul className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredModules.map((mod) => {
                  const statusBadge =
                    mod.answered === 0
                      ? { label: t("suivi.statusUnpracticed"), cls: "border-border bg-surface-2 text-text-tertiary" }
                      : mod.accuracy !== null && mod.accuracy >= 80
                        ? { label: t("suivi.statusMastered"), cls: "border-success/50 bg-success/15 text-success" }
                        : mod.accuracy !== null && mod.accuracy >= 60
                          ? { label: t("suivi.statusProgress"), cls: "border-accent-primary/45 bg-accent-primary/15 text-accent-soft" }
                          : { label: t("suivi.statusWeak"), cls: "border-danger/50 bg-danger/15 text-danger" };

                  return (
                    <Card as="li" key={mod.moduleId} className="flex flex-col gap-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate font-display text-body font-bold text-text-primary">
                            {mod.moduleName}
                          </h3>
                          {mod.yearLabel ? (
                            <p className="text-caption text-text-tertiary">{mod.yearLabel}</p>
                          ) : null}
                        </div>
                        <span
                          className={cx(
                            "shrink-0 rounded-pill border px-2.5 py-0.5 text-[11px] font-semibold",
                            statusBadge.cls
                          )}
                        >
                          {statusBadge.label}
                        </span>
                      </div>

                      {/* QCM accuracy bar */}
                      <div className="flex flex-col gap-1">
                        <div className="flex items-baseline justify-between gap-2 text-caption">
                          <span className="text-text-secondary">{t("suivi.qcmAccuracyLabel")}</span>
                          <span className="font-semibold tabular-nums text-text-primary">
                            {mod.accuracy !== null
                              ? t("suivi.perfDetail", {
                                  acc: mod.accuracy,
                                  c: mod.correct,
                                  a: mod.answered,
                                })
                              : t("suivi.perfNone")}
                          </span>
                        </div>
                        <ProgressBar
                          value={mod.accuracy ?? 0}
                          tone={
                            mod.accuracy !== null && mod.accuracy >= 80
                              ? "success"
                              : mod.accuracy !== null && mod.accuracy < 60
                                ? "warning"
                                : "primary"
                          }
                          label={`${mod.moduleName} — ${t("suivi.qcmAccuracyLabel")}`}
                        />
                      </div>

                      {/* Curriculum completion bar */}
                      <div className="flex flex-col gap-1">
                        <div className="flex items-baseline justify-between gap-2 text-caption">
                          <span className="text-text-secondary">{t("suivi.lessonsProgressLabel")}</span>
                          <span className="tabular-nums text-text-secondary">
                            {mod.totalLessons > 0
                              ? t("suivi.moduleLessons", {
                                  completed: mod.completedLessons,
                                  total: mod.totalLessons,
                                })
                              : "—"}
                          </span>
                        </div>
                        <ProgressBar
                          value={mod.completionPercentage}
                          tone={mod.completionPercentage === 100 ? "success" : "secondary"}
                          label={`${mod.moduleName} — ${t("suivi.lessonsProgressLabel")}`}
                        />
                      </div>

                      <div className="mt-auto flex justify-end border-t border-border/60 pt-2.5">
                        <Link
                          href="/qcm"
                          className="inline-flex h-8 items-center gap-1 rounded-pill border border-accent-qcm/45 bg-accent-qcm/10 px-3 text-caption font-semibold text-accent-soft transition hover:bg-accent-qcm/20"
                        >
                          <span>{t("suivi.trainModule")}</span>
                          <span aria-hidden>→</span>
                        </Link>
                      </div>
                    </Card>
                  );
                })}
              </ul>
            )}
          </section>

          {/* 5. Recent Activity with Tout / Sessions / Cours filter */}
          <section
            aria-label={t("suivi.recentActivity")}
            className="mx-auto mt-section-gap max-w-5xl"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-h2 font-semibold text-text-primary">
                {t("suivi.recentActivity")}
              </h2>
              <div
                role="group"
                aria-label={t("suivi.activityFilterAria")}
                className="inline-flex rounded-pill border border-border bg-surface-1 p-0.5"
              >
                {(
                  [
                    { id: "all", label: t("suivi.activityAll") },
                    { id: "session", label: t("suivi.activitySessions") },
                    { id: "lesson", label: t("suivi.activityLessons") },
                  ] as Array<{ id: ActivityFilter; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={activityFilter === tab.id}
                    onClick={() => setActivityFilter(tab.id)}
                    className={cx(
                      "rounded-pill px-3 py-1 text-caption font-semibold transition",
                      activityFilter === tab.id
                        ? "bg-accent-primary text-on-accent"
                        : "text-text-secondary hover:text-text-primary"
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <WeeklyActivity
              className="mt-4"
              items={filteredActivity.map((item, index) => {
                if (item.type === "session") {
                  const scoreLabel = item.score === null ? t("suivi.unscored") : `${item.score}%`;
                  return {
                    key: `session-${index}`,
                    href: `/sessions/${item.id}/results`,
                    title: item.name,
                    subtitle: `${
                      item.mode === "practice" ? t("suivi.sessionPractice") : t("suivi.sessionExam")
                    } · ${scoreLabel}`,
                    timestamp: formatDate(item.at, lang),
                  };
                }
                return {
                  key: `lesson-${index}`,
                  href: `/lessons/${item.lessonId}`,
                  title: item.title,
                  subtitle: t("suivi.lessonViewed"),
                  timestamp: formatDate(item.at, lang),
                };
              })}
              loading={progress.isLoading}
              error={progress.error ? t("suivi.activityError", { error: progress.error }) : null}
              onRetry={progress.refetch}
              emptyTitle={t("suivi.noActivityTitle")}
              emptyDescription={t("suivi.noActivityDesc")}
              emptyAction={{ label: t("suivi.createQcm"), href: "/qcm" }}
            />
          </section>
        </>
      )}
    </PageShell>
  );
}
