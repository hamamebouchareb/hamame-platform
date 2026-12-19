"use client";

import { useEffect, useState } from "react";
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
  useToast,
} from "@/components";

interface AdminUserRow {
  id: string;
  name: string | null;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  suspendedUntil: string | null;
  qcmBlockedAt: string | null;
  qcmBlockedReason: string | null;
  role: string;
  roles: string[];
  plan: string | null;
  facultyName: string | null;
  yearLabel: string | null;
  emailVerifiedAt: string | null;
  lastActiveAt: string | null;
  createdAt: string;
  sessionsLast24h: number;
  openedQuestions24h: number;
  answeredQuestions24h: number;
  isSuspicious: boolean;
}

interface AdminUsersSummary {
  totalActive: number;
  verifiedCount: number;
  premiumCount: number;
  activeLast7d: number;
  suspiciousCount: number;
  qcmBlockedCount: number;
}

interface AdminUsersResponse {
  total: number;
  filteredTotal: number;
  summary: AdminUsersSummary;
  users: AdminUserRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

type StatusFilter = "all" | "active" | "unverified" | "suspended" | "qcm_blocked" | "deleted";
type PlanFilter = "all" | "premium" | "free";

const USERS_PAGE_SIZE = 30;

function formatDateTime(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleString(localeFor(lang), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatShortDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleDateString(localeFor(lang), {
    day: "numeric",
    month: "short",
  });
}

function roleBadgeClass(role: string): string {
  if (role === "super_admin" || role === "admin") {
    return "border-accent-primary/40 bg-accent-primary/15 text-accent-soft";
  }
  if (role === "instructor" || role === "academic_reviewer" || role === "moderator") {
    return "border-accent-secondary/40 bg-accent-secondary/15 text-accent-soft";
  }
  return "border-border bg-surface-2 text-text-secondary";
}

function statusBadgeClass(status: string): string {
  if (status === "active") return "border-success/40 bg-success/10 text-success";
  if (status === "suspended") return "border-warning/40 bg-warning/10 text-warning";
  return "border-danger/40 bg-danger/10 text-danger";
}

function pillClass(active: boolean, tone: "default" | "danger" = "default"): string {
  if (active && tone === "danger") {
    return "border-danger bg-danger/15 text-danger";
  }
  if (active) {
    return "border-accent-primary bg-accent-primary/15 text-accent-soft";
  }
  return "border-border bg-surface-2 text-text-secondary hover:border-border-strong hover:text-text-primary";
}

function readInitialSearchParam(): string {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.search).get("search")?.trim() ?? "";
}

export default function AdminUsersPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();
  const toast = useToast();

  const isAdmin = Boolean(
    user?.roles?.some((r) => r === "admin" || r === "super_admin")
  );

