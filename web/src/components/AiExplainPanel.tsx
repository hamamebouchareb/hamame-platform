"use client";

import { useCallback, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { saveOrAppendQuestionNote } from "@/lib/notes-sync";
import type { AnswerExplanation, ExplainAnswerResponse } from "@/lib/types";
import { dispatchAiCreditsSync, liveCreditsFromResponse } from "@/lib/ai-credits-ui";
import { invalidateApiResourceCache } from "@/lib/useApiResource";
import { AiUpgradePrompt } from "@/components/AiUpgradePrompt";
import { MarkdownContent } from "@/components/MarkdownContent";
import { useToast } from "@/components/Toast";

function formatExplanationAsMarkdown(
  explanation: AnswerExplanation,
  letterMap: Record<string, string> | undefined,
  headings: { aiTitle: string; incorrect: string; keyPoints: string }
): string {
  const parts: string[] = [`### ${headings.aiTitle}`, explanation.directExplanation.trim()];

  if (explanation.incorrectOptions.length > 0) {
    const items = explanation.incorrectOptions.map((entry) => {
      const displayLabel = letterMap?.[entry.optionLabel] ?? entry.optionLabel;
      return `- **${displayLabel}** (${entry.optionText}) : ${entry.whyIncorrect}`;
    });
    parts.push(`**${headings.incorrect}**\n${items.join("\n")}`);
  }

  if (explanation.keyReasoning.trim()) {
    parts.push(explanation.keyReasoning.trim());
  }

  if (explanation.learningPoints.length > 0) {
    const points = explanation.learningPoints.map((p) => `- ${p}`).join("\n");
    parts.push(`> **${headings.keyPoints} :**\n${points}`);
  }

  return parts.join("\n\n");
}

/**
 * "Explain this answer" — student-facing AI explanation with shimmer loading skeleton,
 * structured Markdown rendering, Copy, and 1-click "Ajouter aux notes".
 */
export function AiExplainPanel({
  questionId,
  sessionId,
  letterMap,
}: {
  questionId: string;
  sessionId: string;
  letterMap?: Record<string, string>;
}) {
  const { t } = useLanguage();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [explanation, setExplanation] = useState<ExplainAnswerResponse["explanation"] | null>(null);
  const [cached, setCached] = useState(false);
  const [creditsRemainingToday, setCreditsRemainingToday] = useState<number | null>(null);
  const [dailyAllowance, setDailyAllowance] = useState<number | null>(null);
  const [isUnlimited, setIsUnlimited] = useState(false);
  const [exhaustedResetAt, setExhaustedResetAt] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [addedToNotes, setAddedToNotes] = useState(false);

  const load = useCallback(async () => {
    if (loading || loaded) return;
    setLoading(true);
    setOpen(true);
    setErrorCode(null);
    try {
      const data = await apiFetch<ExplainAnswerResponse>("/ai/explain-answer", {
        method: "POST",
        body: JSON.stringify({ questionId, sessionId }),
      });
      setExplanation(data.explanation);
      setCached(Boolean(data.cached));
      setCreditsRemainingToday(data.creditsRemainingToday);
      setDailyAllowance(data.dailyAllowance);
      setIsUnlimited(Boolean(data.isUnlimited));
      dispatchAiCreditsSync(liveCreditsFromResponse(data));
      invalidateApiResourceCache("/ai/credits");
      setLoaded(true);
    } catch (err) {
      setErrorCode(err instanceof ApiError ? err.code : "UNKNOWN_ERROR");
      if (err instanceof ApiError && err.code === "AI_CREDITS_EXHAUSTED") {
        const resetAt = err.details?.resetAt;
        setExhaustedResetAt(typeof resetAt === "string" ? resetAt : null);
      }
      setOpen(false);
    } finally {
      setLoading(false);
    }
  }, [loading, loaded, questionId, sessionId]);

  function toggleOpen() {
    if (!loaded) {
      void load();
      return;
    }
    setOpen((value) => !value);
  }

  function errorText(code: string | null): string {
    switch (code) {
      case "AI_NOT_CONFIGURED":
        return t("aiExplain.unavailable");
      case "AI_CREDITS_EXHAUSTED":
        return t("aiExplain.exhausted");
      case "AI_QUOTA_EXHAUSTED":
      case "RATE_LIMITED":
        return t("aiExplain.busy");
      case "AI_GENERATION_FAILED":
        return t("aiExplain.failed");
      case "QUESTION_NOT_ANSWERED":
      case "EXAM_RESULTS_WITHHELD":
        return t("aiExplain.locked");
      case "QUESTION_NOT_FOUND":
        return t("aiExplain.questionUnavailable");
      default:
        return t("aiExplain.generic");
    }
  }

  async function handleCopy() {
    if (!explanation) return;
    const text = formatExplanationAsMarkdown(explanation, letterMap, {
      aiTitle: t("aiExplain.badge"),
      incorrect: t("aiExplain.incorrectHeading"),
      keyPoints: t("aiExplain.pointsHeading"),
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  }

  async function handleAddToNotes() {
    if (!explanation || savingNote) return;
    setSavingNote(true);
    try {
      const md = formatExplanationAsMarkdown(explanation, letterMap, {
        aiTitle: t("aiExplain.badge"),
        incorrect: t("aiExplain.incorrectHeading"),
        keyPoints: t("aiExplain.pointsHeading"),
      });
      const { mode } = await saveOrAppendQuestionNote(questionId, md, "violet");
      setAddedToNotes(true);
      toast.success({
        title: mode === "appended" ? t("aiExplain.noteAppended") : t("aiExplain.noteSaved"),
      });
    } catch {
      toast.error({ title: t("notes.saveError") });
    } finally {
      setSavingNote(false);
    }
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={toggleOpen}
        disabled={loading}
        aria-expanded={open}
        title={t("aiExplain.buttonTitle")}
        className={cx(
          "inline-flex min-h-touch-target items-center justify-center gap-2 rounded-pill border px-4 text-body font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
          open && loaded
            ? "border-accent-secondary/60 bg-accent-secondary/15 text-accent-soft"
            : "border-border text-text-primary hover:bg-surface-2 focus-visible:bg-surface-2"
        )}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
          <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" />
        </svg>
        {loading ? t("aiExplain.thinking") : loaded ? (open ? t("aiExplain.hide") : t("aiExplain.show")) : t("aiExplain.cta")}
      </button>

      {errorCode ? (
        <p role="alert" className="mt-2 text-meta text-danger">
          {errorText(errorCode)}
        </p>
      ) : null}
      {errorCode === "AI_CREDITS_EXHAUSTED" ? (
        <AiUpgradePrompt className="mt-3" resetAt={exhaustedResetAt} />
      ) : null}

      {/* Smooth shimmer skeleton while AI explanation is generating */}
      {loading ? (
        <div
          aria-busy="true"
          aria-label={t("aiExplain.thinking")}
          className="mt-3 overflow-hidden rounded-panel border border-accent-secondary/35 bg-surface-2/80"
        >
          <div className="flex items-center justify-between border-b border-border/70 px-3.5 py-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-pill border border-accent-secondary/40 bg-accent-secondary/15 px-2.5 py-0.5 text-caption font-semibold text-accent-soft">
              <span aria-hidden>✦</span>
              {t("aiExplain.badge")}
            </span>
            <span className="text-caption text-text-tertiary">{t("aiExplain.thinking")}</span>
          </div>
          <div className="space-y-3 p-3.5">
            <div className="hamame-shimmer h-4 w-11/12 rounded-input" />
            <div className="hamame-shimmer h-4 w-4/5 rounded-input" />
            <div className="space-y-2 pt-1">
              <div className="hamame-shimmer h-12 w-full rounded-input" />
              <div className="hamame-shimmer h-12 w-full rounded-input" />
            </div>
            <div className="hamame-shimmer h-16 w-full rounded-input" />
          </div>
        </div>
      ) : null}

      {open && loaded && explanation ? (
        <section
          aria-label={t("aiExplain.badge")}
          className="mt-3 overflow-hidden rounded-panel border border-accent-secondary/40 bg-surface-2/80 shadow-card"
        >
          {/* Card header with accent badge, cached indicator, Copy, and Add to Notes */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-surface-1/70 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1.5 rounded-pill border border-accent-secondary/45 bg-accent-secondary/15 px-2.5 py-0.5 text-caption font-semibold text-accent-soft">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
                </svg>
                {t("aiExplain.badge")}
              </span>
              {cached ? (
                <span className="inline-flex items-center gap-1 rounded-pill border border-success/30 bg-success/10 px-2 py-0.5 text-[11px] font-semibold text-success">
                  <span aria-hidden>⚡</span>
                  {t("aiExplain.cachedBadge")}
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1 rounded-pill border border-border bg-surface-1 px-2.5 py-1 text-[11px] font-medium text-text-secondary transition hover:bg-surface-3 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
              >
                <span>{copied ? "✓" : "⧉"}</span>
                <span>{copied ? t("aiExplain.copied") : t("aiExplain.copy")}</span>
              </button>
              <button
                type="button"
                disabled={savingNote}
                onClick={() => void handleAddToNotes()}
                className={cx(
                  "inline-flex items-center gap-1 rounded-pill border px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-50",
                  addedToNotes
                    ? "border-success/50 bg-success/10 text-success"
                    : "border-accent-primary/45 bg-accent-primary/10 text-accent-soft hover:bg-accent-primary/20"
                )}
              >
                <span>{addedToNotes ? "✓" : "+"}</span>
                <span>
                  {savingNote
                    ? t("noteComposer.saving")
                    : addedToNotes
                      ? t("aiExplain.addedToNotes")
                      : t("aiExplain.addToNotes")}
                </span>
              </button>
            </div>
          </div>

          {/* Structured body */}
          <div className="flex flex-col gap-3.5 p-3.5">
            <div className="text-text-primary">
              <MarkdownContent text={explanation.directExplanation} className="text-text-primary" />
            </div>

            {explanation.incorrectOptions.length > 0 ? (
              <div>
                <p className="mb-2 text-caption font-semibold uppercase tracking-wide text-text-tertiary">
                  {t("aiExplain.incorrectHeading")}
                </p>
                <ul className="flex flex-col gap-2" aria-label={t("aiExplain.incorrectHeading")}>
                  {explanation.incorrectOptions.map((entry) => {
                    const displayLabel = letterMap?.[entry.optionLabel] ?? entry.optionLabel;
                    return (
                      <li
                        key={`${entry.optionLabel}-${entry.optionText}`}
                        className="rounded-input border border-border bg-surface-1 px-3 py-2"
                      >
                        <p className="text-meta font-semibold text-text-primary">
                          <span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-danger/15 text-[11px] font-bold text-danger">
                            {displayLabel}
                          </span>
                          {entry.optionText}
                        </p>
                        <div className="mt-1 pl-6">
                          <MarkdownContent text={entry.whyIncorrect} compact />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {explanation.keyReasoning.trim() ? (
              <MarkdownContent text={explanation.keyReasoning} />
            ) : null}

            {explanation.learningPoints.length > 0 ? (
              <div className="rounded-input border-l-4 border-accent-primary bg-accent-primary/10 px-3 py-2.5">
                <p className="mb-1.5 text-caption font-semibold uppercase tracking-wide text-accent-soft">
                  💡 {t("aiExplain.pointsHeading")}
                </p>
                <ul className="flex flex-col gap-1.5" aria-label={t("aiExplain.pointsHeading")}>
                  {explanation.learningPoints.map((point, index) => (
                    <li key={`${index}-${point}`} className="flex items-start gap-2 text-[0.9rem] text-text-primary">
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-accent-primary" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <MarkdownContent text={point} compact className="text-text-primary" />
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {explanation.limitations ? (
              <div className="rounded-input border-l-4 border-warning bg-warning/10 px-3 py-2 text-meta text-text-secondary">
                <MarkdownContent text={explanation.limitations} compact />
              </div>
            ) : null}

            {!isUnlimited && creditsRemainingToday !== null && dailyAllowance !== null ? (
              <p className="border-t border-border/60 pt-2 text-caption text-text-tertiary">
                {cached
                  ? t("aiExplain.creditNoteCached", { remaining: creditsRemainingToday, allowance: dailyAllowance })
                  : t("aiExplain.creditNote", { remaining: creditsRemainingToday, allowance: dailyAllowance })}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
