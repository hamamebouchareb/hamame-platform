"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { apiFetch, ApiError } from "@/lib/api";
import { canReviewContent } from "@/lib/nav";
import { EmptyState, ErrorState, PageShell, PaginationControls, ReviewCard, useToast } from "@/components";
import type { ReviewQueueItem, ReviewQueueResponse } from "@/lib/types";

const PAGE_LIMIT = 20;
const TABS = [
  { type: "all", label: "authoring.typeAll" },
  { type: "question", label: "authoring.typeQuestions" },
  { type: "lesson", label: "authoring.typeLessons" },
  { type: "internship_review", label: "nav.internships" },
] as const;

type Filter = "all" | ReviewQueueItem["contentType"];
type QueueRequest = { filter: Filter; page: number };
type QueueData = ReviewQueueResponse & { counts: Record<ReviewQueueItem["contentType"], number> };

function pageCount(data: QueueData) {
  return Math.max(1, Math.ceil(data.pagination.total / data.pagination.limit));
}

function itemKey(item: ReviewQueueItem) {
  return `${item.contentType}-${item.id}`;
}

export default function ReviewPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { success } = useToast();
  const { t } = useLanguage();
  const allowed = isHydrated && canReviewContent(user?.roles);
  const [request, setRequest] = useState<QueueRequest>({ filter: "all", page: 1 });
  const { filter, page } = request;
  const [result, setResult] = useState<{
    request: QueueRequest;
    data?: QueueData;
    error?: ApiError | null;
  }>();
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ key: string; message: string } | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [rejectComment, setRejectComment] = useState("");

  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams({ page: String(request.page), limit: String(PAGE_LIMIT) });
    if (request.filter !== "all") params.set("contentType", request.filter);

    apiFetch<QueueData>(`/review/queue?${params}`, { signal })
      .then((data) => {
        if (signal.aborted) return;
        // A decision here or by another reviewer can empty the last page.
        const lastPage = pageCount(data);
        if (request.page > lastPage) {
          setRequest({ ...request, page: lastPage });
          return;
        }
        setResult({ request, data });
      })
      .catch((err) => {
        if (!signal.aborted) setResult({ request, error: err instanceof ApiError ? err : null });
      });
    return () => controller.abort();
  }, [allowed, request]);

  function editRejection(key: string | null) {
    setActionError(null);
    setRejecting(key);
    setRejectComment("");
  }

  function changeView(nextFilter: Filter, nextPage = 1) {
    if (submitting || (nextFilter === filter && nextPage === page)) return;
    editRejection(null);
    setRequest({ filter: nextFilter, page: nextPage });
    document.getElementById(`review-tab-${nextFilter}`)?.focus();
  }

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const direction = getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
    let next: number;
    switch (event.key) {
      case "ArrowRight": next = index + direction; break;
      case "ArrowLeft": next = index - direction; break;
      case "Home": next = 0; break;
      case "End": next = TABS.length - 1; break;
      default: return;
    }
    event.preventDefault();
    changeView(TABS[(next + TABS.length) % TABS.length].type);
  }

  async function decide(item: ReviewQueueItem, decision: "approve" | "reject") {
    const reviewComment = rejectComment.trim();
    if (submitting || (decision === "reject" && !reviewComment)) return;
    const key = itemKey(item);
    setSubmitting(key);
    setActionError(null);
    try {
      await apiFetch(`/review/${item.contentType}/${item.id}/${decision}`, {
        method: "POST",
        body: decision === "reject" ? JSON.stringify({ reviewComment }) : undefined,
      });
      if (rejecting === key) editRejection(null);
      success({ title: t(decision === "approve" ? "review.approved" : "review.rejected") });
      // Reload the page to replenish its rows and get exact counts for every tab.
      setRequest({ filter, page });
    } catch (err) {
      setActionError({ key, message: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setSubmitting(null);
    }
  }

  // Keep the scroll position on refresh, but never show a different view's rows.
  const loading = result?.request !== request;
  const data = result?.data;
  const sameView = result?.request.page === page && result.request.filter === filter;
  const totalPages = data ? pageCount(data) : 1;
  const counts = data?.counts;
  const total = counts ? counts.question + counts.lesson + counts.internship_review : undefined;
  const back = { label: t("classement.backToDashboard"), href: "/dashboard" };

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="narrow"
      title={t("review.title")}
    >
      {!allowed || result?.error?.status === 403 || result?.error?.code === "FORBIDDEN" ? (
        <EmptyState className="mt-4" title={t("review.denied")} description={t("review.deniedDesc")} action={back} />
      ) : (
        <>
          <div role="tablist" aria-label={t("review.title")} className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {TABS.map(({ type, label }, index) => {
              const active = filter === type;
              const count = type === "all" ? total : counts?.[type];
              return (
                <button
                  key={type}
                  type="button"
                  role="tab"
                  id={`review-tab-${type}`}
                  aria-controls="review-panel"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  disabled={!!submitting}
                  onKeyDown={(event) => handleTabKey(event, index)}
                  onClick={() => changeView(type)}
                  className="flex min-h-touch-target min-w-0 flex-wrap items-center justify-center gap-2 rounded-control border border-border bg-surface-1 px-2 py-1 text-meta font-medium text-text-secondary transition hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring aria-selected:border-accent-primary aria-selected:bg-accent-primary aria-selected:text-on-accent"
                >
                  {t(label)}
                  <span className="rounded-pill bg-surface-2 px-2 py-0.5 text-caption font-semibold text-text-primary tabular-nums">
                    {count ?? "—"}
                  </span>
                </button>
              );
            })}
          </div>
          <div
            id="review-panel"
            role="tabpanel"
            aria-labelledby={`review-tab-${filter}`}
            aria-busy={loading}
            className="mt-4 space-y-4"
          >
            {loading && !(sameView && data) ? (
              <p role="status" className="text-meta text-text-secondary">{t("review.loading")}</p>
            ) : !data ? (
              <ErrorState
                message={result?.error?.message ?? t("auth.genericError")}
                onRetry={() => setRequest({ filter, page })}
              />
            ) : data.items.length === 0 ? (
              <EmptyState
                title={t("review.empty")}
                description={t(total ? "authoring.draftsEmpty" : "review.emptyDesc")}
                action={total ? { label: t("authoring.typeAll"), onClick: () => changeView("all") } : back}
              />
            ) : (
              <>
                <ul className="flex min-w-0 flex-col gap-3">
                  {data.items.map((item) => {
                    const key = itemKey(item);
                    return (
                      <ReviewCard
                        key={key}
                        item={item}
                        isSubmitting={submitting === key}
                        disabled={loading || !!submitting}
                        error={actionError?.key === key ? actionError.message : null}
                        onApprove={() => decide(item, "approve")}
                        onRejectStart={() => editRejection(key)}
                        onRejectCancel={() => editRejection(null)}
                        onRejectConfirm={() => decide(item, "reject")}
                        rejecting={rejecting === key}
                        rejectComment={rejectComment}
                        onRejectCommentChange={setRejectComment}
                      />
                    );
                  })}
                </ul>
                {totalPages > 1 && (
                  <PaginationControls
                    idPrefix="review"
                    page={page}
                    totalPages={totalPages}
                    disabled={loading || !!submitting}
                    onPageChange={(next) => changeView(filter, next)}
                  />
                )}
              </>
            )}
          </div>
        </>
      )}
    </PageShell>
  );
}
