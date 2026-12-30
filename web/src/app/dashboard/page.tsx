"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, readinessLabel, type I18nKey, type UiLanguage } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { subscribeAiCreditsSync } from "@/lib/ai-credits-ui";
import { apiFetch, ApiError } from "@/lib/api";
import { isAllPacksFree } from "@/lib/pack-free-mode";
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
  useToast,
} from "@/components";
import type { IconName } from "@/components/Icon";
import type {
  AiCredits,
  ExamReadiness,
  PackAccess,
  PacksCatalogResponse,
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
const DAILY_GOAL_PRESETS = [10, 20, 30, 50, 100, 150, 200] as const;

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

type GreetingBucket = "default" | "morning" | "afternoon" | "evening";

function subscribeMinuteTick(callback: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const id = window.setInterval(callback, 60_000);
  return () => window.clearInterval(id);
}

function getGreetingBucketSnapshot(): GreetingBucket {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

function getGreetingBucketServerSnapshot(): GreetingBucket {
  return "default";
}

function greetingKeyForBucket(bucket: GreetingBucket): I18nKey {
  if (bucket === "morning") return "dashboard.greetingMorning";
  if (bucket === "afternoon") return "dashboard.greetingAfternoon";
  if (bucket === "evening") return "dashboard.greetingEvening";
  return "dashboard.greeting";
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
    hour12: lang === "en",
  });
}

function formatDateShort(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleDateString(localeFor(lang), { dateStyle: "medium" });
}

