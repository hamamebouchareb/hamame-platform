"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useLanguage } from "@/context/LanguageContext";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { extractParagraphs, extractRichContent } from "@/lib/richtext";
import { QuestionMediaGallery } from "@/components/QuestionMediaGallery";
import { ExplanationBody } from "@/components/ExplanationBody";
import { Icon } from "@/components/Icon";
import { NoteComposer } from "@/components/NoteComposer";
import { ShareWithFriend } from "@/components/ShareWithFriend";
import type { SessionDetail, SessionResultItem, SessionSummary } from "@/lib/types";

const LETTERS = "ABCDEFGHIJ".split("");
const RESULTS_PAGE_SIZE = 25;

type ResultFilter = "all" | "incorrect" | "correct" | "unanswered";

/** Paper letter (explanation text) → letter shown for this session's option order. */
function presentedLetterMap(options: { orderIndex?: number }[]): Record<string, string> {
  const map: Record<string, string> = {};
  options.forEach((option, index) => {
    if (typeof option.orderIndex !== "number") return;
    const paper = LETTERS[option.orderIndex];
    const shown = LETTERS[index];
    if (paper && shown) map[paper] = shown;
  });
  return map;
}

function isGradable(type: string): boolean {
  return type === "QCM" || type === "QCS";
}

