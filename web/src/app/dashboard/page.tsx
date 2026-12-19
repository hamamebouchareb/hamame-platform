"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, readinessLabel, type I18nKey, type UiLanguage } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { computeAllPacksFree, isPackSummaryFree } from "@/lib/pack-free-mode";
import { cx } from "@/lib/cx";
import {
  ActivationCodeCard,
  AppHeader,
  Footer,
  Icon,
  LoadingSkeleton,
  MetricCard,
  PremiumCard,
  ProfileHero,
  ProgressBar,
  ResumeBar,
  VerifyEmailBanner,
  WeeklyActivity,
} from "@/components";
import type { IconName } from "@/components/Icon";
import type {
  AiCredits,
  ExamReadiness,
  PackAccess,
  PacksCatalogResponse,
  PackSummary,
  ProgressSummary,
  RecentActivityItem,
  Subscription,
} from "@/lib/types";

interface QuickAction {
  id: string;
  href: string;
  icon: IconName;
  titleKey: I18nKey;
  descKey: I18nKey;
  hoverBorder: string;
  iconBg: string;
}

const STUDY_ACTIONS: readonly QuickAction[] = [
  {
    id: "qcm",
    href: "/qcm",
    icon: "qcm",
    titleKey: "dashboard.quickQcmTitle",
    descKey: "dashboard.quickQcmDesc",
    hoverBorder: "hover:border-accent-qcm/60",
    iconBg: "group-hover:bg-accent-qcm",
  },
  {
    id: "revision",
    href: "/revision",
    icon: "revision",
    titleKey: "dashboard.quickRevisionTitle",
    descKey: "dashboard.quickRevisionDesc",
    hoverBorder: "hover:border-accent-revision/60",
    iconBg: "group-hover:bg-accent-revision",
  },
  {
    id: "notes",
    href: "/notes",
    icon: "notes",
    titleKey: "dashboard.quickNotesTitle",
    descKey: "dashboard.quickNotesDesc",
    hoverBorder: "hover:border-accent-library/60",
    iconBg: "group-hover:bg-accent-library",
  },
  {
    id: "suivi",
    href: "/suivi",
    icon: "progress",
    titleKey: "dashboard.quickSuiviTitle",
    descKey: "dashboard.quickSuiviDesc",
    hoverBorder: "hover:border-accent-suivi/60",
    iconBg: "group-hover:bg-accent-suivi",
  },
  {
    id: "classement",
    href: "/classement",
    icon: "trophy",
    titleKey: "nav.leaderboard",
    descKey: "dashboard.quickLeaderboardDesc",
    hoverBorder: "hover:border-warning/60",
    iconBg: "group-hover:bg-warning group-hover:text-background",
  },
  {
    id: "ai",
    href: "/ai-chat",
    icon: "ai",
    titleKey: "dashboard.quickAiTitle",
    descKey: "dashboard.quickAiDesc",
    hoverBorder: "hover:border-accent-secondary/60",
    iconBg: "group-hover:bg-accent-secondary",
  },
];

// Interrupted-session marker written by /sessions/[id] (see that page's persistence
// effect). localStorage is deliberate — the backend has no active-session endpoint.
const ACTIVE_SESSION_KEY = "hamame_active_session";

interface ActiveSession {
  id: string;
  name: string;
}

function readActiveSession(): ActiveSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveSession;
    return parsed && parsed.id ? parsed : null;
  } catch {
    return null;
  }
}

function firstName(fullName?: string | null): string {
  const trimmed = (fullName ?? "").trim();
  if (!trimmed) return "";
  return trimmed.split(/\s+/)[0] || trimmed;
}

function formatActivity(
  item: RecentActivityItem,
  t: (
    key:
      | "dashboard.unscored"
      | "dashboard.sessionPractice"
      | "dashboard.sessionExam"
      | "dashboard.lessonViewed"
  ) => string
): { title: string; subtitle: string; href: string } {
  if (item.type === "session") {
    const scoreLabel = item.score === null ? t("dashboard.unscored") : `${item.score}%`;
    return {
      title: item.name,
      subtitle: `${item.mode === "practice" ? t("dashboard.sessionPractice") : t("dashboard.sessionExam")} · ${scoreLabel}`,
      href: `/sessions/${item.id}/results`,
    };
  }
  return {
    title: item.title,
    subtitle: t("dashboard.lessonViewed"),
    href: `/lessons/${item.lessonId}`,
  };
}

function formatDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleString(localeFor(lang), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatDateShort(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleDateString(localeFor(lang), { dateStyle: "medium" });
}

function packDisplayTitle(pack: PackSummary): string {
  const facultyPart = pack.shortFacultyName ?? pack.facultyName;
  if (pack.kind === "annales") {
    return facultyPart ? `Annales — ${facultyPart}` : "Annales Officielles";
  }
  if (pack.kind === "residanat") {
    return facultyPart ? `Résidanat — ${facultyPart}` : "Résidanat National";
  }
  const yearPart = pack.yearNumber ? `Externat ${pack.yearNumber}e année` : pack.yearLabel;
  return facultyPart ? `${yearPart} — ${facultyPart}` : yearPart;
}

export default function DashboardPage() {
  const router = useRouter();
  const { logout } = useAuth();
  const { user, isHydrated } = useRequireAuth();
  const { lang, t } = useLanguage();
  const canFetch = isHydrated && !!user;

  const progress = useApiResource<ProgressSummary>(canFetch ? "/progress/me" : null);
  const readiness = useApiResource<ExamReadiness>(canFetch ? "/progress/readiness" : null);
  const credits = useApiResource<AiCredits>(canFetch ? "/ai/credits" : null);
  const dueReviews = useApiResource<{ items: { id: string; dueAt: string }[] }>(
    canFetch ? "/reviews/due" : null
  );
  const subscription = useApiResource<{
    subscription: Subscription | null;
    packAccess?: PackAccess | null;
  }>(canFetch ? "/subscriptions/me" : null);
  const packsRes = useApiResource<PacksCatalogResponse>(canFetch ? "/packs" : null);

  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null);
  const [showActivationToggle, setShowActivationToggle] = useState(false);

  // Sync-with-external-system read: localStorage is unavailable during SSR, so the
  // resume marker can only be picked up once the client hydrates.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setActiveSession(readActiveSession());
  }, []);

  useEffect(() => {
    if (!activeSession || !progress.data?.recentActivity) return;
    const completed = progress.data.recentActivity.some(
      (item) => item.type === "session" && item.id === activeSession.id
    );
    if (completed) {
      try {
        window.localStorage.removeItem(ACTIVE_SESSION_KEY);
      } catch {
        // Ignore storage errors.
      }
      setActiveSession(null);
    }
  }, [activeSession, progress.data]);
  /* eslint-enable react-hooks/set-state-in-effect */

  function dismissActiveSession() {
    try {
      window.localStorage.removeItem(ACTIVE_SESSION_KEY);
    } catch {
      // Ignore storage errors.
    }
    setActiveSession(null);
  }

  function handleLogout() {
    logout();
    router.push("/login");
  }

  const isStaff = Boolean(user?.roles.some((role) => role === "admin" || role === "super_admin"));
  const activePackAccess = subscription.data?.packAccess ?? null;
  const userFacultyId = user?.facultyId ?? null;
  const allPacksFree = useMemo(() => computeAllPacksFree(packsRes.data?.packs), [packsRes.data]);

  const showcasePacks = useMemo(() => {
    const raw = (packsRes.data?.packs ?? []).filter((p) => p.accessMode !== "hidden");
    if (raw.length === 0) return [];

    const isOwned = (p: PackSummary) =>
      p.access === "unlocked" ||
      (activePackAccess !== null && activePackAccess.packKey === p.packKey) ||
      isStaff;
    const isFree = (p: PackSummary) => isPackSummaryFree(p);

    // Pick a single best recommended locked pack (matches student's faculty first, else Résidanat).
    const lockedCandidates = raw.filter((p) => !isOwned(p) && !isFree(p));
    const recommendedPack =
      lockedCandidates.find((p) => p.facultyId && userFacultyId && p.facultyId === userFacultyId) ??
      lockedCandidates.find((p) => p.kind === "residanat") ??
      lockedCandidates[0] ??
      null;
    const recommendedKey = recommendedPack?.packKey ?? null;

    const scored = raw.map((pack) => {
      const owned = isOwned(pack);
      const free = !owned && isFree(pack);
      const recommended = !owned && !free && pack.packKey === recommendedKey;
      const tier = owned ? 0 : free ? 1 : recommended ? 2 : 3;
      return { pack, owned, free, recommended, tier };
    });

    scored.sort(
      (a, b) => a.tier - b.tier || b.pack.totalQuestions - a.pack.totalQuestions
    );
    return scored.slice(0, 6);
  }, [packsRes.data, activePackAccess, isStaff, userFacultyId]);

  if (!isHydrated || !user) {
    return (
      <div className="flex min-h-dvh flex-col bg-background">
        <div className="h-16 border-b border-border bg-surface-1/80 px-card-padding">
          <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-4">
            <LoadingSkeleton className="h-7 w-28 rounded-pill" ariaLabel={t("common.loadingMore")} />
            <div className="flex items-center gap-2">
              <LoadingSkeleton className="h-9 w-9 rounded-full" />
              <LoadingSkeleton className="h-9 w-9 rounded-full" />
            </div>
          </div>
        </div>
        <main className="mx-auto w-full max-w-6xl flex-1 px-card-padding py-section-gap">
          <div className="grid gap-section-gap lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="flex flex-col gap-section-gap">
              <LoadingSkeleton className="h-24 w-full rounded-card" />
              <LoadingSkeleton className="h-36 w-full rounded-card" />
              <div className="grid grid-cols-2 gap-card-gap md:grid-cols-3">
                <LoadingSkeleton className="h-28 w-full rounded-card" />
                <LoadingSkeleton className="h-28 w-full rounded-card" />
                <LoadingSkeleton className="col-span-2 h-28 w-full rounded-card md:col-span-1" />
              </div>
            </div>
            <div className="hidden flex-col gap-card-gap lg:flex">
              <LoadingSkeleton className="h-32 w-full rounded-card" />
              <LoadingSkeleton className="h-36 w-full rounded-card" />
              <LoadingSkeleton className="h-40 w-full rounded-card" />
            </div>
          </div>
        </main>
      </div>
    );
  }

  const totalSessions = progress.data?.totalCompletedSessions ?? 0;
  const hasAnyActivity =
    totalSessions > 0 || (progress.data?.recentActivity.length ?? 0) > 0;
  const recentItems = (progress.data?.recentActivity ?? []).slice(0, 3);
  const readinessData = readiness.data && !readiness.data.insufficientData ? readiness.data : null;
  const recommendedNext = readiness.data?.recommendedNextSession ?? null;
  const dueReviewCount = dueReviews.data?.items?.length ?? 0;

  const dailyGoal = progress.data?.dailyGoal;
  const dailyGoalPct =
    dailyGoal && dailyGoal.dailyGoalMinutes > 0
      ? Math.min(100, Math.round((dailyGoal.minutesStudiedToday / dailyGoal.dailyGoalMinutes) * 100))
      : 0;

  const creditsPct =
    credits.data && credits.data.dailyAllowance > 0
      ? Math.min(100, Math.max(0, Math.round((credits.data.remainingToday / credits.data.dailyAllowance) * 100)))
      : 0;

  const currentSubscription = subscription.data?.subscription ?? null;
  const hasActivePack = Boolean(currentSubscription && !currentSubscription.cancelledAt);
  const coveredPackLabel = activePackAccess
    ? activePackAccess.kind === "residanat"
      ? t("prem.packResidanatShort", { faculty: activePackAccess.sittingFaculty })
      : t("prem.packExternatShort", {
          year: activePackAccess.yearNumber
            ? `${activePackAccess.yearNumber}ème année`
            : activePackAccess.yearLabel,
          faculty: activePackAccess.sittingFaculty,
        })
    : undefined;
  const subscriptionPrice =
    currentSubscription?.plan.priceDzd != null
      ? `${currentSubscription.plan.priceDzd.toLocaleString(localeFor(lang))} DZD${
          currentSubscription.plan.billingPeriod === "yearly"
            ? t("dashboard.billingYearly")
            : currentSubscription.plan.billingPeriod === "monthly"
              ? t("dashboard.billingMonthly")
              : ""
        }`
      : undefined;

  const resumeBar = activeSession
    ? {
        title: t("dashboard.resumeActiveTitle", { name: activeSession.name }),
        subtitle: t("dashboard.resumeActiveSub"),
        meta: t("dashboard.inProgress"),
        primaryLabel: t("dashboard.resume"),
        primaryHref: `/sessions/${activeSession.id}`,
      }
    : hasAnyActivity
      ? dueReviewCount > 0
        ? {
            title: t("dashboard.continueTitle"),
            subtitle: t("dashboard.reviewsWaiting"),
            meta: t(dueReviewCount === 1 ? "dashboard.dueOne" : "dashboard.dueMany", {
              count: dueReviewCount,
            }),
            primaryLabel: t("dashboard.reviewNow"),
            primaryHref: "/revision",
          }
        : {
            title: t("dashboard.continueTitle"),
            subtitle: t("dashboard.keepStreak"),
            meta: undefined,
            primaryLabel: t("dashboard.resume"),
            primaryHref: "/qcm",
          }
      : {
          title: t("dashboard.startTitle"),
          subtitle: t("dashboard.startSubtitle"),
          primaryLabel: t("dashboard.startCta"),
          primaryHref: "/qcm",
        };

  return (
    <>
      <AppHeader user={user} onLogout={handleLogout} />

      <main className="mx-auto w-full max-w-6xl flex-1 px-card-padding py-section-gap">
        <div className="grid gap-section-gap lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start">
          <div className="flex min-w-0 flex-col gap-section-gap">
            {/* 0. Email-verification nudge */}
            <VerifyEmailBanner />

            {/* 1. Resume bar — top, before everything else */}
            <ResumeBar
              title={resumeBar.title}
              subtitle={resumeBar.subtitle}
              meta={resumeBar.meta}
              metaLoading={!activeSession && hasAnyActivity && dueReviews.isLoading}
              primaryLabel={resumeBar.primaryLabel}
              primaryHref={resumeBar.primaryHref}
              onDismiss={activeSession ? dismissActiveSession : undefined}
              dismissLabel={t("dashboard.dismissSession")}
            />

            {/* 2. Hero / welcome + Exam Readiness */}
            <ProfileHero
              greeting={t("dashboard.greeting", { name: firstName(user.fullName) })}
              score={readinessData ? readinessData.score : null}
              scoreLabel={readinessData ? readinessLabel(lang, readinessData.label) : null}
              insufficientData={readiness.data?.insufficientData ?? true}
              emptyMessage={
                hasAnyActivity
                  ? t("dashboard.emptyActive", { min: readiness.data?.minAttemptsRequired ?? 3 })
                  : t("dashboard.emptyNew")
              }
              loading={readiness.isLoading}
              error={readiness.error}
              onRetry={readiness.refetch}
            />

            {/* 2b. Actionable "À revoir en priorité" banner */}
            {recommendedNext ? (
              <section
                aria-label={t("dashboard.priorityTitle")}
                className="flex flex-col items-start justify-between gap-3 rounded-card border border-accent-qcm/45 bg-gradient-to-r from-accent-qcm/12 via-surface-1 to-surface-1 px-4 py-3.5 shadow-card sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <p className="text-caption font-semibold uppercase tracking-wide text-accent-soft">
                    ✦ {t("dashboard.priorityTitle")}
                  </p>
                  <p className="mt-0.5 truncate font-display text-body font-semibold text-text-primary">
                    {recommendedNext.moduleName}{" "}
                    <span className="font-normal text-text-tertiary">·</span>{" "}
                    <span className="text-text-secondary">{recommendedNext.unitName}</span>
                  </p>
                </div>
                <Link
                  href="/qcm"
                  className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-control bg-accent-qcm px-4 text-meta font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("dashboard.priorityCta")}
                </Link>
              </section>
            ) : null}

            {/* 3. De-duplicated 3-KPI Row: Streak, Global Accuracy, Daily Study Goal */}
            <section
              aria-label={t("dashboard.kpiAria")}
              className="grid grid-cols-2 gap-card-gap md:grid-cols-3"
            >
              <MetricCard
                label={t("dashboard.streakCurrent")}
                value={progress.data?.streak.currentStreakDays ?? 0}
                subtitle={t("suivi.streakRecord", {
                  days: progress.data?.streak.longestStreakDays ?? 0,
                })}
                loading={progress.isLoading}
                error={progress.error ? t("dashboard.streakError") : null}
                onRetry={progress.refetch}
                tone="primary"
              />
              <MetricCard
                label={t("dashboard.accuracyGlobal")}
                value={
                  progress.data?.accuracy === null || progress.data?.accuracy === undefined
                    ? "—"
                    : `${progress.data.accuracy}%`
                }
                subtitle={t(
                  totalSessions === 1
                    ? "dashboard.sessionsCompletedOne"
                    : "dashboard.sessionsCompletedMany",
                  { count: totalSessions }
                )}
                loading={progress.isLoading}
                error={progress.error ? t("dashboard.accuracyError") : null}
                onRetry={progress.refetch}
                tone="suivi"
              />
              <article
                className={cx(
                  "col-span-2 flex flex-col justify-between rounded-card border bg-surface-1 p-card-padding shadow-card md:col-span-1",
                  dailyGoal?.goalMet ? "border-success/50" : "border-border"
                )}
              >
                {progress.isLoading ? (
                  <LoadingSkeleton
                    className="h-12 w-24"
                    ariaLabel={t("metric.loading", { label: t("dashboard.dailyGoalLabel") })}
                  />
                ) : progress.error ? (
                  <div>
                    <p className="text-meta text-danger">{t("dashboard.streakError")}</p>
                    <button
                      type="button"
                      onClick={progress.refetch}
                      className="mt-2 inline-flex min-h-touch-target items-center justify-center rounded-control border border-border px-3 text-meta font-medium text-text-primary transition hover:bg-surface-2"
                    >
                      {t("common.retry")}
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex items-baseline justify-between gap-2">
                      <p
                        className={cx(
                          "font-display text-kpi font-bold leading-tight tabular-nums",
                          dailyGoal?.goalMet ? "text-success" : "text-text-primary"
                        )}
                      >
                        {dailyGoal ? `${dailyGoal.minutesStudiedToday}` : "0"}
                        <span className="ml-1 text-meta font-medium text-text-tertiary">
                          / {dailyGoal?.dailyGoalMinutes ?? 30} min
                        </span>
                      </p>
                      {dailyGoal?.goalMet ? (
                        <span className="shrink-0 rounded-pill border border-success/50 bg-success/15 px-2 py-0.5 text-[11px] font-bold text-success">
                          {t("dashboard.dailyGoalReached")}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-meta font-medium text-text-secondary">
                      {t("dashboard.dailyGoalLabel")}
                    </p>
                    <ProgressBar
                      className="mt-2"
                      value={dailyGoalPct}
                      label={t("dashboard.dailyGoalLabel")}
                      tone={dailyGoal?.goalMet ? "success" : "primary"}
                    />
                  </>
                )}
              </article>
            </section>

            {/* 4. Visual Study-Space Quick-Launch Hub */}
            <section aria-label={t("dashboard.studySpace")} data-testid="study-space-grid">
              <h2 className="mb-3 font-display text-h2 font-semibold text-text-primary">
                {t("dashboard.studySpace")}
              </h2>
              <div className="grid grid-cols-2 gap-card-gap lg:grid-cols-3">
                {STUDY_ACTIONS.map((action) => (
                  <Link
                    key={action.id}
                    href={action.href}
                    className={cx(
                      "group flex flex-col gap-2.5 rounded-card border border-border bg-surface-1 p-4 shadow-card transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:flex-row sm:items-start sm:gap-3",
                      action.hoverBorder
                    )}
                  >
                    <span
                      className={cx(
                        "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-surface-2 text-text-primary transition group-hover:text-on-accent",
                        action.iconBg
                      )}
                    >
                      <Icon name={action.icon} size={20} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate font-display text-body font-semibold text-text-primary">
                          {t(action.titleKey)}
                        </span>
                        {action.id === "revision" && dueReviewCount > 0 ? (
                          <span className="shrink-0 rounded-pill bg-accent-revision px-2 py-0.5 text-caption font-bold tabular-nums text-on-accent">
                            {dueReviewCount}
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 block text-caption text-text-secondary sm:text-meta">
                        {t(action.descKey)}
                      </span>
                    </span>
                  </Link>
                ))}
              </div>
            </section>

            {/* 4b. Vos Packs d'étude Showcase */}
            <section aria-label={t("dashboard.packsTitle")} data-testid="dashboard-packs-showcase">
              <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h2 className="font-display text-h2 font-semibold text-text-primary">
                    {t("dashboard.packsTitle")}
                  </h2>
                  <p className="mt-0.5 text-caption text-text-secondary sm:text-meta">
                    {t("dashboard.packsSubtitle")}
                  </p>
                </div>
                <Link
                  href="/offres"
                  className="inline-flex min-h-touch-target items-center rounded-pill border border-border bg-surface-2 px-3.5 text-meta font-semibold text-accent-soft transition hover:border-border-strong hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("dashboard.packsViewAll")}
                </Link>
              </div>

              {packsRes.isLoading && !packsRes.data ? (
                <div className="flex gap-3 overflow-x-auto pb-2 md:grid md:grid-cols-2 md:overflow-visible md:pb-0 xl:grid-cols-3">
                  {[0, 1, 2].map((idx) => (
                    <LoadingSkeleton
                      key={idx}
                      className="h-44 w-[260px] shrink-0 rounded-card md:w-auto"
                      ariaLabel={t("common.loadingMore")}
                    />
                  ))}
                </div>
              ) : packsRes.error || showcasePacks.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-surface-1 p-card-padding shadow-card">
                  <div className="min-w-0 flex-1">
                    <p className="text-body font-semibold text-text-primary">
                      {packsRes.error ? t("dashboard.packsLoadError") : t("dashboard.packsEmptyTitle")}
                    </p>
                    <p className="mt-0.5 text-meta text-text-secondary">
                      {t("dashboard.packsFallbackDesc")}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {packsRes.error ? (
                      <button
                        type="button"
                        onClick={packsRes.refetch}
                        className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border bg-surface-2 px-4 text-meta font-semibold text-text-primary transition hover:bg-surface-3"
                      >
                        {t("common.retry")}
                      </button>
                    ) : null}
                    <Link
                      href="/offres"
                      className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-primary px-4 text-meta font-semibold text-on-accent transition hover:brightness-110"
                    >
                      {t("dashboard.packsViewAll")}
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-2 md:mx-0 md:grid md:grid-cols-2 md:overflow-visible md:px-0 md:pb-0 xl:grid-cols-3">
                  {showcasePacks.map(({ pack, owned, free, recommended }) => {
                    const priceDzd = pack.pricing?.startingPriceDzd ?? null;
                    const openDirect = allPacksFree || owned || free;
                    const packHref = pack.packKey
                      ? openDirect
                        ? `/qcm/packs/${encodeURIComponent(pack.packKey)}`
                        : `/qcm/packs/${encodeURIComponent(pack.packKey)}/acheter`
                      : "/offres";
                    const progressPct =
                      pack.totalQuestions > 0
                        ? Math.min(100, Math.round((pack.progress.resolved / pack.totalQuestions) * 100))
                        : 0;

                    return (
                      <article
                        key={pack.packKey}
                        className={cx(
                          "flex w-[260px] shrink-0 snap-start flex-col justify-between gap-3 rounded-card border bg-surface-1 p-4 shadow-card transition hover:border-border-strong md:w-auto md:shrink",
                          owned
                            ? "border-success/45 bg-success/[0.03]"
                            : recommended
                              ? "border-accent-primary/50 bg-accent-primary/[0.04]"
                              : "border-border"
                        )}
                      >
                        <div className="flex flex-col gap-2">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            {owned ? (
                              <span className="inline-flex items-center rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-[11px] font-bold text-success">
                                {t("dashboard.packActive")}
                              </span>
                            ) : free ? (
                              <span className="inline-flex items-center rounded-pill border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                                {t("dashboard.packFree")}
                              </span>
                            ) : recommended ? (
                              <span className="inline-flex items-center rounded-pill border border-accent-primary/40 bg-accent-primary/15 px-2.5 py-0.5 text-[11px] font-bold text-accent-soft">
                                ✦ {t("dashboard.packRecommended")}
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-text-secondary">
                                {pack.kind}
                              </span>
                            )}

                            {!allPacksFree && !owned && !free && priceDzd !== null && priceDzd > 0 ? (
                              <span className="rounded-pill bg-surface-2 px-2 py-0.5 text-caption font-bold tabular-nums text-text-primary">
                                {priceDzd.toLocaleString(localeFor(lang))} DA
                              </span>
                            ) : null}
                          </div>

                          <h3 className="line-clamp-2 font-display text-body font-bold text-text-primary">
                            {packDisplayTitle(pack)}
                          </h3>

                          <p className="text-caption tabular-nums text-text-secondary">
                            {pack.totalQuestions.toLocaleString(localeFor(lang))} QCM
                            {pack.moduleCount > 0 ? ` · ${t("dashboard.packModulesCount", { count: pack.moduleCount })}` : ""}
                          </p>

                          {pack.progress.resolved > 0 ? (
                            <ProgressBar
                              value={progressPct}
                              label={packDisplayTitle(pack)}
                              tone={owned ? "success" : "primary"}
                            />
                          ) : null}
                        </div>

                        <Link
                          href={packHref}
                          className={cx(
                            "inline-flex min-h-touch-target w-full items-center justify-center rounded-pill px-4 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                            allPacksFree || owned
                              ? "bg-accent-primary text-on-accent hover:brightness-110"
                              : free
                                ? "border border-emerald-500/40 bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                                : recommended
                                  ? "bg-accent-primary text-on-accent hover:brightness-110"
                                  : "border border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                          )}
                        >
                          {allPacksFree || owned
                            ? t("dashboard.packLaunchQcm")
                            : free
                              ? t("dashboard.packOpen")
                              : t("dashboard.packUnlock")}
                        </Link>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 5. Recent activity */}
            <section id="activite" aria-label={t("dashboard.recentActivity")}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-h2 font-semibold text-text-primary">
                  {t("dashboard.recentActivity")}
                </h2>
                <Link
                  href="/historique"
                  className="inline-flex min-h-touch-target items-center rounded-pill border border-border bg-surface-2 px-3.5 text-meta font-semibold text-text-primary transition hover:border-border-strong hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("dashboard.seeHistory")}
                </Link>
              </div>
              <WeeklyActivity
                compact
                items={recentItems.map((item, index) => {
                  const { title, subtitle, href } = formatActivity(item, t);
                  return {
                    key: `${item.type}-${index}`,
                    href,
                    title,
                    subtitle,
                    timestamp: formatDate(item.at, lang),
                  };
                })}
                loading={progress.isLoading}
                error={progress.error}
                onRetry={progress.refetch}
                emptyTitle={t("dashboard.noActivityTitle")}
                emptyDescription={t("dashboard.noActivityDesc")}
                emptyAction={{ label: t("dashboard.createQcm"), href: "/qcm" }}
              />
            </section>
          </div>

          {/* Secondary column */}
          <aside className="flex min-w-0 flex-col gap-card-gap lg:sticky lg:top-6">
            {/* AI Credits with visual quota progress bar */}
            <article
              className={cx(
                "rounded-card border bg-surface-1 p-card-padding shadow-card",
                credits.data && credits.data.remainingToday === 0 && !credits.data.purchasedCredits
                  ? "border-danger"
                  : credits.data && credits.data.lowBalance
                    ? "border-warning"
                    : "border-border"
              )}
            >
              <p className="text-meta font-medium uppercase tracking-wide text-text-secondary">
                {t("dashboard.credits")}
              </p>
              {credits.isLoading && (
                <LoadingSkeleton className="mt-2 h-8 w-24" ariaLabel={t("dashboard.creditsLoading")} />
              )}
              {!credits.isLoading && credits.error && (
                <div className="mt-2">
                  <p className="text-body text-danger">
                    {t("dashboard.balanceError", { error: credits.error })}
                  </p>
                  <button
                    type="button"
                    onClick={credits.refetch}
                    className="mt-2 inline-flex min-h-touch-target items-center justify-center rounded-control border border-border bg-surface-1 px-3 text-meta font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2"
                  >
                    {t("common.retry")}
                  </button>
                </div>
              )}
              {!credits.isLoading &&
                !credits.error &&
                credits.data &&
                credits.data.remainingToday === 0 &&
                !credits.data.purchasedCredits && (
                  <div className="mt-2">
                    <p className="font-display text-h3 font-semibold text-danger">
                      {t("dashboard.noCredit")}
                    </p>
                    <ProgressBar
                      className="mt-2"
                      value={0}
                      label={t("dashboard.creditsBarLabel")}
                      tone="warning"
                    />
                    <p className="mt-2 text-meta text-text-secondary">
                      {t("dashboard.quotaOut", {
                        allowance: credits.data.dailyAllowance,
                        date: new Date(credits.data.resetAt).toLocaleString(localeFor(lang), {
                          dateStyle: "short",
                          timeStyle: "short",
                        }),
                      })}
                    </p>
                    <Link
                      href="/wallet"
                      className="mt-3 inline-flex min-h-touch-target items-center justify-center rounded-control bg-danger px-3 text-meta font-medium text-background transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      {t("dashboard.recharge")}
                    </Link>
                  </div>
                )}
              {!credits.isLoading &&
                !credits.error &&
                credits.data &&
                (credits.data.remainingToday > 0 || !!credits.data.purchasedCredits) && (
                  <div className="mt-2">
                    <p
                      className={cx(
                        "font-display text-h3 font-semibold tabular-nums",
                        credits.data.lowBalance ? "text-warning" : "text-text-primary"
                      )}
                    >
                      {credits.data.remainingToday}
                      <span className="ml-1 text-meta font-medium text-text-secondary">
                        {t("dashboard.remaining", { allowance: credits.data.dailyAllowance })}
                      </span>
                      {credits.data.purchasedCredits ? (
                        <span className="ml-2 text-meta font-semibold text-success">
                          {t("aiChat.purchased", { n: credits.data.purchasedCredits })}
                        </span>
                      ) : null}
                    </p>
                    <ProgressBar
                      className="mt-2"
                      value={creditsPct}
                      label={t("dashboard.creditsBarLabel")}
                      tone={credits.data.lowBalance ? "warning" : "secondary"}
                    />
                    {credits.data.lowBalance && (
                      <p className="mt-1.5 text-meta text-warning">{t("dashboard.lowBalance")}</p>
                    )}
                    <p className="mt-1.5 text-caption text-text-tertiary">
                      {t("dashboard.resetAt", {
                        date: new Date(credits.data.resetAt).toLocaleString(localeFor(lang), {
                          timeStyle: "short",
                          dateStyle: "short",
                        }),
                      })}
                    </p>
                  </div>
                )}
            </article>

            {/* Révision dues — fixed duplicate count */}
            <article
              aria-label={t("dashboard.dueTitle")}
              className="rounded-card border border-border bg-surface-1 p-card-padding shadow-card"
            >
              <p className="text-meta font-medium uppercase tracking-wide text-text-secondary">
                {t("dashboard.dueTitle")}
              </p>
              {dueReviews.isLoading && dueReviewCount === 0 ? (
                <LoadingSkeleton className="mt-2 h-8 w-24" ariaLabel={t("dashboard.dueLoading")} />
              ) : dueReviews.error ? (
                <div className="mt-2">
                  <p className="text-body text-danger">
                    {t("dashboard.dueError", { error: dueReviews.error })}
                  </p>
                  <button
                    type="button"
                    onClick={dueReviews.refetch}
                    className="mt-2 inline-flex min-h-touch-target items-center justify-center rounded-control border border-border bg-surface-1 px-3 text-meta font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2"
                  >
                    {t("common.retry")}
                  </button>
                </div>
              ) : (
                <div className="mt-2">
                  <p className="font-display text-h3 font-semibold tabular-nums text-text-primary">
                    {dueReviewCount}{" "}
                    <span className="ml-0.5 text-meta font-medium text-text-secondary">
                      {t(dueReviewCount === 1 ? "dashboard.dueUnitOne" : "dashboard.dueUnitMany")}
                    </span>
                  </p>
                  <p className="mt-1 text-meta text-text-tertiary">
                    {dueReviewCount === 0 ? t("dashboard.upToDate") : t("dashboard.spacedQueue")}
                  </p>
                  <Link
                    href="/revision"
                    className="mt-3 inline-flex min-h-touch-target items-center justify-center rounded-control border border-border px-4 text-meta font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    {dueReviewCount === 0 ? t("dashboard.openReviews") : t("dashboard.reviewNow")}
                  </Link>
                </div>
              )}
            </article>

            {/* Subscription / Free-Mode status card */}
            {allPacksFree ? (
              <article className="rounded-card border border-emerald-500/45 bg-emerald-500/[0.08] p-card-padding shadow-card">
                <span className="inline-flex items-center rounded-pill border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                  {t("freeMode.badge")}
                </span>
                <p className="mt-2 font-display text-h3 font-semibold text-text-primary">
                  {t("freeMode.sidebarTitle")}
                </p>
                <p className="mt-1 text-meta text-text-secondary">
                  {t("freeMode.sidebarDesc")}
                </p>
                <Link
                  href="/qcm"
                  className="mt-3 inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-primary px-4 text-meta font-semibold text-on-accent transition hover:brightness-110"
                >
                  {t("dashboard.packLaunchQcm")}
                </Link>
              </article>
            ) : (
              <>
                <PremiumCard
                  status={
                    isStaff
                      ? "active"
                      : subscription.isLoading
                        ? "loading"
                        : subscription.error
                          ? "error"
                          : !currentSubscription
                            ? "free"
                            : currentSubscription.cancelledAt && !currentSubscription.autoRenew
                              ? "cancelled"
                              : "active"
                  }
                  planName={
                    isStaff
                      ? t("premium.adminPlan")
                      : coveredPackLabel ?? currentSubscription?.plan.name
                  }
                  priceLabel={isStaff ? undefined : subscriptionPrice}
                  renewsAt={
                    isStaff || !currentSubscription
                      ? undefined
                      : formatDateShort(currentSubscription.currentPeriodEnd, lang)
                  }
                  endsAt={
                    isStaff || !currentSubscription || currentSubscription.autoRenew
                      ? undefined
                      : formatDateShort(currentSubscription.currentPeriodEnd, lang)
                  }
                  cancelsAt={
                    isStaff || !currentSubscription?.cancelledAt
                      ? undefined
                      : formatDateShort(currentSubscription.currentPeriodEnd, lang)
                  }
                  successMessage={isStaff ? t("premium.adminAll") : undefined}
                  error={subscription.error}
                  onRetry={subscription.refetch}
                  upgradeHref="/offres"
                />

                {/* Activation code — hidden in Free-Mode and for staff */}
                {!isStaff ? (
                  !hasActivePack ? (
                    <ActivationCodeCard
                      onRedeemed={() => {
                        subscription.refetch();
                        packsRes.refetch();
                      }}
                    />
                  ) : (
                    <div className="flex flex-col gap-2">
                      <button
                        type="button"
                        aria-expanded={showActivationToggle}
                        onClick={() => setShowActivationToggle((v) => !v)}
                        className="inline-flex min-h-touch-target w-full items-center justify-center gap-2 rounded-card border border-border bg-surface-1 px-4 text-meta font-medium text-text-secondary transition hover:border-border-strong hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                      >
                        <Icon name="key" size={16} />
                        <span>
                          {showActivationToggle
                            ? t("dashboard.hideActivationCode")
                            : t("dashboard.haveActivationCode")}
                        </span>
                      </button>
                      {showActivationToggle ? (
                        <ActivationCodeCard
                          onRedeemed={() => {
                            setShowActivationToggle(false);
                            subscription.refetch();
                            packsRes.refetch();
                          }}
                        />
                      ) : null}
                    </div>
                  )
                ) : null}
              </>
            )}

            {/* Points quick card */}
            <article className="rounded-card border border-border bg-surface-1 p-card-padding shadow-card">
              <div className="flex items-center justify-between gap-2">
                <p className="text-meta font-medium uppercase tracking-wide text-text-secondary">
                  {t("dashboard.pointsCard")}
                </p>
                <Icon name="points" size={18} className="text-warning" />
              </div>
              <p className="mt-1 text-meta text-text-secondary">{t("dashboard.pointsCardDesc")}</p>
              <Link
                href="/points"
                className="mt-3 inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border bg-surface-2 px-4 text-meta font-semibold text-text-primary transition hover:border-border-strong hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("dashboard.pointsCard")}
              </Link>
            </article>

            {/* Resources */}
            <article className="rounded-card border border-border bg-surface-1 p-card-padding shadow-card">
              <p className="text-meta font-medium uppercase tracking-wide text-text-secondary">
                {t("dashboard.resources")}
              </p>
              <Link
                href="/resources"
                className="mt-3 inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border bg-surface-2 px-4 text-meta font-semibold text-text-primary transition hover:border-border-strong hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("dashboard.allResources")}
              </Link>
            </article>
          </aside>
        </div>
      </main>

      <Footer />
    </>
  );
}
