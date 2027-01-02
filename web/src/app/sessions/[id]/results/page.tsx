"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useLanguage } from "@/context/LanguageContext";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { clampSessionName } from "@/lib/session-name";
import { extractRichContent } from "@/lib/richtext";
import { computeSessionDurationSeconds, formatStudyDuration } from "@/lib/format-duration";
import { QuestionMediaGallery } from "@/components/QuestionMediaGallery";
import { ExplanationBody } from "@/components/ExplanationBody";
import { MarkdownContent, renderInlineMarkdown } from "@/components/MarkdownContent";
import { AiExplainPanel } from "@/components/AiExplainPanel";
import { QrocGradingPanel } from "@/components/QrocGradingPanel";
import { SimulationAiDebriefPanel } from "@/components/SimulationAiDebriefPanel";
import { EnqueueReviewButton } from "@/components/EnqueueReviewButton";
import { Icon } from "@/components/Icon";
import { NoteComposer } from "@/components/NoteComposer";
import { ShareWithFriend } from "@/components/ShareWithFriend";
import { useToast } from "@/components/Toast";
import type {
  SelfGradeResponse,
  SessionDetail,
  SessionResultItem,
  SessionSummary,
  TwoSystemSessionScores,
} from "@/lib/types";

const LETTERS = "ABCDEFGHIJ".split("");
const RESULTS_PAGE_SIZE = 25;
const RING_RADIUS = 46;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

type ResultFilter = "all" | "incorrect" | "correct" | "unanswered" | "marked";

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

function isUnanswered(item: SessionResultItem): boolean {
  return item.studentAnswer === null;
}

function formatDuration(
  startedAt: string,
  completedAt: string | null,
  timeLimitSeconds?: number | null
): string | null {
  const seconds = computeSessionDurationSeconds(startedAt, completedAt, timeLimitSeconds);
  if (seconds === null) return null;
  return formatStudyDuration(Math.max(1, seconds));
}