export default function DashboardPage() {
  const router = useRouter();
  const { logout } = useAuth();
  const { user, isHydrated } = useRequireAuth();
  const { lang, t } = useLanguage();
  const toast = useToast();
  const canFetch = isHydrated && !!user;
  const greetingBucket = useSyncExternalStore(
    subscribeMinuteTick,
    getGreetingBucketSnapshot,
    getGreetingBucketServerSnapshot
  );

  const progress = useApiResource<ProgressSummary>(canFetch ? "/progress/me" : null);
  const readiness = useApiResource<ExamReadiness>(canFetch ? "/progress/readiness" : null);
  const credits = useApiResource<AiCredits>(canFetch ? "/ai/credits" : null);
  const refetchCredits = credits.refetch;
  const dueReviews = useApiResource<{ items: { id: string; dueAt: string }[]; totalDue?: number }>(
    canFetch ? "/reviews/due?summary=1" : null
  );
  const subscription = useApiResource<{
    subscription: Subscription | null;
    packAccess?: PackAccess | null;
  }>(canFetch ? "/subscriptions/me" : null);
  const packsRes = useApiResource<PacksCatalogResponse>(canFetch ? "/packs" : null);

  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null);
  const [nowMs] = useState<number>(() => Date.now());
  const [showActivationToggle, setShowActivationToggle] = useState(false);
  const [editingGoal, setEditingGoal] = useState(false);
  const [savingGoal, setSavingGoal] = useState(false);
  const [customGoalInput, setCustomGoalInput] = useState("");
  const [customGoalError, setCustomGoalError] = useState<string | null>(null);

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

  useEffect(() => {
    return subscribeAiCreditsSync(() => {
      invalidateApiResourceCache("/ai/credits");
      refetchCredits();
    });
  }, [refetchCredits]);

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

  const [showCustomGoal, setShowCustomGoal] = useState(false);

  async function handleSaveDailyGoal(questions: number) {
    if (savingGoal) return;
    setSavingGoal(true);
    setCustomGoalError(null);
    try {
      await apiFetch("/streaks/goal", {
        method: "PUT",
        body: JSON.stringify({ dailyGoalQuestions: questions }),
      });
      setEditingGoal(false);
      setShowCustomGoal(false);
      progress.refetch();
      toast.success({ title: t("dashboard.dailyGoalSaved", { count: questions }) });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("dashboard.dailyGoalSaveError");
      toast.error({ title: msg });
    } finally {
      setSavingGoal(false);
    }
  }

  function handleCustomGoalSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = Number.parseInt(customGoalInput.trim(), 10);
    if (!Number.isInteger(parsed) || parsed < 5 || parsed > 500) {
      setCustomGoalError(t("dashboard.dailyGoalCustomInvalid"));
      return;
    }
    void handleSaveDailyGoal(parsed);
  }

  const isStaff = Boolean(user?.roles.some((role) => role === "admin" || role === "super_admin"));
  const activePackAccess = subscription.data?.packAccess ?? null;
  const allPacksFree = isAllPacksFree(packsRes.data);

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
        <main className="mx-auto w-full max-w-6xl flex-1 overflow-x-clip px-card-padding py-section-gap pb-24 md:pb-section-gap">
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
  const dueReviewCount = dueReviews.data?.totalDue ?? dueReviews.data?.items?.length ?? 0;

  const dailyGoal = progress.data?.dailyGoal;
  const dailyGoalTarget = dailyGoal?.dailyGoalQuestions ?? 20;
  const dailyGoalTodayCount = dailyGoal?.todayQuestionsCount ?? 0;
  const dailyGoalPct =
    dailyGoal
      ? dailyGoal.progressPercent ??
        (dailyGoalTarget > 0 ? Math.min(100, Math.round((dailyGoalTodayCount / dailyGoalTarget) * 100)) : 0)
      : 0;

  const isUnlimitedCredits = Boolean(credits.data?.isUnlimited);
  const creditsExhausted = Boolean(
    credits.data && !isUnlimitedCredits && credits.data.remainingToday === 0 && !credits.data.purchasedCredits
  );
  const creditsPct = isUnlimitedCredits
    ? 100
    : credits.data && credits.data.dailyAllowance > 0
      ? Math.min(100, Math.max(0, Math.round((credits.data.remainingToday / credits.data.dailyAllowance) * 100)))
      : 0;

  const currentSubscription = subscription.data?.subscription ?? null;
  const isSubscriptionExpired = Boolean(
    currentSubscription && new Date(currentSubscription.currentPeriodEnd).getTime() <= nowMs
  );
  const effectiveSubscription = isSubscriptionExpired ? null : currentSubscription;
  const hasActivePack = Boolean(effectiveSubscription && !effectiveSubscription.cancelledAt);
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
    !coveredPackLabel && currentSubscription?.plan.priceDzd != null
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

      <main className="mx-auto w-full max-w-6xl flex-1 overflow-x-clip px-card-padding py-section-gap pb-24 md:pb-section-gap">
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
              greeting={t(greetingKeyForBucket(greetingBucket), { name: firstName(user.fullName) })}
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
                <div className="w-full min-w-0">
                  <p className="text-caption font-semibold uppercase tracking-wide text-accent-soft">
                    ✦ {t("dashboard.priorityTitle")}
                  </p>
                  <p className="mt-0.5 line-clamp-2 font-display text-body font-semibold text-text-primary sm:truncate">
                    {recommendedNext.moduleName}{" "}
                    <span className="font-normal text-text-tertiary">·</span>{" "}
                    <span className="text-text-secondary">{recommendedNext.unitName}</span>
                  </p>
                </div>
                <Link
                  href="/qcm"
                  className="inline-flex min-h-touch-target w-full shrink-0 items-center justify-center rounded-control bg-accent-qcm px-4 text-meta font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:w-auto"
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
                icon={
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-control bg-accent-primary/12 text-accent-soft">
                    <Icon name="flame" size={16} />
                  </span>
                }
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
                icon={
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-control bg-accent-suivi/12 text-accent-suivi">
                    <Icon name="progress" size={16} />
                  </span>
                }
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
                    <div className="flex items-start justify-between gap-2">
                      <p
                        className={cx(
                          "font-display text-kpi font-bold leading-tight tabular-nums",
                          dailyGoal?.goalMet ? "text-success" : "text-text-primary"
                        )}
                      >
                        {dailyGoalTodayCount}
                        <span className="ml-1 text-meta font-medium text-text-tertiary">
                          / {dailyGoalTarget} {t("dashboard.dailyGoalUnit")}
                        </span>
                      </p>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {dailyGoal?.goalMet ? (
                          <span className="rounded-pill border border-success/50 bg-success/15 px-2 py-0.5 text-[11px] font-bold text-success">
                            {t("dashboard.dailyGoalReached")}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          aria-label={t("dashboard.dailyGoalEdit")}
                          aria-expanded={editingGoal}
                          onClick={() => {
                            setEditingGoal((prev) => {
                              const next = !prev;
                              if (next) {
                                setCustomGoalInput(String(dailyGoalTarget));
                                setShowCustomGoal(
                                  !(DAILY_GOAL_PRESETS as readonly number[]).includes(dailyGoalTarget)
                                );
                                setCustomGoalError(null);
                              }
                              return next;
                            });
                          }}
                          title={t("dashboard.dailyGoalEdit")}
                          className={cx(
                            "inline-flex h-10 w-10 items-center justify-center rounded-control border transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                            editingGoal
                              ? "border-accent-primary/50 bg-accent-primary/15 text-accent-soft"
                              : "border-transparent bg-surface-2 text-text-secondary hover:border-border hover:text-text-primary"
                          )}
                        >
                          <Icon name="edit" size={14} />
                        </button>
                      </div>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <span
                        className={cx(
                          "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-control",
                          dailyGoal?.goalMet
                            ? "bg-success/15 text-success"
                            : "bg-accent-primary/12 text-accent-soft"
                        )}
                      >
                        <Icon name="target" size={12} />
                      </span>
                      <p className="text-meta font-medium text-text-secondary">
                        {t("dashboard.dailyGoalToday", { count: dailyGoalTodayCount, goal: dailyGoalTarget })}
                      </p>
                    </div>
                    {editingGoal ? (
                      <div className="mt-2.5 flex flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("dashboard.dailyGoalEdit")}>
                          {DAILY_GOAL_PRESETS.map((qCount) => {
                            const isCurrent = !showCustomGoal && dailyGoalTarget === qCount;
                            return (
                              <button
                                key={qCount}
                                type="button"
                                disabled={savingGoal}
                                onClick={() => void handleSaveDailyGoal(qCount)}
                                className={cx(
                                  "inline-flex min-h-[40px] items-center justify-center rounded-pill border px-3 text-caption font-semibold tabular-nums transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60",
                                  isCurrent
                                    ? "border-accent-primary bg-accent-primary text-on-accent"
                                    : "border-border bg-surface-2 text-text-secondary hover:border-border-strong hover:text-text-primary"
                                )}
                              >
                                {qCount} {t("dashboard.dailyGoalUnit")}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            disabled={savingGoal}
                            onClick={() => {
                              setShowCustomGoal((prev) => !prev);
                              setCustomGoalError(null);
                            }}
                            className={cx(
                              "inline-flex min-h-[40px] items-center justify-center rounded-pill border px-3 text-caption font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60",
                              showCustomGoal || !(DAILY_GOAL_PRESETS as readonly number[]).includes(dailyGoalTarget)
                                ? "border-accent-primary bg-accent-primary text-on-accent"
                                : "border-border bg-surface-2 text-text-secondary hover:border-border-strong hover:text-text-primary"
                            )}
                          >
                            {t("dashboard.dailyGoalCustomBtn")}
                          </button>
                        </div>
                        {showCustomGoal ? (
                          <form onSubmit={handleCustomGoalSubmit} className="flex items-center gap-1.5">
                            <input
                              type="number"
                              inputMode="numeric"
                              min={5}
                              max={500}
                              step={1}
                              value={customGoalInput}
                              onChange={(e) => {
                                setCustomGoalInput(e.target.value);
                                if (customGoalError) setCustomGoalError(null);
                              }}
                              placeholder={t("dashboard.dailyGoalCustomPlaceholder")}
                              aria-label={t("dashboard.dailyGoalCustomAria")}
                              disabled={savingGoal}
                              className="min-h-[40px] min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-2.5 text-[16px] tabular-nums text-text-primary placeholder:text-text-tertiary focus:border-accent-primary focus:outline-none disabled:opacity-60"
                            />
                            <button
                              type="submit"
                              disabled={savingGoal}
                              className="inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-control bg-accent-primary px-3.5 text-caption font-semibold text-on-accent transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
                            >
                              {savingGoal ? "…" : t("dashboard.dailyGoalSaveBtn")}
                            </button>
                          </form>
                        ) : null}
                        {customGoalError ? (
                          <p role="alert" className="text-caption text-danger">
                            {customGoalError}
                          </p>
                        ) : null}
                      </div>
                    ) : (
                      <ProgressBar
                        className="mt-2"
                        value={dailyGoalPct}
                        label={t("dashboard.dailyGoalLabel")}
                        tone={dailyGoal?.goalMet ? "success" : "primary"}
                      />
                    )}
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
                      "hamame-card-interactive group flex flex-col gap-2.5 rounded-card border border-border bg-surface-1 p-4 shadow-card hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:flex-row sm:items-start sm:gap-3",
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
                creditsExhausted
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
                creditsExhausted && (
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
                        allowance: credits.data.dailyAllowance.toLocaleString(localeFor(lang)),
                        date: new Date(credits.data.resetAt).toLocaleString(localeFor(lang), {
                          dateStyle: "short",
                          timeStyle: "short",
                          hour12: lang === "en",
                        }),
                      })}
                    </p>
                    <Link
                      href="/offres"
                      className="mt-3 inline-flex min-h-touch-target items-center justify-center rounded-control bg-danger px-3 text-meta font-medium text-background transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      {allPacksFree && !isStaff && !hasActivePack
                        ? t("freeMode.claimFreePackCta")
                        : t("aiUpgrade.viewPacks")}
                    </Link>
                  </div>
                )}
              {!credits.isLoading &&
                !credits.error &&
                credits.data &&
                !creditsExhausted && (
                  <div className="mt-2">
                    <p
                      className={cx(
                        "font-display text-h3 font-semibold tabular-nums",
                        credits.data.lowBalance && !isUnlimitedCredits ? "text-warning" : "text-text-primary"
                      )}
                    >
                      {isUnlimitedCredits ? (
                        <span>{t("dashboard.creditsUnlimited")}</span>
                      ) : (
                        <>
                          {credits.data.remainingToday.toLocaleString(localeFor(lang))}
                          <span className="ml-1 text-meta font-medium text-text-secondary">
                            {t("dashboard.remaining", {
                              allowance: credits.data.dailyAllowance.toLocaleString(localeFor(lang)),
                            })}
                          </span>
                        </>
                      )}
                      {credits.data.purchasedCredits ? (
                        <span className="ml-2 text-meta font-semibold text-success">
                          {t("aiChat.purchased", {
                            n: credits.data.purchasedCredits.toLocaleString(localeFor(lang)),
                          })}
                        </span>
                      ) : null}
                    </p>
                    <ProgressBar
                      className="mt-2"
                      value={creditsPct}
                      label={t("dashboard.creditsBarLabel")}
                      tone={credits.data.lowBalance && !isUnlimitedCredits ? "warning" : "secondary"}
                    />
                    {credits.data.lowBalance && !isUnlimitedCredits && (
                      <p className="mt-1.5 text-meta text-warning">{t("dashboard.lowBalance")}</p>
                    )}
                    <p className="mt-1.5 text-caption text-text-tertiary">
                      {t("dashboard.resetAt", {
                        date: new Date(credits.data.resetAt).toLocaleString(localeFor(lang), {
                          timeStyle: "short",
                          dateStyle: "short",
                          hour12: lang === "en",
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
              <article className="rounded-card border border-success/45 bg-success/[0.08] p-card-padding shadow-card">
                <span className="inline-flex items-center rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-[11px] font-bold text-success">
                  {t("freeMode.badge")}
                </span>
                <p className="mt-2 font-display text-h3 font-semibold text-text-primary">
                  {t("freeMode.sidebarTitle")}
                </p>
                <p className="mt-1 text-meta text-text-secondary">
                  {t("freeMode.sidebarDesc")}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link
                    href="/qcm"
                    className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-primary px-4 text-meta font-semibold text-on-accent transition hover:brightness-110"
                  >
                    {t("dashboard.packLaunchQcm")}
                  </Link>
                  {!isStaff && !hasActivePack ? (
                    <Link
                      href="/offres"
                      className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border bg-surface-1 px-4 text-meta font-semibold text-text-primary transition hover:bg-surface-2"
                    >
                      {t("freeMode.claimFreePackCta")}
                    </Link>
                  ) : null}
                </div>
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
                          : !effectiveSubscription
                            ? "free"
                            : effectiveSubscription.cancelledAt && !effectiveSubscription.autoRenew
                              ? "cancelled"
                              : "active"
                  }
                  planName={
                    isStaff
                      ? t("premium.adminPlan")
                      : coveredPackLabel ?? effectiveSubscription?.plan.name
                  }
                  priceLabel={isStaff || !effectiveSubscription ? undefined : subscriptionPrice}
                  renewsAt={
                    isStaff || !effectiveSubscription
                      ? undefined
                      : formatDateShort(effectiveSubscription.currentPeriodEnd, lang)
                  }
                  endsAt={
                    isStaff || !effectiveSubscription || effectiveSubscription.autoRenew
                      ? undefined
                      : formatDateShort(effectiveSubscription.currentPeriodEnd, lang)
                  }
                  cancelsAt={
                    isStaff || !effectiveSubscription?.cancelledAt
                      ? undefined
                      : formatDateShort(effectiveSubscription.currentPeriodEnd, lang)
                  }
                  successMessage={isStaff ? t("premium.adminAll") : undefined}
                  freeDailyAiCredits={credits.data?.dailyAllowance ?? null}
                  isUnlimitedAiCredits={isUnlimitedCredits}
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
          </aside>
        </div>
      </main>

      <Footer />
    </>
  );
}
