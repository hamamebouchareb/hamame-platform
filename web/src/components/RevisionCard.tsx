"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import type { I18nKey } from "@/lib/i18n";
import { extractRichContent } from "@/lib/richtext";
import type { DueReviewItem } from "@/lib/types";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { ErrorState } from "@/components/ErrorState";
import { ExplanationBody } from "@/components/ExplanationBody";
import { QuestionMediaGallery } from "@/components/QuestionMediaGallery";

const LETTERS = "ABCDEFGHIJ".split("");
const DAY_MS = 24 * 60 * 60 * 1000;

export type RevisionOutcome = "correct" | "partial" | "wrong" | "revealed";

export interface QualityOption {
  value: number;
  labelKey: I18nKey;
  descriptionKey: I18nKey;
  tone: "danger" | "warning" | "primary" | "success";
}

/** 4-button Anki/SM-2 rating scale mapped onto the backend's 0–5 quality contract. */
export const QUALITY_OPTIONS: QualityOption[] = [
  { value: 1, labelKey: "rcard.rateAgain", descriptionKey: "rcard.rateAgainDesc", tone: "danger" },
  { value: 3, labelKey: "rcard.rateHard", descriptionKey: "rcard.rateHardDesc", tone: "warning" },
  { value: 4, labelKey: "rcard.rateGood", descriptionKey: "rcard.rateGoodDesc", tone: "primary" },
  { value: 5, labelKey: "rcard.rateEasy", descriptionKey: "rcard.rateEasyDesc", tone: "success" },
];

const toneBorder: Record<QualityOption["tone"], string> = {
  danger: "border-danger/45 hover:border-danger hover:bg-danger/10",
  warning: "border-warning/45 hover:border-warning hover:bg-warning/10",
  primary: "border-accent-primary/45 hover:border-accent-primary hover:bg-accent-primary/10",
  success: "border-success/45 hover:border-success hover:bg-success/10",
};

const toneRecommended: Record<QualityOption["tone"], string> = {
  danger: "border-danger bg-danger/12 ring-2 ring-danger/40",
  warning: "border-warning bg-warning/12 ring-2 ring-warning/40",
  primary: "border-accent-primary bg-accent-primary/12 ring-2 ring-accent-primary/40",
  success: "border-success bg-success/12 ring-2 ring-success/40",
};

/**
 * Mirrors backend SM-2 interval math (src/routes/reviews.routes.ts) so the
 * next-interval hint on each rating button accurately reflects what will happen.
 */
function estimateNextIntervalDays(
  item: DueReviewItem,
  quality: number,
  nowMs: number
): number {
  if (quality < 3) return 1;
  const currentEf = Number(item.easeFactor) || 2.5;
  const newEf = Math.max(
    1.3,
    currentEf + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02))
  );
  if (!item.lastReviewedAt) {
    // First success on backend schedules 1 day; differentiate Easy slightly as visual hint? No, keep honest!
    return 1;
  }
  const daysSince = (nowMs - new Date(item.lastReviewedAt).getTime()) / DAY_MS;
  const raw = Math.max(1, daysSince * newEf);
  return Math.max(1, Math.round(Math.min(raw, 180)));
}

type TargetT = (key: "rcard.lesson" | "rcard.element" | "rcard.review") => string;

function itemTargetType(item: DueReviewItem, t: TargetT): string {
  if (item.lesson) return t("rcard.lesson");
  if (item.flashcard) return "Flashcard";
  if (item.question) return `Question ${item.question.type}`;
  return t("rcard.element");
}

type DueDateT = (
  key: "rcard.lateOne" | "rcard.lateMany" | "rcard.today" | "rcard.tomorrow" | "rcard.inDays",
  vars?: Record<string, string | number | null | undefined>
) => string;

function formatDueDate(iso: string, t: DueDateT): string {
  const date = new Date(iso);
  const now = new Date();
  const diffMs = date.getTime() - now.getTime();
  const diffDays = Math.ceil(diffMs / DAY_MS);
  if (diffDays < 0) {
    const n = Math.abs(diffDays);
    return t(n === 1 ? "rcard.lateOne" : "rcard.lateMany", { n });
  }
  if (diffDays === 0) return t("rcard.today");
  if (diffDays === 1) return t("rcard.tomorrow");
  return t("rcard.inDays", { n: diffDays });
}

export interface RevisionCardProps {
  item: DueReviewItem;
  isSubmitting?: boolean;
  error?: string | null;
  onRate: (quality: number, outcome?: RevisionOutcome) => void;
  className?: string;
}