function readMarkedIds(sessionId: string): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = sessionStorage.getItem(`hamame_session_meta_${sessionId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { markedSessionQuestionIds?: unknown };
    if (!Array.isArray(parsed.markedSessionQuestionIds)) return [];
    return parsed.markedSessionQuestionIds.filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
}

export default function SessionResultsPage() {
  const { user, isHydrated } = useRequireAuth();
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const sessionId = params.id;
  const { t } = useLanguage();
  const toast = useToast();

  const { data, error, errorCode, isLoading, refetch } = useApiResource<{
    session: SessionSummary;
    scoring?: TwoSystemSessionScores;
    results: SessionResultItem[];
  }>(isHydrated && user ? `/sessions/${sessionId}/results` : null);

  const [activeFilter, setActiveFilter] = useState<ResultFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(RESULTS_PAGE_SIZE);
  const [pendingScrollId, setPendingScrollId] = useState<string | null>(null);
  const [redoError, setRedoError] = useState<string | null>(null);
  const [isRedoing, setIsRedoing] = useState(false);
  const [isContinuing, setIsContinuing] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [isEnqueuingErrors, setIsEnqueuingErrors] = useState(false);
  const [enqueuedSessionId, setEnqueuedSessionId] = useState<string | null>(null);
  const [markedIdsList, setMarkedIdsList] = useState<string[]>([]);
  const [selfGradeBySqId, setSelfGradeBySqId] = useState<Record<string, boolean>>({});
  const [scoreOverride, setScoreOverride] = useState<number | null | undefined>(undefined);
  const enqueuedErrorsDone = enqueuedSessionId === sessionId;

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setMarkedIdsList(readMarkedIds(sessionId));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [sessionId]);

  const markedIdSet = useMemo(() => new Set(markedIdsList), [markedIdsList]);
  const sessionCreateAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      sessionCreateAbortRef.current?.abort();
    };
  }, []);

  const effectiveResults = useMemo(() => {
    const raw = data?.results ?? [];
    if (Object.keys(selfGradeBySqId).length === 0) return raw;
    return raw.map((r) =>
      Object.prototype.hasOwnProperty.call(selfGradeBySqId, r.sessionQuestionId)
        ? { ...r, isCorrect: selfGradeBySqId[r.sessionQuestionId]! }
        : r
    );
  }, [data, selfGradeBySqId]);

  const stats = useMemo(() => {
    const results = effectiveResults;
    const isQrocGraded = (r: SessionResultItem) =>
      r.question.type === "QROC" && (r.isCorrect === true || r.isCorrect === false);
    const gradable = results.filter((r) => isGradable(r.question.type) || isQrocGraded(r));
    const correct = gradable.filter((r) => r.isCorrect === true).length;
    const incorrect = gradable.filter((r) => r.isCorrect === false).length;
    const ungradedQrocCount = results.filter(
      (r) => r.question.type === "QROC" && r.isCorrect === null
    ).length;
    const unanswered = results.filter(isUnanswered).length;
    const marked = results.filter((r) => markedIdSet.has(r.sessionQuestionId)).length;
    const weak = results.filter(
      (r) => r.isCorrect === false || (isGradable(r.question.type) && r.studentAnswer === null)
    );
    const incorrectItems = results.filter((r) => r.isCorrect === false);
    return {
      correct,
      incorrect,
      unanswered,
      ungradedQrocCount,
      answeredGradable: correct + incorrect,
      marked,
      weak,
      incorrectItems,
      gradableCount: gradable.length,
      totalCount: results.length,
    };
  }, [effectiveResults, markedIdSet]);

  // FR-16 read side — the builder's "Statistiques détaillées" switch gates the results
  // screen's detailed accuracy/breakdown (stat chips, ratio bar, weak-points list). The
  // score card and the per-question review stay visible either way.
  const showDetailedStats = data?.session.showStats !== false;
  const isUntimedPractice =
    data?.session.mode === "practice" &&
    !(data.session.timeLimitSeconds !== null && data.session.timeLimitSeconds !== undefined && data.session.timeLimitSeconds > 0);

  const liveScoring = useMemo<TwoSystemSessionScores | null>(() => {
    if (!data) return null;
    if (data.scoring && Object.keys(selfGradeBySqId).length === 0) {
      return data.scoring;
    }
    let gradedCount = 0;
    let toutOuRienPoints = 0;
    let partielPoints = 0;
    let ungradedQrocCount = 0;

    for (const item of effectiveResults) {
      const hasAttempt = item.studentAnswer !== null;
      if (isGradable(item.question.type)) {
        if (isUntimedPractice && !hasAttempt) continue;
        gradedCount += 1;
        if (item.isCorrect === true) toutOuRienPoints += 1;
        if (hasAttempt) {
          if (item.question.type === "QCS") {
            partielPoints += item.isCorrect === true ? 1 : 0;
          } else {
            const correctIds = new Set(item.options.filter((o) => o.isCorrect === true).map((o) => o.id));
            const selectedIds = item.studentAnswer?.selectedOptionIds ?? [];
            if (correctIds.size > 0 && selectedIds.length > 0) {
              const uniqueSelected = new Set(selectedIds);
              let tp = 0;
              let fp = 0;
              for (const id of uniqueSelected) {
                if (correctIds.has(id)) tp += 1;
                else fp += 1;
              }
              partielPoints += Math.min(1, Math.max(0, (tp - fp) / correctIds.size));
            } else if (item.options.length === 0 && item.isCorrect === true) {
              partielPoints += 1;
            }
          }
        }
      } else if (item.question.type === "QROC") {
        if (hasAttempt && (item.isCorrect === true || item.isCorrect === false)) {
          gradedCount += 1;
          const pt = item.isCorrect === true ? 1 : 0;
          toutOuRienPoints += pt;
          partielPoints += pt;
        } else {
          ungradedQrocCount += 1;
        }
      }
    }

    const round2 = (v: number) => Math.round(v * 100) / 100;
    return {
      toutOuRien: {
        noteOutOf20: gradedCount > 0 ? round2((toutOuRienPoints / gradedCount) * 20) : null,
        points: round2(toutOuRienPoints),
        gradedCount,
      },
      partiel: {
        noteOutOf20: gradedCount > 0 ? round2((partielPoints / gradedCount) * 20) : null,
        points: round2(partielPoints),
        gradedCount,
      },
      ungradedQrocCount,
    };
  }, [data, effectiveResults, isUntimedPractice, selfGradeBySqId]);

  const filteredResults = useMemo(() => {
    if (effectiveResults.length === 0) return [];
    let list: SessionResultItem[];
    switch (activeFilter) {
      case "incorrect":
        list = effectiveResults.filter((r) => r.isCorrect === false);
        break;
      case "correct":
        list = effectiveResults.filter((r) => r.isCorrect === true);
        break;
      case "unanswered":
        list = effectiveResults.filter(isUnanswered);
        break;
      case "marked":
        list = effectiveResults.filter((r) => markedIdSet.has(r.sessionQuestionId));
        break;
      default:
        list = effectiveResults;
        break;
    }

    const q = searchQuery.trim().toLowerCase();
    if (!q) return list;

    return list.filter((item) => {
      const numLabel = `q${item.presentedOrder + 1} question ${item.presentedOrder + 1}`;
      if (numLabel.includes(q)) return true;
      const bodyText = extractRichContent(item.question.bodyRichtext).paragraphs.join(" ").toLowerCase();
      if (bodyText.includes(q)) return true;
      if (item.options.some((opt) => opt.bodyText.toLowerCase().includes(q))) return true;
      if (item.clinicalCaseParts.some((part) => part.promptText.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [effectiveResults, activeFilter, markedIdSet, searchQuery]);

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
    // Ensure the target card is rendered (switch to "all" & clear search if hidden,
    // and expand visibleCount to include its index) before scrolling in useEffect.
    let targetIdx = filteredResults.findIndex((r) => r.sessionQuestionId === sessionQuestionId);
    if (targetIdx === -1) {
      setActiveFilter("all");
      setSearchQuery("");
      targetIdx = data.results.findIndex((r) => r.sessionQuestionId === sessionQuestionId);
    }
    if (targetIdx >= visibleCount) {
      setVisibleCount(Math.ceil((targetIdx + 1) / RESULTS_PAGE_SIZE) * RESULTS_PAGE_SIZE);
    }
    setPendingScrollId(sessionQuestionId);
  }

  useEffect(() => {
    if (!pendingScrollId) return;
    const el = document.getElementById(`result-${pendingScrollId}`);
    if (!el) return;
    const frame = window.requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      setPendingScrollId(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pendingScrollId, activeFilter, visibleCount, searchQuery]);

  async function handleShareScore() {
    if (!data) return;
    const roundedScore = data.session.score === null ? null : Math.round(data.session.score);
    const shareText =
      roundedScore !== null
        ? t("results.shareText", {
            score: roundedScore,
            name: data.session.name,
            correct: stats.correct,
            total: stats.gradableCount,
          })
        : t("results.shareTextNoScore", {
            name: data.session.name,
            total: stats.totalCount,
          });

    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: t("results.shareTitle"),
          text: shareText,
        });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }

    try {
      await navigator.clipboard.writeText(shareText);
      setShareCopied(true);
      toast.success({ title: t("results.shareCopiedToast") });
      window.setTimeout(() => setShareCopied(false), 2000);
    } catch {
      toast.error({ title: t("results.shareFail") });
    }
  }

  async function handleEnqueueAllErrors() {
    if (isEnqueuingErrors || enqueuedErrorsDone || stats.incorrectItems.length === 0) return;
    setIsEnqueuingErrors(true);
    try {
      const uniqueQuestionIds = [...new Set(stats.incorrectItems.map((r) => r.question.id))];
      const settled = await Promise.allSettled(
        uniqueQuestionIds.map((questionId) =>
          apiFetch("/reviews/enqueue", {
            method: "POST",
            body: JSON.stringify({ questionId }),
          })
        )
      );
      const succeeded = settled.filter((r) => r.status === "fulfilled").length;
      if (succeeded > 0) {
        setEnqueuedSessionId(sessionId);
        toast.success({ title: t("results.enqueueErrorsSuccess", { count: succeeded }) });
      } else {
        toast.error({ title: t("results.enqueueErrorsFail") });
      }
    } finally {
      setIsEnqueuingErrors(false);
    }
  }

  async function startTargetedSession() {
    if (!data) return;
    sessionCreateAbortRef.current?.abort();
    const controller = new AbortController();
    sessionCreateAbortRef.current = controller;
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
        const detail = await apiFetch<{ session: SessionDetail }>(`/sessions/${sessionId}`, {
          signal: controller.signal,
        });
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
        signal: controller.signal,
        body: JSON.stringify({
          name: t("results.redoName"),
          mode: "practice",
          unitIds,
          size: Math.min(20, Math.max(5, stats.weak.length * 2)),
        }),
      });
      if (controller.signal.aborted) return;
      router.push(`/sessions/${session.id}`);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return;
      }
      setRedoError(err instanceof ApiError ? err.message : t("player.submitError"));
      setIsRedoing(false);
    }
  }

  async function startContinuationSession() {
    const cont = data?.session.continuation;
    if (!data || !cont || cont.remainingUnansweredCount <= 0 || isContinuing) return;
    sessionCreateAbortRef.current?.abort();
    const controller = new AbortController();
    sessionCreateAbortRef.current = controller;
    setRedoError(null);
    setIsContinuing(true);
    try {
      const { session } = await apiFetch<{ session: SessionDetail }>("/sessions", {
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify({
          name: clampSessionName(t("results.continueRemainingName", { name: data.session.name })),
          mode: "practice",
          onlyUnanswered: true,
          size: Math.min(cont.remainingUnansweredCount, 1000),
          ...(cont.moduleIds && cont.moduleIds.length > 0 ? { moduleIds: cont.moduleIds } : {}),
          ...(cont.unitIds && cont.unitIds.length > 0 ? { unitIds: cont.unitIds } : {}),
        }),
      });
      if (controller.signal.aborted) return;
      router.push(`/sessions/${session.id}`);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return;
      }
      setRedoError(err instanceof ApiError ? err.message : t("player.submitError"));
      setIsContinuing(false);
    }
  }

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-dvh items-center justify-center px-card-padding">
        <p className="text-meta text-text-secondary">{t("common.loadingMore")}</p>
      </main>
    );
  }

  const effectiveScore = scoreOverride !== undefined ? scoreOverride : (data?.session.score ?? null);
  const roundedScore = effectiveScore === null || effectiveScore === undefined ? null : Math.round(effectiveScore);
  const scoreStrokeClass =
    roundedScore === null
      ? "stroke-border"
      : roundedScore >= 75
        ? "stroke-success"
        : roundedScore >= 50
          ? "stroke-warning"
          : "stroke-danger";
  const scoreTier =
    roundedScore === null
      ? null
      : roundedScore >= 85
        ? { label: t("results.tierExcellent"), tone: "border-success/40 bg-success/10 text-success" }
        : roundedScore >= 75
          ? { label: t("results.tierVeryGood"), tone: "border-success/40 bg-success/10 text-success" }
          : roundedScore >= 50
            ? { label: t("results.tierGood"), tone: "border-warning/40 bg-warning/10 text-warning" }
            : { label: t("results.tierReview"), tone: "border-danger/40 bg-danger/10 text-danger" };
  const ringOffset =
    roundedScore === null
      ? RING_CIRCUMFERENCE
      : RING_CIRCUMFERENCE * (1 - Math.max(0, Math.min(100, roundedScore)) / 100);
  const durationLabel = data
    ? formatDuration(data.session.startedAt, data.session.completedAt, data.session.timeLimitSeconds)
    : null;
  const ratioTotal = stats.correct + stats.incorrect + stats.unanswered;
  const continuation = data?.session.continuation ?? null;

  return (
    <main className="min-h-dvh overflow-x-clip bg-background pb-24 text-text-primary md:pb-16">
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

            {/* Visual Score Hero Card */}
            <section aria-live="polite" className="mt-6 rounded-card-lg border border-border bg-surface-2 p-card-padding shadow-card">
              <div className="flex flex-col items-start gap-5 sm:flex-row sm:items-center">
                {/* Circular Score Ring */}
                <div className="relative flex h-28 w-28 shrink-0 items-center justify-center">
                  <svg className="h-28 w-28 -rotate-90" viewBox="0 0 112 112" aria-hidden="true">
                    <circle
                      cx="56"
                      cy="56"
                      r={RING_RADIUS}
                      fill="none"
                      strokeWidth="9"
                      className="stroke-surface-3"
                    />
                    <circle
                      cx="56"
                      cy="56"
                      r={RING_RADIUS}
                      fill="none"
                      strokeWidth="9"
                      strokeLinecap="round"
                      strokeDasharray={RING_CIRCUMFERENCE}
                      strokeDashoffset={ringOffset}
                      className={`${scoreStrokeClass} transition-[stroke-dashoffset] duration-500`}
                    />
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                    <span className="font-display text-2xl font-bold leading-none tabular-nums text-text-primary">
                      {roundedScore === null ? "—" : `${roundedScore}%`}
                    </span>
                    <span className="mt-1 text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
                      {t("results.score")}
                    </span>
                  </div>
                </div>

                {/* Tier, Accuracy, Duration & Share */}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {scoreTier ? (
                      <span className={`inline-flex items-center rounded-pill border px-2.5 py-0.5 text-caption font-semibold ${scoreTier.tone}`}>
                        {scoreTier.label}
                      </span>
                    ) : null}
                    {durationLabel ? (
                      <span className="inline-flex items-center gap-1 rounded-pill border border-border bg-surface-1 px-2.5 py-0.5 text-caption font-medium tabular-nums text-text-secondary">
                        <Icon name="history" size={13} />
                        {t("results.duration", { duration: durationLabel })}
                      </span>
                    ) : null}
                  </div>

                  <p className="mt-2 text-body text-text-secondary">
                    {roundedScore === null
                      ? t("results.noGraded")
                      : isUntimedPractice
                        ? stats.unanswered > 0
                          ? t("results.answeredSummaryPractice", {
                              correct: stats.correct,
                              answered: stats.answeredGradable,
                              unanswered: stats.unanswered,
                            })
                          : t("results.answeredSummaryPracticeAll", {
                              correct: stats.correct,
                              answered: stats.answeredGradable,
                            })
                        : t(stats.gradableCount === 1 ? "results.accuracyOne" : "results.accuracyMany", { count: stats.gradableCount })}
                  </p>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleShareScore()}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-control border border-border bg-surface-1 px-3 text-meta font-medium text-text-primary transition hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      <Icon name="send" size={15} />
                      <span>{shareCopied ? t("results.shareCopied") : t("results.shareScore")}</span>
                    </button>
                  </div>
                </div>
              </div>

              {liveScoring && (
                <div className="mt-5 border-t border-border pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-meta font-semibold uppercase tracking-wide text-text-secondary">
                      {t("results.noteCardTitle")}
                    </h2>
                    {liveScoring.ungradedQrocCount > 0 && (
                      <span className="inline-flex items-center rounded-pill border border-warning/30 bg-warning/10 px-2.5 py-0.5 text-caption font-medium text-warning">
                        {t("qroc.ungradedBadge", { count: liveScoring.ungradedQrocCount })}
                      </span>
                    )}
                  </div>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-card border border-border bg-surface-1 p-3.5">
                      <p className="text-caption font-medium uppercase tracking-wide text-text-tertiary">
                        {t("results.systemToutOuRien")}
                      </p>
                      <p className="mt-1 font-display text-2xl font-bold tabular-nums text-text-primary">
                        {liveScoring.toutOuRien.noteOutOf20 === null
                          ? "—"
                          : `${liveScoring.toutOuRien.noteOutOf20.toFixed(2)} / 20`}
                      </p>
                      <p className="mt-0.5 text-caption tabular-nums text-text-secondary">
                        {t("results.notePoints", {
                          points: liveScoring.toutOuRien.points,
                          total: liveScoring.toutOuRien.gradedCount,
                        })}
                      </p>
                    </div>
                    <div className="rounded-card border border-border bg-surface-1 p-3.5">
                      <p className="text-caption font-medium uppercase tracking-wide text-text-tertiary">
                        {t("results.systemPartiel")}
                      </p>
                      <p className="mt-1 font-display text-2xl font-bold tabular-nums text-accent-qcm">
                        {liveScoring.partiel.noteOutOf20 === null
                          ? "—"
                          : `${liveScoring.partiel.noteOutOf20.toFixed(2)} / 20`}
                      </p>
                      <p className="mt-0.5 text-caption tabular-nums text-text-secondary">
                        {t("results.notePoints", {
                          points: liveScoring.partiel.points,
                          total: liveScoring.partiel.gradedCount,
                        })}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2.5 text-caption text-text-tertiary">
                    {t("results.qcsBinaryNote")}
                  </p>
                </div>
              )}

              {showDetailedStats && ratioTotal > 0 && (
                <div className="mt-5 border-t border-border pt-4">
                  {/* Segmented ratio bar */}
                  <div
                    role="img"
                    aria-label={t("results.ratioBarAria")}
                    className="flex h-2.5 w-full overflow-hidden rounded-pill bg-surface-3"
                  >
                    {stats.correct > 0 ? (
                      <div
                        className="h-full bg-success transition-[width] duration-300"
                        style={{ width: `${(stats.correct / ratioTotal) * 100}%` }}
                      />
                    ) : null}
                    {stats.incorrect > 0 ? (
                      <div
                        className="h-full bg-danger transition-[width] duration-300"
                        style={{ width: `${(stats.incorrect / ratioTotal) * 100}%` }}
                      />
                    ) : null}
                    {stats.unanswered > 0 ? (
                      <div
                        className="h-full bg-text-tertiary/50 transition-[width] duration-300"
                        style={{ width: `${(stats.unanswered / ratioTotal) * 100}%` }}
                      />
                    ) : null}
                  </div>

                  <div className="mt-3 flex flex-wrap gap-4">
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
                </div>
              )}
            </section>

            {/* Post-Exam AI Debrief for completed exam sessions */}
            {data.session.mode === "exam" && data.session.completedAt ? (
              <SimulationAiDebriefPanel sessionId={sessionId} className="mt-6" />
            ) : null}

            {/* Continue remaining unanswered QCM (untimed practice scoped to module/unit) */}
            {continuation && continuation.remainingUnansweredCount > 0 && (
              <div className="mt-6">
                <button
                  type="button"
                  onClick={() => void startContinuationSession()}
                  disabled={isContinuing || isRedoing}
                  className="inline-flex min-h-touch-target w-full items-center justify-center gap-2 rounded-pill bg-accent-qcm px-5 text-body font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50"
                >
                  <Icon name="qcm" size={18} />
                  <span>
                    {isContinuing
                      ? t("results.continueRemainingBusy")
                      : t("results.continueRemaining", {
                          count: Math.min(continuation.remainingUnansweredCount, 1000),
                        })}
                  </span>
                </button>
              </div>
            )}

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
                onClick={() => void startTargetedSession()}
                disabled={isRedoing || stats.weak.length === 0}
                className="inline-flex min-h-touch-target flex-1 items-center justify-center rounded-control bg-accent-qcm px-4 text-body font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110 disabled:opacity-50"
              >
                {isRedoing ? t("results.creating") : t("results.redo")}
              </button>
            </div>

            {stats.incorrect > 0 && (
              <div className="mt-3">
                <button
                  type="button"
                  onClick={() => void handleEnqueueAllErrors()}
                  disabled={isEnqueuingErrors || enqueuedErrorsDone}
                  className={[
                    "inline-flex min-h-touch-target w-full items-center justify-center gap-2 rounded-control border px-4 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                    enqueuedErrorsDone
                      ? "border-success/50 bg-success/10 text-success"
                      : "border-accent-qcm/40 bg-accent-qcm/10 text-accent-soft hover:bg-accent-qcm/15 disabled:opacity-60",
                  ].join(" ")}
                >
                  <Icon name="revision" size={16} />
                  <span>
                    {isEnqueuingErrors
                      ? t("results.enqueueErrorsBusy")
                      : enqueuedErrorsDone
                        ? t("results.enqueueErrorsDone")
                        : t("results.enqueueErrors")}
                  </span>
                </button>
              </div>
            )}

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
                        const snippet = extractRichContent(item.question.bodyRichtext).paragraphs[0] ?? t("results.questionFallback");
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

              {/* Compact search input */}
              <div className="relative mt-3">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary">
                  <Icon name="search" size={16} />
                </span>
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(event) => {
                    setSearchQuery(event.target.value);
                    setVisibleCount(RESULTS_PAGE_SIZE);
                  }}
                  placeholder={t("results.searchPlaceholder")}
                  aria-label={t("results.searchPlaceholder")}
                  className="min-h-touch-target w-full rounded-input border border-border bg-surface-1 pl-9 pr-10 text-[16px] text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:text-meta"
                />
                {searchQuery.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setVisibleCount(RESULTS_PAGE_SIZE);
                    }}
                    aria-label={t("results.searchClear")}
                    title={t("results.searchClear")}
                    className="absolute right-1.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-input text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    <Icon name="close" size={16} />
                  </button>
                ) : null}
              </div>

              {/* Filter pills */}
              <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={t("results.detailTitle")}>
                {stats.ungradedQrocCount > 0 ? (
                  <span className="inline-flex min-h-[36px] items-center rounded-pill border border-warning/40 bg-warning/10 px-3 text-caption font-semibold text-warning">
                    {t("qroc.ungradedBadge", { count: stats.ungradedQrocCount })}
                  </span>
                ) : null}
                {(
                  [
                    { id: "all" as const, label: t("results.filterAll"), count: data.results.length },
                    { id: "incorrect" as const, label: t("results.filterIncorrect"), count: stats.incorrect },
                    { id: "correct" as const, label: t("results.filterCorrect"), count: stats.correct },
                    { id: "unanswered" as const, label: t("results.filterUnanswered"), count: stats.unanswered },
                    ...(stats.marked > 0
                      ? [{ id: "marked" as const, label: t("results.filterMarked"), count: stats.marked }]
                      : []),
                  ]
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
                <div className="mt-4 rounded-card border border-border bg-surface-1 p-card-padding">
                  <p className="text-body text-text-secondary">
                    {searchQuery.trim() ? t("results.searchEmpty") : t("results.filterEmpty")}
                  </p>
                  {searchQuery.trim() ? (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="mt-2 text-meta font-medium text-accent-soft hover:underline"
                    >
                      {t("results.searchClear")}
                    </button>
                  ) : null}
                </div>
              ) : (
                <ul className="mt-4 flex flex-col gap-card-gap">
                  {paginatedResults.map((result) => {
                    const richBody = extractRichContent(result.question.bodyRichtext);
                    const letterMap = presentedLetterMap(result.options);
                    const isMarked = markedIdSet.has(result.sessionQuestionId);
                    const expl = result.explanationLocked ? null : extractRichContent(result.explanation);
                    return (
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
                              {t("results.badgeCorrect")}
                            </span>
                          )}
                          {result.isCorrect === false && (
                            <span className="inline-flex items-center gap-1 text-meta text-danger">
                              <span className="h-1.5 w-1.5 rounded-full bg-danger" aria-hidden />
                              {t("results.badgeIncorrect")}
                            </span>
                          )}
                          {result.isCorrect === null && (
                            <span className="text-meta text-text-tertiary">
                              {isGradable(result.question.type) && result.studentAnswer === null
                                ? t("results.unansweredShort")
                                : t("results.ungraded")}
                            </span>
                          )}
                          {isMarked ? (
                            <span className="inline-flex items-center gap-1 rounded-pill border border-accent-secondary/40 bg-accent-secondary/10 px-2 py-0.5 text-caption font-medium text-accent-secondary">
                              <Icon name="bookmark" size={12} />
                              {t("results.markedBadge")}
                            </span>
                          ) : null}
                          <span className="ms-auto">
                            <ShareWithFriend
                              questionId={result.question.id}
                              preview={{
                                text: richBody.paragraphs.join("\n\n"),
                                options: result.options.map((option) => option.bodyText),
                              }}
                            />
                          </span>
                        </div>

                        <div className="mt-2 flex flex-col gap-2">
                          {richBody.paragraphs.map((paragraph, i) => (
                            <MarkdownContent
                              key={i}
                              text={paragraph}
                              compact
                              tone="primary"
                              className="text-body font-medium leading-relaxed"
                            />
                          ))}
                        </div>
                        {richBody.images.length > 0 ? (
                          <QuestionMediaGallery images={richBody.images} className="mt-3" />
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
                                    {renderInlineMarkdown(option.bodyText, true)}
                                    {wasSelected ? t("results.yourChoice") : ""}
                                    {option.isCorrect ? t("results.rightAnswer") : ""}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        )}

                        {result.question.type === "QROC" && (
                          <div className="mt-3 flex flex-col gap-3">
                            <div className="rounded-input border border-border bg-surface-2 px-3.5 py-2.5">
                              <p className="text-caption font-semibold uppercase tracking-wide text-text-tertiary">
                                {t("results.yourAnswer", { answer: "" }).replace(/\s*:\s*$/, "")}
                              </p>
                              <p className="mt-1 whitespace-pre-line break-words text-meta leading-relaxed text-text-primary">
                                {result.studentAnswer?.freeTextAnswer || t("results.noAnswer")}
                              </p>
                            </div>
                            {!result.explanationLocked && result.studentAnswer !== null ? (
                              <QrocGradingPanel
                                sessionId={sessionId}
                                questionId={result.question.id}
                                studentAnswer={result.studentAnswer.freeTextAnswer ?? ""}
                                modelAnswer={result.modelAnswer ?? result.question.modelAnswer ?? null}
                                fallbackExplanationText={expl ? expl.paragraphs.join("\n\n") : ""}
                                isCorrect={result.isCorrect}
                                onSelfGraded={(res: SelfGradeResponse) => {
                                  setSelfGradeBySqId((prev) => ({
                                    ...prev,
                                    [result.sessionQuestionId]: res.attempt.isCorrect,
                                  }));
                                  setScoreOverride(res.sessionScore);
                                }}
                              />
                            ) : null}
                          </div>
                        )}

                        {result.question.type === "CLINICAL_CASE" && result.options.length === 0 && (
                          <p className="mt-3 whitespace-pre-line text-meta text-text-secondary">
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
                        ) : expl && (expl.paragraphs.length > 0 || expl.images.length > 0) ? (
                          <section className="mt-3 rounded-input border border-border bg-surface-2/60 px-3 py-3 sm:px-4">
                            <h3 className="mb-2 text-meta font-semibold uppercase tracking-wide text-accent-soft">
                              {t("qcard.explanation")}
                            </h3>
                            <ExplanationBody
                              paragraphs={expl.paragraphs}
                              images={expl.images}
                              letterMap={letterMap}
                              correctLetters={result.options
                                .map((option, index) => (option.isCorrect ? LETTERS[index] : null))
                                .filter((letter): letter is string => letter !== null)}
                            />
                          </section>
                        ) : null}

                        <div className="mt-3">
                          <AiExplainPanel
                            questionId={result.question.id}
                            sessionId={sessionId}
                            letterMap={letterMap}
                          />
                        </div>

                        <div className="mt-3 flex flex-wrap items-start gap-2.5">
                          <EnqueueReviewButton questionId={result.question.id} />
                          <NoteComposer
                            questionId={result.question.id}
                            quickInsert={{
                              stem: richBody.paragraphs.join("\n\n"),
                              explanation:
                                expl && expl.paragraphs.length > 0
                                  ? expl.paragraphs.join("\n")
                                  : undefined,
                            }}
                          />
                        </div>
                      </li>
                    );
                  })}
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
