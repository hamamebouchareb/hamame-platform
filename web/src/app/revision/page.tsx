"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { apiFetch } from "@/lib/api";
import { invalidateReviewQueue } from "@/lib/review-queue";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { cx } from "@/lib/cx";
import { AppHeader, EmptyState, Footer, LoadingSkeleton, ProgressBar } from "@/components";
import { Button, ButtonLink } from "@/components/Button";
import { Card } from "@/components/Card";
import { RevisionCard, isReviewLocked, type RevisionOutcome } from "@/components/RevisionCard";
import { accentVar } from "@/components/FeatureCard";
import type { DueReviewItem, DueReviewsResponse, ReviewCompleteResponse, ReviewSettings } from "@/lib/types";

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

function MemorySummary({ stats }: { stats: DueReviewsResponse["stats"] }) {
  const { lang, t } = useLanguage();
  const locale = localeFor(lang);
  const peak = Math.max(5, ...stats.forecast.map((day) => day.count));
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "Africa/Algiers" });
  const dateLabel = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "Africa/Algiers" });
  return (
    <Card as="section" aria-label={t("revision.memory")}>
      <h2 className="font-display text-h3 font-bold text-text-primary">{t("revision.memory")}</h2>
      <dl className="mt-3 grid grid-cols-2 gap-3">
        <div>
          <dt className="text-meta text-text-secondary">{t("revision.queued")}</dt>
          <dd className="text-h2 font-bold tabular-nums text-text-primary">{stats.totalQueued}</dd>
        </div>
        <div>
          <dt className="text-meta text-text-secondary">{t("revision.mastered")}</dt>
          <dd className="text-h2 font-bold tabular-nums text-success">{stats.masteredCount}</dd>
        </div>
      </dl>
      <p className="mt-1 text-caption text-text-secondary">{t("revision.masteryHint")}</p>
      <h3 className="mt-4 border-t border-border pt-4 text-meta font-semibold text-text-primary">
        {t("revision.forecast")}
      </h3>
      <ol className="mt-2 grid grid-cols-7 gap-1 text-center text-caption">
        {stats.forecast.map(({ date, count }) => {
          const day = new Date(date);
          return (
            <li key={date} className="flex min-w-0 flex-col gap-1 wrap-anywhere text-text-secondary">
              <span className="font-semibold tabular-nums text-text-primary">{count}</span>
              <span aria-hidden className="mx-auto flex h-12 w-3 items-end rounded-pill bg-surface-3">
                <span className="w-full rounded-pill bg-accent-revision" style={{ height: `${100 * count / peak}%` }} />
              </span>
              <time dateTime={date} title={dateLabel.format(day)} aria-label={dateLabel.format(day)}>
                {weekday.format(day)}
              </time>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

function ReviewPreferences() {
  const { lang, t } = useLanguage();
  const locale = localeFor(lang);
  const resource = useApiResource<{ settings: ReviewSettings }>("/reviews/settings");
  const [draft, setDraft] = useState<ReviewSettings | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const values = draft ?? resource.data?.settings;
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });

  function change(patch: Partial<ReviewSettings>) {
    if (!values) return;
    setDraft({ ...values, ...patch });
    setStatus("idle");
  }

  async function save() {
    if (!values || status === "saving") return;
    const { isEnabled, notificationsEnabled, scheduleDays } = values;
    setStatus("saving");
    try {
      const response = await apiFetch<{ settings: ReviewSettings }>("/reviews/settings", {
        method: "PUT",
        body: JSON.stringify({ isEnabled, notificationsEnabled, scheduleDays }),
      });
      invalidateApiResourceCache("/reviews/settings");
      setDraft(response.settings);
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  }

  return (
    <details className="rounded-card border border-border bg-surface-1 px-card-padding text-text-primary">
      <summary className="min-h-touch-target cursor-pointer py-3 text-body font-semibold">
        {t("revision.settings")}
      </summary>
      {resource.error ? (
        <div className="pb-3">
          <p role="alert" className="text-danger">{t("revision.settingsError")}</p>
          <Button variant="outline" onClick={resource.refetch}>{t("common.retry")}</Button>
        </div>
      ) : values ? (
        <fieldset disabled={status === "saving"} className="min-w-0 border-t border-border pb-4 pt-2">
          {(["isEnabled", "notificationsEnabled"] as const).map((field) => (
            <label key={field} className="flex min-h-touch-target cursor-pointer items-center gap-3 text-body">
              <input type="checkbox" className="size-5 shrink-0 text-base accent-accent-primary"
                checked={values[field]} onChange={(event) => change({ [field]: event.target.checked })} />
              {t(field === "isEnabled" ? "revision.auto" : "revision.notify")}
            </label>
          ))}
          <fieldset className="mt-3 flex min-w-0 flex-wrap gap-2">
            <legend className="mb-2 text-meta font-medium text-text-secondary">{t("revision.days")}</legend>
            {[0, 1, 2, 3, 4, 5, 6].map((day) => {
              const active = values.scheduleDays.includes(day);
              return (
                <Button key={day} size="sm" variant={active ? "primary" : "outline"} aria-pressed={active}
                  onClick={() => change({ scheduleDays: active
                    ? values.scheduleDays.filter((d) => d !== day)
                    : [...values.scheduleDays, day].sort((a, b) => a - b) })}>
                  {weekday.format(Date.UTC(2023, 0, 1 + day))}
                </Button>
              );
            })}
          </fieldset>
          <Button className="mt-4" width="full-mobile" onClick={save}>
            {t(status === "saving" ? "common.loading" : "revision.save")}
          </Button>
          {status === "saved" && <p role="status" className="mt-2 text-meta text-success">{t("revision.saved")}</p>}
          {status === "error" && <p role="alert" className="mt-2 text-meta text-danger">{t("revision.saveError")}</p>}
        </fieldset>
      ) : <LoadingSkeleton className="mb-3 h-12" ariaLabel={t("common.loading")} />}
    </details>
  );
}

interface ReviewSession {
  queue: DueReviewItem[];
  total: number;
  turn: number;
  retries: Set<string>;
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
  const locale = localeFor(lang);
  const canFetch = isHydrated && !!user;

  const [type, setType] = useState("");
  const [selectedModule, setSelectedModule] = useState<DueReviewsResponse["modules"][number] | null>(null);
  const moduleId = selectedModule?.id ?? "";
  const params = new URLSearchParams({ limit: "50" });
  if (type) params.set("type", type);
  if (moduleId) params.set("moduleId", moduleId);
  const dueItems = useApiResource<DueReviewsResponse>(canFetch ? `/reviews/due?${params}` : null);
  const [session, setSession] = useState<ReviewSession | null>(null);
  const pending = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const queue = dueItems.data?.items ?? [];
  const totalDue = dueItems.data?.totalDue ?? queue.length;
  const availableTypes = dueItems.data?.availableTypes ?? [];
  const modules = dueItems.data?.modules ?? [];
  const showTypeFilter = availableTypes.length > 1 || Boolean(type);
  const showModuleFilter = modules.length > 1 || Boolean(moduleId);
  const hasItems = queue.length > 0;
  const playableQueue = queue.filter((card) => !isReviewLocked(card));
  const lockedCount = queue.length - playableQueue.length;
  const express = playableQueue.slice(0, 5);
  const estimatedTime = (session?.queue.length ?? playableQueue.length) * ESTIMATED_SECONDS_PER_ITEM;
  const currentItem = session?.queue[0];
  const accuracyPct = session?.completedCount
    ? Math.round((session.passedCount / session.completedCount) * 100) : null;

  function handleLogout() {
    logout();
    router.push("/login");
  }

  function startSession(cards: DueReviewItem[]) {
    setSession({
      queue: cards,
      total: cards.length,
      turn: 0,
      retries: new Set(),
      completedCount: 0,
      passedCount: 0,
      currentStreak: 0,
      bestStreak: 0,
      nextDueDate: null,
    });
    setError(null);
  }

  function again() {
    if (!session || !currentItem || pending.current || isReviewLocked(currentItem)) return;
    const itemId = currentItem.id;
    // Rotate locally for same-session retry without incrementing completedCount,
    // AND fire a best-effort lapse (quality = 1) so lastReviewedAt = null / dueAt = +1d
    // is persisted even if the student exits early.
    setSession({
      ...session,
      queue: [...session.queue.slice(1), currentItem],
      turn: session.turn + 1,
      retries: new Set(session.retries).add(itemId),
      currentStreak: 0,
    });
    setError(null);
    void apiFetch<ReviewCompleteResponse>(`/reviews/${itemId}/complete`, {
      method: "POST",
      body: JSON.stringify({ quality: 1 }),
    })
      .then(() => {
        invalidateApiResourceCache("/reviews/due");
      })
      .catch(() => {
        // Best-effort lapse persistence; keep the local retry flow uninterrupted.
      });
  }

  async function advance(action: "rate" | "remove" | "skip", quality?: number, outcome?: RevisionOutcome) {
    if (!session || !currentItem || pending.current) return;
    if (action === "rate" && (quality === undefined || isReviewLocked(currentItem))) return;
    if (action === "remove" && !window.confirm(t("revision.confirmRemove"))) return;
    pending.current = true;
    setIsSubmitting(true);
    setError(null);
    try {
      const next = { ...session, queue: session.queue.slice(1), turn: session.turn + 1 };
      if (action === "remove") {
        await apiFetch<void>(`/reviews/${currentItem.id}`, { method: "DELETE" });
        invalidateReviewQueue();
      } else if (action === "rate" && quality !== undefined) {
        const { item } = await apiFetch<ReviewCompleteResponse>(`/reviews/${currentItem.id}/complete`, {
          method: "POST", body: JSON.stringify({ quality }),
        });
        const passed = quality >= 3 && outcome !== "wrong" && !session.retries.has(currentItem.id);
        next.completedCount++;
        if (passed) next.passedCount++;
        next.currentStreak = passed ? session.currentStreak + 1 : 0;
        next.bestStreak = Math.max(next.bestStreak, next.currentStreak);
        if (!next.nextDueDate || Date.parse(item.dueAt) < Date.parse(next.nextDueDate)) {
          next.nextDueDate = item.dueAt;
        }
      }
      if (action !== "skip") invalidateApiResourceCache("/reviews/due");
      setSession(next);
    } catch {
      setError(t(action === "remove" ? "revision.removeError" : "revision.saveError"));
    } finally {
      pending.current = false;
      setIsSubmitting(false);
    }
  }

  function returnToQueue() {
    if (pending.current) return;
    setSession(null);
    setError(null);
    dueItems.refetch();
  }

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

      <main className="mx-auto w-full max-w-3xl flex-1 overflow-x-clip px-card-padding pt-section-gap pb-[calc(6rem+env(safe-area-inset-bottom))]">
        {/* Hero */}
        <section aria-label={t("revision.heroAria")} className="text-center">
          <p className="text-meta font-medium text-accent-soft">{t("revision.kicker")}</p>
          <h1 className="mt-1 font-display text-h1 font-bold leading-tight text-text-primary">{t("nav.revision")}</h1>
          {!session && (
            <p className="mx-auto mt-2 max-w-xl text-body text-text-secondary">{t("revision.heroSubtitle")}</p>
          )}
        </section>

        {/* Landing view */}
        {!session && (
          <div className="mx-auto mt-5 flex max-w-xl flex-col gap-4">
            {(showTypeFilter || showModuleFilter) && (
              <div className={cx("grid gap-3", showTypeFilter && showModuleFilter ? "grid-cols-2" : "grid-cols-1")}>
                {showTypeFilter && (
                  <label className="min-w-0 text-meta font-medium text-text-secondary">
                    {t("revision.type")}
                    <select
                      value={type}
                      onChange={(event) => {
                        setType(event.target.value);
                        setSelectedModule(null);
                      }}
                      className="mt-1 block min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-2 text-base text-text-primary"
                    >
                      <option value="">{t("revision.allTypes")}</option>
                      {(availableTypes.includes("question") || type === "question") && (
                        <option value="question">{t("revision.questions")}</option>
                      )}
                      {(availableTypes.includes("lesson") || type === "lesson") && (
                        <option value="lesson">{t("revision.lessons")}</option>
                      )}
                      {(availableTypes.includes("flashcard") || type === "flashcard") && (
                        <option value="flashcard">{t("revision.flashcards")}</option>
                      )}
                    </select>
                  </label>
                )}
                {showModuleFilter && (
                  <label className="min-w-0 text-meta font-medium text-text-secondary">
                    {t("revision.module")}
                    <select
                      value={moduleId}
                      onChange={(event) => {
                        setSelectedModule(modules.find((entry) => entry.id === event.target.value) ?? null);
                      }}
                      className="mt-1 block min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-2 text-base text-text-primary"
                    >
                      <option value="">{t("revision.allModules")}</option>
                      {selectedModule && !modules.some((entry) => entry.id === moduleId) && (
                        <option value={moduleId}>{selectedModule.name}</option>
                      )}
                      {modules.map((module) => (
                        <option key={module.id} value={module.id}>{module.name}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
            {dueItems.isLoading ? (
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
              <div className="flex flex-col gap-2">
                <EmptyState
                  title={t("revision.emptyTitle")}
                  description={t(type || moduleId ? "revision.noMatch" : "revision.emptyDesc")}
                  action={type || moduleId
                    ? { label: t("revision.reset"), onClick: () => { setType(""); setSelectedModule(null); } }
                    : { label: t("dashboard.createQcm"), href: "/qcm" }}
                />
                {dueItems.data?.stats && (dueItems.data.stats.dueLaterToday > 0 || dueItems.data.stats.nextDueAt) && (
                  <p className="text-center text-meta text-text-secondary">
                    {dueItems.data.stats.dueLaterToday > 0 && dueItems.data.stats.nextDueAt
                      ? t(
                          dueItems.data.stats.dueLaterToday === 1
                            ? "revision.laterTodayOne"
                            : "revision.laterTodayMany",
                          {
                            count: dueItems.data.stats.dueLaterToday,
                            time: new Intl.DateTimeFormat(locale, {
                              hour: "2-digit",
                              minute: "2-digit",
                              timeZone: "Africa/Algiers",
                            }).format(new Date(dueItems.data.stats.nextDueAt)),
                          }
                        )
                      : dueItems.data.stats.nextDueAt
                        ? t("revision.nextScheduled", {
                            date: new Intl.DateTimeFormat(locale, {
                              dateStyle: "medium",
                              timeZone: "Africa/Algiers",
                            }).format(new Date(dueItems.data.stats.nextDueAt)),
                            time: new Intl.DateTimeFormat(locale, {
                              hour: "2-digit",
                              minute: "2-digit",
                              timeZone: "Africa/Algiers",
                            }).format(new Date(dueItems.data.stats.nextDueAt)),
                          })
                        : null}
                  </p>
                )}
              </div>
            ) : playableQueue.length === 0 && lockedCount > 0 ? (
              <article
                aria-live="polite"
                className="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-card-padding shadow-card"
                style={{ borderTop: `3px solid ${accentVar("revision")}` }}
              >
                <h2 className="font-display text-h3 font-semibold text-text-primary">
                  {t("revision.allLockedTitle")}
                </h2>
                <p className="text-meta text-text-secondary">
                  {t(lockedCount === 1 ? "revision.allLockedDescOne" : "revision.allLockedDescMany", {
                    count: lockedCount,
                  })}
                </p>
                <div className="pt-1">
                  <ButtonLink href="/offres" width="full-mobile">
                    {t("revision.offers")}
                  </ButtonLink>
                </div>
              </article>
            ) : (
              <div className="flex flex-col gap-2.5">
                <article
                  aria-live="polite"
                  className="rounded-card border border-border bg-surface-1 p-card-padding shadow-card"
                  style={{ borderTop: `3px solid ${accentVar("revision")}` }}
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <div>
                      <p className="font-display text-display font-bold text-text-primary">
                        {lockedCount > 0 ? playableQueue.length : totalDue}
                      </p>
                      <p className="text-meta text-text-secondary">
                        {t(
                          (lockedCount > 0 ? playableQueue.length : totalDue) > 1
                            ? "revision.itemsMany"
                            : "revision.itemsOne"
                        )}
                      </p>
                      {lockedCount === 0 && totalDue > playableQueue.length && (
                        <p className="mt-0.5 text-caption text-text-tertiary">
                          {t("revision.batchHint", { count: playableQueue.length })}
                        </p>
                      )}
                    </div>
                    <div className="text-end">
                      <p className="font-display text-h3 font-semibold text-text-primary">
                        ~{formatDuration(estimatedTime, t)}
                      </p>
                      <p className="text-meta text-text-tertiary">{t("revision.estTime")}</p>
                    </div>
                  </div>

                  <Button width="full" className="mt-4" onClick={() => startSession(playableQueue)}>
                    {t("revision.start")}
                  </Button>
                  {express.length === 5 && playableQueue.length > 5 && (
                    <Button width="full" variant="outline" className="mt-2" onClick={() => startSession(express)}>
                      {t("revision.express")}
                    </Button>
                  )}
                </article>
                {lockedCount > 0 ? (
                  <p className="flex flex-wrap items-center justify-between gap-2 rounded-panel border border-border bg-surface-2/70 px-3.5 py-2.5 text-caption text-text-secondary">
                    <span>
                      {t(lockedCount === 1 ? "revision.lockedNoteOne" : "revision.lockedNoteMany", {
                        count: lockedCount,
                      })}
                    </span>
                    <Link
                      href="/offres"
                      className="shrink-0 font-semibold text-accent-soft hover:underline"
                    >
                      {t("revision.offers")} →
                    </Link>
                  </p>
                ) : null}
              </div>
            )}
            {!dueItems.isLoading && !dueItems.error && dueItems.data?.stats && (
              <MemorySummary stats={dueItems.data.stats} />
            )}
            <ReviewPreferences />
          </div>
        )}

        {/* Reviewing view with live progress, accuracy pill & combo streak badge */}
        {session && currentItem && (
          <div className="mx-auto mt-section-gap max-w-xl">
            <div className="mb-4 rounded-panel border border-border bg-surface-1 p-3.5 shadow-card">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-meta font-semibold tabular-nums text-text-primary">
                  {session.total - session.queue.length + 1} / {session.total}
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
                value={session.total - session.queue.length}
                max={session.total}
                label={t("revision.sessionProgress")}
                tone={session.currentStreak >= 3 ? "success" : "primary"}
              />
            </div>

            <RevisionCard
              key={`${currentItem.id}:${session.turn}`}
              item={currentItem}
              retrying={session.retries.has(currentItem.id)}
              isSubmitting={isSubmitting}
              error={error}
              onAgain={again}
              onSkip={() => advance("skip")}
              onRate={(quality, outcome) => advance("rate", quality, outcome)}
            />

            <div className="mt-3 flex items-center justify-between text-caption text-text-tertiary">
              <span>
                {t(session.completedCount === 1 ? "revision.doneOne" : "revision.doneMany", {
                  count: session.completedCount,
                })}
              </span>
              <span>
                {t(estimatedTime > 60 ? "revision.remainingMany" : "revision.remainingOne", {
                  time: `~${formatDuration(estimatedTime, t)}`,
                })}
              </span>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <Button size="sm" variant="outline" disabled={isSubmitting} onClick={returnToQueue}>
                {t("revision.finish")}
              </Button>
              <Button size="sm" variant="ghost" disabled={isSubmitting} onClick={() => advance("remove")}>
                {t("revision.remove")}
              </Button>
            </div>
          </div>
        )}

        {/* End-of-queue celebration summary card */}
        {session && !currentItem && (
          <div className="mx-auto mt-section-gap max-w-lg">
            <article
              aria-live="polite"
              className="overflow-hidden rounded-card border border-border bg-surface-1 p-card-padding shadow-card"
              style={{ borderTop: `3px solid ${accentVar("revision")}` }}
            >
              <div className="text-center">
                <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-accent-revision/15 text-2xl">
                  {accuracyPct === null ? "–" : accuracyPct >= 80 ? "🏆" : "🎉"}
                </div>
                <h2 className="mt-2 font-display text-h2 font-bold text-text-primary">
                  {t("revision.summaryTitle")}
                </h2>
                <p className="mt-1 text-meta text-text-secondary">
                  {accuracyPct === null ? t("revision.noneGraded") : accuracyPct >= 80
                    ? t("revision.summaryGreat")
                    : t("revision.summaryKeepGoing")}
                </p>
              </div>

              {accuracyPct !== null && <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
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
                  <p className="text-caption text-text-secondary">{t("revision.firstTry")}</p>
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
              </div>}

              {accuracyPct !== null && <ProgressBar
                className="mt-4"
                value={accuracyPct}
                label={t("revision.successRate")}
                tone={accuracyPct >= 80 ? "success" : "primary"}
              />}

              {session.nextDueDate && (
                <p className="mt-4 text-center text-meta text-text-secondary">
                  {t("revision.nextDue")} <strong className="text-text-primary">
                    {new Date(session.nextDueDate).toLocaleDateString(locale, { dateStyle: "long", timeZone: "Africa/Algiers" })}
                  </strong>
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
                  onClick={returnToQueue}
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
