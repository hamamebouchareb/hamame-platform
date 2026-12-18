"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useLanguage } from "@/context/LanguageContext";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { extractParagraphs, extractRichContent } from "@/lib/richtext";
import { EnqueueReviewButton, LoadingSkeleton, Modal, NoteComposer, NotesDrawerButton, QuestionCard, StudyTimer } from "@/components";
import { Icon } from "@/components/Icon";
import { useToast } from "@/components/Toast";
import type { AnswerAttemptResponse, AnswerStatsResponse, SessionDetail, SessionQuestionEntry } from "@/lib/types";

// P7 report categories (MedSparkDZ-confirmed shape) mapped onto the existing
// POST /api/questions/:id/report contract ({reason, severity?}) — the mapping
// below IS the work, not a pass-through: their three UI kinds become our
// reason text + severity tier. `reason` stays French on purpose: it is stored
// verbatim for the moderation queue, so the triage taxonomy must not shift
// with the UI language — only `labelKey` translates.
const REPORT_TYPES = [
  { id: "incorrect", labelKey: "player.reportIncorrect", reason: "Réponse incorrecte", severity: "high" },
  { id: "typo", labelKey: "player.reportTypo", reason: "Faute de frappe", severity: "normal" },
  { id: "other", labelKey: "player.reportOther", reason: "Autre", severity: "normal" },
] as const;

type ReportTypeId = (typeof REPORT_TYPES)[number]["id"];

interface AnswerState {
  selectedOptionIds: string[];
  freeText: string;
  submitted: boolean;
  isCorrect?: boolean | null;
  explanationParagraphs?: string[];
  explanationLocked?: boolean;
  submitError?: string | null;
  /** Correct option ids (practice mode, post-submit only — never in exam mode). */
  correctOptionIds?: string[];
  /** Community pick-rates (practice mode, post-submit only; null = no data). */
  answerStats?: { attempts: number; byOption: Record<string, number> } | null;
}

function emptyAnswerState(): AnswerState {
  return { selectedOptionIds: [], freeText: "", submitted: false };
}

function formatSource(
  source: string,
  t: (key: "builder.sourceOfficial" | "builder.sourceHamame" | "builder.sourceAi") => string
): string {
  switch (source) {
    case "official_exam":
      return t("builder.sourceOfficial");
    case "hamame_authored":
      return t("builder.sourceHamame");
    case "ai_generated":
      return t("builder.sourceAi");
    default:
      return source;
  }
}

function formatRemaining(totalSeconds: number): string {
  const s = Math.max(0, totalSeconds);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}

// Interrupted-session marker read by the dashboard resume bar. localStorage is the
// resume source of truth — the backend has no active-session endpoint.
const ACTIVE_SESSION_KEY = "hamame_active_session";

const NAV_PAGE_SIZE = 100;
type NavFilter = "all" | "unanswered" | "marked" | "wrong";
const NAV_FILTER_KEYS = {
  all: "player.filterAll",
  unanswered: "player.filterUnanswered",
  marked: "player.filterMarked",
  wrong: "player.filterWrong",
} as const;