export default function SessionResultsPage() {
  const { user, isHydrated } = useRequireAuth();
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const sessionId = params.id;
  const { t } = useLanguage();

  const { data, error, errorCode, isLoading, refetch } = useApiResource<{
    session: SessionSummary;
    results: SessionResultItem[];
  }>(isHydrated && user ? `/sessions/${sessionId}/results` : null);

  const [activeFilter, setActiveFilter] = useState<ResultFilter>("all");
  const [visibleCount, setVisibleCount] = useState(RESULTS_PAGE_SIZE);
  const [redoError, setRedoError] = useState<string | null>(null);
  const [isRedoing, setIsRedoing] = useState(false);

  const stats = useMemo(() => {
    const results = data?.results ?? [];
    const gradable = results.filter((r) => isGradable(r.question.type));
    const correct = gradable.filter((r) => r.isCorrect === true).length;
    const incorrect = gradable.filter((r) => r.isCorrect === false).length;
    const unanswered = gradable.filter((r) => r.isCorrect === null || r.studentAnswer === null).length;
    const weak = results.filter((r) => r.isCorrect === false || (isGradable(r.question.type) && r.studentAnswer === null));
    return { correct, incorrect, unanswered, weak, gradableCount: gradable.length };
  }, [data]);

  // FR-16 read side — the builder's "Statistiques détaillées" switch gates the results
  // screen's detailed accuracy/breakdown (stat chips + weak-points list). The score card
  // and the per-question review stay visible either way.
  const showDetailedStats = data?.session.showStats !== false;

  const filteredResults = useMemo(() => {
    if (!data) return [];
    switch (activeFilter) {
      case "incorrect":
        return data.results.filter((r) => r.isCorrect === false);
      case "correct":
        return data.results.filter((r) => r.isCorrect === true);
      case "unanswered":
        return data.results.filter((r) => r.studentAnswer === null);
      default:
        return data.results;
    }
  }, [data, activeFilter]);

  const paginatedResults = useMemo(
    () => filteredResults.slice(0, visibleCount),
    [filteredResults, visibleCount]
  );

  const remainingCount = Math.max(0, filteredResults.length - paginatedResults.length);

  function selectFilter(next: ResultFilter) {
    setActiveFilter(next);
    setVisibleCount(RESULTS_PAGE_SIZE);
  }

  function jumpToResultCard(sessionQuestionId: string) {
    if (!data) return;
    // Ensure the target card is rendered (switch to "all" if hidden by current filter
    // and expand visibleCount to include its index) before scrolling to it.
    let targetIdx = filteredResults.findIndex((r) => r.sessionQuestionId === sessionQuestionId);
    if (targetIdx === -1) {
      setActiveFilter("all");
      targetIdx = data.results.findIndex((r) => r.sessionQuestionId === sessionQuestionId);
    }
    if (targetIdx >= visibleCount) {
      setVisibleCount(Math.ceil((targetIdx + 1) / RESULTS_PAGE_SIZE) * RESULTS_PAGE_SIZE);
    }
    window.requestAnimationFrame(() => {
      document.getElementById(`result-${sessionQuestionId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  async function startTargetedSession() {
    if (!data) return;
    setRedoError(null);
    setIsRedoing(true);
    try {
      let unitByQuestionId: Record<string, string> = {};
      try {
        const raw = sessionStorage.getItem(`hamame_session_meta_${sessionId}`);
        if (raw) {
          const parsed = JSON.parse(raw) as { unitByQuestionId?: Record<string, string> };
          unitByQuestionId = parsed.unitByQuestionId ?? {};
        }
      } catch {
        // fall through
      }

      // Fallback: completed session detail still includes unitId per question.
      if (Object.keys(unitByQuestionId).length === 0) {
        const detail = await apiFetch<{ session: SessionDetail }>(`/sessions/${sessionId}`);
        unitByQuestionId = Object.fromEntries(
          detail.session.questions.map((q) => [q.question.id, q.question.unitId])
        );
      }

      const weakQuestionIds = stats.weak.map((r) => r.question.id);
      const unitIds = [
        ...new Set(weakQuestionIds.map((id) => unitByQuestionId[id]).filter((id): id is string => !!id)),
      ];

      if (unitIds.length === 0) {
        setRedoError(t("results.redoError"));
        setIsRedoing(false);
        return;
      }

      const { session } = await apiFetch<{ session: SessionDetail }>("/sessions", {
        method: "POST",
        body: JSON.stringify({
          name: t("results.redoName"),
          mode: "practice",
          unitIds,
          size: Math.min(20, Math.max(5, stats.weak.length * 2)),
        }),
      });
      router.push(`/sessions/${session.id}`);
    } catch (err) {
      const limited = err instanceof ApiError && err.code === "DAILY_QUESTION_LIMIT";
      setRedoError(limited ? t("quota.reachedDesc") : err instanceof ApiError ? err.message : t("player.submitError"));
      setIsRedoing(false);
    }
  }

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center px-card-padding">
        <p className="text-meta text-text-secondary">{t("common.loadingMore")}</p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-background pb-16 text-text-primary">
      <div className="h-0.5 w-full bg-accent-qcm" aria-hidden />

      {/* Sticky top navigation bar — users can always jump straight to Dashboard,
          My Sessions, or New Session without scrolling past 100+ reviewed questions. */}
      <header className="sticky top-0 z-30 border-b border-border bg-surface-1/95 backdrop-blur">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-card-padding">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <Link
              href="/dashboard"
              className="inline-flex min-h-touch-target items-center gap-1.5 rounded-control border border-border bg-surface-2 px-3 text-meta font-medium text-text-primary transition hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              <Icon name="dashboard" size={16} />
              <span>{t("results.navDashboard")}</span>
            </Link>
            <Link
              href="/historique"
              className="inline-flex min-h-touch-target items-center gap-1.5 rounded-control border border-border bg-surface-2 px-3 text-meta font-medium text-text-primary transition hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              <Icon name="history" size={16} />
              <span>{t("results.navSessions")}</span>
            </Link>
          </div>
          <Link
            href="/qcm"
            className="inline-flex min-h-touch-target items-center gap-1.5 rounded-pill bg-accent-qcm px-3.5 text-meta font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            <Icon name="qcm" size={16} />
            <span>{t("results.navNewSession")}</span>
          </Link>
        </div>
      </header>

      <div className="mx-auto max-w-3xl px-3 py-5 sm:px-card-padding sm:py-section-gap">
        {isLoading && !data && (
          <div aria-busy aria-label={t("results.loading")}>
            <div className="hamame-skeleton h-10 w-40" />
            <div className="mt-4 hamame-skeleton h-4 w-56" />
            <div className="mt-8 flex gap-3">
              <div className="hamame-skeleton h-16 flex-1 rounded-card" />
              <div className="hamame-skeleton h-16 flex-1 rounded-card" />
            </div>
            <div className="mt-8 hamame-skeleton h-24 w-full rounded-card" />
          </div>
        )}

        {error && !data && (
          <div className="rounded-card border border-danger bg-surface-2 p-card-padding">
            <p className="text-body text-danger">{error}</p>
            {errorCode === "SESSION_NOT_COMPLETED" ? (
              <Link
                href={`/sessions/${sessionId}`}
                className="mt-3 inline-flex min-h-touch-target items-center text-body font-medium text-accent-soft underline"
              >
                {t("results.backToSession")}
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => refetch()}
                className="mt-3 inline-flex min-h-touch-target items-center justify-center rounded-control bg-accent-qcm px-4 text-body font-medium text-on-accent"
              >
                {t("common.retry")}
              </button>
            )}
          </div>
        )}

        {data && (
          <>
            <p className="text-meta font-medium uppercase tracking-wide text-text-tertiary">{data.session.name}</p>
            <h1 className="mt-1 font-display text-h1 font-semibold text-text-primary">{t("results.title")}</h1>

            {/* Score summary */}
            <section aria-live="polite" className="mt-6 rounded-card-lg border border-border bg-surface-2 p-card-padding shadow-card">
              <p className="text-meta text-text-secondary">{t("results.score")}</p>
              <p className="mt-1 font-display text-display font-bold leading-none text-text-primary">
                {data.session.score === null ? "—" : `${Math.round(data.session.score)}%`}
              </p>
              <p className="mt-2 text-body text-text-secondary">
                {data.session.score === null
                  ? t("results.noGraded")
                  : t(stats.gradableCount === 1 ? "results.accuracyOne" : "results.accuracyMany", { count: stats.gradableCount })}
              </p>

              {showDetailedStats && (
                <div className="mt-5 flex flex-wrap gap-4">
                  <p className="flex items-center gap-2 text-meta text-text-secondary">
                    <span className="h-2.5 w-2.5 rounded-full bg-success" aria-hidden />
                    {t("results.correct", { count: stats.correct })}
                  </p>
                  <p className="flex items-center gap-2 text-meta text-text-secondary">
                    <span className="h-2.5 w-2.5 rounded-full bg-danger" aria-hidden />
                    {t("results.incorrect", { count: stats.incorrect })}
                  </p>
                  {stats.unanswered > 0 && (
                    <p className="flex items-center gap-2 text-meta text-text-tertiary">
                      <span className="h-2.5 w-2.5 rounded-full bg-text-tertiary" aria-hidden />
                      {t("results.unanswered", { count: stats.unanswered })}
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* Primary actions — visually distinct */}
            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={() => {
                  selectFilter(stats.incorrect > 0 ? "incorrect" : "unanswered");
                  document.getElementById("results-detail-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                disabled={stats.weak.length === 0}
                className="inline-flex min-h-touch-target flex-1 items-center justify-center rounded-control border border-border bg-surface-1 px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 disabled:opacity-40"
              >
                {t("results.reviewErrors")}
              </button>
              <button
                type="button"
                onClick={startTargetedSession}
                disabled={isRedoing || stats.weak.length === 0}
                className="inline-flex min-h-touch-target flex-1 items-center justify-center rounded-control bg-accent-qcm px-4 text-body font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110 disabled:opacity-50"
              >
                {isRedoing ? t("results.creating") : t("results.redo")}
              </button>
            </div>
            {redoError && (
              <p role="alert" className="mt-2 text-meta text-danger">
                {redoError}
              </p>
            )}

            {/* Points à revoir — scannable list (hidden by the FR-16 showStats toggle) */}
            {showDetailedStats && (
            <section className="mt-section-gap" aria-label={t("results.weakPoints")}>
              <h2 className="font-display text-h2 font-semibold text-text-primary">{t("results.weakPoints")}</h2>
              {stats.weak.length === 0 ? (
                <p className="mt-2 text-body text-text-secondary">
                  {t("results.noWeak")}
                </p>
              ) : (
                <>
                  <ol className="mt-3 divide-y divide-border border-y border-border">
                    {stats.weak.slice(0, 10).map((item, index) => {
                      const snippet = extractParagraphs(item.question.bodyRichtext)[0] ?? t("results.questionFallback");
                      return (
                        <li key={item.sessionQuestionId} className="flex gap-3 py-3">
                          <span className="mt-0.5 h-2.5 w-2.5 shrink-0 rounded-full bg-danger" aria-hidden />
                          <button
                            type="button"
                            onClick={() => jumpToResultCard(item.sessionQuestionId)}
                            title={snippet}
                            className="min-w-0 flex-1 rounded-control text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                          >
                            <p className="text-meta text-text-tertiary">
                              Q{item.presentedOrder + 1} · {item.question.type}
                              {item.studentAnswer === null ? ` · ${t("results.unansweredShort")}` : ` · ${t("results.incorrectShort")}`}
                            </p>
                            <p className="truncate text-body text-text-primary">{snippet}</p>
                          </button>
                          <span className="sr-only">item {index + 1}</span>
                        </li>
                      );
                    })}
                  </ol>
                  {stats.weak.length > 10 && (
                    <button
                      type="button"
                      onClick={() => {
                        selectFilter(stats.incorrect > 0 ? "incorrect" : "unanswered");
                        document.getElementById("results-detail-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
                      }}
                      className="mt-2 text-meta font-medium text-accent-soft hover:underline"
                    >
                      {t("results.showingCount", { shown: 10, total: stats.weak.length })} — {t("results.reviewErrors")}
                    </button>
                  )}
                </>
              )}
            </section>
            )}

            {/* Detailed results */}
            <section id="results-detail-section" className="mt-section-gap scroll-mt-20" aria-label={t("results.detailTitle")}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-display text-h2 font-semibold text-text-primary">
                  {activeFilter === "incorrect" ? t("results.reviewTitle") : t("results.allTitle")}
                </h2>
                {filteredResults.length > 0 && (
                  <p className="text-caption tabular-nums text-text-tertiary">
                    {t("results.showingCount", { shown: paginatedResults.length, total: filteredResults.length })}
                  </p>
                )}
              </div>

              {/* Filter pills */}
              <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label={t("results.detailTitle")}>
                {(
                  [
                    { id: "all", label: t("results.filterAll"), count: data.results.length },
                    { id: "incorrect", label: t("results.filterIncorrect"), count: stats.incorrect },
                    { id: "correct", label: t("results.filterCorrect"), count: stats.correct },
                    { id: "unanswered", label: t("results.filterUnanswered"), count: stats.unanswered },
                  ] as const
                ).map((pill) => {
                  const selected = activeFilter === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => selectFilter(pill.id)}
                      className={[
                        "inline-flex min-h-[36px] items-center gap-1.5 rounded-pill border px-3 text-meta font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                        selected
                          ? "border-accent-qcm bg-accent-qcm/15 text-accent-soft"
                          : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2",
                      ].join(" ")}
                    >
                      <span>{pill.label}</span>
                      <span className="rounded-pill bg-surface-3 px-1.5 py-0.5 text-caption tabular-nums text-text-tertiary">
                        {pill.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {paginatedResults.length === 0 ? (
                <p className="mt-4 rounded-card border border-border bg-surface-1 p-card-padding text-body text-text-secondary">
                  {t("results.filterEmpty")}
                </p>
              ) : (
              <ul className="mt-4 flex flex-col gap-card-gap">
                {paginatedResults.map((result) => (
                  <li
                    key={result.sessionQuestionId}
                    id={`result-${result.sessionQuestionId}`}
                    className="rounded-card border border-border bg-surface-1 p-card-padding"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-meta font-medium uppercase tracking-wide text-text-tertiary">
                        Question {result.presentedOrder + 1} · {result.question.type}
                      </p>
                      {result.isCorrect === true && (
                        <span className="inline-flex items-center gap-1 text-meta text-success">
                          <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden />
                          Correct
                        </span>
                      )}
                      {result.isCorrect === false && (
                        <span className="inline-flex items-center gap-1 text-meta text-danger">
                          <span className="h-1.5 w-1.5 rounded-full bg-danger" aria-hidden />
                          Incorrect
                        </span>
                      )}
                      {result.isCorrect === null && (
                        <span className="text-meta text-text-tertiary">
                          {isGradable(result.question.type) && result.studentAnswer === null
                            ? t("results.unansweredShort")
                            : t("results.ungraded")}
                        </span>
                      )}
                      <span className="ml-auto">
                        <ShareWithFriend
                          questionId={result.question.id}
                          preview={{
                            text: extractParagraphs(result.question.bodyRichtext).join("\n\n"),
                            options: result.options.map((option) => option.bodyText),
                          }}
                        />
                      </span>
                    </div>

                    <div className="mt-2 flex flex-col gap-2 text-body font-medium leading-relaxed text-text-primary">
                      {extractRichContent(result.question.bodyRichtext).paragraphs.map((paragraph, i) => (
                        <p key={i} className="whitespace-pre-line">{paragraph}</p>
                      ))}
                    </div>
                    {extractRichContent(result.question.bodyRichtext).images.length > 0 ? (
                      <QuestionMediaGallery
                        images={extractRichContent(result.question.bodyRichtext).images}
                        className="mt-3"
                      />
                    ) : null}

                    {result.clinicalCaseParts.length > 0 && (
                      <ol className="mt-3 flex flex-col gap-2">
                        {result.clinicalCaseParts.map((part) => (
                          <li
                            key={part.id}
                            className="rounded-input border border-border bg-surface-2 px-3 py-2 text-meta text-text-primary"
                          >
                            <p className="whitespace-pre-line font-medium">
                              <span className="mr-1.5 text-accent-soft">{part.partOrder}.</span>
                              {part.promptText}
                            </p>
                            {part.expectedAnswerText ? (
                              <p className="mt-1 whitespace-pre-line text-success">{part.expectedAnswerText}</p>
                            ) : null}
                          </li>
                        ))}
                      </ol>
                    )}

                    {result.options.length > 0 && (
                      <ul className="mt-3 flex flex-col gap-1.5">
                        {result.options.map((option, index) => {
                          const wasSelected =
                            result.studentAnswer?.selectedOptionIds?.includes(option.id) ?? false;
                          // Correct and selected-wrong must be distinguishable at once.
                          const tone =
                            option.isCorrect && wasSelected
                              ? "border-success bg-success/10 text-success"
                              : option.isCorrect
                                ? "border-success/60 text-success"
                                : wasSelected
                                  ? "border-danger bg-danger/10 text-danger"
                                  : "border-border text-text-secondary";
                          return (
                            <li
                              key={option.id}
                              className={`flex items-start gap-2.5 rounded-input border px-3 py-2 text-meta ${tone}`}
                            >
                              <span
                                aria-hidden
                                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-caption font-bold ${
                                  option.isCorrect
                                    ? "bg-success text-on-accent"
                                    : wasSelected
                                      ? "bg-danger text-on-accent"
                                      : "bg-surface-3 text-text-secondary"
                                }`}
                              >
                                {LETTERS[index]}
                              </span>
                              <span className="min-w-0 flex-1 pt-0.5">
                                {option.bodyText}
                                {wasSelected ? t("results.yourChoice") : ""}
                                {option.isCorrect ? t("results.rightAnswer") : ""}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    {result.options.length === 0 && (
                      <p className="mt-3 text-meta text-text-secondary">
                        {t("results.yourAnswer", {
                          answer: result.studentAnswer?.freeTextAnswer || t("results.noAnswer"),
                        })}
                      </p>
                    )}

                    {result.explanationLocked ? (
                      <section className="mt-3 rounded-input border border-border bg-surface-2/60 px-3 py-3 sm:px-4">
                        <p className="text-meta font-semibold text-text-primary">
                          🔒 {t("qcard.explanationLockedTitle")}
                        </p>
                        <p className="mt-1 text-caption text-text-secondary">{t("qcard.explanationLockedDesc")}</p>
                        <Link
                          href="/offres"
                          className="mt-2 inline-flex text-meta font-semibold text-accent-soft hover:underline"
                        >
                          {t("qcard.unlockExplanations")}
                        </Link>
                      </section>
                    ) : (() => {
                      const expl = extractRichContent(result.explanation);
                      if (expl.paragraphs.length === 0 && expl.images.length === 0) return null;
                      return (
                        <section className="mt-3 rounded-input border border-border bg-surface-2/60 px-3 py-3 sm:px-4">
                          <h3 className="mb-2 text-meta font-semibold uppercase tracking-wide text-accent-soft">
                            {t("qcard.explanation")}
                          </h3>
                          <ExplanationBody
                            paragraphs={expl.paragraphs}
                            images={expl.images}
                            letterMap={presentedLetterMap(result.options)}
                            correctLetters={result.options
                              .map((option, index) => (option.isCorrect ? LETTERS[index] : null))
                              .filter((letter): letter is string => letter !== null)}
                          />
                        </section>
                      );
                    })()}

                    <NoteComposer questionId={result.question.id} className="mt-3" />
                  </li>
                ))}
              </ul>
              )}

              {remainingCount > 0 && (
                <div className="mt-5 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((prev) => prev + RESULTS_PAGE_SIZE)}
                    className="inline-flex min-h-touch-target items-center justify-center rounded-control border border-border bg-surface-1 px-5 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    {t("results.loadMore", { remaining: remainingCount })}
                  </button>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
