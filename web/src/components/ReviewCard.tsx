"use client";

import { useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor } from "@/lib/i18n";
import { cx } from "@/lib/cx";
import type { ReviewQueueItem } from "@/lib/types";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { ErrorState } from "@/components/ErrorState";
import { Textarea } from "@/components/Field";
import { MarkdownContent, renderInlineMarkdown } from "@/components/MarkdownContent";
import { QuestionMediaGallery } from "@/components/QuestionMediaGallery";
import { extractRichContent } from "@/lib/richtext";

export interface ReviewCardProps {
  item: ReviewQueueItem;
  isSubmitting?: boolean;
  disabled?: boolean;
  error?: string | null;
  onApprove: () => void;
  onRejectStart: () => void;
  onRejectCancel: () => void;
  onRejectConfirm: () => void;
  rejecting?: boolean;
  rejectComment: string;
  onRejectCommentChange: (value: string) => void;
}

/** Review-queue item card with approve, inline reject (comment required), and per-item error. */
export function ReviewCard({
  item,
  isSubmitting = false,
  disabled = isSubmitting,
  error,
  onApprove,
  onRejectStart,
  onRejectCancel,
  onRejectConfirm,
  rejecting = false,
  rejectComment,
  onRejectCommentChange,
}: ReviewCardProps) {
  const { lang, t } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const textareaId = `reject-comment-${item.contentType}-${item.id}`;
  const category = item.contentType === "internship_review" ? item.category : null;
  const categoryLabel = category === "stage" || category === "garde" || category === "ecos"
    ? t(`intern.category.${category}`)
    : category;

  const isQuestion = item.contentType === "question";
  const questionOptions = isQuestion ? (item.options ?? []) : [];
  const correctCount = questionOptions.filter((opt) => opt.isCorrect).length;
  const expectsOptions = isQuestion && item.type !== "QROC" && item.type !== "CLINICAL_CASE";
  const bodyRich = isQuestion ? extractRichContent({ text: item.bodyText || item.snippet }) : { paragraphs: [], images: [] };
  const explRich = isQuestion && item.explanationText ? extractRichContent({ text: item.explanationText }) : { paragraphs: [], images: [] };

  return (
    <Card as="li" className="min-w-0 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-caption font-semibold text-accent-soft">
            {item.contentType === "question" ? t("authoring.badgeQuestion")
              : item.contentType === "lesson" ? t("authoring.badgeLesson")
              : t("nav.internships")}
          </p>
          <h2 className="mt-1 text-body font-semibold text-text-primary">
            {item.contentType === "lesson" ? item.lessonTitle
              : item.contentType === "internship_review" ? item.title
              : item.type === "CLINICAL_CASE" ? t("qcard.caseLabel") : item.type}
          </h2>
        </div>
        {isQuestion ? (
          <button
            type="button"
            aria-expanded={expanded}
            data-review-expand-btn
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-pill border border-border bg-surface-2 px-3 text-caption font-semibold text-text-primary transition hover:border-border-strong hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {expanded ? t("review.hideFull") : t("review.showFull")}
          </button>
        ) : null}
      </div>
      {item.contentType === "internship_review" && (
        <p className="mt-1 text-caption text-text-secondary">
          {categoryLabel} · {t("intern.rating")} {item.rating}/5
        </p>
      )}
      {!expanded && item.snippet ? (
        <p className="mt-1 text-meta text-text-secondary">{item.snippet}</p>
      ) : null}

      {isQuestion && expanded ? (
        <div
          data-review-question-detail
          className="mt-3 flex flex-col gap-3 rounded-panel border border-border bg-surface-2/50 p-3"
        >
          {/* Full Question Stem */}
          <div className="text-body text-text-primary">
            <MarkdownContent text={bodyRich.paragraphs.join("\n\n") || item.snippet} tone="primary" compact />
            {bodyRich.images.length > 0 ? (
              <QuestionMediaGallery images={bodyRich.images} className="mt-2.5" />
            ) : null}
          </div>

          {/* Options A-E */}
          {(questionOptions.length > 0 || expectsOptions) ? (
            <div className="flex flex-col gap-2">
              <p className="text-caption font-semibold uppercase tracking-wide text-text-tertiary">
                {t("review.optionsHeading")}
              </p>
              {expectsOptions && correctCount === 0 ? (
                <div
                  role="alert"
                  data-review-zero-correct-warning
                  className="rounded-panel border border-warning/60 bg-warning/10 px-3 py-2 text-caption font-semibold text-warning"
                >
                  {t("review.noCorrectOptionWarning")}
                </div>
              ) : null}
              {questionOptions.length > 0 ? (
                <ul className="flex flex-col gap-1.5">
                  {questionOptions.map((opt) => (
                    <li
                      key={opt.id}
                      data-review-option={opt.label}
                      data-option-correct={opt.isCorrect ? "true" : "false"}
                      className={cx(
                        "flex items-start gap-2.5 rounded-panel border px-3 py-2 text-meta",
                        opt.isCorrect
                          ? "border-success/50 bg-success/10 text-text-primary"
                          : "border-border bg-surface-1 text-text-secondary"
                      )}
                    >
                      <span
                        className={cx(
                          "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-caption font-bold",
                          opt.isCorrect
                            ? "bg-success text-background"
                            : "bg-surface-3 text-text-secondary"
                        )}
                      >
                        {opt.label}
                      </span>
                      <span className="min-w-0 flex-1 leading-snug">
                        {renderInlineMarkdown(opt.text, true)}
                      </span>
                      {opt.isCorrect ? (
                        <span className="shrink-0 rounded-pill border border-success/40 bg-success/15 px-2 py-0.5 text-[11px] font-semibold text-success">
                          {t("review.correctOptionBadge")}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {/* Explanation */}
          <div className="border-t border-border pt-2.5">
            <p className="text-caption font-semibold uppercase tracking-wide text-text-tertiary">
              {t("review.explanationHeading")}
            </p>
            {item.explanationText ? (
              <div className="mt-1 text-meta text-text-secondary">
                <MarkdownContent text={explRich.paragraphs.join("\n\n")} compact />
                {explRich.images.length > 0 ? (
                  <QuestionMediaGallery images={explRich.images} className="mt-2.5" />
                ) : null}
              </div>
            ) : (
              <p className="mt-1 text-caption italic text-text-tertiary">
                {t("review.noExplanation")}
              </p>
            )}
          </div>
        </div>
      ) : null}

      <p className="mt-2 text-caption text-text-tertiary">
        {item.authorFullName ?? t("modcard.unknownAuthor")} · {new Date(item.createdAt).toLocaleString(localeFor(lang), { dateStyle: "medium", timeStyle: "short" })}
      </p>

      {!rejecting ? (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:flex sm:justify-end">
          <Button size="sm" onClick={onApprove} disabled={disabled}>
            {isSubmitting ? t("modcard.approving") : t("modcard.approve")}
          </Button>
          <Button size="sm" variant="outline" onClick={onRejectStart} disabled={disabled}>
            {t("modcard.reject")}
          </Button>
        </div>
      ) : (
        <div className="mt-3">
          <Textarea
            id={textareaId}
            label={t("modcard.rejectReason")}
            rows={3}
            className="min-h-touch-target resize-y text-base"
            maxLength={2000}
            required
            value={rejectComment}
            onChange={(event) => onRejectCommentChange(event.target.value)}
            disabled={disabled}
            hint={rejectComment.trim().length === 0 && !isSubmitting ? t("modcard.commentRequired") : undefined}
          />
          <div className="mt-2 grid gap-2 sm:flex sm:justify-end">
            <Button
              size="sm"
              variant="danger"
              onClick={onRejectConfirm}
              disabled={disabled || rejectComment.trim().length === 0}
            >
              {isSubmitting ? t("modcard.rejecting") : t("modcard.confirmReject")}
            </Button>
            <Button size="sm" variant="outline" onClick={onRejectCancel} disabled={disabled}>
              {t("modcard.cancel")}
            </Button>
          </div>
        </div>
      )}

      {error ? <ErrorState message={error} className="mt-2" /> : null}
    </Card>
  );
}