function clearActiveSession() {
  try {
    window.localStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch {
    // localStorage may be unavailable — the stale marker simply never shows a resume.
  }
}

export default function SessionQuestionPage() {
  const { user, isHydrated } = useRequireAuth();
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const sessionId = params.id;
  const toast = useToast();
  const { t } = useLanguage();

  const { data, error, isLoading, refetch } = useApiResource<{ session: SessionDetail }>(
    isHydrated && user ? `/sessions/${sessionId}` : null
  );
  const session = data?.session?.id === sessionId ? data.session : null;

  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, AnswerState>>({});
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const [markedForReview, setMarkedForReview] = useState<Record<string, boolean>>({});
  const [isSubmittingAnswer, setIsSubmittingAnswer] = useState(false);
  const inFlightSubmitRef = useRef<Promise<void> | null>(null);
  const [isFinishing, setIsFinishing] = useState(false);
  const [finishingTarget, setFinishingTarget] = useState<"results" | "sessions" | "dashboard" | null>(null);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [exitOpen, setExitOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // Exam-expiry state: set when a timed exam hits remainingSeconds === 0 or an
  // answer call comes back SESSION_TIME_EXPIRED / SESSION_ALREADY_COMPLETED.
  // Locks every answer control (see the mutators + isSubmitting below) and
  // shows the banner; practice and untimed sessions never touch it.
  const [timeUp, setTimeUp] = useState(false);
  const autoFinishRef = useRef(false);

  // Fresh session id = fresh per-session state (the component itself is not
  // remounted when navigating between sessions).
  useEffect(() => {
    setCurrentIndex(0);
    setAnswers({});
    setMarkedForReview({});
    setIsSubmittingAnswer(false);
    setIsFinishing(false);
    setFinishingTarget(null);
    setFinishError(null);
    setTimeUp(false);
    autoFinishRef.current = false;
    setNavOpen(false);
    setReportOpen(false);
    setExitOpen(false);
  }, [sessionId]);

  // A completed session has nothing left to answer here — drop the resume marker and
  // send the user straight to its results instead of showing (now-frozen) question UI.
  useEffect(() => {
    if (session && session.completedAt) {
      clearActiveSession();
      router.replace(`/sessions/${sessionId}/results`);
    }
  }, [session, sessionId, router]);

  // Persist the interrupted-session marker while the session is live, so the dashboard
  // resume bar can offer "Reprendre l'étude" after an ungraceful leave (browser close,
  // tab switch, crash). Explicit exits below call clearActiveSession().
  useEffect(() => {
    if (session && !session.completedAt && session.questions.length > 0) {
      try {
        window.localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify({ id: sessionId, name: session.name }));
      } catch {
        // localStorage may be unavailable — the resume prompt simply won't show.
      }
    }
  }, [session, sessionId]);

  const timed = session?.timeLimitSeconds != null && session.timeLimitSeconds > 0;

  useEffect(() => {
    if (!session) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [session]);

  const remainingSeconds = useMemo(() => {
    if (!session?.timeLimitSeconds) return null;
    const endsAt = new Date(session.startedAt).getTime() + session.timeLimitSeconds * 1000;
    return Math.max(0, Math.floor((endsAt - nowMs) / 1000));
  }, [session, nowMs]);

  // Task 3a — practice elapsed timer (count-up): same 1s tick, derived from the
  // existing startedAt field. Exam mode keeps its countdown above, unchanged.
  const elapsedSeconds = useMemo(() => {
    if (!session || timed) return null;
    return Math.max(0, Math.floor((nowMs - new Date(session.startedAt).getTime()) / 1000));
  }, [session, timed, nowMs]);

  const questions = useMemo(() => session?.questions ?? [], [session]);
  const currentEntry: SessionQuestionEntry | undefined = questions[currentIndex];
  const currentAnswer = currentEntry
    ? (answers[currentEntry.sessionQuestionId] ?? emptyAnswerState())
    : emptyAnswerState();
  const isMarked = currentEntry ? !!markedForReview[currentEntry.sessionQuestionId] : false;

  const answeredCount = useMemo(
    () => questions.filter((q) => answers[q.sessionQuestionId]?.submitted).length,
    [questions, answers]
  );

  const progressPct = questions.length > 0 ? ((currentIndex + 1) / questions.length) * 100 : 0;

  function setCurrentAnswer(updater: (prev: AnswerState) => AnswerState) {
    if (!currentEntry) return;
    setAnswers((prev) => ({
      ...prev,
      [currentEntry.sessionQuestionId]: updater(prev[currentEntry.sessionQuestionId] ?? emptyAnswerState()),
    }));
  }

  function toggleQcmOption(optionId: string) {
    if (currentAnswer.submitted || timeUp || isSubmittingAnswer) return;
    setCurrentAnswer((prev) => ({
      ...prev,
      selectedOptionIds: prev.selectedOptionIds.includes(optionId)
        ? prev.selectedOptionIds.filter((id) => id !== optionId)
        : [...prev.selectedOptionIds, optionId],
    }));
  }

  function selectQcsOption(optionId: string) {
    if (currentAnswer.submitted || timeUp || isSubmittingAnswer) return;
    setCurrentAnswer((prev) => ({ ...prev, selectedOptionIds: [optionId] }));
  }

  function setFreeText(value: string) {
    if (currentAnswer.submitted || timeUp || isSubmittingAnswer) return;
    setCurrentAnswer((prev) => ({ ...prev, freeText: value }));
  }

  function toggleMarkForReview() {
    if (!currentEntry) return;
    setMarkedForReview((prev) => ({
      ...prev,
      [currentEntry.sessionQuestionId]: !prev[currentEntry.sessionQuestionId],
    }));
  }

  async function handleSubmitAnswer() {
    if (!session || !currentEntry || isSubmittingAnswer) return;
    const activeSessionId = sessionId;
    const targetEntry = currentEntry;
    const isChoiceType = targetEntry.question.type === "QCM" || targetEntry.question.type === "QCS";
    const selectedIds = currentAnswer.selectedOptionIds;
    const freeText = currentAnswer.freeText;

    setIsSubmittingAnswer(true);
    setCurrentAnswer((prev) => ({ ...prev, submitError: null }));

    const submitPromise = (async () => {
      try {
        const { attempt } = await apiFetch<{ attempt: AnswerAttemptResponse }>(
          `/sessions/${activeSessionId}/answers`,
          {
            method: "POST",
            body: JSON.stringify({
              questionId: targetEntry.question.id,
              ...(isChoiceType ? { selectedOptionIds: selectedIds } : { freeTextAnswer: freeText }),
            }),
          }
        );

        const explanationContent = attempt.explanation ? extractRichContent(attempt.explanation) : null;
        setAnswers((prev) => ({
          ...prev,
          [targetEntry.sessionQuestionId]: {
            ...(prev[targetEntry.sessionQuestionId] ?? emptyAnswerState()),
            submitted: true,
            submitError: null,
            isCorrect: attempt.isCorrect,
            explanationParagraphs: explanationContent?.paragraphs,
            explanationImages: explanationContent?.images,
            explanationLocked: Boolean(attempt.explanationLocked),
            correctOptionIds: attempt.correctOptionIds,
          },
        }));

        // Community pick-rates: enrichment only, practice + choice types. Fire-and-forget
        // so it never blocks setIsSubmittingAnswer(false).
        if (session.mode === "practice" && isChoiceType) {
          const statsQuestionId = targetEntry.question.id;
          const statsSessionQuestionId = targetEntry.sessionQuestionId;
          void apiFetch<AnswerStatsResponse>(`/questions/${statsQuestionId}/answer-stats`)
            .then((stats) => {
              if (stats.options.length > 0) {
                const byOption: Record<string, number> = {};
                for (const option of stats.options) byOption[option.optionId] = option.percentage;
                setAnswers((prev) => ({
                  ...prev,
                  [statsSessionQuestionId]: {
                    ...(prev[statsSessionQuestionId] ?? emptyAnswerState()),
                    answerStats: { attempts: stats.attempts, byOption },
                  },
                }));
              }
            })
            .catch(() => undefined);
        }
      } catch (err) {
        if (
          err instanceof ApiError &&
          (err.code === "SESSION_TIME_EXPIRED" || err.code === "SESSION_ALREADY_COMPLETED")
        ) {
          setTimeUp(true);
          if (!autoFinishRef.current) {
            autoFinishRef.current = true;
            void handleFinishSession();
          }
          return;
        }
        setAnswers((prev) => ({
          ...prev,
          [targetEntry.sessionQuestionId]: {
            ...(prev[targetEntry.sessionQuestionId] ?? emptyAnswerState()),
            submitError: err instanceof ApiError ? err.message : t("player.submitError"),
          },
        }));
      } finally {
        setIsSubmittingAnswer(false);
      }
    })();

    inFlightSubmitRef.current = submitPromise;
    try {
      await submitPromise;
    } finally {
      if (inFlightSubmitRef.current === submitPromise) {
        inFlightSubmitRef.current = null;
      }
    }
  }

  async function handleFinishSession(destination: "results" | "sessions" | "dashboard" = "results") {
    if (isFinishing) return;
    setFinishError(null);
    setIsFinishing(true);
    setFinishingTarget(destination);
    try {
      // Persist unitIds for wrong/marked questions so results can start a targeted redo
      // without a backend shape change (results payload has no unitId).
      try {
        const unitByQuestionId = Object.fromEntries(
          questions.map((q) => [q.question.id, q.question.unitId])
        );
        sessionStorage.setItem(
          `hamame_session_meta_${sessionId}`,
          JSON.stringify({ unitByQuestionId, markedSessionQuestionIds: Object.keys(markedForReview).filter((id) => markedForReview[id]) })
        );
      } catch {
        // sessionStorage may be unavailable — targeted redo still falls back to faculties.
      }
      await apiFetch(`/sessions/${sessionId}/submit`, { method: "POST" });
      clearActiveSession();
      setExitOpen(false);
      if (destination === "sessions") {
        router.push("/historique");
      } else if (destination === "dashboard") {
        router.push("/dashboard");
      } else {
        router.push(`/sessions/${sessionId}/results`);
      }
    } catch (err) {
      setFinishError(err instanceof ApiError ? err.message : t("player.submitError"));
      setIsFinishing(false);
      setFinishingTarget(null);
    }
  }

  function openExitDialog() {
    setFinishError(null);
    setExitOpen(true);
  }

  const isTimedExam = !!session && session.mode === "exam" && timed && !session.completedAt;

  // Timed-exam auto-finish: when the countdown hits zero, lock the controls,
  // flush a pending selection/text once (the server still accepts it inside
  // its 30 s grace — failures, including late grace, are ignored), then run
  // the exact same finalize path as a manual submit. The ref guard makes
  // re-renders and double ticks unable to fire twice; practice and untimed
  // sessions never enter (isTimedExam).
  useEffect(() => {
    if (!isTimedExam || remainingSeconds !== 0 || autoFinishRef.current) return;
    if (!session) return;
    autoFinishRef.current = true;
    setTimeUp(true);
    void (async () => {
      if (inFlightSubmitRef.current) {
        await inFlightSubmitRef.current.catch(() => undefined);
      }
      const latestAnswers = answersRef.current;
      const unsubmitted = session.questions.filter((entry) => {
        const state = latestAnswers[entry.sessionQuestionId];
        if (!state || state.submitted) return false;
        const isChoiceType = entry.question.type === "QCM" || entry.question.type === "QCS";
        return isChoiceType ? state.selectedOptionIds.length > 0 : state.freeText.trim().length > 0;
      });
      if (unsubmitted.length > 0) {
        await Promise.allSettled(
          unsubmitted.map(async (entry) => {
            const state = latestAnswers[entry.sessionQuestionId]!;
            const isChoiceType = entry.question.type === "QCM" || entry.question.type === "QCS";
            await apiFetch<{ attempt: AnswerAttemptResponse }>(`/sessions/${sessionId}/answers`, {
              method: "POST",
              body: JSON.stringify({
                questionId: entry.question.id,
                ...(isChoiceType
                  ? { selectedOptionIds: state.selectedOptionIds }
                  : { freeTextAnswer: state.freeText }),
              }),
            });
            setAnswers((prev) => ({
              ...prev,
              [entry.sessionQuestionId]: {
                ...(prev[entry.sessionQuestionId] ?? emptyAnswerState()),
                submitted: true,
              },
            }));
          })
        );
      }
      await handleFinishSession();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTimedExam, remainingSeconds, sessionId]);

  // Fullscreen toggle state (mirrors the reference "Plein écran" control).
  // Synced from the fullscreenchange event so Esc-exits update the icon too.
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    function onFullscreenChange() {
      setIsFullscreen(document.fullscreenElement != null);
    }
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      void document.documentElement.requestFullscreen().catch(() => undefined);
    }
  }

  // P7 report flow: icon button in the header opens a small modal (type +
  // optional description) that POSTs to the existing FR-17 report endpoint.
  const [reportOpen, setReportOpen] = useState(false);
  const [reportType, setReportType] = useState<ReportTypeId>("incorrect");
  const [reportDescription, setReportDescription] = useState("");
  const [reportSending, setReportSending] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportSent, setReportSent] = useState(false);

  function openReport() {
    setReportType("incorrect");
    setReportDescription("");
    setReportError(null);
    setReportSent(false);
    setReportOpen(true);
  }

  async function handleSendReport() {
    if (!currentEntry || reportSending) return;
    setReportSending(true);
    setReportError(null);
    try {
      const kind = REPORT_TYPES.find((entry) => entry.id === reportType)!;
      const reason =
        reportDescription.trim().length > 0
          ? `${kind.reason} — ${reportDescription.trim()}`
          : kind.reason;
      await apiFetch(`/questions/${currentEntry.question.id}/report`, {
        method: "POST",
        body: JSON.stringify({ reason, severity: kind.severity }),
      });
      setReportSent(true);
      toast.success({ title: t("player.reportSent") });
    } catch (err) {
      setReportError(err instanceof ApiError ? err.message : t("player.reportFail"));
    } finally {
      setReportSending(false);
    }
  }

  const isChoiceCurrent = currentEntry
    ? currentEntry.question.type === "QCM" || currentEntry.question.type === "QCS"
    : false;
  const canSubmitCurrent =
    !!currentEntry &&
    !currentAnswer.submitted &&
    !isSubmittingAnswer &&
    !timeUp &&
    (isChoiceCurrent ? currentAnswer.selectedOptionIds.length > 0 : currentAnswer.freeText.trim().length > 0);
  const isLast = currentIndex >= questions.length - 1;

  function goTo(index: number) {
    setCurrentIndex(Math.min(Math.max(0, index), Math.max(0, questions.length - 1)));
  }

  // Each question starts at the top of the scroll area, not mid-explanation.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [currentIndex]);

  // Question navigator drawer: paged grid instead of an always-on rail, so a
  // 5,000-question session never renders 5,000 buttons at once.
  const [navOpen, setNavOpen] = useState(false);
  const [navFilter, setNavFilter] = useState<NavFilter>("all");
  const [navPage, setNavPage] = useState(0);
  const [jumpValue, setJumpValue] = useState("");

  function openNavigator() {
    setNavFilter("all");
    setNavPage(Math.floor(currentIndex / NAV_PAGE_SIZE));
    setJumpValue("");
    setNavOpen(true);
  }

  const navIndices = useMemo(
    () =>
      questions
        .map((_, index) => index)
        .filter((index) => {
          const entry = questions[index]!;
          const state = answers[entry.sessionQuestionId];
          switch (navFilter) {
            case "unanswered":
              return !state?.submitted;
            case "marked":
              return !!markedForReview[entry.sessionQuestionId];
            case "wrong":
              return state?.isCorrect === false;
            default:
              return true;
          }
        }),
    [questions, answers, markedForReview, navFilter]
  );
  const navPageCount = Math.max(1, Math.ceil(navIndices.length / NAV_PAGE_SIZE));
  const safeNavPage = Math.min(navPage, navPageCount - 1);
  const navPageIndices = navIndices.slice(safeNavPage * NAV_PAGE_SIZE, (safeNavPage + 1) * NAV_PAGE_SIZE);

  function submitJump() {
    const n = Number.parseInt(jumpValue, 10);
    if (!Number.isFinite(n) || n < 1 || n > questions.length) return;
    goTo(n - 1);
    setNavOpen(false);
  }

  // Keyboard shortcuts (MBset-style): letters/digits pick, Enter validates then
  // advances, arrows navigate. Inert while typing or while a dialog is open.
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    keyHandlerRef.current = (event: KeyboardEvent) => {
      if (navOpen) {
        if (event.key === "Escape") setNavOpen(false);
        return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (!session || session.completedAt || !currentEntry || reportOpen || exitOpen) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      const key = event.key;
      if (key === "ArrowRight") {
        event.preventDefault();
        goTo(currentIndex + 1);
        return;
      }
      if (key === "ArrowLeft") {
        event.preventDefault();
        goTo(currentIndex - 1);
        return;
      }
      if (key === "Enter") {
        if (target?.closest("a[href]")) return;
        const button = target?.closest("button");
        if (button) {
          const inOptions = Boolean(button.closest("[data-answer-options]"));
          if (!inOptions || button.getAttribute("aria-pressed") !== "true") return;
        }
        event.preventDefault();
        if (canSubmitCurrent) void handleSubmitAnswer();
        else if (currentAnswer.submitted && !isLast) goTo(currentIndex + 1);
        return;
      }
      if (!isChoiceCurrent || currentAnswer.submitted || timeUp || isSubmittingAnswer) return;
      let optionIndex = -1;
      if (/^[1-9]$/.test(key)) optionIndex = Number(key) - 1;
      else if (/^[a-jA-J]$/.test(key)) optionIndex = key.toUpperCase().charCodeAt(0) - 65;
      const option = currentEntry.options[optionIndex];
      if (!option) return;
      event.preventDefault();
      if (currentEntry.question.type === "QCM") toggleQcmOption(option.id);
      else selectQcsOption(option.id);
    };
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center px-card-padding">
        <p className="text-meta text-text-secondary">{t("common.loadingMore")}</p>
      </main>
    );
  }

  const playing = Boolean(session && !session.completedAt && questions.length > 0);
  const focusRing =
    "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";
  const iconButtonBase = `h-touch-target w-touch-target shrink-0 items-center justify-center rounded-control text-text-secondary transition hover:bg-surface-2 hover:text-text-primary disabled:opacity-40 ${focusRing}`;
  const iconButton = `inline-flex ${iconButtonBase}`;
  const barButton = `inline-flex min-h-touch-target shrink-0 items-center justify-center gap-1.5 rounded-control border border-border px-3 text-meta font-medium text-text-primary transition hover:bg-surface-2 disabled:opacity-40 disabled:pointer-events-none ${focusRing}`;
  const primaryButton = `inline-flex min-h-touch-target flex-1 items-center justify-center gap-1.5 rounded-control bg-accent-qcm px-4 text-body font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none ${focusRing}`;
  const timerSeconds = timed ? remainingSeconds : elapsedSeconds;

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-background text-text-primary">
      <h1 className="sr-only">{t("player.srTitle")}</h1>

      {playing && session ? (
        <header className="shrink-0 border-b border-border bg-surface-1">
          <div className="mx-auto flex w-full max-w-5xl items-center gap-1 px-2 py-1.5 sm:gap-2 sm:px-4">
            <button
              type="button"
              onClick={openExitDialog}
              className={iconButton}
              aria-label={t("player.quit")}
              title={t("player.quit")}
            >
              <Icon name="close" size={20} />
            </button>
            <button
              type="button"
              onClick={openNavigator}
              aria-haspopup="dialog"
              aria-label={t("player.navOpen")}
              className={`inline-flex min-h-touch-target items-center gap-2 rounded-control px-2 text-body font-semibold tabular-nums transition hover:bg-surface-2 ${focusRing}`}
            >
              <Icon name="grid" size={18} />
              <span>
                {currentIndex + 1}
                <span className="font-normal text-text-tertiary"> / {questions.length}</span>
              </span>
            </button>
            <span className="hidden text-caption text-text-tertiary md:inline">
              {t("player.answered", { count: answeredCount })}
            </span>

            <div className="ml-auto flex items-center gap-0.5 sm:gap-1">
              {timerSeconds !== null ? (
                <span
                  aria-live={timed ? "polite" : "off"}
                  className={[
                    "mr-1 rounded-pill border px-2.5 py-1 text-meta font-semibold tabular-nums sm:text-body",
                    timed && remainingSeconds !== null && remainingSeconds <= 60
                      ? "border-danger text-danger"
                      : "border-border text-text-secondary",
                  ].join(" ")}
                >
                  {formatRemaining(timerSeconds)}
                </span>
              ) : null}
              <NotesDrawerButton
                className={iconButtonBase}
                sessionContext={
                  currentEntry
                    ? {
                        questionId: currentEntry.question.id,
                        stem: extractRichContent(currentEntry.question.bodyRichtext).paragraphs.join("\n\n"),
                        explanation:
                          session.mode === "practice" &&
                          currentAnswer.submitted &&
                          !currentAnswer.explanationLocked &&
                          currentAnswer.explanationParagraphs?.length
                            ? currentAnswer.explanationParagraphs.join("\n")
                            : undefined,
                      }
                    : undefined
                }
              />
              <button
                type="button"
                onClick={toggleMarkForReview}
                aria-pressed={isMarked}
                aria-label={isMarked ? t("player.marked") : t("player.mark")}
                title={isMarked ? t("player.marked") : t("player.mark")}
                className={[iconButton, isMarked ? "bg-accent-qcm/15 text-accent-soft" : ""].join(" ")}
              >
                <Icon name="bookmark" size={18} />
              </button>
              <button
                type="button"
                onClick={openReport}
                className={iconButton}
                aria-label={t("player.reportErrorLong")}
                title={t("player.reportError")}
              >
                <Icon name="flag" size={18} />
              </button>
              <button
                type="button"
                onClick={toggleFullscreen}
                aria-pressed={isFullscreen}
                aria-label={isFullscreen ? t("player.exitFullscreen") : t("player.enterFullscreen")}
                title={isFullscreen ? t("player.exitFullscreen") : t("player.fullscreen")}
                className={`${iconButtonBase} hidden sm:inline-flex`}
              >
                <Icon name={isFullscreen ? "minimize" : "maximize"} size={18} />
              </button>
              <button
                type="button"
                onClick={openExitDialog}
                disabled={isFinishing}
                className={`ml-1 hidden min-h-touch-target items-center justify-center rounded-control bg-accent-qcm px-3 text-meta font-semibold text-on-accent transition hover:brightness-110 disabled:opacity-60 sm:inline-flex ${focusRing}`}
              >
                {isFinishing ? t("player.finishing") : t("player.finishShort")}
              </button>
            </div>
          </div>
          <div
            className="h-1 bg-surface-3"
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={questions.length}
            aria-valuenow={currentIndex + 1}
            aria-label={t("player.progressAria", { i: currentIndex + 1, n: questions.length })}
          >
            <div className="h-full bg-accent-qcm transition-[width] duration-300" style={{ width: `${progressPct}%` }} />
          </div>
        </header>
      ) : null}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-3 py-3 sm:px-4 sm:py-5">
        {isLoading && !session && (
          <div className="mx-auto max-w-xl" aria-busy aria-label={t("player.loadingSession")}>
            <LoadingSkeleton className="mb-3 h-4 w-32" />
            <div className="rounded-card border border-border bg-surface-1 p-card-padding shadow-card">
              <LoadingSkeleton className="h-4 w-24" />
              <div className="mt-4 flex flex-col gap-2">
                <LoadingSkeleton className="h-6 w-full" />
                <LoadingSkeleton className="h-6 w-4/5" />
              </div>
              <div className="mt-6 flex flex-col gap-2">
                {[0, 1, 2, 3].map((i) => (
                  <LoadingSkeleton key={i} className="h-12 w-full rounded-control" />
                ))}
              </div>
            </div>
          </div>
        )}

        {error && !session && (
          <div className="mx-auto max-w-xl rounded-card border border-danger bg-surface-2 p-card-padding">
            <p className="text-body text-danger">{t("player.loadSessionError", { error })}</p>
            <button
              type="button"
              onClick={() => refetch()}
              className="mt-3 inline-flex min-h-touch-target items-center justify-center rounded-control bg-accent-qcm px-4 text-body font-medium text-on-accent transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("common.retry")}
            </button>
          </div>
        )}

        {session && !session.completedAt && questions.length === 0 && (
          <div className="mx-auto max-w-xl rounded-card border border-border bg-surface-1 p-card-padding">
            <p className="text-body text-text-secondary">{t("player.emptySession")}</p>
            <button
              type="button"
              onClick={() => {
                clearActiveSession();
                router.push("/dashboard");
              }}
              className="mt-3 inline-flex min-h-touch-target items-center justify-center rounded-control border border-border px-4 text-body text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2"
            >
              {t("classement.backToDashboard")}
            </button>
          </div>
        )}

        {session && !session.completedAt && currentEntry && (
          <>
            {timeUp ? (
              <div role="alert" className="mb-3 rounded-card border border-danger bg-surface-2 p-4">
                <p className="text-body font-semibold text-danger">{t("player.timeUp")}</p>
                <p className="mt-1 text-meta text-text-secondary">{t("player.timeUpDesc")}</p>
              </div>
            ) : null}
            <QuestionCard
              key={currentEntry.sessionQuestionId}
              meta={
                <>
                  {currentEntry.question.type}
                  <span className="mx-1.5 text-border" aria-hidden="true">·</span>
                  {formatSource(currentEntry.question.source, t)}
                  {currentEntry.question.difficulty ? (
                    <>
                      <span className="mx-1.5 text-border" aria-hidden="true">·</span>
                      {currentEntry.question.difficulty}
                    </>
                  ) : null}
                </>
              }
              questionText={extractRichContent(currentEntry.question.bodyRichtext).paragraphs}
              questionImages={extractRichContent(currentEntry.question.bodyRichtext).images}
              type={currentEntry.question.type}
              options={currentEntry.options}
              clinicalCaseParts={currentEntry.clinicalCaseParts}
              answer={currentAnswer}
              mode={session.mode}
              unitName={currentEntry.question.unitName}
              moduleName={currentEntry.question.moduleName}
              examYear={currentEntry.question.examYear}
              sittingLabel={currentEntry.question.sittingLabel}
              questionId={currentEntry.question.id}
              sessionId={sessionId}
              onToggleOption={toggleQcmOption}
              onSelectOption={selectQcsOption}
              onFreeTextChange={setFreeText}
              onSubmit={handleSubmitAnswer}
              onRetrySubmit={handleSubmitAnswer}
              isSubmitting={isSubmittingAnswer || timeUp}
              hideSubmit
            />
            <div className="mt-3 flex flex-wrap items-start gap-3">
              <EnqueueReviewButton questionId={currentEntry.question.id} />
              <NoteComposer
                questionId={currentEntry.question.id}
                quickInsert={{
                  stem: extractRichContent(currentEntry.question.bodyRichtext).paragraphs.join("\n\n"),
                  explanation:
                    session.mode === "practice" &&
                    currentAnswer.submitted &&
                    !currentAnswer.explanationLocked &&
                    currentAnswer.explanationParagraphs?.length
                      ? currentAnswer.explanationParagraphs.join("\n")
                      : undefined,
                }}
              />
              {session.mode === "practice" ? (
                <div className="min-w-[14rem] flex-1">
                  <StudyTimer embedded />
                </div>
              ) : null}
            </div>
            {finishError ? (
              <p role="alert" className="mt-3 text-meta text-danger">
                {finishError}
              </p>
            ) : null}
            <p className="mt-4 hidden text-caption text-text-tertiary md:block">{t("player.shortcuts")}</p>
          </>
        )}
        </div>
      </div>

      {playing && session && currentEntry ? (
        <nav
          aria-label={t("player.bottomNav")}
          className="shrink-0 border-t border-border bg-surface-1 pb-[env(safe-area-inset-bottom)]"
        >
          <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-3 py-2 sm:px-4">
            <button
              type="button"
              onClick={() => goTo(currentIndex - 1)}
              disabled={currentIndex === 0}
              aria-label={t("player.prev")}
              title={currentIndex === 0 ? t("player.firstQuestion") : t("player.prev")}
              className={barButton}
            >
              <Icon name="chevronLeft" size={18} />
              <span className="hidden sm:inline">{t("player.prev")}</span>
            </button>
            {!currentAnswer.submitted ? (
              <button
                type="button"
                onClick={() => void handleSubmitAnswer()}
                disabled={!canSubmitCurrent}
                title={!canSubmitCurrent && !isSubmittingAnswer ? t("qcard.needAnswer") : undefined}
                className={primaryButton}
              >
                {isSubmittingAnswer ? t("qcard.sending") : t("player.validate")}
              </button>
            ) : !isLast ? (
              <button type="button" onClick={() => goTo(currentIndex + 1)} className={primaryButton}>
                {t("player.next")}
                <Icon name="chevronRight" size={18} />
              </button>
            ) : (
              <button type="button" onClick={openExitDialog} disabled={isFinishing} className={primaryButton}>
                {isFinishing ? t("player.finishing") : t("player.finish")}
              </button>
            )}
            {!currentAnswer.submitted ? (
              <button
                type="button"
                onClick={() => goTo(currentIndex + 1)}
                disabled={isLast}
                aria-label={t("player.next")}
                title={isLast ? t("player.lastQuestion") : t("player.next")}
                className={barButton}
              >
                <span className="hidden sm:inline">{t("player.next")}</span>
                <Icon name="chevronRight" size={18} />
              </button>
            ) : null}
          </div>
        </nav>
      ) : null}

      {navOpen && playing && session ? (
        <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={t("player.navTitle")}>
          <button
            type="button"
            tabIndex={-1}
            aria-label={t("player.navClose")}
            onClick={() => setNavOpen(false)}
            className="absolute inset-0 bg-black/50"
          />
          <div className="relative flex h-full w-full max-w-sm flex-col border-l border-border bg-surface-1 shadow-card">
            <div className="flex items-center gap-2 border-b border-border px-4 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-body font-semibold text-text-primary">{t("player.navTitle")}</p>
                <p className="text-caption text-text-tertiary">
                  {t("player.answered", { count: answeredCount })} · {questions.length}
                </p>
              </div>
              <button type="button" onClick={() => setNavOpen(false)} className={iconButton} aria-label={t("player.navClose")}>
                <Icon name="close" size={20} />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5 px-4 pt-3" role="group">
              {(["all", "unanswered", "marked", ...(session.mode === "practice" ? (["wrong"] as const) : [])] as NavFilter[]).map(
                (filter) => (
                  <button
                    key={filter}
                    type="button"
                    aria-pressed={navFilter === filter}
                    onClick={() => {
                      setNavFilter(filter);
                      setNavPage(0);
                    }}
                    className={[
                      `rounded-pill border px-3 py-1 text-caption font-medium transition ${focusRing}`,
                      navFilter === filter
                        ? "border-accent-qcm bg-accent-qcm/15 text-accent-soft"
                        : "border-border text-text-secondary hover:bg-surface-2",
                    ].join(" ")}
                  >
                    {t(NAV_FILTER_KEYS[filter])}
                  </button>
                )
              )}
            </div>

            <div className="flex flex-wrap gap-x-3 gap-y-1 px-4 pt-2 text-caption text-text-tertiary" aria-hidden>
              <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-accent-qcm" />{t("player.legendCurrent")}</span>
              {session.mode === "practice" ? (
                <>
                  <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-success" />{t("player.legendCorrect")}</span>
                  <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-danger" />{t("player.legendWrong")}</span>
                </>
              ) : (
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-accent-qcm/40" />{t("player.legendAnswered")}</span>
              )}
              <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-accent-secondary" />{t("player.legendMarked")}</span>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {navPageIndices.length === 0 ? (
                <p className="text-meta text-text-secondary">{t("player.navEmpty")}</p>
              ) : (
                <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-7">
                  {navPageIndices.map((index) => {
                    const entry = questions[index]!;
                    const state = answers[entry.sessionQuestionId];
                    const isCurrent = index === currentIndex;
                    const marked = !!markedForReview[entry.sessionQuestionId];
                    return (
                      <button
                        key={entry.sessionQuestionId}
                        type="button"
                        onClick={() => {
                          goTo(index);
                          setNavOpen(false);
                        }}
                        aria-label={`${t("player.railGo", { n: index + 1 })}${isCurrent ? t("player.railCurrent") : ""}${state?.submitted ? t("player.railAnswered") : ""}`}
                        aria-current={isCurrent ? "true" : undefined}
                        className={[
                          `relative flex h-10 items-center justify-center rounded-input border text-meta font-semibold tabular-nums transition ${focusRing}`,
                          isCurrent
                            ? "border-accent-qcm bg-accent-qcm text-on-accent"
                            : state?.isCorrect === true
                              ? "border-success/60 bg-success/15 text-success"
                              : state?.isCorrect === false
                                ? "border-danger/60 bg-danger/15 text-danger"
                                : state?.submitted
                                  ? "border-accent-qcm/50 bg-accent-qcm/10 text-accent-soft"
                                  : "border-border text-text-secondary hover:bg-surface-2",
                        ].join(" ")}
                      >
                        {index + 1}
                        {marked ? (
                          <span className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-accent-secondary" aria-hidden />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {navPageCount > 1 ? (
              <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-2">
                <button
                  type="button"
                  onClick={() => setNavPage(Math.max(0, safeNavPage - 1))}
                  disabled={safeNavPage === 0}
                  aria-label={t("player.pagePrev")}
                  className={iconButton}
                >
                  <Icon name="chevronLeft" size={18} />
                </button>
                <span className="text-meta tabular-nums text-text-secondary">
                  {(navPageIndices[0] ?? 0) + 1}–{(navPageIndices[navPageIndices.length - 1] ?? 0) + 1}
                  <span className="text-text-tertiary"> · {safeNavPage + 1}/{navPageCount}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setNavPage(Math.min(navPageCount - 1, safeNavPage + 1))}
                  disabled={safeNavPage >= navPageCount - 1}
                  aria-label={t("player.pageNext")}
                  className={iconButton}
                >
                  <Icon name="chevronRight" size={18} />
                </button>
              </div>
            ) : null}

            <form
              className="flex items-center gap-2 border-t border-border px-4 py-3"
              onSubmit={(event) => {
                event.preventDefault();
                submitJump();
              }}
            >
              <label htmlFor="player-jump" className="shrink-0 text-meta text-text-secondary">
                {t("player.jumpLabel")}
              </label>
              <input
                id="player-jump"
                type="number"
                inputMode="numeric"
                min={1}
                max={questions.length}
                value={jumpValue}
                onChange={(event) => setJumpValue(event.target.value)}
                className={`min-h-touch-target w-full min-w-0 rounded-input border border-border bg-surface-2 px-3 text-body tabular-nums text-text-primary ${focusRing}`}
              />
              <button type="submit" className={barButton}>
                {t("player.jumpGo")}
              </button>
            </form>

            <div className="border-t border-border px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
              <button
                type="button"
                onClick={() => {
                  setNavOpen(false);
                  openExitDialog();
                }}
                disabled={isFinishing}
                className={`${primaryButton} w-full`}
              >
                {isFinishing ? t("player.finishing") : t("player.finish")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <Modal
        open={reportOpen}
        onClose={() => {
          if (!reportSending) setReportOpen(false);
        }}
        title={t("player.reportError")}
      >
        {reportSent ? (
          <p role="status" className="text-body text-text-primary">
            {t("player.reportSentBody")}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {currentEntry ? (
              <p className="text-meta text-text-tertiary">
                {t("player.reportQuestion")} {extractParagraphs(currentEntry.question.bodyRichtext)[0]?.slice(0, 80) ?? "—"}
                {(extractParagraphs(currentEntry.question.bodyRichtext)[0]?.length ?? 0) > 80 ? "…" : ""}
              </p>
            ) : null}
            <fieldset>
              <legend className="mb-2 text-meta font-medium text-text-secondary">{t("player.errorType")}</legend>
              <div className="flex flex-col gap-2">
                {REPORT_TYPES.map((kind) => (
                  <label
                    key={kind.id}
                    className="flex min-h-touch-target cursor-pointer items-center gap-2 rounded-panel border border-border bg-surface-2 px-3 text-body text-text-primary transition hover:bg-surface-3 has-[:checked]:border-accent-qcm"
                  >
                    <input
                      type="radio"
                      name="report-type"
                      checked={reportType === kind.id}
                      onChange={() => setReportType(kind.id)}
                      disabled={reportSending}
                      className="h-4 w-4 shrink-0 accent-[var(--color-accent-qcm)]"
                    />
                    {kind.id === "incorrect" ? "❌ " : kind.id === "typo" ? "✏️ " : "💬 "}
                    {t(kind.labelKey)}
                  </label>
                ))}
              </div>
            </fieldset>
            <div>
              <label htmlFor="report-description" className="mb-2 block text-meta font-medium text-text-secondary">
                {t("player.reportDesc")}
              </label>
              <textarea
                id="report-description"
                value={reportDescription}
                onChange={(event) => setReportDescription(event.target.value)}
                disabled={reportSending}
                rows={3}
                className="min-h-touch-target w-full rounded-input border border-border bg-surface-2 px-4 py-3 text-body text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
              />
            </div>
            {reportError ? (
              <p role="alert" className="text-meta text-danger">
                {reportError}
              </p>
            ) : null}
            <button
              type="button"
              onClick={() => void handleSendReport()}
              disabled={reportSending}
              className="inline-flex min-h-touch-target w-full items-center justify-center rounded-control bg-accent-qcm px-5 text-body font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50 disabled:pointer-events-none"
            >
              {reportSending ? t("player.reportSending") : t("player.reportSend")}
            </button>
          </div>
        )}
      </Modal>

      <Modal
        open={exitOpen}
        onClose={() => {
          if (!isFinishing) setExitOpen(false);
        }}
        title={t("player.exitTitle")}
      >
        <div className="flex flex-col gap-3">
          <p className="text-meta text-text-secondary">
            {t("player.exitDesc", { answered: answeredCount, total: questions.length })}
          </p>

          {finishError ? (
            <p role="alert" className="rounded-input border border-danger/40 bg-danger/10 px-3 py-2 text-meta text-danger">
              {finishError}
            </p>
          ) : null}

          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => void handleFinishSession("results")}
              disabled={isFinishing}
              className={`flex min-h-touch-target w-full flex-col items-start justify-center rounded-control bg-accent-qcm px-4 py-2.5 text-left text-on-accent shadow-glow-qcm transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60 ${focusRing}`}
            >
              <span className="text-body font-semibold">
                {finishingTarget === "results" ? t("player.finishing") : t("player.exitResults")}
              </span>
              <span className="text-caption text-on-accent/85">{t("player.exitResultsHint")}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleFinishSession("sessions")}
              disabled={isFinishing}
              className={`flex min-h-touch-target w-full flex-col items-start justify-center rounded-control border border-border bg-surface-2 px-4 py-2.5 text-left text-text-primary transition hover:bg-surface-3 active:scale-[0.99] disabled:opacity-60 ${focusRing}`}
            >
              <span className="text-body font-medium">
                {finishingTarget === "sessions" ? t("player.finishing") : t("player.exitSessions")}
              </span>
              <span className="text-caption text-text-tertiary">{t("player.exitSessionsHint")}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleFinishSession("dashboard")}
              disabled={isFinishing}
              className={`flex min-h-touch-target w-full flex-col items-start justify-center rounded-control border border-border bg-surface-2 px-4 py-2.5 text-left text-text-primary transition hover:bg-surface-3 active:scale-[0.99] disabled:opacity-60 ${focusRing}`}
            >
              <span className="text-body font-medium">
                {finishingTarget === "dashboard" ? t("player.finishing") : t("player.exitDashboard")}
              </span>
              <span className="text-caption text-text-tertiary">{t("player.exitDashboardHint")}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setExitOpen(false)}
            disabled={isFinishing}
            className={`mt-1 inline-flex min-h-touch-target w-full items-center justify-center rounded-control px-4 text-meta font-medium text-text-secondary transition hover:bg-surface-2 hover:text-text-primary disabled:opacity-50 ${focusRing}`}
          >
            {t("player.exitCancel")}
          </button>
        </div>
      </Modal>

    </main>
  );
}
