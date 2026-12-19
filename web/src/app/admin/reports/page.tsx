"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { useApiResource } from "@/lib/useApiResource";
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

function severityBadgeClass(severity: string): string {
  if (severity === "critical" || severity === "high") {
    return "border-danger/40 bg-danger/15 text-danger";
  }
  if (severity === "normal") {
    return "border-warning/40 bg-warning/10 text-warning";
  }
  return "border-border bg-surface-2 text-text-secondary";
}

function statusBadgeClass(status: string): string {
  if (status === "active") return "border-success/40 bg-success/10 text-success";
  if (status === "suspended") return "border-warning/40 bg-warning/10 text-warning";
  return "border-danger/40 bg-danger/10 text-danger";
}

function readUuidQueryParam(name: string): string | null {
  if (typeof window === "undefined") return null;
  const val = new URLSearchParams(window.location.search).get(name)?.trim() ?? "";
  return UUID_RE.test(val) ? val : null;
}

export default function AdminReportsPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();
  const toast = useToast();

  const canFetch = isHydrated && !!user;
  const allowed = canModerate(user?.roles);

  const [statusTab, setStatusTab] = useState<ReportTab>("open");
  const [severityFilter, setSeverityFilter] = useState<"" | ReportSeverity>("");
  const [page, setPage] = useState(1);

  const queueQuery = new URLSearchParams({
    status: statusTab,
    page: String(page),
    limit: String(QUEUE_PAGE_SIZE),
  });
  if (severityFilter) queueQuery.set("severity", severityFilter);

  const { data, error, isLoading, refetch } = useApiResource<QueueResponse>(
    allowed && canFetch ? `/moderation/queue?${queueQuery.toString()}` : null
  );
  const items = useMemo(() => data?.items ?? [], [data]);
  const counts = data?.counts;
  const totalPages = data
    ? Math.max(1, Math.ceil(data.pagination.total / data.pagination.limit))
    : 1;

  // Resolve report state
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolution, setResolution] = useState<"resolved" | "dismissed">("resolved");
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Smart User Restriction picker state
  const restrictSectionRef = useRef<HTMLDivElement | null>(null);
  const [restrictDeepLinkId, setRestrictDeepLinkId] = useState<string | null>(() =>
    readUuidQueryParam("restrictUserId")
  );
  const [pickedTarget, setPickedTarget] = useState<PickerUser | null>(null);
  const [suspendedTargetId, setSuspendedTargetId] = useState<string | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [debouncedPickerQuery, setDebouncedPickerQuery] = useState("");
  const [restrictDays, setRestrictDays] = useState<string>("7");
  const [restrictReason, setRestrictReason] = useState("");
  const [confirmRestrict, setConfirmRestrict] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedPickerQuery(pickerQuery.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [pickerQuery]);

  const pickerLookupRes = useApiResource<AdminUsersLookupResponse>(
    allowed && canFetch && restrictDeepLinkId
      ? `/admin/users?userId=${encodeURIComponent(restrictDeepLinkId)}&limit=1`
      : null
  );

  const selectedTarget = useMemo<PickerUser | null>(() => {
    const base = pickedTarget ?? pickerLookupRes.data?.users?.[0] ?? null;
    if (!base) return null;
    if (suspendedTargetId === base.id) {
      return { ...base, status: "suspended" };
    }
    return base;
  }, [pickedTarget, pickerLookupRes.data, suspendedTargetId]);

  const pickerSearchRes = useApiResource<AdminUsersLookupResponse>(
    allowed && canFetch && debouncedPickerQuery.length >= 2
      ? `/admin/users?search=${encodeURIComponent(debouncedPickerQuery)}&limit=8`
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

  function prefillRestrictUser(targetUserId: string) {
    setRestrictDeepLinkId(targetUserId);
    setPickedTarget(null);
    setSuspendedTargetId(null);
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
      void refetch();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setWorking(false);
    }
  }

  async function handleRestrict() {
    const targetId = selectedTarget?.id ?? restrictDeepLinkId;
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
      setSuspendedTargetId(targetId);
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

  const activeTargetId = selectedTarget?.id ?? restrictDeepLinkId ?? "";

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      title={t("admin.reports")}
      description={t("admin.reportsSubtitle")}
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
        <div className="mt-section-gap space-y-section-gap">
          {/* Status Tabs & Severity Filter */}
          <Card as="section" aria-label={t("admin.reportsQueue")} className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                {tabs.map((tab) => {
                  const active = statusTab === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => {
                        setStatusTab(tab.key);
                        setPage(1);
                      }}
                      className={cx(
                        "inline-flex items-center gap-2 rounded-pill border px-3.5 py-1.5 text-meta font-medium transition",
                        active
                          ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                          : "border-border bg-surface-2 text-text-secondary hover:border-border-strong hover:text-text-primary"
                      )}
                    >
                      <span>{tab.label}</span>
                      {typeof tab.count === "number" ? (
                        <span className="tabular-nums text-caption opacity-80">({tab.count})</span>
                      ) : null}
                      {tab.highAlert && tab.highAlert > 0 ? (
                        <span className="rounded-pill bg-danger px-1.5 py-0.5 text-[11px] font-semibold text-background tabular-nums">
                          {tab.highAlert} !
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-end gap-2">
                <div className="w-44">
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
                <Button
                  type="button"
                  variant="outline"
                  disabled={isLoading}
                  onClick={() => void refetch()}
                >
                  {t("adminUsers.refresh")}
                </Button>
              </div>
            </div>
          </Card>

          {/* Main 2-column layout: Queue (left/wide) + Smart User Restriction (right) */}
          <div className="grid gap-section-gap lg:grid-cols-12 lg:items-start">
            {/* Moderation Queue */}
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

              {isLoading && !data ? (
                <LoadingSkeleton className="h-48 w-full rounded-card" />
              ) : error ? (
                <ErrorState message={error} onRetry={() => void refetch()} />
              ) : items.length === 0 ? (
                <Card>
                  <p className="text-meta text-text-secondary">{t("admin.reportsEmpty")}</p>
                </Card>
              ) : (
                <ul className="space-y-3">
                  {items.map((item) => (
                    <Card as="li" key={item.id} className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={cx(
                              "rounded-pill border px-2 py-0.5 text-caption font-semibold",
                              severityBadgeClass(item.severity)
                            )}
                          >
                            {severityLabel(item.severity)}
                          </span>
                          <span className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-caption font-medium text-text-secondary">
                            {item.targetType}
                          </span>
                        </div>
                        <span className="text-caption text-text-tertiary tabular-nums">
                          {formatDateTime(item.createdAt, lang)}
                        </span>
                      </div>

                      <p className="text-body font-medium text-text-primary">{item.reason}</p>

                      {item.snippet ? (
                        <p className="rounded-control border-l-2 border-accent-primary/50 bg-surface-2/60 px-3 py-2 text-meta text-text-secondary">
                          {item.snippet}
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-text-tertiary">
                        <span>
                          {t("admin.reportsReporterLabel")}{" "}
                          <span className="text-text-secondary">
                            {item.reporter.fullName || item.reporter.email || "—"}
                            {item.reporter.fullName && item.reporter.email
                              ? ` (${item.reporter.email})`
                              : ""}
                          </span>
                        </span>
                        {item.resolvedAt ? (
                          <span className="tabular-nums">
                            {t("admin.reportsResolvedAtLabel")}{" "}
                            {formatDateTime(item.resolvedAt, lang)}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                        {item.status === "open" ? (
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
                            {t("admin.reportsResolve")}
                          </Button>
                        ) : null}
                        {item.targetUserId ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => prefillRestrictUser(item.targetUserId!)}
                              className="border-danger/40 text-danger hover:bg-danger/10"
                            >
                              {t("admin.reportsRestrictTargetUser")}
                            </Button>
                            <Link
                              href="/admin/users"
                              className="text-caption font-semibold text-accent-soft underline underline-offset-2 hover:text-accent-primary"
                            >
                              {t("admin.rolesViewInUsers")}
                            </Link>
                          </>
                        ) : null}
                      </div>
                    </Card>
                  ))}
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

            {/* Smart User Restriction Card */}
            <div ref={restrictSectionRef} className="lg:col-span-5">
              <Card
                as="section"
                aria-label={t("admin.reportsRestrict")}
                className="space-y-4"
              >
              <div>
                <h2 className="font-display text-h3 font-semibold text-text-primary">
                  {t("admin.reportsRestrict")}
                </h2>
                <p className="mt-0.5 text-caption text-text-tertiary">
                  {t("admin.reportsRestrictNote")}
                </p>
              </div>

              {/* Live debounced user search */}
              <div className="space-y-2">
                <Input
                  id="admin-restrict-search"
                  label={t("admin.reportsPickUser")}
                  placeholder={t("adminUsers.searchPh")}
                  value={pickerQuery}
                  className="text-base sm:text-body"
                  onChange={(e) => setPickerQuery(e.target.value)}
                />

                {pickerSearchRes.isLoading ? (
                  <LoadingSkeleton className="h-14 w-full rounded-control" />
                ) : pickerResults.length > 0 ? (
                  <ul className="max-h-56 space-y-1.5 overflow-y-auto">
                    {pickerResults.map((u) => {
                      const displayName = u.fullName || u.name || t("adminUsers.noName");
                      const isPicked = activeTargetId === u.id;
                      return (
                        <li key={u.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setPickedTarget(u);
                              setRestrictDeepLinkId(u.id);
                              setSuspendedTargetId(null);
                              setPickerQuery("");
                            }}
                            className={cx(
                              "flex w-full items-center justify-between gap-2 rounded-control border px-3 py-2 text-left transition",
                              isPicked
                                ? "border-accent-primary bg-accent-primary/10"
                                : "border-border bg-surface-1 hover:bg-surface-2"
                            )}
                          >
                            <div className="min-w-0">
                              <p className="truncate text-meta font-medium text-text-primary">
                                {displayName}
                              </p>
                              <p className="truncate text-caption text-text-tertiary">
                                {[u.email, u.phone].filter(Boolean).join(" · ") || u.id}
                              </p>
                            </div>
                            <span
                              className={cx(
                                "shrink-0 rounded-pill border px-2 py-0.5 text-caption font-medium",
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

              {/* Selected target summary */}
              {pickerLookupRes.isLoading && !selectedTarget ? (
                <LoadingSkeleton className="h-14 w-full rounded-control" />
              ) : selectedTarget ? (
                <div className="flex items-center justify-between gap-2 rounded-control border border-accent-primary/40 bg-accent-primary/5 p-3">
                  <div className="min-w-0">
                    <p className="truncate text-meta font-semibold text-text-primary">
                      {selectedTarget.fullName || selectedTarget.name || t("adminUsers.noName")}
                    </p>
                    <p className="truncate text-caption text-text-secondary">
                      {selectedTarget.email ?? selectedTarget.phone ?? selectedTarget.id}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={cx(
                        "rounded-pill border px-2 py-0.5 text-caption font-medium",
                        statusBadgeClass(selectedTarget.status)
                      )}
                    >
                      {userStatusLabel(selectedTarget.status)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPickedTarget(null);
                        setRestrictDeepLinkId(null);
                        setSuspendedTargetId(null);
                      }}
                      aria-label={t("common.cancel")}
                      className="rounded-pill px-1.5 text-meta text-text-tertiary hover:bg-surface-3 hover:text-text-primary"
                    >
                      ×
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Duration preset pills + custom days */}
              <div className="space-y-2">
                <p className="text-caption font-medium text-text-secondary">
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
                          "rounded-pill border px-3 py-1 text-caption font-medium transition",
                          active
                            ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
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

              <Button
                type="button"
                variant="outline"
                width="full"
                onClick={() => {
                  setActionError(null);
                  setConfirmRestrict(true);
                }}
                disabled={working || !activeTargetId || !restrictReason.trim()}
                className="border-danger/40 text-danger hover:bg-danger/10"
              >
                {t("admin.reportsRestrictGo")}
              </Button>

              {actionError ? <ErrorState message={actionError} /> : null}
              </Card>
            </div>
          </div>

          {/* Resolve / Dismiss Dialog (no misleading note input since backend does not store one) */}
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
            confirmLabel={t("admin.reportsRestrictGo")}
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