  const [searchInput, setSearchInput] = useState(() => readInitialSearchParam());
  const [debouncedSearch, setDebouncedSearch] = useState(() => readInitialSearchParam());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [suspiciousOnly, setSuspiciousOnly] = useState(false);
  const [planFilter, setPlanFilter] = useState<PlanFilter>("all");
  const [page, setPage] = useState(1);

  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [suspendTarget, setSuspendTarget] = useState<AdminUserRow | null>(null);
  const [suspendError, setSuspendError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const query = new URLSearchParams({
    page: String(page),
    limit: String(USERS_PAGE_SIZE),
    status: statusFilter,
    plan: planFilter,
  });
  if (debouncedSearch) query.set("search", debouncedSearch);
  if (suspiciousOnly) query.set("suspicious", "1");
  const endpoint = isAdmin ? `/admin/users?${query.toString()}` : null;

  const usersRes = useApiResource<AdminUsersResponse>(endpoint);
  const filteredTotal = usersRes.data?.filteredTotal ?? usersRes.data?.total ?? 0;
  const summary = usersRes.data?.summary;
  const users = usersRes.data?.users ?? [];
  const totalPages = usersRes.data?.pagination?.totalPages ?? 1;

  function statusLabel(status: string): string {
    if (status === "active") return t("adminUsers.statusActive");
    if (status === "suspended") return t("adminUsers.statusSuspended");
    if (status === "deleted") return t("adminUsers.statusDeleted");
    return status;
  }

  async function handleCopyPhone(phone: string) {
    try {
      await navigator.clipboard.writeText(phone);
      toast.success({ title: t("adminUsers.phoneCopied"), description: phone, duration: 2500 });
    } catch {
      toast.error({ title: t("adminUsers.actionError") });
    }
  }

  async function handleVerifyEmail(row: AdminUserRow) {
    setBusyUserId(row.id);
    try {
      await apiFetch(`/admin/users/${row.id}/verify-email`, { method: "POST" });
      toast.success({ title: t("adminUsers.verifySuccess") });
      await usersRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("adminUsers.actionError");
      toast.error({ title: t("adminUsers.actionError"), description: msg });
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleReactivate(row: AdminUserRow) {
    setBusyUserId(row.id);
    try {
      await apiFetch(`/admin/users/${row.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status: "active" }),
      });
      toast.success({ title: t("adminUsers.reactivateSuccess") });
      await usersRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("adminUsers.actionError");
      toast.error({ title: t("adminUsers.actionError"), description: msg });
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleConfirmSuspend() {
    if (!suspendTarget) return;
    setBusyUserId(suspendTarget.id);
    setSuspendError(null);
    try {
      await apiFetch(`/admin/users/${suspendTarget.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status: "suspended" }),
      });
      toast.success({ title: t("adminUsers.suspendSuccess") });
      setSuspendTarget(null);
      await usersRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("adminUsers.actionError");
      setSuspendError(msg);
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleToggleQcmBlock(row: AdminUserRow, blocked: boolean) {
    setBusyUserId(row.id);
    try {
      await apiFetch(`/admin/users/${row.id}/qcm-block`, {
        method: "POST",
        body: JSON.stringify({ blocked }),
      });
      toast.success({
        title: blocked ? t("adminUsers.blockQcmSuccess") : t("adminUsers.unblockQcmSuccess"),
      });
      await usersRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("adminUsers.actionError");
      toast.error({ title: t("adminUsers.actionError"), description: msg });
    } finally {
      setBusyUserId(null);
    }
  }

  function renderQuickActions(row: AdminUserRow) {
    const isSelf = row.id === user?.id;
    const isSuperAdmin = row.roles.includes("super_admin");
    const isBusy = busyUserId === row.id;
    const isQcmBlocked = Boolean(row.qcmBlockedAt);

    const canVerify = !row.emailVerifiedAt && row.status !== "deleted";
    const canUnblockQcm = isQcmBlocked && row.status !== "deleted";
    const canBlockQcm = !isQcmBlocked && row.status === "active" && !isSelf && !isSuperAdmin;
    const canSuspend = row.status === "active" && !isSelf && !isSuperAdmin;
    const canReactivate = row.status === "suspended";

    if (!canVerify && !canUnblockQcm && !canBlockQcm && !canSuspend && !canReactivate) {
      return <span className="text-caption text-text-tertiary">—</span>;
    }

    return (
      <div className="flex flex-wrap items-center gap-1.5 lg:justify-end">
        {row.status !== "deleted" ? (
          <Link
            href={`/admin/roles?userId=${row.id}`}
            className="rounded-control border border-border px-2 py-1 text-caption font-medium text-text-secondary transition hover:border-border-strong hover:text-text-primary"
          >
            {t("adminUsers.linkRoles")}
          </Link>
        ) : null}
        {canSuspend ? (
          <Link
            href={`/admin/reports?restrictUserId=${row.id}`}
            className="rounded-control border border-border px-2 py-1 text-caption font-medium text-text-secondary transition hover:border-danger/40 hover:text-danger"
          >
            {t("adminUsers.linkRestrict")}
          </Link>
        ) : null}
        {canVerify ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBusy}
            onClick={() => void handleVerifyEmail(row)}
          >
            {t("adminUsers.actionVerifyEmail")}
          </Button>
        ) : null}
        {canUnblockQcm ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBusy}
            onClick={() => void handleToggleQcmBlock(row, false)}
            className="border-success/40 text-success hover:bg-success/10"
          >
            {t("adminUsers.actionUnblockQcm")}
          </Button>
        ) : null}
        {canBlockQcm ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBusy}
            onClick={() => void handleToggleQcmBlock(row, true)}
            className="border-warning/40 text-warning hover:bg-warning/10"
          >
            {t("adminUsers.actionBlockQcm")}
          </Button>
        ) : null}
        {canSuspend ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBusy}
            onClick={() => {
              setSuspendError(null);
              setSuspendTarget(row);
            }}
            className="border-danger/40 text-danger hover:bg-danger/10"
          >
            {t("adminUsers.actionSuspend")}
          </Button>
        ) : null}
        {canReactivate ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBusy}
            onClick={() => void handleReactivate(row)}
            className="border-success/40 text-success hover:bg-success/10"
          >
            {t("adminUsers.actionReactivate")}
          </Button>
        ) : null}
      </div>
    );
  }

  const kpiItems = [
    { label: t("adminUsers.kpiActive"), value: summary?.totalActive ?? 0 },
    { label: t("adminUsers.kpiVerified"), value: summary?.verifiedCount ?? 0 },
    { label: t("adminUsers.kpiPremium"), value: summary?.premiumCount ?? 0 },
    { label: t("adminUsers.kpiActive7d"), value: summary?.activeLast7d ?? 0 },
  ];

  const statusPills: Array<{ key: StatusFilter; label: string; tone?: "default" | "danger" }> = [
    { key: "all", label: t("adminUsers.filterStatusAll") },
    { key: "active", label: t("adminUsers.filterStatusActive") },
    { key: "unverified", label: t("adminUsers.filterStatusUnverified") },
    { key: "suspended", label: t("adminUsers.filterStatusSuspended") },
    { key: "qcm_blocked", label: t("adminUsers.filterStatusQcmBlocked"), tone: "danger" },
    { key: "deleted", label: t("adminUsers.filterStatusDeleted") },
  ];

  const planPills: Array<{ key: PlanFilter; label: string }> = [
    { key: "all", label: t("adminUsers.filterPlanAll") },
    { key: "premium", label: t("adminUsers.filterPlanPremium") },
    { key: "free", label: t("adminUsers.filterPlanFree") },
  ];

  const suspiciousCount = summary?.suspiciousCount ?? 0;
  const qcmBlockedCount = summary?.qcmBlockedCount ?? 0;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      title={t("adminUsers.title")}
      description={t("adminUsers.subtitle")}
      loadingLabel={t("common.loading")}
    >
      {!isAdmin ? (
        <div className="mt-section-gap">
          <EmptyState
            title={t("admin.denied")}
            description={t("admin.deniedDesc")}
            action={{ href: "/dashboard", label: t("classement.backToDashboard") }}
          />
        </div>
      ) : (
        <div className="mt-section-gap space-y-section-gap">
          {/* Top 4 KPI Cards (2x2 mobile / 4-col desktop) */}
          <div className="grid grid-cols-2 gap-card-gap lg:grid-cols-4">
            {kpiItems.map((item) => (
              <Card key={item.label} as="section" aria-label={item.label} className="flex flex-col gap-1">
                <p className="text-caption font-medium text-text-secondary sm:text-meta">
                  {item.label}
                </p>
                {usersRes.isLoading && !usersRes.data ? (
                  <LoadingSkeleton className="mt-1 h-8 w-20 rounded-control" />
                ) : (
                  <p className="font-display text-h2 font-bold tabular-nums text-text-primary sm:text-hero">
                    {item.value.toLocaleString(localeFor(lang))}
                  </p>
                )}
              </Card>
            ))}
          </div>

          {/* Subtle red alert banners when suspicious or QCM-blocked accounts exist */}
          {suspiciousCount > 0 || qcmBlockedCount > 0 ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              {qcmBlockedCount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSuspiciousOnly(false);
                    setStatusFilter("qcm_blocked");
                    setPage(1);
                  }}
                  className="flex flex-1 flex-wrap items-center justify-between gap-2 rounded-card border border-danger/40 bg-danger/10 px-4 py-3 text-left transition hover:bg-danger/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  <span className="flex items-center gap-2 text-meta font-medium text-danger">
                    <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-danger" />
                    {t("adminUsers.qcmBlockedBanner", {
                      count: qcmBlockedCount.toLocaleString(localeFor(lang)),
                    })}
                  </span>
                  <span className="text-caption font-semibold text-danger underline underline-offset-2">
                    {t("adminUsers.qcmBlockedBannerCta")}
                  </span>
                </button>
              ) : null}
              {suspiciousCount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("all");
                    setSuspiciousOnly(true);
                    setPage(1);
                  }}
                  className="flex flex-1 flex-wrap items-center justify-between gap-2 rounded-card border border-danger/40 bg-danger/10 px-4 py-3 text-left transition hover:bg-danger/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  <span className="flex items-center gap-2 text-meta font-medium text-danger">
                    <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-danger" />
                    {t("adminUsers.suspiciousBanner", {
                      count: suspiciousCount.toLocaleString(localeFor(lang)),
                    })}
                  </span>
                  <span className="text-caption font-semibold text-danger underline underline-offset-2">
                    {t("adminUsers.suspiciousBannerCta")}
                  </span>
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Search & Filter Bar */}
          <Card as="section" aria-label={t("adminUsers.searchLabel")} className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1">
                <Input
                  id="admin-users-search"
                  label={t("adminUsers.searchLabel")}
                  placeholder={t("adminUsers.searchPh")}
                  value={searchInput}
                  className="text-base sm:text-body"
                  onChange={(e) => {
                    setSearchInput(e.target.value);
                    setPage(1);
                  }}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => void usersRes.refetch()}
                disabled={usersRes.isLoading}
                className="shrink-0"
              >
                {t("adminUsers.refresh")}
              </Button>
            </div>

            <div className="flex flex-col gap-3 border-t border-border pt-3 lg:flex-row lg:items-center lg:justify-between">
              {/* Status & Suspicious pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                {statusPills.map((pill) => {
                  const active = !suspiciousOnly && statusFilter === pill.key;
                  const countSuffix =
                    pill.key === "qcm_blocked" && qcmBlockedCount > 0
                      ? ` (${qcmBlockedCount})`
                      : "";
                  return (
                    <button
                      key={pill.key}
                      type="button"
                      onClick={() => {
                        setSuspiciousOnly(false);
                        setStatusFilter(pill.key);
                        setPage(1);
                      }}
                      className={cx(
                        "rounded-pill border px-3 py-1.5 text-caption font-medium transition",
                        pillClass(active, pill.tone ?? "default")
                      )}
                    >
                      {pill.label}
                      {countSuffix}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("all");
                    setSuspiciousOnly((prev) => !prev);
                    setPage(1);
                  }}
                  className={cx(
                    "rounded-pill border px-3 py-1.5 text-caption font-medium transition",
                    pillClass(suspiciousOnly, "danger")
                  )}
                >
                  {t("adminUsers.filterSuspicious")}
                  {suspiciousCount > 0 ? ` (${suspiciousCount})` : ""}
                </button>
              </div>

              {/* Plan filter pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-caption font-medium text-text-tertiary">
                  {t("adminUsers.filterPlanLabel")}:
                </span>
                {planPills.map((pill) => {
                  const active = planFilter === pill.key;
                  return (
                    <button
                      key={pill.key}
                      type="button"
                      onClick={() => {
                        setPlanFilter(pill.key);
                        setPage(1);
                      }}
                      className={cx(
                        "rounded-pill border px-3 py-1.5 text-caption font-medium transition",
                        pillClass(active)
                      )}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </Card>

          {/* Users List */}
          <section aria-label={t("adminUsers.listTitle")} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-h3 font-semibold text-text-primary">
                {t("adminUsers.listTitle")}
              </h2>
              {usersRes.data ? (
                <span className="text-caption text-text-tertiary tabular-nums">
                  {t("adminUsers.showingFiltered", {
                    shown: users.length.toLocaleString(localeFor(lang)),
                    total: filteredTotal.toLocaleString(localeFor(lang)),
                  })}
                </span>
              ) : null}
            </div>

            {usersRes.isLoading && !usersRes.data ? (
              <LoadingSkeleton className="h-64 w-full rounded-card" />
            ) : usersRes.error ? (
              <ErrorState message={usersRes.error} onRetry={() => void usersRes.refetch()} />
            ) : users.length === 0 ? (
              <Card>
                <p className="text-meta text-text-secondary">
                  {debouncedSearch
                    ? t("adminUsers.emptySearch", { query: debouncedSearch })
                    : t("adminUsers.empty")}
                </p>
              </Card>
            ) : (
              <>
                {/* Desktop Table */}
                <Card className="hidden overflow-hidden p-0 lg:block">
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left">
                      <thead>
                        <tr className="border-b border-border bg-surface-2/70 text-caption font-semibold uppercase tracking-wide text-text-secondary">
                          <th scope="col" className="px-4 py-3">
                            {t("adminUsers.colName")}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {t("adminUsers.colEmail")}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {t("adminUsers.colRole")}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {t("adminUsers.colPlan")}
                          </th>
                          <th scope="col" className="px-4 py-3 text-right">
                            {t("adminUsers.colSessions24h")}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {t("adminUsers.colActivity")}
                          </th>
                          <th scope="col" className="px-4 py-3 text-right">
                            {t("adminUsers.colActions")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border text-meta">
                        {users.map((row) => {
                          const displayName = row.fullName || row.name;
                          const roleList = row.roles.length > 0 ? row.roles : [row.role];
                          return (
                            <tr key={row.id} className="transition hover:bg-surface-2/50">
                              <td className="px-4 py-3 align-top">
                                <p
                                  className={cx(
                                    "font-medium",
                                    displayName ? "text-text-primary" : "italic text-text-tertiary"
                                  )}
                                >
                                  {displayName ?? t("adminUsers.noName")}
                                </p>
                                {row.facultyName || row.yearLabel ? (
                                  <p className="mt-0.5 text-caption text-text-tertiary">
                                    {[row.facultyName, row.yearLabel].filter(Boolean).join(" · ")}
                                  </p>
                                ) : null}
                              </td>

                              <td className="px-4 py-3 align-top">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="break-all text-text-primary">
                                    {row.email ?? "—"}
                                  </span>
                                  {row.email ? (
                                    <span
                                      className={cx(
                                        "rounded-pill border px-2 py-0.5 text-caption font-medium",
                                        row.emailVerifiedAt
                                          ? "border-success/40 bg-success/10 text-success"
                                          : "border-warning/40 bg-warning/10 text-warning"
                                      )}
                                    >
                                      {row.emailVerifiedAt
                                        ? t("adminUsers.emailVerified")
                                        : t("adminUsers.emailUnverified")}
                                    </span>
                                  ) : null}
                                </div>
                                {row.phone ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyPhone(row.phone!)}
                                    title={t("adminUsers.copyPhone")}
                                    className="mt-1 inline-flex items-center gap-1 rounded-control px-1.5 py-0.5 text-caption text-text-secondary tabular-nums transition hover:bg-surface-3 hover:text-text-primary"
                                  >
                                    <span>{row.phone}</span>
                                    <svg
                                      viewBox="0 0 16 16"
                                      className="h-3.5 w-3.5 shrink-0 opacity-70"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.5"
                                      aria-hidden
                                    >
                                      <rect x="5" y="5" width="8" height="9" rx="1.5" />
                                      <path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H10" />
                                    </svg>
                                  </button>
                                ) : null}
                              </td>

                              <td className="px-4 py-3 align-top">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {roleList.map((r) => (
                                    <span
                                      key={r}
                                      className={cx(
                                        "rounded-pill border px-2 py-0.5 text-caption font-medium",
                                        roleBadgeClass(r)
                                      )}
                                    >
                                      {r}
                                    </span>
                                  ))}
                                  <span
                                    className={cx(
                                      "rounded-pill border px-2 py-0.5 text-caption font-medium",
                                      statusBadgeClass(row.status)
                                    )}
                                  >
                                    {statusLabel(row.status)}
                                  </span>
                                  {row.status === "suspended" && row.suspendedUntil ? (
                                    <span className="text-caption text-warning tabular-nums">
                                      {t("adminUsers.suspendedUntil", {
                                        date: formatShortDate(row.suspendedUntil, lang),
                                      })}
                                    </span>
                                  ) : null}
                                  {row.qcmBlockedAt ? (
                                    <span
                                      title={row.qcmBlockedReason ?? t("adminUsers.qcmBlockedBadge")}
                                      className="rounded-pill border border-danger/50 bg-danger/15 px-2 py-0.5 text-caption font-semibold text-danger"
                                    >
                                      {t("adminUsers.qcmBlockedBadge")}
                                    </span>
                                  ) : null}
                                </div>
                              </td>

                              <td className="px-4 py-3 align-top">
                                <span
                                  className={cx(
                                    "inline-block rounded-pill border px-2 py-0.5 text-caption font-medium",
                                    row.plan
                                      ? "border-accent-primary/40 bg-accent-primary/15 text-accent-soft"
                                      : "border-border bg-surface-2 text-text-secondary"
                                  )}
                                >
                                  {row.plan ?? t("adminUsers.planFree")}
                                </span>
                              </td>

                              <td className="whitespace-nowrap px-4 py-3 text-right align-top tabular-nums">
                                <div className="flex items-center justify-end gap-1.5">
                                  <span
                                    className={cx(
                                      "font-semibold",
                                      row.isSuspicious ? "text-danger" : "text-text-primary"
                                    )}
                                  >
                                    {row.sessionsLast24h.toLocaleString(localeFor(lang))}
                                  </span>
                                  {row.isSuspicious ? (
                                    <span className="rounded-pill border border-danger/40 bg-danger/15 px-2 py-0.5 text-caption font-semibold text-danger">
                                      {t("adminUsers.suspiciousBadge")}
                                    </span>
                                  ) : null}
                                </div>
                                <p className="mt-0.5 text-caption text-text-tertiary">
                                  {t("adminUsers.qcm24hActivity", {
                                    opened: row.openedQuestions24h.toLocaleString(localeFor(lang)),
                                    answered: row.answeredQuestions24h.toLocaleString(localeFor(lang)),
                                  })}
                                </p>
                              </td>

                              <td className="whitespace-nowrap px-4 py-3 align-top text-caption text-text-secondary tabular-nums">
                                <p>
                                  <span className="text-text-tertiary">
                                    {t("adminUsers.lastActiveLabel")}{" "}
                                  </span>
                                  {row.lastActiveAt
                                    ? formatDateTime(row.lastActiveAt, lang)
                                    : t("adminUsers.lastActiveNever")}
                                </p>
                                <p className="mt-0.5">
                                  <span className="text-text-tertiary">
                                    {t("adminUsers.createdAtLabel")}{" "}
                                  </span>
                                  {formatDateTime(row.createdAt, lang)}
                                </p>
                              </td>

                              <td className="px-4 py-3 align-top text-right">
                                {renderQuickActions(row)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </Card>

                {/* Mobile Cards (no sideways scrolling) */}
                <div className="space-y-3 lg:hidden">
                  {users.map((row) => {
                    const displayName = row.fullName || row.name;
                    const roleList = row.roles.length > 0 ? row.roles : [row.role];
                    return (
                      <Card key={row.id} className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p
                              className={cx(
                                "truncate text-body font-semibold",
                                displayName ? "text-text-primary" : "italic text-text-tertiary"
                              )}
                            >
                              {displayName ?? t("adminUsers.noName")}
                            </p>
                            {row.facultyName || row.yearLabel ? (
                              <p className="text-caption text-text-tertiary">
                                {[row.facultyName, row.yearLabel].filter(Boolean).join(" · ")}
                              </p>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 flex-col items-end gap-0.5">
                            <span
                              className={cx(
                                "rounded-pill border px-2 py-0.5 text-caption font-medium",
                                statusBadgeClass(row.status)
                              )}
                            >
                              {statusLabel(row.status)}
                            </span>
                            {row.status === "suspended" && row.suspendedUntil ? (
                              <span className="text-[11px] text-warning tabular-nums">
                                {t("adminUsers.suspendedUntil", {
                                  date: formatShortDate(row.suspendedUntil, lang),
                                })}
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <div className="space-y-1.5 text-meta">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="break-all text-text-primary">{row.email ?? "—"}</span>
                            {row.email ? (
                              <span
                                className={cx(
                                  "rounded-pill border px-2 py-0.5 text-caption font-medium",
                                  row.emailVerifiedAt
                                    ? "border-success/40 bg-success/10 text-success"
                                    : "border-warning/40 bg-warning/10 text-warning"
                                )}
                              >
                                {row.emailVerifiedAt
                                  ? t("adminUsers.emailVerified")
                                  : t("adminUsers.emailUnverified")}
                              </span>
                            ) : null}
                          </div>

                          {row.phone ? (
                            <button
                              type="button"
                              onClick={() => void handleCopyPhone(row.phone!)}
                              title={t("adminUsers.copyPhone")}
                              className="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface-2 px-2.5 py-1 text-caption font-medium text-text-primary tabular-nums transition active:scale-[0.98]"
                            >
                              <span>{row.phone}</span>
                              <svg
                                viewBox="0 0 16 16"
                                className="h-3.5 w-3.5 shrink-0 opacity-70"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.5"
                                aria-hidden
                              >
                                <rect x="5" y="5" width="8" height="9" rx="1.5" />
                                <path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H10" />
                              </svg>
                            </button>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {roleList.map((r) => (
                            <span
                              key={r}
                              className={cx(
                                "rounded-pill border px-2 py-0.5 text-caption font-medium",
                                roleBadgeClass(r)
                              )}
                            >
                              {r}
                            </span>
                          ))}
                          <span
                            className={cx(
                              "rounded-pill border px-2 py-0.5 text-caption font-medium",
                              row.plan
                                ? "border-accent-primary/40 bg-accent-primary/15 text-accent-soft"
                                : "border-border bg-surface-2 text-text-secondary"
                            )}
                          >
                            {row.plan ?? t("adminUsers.planFree")}
                          </span>
                          <span
                            className={cx(
                              "rounded-pill border px-2 py-0.5 text-caption font-medium tabular-nums",
                              row.isSuspicious
                                ? "border-danger/40 bg-danger/15 text-danger"
                                : "border-border bg-surface-2 text-text-secondary"
                            )}
                          >
                            {t("adminUsers.colSessions24h")}: {row.sessionsLast24h}
                            {row.isSuspicious ? ` · ${t("adminUsers.suspiciousBadge")}` : ""}
                          </span>
                          <span className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-caption text-text-secondary tabular-nums">
                            {t("adminUsers.qcm24hActivity", {
                              opened: row.openedQuestions24h.toLocaleString(localeFor(lang)),
                              answered: row.answeredQuestions24h.toLocaleString(localeFor(lang)),
                            })}
                          </span>
                          {row.qcmBlockedAt ? (
                            <span
                              title={row.qcmBlockedReason ?? t("adminUsers.qcmBlockedBadge")}
                              className="rounded-pill border border-danger/50 bg-danger/15 px-2 py-0.5 text-caption font-semibold text-danger"
                            >
                              {t("adminUsers.qcmBlockedBadge")}
                            </span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-text-secondary tabular-nums">
                          <span>
                            <span className="text-text-tertiary">
                              {t("adminUsers.lastActiveLabel")}{" "}
                            </span>
                            {row.lastActiveAt
                              ? formatDateTime(row.lastActiveAt, lang)
                              : t("adminUsers.lastActiveNever")}
                          </span>
                          <span>
                            <span className="text-text-tertiary">
                              {t("adminUsers.createdAtLabel")}{" "}
                            </span>
                            {formatDateTime(row.createdAt, lang)}
                          </span>
                        </div>

                        <div className="border-t border-border pt-2.5">
                          {renderQuickActions(row)}
                        </div>
                      </Card>
                    );
                  })}
                </div>
              </>
            )}

            {usersRes.data && totalPages > 1 ? (
              <PaginationControls
                idPrefix="admin-users"
                page={page}
                totalPages={totalPages}
                disabled={usersRes.isLoading}
                onPageChange={setPage}
              />
            ) : null}
          </section>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(suspendTarget)}
        title={t("adminUsers.suspendModalTitle")}
        description={
          suspendTarget
            ? t("adminUsers.suspendModalDesc", {
                user:
                  suspendTarget.fullName ||
                  suspendTarget.name ||
                  suspendTarget.email ||
                  suspendTarget.id,
              })
            : undefined
        }
        confirmLabel={t("adminUsers.suspendModalConfirm")}
        cancelLabel={t("adminUsers.suspendModalCancel")}
        tone="danger"
        isConfirming={Boolean(suspendTarget && busyUserId === suspendTarget.id)}
        confirmError={suspendError}
        onConfirm={() => void handleConfirmSuspend()}
        onCancel={() => {
          setSuspendTarget(null);
          setSuspendError(null);
        }}
      />
    </PageShell>
  );
}
