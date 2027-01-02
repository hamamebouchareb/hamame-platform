"use client";

import { useEffect, useMemo, useRef, useState, type TouchEvent } from "react";
import { useParams, useRouter } from "next/navigation";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useLanguage } from "@/context/LanguageContext";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { extractParagraphs, extractRichContent } from "@/lib/richtext";
import { sendWithRetry, type SendWithRetryResult } from "@/lib/send-with-retry";
import { EnqueueReviewButton, LoadingSkeleton, Modal, NoteComposer, NotesDrawerButton, QuestionCard, StudyTimer } from "@/components";
import type { PlayerTextSize } from "@/components/QuestionCard";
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
  explanationImages?: string[];
  modelAnswer?: string | null;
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

type FinishTarget = "results" | "sessions" | "dashboard";

/** An answer the student entered that the server has not confirmed yet. */
function isUnsentAnswer(entry: SessionQuestionEntry, state: AnswerState | undefined): boolean {
  if (!state || state.submitted) return false;
  const isChoice = entry.question.type === "QCM" || entry.question.type === "QCS";
  return isChoice ? state.selectedOptionIds.length > 0 : state.freeText.trim().length > 0;
}

/** The session no longer accepts answers, so resending can never succeed. */
function isSessionClosedError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === "SESSION_TIME_EXPIRED" || error.code === "SESSION_ALREADY_COMPLETED")
  );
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
const PLAYER_FOCUS_KEY = "hamame_player_focus";
const PLAYER_ZEN_DEFAULT_KEY = "hamame_qcm_zen_default";
const PLAYER_TEXT_SIZE_KEY = "hamame_player_text_size";
const TEXT_SIZE_STEPS: readonly PlayerTextSize[] = ["sm", "md", "lg"];

function sessionStateKey(id: string) {
  return `hamame_session_state_${id}`;
}

interface PersistedSessionState {
  answers: Record<string, AnswerState>;
  markedForReview: Record<string, boolean>;
  currentIndex: number;
  activeElapsedSeconds?: number;
}

