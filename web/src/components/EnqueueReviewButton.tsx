"use client";

import { useState } from "react";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useToast } from "@/components/Toast";
import { useQueuedReview, type EnqueueTarget } from "@/lib/review-queue";

type EnqueueReviewButtonProps = EnqueueTarget & {
  /** On a linked note, clarify that the question or lesson is queued, not the note. */
  variant?: "full" | "icon" | "linked";
};

export function EnqueueReviewButton(props: EnqueueReviewButtonProps) {
  const { user, isHydrated } = useAuth();
  if (!isHydrated || !user) return null;

  // Reset local feedback when the player changes question during a write.
  return (
    <ReviewButton
      key={`${user.id}:${props.questionId ?? props.lessonId}`}
      userId={user.id}
      {...props}
    />
  );
}

function ReviewButton({
  userId,
  variant = "full",
  ...target
}: EnqueueReviewButtonProps & { userId: string }) {
  const toast = useToast();
  const { t } = useLanguage();
  const { status, enqueue } = useQueuedReview(userId, target);
  const queued = status === "queued";
  const checking = status === "checking";
  const adding = status === "adding";
  const [error, setError] = useState<string | null>(null);

  async function handleAdd() {
    setError(null);
    try {
      if (await enqueue()) toast.success({ title: t("enqueue.added") });
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : t("enqueue.addFail");
      setError(message);
      toast.error({ title: message });
    }
  }

  const title = checking
    ? t("enqueue.checkingLong")
    : adding
      ? t("enqueue.adding")
      : target.questionId
        ? t(queued ? "enqueue.alreadyIn" : "enqueue.addQuestion")
        : t(queued ? "enqueue.lessonQueued" : "enqueue.lessonAdd");

  if (variant === "icon") {
    return (
      <button
        type="button"
        onClick={handleAdd}
        disabled={status !== "idle"}
        title={title}
        aria-label={title}
        aria-pressed={queued}
        className={[
          "inline-flex min-h-touch-target w-11 shrink-0 items-center justify-center rounded-control border transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2",
          queued
            ? "border-accent-revision bg-accent-revision/15 text-text-primary"
            : "border-border text-text-secondary hover:bg-surface-2 hover:text-text-primary",
        ].join(" ")}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill={queued ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
        </svg>
      </button>
    );
  }

  return (
    <div className="min-w-0 max-w-full">
      <button
        type="button"
        onClick={handleAdd}
        disabled={status !== "idle"}
        title={title}
        aria-pressed={queued}
        className={[
          "inline-flex min-h-touch-target w-full max-w-full items-center justify-center gap-2 rounded-control border px-4 py-1.5 text-body font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:w-auto",
          queued
            ? "border-accent-revision bg-accent-revision/15 text-text-primary"
            : "border-border text-text-primary hover:bg-surface-2 active:bg-surface-2",
        ].join(" ")}
      >
        {checking ? t("enqueue.checking")
          : adding ? t("enqueue.adding")
          : queued ? t("enqueue.inReviews")
          : variant === "linked" ? title
          : t("enqueue.addShort")}
      </button>
      {error && status === "idle" ? (
        <p role="alert" className="mt-2 break-words text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
