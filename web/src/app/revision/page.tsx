"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { apiFetch } from "@/lib/api";
import { useApiResource } from "@/lib/useApiResource";
import { cx } from "@/lib/cx";
import { AppHeader, EmptyState, Footer, LoadingSkeleton, ProgressBar } from "@/components";
import { RevisionCard, type RevisionOutcome } from "@/components/RevisionCard";
import { accentVar } from "@/components/FeatureCard";
import type { DueReviewItem, ReviewCompleteResponse, ReviewSettings } from "@/lib/types";

const ESTIMATED_SECONDS_PER_ITEM = 20;

type DurationT = (
  key: "revision.seconds" | "revision.oneMinute" | "revision.minutes",
  vars?: Record<string, string | number | null | undefined>
) => string;

function formatDuration(seconds: number, t: DurationT): string {
  if (seconds < 60) return t("revision.seconds", { count: seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes === 1) return t("revision.oneMinute");
  return t("revision.minutes", { count: minutes });
}

function formatDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleDateString(localeFor(lang), { dateStyle: "long" });
}

type View = "landing" | "reviewing" | "summary";

interface ReviewSession {
  queue: DueReviewItem[];
  currentIndex: number;
  completedCount: number;
  passedCount: number;
  currentStreak: number;
  bestStreak: number;
  nextDueDate: string | null;
}

