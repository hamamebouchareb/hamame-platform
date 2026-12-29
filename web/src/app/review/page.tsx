"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { apiFetch, ApiError } from "@/lib/api";
import { canReviewContent } from "@/lib/nav";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  LoadingSkeleton,
  PageShell,
  PaginationControls,
  ReviewCard,
  useToast,
} from "@/components";
import type { ReviewQueueItem, ReviewQueueResponse } from "@/lib/types";

interface ApprovedQuestionRow {
  id: string;
  type: string;
  status: string;
  snippet: string;
  moduleName: string | null;
  unitName: string | null;
  authorFullName: string | null;
  createdAt: string;
  reviewedAt: string | null;
  hasAttempts: boolean;
}

interface ApprovedQuestionsResponse {
  items: ApprovedQuestionRow[];
  pagination: { page: number; limit: number; total: number };
}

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
  const { success, error: showError } = useToast();
  const { lang, t } = useLanguage();
  const allowed = isHydrated && canReviewContent(user?.roles);
  const isAdmin = Boolean(user?.roles?.some((r) => r === "admin" || r === "super_admin"));
  const [section, setSection] = useState<"pending" | "approved">("pending");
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

  // Admin-only approved questions management state
  const [approvedSearchInput, setApprovedSearchInput] = useState("");
  const [approvedSearch, setApprovedSearch] = useState("");
  const [approvedPage, setApprovedPage] = useState(1);
  const [approvedNonce, setApprovedNonce] = useState(0);
  const approvedKey = `${approvedPage}:${approvedSearch}:${approvedNonce}`;
  const [approvedResult, setApprovedResult] = useState<{
    key: string;
    data: ApprovedQuestionsResponse | null;
    error: string | null;
  } | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{
    mode: "unapprove" | "delete";
    item: ApprovedQuestionRow;
  } | null>(null);
  const [confirmWorking, setConfirmWorking] = useState(false);
  const [confirmErr, setConfirmErr] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setApprovedSearch(approvedSearchInput.trim());
      setApprovedPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [approvedSearchInput]);

  useEffect(() => {
    if (!allowed || !isAdmin || section !== "approved") return;
    const controller = new AbortController();
    const params = new URLSearchParams({
      page: String(approvedPage),
      limit: String(PAGE_LIMIT),
    });
    if (approvedSearch) params.set("search", approvedSearch);

    apiFetch<ApprovedQuestionsResponse>(`/review/questions/approved?${params}`, {
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setApprovedResult({ key: approvedKey, data: res, error: null });
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setApprovedResult({
            key: approvedKey,
            data: null,
            error: err instanceof ApiError ? err.message : t("auth.genericError"),
          });
        }
      });

    return () => controller.abort();
  }, [allowed, isAdmin, section, approvedPage, approvedSearch, approvedKey, t]);

  const approvedLoading = section === "approved" && approvedResult?.key !== approvedKey;
  const approvedData = approvedResult?.data ?? null;
  const approvedError = approvedResult?.key === approvedKey ? approvedResult.error : null;

  async function handleConfirmApprovedAction() {
    if (!confirmTarget || confirmWorking) return;
    setConfirmWorking(true);
    setConfirmErr(null);
    try {
      if (confirmTarget.mode === "unapprove") {
        await apiFetch(`/review/question/${confirmTarget.item.id}/unapprove`, {
          method: "POST",
          body: JSON.stringify({ targetStatus: "rejected" }),
        });
        success({
          title:
            lang === "en"
              ? "Question unapproved and removed from bank"
              : "Question désapprouvée et retirée de la banque",
        });
      } else {
        await apiFetch(`/review/question/${confirmTarget.item.id}`, {
          method: "DELETE",
        });
        success({
          title:
            lang === "en"
              ? "Question permanently deleted"
              : "Question supprimée définitivement",
        });
      }
      setConfirmTarget(null);
      setApprovedNonce((n) => n + 1);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("auth.genericError");
      setConfirmErr(msg);
      showError({ title: msg });
    } finally {
      setConfirmWorking(false);
    }
  }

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
          {isAdmin ? (
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSection("pending")}
                className={`inline-flex min-h-touch-target items-center rounded-pill border px-4 text-meta font-semibold transition ${
                  section === "pending"
                    ? "border-accent-primary bg-accent-primary text-on-accent"
                    : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2"
                }`}
              >
                {lang === "en" ? "Pending queue" : "File en attente"}
              </button>
              <button
                type="button"
                onClick={() => setSection("approved")}
                className={`inline-flex min-h-touch-target items-center rounded-pill border px-4 text-meta font-semibold transition ${
                  section === "approved"
                    ? "border-accent-primary bg-accent-primary text-on-accent"
                    : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2"
                }`}
              >
                {lang === "en" ? "Approved questions (Admin)" : "Questions approuvées (Admin)"}
              </button>
            </div>
          ) : null}

          {section === "approved" && isAdmin ? (
            <section className="mt-4 space-y-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                <div className="w-full sm:max-w-md">
                  <Input
                    id="review-approved-search"
                    label={lang === "en" ? "Search approved questions" : "Rechercher une question approuvée"}
                    type="search"
                    value={approvedSearchInput}
                    onChange={(e) => setApprovedSearchInput(e.target.value)}
                    placeholder={lang === "en" ? "Stem, module, or UUID…" : "Énoncé, module ou UUID…"}
                  />
                </div>
                {approvedData ? (
                  <p className="text-caption text-text-tertiary tabular-nums">
                    {approvedData.pagination.total.toLocaleString()} {lang === "en" ? "approved" : "approuvées"}
                  </p>
                ) : null}
              </div>

              {approvedLoading ? (
                <div className="space-y-3" aria-busy="true">
                  <LoadingSkeleton className="h-28 w-full rounded-card" />
                  <LoadingSkeleton className="h-28 w-full rounded-card" />
                </div>
              ) : approvedError ? (
                <ErrorState message={approvedError} onRetry={() => setApprovedNonce((n) => n + 1)} />
              ) : !approvedData || approvedData.items.length === 0 ? (
                <EmptyState
                  title={lang === "en" ? "No approved questions found" : "Aucune question approuvée trouvée"}
                  description={lang === "en" ? "Try another search query." : "Essayez un autre terme de recherche."}
                  action={back}
                />
              ) : (
                <>
                  <ul className="flex flex-col gap-3">
                    {approvedData.items.map((item) => (
                      <Card as="li" key={item.id} className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-caption">
                            <span className="rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 font-semibold text-text-primary">
                              {item.type}
                            </span>
                            {item.moduleName ? (
                              <span className="text-text-secondary">
                                {item.moduleName}
                                {item.unitName ? ` · ${item.unitName}` : ""}
                              </span>
                            ) : null}
                          </div>
                          <span className="font-mono text-[11px] text-text-tertiary">{item.id.slice(0, 8)}</span>
                        </div>
                        <p className="text-meta text-text-primary">{item.snippet || "—"}</p>
                        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-2.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setConfirmErr(null);
                              setConfirmTarget({ mode: "unapprove", item });
                            }}
                          >
                            {lang === "en" ? "Unapprove" : "Désapprouver"}
                          </Button>
                          {!item.hasAttempts ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="danger"
                              onClick={() => {
                                setConfirmErr(null);
                                setConfirmTarget({ mode: "delete", item });
                              }}
                            >
                              {lang === "en" ? "Delete" : "Supprimer"}
                            </Button>
                          ) : null}
                        </div>
                      </Card>
                    ))}
                  </ul>
                  {approvedData.pagination.total > approvedData.pagination.limit ? (
                    <PaginationControls
                      idPrefix="review-approved"
                      page={approvedPage}
                      totalPages={Math.max(1, Math.ceil(approvedData.pagination.total / approvedData.pagination.limit))}
                      disabled={approvedLoading}
                      onPageChange={setApprovedPage}
                    />
                  ) : null}
                </>
              )}

              <ConfirmDialog
                open={confirmTarget !== null}
                title={
                  confirmTarget?.mode === "delete"
                    ? lang === "en"
                      ? "Permanently delete question?"
                      : "Supprimer définitivement la question ?"
                    : lang === "en"
                      ? "Unapprove this question?"
                      : "Désapprouver cette question ?"
                }
                description={
                  confirmTarget?.mode === "delete"
                    ? lang === "en"
                      ? "This question has no student attempts and will be permanently removed from the database."
                      : "Cette question n'a aucune tentative étudiante et sera définitivement supprimée de la base."
                    : lang === "en"
                      ? "The question will be set to rejected and immediately hidden from students."
                      : "La question passera au statut refusé et sera immédiatement masquée aux étudiants."
                }
                confirmLabel={
                  confirmTarget?.mode === "delete"
                    ? lang === "en"
                      ? "Delete"
                      : "Supprimer"
                    : lang === "en"
                      ? "Unapprove"
                      : "Désapprouver"
                }
                cancelLabel={t("common.cancel")}
                tone="danger"
                isConfirming={confirmWorking}
                confirmError={confirmErr}
                onConfirm={() => void handleConfirmApprovedAction()}
                onCancel={() => {
                  setConfirmTarget(null);
                  setConfirmErr(null);
                }}
              />
            </section>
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
        </>
      )}
    </PageShell>
  );
}