/**
 * Interactive spaced-repetition review card:
 * - Lets students select answers A–E directly and click "Valider" for instant per-option
 *   green/red feedback + Correct/Partiel/À revoir badge.
 * - Keeps a secondary "Révéler directement" button for fast flashcard-style review.
 * - Highlights the recommended SM-2 rating button with next-interval hints.
 */
export function RevisionCard({ item, isSubmitting = false, error, onRate, className }: RevisionCardProps) {
  const { t } = useLanguage();
  const [mountedAt] = useState(() => Date.now());
  // Scope local interaction state to `item.id` so navigating to the next card resets cleanly.
  const [cardState, setCardState] = useState<{
    itemId: string;
    selectedIds: string[];
    revealed: boolean;
    validated: boolean;
  }>({
    itemId: item.id,
    selectedIds: [],
    revealed: false,
    validated: false,
  });

  const active =
    cardState.itemId === item.id
      ? cardState
      : { itemId: item.id, selectedIds: [], revealed: false, validated: false };

  const selectedIds = active.selectedIds;
  const revealed = active.revealed;
  const validated = active.validated;

  const type = itemTargetType(item, t);
  const question = item.question;
  const flashcard = item.flashcard;
  const lesson = item.lesson;

  const isChoiceQuestion = Boolean(
    question && (question.type === "QCM" || question.type === "QCS") && question.options.length > 0
  );
  const isSingleChoice = question?.type === "QCS";

  const questionContent = question ? extractRichContent(question.bodyRichtext) : { paragraphs: [], images: [] };
  const explanationContent = question ? extractRichContent(question.explanationRichtext) : { paragraphs: [], images: [] };
  const questionParagraphs = questionContent.paragraphs;
  const explanationParagraphs = explanationContent.paragraphs;
  const correctLetters = question
    ? question.options
        .map((opt, idx) => (opt.isCorrect ? LETTERS[idx] : null))
        .filter((l): l is string => Boolean(l))
    : [];

  // Evaluate student's selected options once validated
  const outcome: RevisionOutcome | null = useMemo(() => {
    if (!revealed) return null;
    if (!isChoiceQuestion || !question || !validated) return "revealed";
    const correctIds = new Set(question.options.filter((o) => o.isCorrect).map((o) => o.id));
    const chosen = new Set(selectedIds);
    let rightChosen = 0;
    let wrongChosen = 0;
    for (const id of chosen) {
      if (correctIds.has(id)) rightChosen++;
      else wrongChosen++;
    }
    if (wrongChosen === 0 && rightChosen === correctIds.size && correctIds.size > 0) {
      return "correct";
    }
    if (rightChosen > 0 && wrongChosen === 0) {
      return "partial";
    }
    return "wrong";
  }, [revealed, isChoiceQuestion, question, validated, selectedIds]);

  const recommendedQuality: number | null =
    outcome === "wrong" ? 1 : outcome === "partial" ? 3 : outcome === "correct" ? 4 : null;

  const intervalHints = useMemo(() => {
    const map: Record<number, string> = {};
    for (const opt of QUALITY_OPTIONS) {
      const days = estimateNextIntervalDays(item, opt.value, mountedAt);
      map[opt.value] = t("rcard.intervalShort", { n: days });
    }
    return map;
  }, [item, mountedAt, t]);

  function toggleOption(optionId: string) {
    if (revealed || isSubmitting || !isChoiceQuestion) return;
    setCardState((prev) => {
      const base =
        prev.itemId === item.id
          ? prev
          : { itemId: item.id, selectedIds: [], revealed: false, validated: false };
      if (isSingleChoice) {
        return {
          ...base,
          selectedIds: base.selectedIds.includes(optionId) ? [] : [optionId],
        };
      }
      return {
        ...base,
        selectedIds: base.selectedIds.includes(optionId)
          ? base.selectedIds.filter((id) => id !== optionId)
          : [...base.selectedIds, optionId],
      };
    });
  }

  function handleValidate() {
    if (!isChoiceQuestion || selectedIds.length === 0) return;
    setCardState({
      itemId: item.id,
      selectedIds,
      revealed: true,
      validated: true,
    });
  }

  function handleRevealDirectly() {
    setCardState({
      itemId: item.id,
      selectedIds,
      revealed: true,
      validated: false,
    });
  }

  const needsReveal = Boolean(question || flashcard);
  const canRate = !needsReveal || revealed;

  return (
    <Card
      as="article"
      padded={false}
      className={cx("px-4 py-5 sm:px-card-padding sm:py-6", className)}
    >
      {/* Item type badge */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-pill border border-accent-revision/40 bg-accent-revision/15 px-2.5 py-0.5 text-caption font-medium text-accent-soft">
            {type}
          </span>
          {question?.category ? (
            <span className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-caption font-medium text-text-secondary">
              {question.category}
            </span>
          ) : null}
          {question?.sittingLabel ? (
            <span className="rounded-pill border border-accent-secondary/40 bg-accent-secondary/10 px-2 py-0.5 text-caption font-medium text-accent-soft">
              {question.sittingLabel}
            </span>
          ) : null}
        </div>
        <span className="text-caption text-text-tertiary">
          {t("rcard.scheduled", { date: formatDueDate(item.dueAt, t) })}
        </span>
      </div>

      {/* Item content */}
      <Card variant="elevated" padded={false} className="mt-4 rounded-panel p-4">
        {question ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              {questionParagraphs.map((para, i) => (
                <p key={i} className="whitespace-pre-line text-body font-medium leading-relaxed text-text-primary">
                  {para}
                </p>
              ))}
            </div>
            {questionContent.images.length > 0 ? (
              <QuestionMediaGallery images={questionContent.images} />
            ) : null}

            {question.options.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {!revealed && isChoiceQuestion ? (
                  <p className="text-caption text-text-tertiary">
                    {isSingleChoice ? t("rcard.pickOneHint") : t("rcard.pickManyHint")}
                  </p>
                ) : null}
                <ul className="flex flex-col gap-1.5" role="group" aria-label={t("qcard.optionsAria")}>
                  {question.options.map((opt, idx) => {
                    const letter = LETTERS[idx] ?? String(idx + 1);
                    const isSelected = selectedIds.includes(opt.id);
                    const isCorrectOpt = opt.isCorrect;

                    // Compute per-option visual state
                    let stateClasses = "border-border bg-surface-1 text-text-secondary hover:border-border-strong hover:bg-surface-2/80";
                    let badgeClasses = "bg-surface-2 text-text-secondary";
                    let statusTag: { label: string; toneClass: string } | null = null;

                    if (!revealed) {
                      if (isSelected) {
                        stateClasses = "border-accent-primary bg-accent-primary/12 text-text-primary shadow-card";
                        badgeClasses = "bg-accent-primary text-on-accent";
                      }
                    } else if (validated) {
                      if (isCorrectOpt && isSelected) {
                        stateClasses = "border-success bg-success/12 text-text-primary";
                        badgeClasses = "bg-success text-on-accent";
                        statusTag = { label: `✓ ${t("rcard.optCorrect")}`, toneClass: "bg-success/15 text-success" };
                      } else if (isCorrectOpt && !isSelected) {
                        stateClasses = "border-success/65 border-dashed bg-success/5 text-text-primary";
                        badgeClasses = "bg-success/80 text-on-accent";
                        statusTag = { label: t("rcard.optMissed"), toneClass: "bg-success/15 text-success" };
                      } else if (!isCorrectOpt && isSelected) {
                        stateClasses = "border-danger bg-danger/12 text-text-primary";
                        badgeClasses = "bg-danger text-on-accent";
                        statusTag = { label: `✕ ${t("rcard.optWrong")}`, toneClass: "bg-danger/15 text-danger" };
                      } else {
                        stateClasses = "border-border/70 bg-surface-1/60 text-text-tertiary opacity-80";
                        badgeClasses = "bg-surface-2 text-text-tertiary";
                      }
                    } else if (isCorrectOpt) {
                      stateClasses = "border-success/60 bg-success/10 text-text-primary";
                      badgeClasses = "bg-success text-on-accent";
                    }

                    return (
                      <li key={opt.id}>
                        <button
                          type="button"
                          disabled={revealed || isSubmitting || !isChoiceQuestion}
                          aria-pressed={isSelected}
                          onClick={() => toggleOption(opt.id)}
                          className={cx(
                            "flex min-h-touch-target w-full items-start gap-3 rounded-input border px-3 py-2.5 text-left text-body transition duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-default",
                            stateClasses
                          )}
                        >
                          <span
                            className={cx(
                              "mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-pill text-caption font-bold transition",
                              badgeClasses
                            )}
                          >
                            {letter}
                          </span>
                          <span className="min-w-0 flex-1 whitespace-pre-line">{opt.bodyText}</span>
                          {statusTag ? (
                            <span
                              className={cx(
                                "mt-0.5 shrink-0 rounded-pill px-2 py-0.5 text-[11px] font-semibold",
                                statusTag.toneClass
                              )}
                            >
                              {statusTag.label}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {revealed ? (
              <div className="mt-2 flex flex-col gap-3 border-t border-border pt-3">
                {/* Result banner when student validated their answer */}
                {validated && outcome && outcome !== "revealed" ? (
                  <div
                    role="status"
                    className={cx(
                      "flex flex-wrap items-center justify-between gap-2 rounded-input border px-3 py-2",
                      outcome === "correct"
                        ? "border-success/60 bg-success/10"
                        : outcome === "partial"
                          ? "border-warning/60 bg-warning/10"
                          : "border-danger/60 bg-danger/10"
                    )}
                  >
                    <span
                      className={cx(
                        "inline-flex items-center gap-1.5 rounded-pill px-2.5 py-0.5 text-meta font-bold",
                        outcome === "correct"
                          ? "bg-success text-on-accent"
                          : outcome === "partial"
                            ? "bg-warning text-background"
                            : "bg-danger text-on-accent"
                      )}
                    >
                      {outcome === "correct"
                        ? `✓ ${t("rcard.badgeCorrect")}`
                        : outcome === "partial"
                          ? `◐ ${t("rcard.badgePartial")}`
                          : `✕ ${t("rcard.badgeToReview")}`}
                    </span>
                    {correctLetters.length > 0 ? (
                      <span className="text-meta font-medium text-text-primary">
                        {t("rcard.correctAnswers")} : <strong>{correctLetters.join(", ")}</strong>
                      </span>
                    ) : null}
                  </div>
                ) : correctLetters.length > 0 ? (
                  <p className="text-meta font-semibold text-success">
                    {t("rcard.correctAnswers")} : {correctLetters.join(", ")}
                  </p>
                ) : null}

                {explanationParagraphs.length > 0 || explanationContent.images.length > 0 ? (
                  <ExplanationBody
                    paragraphs={explanationParagraphs}
                    images={explanationContent.images}
                    correctLetters={correctLetters}
                    questionId={question.id}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : flashcard ? (
          <div className="flex flex-col gap-3">
            <p className="whitespace-pre-line text-body font-medium text-text-primary">{flashcard.front}</p>
            {revealed ? (
              <div className="border-t border-border pt-3">
                <p className="whitespace-pre-line text-body text-text-secondary">{flashcard.back}</p>
              </div>
            ) : null}
          </div>
        ) : lesson ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-body font-medium text-text-primary">{lesson.title}</p>
            <Link
              href={`/lessons/${lesson.id}`}
              className="text-meta font-medium text-accent-soft underline underline-offset-2 hover:text-text-primary"
            >
              {t("rcard.openLesson")}
            </Link>
          </div>
        ) : (
          <p className="text-body font-medium text-text-primary">{t("rcard.review")}</p>
        )}
      </Card>

      {/* Pre-reveal action buttons */}
      {needsReveal && !revealed ? (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          {isChoiceQuestion ? (
            <>
              <Button
                type="button"
                width="full"
                disabled={selectedIds.length === 0 || isSubmitting}
                onClick={handleValidate}
              >
                {t("rcard.validate")}
              </Button>
              <Button
                type="button"
                variant="outline"
                width="full-mobile"
                disabled={isSubmitting}
                onClick={handleRevealDirectly}
                className="shrink-0"
              >
                {t("rcard.revealDirect")}
              </Button>
            </>
          ) : (
            <Button type="button" width="full" onClick={handleRevealDirectly}>
              {t("rcard.showAnswer")}
            </Button>
          )}
        </div>
      ) : null}

      {/* Smart 4-button SM-2 rating UX */}
      {canRate ? (
        <>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
            <p className="text-meta font-medium text-text-secondary">
              {t("rcard.ratePrompt")}
            </p>
            {recommendedQuality !== null ? (
              <span className="text-caption text-accent-soft">
                ✦ {t("rcard.recommendedHint")}
              </span>
            ) : null}
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {QUALITY_OPTIONS.map((opt) => {
              const isRecommended = recommendedQuality === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => onRate(opt.value, outcome ?? "revealed")}
                  className={cx(
                    "relative flex min-h-touch-target flex-col items-center justify-center gap-0.5 rounded-panel border px-2.5 py-3 text-center transition duration-200 active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:pointer-events-none disabled:opacity-50",
                    isRecommended ? toneRecommended[opt.tone] : toneBorder[opt.tone]
                  )}
                  title={t(opt.descriptionKey)}
                >
                  {isRecommended ? (
                    <span className="mb-0.5 rounded-pill bg-accent-primary px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-on-accent">
                      {t("rcard.recommended")}
                    </span>
                  ) : null}
                  <span className="text-meta font-semibold text-text-primary">{t(opt.labelKey)}</span>
                  <span className="text-caption font-medium tabular-nums text-text-tertiary">
                    {intervalHints[opt.value]}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      ) : null}

      {error ? <ErrorState message={error} className="mt-3" /> : null}
    </Card>
  );
}
