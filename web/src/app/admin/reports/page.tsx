"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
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
  Select,
  useToast,
} from "@/components";

interface ReportItem {
  id: string;
  targetType: string;
  targetId: string;
  targetUserId: string | null;
  reason: string;
  severity: string;
  status: string;
  createdAt: string;
  resolvedAt: string | null;
  reporter: { id: string; fullName: string | null; email: string | null };
  snippet?: string;
}

interface QueueCounts {
  open: number;
  resolved: number;
  dismissed: number;
  highSeverityOpen: number;
}

interface QueueResponse {
  items: ReportItem[];
  pagination: { page: number; limit: number; total: number };
  counts?: QueueCounts;
}

interface PickerUser {
  id: string;
  fullName: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  status: string;
}

interface AdminUsersLookupResponse {
  users: PickerUser[];
}

function canModerate(roles: string[] | undefined): boolean {
  if (!roles) return false;
  return roles.includes("moderator") || roles.includes("admin") || roles.includes("super_admin");
}

const REPORT_SEVERITIES = ["critical", "high", "normal", "low"] as const;
type ReportTab = "open" | "resolved" | "dismissed";
type ReportSeverity = (typeof REPORT_SEVERITIES)[number];

const QUEUE_PAGE_SIZE = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatDateTime(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleString(localeFor(lang), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function getInitials(name: string | null, email: string | null): string {
  const source = (name ?? "").trim();
  if (source) {
    const parts = source.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return source.slice(0, 2).toUpperCase();
  }
  const mail = (email ?? "").trim();
  if (mail) return mail.slice(0, 2).toUpperCase();
  return "HM";
}

function severityAccentBorder(severity: string): string {
  if (severity === "critical" || severity === "high") {
    return "border-l-4 border-l-danger";
  }
  if (severity === "normal") {
    return "border-l-4 border-l-warning";
  }
  return "border-l-4 border-l-border-strong";
}

function severityBadgeClass(severity: string): string {
  if (severity === "critical" || severity === "high") {
    return "border-danger/40 bg-danger/15 text-danger";
  }
  if (severity === "normal") {
    return "border-warning/40 bg-warning/15 text-warning";
  }
  return "border-border bg-surface-2 text-text-secondary";
}

function statusBadgeClass(status: string): string {
  if (status === "active") return "border-success/40 bg-success/15 text-success";
  if (status === "suspended") return "border-warning/40 bg-warning/15 text-warning";
  return "border-danger/40 bg-danger/15 text-danger";
}

function AdminReportsPageContent() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();
  const toast = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();

  const canFetch = isHydrated && !!user;
  const allowed = canModerate(user?.roles);

  const [statusTab, setStatusTab] = useState<ReportTab>("open");
  const [severityFilter, setSeverityFilter] = useState<"" | ReportSeverity>("");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const queueQuery = new URLSearchParams({
    status: statusTab,
    page: String(page),
    limit: String(QUEUE_PAGE_SIZE),
  });
  if (severityFilter) queueQuery.set("severity", severityFilter);
  if (debouncedSearch) queueQuery.set("search", debouncedSearch);

  const { data, error, isLoading, refetch } = useApiResource<QueueResponse>(
    allowed && canFetch ? `/moderation/queue?${queueQuery.toString()}` : null
  );

  // Auto-invalidate and refetch when opening the page or switching filters so
  // Ouverts(0) never displays stale cached data until clicking Actualiser.
  useEffect(() => {
    if (!allowed || !canFetch) return;
    invalidateApiResourceCache("/moderation/queue");
    refetch();
  }, [allowed, canFetch, statusTab, severityFilter, debouncedSearch, page, refetch]);
  const items = useMemo(() => data?.items ?? [], [data]);
  const counts = data?.counts;
  const totalPages = data
    ? Math.max(1, Math.ceil(data.pagination.total / data.pagination.limit))
    : 1;

  // Resolve / Dismiss dialog state
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolution, setResolution] = useState<"resolved" | "dismissed">("resolved");
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Smart User Restriction picker state (useSearchParams deep-link safe)
  const restrictSectionRef = useRef<HTMLDivElement | null>(null);
  const scrolledDeepLinkRef = useRef<string | null>(null);

  const rawUrlRestrictId = searchParams.get("restrictUserId")?.trim() ?? "";
  const urlRestrictUserId = UUID_RE.test(rawUrlRestrictId) ? rawUrlRestrictId : "";
  const [manualRestrictUserId, setManualRestrictUserId] = useState<string | null>(null);
  const [pickedTarget, setPickedTarget] = useState<PickerUser | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [debouncedPickerQuery, setDebouncedPickerQuery] = useState("");
  const [restrictDays, setRestrictDays] = useState<string>("7");
  const [restrictReason, setRestrictReason] = useState("");
  const [confirmRestrict, setConfirmRestrict] = useState(false);

  const effectiveRestrictUserId =
    manualRestrictUserId !== null ? manualRestrictUserId : urlRestrictUserId;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedPickerQuery(pickerQuery.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [pickerQuery]);

  const needsUserLookup = Boolean(
    allowed &&
      canFetch &&
      effectiveRestrictUserId &&
      pickedTarget?.id !== effectiveRestrictUserId
  );

  const pickerLookupRes = useApiResource<AdminUsersLookupResponse>(
    needsUserLookup
      ? `/admin/users?userId=${encodeURIComponent(effectiveRestrictUserId)}&limit=1`
      : null
  );

  const selectedTarget = useMemo<PickerUser | null>(() => {
    if (!effectiveRestrictUserId) return null;
    if (pickedTarget && pickedTarget.id === effectiveRestrictUserId) return pickedTarget;
    return pickerLookupRes.data?.users?.[0] ?? null;
  }, [effectiveRestrictUserId, pickedTarget, pickerLookupRes.data]);

  // Smoothly scroll Restrict panel into view when arriving via ?restrictUserId=
  useEffect(() => {
    if (!urlRestrictUserId || manualRestrictUserId !== null) return;
    if (
      selectedTarget &&
      selectedTarget.id === urlRestrictUserId &&
      scrolledDeepLinkRef.current !== urlRestrictUserId
    ) {
      scrolledDeepLinkRef.current = urlRestrictUserId;
      restrictSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [urlRestrictUserId, manualRestrictUserId, selectedTarget]);

  const pickerSearchRes = useApiResource<AdminUsersLookupResponse>(
    allowed && canFetch && debouncedPickerQuery.length >= 2
      ? `/admin/users?search=${encodeURIComponent(debouncedPickerQuery)}&limit=10`
      : null
  );
  const pickerResults = useMemo(() => pickerSearchRes.data?.users ?? [], [pickerSearchRes.data]);

  function severityLabel(severity: string): string {
    if (severity === "critical") return t("admin.reportsSeverityCritical");
    if (severity === "high") return t("admin.reportsSeverityHigh");
    if (severity === "normal") return t("admin.reportsSeverityNormal");
    if (severity === "low") return t("admin.reportsSeverityLow");
    return severity;
  }

  function userStatusLabel(status: string): string {
    if (status === "active") return t("adminUsers.statusActive");
    if (status === "suspended") return t("adminUsers.statusSuspended");
    if (status === "deleted") return t("adminUsers.statusDeleted");
    return status;
  }

  function clearSelectedTarget() {
    setManualRestrictUserId("");
    setPickedTarget(null);
    setActionError(null);
    if (urlRestrictUserId) {
      router.replace("/admin/reports");
    }
  }

  function prefillRestrictUser(targetUserId: string) {
    setManualRestrictUserId(targetUserId);
    setPickedTarget(null);
    setActionError(null);
    restrictSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function handleResolve() {
    if (!resolvingId) return;
    setActionError(null);
    setWorking(true);
    try {
      await apiFetch(`/moderation/reports/${resolvingId}/resolve`, {
        method: "POST",
        body: JSON.stringify({ resolution }),
      });
      setResolvingId(null);
      toast.success({
        title:
          resolution === "resolved"
            ? t("admin.reportsResolveSuccess")
            : t("admin.reportsDismissSuccess"),
      });
      invalidateApiResourceCache("/moderation/reports");
      invalidateApiResourceCache("/moderation/queue");
      void refetch();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setWorking(false);
    }
  }

  async function handleRestrict() {
    const targetId = selectedTarget?.id ?? effectiveRestrictUserId;
    if (!targetId) return;
    setActionError(null);
    setWorking(true);
    try {
      const days = restrictDays.trim() === "" ? null : Number(restrictDays);
      await apiFetch(`/moderation/users/${targetId}/restrict`, {
        method: "POST",
        body: JSON.stringify({
          reason: restrictReason.trim(),
          ...(days !== null && Number.isInteger(days) && days >= 1 ? { durationDays: days } : {}),
        }),
      });
      setConfirmRestrict(false);
      setRestrictReason("");
      setManualRestrictUserId("");
      setPickedTarget(null);
      if (urlRestrictUserId) {
        router.replace("/admin/reports");
      }
      invalidateApiResourceCache("/moderation/reports");
      invalidateApiResourceCache("/moderation/queue");
      toast.success({ title: t("admin.reportsRestrictSuccess") });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("auth.genericError");
      setActionError(msg);
      toast.error({ title: t("admin.reportsRestrict"), description: msg });
    } finally {
      setWorking(false);
    }
  }

  const tabs: Array<{ key: ReportTab; label: string; count?: number; highAlert?: number }> = [
    {
      key: "open",
      label: t("admin.reportsTabOpen"),
      count: counts?.open,
      highAlert: counts?.highSeverityOpen,
    },
    { key: "resolved", label: t("admin.reportsTabResolved"), count: counts?.resolved },
    { key: "dismissed", label: t("admin.reportsTabDismissed"), count: counts?.dismissed },
  ];

  const durationPresets: Array<{ value: string; label: string }> = [
    { value: "1", label: t("admin.reportsPreset1d") },
    { value: "3", label: t("admin.reportsPreset3d") },
    { value: "7", label: t("admin.reportsPreset7d") },
    { value: "30", label: t("admin.reportsPreset30d") },
    { value: "", label: t("admin.reportsPresetIndefinite") },
  ];

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      loadingLabel={t("common.loading")}
    >
      {!allowed ? (
        <div className="mt-section-gap">
          <EmptyState
            title={t("admin.denied")}
            description={t("admin.deniedDesc")}
            action={{ label: t("classement.backToDashboard"), href: "/dashboard" }}
          />
        </div>
      ) : (
        <div className="space-y-section-gap">
          {/* Hero Header Card + Segmented Status Tabs */}
          <Card className="rounded-2xl border-border bg-gradient-to-br from-surface-1 via-surface-1 to-success/[0.06] space-y-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-success/30 bg-success/15 text-success">
                  <svg
                    viewBox="0 0 24 24"
                    className="h-6 w-6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    aria-hidden
                  >
                    <path
                      d="M5 4v16M5 5h10.5l-1.8 4 1.8 4H5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="font-display text-h2 font-bold text-text-primary">
                      {t("admin.reportsStudioTitle")}
                    </h1>
                    {counts && counts.highSeverityOpen > 0 ? (
                      <span className="rounded-pill border border-danger/40 bg-danger/15 px-2.5 py-0.5 text-caption font-semibold text-danger tabular-nums">
                        {t("admin.reportsHighAlertBadge", {
                          count: String(counts.highSeverityOpen),
                        })}
                      </span>
                    ) : null}
                  </div>
                  <p className="max-w-2xl text-meta text-text-secondary">
                    {t("admin.reportsSubtitle")}
                  </p>
                </div>
              </div>

              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isLoading}
                onClick={() => void refetch()}
                className="shrink-0"
              >
                {t("adminUsers.refresh")}
              </Button>
            </div>

            {/* Segmented Status Tabs + Severity Filter */}
            <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
              <div
                role="tablist"
                aria-label={t("admin.reportsQueue")}
                className="flex max-w-full items-center gap-1.5 overflow-x-auto rounded-pill border border-border bg-surface-2/60 p-1"
              >
                {tabs.map((tab) => {
                  const active = statusTab === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        setStatusTab(tab.key);
                        setPage(1);
                      }}
                      className={cx(
                        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill px-3.5 py-1.5 text-caption font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                        active
                          ? "bg-success/15 text-success shadow-sm ring-1 ring-success/40"
                          : "text-text-secondary hover:text-text-primary"
                      )}
                    >
                      <span>{tab.label}</span>
                      {typeof tab.count === "number" ? (
                        <span className="tabular-nums opacity-75">({tab.count})</span>
                      ) : null}
                      {tab.highAlert && tab.highAlert > 0 ? (
                        <span className="rounded-pill bg-danger px-1.5 py-0.5 text-[11px] font-bold text-white tabular-nums">
                          {tab.highAlert}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-end">
                <div className="w-full sm:w-56">
                  <Input
                    id="admin-reports-search"
                    label={lang === "en" ? "Search" : "Rechercher"}
                    type="search"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder={
                      lang === "en"
                        ? "Reason, reporter, type…"
                        : "Motif, auteur, type…"
                    }
                  />
                </div>
                <div className="w-full sm:w-44">
                  <Select
                    id="admin-reports-severity"
                    label={t("admin.reportsFilterSeverity")}
                    value={severityFilter}
                    onChange={(e) => {
                      setSeverityFilter(e.target.value as "" | ReportSeverity);
                      setPage(1);
                    }}
                  >
                    <option value="">{t("admin.reportsSeverityAll")}</option>
                    {REPORT_SEVERITIES.map((s) => (
                      <option key={s} value={s}>
                        {severityLabel(s)}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
            </div>
          </Card>

          {/* 2-Column Workspace: 7 cols Report Feed + 5 cols Sticky Restrict Panel */}
          <div className="grid grid-cols-1 gap-section-gap lg:grid-cols-12 lg:items-start">
            {/* Left (7 cols): Severity-Accented Report Feed */}
            <section aria-label={t("admin.reportsQueue")} className="space-y-3 lg:col-span-7">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-h3 font-semibold text-text-primary">
                  {t("admin.reportsQueue")}
                </h2>
                {data ? (
                  <span className="text-caption text-text-tertiary tabular-nums">
                    {items.length} / {data.pagination.total}
                  </span>
                ) : null}
              </div>

              {isLoading ? (
                <div className="space-y-3" aria-busy="true">
                  <LoadingSkeleton className="h-40 w-full rounded-2xl" />
                  <LoadingSkeleton className="h-40 w-full rounded-2xl" />
                </div>
              ) : error ? (
                <ErrorState message={error} onRetry={() => void refetch()} />
              ) : items.length === 0 ? (
                <Card className="rounded-2xl py-10 text-center">
                  <p className="text-meta text-text-secondary">
                    {statusTab === "dismissed"
                      ? lang === "en"
                        ? "No rejected reports."
                        : "Aucun signalement rejeté."
                      : statusTab === "resolved"
                        ? lang === "en"
                          ? "No resolved reports."
                          : "Aucun signalement résolu."
                        : t("admin.reportsEmpty")}
                  </p>
                </Card>
              ) : (
                <ul className="space-y-3">
                  {items.map((item) => {
                    const reporterName = item.reporter.fullName || item.reporter.email || "—";
                    return (
                      <Card
                        as="li"
                        key={item.id}
                        className={cx(
                          "rounded-2xl space-y-3.5 transition hover:border-border-strong",
                          severityAccentBorder(item.severity)
                        )}
                      >
                        {/* Top metadata row */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={cx(
                                "rounded-pill border px-2.5 py-0.5 text-caption font-semibold",
                                severityBadgeClass(item.severity)
                              )}
                            >
                              {severityLabel(item.severity)}
                            </span>
                            <span className="rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-secondary">
                              {item.targetType}
                            </span>
                          </div>
                          <span className="text-caption text-text-tertiary tabular-nums">
                            {formatDateTime(item.createdAt, lang)}
                          </span>
                        </div>

                        {/* Reason */}
                        <p className="text-body font-semibold text-text-primary">{item.reason}</p>

                        {/* Quoted snippet */}
                        {item.snippet ? (
                          <blockquote className="rounded-panel border border-border bg-surface-2/60 px-3.5 py-2.5 text-meta italic text-text-secondary">
                            “{item.snippet}”
                          </blockquote>
                        ) : null}

                        {/* Reporter identity + resolvedAt */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <div
                              aria-hidden
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[11px] font-bold text-text-secondary ring-1 ring-border"
                            >
                              {getInitials(item.reporter.fullName, item.reporter.email)}
                            </div>
                            <div className="min-w-0 text-caption">
                              <span className="font-medium text-text-primary">{reporterName}</span>
                              {item.reporter.fullName && item.reporter.email ? (
                                <span className="ml-1.5 text-text-tertiary">
                                  {item.reporter.email}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          {item.resolvedAt ? (
                            <span className="text-caption text-text-tertiary tabular-nums">
                              {t("admin.reportsResolvedAtLabel")}{" "}
                              {formatDateTime(item.resolvedAt, lang)}
                            </span>
                          ) : null}
                        </div>

                        {/* Actions footer */}
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                          <div className="flex flex-wrap items-center gap-2">
                            {item.status === "open" ? (
                              <>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="primary"
                                  onClick={() => {
                                    setResolvingId(item.id);
                                    setResolution("resolved");
                                    setActionError(null);
                                  }}
                                >
                                  {t("admin.reportsActionResolve")}
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setResolvingId(item.id);
                                    setResolution("dismissed");
                                    setActionError(null);
                                  }}
                                >
                                  {t("admin.reportsActionDismiss")}
                                </Button>
                              </>
                            ) : null}
                            {item.targetUserId ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => prefillRestrictUser(item.targetUserId!)}
                                className="border-danger/40 text-danger hover:bg-danger/10"
                              >
                                {t("admin.reportsRestrictGo")}
                              </Button>
                            ) : null}
                          </div>

                          {item.targetUserId ? (
                            <Link
                              href={`/admin/users?userId=${encodeURIComponent(item.targetUserId)}`}
                              className="text-caption font-semibold text-text-secondary transition hover:text-text-primary"
                            >
                              {t("admin.rolesProfileLink")}
                            </Link>
                          ) : null}
                        </div>
                      </Card>
                    );
                  })}
                </ul>
              )}

              {data && totalPages > 1 ? (
                <PaginationControls
                  idPrefix="admin-reports"
                  page={page}
                  totalPages={totalPages}
                  disabled={isLoading}
                  onPageChange={setPage}
                />
              ) : null}
            </section>

            {/* Right (5 cols): Sticky Restrict User Panel */}
            <div ref={restrictSectionRef} className="lg:sticky lg:top-6 lg:col-span-5">
              <Card
                as="section"
                aria-label={t("admin.reportsRestrict")}
                className="rounded-2xl space-y-4"
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control border border-danger/30 bg-danger/15 text-danger">
                    <svg
                      viewBox="0 0 20 20"
                      className="h-5 w-5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      aria-hidden
                    >
                      <circle cx="10" cy="10" r="7" />
                      <path d="m5.5 5.5 9 9" strokeLinecap="round" />
                    </svg>
                  </div>
                  <div className="min-w-0">
                    <h2 className="font-display text-h3 font-semibold text-text-primary">
                      {t("admin.reportsRestrict")}
                    </h2>
                    <p className="mt-0.5 text-caption text-text-tertiary">
                      {t("admin.reportsRestrictNote")}
                    </p>
                  </div>
                </div>

                {/* Selected User Card OR Spotlight Search */}
                {pickerLookupRes.isLoading && !selectedTarget ? (
                  <LoadingSkeleton className="h-16 w-full rounded-control" />
                ) : selectedTarget ? (
                  <div className="flex items-center justify-between gap-3 rounded-control border border-success/40 bg-success/[0.08] p-3.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        aria-hidden
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-danger/25 to-warning/20 text-caption font-bold text-danger ring-1 ring-danger/35"
                      >
                        {getInitials(
                          selectedTarget.fullName || selectedTarget.name,
                          selectedTarget.email
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate text-meta font-semibold text-text-primary">
                            {selectedTarget.fullName ||
                              selectedTarget.name ||
                              t("adminUsers.noName")}
                          </p>
                          <span
                            className={cx(
                              "rounded-pill border px-2 py-0.5 text-[11px] font-medium",
                              statusBadgeClass(selectedTarget.status)
                            )}
                          >
                            {userStatusLabel(selectedTarget.status)}
                          </span>
                        </div>
                        <p className="truncate text-caption text-text-secondary">
                          {selectedTarget.email ?? selectedTarget.phone ?? selectedTarget.id}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={clearSelectedTarget}
                      className="shrink-0 rounded-pill border border-border bg-surface-1 px-2.5 py-1 text-caption font-medium text-text-secondary transition hover:border-border-strong hover:text-text-primary"
                    >
                      {t("admin.reportsChangeUser")}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="relative">
                      <svg
                        viewBox="0 0 20 20"
                        className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        aria-hidden
                      >
                        <circle cx="9" cy="9" r="5.5" />
                        <path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" />
                      </svg>
                      <input
                        id="admin-restrict-search"
                        type="search"
                        value={pickerQuery}
                        onChange={(e) => setPickerQuery(e.target.value)}
                        placeholder={t("adminUsers.searchPh")}
                        aria-label={t("admin.reportsPickUser")}
                        className="w-full rounded-control border border-border bg-surface-1 py-2.5 pl-10 pr-3.5 text-base text-text-primary placeholder:text-text-tertiary transition focus:border-success focus:outline-none focus:ring-2 focus:ring-success/20 sm:text-body"
                      />
                    </div>

                    {pickerSearchRes.isLoading ? (
                      <LoadingSkeleton className="h-14 w-full rounded-control" />
                    ) : pickerResults.length > 0 ? (
                      <ul className="max-h-56 space-y-1.5 overflow-y-auto">
                        {pickerResults.map((u) => {
                          const displayName = u.fullName || u.name || t("adminUsers.noName");
                          return (
                            <li key={u.id}>
                              <button
                                type="button"
                                onClick={() => {
                                  setPickedTarget(u);
                                  setManualRestrictUserId(u.id);
                                  setPickerQuery("");
                                }}
                                className="flex w-full items-center justify-between gap-2.5 rounded-control border border-border bg-surface-1 p-2.5 text-left transition hover:border-border-strong hover:bg-surface-2/70"
                              >
                                <div className="flex min-w-0 items-center gap-2.5">
                                  <div
                                    aria-hidden
                                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[11px] font-bold text-text-secondary ring-1 ring-border"
                                  >
                                    {getInitials(displayName, u.email)}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="truncate text-meta font-medium text-text-primary">
                                      {displayName}
                                    </p>
                                    <p className="truncate text-caption text-text-tertiary">
                                      {[u.email, u.phone].filter(Boolean).join(" · ") || u.id}
                                    </p>
                                  </div>
                                </div>
                                <span
                                  className={cx(
                                    "shrink-0 rounded-pill border px-2 py-0.5 text-[11px] font-medium",
                                    statusBadgeClass(u.status)
                                  )}
                                >
                                  {userStatusLabel(u.status)}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </div>
                )}

                {/* Visual Duration Preset Pills */}
                <div className="space-y-2">
                  <p className="text-caption font-semibold text-text-secondary">
                    {t("admin.reportsDuration")}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {durationPresets.map((preset) => {
                      const active = restrictDays === preset.value;
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => setRestrictDays(preset.value)}
                          className={cx(
                            "rounded-pill border px-3 py-1.5 text-caption font-semibold transition",
                            active
                              ? "border-success/50 bg-success/15 text-success"
                              : "border-border bg-surface-2 text-text-secondary hover:border-border-strong hover:text-text-primary"
                          )}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                  <Input
                    id="admin-restrict-days"
                    label={t("admin.reportsCustomDays")}
                    hint={t("admin.reportsDurationHint")}
                    type="number"
                    min={1}
                    value={restrictDays}
                    onChange={(e) => setRestrictDays(e.target.value)}
                  />
                </div>

                <Input
                  id="admin-restrict-reason"
                  label={t("admin.reportsReason")}
                  value={restrictReason}
                  className="text-base sm:text-body"
                  onChange={(e) => setRestrictReason(e.target.value)}
                />

                <p className="rounded-control border border-danger/25 bg-danger/[0.06] px-3 py-2 text-caption text-danger">
                  {t("admin.reportsRestrictWarning")}
                </p>

                <button
                  type="button"
                  onClick={() => {
                    setActionError(null);
                    setConfirmRestrict(true);
                  }}
                  disabled={working || !effectiveRestrictUserId || !restrictReason.trim()}
                  className="inline-flex min-h-touch-target w-full items-center justify-center rounded-pill bg-danger px-4 py-2.5 text-body font-semibold text-white transition hover:brightness-110 active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50"
                >
                  {t("admin.reportsRestrictAccountBtn")}
                </button>

                {actionError ? <ErrorState message={actionError} /> : null}
              </Card>
            </div>
          </div>

          {/* Resolve / Dismiss Dialog */}
          <ConfirmDialog
            open={resolvingId !== null}
            title={t("admin.reportsResolve")}
            description={t("admin.reportsResolveConfirm")}
            confirmLabel={t("admin.reportsResolveGo")}
            cancelLabel={t("common.cancel")}
            isConfirming={working}
            confirmError={actionError}
            onConfirm={() => void handleResolve()}
            onCancel={() => {
              setResolvingId(null);
              setActionError(null);
            }}
          >
            <Select
              id="admin-resolve-resolution"
              label={t("admin.reportsResolution")}
              value={resolution}
              onChange={(e) => setResolution(e.target.value as "resolved" | "dismissed")}
            >
              <option value="resolved">{t("admin.reportsResolved")}</option>
              <option value="dismissed">{t("admin.reportsDismissed")}</option>
            </Select>
          </ConfirmDialog>

          {/* Confirm Restriction Dialog */}
          <ConfirmDialog
            open={confirmRestrict}
            title={t("admin.reportsRestrict")}
            description={t("admin.reportsRestrictConfirm", {
              days: restrictDays.trim() || "∞",
            })}
            confirmLabel={t("admin.reportsRestrictAccountBtn")}
            cancelLabel={t("common.cancel")}
            tone="danger"
            isConfirming={working}
            confirmError={actionError}
            onConfirm={() => void handleRestrict()}
            onCancel={() => {
              setConfirmRestrict(false);
              setActionError(null);
            }}
          />
        </div>
      )}
    </PageShell>
  );
}

export default function AdminReportsPage() {
  return (
    <Suspense fallback={null}>
      <AdminReportsPageContent />
    </Suspense>
  );
}
