"use client";

import { useState } from "react";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { Icon } from "@/components/Icon";
import type { QrocAiGradeResponse, SelfGradeResponse } from "@/lib/types";

export interface QrocGradingPanelProps {
  sessionId: string;
  questionId: string;
  studentAnswer: string;
  modelAnswer?: string | null;
  fallbackExplanationText?: string | null;
  isCorrect: boolean | null | undefined;
  onSelfGraded: (result: SelfGradeResponse) => void;
  className?: string;
}

/**
 * QROC post-submission grading panel used in BOTH Practice Player and Session Results.
 * - Shows "Réponse modèle" (modelAnswer || explanation text) with whitespace-pre-line.
 * - Optional "Corriger avec l'IA" button (DB-grounded, uses existing daily quota).
 * - Touch-friendly (>= 44px) self-grading buttons ("J'avais juste" / "À revoir")
 *   so the student always retains final control over Attempt.isCorrect.
 */
export function QrocGradingPanel({
  sessionId,
  questionId,
  studentAnswer,
  modelAnswer,
  fallbackExplanationText,
  isCorrect,
  onSelfGraded,
  className,
}: QrocGradingPanelProps) {
  const { t } = useLanguage();
  const [aiGrade, setAiGrade] = useState<QrocAiGradeResponse | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [gradingBusy, setGradingBusy] = useState<boolean>(false);
  const [gradeError, setGradeError] = useState<string | null>(null);

  const referenceText = (modelAnswer ?? "").trim() || (fallbackExplanationText ?? "").trim();
  const hasReference = referenceText.length > 0;
  const hasStudentAnswer = studentAnswer.trim().length > 0;
  const canAskAi = hasReference && hasStudentAnswer && !aiLoading;

  async function handleAiGrade() {
    if (!canAskAi) return;
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await apiFetch<QrocAiGradeResponse>("/ai/grade-qroc", {
        method: "POST",
        body: JSON.stringify({ sessionId, questionId }),
      });
      setAiGrade(res);
    } catch (err) {
      if (err instanceof ApiError && err.code === "AI_CREDITS_EXHAUSTED") {
        setAiError(t("qroc.aiQuotaExhausted"));
      } else {
        setAiError(err instanceof ApiError ? err.message : t("qroc.aiFailed"));
      }
    } finally {
      setAiLoading(false);
    }
  }

  async function handleSelfGrade(nextCorrect: boolean) {
    if (gradingBusy) return;
    setGradingBusy(true);
    setGradeError(null);
    try {
      const res = await apiFetch<SelfGradeResponse>(`/sessions/${sessionId}/answers/self-grade`, {
        method: "POST",
        body: JSON.stringify({ questionId, isCorrect: nextCorrect }),
      });
      onSelfGraded(res);
    } catch (err) {
      setGradeError(err instanceof ApiError ? err.message : t("qroc.selfGradeFailed"));
    } finally {
      setGradingBusy(false);
    }
  }

  const verdictBadge =
    aiGrade?.verdict === "correct"
      ? {
          label: t("qroc.verdictCorrect"),
          cls: "border-success/50 bg-success/10 text-success",
        }
      : aiGrade?.verdict === "partial"
        ? {
            label: t("qroc.verdictPartial"),
            cls: "border-warning/50 bg-warning/10 text-warning",
          }
        : aiGrade?.verdict === "incorrect"
          ? {
              label: t("qroc.verdictIncorrect"),
              cls: "border-danger/50 bg-danger/10 text-danger",
            }
          : null;

  const aiSuggestsCorrect = aiGrade?.verdict === "correct";
  const aiSuggestsReview = aiGrade?.verdict === "partial" || aiGrade?.verdict === "incorrect";

  return (
    <div className={cx("flex flex-col gap-3", className)}>
      {/* Reference / Model Answer box */}
      {hasReference ? (
        <section className="rounded-input border border-border bg-surface-2/70 px-3.5 py-3">
          <h3 className="mb-1.5 text-caption font-semibold uppercase tracking-wide text-accent-soft">
            {t("qroc.modelAnswerTitle")}
          </h3>
          <p className="whitespace-pre-line text-meta leading-relaxed text-text-primary">
            {referenceText}
          </p>
        </section>
      ) : (
        <p className="rounded-input border border-border bg-surface-2/50 px-3 py-2 text-caption text-text-secondary">
          {t("qroc.noReferenceHint")}
        </p>
      )}

      {/* Optional AI QROC Correction */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!canAskAi}
            onClick={() => void handleAiGrade()}
            className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-control border border-accent-primary/40 bg-accent-primary/10 px-4 py-2 text-meta font-semibold text-accent-soft transition hover:bg-accent-primary/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:pointer-events-none disabled:opacity-50"
          >
            <Icon name="ai" size={16} />
            <span>{aiLoading ? t("qroc.aiGrading") : t("qroc.aiGradeBtn")}</span>
          </button>
          {!hasReference ? (
            <span className="text-caption text-text-tertiary">{t("qroc.aiDisabledNoRef")}</span>
          ) : !hasStudentAnswer ? (
            <span className="text-caption text-text-tertiary">{t("qroc.aiDisabledEmpty")}</span>
          ) : null}
        </div>

        {aiError ? (
          <p role="alert" className="rounded-input border border-danger/50 bg-danger/10 px-3 py-2 text-caption text-danger">
            {aiError}
          </p>
        ) : null}

        {aiGrade && verdictBadge ? (
          <section className="rounded-input border border-border-strong bg-surface-2 px-3.5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className={cx("inline-flex items-center rounded-pill border px-2.5 py-0.5 text-caption font-semibold", verdictBadge.cls)}>
                  {verdictBadge.label}
                </span>
                <span className="text-meta font-bold tabular-nums text-text-primary">
                  {aiGrade.scorePercent}%
                </span>
              </div>
              <span className="text-caption text-text-tertiary">{t("qroc.aiDisclaimer")}</span>
            </div>

            {aiGrade.feedback ? (
              <p className="mt-2 whitespace-pre-line text-meta leading-relaxed text-text-primary">
                {aiGrade.feedback}
              </p>
            ) : null}

            {aiGrade.matchedPoints.length > 0 ? (
              <div className="mt-2.5">
                <p className="text-caption font-semibold text-success">{t("qroc.matchedPoints")}</p>
                <ul className="mt-1 flex flex-col gap-1">
                  {aiGrade.matchedPoints.map((pt, idx) => (
                    <li key={idx} className="flex items-start gap-1.5 text-caption text-text-primary">
                      <span className="mt-0.5 shrink-0 font-bold text-success" aria-hidden>✓</span>
                      <span>{pt}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {aiGrade.missingPoints.length > 0 ? (
              <div className="mt-2.5">
                <p className="text-caption font-semibold text-warning">{t("qroc.missingPoints")}</p>
                <ul className="mt-1 flex flex-col gap-1">
                  {aiGrade.missingPoints.map((pt, idx) => (
                    <li key={idx} className="flex items-start gap-1.5 text-caption text-text-secondary">
                      <span className="mt-0.5 shrink-0 font-bold text-warning" aria-hidden>•</span>
                      <span>{pt}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>

      {/* Student Self-Grading Controls (Final Authority) */}
      <div className="flex flex-col gap-1.5 rounded-input border border-border bg-surface-1 px-3.5 py-3">
        <p className="text-caption font-medium text-text-secondary">{t("qroc.selfGradePrompt")}</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            disabled={gradingBusy}
            aria-pressed={isCorrect === true}
            onClick={() => void handleSelfGrade(true)}
            className={cx(
              "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-control border px-4 py-2 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
              isCorrect === true
                ? "border-success bg-success text-on-accent"
                : aiSuggestsCorrect
                  ? "border-success bg-success/15 text-success ring-2 ring-success/30"
                  : "border-success/50 bg-success/10 text-success hover:bg-success/15"
            )}
          >
            <Icon name="check" size={16} />
            <span>{t("qroc.selfGradeRight")}</span>
          </button>
          <button
            type="button"
            disabled={gradingBusy}
            aria-pressed={isCorrect === false}
            onClick={() => void handleSelfGrade(false)}
            className={cx(
              "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-control border px-4 py-2 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
              isCorrect === false
                ? "border-danger bg-danger text-on-accent"
                : aiSuggestsReview
                  ? "border-danger bg-danger/15 text-danger ring-2 ring-danger/30"
                  : "border-danger/50 bg-danger/10 text-danger hover:bg-danger/15"
            )}
          >
            <Icon name="revision" size={16} />
            <span>{t("qroc.selfGradeReview")}</span>
          </button>
        </div>
        {gradeError ? (
          <p role="alert" className="text-caption text-danger">
            {gradeError}
          </p>
        ) : null}
      </div>
    </div>
  );
}