function readPersistedSessionState(id: string): PersistedSessionState | null {
  try {
    const raw = window.sessionStorage.getItem(sessionStateKey(id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSessionState>;
    return {
      answers: parsed.answers && typeof parsed.answers === "object" ? parsed.answers : {},
      markedForReview:
        parsed.markedForReview && typeof parsed.markedForReview === "object"
          ? parsed.markedForReview
          : {},
      currentIndex: typeof parsed.currentIndex === "number" ? parsed.currentIndex : 0,
      activeElapsedSeconds:
        typeof parsed.activeElapsedSeconds === "number" && Number.isFinite(parsed.activeElapsedSeconds)
          ? Math.max(0, Math.floor(parsed.activeElapsedSeconds))
          : 0,
    };
  } catch {
    return null;
  }
}

function clearPersistedSessionState(id: string) {
  try {
    window.sessionStorage.removeItem(sessionStateKey(id));
  } catch {
    // Ignore storage errors
  }
}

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
  const activeSessionIdRef = useRef(sessionId);
  activeSessionIdRef.current = sessionId;
  const [markedForReview, setMarkedForReview] = useState<Record<string, boolean>>({});
  const [isSubmittingAnswer, setIsSubmittingAnswer] = useState(false);
  const inFlightSubmitRef = useRef<Promise<void> | null>(null);
  const inFlightFlushRef = useRef<Promise<SendWithRetryResult<SessionQuestionEntry>> | null>(null);
  const [isFinishing, setIsFinishing] = useState(false);
  const isFinishingRef = useRef(false);
  const [finishingTarget, setFinishingTarget] = useState<FinishTarget | null>(null);
  // Why the last finish attempt stopped. `message: null` = answers still unsent;
  // the session was not submitted and the local copy is intact.
  const [finishFailure, setFinishFailure] = useState<{ target: FinishTarget; message: string | null } | null>(null);
  const [exitOpen, setExitOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [activeElapsedSeconds, setActiveElapsedSeconds] = useState(0);
  const [focusMode, setFocusMode] = useState(false);
  const [textSize, setTextSize] = useState<PlayerTextSize>("md");
  const hydratedSessionIdRef = useRef<string | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  // Exam-expiry state: set when a timed exam hits remainingSeconds === 0 or an
  // answer call comes back SESSION_TIME_EXPIRED / SESSION_ALREADY_COMPLETED.
  // Locks every answer control (see the mutators + isSubmitting below) and
  // shows the banner; practice and untimed sessions never touch it.
  const [timeUp, setTimeUp] = useState(false);
  const autoFinishRef = useRef(false);

  // Hydrate focus mode & reading text size preferences once on mount
  useEffect(() => {
    try {
      const savedFocus = window.localStorage.getItem(PLAYER_FOCUS_KEY);
      const zenDefault = window.localStorage.getItem(PLAYER_ZEN_DEFAULT_KEY);
      if (savedFocus === "1" || (savedFocus === null && zenDefault === "1")) setFocusMode(true);
      const savedSize = window.localStorage.getItem(PLAYER_TEXT_SIZE_KEY);
      if (savedSize === "sm" || savedSize === "md" || savedSize === "lg") setTextSize(savedSize);
    } catch {
      // Ignore storage errors
    }
  }, []);

  function toggleFocusMode() {
    setFocusMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(PLAYER_FOCUS_KEY, next ? "1" : "0");
      } catch {
        // Ignore
      }
      return next;
    });
  }

  function stepTextSize(delta: -1 | 1) {
    setTextSize((prev) => {
      const idx = TEXT_SIZE_STEPS.indexOf(prev);
      const next = TEXT_SIZE_STEPS[Math.min(Math.max(0, idx + delta), TEXT_SIZE_STEPS.length - 1)]!;
      try {
        window.localStorage.setItem(PLAYER_TEXT_SIZE_KEY, next);
      } catch {
        // Ignore
      }
      return next;
    });
  }

  // Fresh session id = fresh per-session state (the component itself is not
  // remounted when navigating between sessions).
  useEffect(() => {
    hydratedSessionIdRef.current = null;
    setCurrentIndex(0);
    setAnswers({});
    setMarkedForReview({});
    setIsSubmittingAnswer(false);
    setIsFinishing(false);
    isFinishingRef.current = false;
    inFlightFlushRef.current = null;
    setFinishingTarget(null);
    setFinishFailure(null);
    setActiveElapsedSeconds(0);
    setTimeUp(false);
    autoFinishRef.current = false;
    setNavOpen(false);
    setReportOpen(false);
    setExitOpen(false);
  }, [sessionId]);

  // Hydrate persisted in-progress state (sessionStorage + defensive API attempts) once per session.
  useEffect(() => {
    if (!session || session.completedAt || hydratedSessionIdRef.current === session.id) return;
    hydratedSessionIdRef.current = session.id;
    const saved = readPersistedSessionState(session.id);
    const mergedAnswers: Record<string, AnswerState> = { ...(saved?.answers ?? {}) };

    // Defensive hydration if backend ever includes latestAttempt on session.questions
    for (const entry of session.questions as Array<
      SessionQuestionEntry & {
        latestAttempt?: {
          selectedOptionIds?: string[] | null;
          freeTextAnswer?: string | null;
          isCorrect?: boolean | null;
        } | null;
      }
    >) {
      if (entry.latestAttempt && !mergedAnswers[entry.sessionQuestionId]?.submitted) {
        mergedAnswers[entry.sessionQuestionId] = {
          selectedOptionIds: Array.isArray(entry.latestAttempt.selectedOptionIds)
            ? entry.latestAttempt.selectedOptionIds
            : [],
          freeText: entry.latestAttempt.freeTextAnswer ?? "",
          submitted: true,
          isCorrect: session.mode === "practice" ? entry.latestAttempt.isCorrect : undefined,
        };
      }
    }

    const hasRestoredAnswers = Object.keys(mergedAnswers).length > 0;
    const hasRestoredMarks = Boolean(saved && Object.keys(saved.markedForReview).length > 0);
    if (hasRestoredAnswers) setAnswers(mergedAnswers);
    if (hasRestoredMarks && saved) setMarkedForReview(saved.markedForReview);
    if (saved?.activeElapsedSeconds && saved.activeElapsedSeconds > 0) {
      setActiveElapsedSeconds(saved.activeElapsedSeconds);
    }

    if (session.questions.length > 0) {
      if (saved && saved.currentIndex > 0 && saved.currentIndex < session.questions.length) {
        setCurrentIndex(saved.currentIndex);
      } else if (hasRestoredAnswers) {
        const firstUnanswered = session.questions.findIndex(
          (q) => !mergedAnswers[q.sessionQuestionId]?.submitted
        );
        if (firstUnanswered > 0) setCurrentIndex(firstUnanswered);
      }
    }
  }, [session]);

  // Persist in-progress session state to sessionStorage so refresh/pause never loses progress.
  useEffect(() => {
    if (!session || session.completedAt || hydratedSessionIdRef.current !== session.id) return;
    try {
      window.sessionStorage.setItem(
        sessionStateKey(session.id),
        JSON.stringify({ answers, markedForReview, currentIndex, activeElapsedSeconds })
      );
    } catch {
      // Ignore quota errors
    }
  }, [session, answers, markedForReview, currentIndex, activeElapsedSeconds]);

  // A completed session has nothing left to answer here — drop the resume marker and
  // send the user straight to its results instead of showing (now-frozen) question UI.
  useEffect(() => {
    if (session && session.completedAt) {
      clearActiveSession();
      clearPersistedSessionState(sessionId);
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
  const questions = useMemo(() => session?.questions ?? [], [session]);
  const currentEntry: SessionQuestionEntry | undefined = questions[currentIndex];
  const currentAnswer = currentEntry
    ? (answers[currentEntry.sessionQuestionId] ?? emptyAnswerState())
    : emptyAnswerState();
  const isPracticeTimerPaused = Boolean(session && !timed && currentAnswer.submitted);

  // Timed/exam mode countdown: untouched, ticks continuously from server startedAt.
  useEffect(() => {
    if (!session || !timed) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [session, timed]);

  // Untimed practice mode elapsed timer: counts active seconds only and pauses
  // automatically while the current question has been submitted (reading the
  // correction or AI explanation). Resumes when navigating to an unanswered question.
  useEffect(() => {
    if (!session || session.completedAt || timed || currentAnswer.submitted) return;
    const id = window.setInterval(() => {
      setActiveElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [session, timed, currentAnswer.submitted]);

  const remainingSeconds = useMemo(() => {
    if (!session?.timeLimitSeconds) return null;
    const endsAt = new Date(session.startedAt).getTime() + session.timeLimitSeconds * 1000;
    return Math.max(0, Math.floor((endsAt - nowMs) / 1000));
  }, [session, nowMs]);

  const elapsedSeconds = session && !timed ? activeElapsedSeconds : null;

  const isMarked = currentEntry ? !!markedForReview[currentEntry.sessionQuestionId] : false;

  const answeredCount = useMemo(
    () => questions.filter((q) => answers[q.sessionQuestionId]?.submitted).length,
    [questions, answers]
  );
  const unansweredCount = Math.max(0, questions.length - answeredCount);
  const markedCount = useMemo(
    () => questions.filter((q) => Boolean(markedForReview[q.sessionQuestionId])).length,
    [questions, markedForReview]
  );
  const wrongCount = useMemo(
    () => questions.filter((q) => answers[q.sessionQuestionId]?.isCorrect === false).length,
    [questions, answers]
  );

  // Practice-mode live score & consecutive combo streak (NEVER rendered in exam mode — BR-4).
  const practiceStats = useMemo(() => {
    if (session?.mode !== "practice") return null;
    let correct = 0;
    let wrong = 0;
    let currentStreak = 0;
    for (const q of questions) {
      const state = answers[q.sessionQuestionId];
      if (!state?.submitted) continue;
      if (state.isCorrect === true) {
        correct++;
        currentStreak++;
      } else if (state.isCorrect === false) {
        wrong++;
        currentStreak = 0;
      }
    }
    const graded = correct + wrong;
    if (graded === 0) return null;
    return {
      correct,
      wrong,
      accuracy: Math.round((correct / graded) * 100),
      streak: currentStreak,
    };
  }, [session?.mode, questions, answers]);

  const unsentCount = useMemo(
    () => questions.filter((entry) => isUnsentAnswer(entry, answers[entry.sessionQuestionId])).length,
    [questions, answers]
  );
  const hasUnsubmittedEdits = unsentCount > 0;
  const hasFinishFailure = finishFailure !== null;

  // Warn before accidental browser close/refresh while answers are unsent: always
  // in an active exam, and in any mode once finishing has failed.
  useEffect(() => {
    if (!session || session.completedAt || !hasUnsubmittedEdits) return;
    if (session.mode !== "exam" && !hasFinishFailure) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [session, hasUnsubmittedEdits, hasFinishFailure]);

  const progressPct = questions.length > 0 ? ((currentIndex + 1) / questions.length) * 100 : 0;

  function setCurrentAnswer(updater: (prev: AnswerState) => AnswerState) {
    if (!currentEntry) return;
    setAnswers((prev) => ({
      ...prev,
      [currentEntry.sessionQuestionId]: updater(prev[currentEntry.sessionQuestionId] ?? emptyAnswerState()),
    }));
  }

  function toggleQcmOption(optionId: string) {
    if (currentAnswer.submitted || timeUp || isSubmittingAnswer || isFinishing) return;
    setCurrentAnswer((prev) => ({
      ...prev,
      selectedOptionIds: prev.selectedOptionIds.includes(optionId)
        ? prev.selectedOptionIds.filter((id) => id !== optionId)
        : [...prev.selectedOptionIds, optionId],
    }));
  }

  function selectQcsOption(optionId: string) {
    if (currentAnswer.submitted || timeUp || isSubmittingAnswer || isFinishing) return;
    setCurrentAnswer((prev) => ({ ...prev, selectedOptionIds: [optionId] }));
  }

  function setFreeText(value: string) {
    if (currentAnswer.submitted || timeUp || isSubmittingAnswer || isFinishing) return;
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
    if (!session || !currentEntry || isSubmittingAnswer || isFinishing) return;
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

        if (activeSessionIdRef.current !== activeSessionId) return;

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
            modelAnswer: attempt.modelAnswer ?? null,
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
              if (activeSessionIdRef.current !== activeSessionId) return;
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
        if (activeSessionIdRef.current !== activeSessionId) return;
        if (isSessionClosedError(err)) {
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
        if (activeSessionIdRef.current === activeSessionId) {
          setIsSubmittingAnswer(false);
        }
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

  // Sends every entered-but-unconfirmed answer. Callers must check `failed`:
  // those answers exist only on this device.
  async function flushUnsubmittedAnswers({ retry = true }: { retry?: boolean } = {}): Promise<
    SendWithRetryResult<SessionQuestionEntry>
  > {
    if (!session) return { failed: [], rejected: [] };
    const activeSessionId = sessionId;
    const entries = session.questions;
    if (inFlightSubmitRef.current) await inFlightSubmitRef.current.catch(() => undefined);
    if (inFlightFlushRef.current) await inFlightFlushRef.current;

    const flush = sendWithRetry(
      entries.filter((entry) => isUnsentAnswer(entry, answersRef.current[entry.sessionQuestionId])),
      async (entry) => {
        const sent = answersRef.current[entry.sessionQuestionId]!;
        const isChoiceType = entry.question.type === "QCM" || entry.question.type === "QCS";
        await apiFetch<{ attempt: AnswerAttemptResponse }>(`/sessions/${activeSessionId}/answers`, {
          method: "POST",
          body: JSON.stringify({
            questionId: entry.question.id,
            ...(isChoiceType ? { selectedOptionIds: sent.selectedOptionIds } : { freeTextAnswer: sent.freeText }),
          }),
        });
        if (activeSessionIdRef.current !== activeSessionId) return;
        setAnswers((prev) => {
          const current = prev[entry.sessionQuestionId] ?? emptyAnswerState();
          // Edited while the request was in flight: the newer choice is still unsent.
          if (current.selectedOptionIds !== sent.selectedOptionIds || current.freeText !== sent.freeText) return prev;
          return { ...prev, [entry.sessionQuestionId]: { ...current, submitted: true, submitError: null } };
        });
      },
      { isFinalRejection: isSessionClosedError, ...(retry ? {} : { retryDelaysMs: [] }) }
    );
    inFlightFlushRef.current = flush;
    try {
      return await flush;
    } finally {
      if (inFlightFlushRef.current === flush) inFlightFlushRef.current = null;
    }
  }

  async function handleFinishSession(destination: FinishTarget = "results") {
    if (isFinishingRef.current) return;
    isFinishingRef.current = true;
    setIsFinishing(true);
    setFinishingTarget(destination);
    try {
      const { failed, rejected } = await flushUnsubmittedAnswers();
      if (failed.length > 0) {
        // Submitting now would score these as unanswered, for good. Stop here and
        // keep the local copy; the banner offers a retry.
        setFinishFailure({ target: destination, message: null });
        isFinishingRef.current = false;
        setIsFinishing(false);
        setFinishingTarget(null);
        return;
      }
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
      invalidateApiResourceCache("/progress/me");
      invalidateApiResourceCache("/progress/readiness");
      clearActiveSession();
      clearPersistedSessionState(sessionId);
      setFinishFailure(null);
      setExitOpen(false);
      if (rejected.length > 0) {
        toast.error({
          title: t(rejected.length === 1 ? "player.rejectedOne" : "player.rejectedMany", { count: rejected.length }),
          description: t("player.rejectedDesc"),
          duration: 12_000,
        });
      }
      if (destination === "sessions") {
        router.push("/historique");
      } else if (destination === "dashboard") {
        router.push("/dashboard");
      } else {
        router.push(`/sessions/${sessionId}/results`);
      }
    } catch (err) {
      setFinishFailure({
        target: destination,
        message: err instanceof ApiError ? err.message : t("player.submitError"),
      });
      isFinishingRef.current = false;
      setIsFinishing(false);
      setFinishingTarget(null);
    }
  }

  function handlePauseSession() {
    if (isFinishing) return;
    setExitOpen(false);
    router.push("/dashboard");
  }

  function openExitDialog() {
    setExitOpen(true);
    // Early single pass, in the background so a weak connection never delays the
    // dialog. Finishing waits for it, then retries whatever is still unsent.
    if (session?.mode === "exam" && !timeUp && !isFinishing && hasUnsubmittedEdits) {
      void flushUnsubmittedAnswers({ retry: false });
    }
  }

  const isTimedExam = !!session && session.mode === "exam" && timed && !session.completedAt;

  // Timed-exam auto-finish: when the countdown hits zero, lock the controls and
  // run the exact same finalize path as a manual submit. It sends pending
  // answers first (the server accepts them inside its 30 s grace) and stops with
  // a retry banner if the network will not deliver them. The ref guard makes
  // re-renders and double ticks unable to fire twice; practice and untimed
  // sessions never enter (isTimedExam).
  useEffect(() => {
    if (!isTimedExam || remainingSeconds !== 0 || autoFinishRef.current) return;
    if (!session) return;
    autoFinishRef.current = true;
    setTimeUp(true);
    void handleFinishSession();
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
    !isFinishing &&
    !timeUp &&
    (isChoiceCurrent ? currentAnswer.selectedOptionIds.length > 0 : currentAnswer.freeText.trim().length > 0);
  const isLast = currentIndex >= questions.length - 1;

  async function navigateTo(index: number) {
    const targetIndex = Math.min(Math.max(0, index), Math.max(0, questions.length - 1));
    if (targetIndex === currentIndex) return;
    if (session?.mode === "exam" && !timeUp) {
      if (canSubmitCurrent) {
        await handleSubmitAnswer();
      } else if (inFlightSubmitRef.current) {
        await inFlightSubmitRef.current.catch(() => undefined);
      }
    }
    setCurrentIndex(targetIndex);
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

  function openNavigator(initialFilter: NavFilter = "all") {
    setNavFilter(initialFilter);
    setNavPage(initialFilter === "all" ? Math.floor(currentIndex / NAV_PAGE_SIZE) : 0);
    setJumpValue("");
    setNavOpen(true);
  }

  function jumpToNextUnanswered() {
    if (questions.length === 0) return;
    for (let offset = 1; offset <= questions.length; offset += 1) {
      const idx = (currentIndex + offset) % questions.length;
      const entry = questions[idx]!;
      if (!answers[entry.sessionQuestionId]?.submitted) {
        void navigateTo(idx);
        setNavOpen(false);
        return;
      }
    }
  }

  function isSwipeBlocked(target: EventTarget | null) {
    if (navOpen || reportOpen || exitOpen) return true;
    // Portaled dialogs (image lightbox, notes) still bubble React events here.
    if (target instanceof Element && target.closest('[role="dialog"], [aria-modal="true"]')) return true;
    return document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
  }

  function handleTouchStart(event: TouchEvent<HTMLDivElement>) {
    // Cleared first, so a second finger cancels a swipe the first one started.
    touchStartRef.current = null;
    if (event.touches.length !== 1 || isSwipeBlocked(event.target)) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
    const touch = event.touches[0]!;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
  }

  function handleTouchEnd(event: TouchEvent<HTMLDivElement>) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || event.touches.length > 0 || event.changedTouches.length !== 1) return;
    if (isSwipeBlocked(event.target)) return;
    const touch = event.changedTouches[0]!;
    const deltaX = touch.clientX - start.x;
    const deltaY = touch.clientY - start.y;
    if (Math.abs(deltaX) > 65 && Math.abs(deltaY) < 45) {
      if (deltaX < 0 && !isLast) {
        void navigateTo(currentIndex + 1);
      } else if (deltaX > 0 && currentIndex > 0) {
        void navigateTo(currentIndex - 1);
      }
    }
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
    void navigateTo(n - 1);
    setNavOpen(false);
  }

  // Keyboard shortcuts (MBset-style): letters/digits pick, Enter validates then
  // advances (or opens finish on last), arrows navigate, M marks, G toggles navigator.
  // Inert while typing or while a dialog is open.
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    keyHandlerRef.current = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTypingTarget = Boolean(
        target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable)
      );
      if (navOpen) {
        if (event.key === "Escape") {
          setNavOpen(false);
        } else if (
          !isTypingTarget &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          (event.key === "g" || event.key === "G")
        ) {
          event.preventDefault();
          setNavOpen(false);
        }
        return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (!session || session.completedAt || !currentEntry || reportOpen || exitOpen) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget) return;
      const key = event.key;
      if (key === "g" || key === "G") {
        event.preventDefault();
        openNavigator();
        return;
      }
      if (key === "m" || key === "M") {
        event.preventDefault();
        toggleMarkForReview();
        return;
      }
      if (key === "ArrowRight") {
        event.preventDefault();
        void navigateTo(currentIndex + 1);
        return;
      }
      if (key === "ArrowLeft") {
        event.preventDefault();
        void navigateTo(currentIndex - 1);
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
        else if (currentAnswer.submitted && !isLast) void navigateTo(currentIndex + 1);
        else if (currentAnswer.submitted && isLast) openExitDialog();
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
      <main className="flex min-h-dvh items-center justify-center px-card-padding">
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
  const finishFailureMessage = !finishFailure
    ? null
    : finishFailure.message !== null
      ? finishFailure.message
      : unsentCount > 0
        ? t(unsentCount === 1 ? "player.unsentOne" : "player.unsentMany", { count: unsentCount })
        : null;
  const finishFailureBanner =
    finishFailure && finishFailureMessage ? (
      <div role="alert" className="rounded-card border border-danger bg-surface-2 p-4">
        <p className="text-body text-text-primary">{finishFailureMessage}</p>
        <button
          type="button"
          onClick={() => void handleFinishSession(finishFailure.target)}
          disabled={isFinishing}
          className={`${primaryButton} mt-3 w-full sm:w-auto`}
        >
          {isFinishing
            ? t("qcard.sending")
            : finishFailure.message === null
              ? t("player.unsentRetry")
              : t("common.retry")}
        </button>
      </div>
    ) : null;

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-background text-text-primary">
      <h1 className="sr-only">{t("player.srTitle")}</h1>

      {playing && session ? (
        <header className="shrink-0 border-b border-border bg-surface-1">
          <div className="mx-auto flex w-full max-w-5xl items-center gap-1 px-2 py-1.5 sm:gap-2 sm:px-4">
            <button
              type="button"
              onClick={() => openExitDialog()}
              className={iconButton}
              aria-label={t("player.quit")}
              title={t("player.quit")}
            >
              <Icon name="close" size={20} />
            </button>
            <button
              type="button"
              onClick={() => openNavigator()}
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
            {session.mode === "practice" && practiceStats ? (
              <span
                aria-label={t("player.liveScoreAria", {
                  correct: practiceStats.correct,
                  wrong: practiceStats.wrong,
                  accuracy: practiceStats.accuracy,
                })}
                className="hidden items-center gap-1.5 rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-semibold tabular-nums sm:inline-flex"
              >
                <span className="text-success">✓ {practiceStats.correct}</span>
                <span className="text-border" aria-hidden="true">·</span>
                <span className="text-danger">✕ {practiceStats.wrong}</span>
                <span className="text-text-secondary">({practiceStats.accuracy}%)</span>
                {practiceStats.streak >= 3 ? (
                  <span className="ml-0.5 rounded-pill bg-warning/15 px-1.5 py-0.5 text-[11px] font-bold text-warning">
                    🔥 {practiceStats.streak}
                  </span>
                ) : null}
              </span>
            ) : null}

            <div className="ml-auto flex items-center gap-0.5 sm:gap-1">
              {timerSeconds !== null ? (
                <span
                  aria-live={timed ? "polite" : "off"}
                  className={[
                    "mr-1 rounded-pill border px-2.5 py-1 text-meta font-semibold tabular-nums sm:text-body",
                    timed && remainingSeconds !== null && remainingSeconds <= 60
                      ? "border-danger text-danger"
                      : isPracticeTimerPaused
                        ? "border-border text-text-tertiary"
                        : "border-border text-text-secondary",
                  ].join(" ")}
                >
                  {formatRemaining(timerSeconds)}
                  {isPracticeTimerPaused ? " ❚❚" : ""}
                </span>
              ) : null}
              <div
                className="hidden items-center rounded-control border border-border bg-surface-2 p-0.5 md:inline-flex"
                role="group"
                aria-label={t("player.textLarger")}
              >
                <button
                  type="button"
                  onClick={() => stepTextSize(-1)}
                  disabled={textSize === "sm"}
                  aria-label={t("player.textSmaller")}
                  title={t("player.textSmaller")}
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-input text-caption font-semibold text-text-secondary transition hover:bg-surface-3 hover:text-text-primary disabled:opacity-35 ${focusRing}`}
                >
                  A-
                </button>
                <button
                  type="button"
                  onClick={() => stepTextSize(1)}
                  disabled={textSize === "lg"}
                  aria-label={t("player.textLarger")}
                  title={t("player.textLarger")}
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-input text-caption font-semibold text-text-secondary transition hover:bg-surface-3 hover:text-text-primary disabled:opacity-35 ${focusRing}`}
                >
                  A+
                </button>
              </div>
              <button
                type="button"
                onClick={toggleFocusMode}
                aria-pressed={focusMode}
                aria-label={focusMode ? t("player.focusExit") : t("player.focusEnter")}
                title={focusMode ? t("player.focusExit") : t("player.focusEnter")}
                className={[
                  `hidden min-h-touch-target items-center gap-1 rounded-control px-2.5 text-caption font-medium transition sm:inline-flex ${focusRing}`,
                  focusMode
                    ? "bg-accent-qcm/15 text-accent-soft"
                    : "text-text-secondary hover:bg-surface-2 hover:text-text-primary",
                ].join(" ")}
              >
                <Icon name="panelLeft" size={16} />
                <span className="hidden lg:inline">{t("player.focusMode")}</span>
              </button>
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
                onClick={() => openExitDialog()}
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

      <div
        ref={scrollRef}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => {
          touchStartRef.current = null;
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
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
                {!finishFailureBanner ? (
                  <p className="mt-1 text-meta text-text-secondary">{t("player.timeUpDesc")}</p>
                ) : null}
              </div>
            ) : null}
            {finishFailureBanner && !exitOpen ? <div className="mb-3">{finishFailureBanner}</div> : null}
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
              onQrocSelfGraded={(res) => {
                setAnswers((prev) => ({
                  ...prev,
                  [currentEntry.sessionQuestionId]: {
                    ...(prev[currentEntry.sessionQuestionId] ?? emptyAnswerState()),
                    isCorrect: res.attempt.isCorrect,
                  },
                }));
              }}
              onSubmit={handleSubmitAnswer}
              onRetrySubmit={handleSubmitAnswer}
              isSubmitting={isSubmittingAnswer || timeUp || isFinishing}
              hideSubmit
              textSize={textSize}
            />
            {!focusMode ? (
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
            ) : null}
            {!focusMode ? (
              <p className="mt-4 hidden text-caption text-text-tertiary md:block">{t("player.shortcuts")}</p>
            ) : null}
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
              onClick={() => void navigateTo(currentIndex - 1)}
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
              <button type="button" onClick={() => void navigateTo(currentIndex + 1)} className={primaryButton}>
                {t("player.next")}
                <Icon name="chevronRight" size={18} />
              </button>
            ) : (
              <button type="button" onClick={() => openExitDialog()} disabled={isFinishing} className={primaryButton}>
                {isFinishing ? t("player.finishing") : t("player.finish")}
              </button>
            )}
            {!currentAnswer.submitted ? (
              <button
                type="button"
                onClick={() => void navigateTo(currentIndex + 1)}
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
          <div className="relative my-auto flex max-h-[90dvh] w-full max-w-sm flex-col overflow-y-auto border-l border-border bg-surface-1 shadow-card">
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

            {unansweredCount > 0 ? (
              <div className="px-4 pt-3">
                <button
                  type="button"
                  onClick={jumpToNextUnanswered}
                  className={`inline-flex min-h-touch-target w-full items-center justify-center gap-1.5 rounded-control border border-accent-qcm/40 bg-accent-qcm/10 px-3 text-meta font-semibold text-accent-soft transition hover:bg-accent-qcm/15 ${focusRing}`}
                >
                  <span>{t("player.nextUnanswered")}</span>
                  <Icon name="chevronRight" size={16} />
                </button>
              </div>
            ) : null}

            <div className="flex flex-wrap gap-1.5 px-4 pt-3" role="group">
              {(["all", "unanswered", "marked", ...(session.mode === "practice" ? (["wrong"] as const) : [])] as NavFilter[]).map(
                (filter) => {
                  const filterCount =
                    filter === "all"
                      ? questions.length
                      : filter === "unanswered"
                        ? unansweredCount
                        : filter === "marked"
                          ? markedCount
                          : wrongCount;
                  return (
                    <button
                      key={filter}
                      type="button"
                      aria-pressed={navFilter === filter}
                      onClick={() => {
                        setNavFilter(filter);
                        setNavPage(0);
                      }}
                      className={[
                        `inline-flex items-center gap-1.5 rounded-pill border px-3 py-1 text-caption font-medium transition ${focusRing}`,
                        navFilter === filter
                          ? "border-accent-qcm bg-accent-qcm/15 text-accent-soft"
                          : "border-border text-text-secondary hover:bg-surface-2",
                      ].join(" ")}
                    >
                      <span>{t(NAV_FILTER_KEYS[filter])}</span>
                      <span className="rounded-pill bg-surface-3/80 px-1.5 py-0.2 text-[11px] tabular-nums">
                        {filterCount}
                      </span>
                    </button>
                  );
                }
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
                          void navigateTo(index);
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
                className={`min-h-touch-target w-full min-w-0 rounded-input border border-border bg-surface-2 px-3 text-base tabular-nums text-text-primary ${focusRing}`}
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
        className="max-h-[90dvh] overflow-y-auto"
      >
        <div className="flex flex-col gap-3">
          <p className="text-meta text-text-secondary">
            {t("player.exitDesc", { answered: answeredCount, total: questions.length })}
          </p>

          {unansweredCount > 0 || markedCount > 0 ? (
            <div className="rounded-panel border border-warning/40 bg-warning/10 p-3">
              <div className="flex flex-col gap-1 text-caption font-medium text-warning">
                {unansweredCount > 0 ? (
                  <p>{t("player.exitWarningUnanswered", { count: unansweredCount })}</p>
                ) : null}
                {markedCount > 0 ? (
                  <p>{t("player.exitWarningMarked", { count: markedCount })}</p>
                ) : null}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {unansweredCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setExitOpen(false);
                      openNavigator("unanswered");
                    }}
                    className={`inline-flex items-center rounded-pill border border-warning/40 bg-surface-1 px-2.5 py-1 text-caption font-semibold text-warning transition hover:bg-warning/15 ${focusRing}`}
                  >
                    {t("player.viewUnanswered")}
                  </button>
                ) : null}
                {markedCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setExitOpen(false);
                      openNavigator("marked");
                    }}
                    className={`inline-flex items-center rounded-pill border border-warning/40 bg-surface-1 px-2.5 py-1 text-caption font-semibold text-warning transition hover:bg-warning/15 ${focusRing}`}
                  >
                    {t("player.viewMarked")}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {finishFailureBanner}

          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={handlePauseSession}
              disabled={isFinishing}
              className={`flex min-h-touch-target w-full flex-col items-start justify-center rounded-control border border-accent-qcm/40 bg-accent-qcm/10 px-4 py-2.5 text-left text-accent-soft transition hover:bg-accent-qcm/15 active:scale-[0.99] disabled:opacity-60 ${focusRing}`}
            >
              <span className="text-body font-semibold">{t("player.pauseTitle")}</span>
              <span className="text-caption text-text-secondary">{t("player.pauseHint")}</span>
            </button>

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