export default function RevisionPage() {
  const { logout } = useAuth();
  const router = useRouter();
  const { user, isHydrated } = useRequireAuth();
  const { lang, t } = useLanguage();
  const canFetch = isHydrated && !!user;

  const dueItems = useApiResource<{ items: DueReviewItem[]; totalDue?: number }>(
    canFetch ? "/reviews/due?limit=50" : null
  );
  const settings = useApiResource<{ settings: ReviewSettings }>(canFetch ? "/reviews/settings" : null);

  const [view, setView] = useState<View>("landing");
  const [session, setSession] = useState<ReviewSession | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const queue = dueItems.data?.items ?? [];
  const totalDue = dueItems.data?.totalDue ?? queue.length;
  const hasItems = queue.length > 0;
  const isLoading = dueItems.isLoading || settings.isLoading;

  const estimatedTime = useMemo(() => {
    if (!session) return queue.length * ESTIMATED_SECONDS_PER_ITEM;
    const remaining = session.queue.length - session.currentIndex;
    return remaining * ESTIMATED_SECONDS_PER_ITEM;
  }, [queue.length, session]);

  const currentItem =
    session && session.currentIndex < session.queue.length
      ? session.queue[session.currentIndex]
      : null;

  const accuracyPct = useMemo(() => {
    if (!session || session.completedCount === 0) return null;
    return Math.round((session.passedCount / session.completedCount) * 100);
  }, [session]);

  function handleLogout() {
    logout();
    router.push("/login");
  }

  function startSession() {
    setSession({
      queue: [...queue],
      currentIndex: 0,
      completedCount: 0,
      passedCount: 0,
      currentStreak: 0,
      bestStreak: 0,
      nextDueDate: null,
    });
    setView("reviewing");
    setError(null);
  }

  const completeItem = useCallback(
    async (quality: number, outcome?: RevisionOutcome) => {
      if (!currentItem || isSubmitting) return;
      setIsSubmitting(true);
      setError(null);

      try {
        const response = await apiFetch<ReviewCompleteResponse>(
          `/reviews/${currentItem.id}/complete`,
          {
            method: "POST",
            body: JSON.stringify({ quality }),
          }
        );

        const passed = quality >= 3 && outcome !== "wrong";

        setSession((prev) => {
          if (!prev) return prev;
          const nextIndex = prev.currentIndex + 1;
          const isDone = nextIndex >= prev.queue.length;
          const nextStreak = passed ? prev.currentStreak + 1 : 0;
          const nextBestStreak = Math.max(prev.bestStreak, nextStreak);

          if (isDone) {
            queueMicrotask(() => setView("summary"));
          }

          return {
            ...prev,
            currentIndex: nextIndex,
            completedCount: prev.completedCount + 1,
            passedCount: prev.passedCount + (passed ? 1 : 0),
            currentStreak: nextStreak,
            bestStreak: nextBestStreak,
            nextDueDate: (() => {
              const due = response.item.dueAt;
              if (!prev.nextDueDate) return due;
              return new Date(due).getTime() < new Date(prev.nextDueDate).getTime()
                ? due
                : prev.nextDueDate;
            })(),
          };
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : t("revision.saveError");
        setError(message);
      } finally {
        setIsSubmitting(false);
      }
    },
    [currentItem, isSubmitting, t]
  );

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center px-card-padding">
        <LoadingSkeleton className="h-8 w-48" ariaLabel={t("common.loading")} />
      </main>
    );
  }

  return (
    <>
      <AppHeader user={user} onLogout={handleLogout} />

      <main className="mx-auto w-full max-w-3xl flex-1 px-card-padding py-section-gap">
        {/* Hero */}
        <section aria-label={t("revision.heroAria")} className="text-center">
          <p className="text-meta font-medium uppercase tracking-wide text-accent-soft">{t("revision.kicker")}</p>
          <h1 className="mt-2 font-display text-h1 font-bold leading-tight text-text-primary md:text-hero">{t("nav.revision")}</h1>
          <p className="mx-auto mt-3 max-w-xl text-body text-text-secondary">
            {t("revision.heroSubtitle")}
          </p>
        </section>

        {/* Landing view */}
        {view === "landing" && (
          <>
            {isLoading ? (
              <div className="mx-auto mt-section-gap flex max-w-lg flex-col gap-4">
                <div className="rounded-card border border-border bg-surface-1 p-card-padding shadow-card">
                  <LoadingSkeleton className="h-5 w-40" ariaLabel={t("revision.loadRevisions")} />
                  <LoadingSkeleton className="mt-3 h-8 w-24" ariaLabel="" />
                </div>
                <LoadingSkeleton className="h-12 w-full rounded-card" ariaLabel="" />
              </div>
            ) : dueItems.error ? (
              <div className="mx-auto mt-section-gap max-w-lg rounded-card border border-danger bg-surface-1 p-card-padding">
                <p role="alert" className="text-body text-danger">
                  {t("revision.loadError", { error: dueItems.error })}
                </p>
                <button
                  type="button"
                  onClick={dueItems.refetch}
                  className="mt-3 inline-flex min-h-touch-target w-full items-center justify-center rounded-control border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2 sm:w-auto"
                >
                  {t("common.retry")}
                </button>
              </div>
            ) : !hasItems ? (
              <div className="mx-auto mt-section-gap max-w-lg">
                <EmptyState
                  title={t("revision.emptyTitle")}
                  description={t("revision.emptyDesc")}
                  action={{ label: t("dashboard.createQcm"), href: "/qcm" }}
                />
              </div>
            ) : (
              <div className="mx-auto mt-section-gap max-w-lg">
                <article
                  aria-live="polite"
                  className="rounded-card border border-border bg-surface-1 p-card-padding shadow-card"
                  style={{ borderTop: `3px solid ${accentVar("revision")}` }}
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <div>
                      <p className="font-display text-display font-bold text-text-primary">{totalDue}</p>
                      <p className="text-meta text-text-secondary">
                        {t(totalDue > 1 ? "revision.itemsMany" : "revision.itemsOne")}
                      </p>
                      {totalDue > queue.length && (
                        <p className="mt-0.5 text-caption text-text-tertiary">
                          {t("revision.batchHint", { count: queue.length })}
                        </p>
                      )}
                    </div>
                    <div className="text-right">
                      <p className="font-display text-h3 font-semibold text-text-primary">
                        ~{formatDuration(estimatedTime, t)}
                      </p>
                      <p className="text-meta text-text-tertiary">{t("revision.estTime")}</p>
                    </div>
                  </div>

                  <ProgressBar
                    className="mt-4"
                    value={0}
                    label={t("revision.sessionProgress")}
                    valueLabel="0%"
                    tone="primary"
                  />
                </article>

                <button
                  type="button"
                  onClick={startSession}
                  className="mt-4 inline-flex min-h-touch-target w-full items-center justify-center gap-2 rounded-control bg-accent-primary px-5 text-body font-medium text-on-accent shadow-glow-primary transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("revision.start")}
                </button>

                {settings.data?.settings && settings.data.settings.isEnabled && (
                  <p className="mt-3 text-center text-caption text-text-tertiary">
                    {t("revision.enabledDays", {
                      days:
                        settings.data.settings.scheduleDays.length > 0
                          ? settings.data.settings.scheduleDays.join(", ")
                          : t("revision.noDays"),
                    })}
                  </p>
                )}
              </div>
            )}
          </>
        )}

        {/* Reviewing view with live progress, accuracy pill & combo streak badge */}
        {view === "reviewing" && session && currentItem && (
          <div className="mx-auto mt-section-gap max-w-xl">
            <div className="mb-4 rounded-panel border border-border bg-surface-1 p-3.5 shadow-card">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-meta font-semibold tabular-nums text-text-primary">
                  {session.currentIndex + 1} / {session.queue.length}
                </span>

                <div className="flex flex-wrap items-center gap-1.5">
                  {accuracyPct !== null ? (
                    <span
                      className={cx(
                        "inline-flex items-center gap-1 rounded-pill border px-2.5 py-0.5 text-caption font-semibold tabular-nums",
                        accuracyPct >= 75
                          ? "border-success/50 bg-success/10 text-success"
                          : accuracyPct >= 50
                            ? "border-accent-primary/50 bg-accent-primary/10 text-accent-soft"
                            : "border-warning/50 bg-warning/10 text-warning"
                      )}
                    >
                      {t("revision.accuracyPill", { pct: accuracyPct })}
                    </span>
                  ) : null}

                  {session.currentStreak >= 2 ? (
                    <span
                      role="status"
                      className="inline-flex items-center gap-1 rounded-pill border border-warning/60 bg-warning/15 px-2.5 py-0.5 text-caption font-bold text-warning"
                    >
                      🔥 {t("revision.comboStreak", { count: session.currentStreak })}
                    </span>
                  ) : null}
                </div>
              </div>

              <ProgressBar
                value={session.completedCount}
                max={session.queue.length}
                label={t("revision.sessionProgress")}
                tone={session.currentStreak >= 3 ? "success" : "primary"}
              />
            </div>

            <RevisionCard
              item={currentItem}
              isSubmitting={isSubmitting}
              error={error}
              onRate={completeItem}
            />

            <div className="mt-3 flex items-center justify-between text-caption text-text-tertiary">
              <span>
                {t(session.completedCount > 1 ? "revision.doneMany" : "revision.doneOne", {
                  count: session.completedCount,
                })}
              </span>
              <span>
                {t(estimatedTime > 60 ? "revision.remainingMany" : "revision.remainingOne", {
                  time: `~${formatDuration(estimatedTime, t)}`,
                })}
              </span>
            </div>
          </div>
        )}

        {/* End-of-queue celebration summary card */}
        {view === "summary" && session && (
          <div className="mx-auto mt-section-gap max-w-lg">
            <article
              aria-live="polite"
              className="overflow-hidden rounded-card border border-border bg-surface-1 p-card-padding shadow-card"
              style={{ borderTop: `3px solid ${accentVar("revision")}` }}
            >
              <div className="text-center">
                <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-accent-revision/15 text-2xl">
                  {accuracyPct !== null && accuracyPct >= 80 ? "🏆" : "🎉"}
                </div>
                <h2 className="mt-2 font-display text-h2 font-bold text-text-primary">
                  {t("revision.summaryTitle")}
                </h2>
                <p className="mt-1 text-meta text-text-secondary">
                  {accuracyPct !== null && accuracyPct >= 80
                    ? t("revision.summaryGreat")
                    : t("revision.summaryKeepGoing")}
                </p>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-panel border border-border bg-surface-2/70 px-3 py-3 text-center">
                  <p className="font-display text-h2 font-bold tabular-nums text-text-primary">
                    {session.completedCount}
                  </p>
                  <p className="text-caption text-text-secondary">{t("revision.reviewed")}</p>
                </div>
                <div className="rounded-panel border border-success/35 bg-success/8 px-3 py-3 text-center">
                  <p className="font-display text-h2 font-bold tabular-nums text-success">
                    {accuracyPct ?? 0}%
                  </p>
                  <p className="text-caption text-text-secondary">{t("revision.accuracyLabel")}</p>
                </div>
                <div className="rounded-panel border border-warning/35 bg-warning/8 px-3 py-3 text-center">
                  <p className="font-display text-h2 font-bold tabular-nums text-warning">
                    🔥 {session.bestStreak}
                  </p>
                  <p className="text-caption text-text-secondary">{t("revision.bestStreak")}</p>
                </div>
                <div className="rounded-panel border border-border bg-surface-2/70 px-3 py-3 text-center">
                  <p className="font-display text-h2 font-bold tabular-nums text-danger">
                    {session.completedCount - session.passedCount}
                  </p>
                  <p className="text-caption text-text-secondary">{t("revision.toReview")}</p>
                </div>
              </div>

              <ProgressBar
                className="mt-4"
                value={accuracyPct ?? 0}
                label={t("revision.successRate")}
                tone={(accuracyPct ?? 0) >= 80 ? "success" : "primary"}
              />

              {session.nextDueDate && (
                <p className="mt-4 text-center text-meta text-text-secondary">
                  {t("revision.nextDue")} <strong className="text-text-primary">{formatDate(session.nextDueDate, lang)}</strong>
                </p>
              )}
            </article>

            <div className="mt-4 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => router.push("/qcm")}
                className="inline-flex min-h-touch-target w-full items-center justify-center gap-2 rounded-control bg-accent-primary px-5 text-body font-semibold text-on-accent shadow-glow-primary transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("revision.goToQcm")}
              </button>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => {
                    setView("landing");
                    setSession(null);
                    setError(null);
                    dueItems.refetch();
                  }}
                  className="inline-flex min-h-touch-target w-full items-center justify-center gap-2 rounded-control border border-border px-4 text-meta font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("revision.backToReviews")}
                </button>
                <button
                  type="button"
                  onClick={() => router.push("/dashboard")}
                  className="inline-flex min-h-touch-target w-full items-center justify-center gap-2 rounded-control border border-border px-4 text-meta font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("revision.backToDashboard")}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      <Footer />
    </>
  );
}
