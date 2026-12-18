"use client";

import { useState } from "react";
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

export interface QualityOption {
  value: number;
  labelKey: I18nKey;
  descriptionKey: I18nKey;
  tone: "danger" | "warning" | "primary" | "success";
}

export const QUALITY_OPTIONS: QualityOption[] = [
  { value: 0, labelKey: "rcard.q0l", descriptionKey: "rcard.q0d", tone: "danger" },
  { value: 1, labelKey: "rcard.q1l", descriptionKey: "rcard.q1d", tone: "danger" },
  { value: 2, labelKey: "rcard.q2l", descriptionKey: "rcard.q2d", tone: "warning" },
  { value: 3, labelKey: "rcard.q3l", descriptionKey: "rcard.q3d", tone: "primary" },
  { value: 4, labelKey: "rcard.q4l", descriptionKey: "rcard.q4d", tone: "success" },
  { value: 5, labelKey: "rcard.q5l", descriptionKey: "rcard.q5d", tone: "success" },
];

const toneBorder: Record<QualityOption["tone"], string> = {
  danger: "border-danger/40 hover:border-danger hover:bg-danger/10",
  warning: "border-warning/40 hover:border-warning hover:bg-warning/10",
  primary: "border-border hover:border-accent-primary hover:bg-accent-primary/10",
  success: "border-success/40 hover:border-success hover:bg-success/10",
};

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
  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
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
  onRate: (quality: number) => void;
  className?: string;
}

/** Student-facing spaced-repetition review card — displays the due question/flashcard/lesson
 *  and lets the student reveal the answer before rating recall (SM-2 scale 0–5). */
export function RevisionCard({ item, isSubmitting = false, error, onRate, className }: RevisionCardProps) {
  const { t } = useLanguage();
  const [revealedForId, setRevealedForId] = useState<string | null>(null);
  const revealed = revealedForId === item.id;

  const type = itemTargetType(item, t);
  const question = item.question;
  const flashcard = item.flashcard;
  const lesson = item.lesson;

  const questionContent = question ? extractRichContent(question.bodyRichtext) : { paragraphs: [], images: [] };
  const explanationContent = question ? extractRichContent(question.explanationRichtext) : { paragraphs: [], images: [] };
  const questionParagraphs = questionContent.paragraphs;
  const explanationParagraphs = explanationContent.paragraphs;
  const correctLetters = question
    ? question.options
        .map((opt, idx) => (opt.isCorrect ? LETTERS[idx] : null))
        .filter((l): l is string => Boolean(l))
    : [];

  const needsReveal = Boolean(question || flashcard);
  const canRate = !needsReveal || revealed;

  return (
    <Card
      as="article"
      padded={false}
      className={cx("px-card-padding py-6", className)}
    >
      {/* Item type badge */}
      <div className="flex flex-wrap items-center justify-between gap-3">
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
              <ul className="flex flex-col gap-1.5" aria-label={t("qcard.optionsAria")}>
                {question.options.map((opt, idx) => {
                  const highlight = revealed && opt.isCorrect;
                  return (
                    <li
                      key={opt.id}
                      className={cx(
                        "flex items-start gap-3 rounded-input border px-3 py-2 text-body",
                        highlight
                          ? "border-success/60 bg-success/10 text-text-primary"
                          : "border-border bg-surface-1 text-text-secondary"
                      )}
                    >
                      <span
                        className={cx(
                          "mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-pill text-caption font-semibold",
                          highlight ? "bg-success text-white" : "bg-surface-2 text-text-secondary"
                        )}
                      >
                        {LETTERS[idx] ?? idx + 1}
                      </span>
                      <span className="min-w-0 flex-1 whitespace-pre-line">{opt.bodyText}</span>
                    </li>
                  );
                })}
              </ul>
            ) : null}

            {revealed ? (
              <div className="mt-2 flex flex-col gap-2 border-t border-border pt-3">
                {correctLetters.length > 0 ? (
                  <p className="text-meta font-semibold text-success">
                    {t("rcard.correctAnswers")} : {correctLetters.join(", ")}
                  </p>
                ) : null}
                {explanationParagraphs.length > 0 || explanationContent.images.length > 0 ? (
                  <ExplanationBody
                    paragraphs={explanationParagraphs}
                    images={explanationContent.images}
                    correctLetters={correctLetters}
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

      {needsReveal && !revealed ? (
        <div className="mt-4">
          <Button type="button" width="full" onClick={() => setRevealedForId(item.id)}>
            {t("rcard.showAnswer")}
          </Button>
        </div>
      ) : null}

      {canRate ? (
        <>
          {/* Self-assessment prompt */}
          <p className="mt-5 text-body font-medium text-text-secondary">
            {t("rcard.ratePrompt")}
          </p>

          {/* Quality rating buttons */}
          <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
            {QUALITY_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                disabled={isSubmitting}
                onClick={() => onRate(opt.value)}
                className={cx(
                  "flex flex-col items-center gap-1 rounded-control border px-2 py-3 text-center transition duration-200 active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50 disabled:pointer-events-none",
                  toneBorder[opt.tone]
                )}
                title={t(opt.descriptionKey)}
              >
                <span className="font-display text-h3 font-bold tabular-nums text-text-primary">{opt.value}</span>
                <span className="text-caption leading-tight text-text-secondary">{t(opt.labelKey)}</span>
              </button>
            ))}
          </div>

          {/* Quality scale legend */}
          <p className="mt-3 text-center text-caption text-text-tertiary">
            {t("rcard.legend")}
          </p>
        </>
      ) : null}

      {error ? <ErrorState message={error} className="mt-3" /> : null}
    </Card>
  );
}
