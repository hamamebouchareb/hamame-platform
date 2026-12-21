"use client";

import { useLanguage } from "@/context/LanguageContext";
import { localeFor } from "@/lib/i18n";
import type { ReviewQueueItem } from "@/lib/types";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { ErrorState } from "@/components/ErrorState";
import { Textarea } from "@/components/Field";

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
  const textareaId = `reject-comment-${item.contentType}-${item.id}`;
  const category = item.contentType === "internship_review" ? item.category : null;
  const categoryLabel = category === "stage" || category === "garde" || category === "ecos"
    ? t(`intern.category.${category}`)
    : category;

  return (
    <Card as="li" className="min-w-0 [overflow-wrap:anywhere]">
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
      {item.contentType === "internship_review" && (
        <p className="mt-1 text-caption text-text-secondary">
          {categoryLabel} · {t("intern.rating")} {item.rating}/5
        </p>
      )}
      {item.snippet ? <p className="mt-1 text-meta text-text-secondary">{item.snippet}</p> : null}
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
