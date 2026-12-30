"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import { formatPaymentMethodLabel, formatYearLabel } from "@/lib/order-labels";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  LoadingSkeleton,
  Modal,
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
  activeSubscriptions?: Array<{
    planName: string;
    facultyName: string | null;
    facultySlug: string | null;
    yearLabel: string | null;
    currentPeriodEnd: string;
  }>;
  latestPackOrder?: {
    orderRef: string;
    packSlug: string;
    facultyName: string | null;
    paymentMethod: string;
    finalPriceDzd: number;
    status: string;
    approvedAt: string | null;
    providerCheckoutId?: string | null;
  } | null;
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
  suspendedCount?: number;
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

function avatarGradientClass(roles: string[]): string {
  if (roles.includes("super_admin")) {
    return "from-warning/25 via-success/20 to-accent-suivi/25 text-warning ring-warning/35";
  }
  if (roles.includes("admin")) {
    return "from-accent-secondary/25 to-accent-secondary/20 text-accent-soft ring-accent-secondary/35";
  }
  if (roles.includes("support_agent")) {
    return "from-accent-primary/25 to-accent-primary/20 text-accent-soft ring-accent-primary/35";
  }
  if (roles.includes("moderator")) {
    return "from-danger/25 to-danger/20 text-danger ring-danger/35";
  }
  if (roles.includes("academic_reviewer")) {
    return "from-accent-suivi/25 to-success/20 text-accent-soft ring-accent-suivi/35";
  }
  if (roles.includes("instructor")) {
    return "from-accent-suivi/25 to-accent-primary/20 text-accent-soft ring-accent-suivi/35";
  }
  return "from-surface-3 to-surface-2 text-text-secondary ring-border";
}

function roleBadgeClass(role: string): string {
  switch (role) {
    case "super_admin":
      return "border-warning/40 bg-warning/15 text-warning";
    case "admin":
      return "border-accent-secondary/40 bg-accent-secondary/15 text-accent-soft";
    case "support_agent":
      return "border-accent-primary/40 bg-accent-primary/15 text-accent-soft";
    case "moderator":
      return "border-danger/40 bg-danger/15 text-danger";
    case "academic_reviewer":
      return "border-accent-suivi/40 bg-accent-suivi/15 text-accent-soft";
    case "instructor":
      return "border-accent-suivi/40 bg-accent-suivi/15 text-accent-soft";
    default:
      return "border-border bg-surface-2 text-text-secondary";
  }
}

function statusBadgeClass(status: string): string {
  if (status === "active") {
    return "border-success/40 bg-success/15 text-success";
  }
  if (status === "suspended") {
    return "border-warning/40 bg-warning/15 text-warning";
  }
  return "border-danger/40 bg-danger/15 text-danger";
}

function pillClass(active: boolean, tone: "default" | "danger" = "default"): string {
  if (active && tone === "danger") {
    return "border-danger/50 bg-danger/15 text-danger";
  }
  if (active) {
    return "border-success/50 bg-success/15 text-success shadow-sm";
  }
  return "border-border bg-surface-1 text-text-secondary hover:border-border-strong hover:bg-surface-2 hover:text-text-primary";
}

function AdminUsersPageContent() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();
  const toast = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();

  const isAdmin = Boolean(
    user?.roles?.some((r) => r === "admin" || r === "super_admin")
  );

  // Deep-link ?search=... and ?userId=... via useSearchParams (SSR + client-nav safe)
  const urlSearch = searchParams.get("search")?.trim() ?? "";
  const urlUserId = searchParams.get("userId")?.trim() ?? "";
  const [clearedUserId, setClearedUserId] = useState<string | null>(null);
  const [manualSearch, setManualSearch] = useState<string | null>(null);
  const searchInput = manualSearch !== null ? manualSearch : urlSearch;
  const [debouncedManualSearch, setDebouncedManualSearch] = useState("");

  useEffect(() => {
    if (manualSearch === null) return;
    const timer = window.setTimeout(() => {
      setDebouncedManualSearch(manualSearch.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [manualSearch]);

  const effectiveSearch = manualSearch === null ? urlSearch : debouncedManualSearch;
  const activeUrlUserId =
    urlUserId && clearedUserId !== urlUserId && manualSearch === null ? urlUserId : "";

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [suspiciousOnly, setSuspiciousOnly] = useState(false);
  const [planFilter, setPlanFilter] = useState<PlanFilter>("all");
  const [page, setPage] = useState(1);

  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [openMenuUserId, setOpenMenuUserId] = useState<string | null>(null);
  const [copiedPhoneId, setCopiedPhoneId] = useState<string | null>(null);
  const [suspendTarget, setSuspendTarget] = useState<AdminUserRow | null>(null);
  const [suspendError, setSuspendError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<AdminUserRow | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revokeError, setRevokeError] = useState<string | null>(null);

  // Close actions popover on Escape or outside click
  useEffect(() => {
    if (!openMenuUserId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenuUserId(null);
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest("[data-user-actions-menu]")) {
        setOpenMenuUserId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [openMenuUserId]);

  const query = new URLSearchParams({
    page: String(page),
    limit: String(USERS_PAGE_SIZE),
    status: statusFilter,
    plan: planFilter,
  });
  if (activeUrlUserId) {
    query.set("userId", activeUrlUserId);
  } else if (effectiveSearch) {
    query.set("search", effectiveSearch);
  }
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

  async function handleCopyPhone(userId: string, phone: string) {
    try {
      await navigator.clipboard.writeText(phone);
      setCopiedPhoneId(userId);
      window.setTimeout(() => {
        setCopiedPhoneId((prev) => (prev === userId ? null : prev));
      }, 2000);
      toast.success({ title: t("adminUsers.phoneCopied"), description: phone, duration: 2200 });
    } catch {
      toast.error({ title: t("adminUsers.actionError") });
    }
  }

  async function handleVerifyEmail(row: AdminUserRow) {
    setOpenMenuUserId(null);
    setBusyUserId(row.id);
    try {
      await apiFetch(`/admin/users/${row.id}/verify-email`, { method: "POST" });
      toast.success({ title: t("adminUsers.verifySuccess") });
      invalidateApiResourceCache("/admin/users");
      await usersRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("adminUsers.actionError");
      toast.error({ title: t("adminUsers.actionError"), description: msg });
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleReactivate(row: AdminUserRow) {
    setOpenMenuUserId(null);
    setBusyUserId(row.id);
    try {
      await apiFetch(`/admin/users/${row.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status: "active" }),
      });
      toast.success({ title: t("adminUsers.reactivateSuccess") });
      invalidateApiResourceCache("/admin/users");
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
      invalidateApiResourceCache("/admin/users");
      await usersRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("adminUsers.actionError");
      setSuspendError(msg);
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleToggleQcmBlock(row: AdminUserRow, blocked: boolean) {
    setOpenMenuUserId(null);
    setBusyUserId(row.id);
    try {
      await apiFetch(`/admin/users/${row.id}/qcm-block`, {
        method: "POST",
        body: JSON.stringify({ blocked }),
      });
      toast.success({
        title: blocked ? t("adminUsers.blockQcmSuccess") : t("adminUsers.unblockQcmSuccess"),
      });
      invalidateApiResourceCache("/admin/users");
      await usersRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("adminUsers.actionError");
      toast.error({ title: t("adminUsers.actionError"), description: msg });
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleConfirmRevokeGrants() {
    if (!revokeTarget) return;
    setBusyUserId(revokeTarget.id);
    setRevokeError(null);
    try {
      await apiFetch(`/admin/users/${revokeTarget.id}/revoke-grants`, {
        method: "POST",
        body: JSON.stringify({ reason: revokeReason.trim() || null }),
      });
      toast.success({ title: t("adminUsers.revokeSuccess") });
      setRevokeTarget(null);
      setRevokeReason("");
      invalidateApiResourceCache("/admin/users");
      await usersRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("adminUsers.actionError");
      setRevokeError(msg);
    } finally {
      setBusyUserId(null);
    }
  }

  function renderTidyActions(row: AdminUserRow, options?: { flipUp?: boolean }) {
    const isSelf = row.id === user?.id;
    const isSuperAdmin = row.roles.includes("super_admin");
    const isBusy = busyUserId === row.id;
    const isQcmBlocked = Boolean(row.qcmBlockedAt);
    const flipUp = Boolean(options?.flipUp);

    const canVerify = !row.emailVerifiedAt && row.status !== "deleted";
    const canUnblockQcm = isQcmBlocked && row.status !== "deleted";
    const canBlockQcm = !isQcmBlocked && row.status === "active" && !isSelf && !isSuperAdmin;
    const canRevokeGrants =
      Boolean(row.plan) && row.plan?.toLowerCase() !== "free" && row.status !== "deleted";
    const canSuspend = row.status === "active" && !isSelf && !isSuperAdmin;
    const canReactivate = row.status === "suspended";

    const hasSecondaryActions =
      canVerify || canUnblockQcm || canBlockQcm || canRevokeGrants || canSuspend || canReactivate;
    const menuOpen = openMenuUserId === row.id;

    if (row.status === "deleted") {
      return <span className="text-caption text-text-tertiary">—</span>;
    }

    return (
      <div className="flex flex-wrap items-center gap-1.5 lg:justify-end">
        <Link
          href={`/admin/roles?userId=${row.id}`}
          className="rounded-pill border border-border bg-surface-1 px-2.5 py-1 text-caption font-medium text-text-secondary transition hover:border-success/40 hover:bg-success/10 hover:text-success"
        >
          {t("adminUsers.linkRoles")}
        </Link>
        {canSuspend ? (
          <Link
            href={`/admin/reports?restrictUserId=${row.id}`}
            className="rounded-pill border border-border bg-surface-1 px-2.5 py-1 text-caption font-medium text-text-secondary transition hover:border-danger/40 hover:bg-danger/10 hover:text-danger"
          >
            {t("adminUsers.linkRestrict")}
          </Link>
        ) : null}

        {hasSecondaryActions ? (
          <div className="relative" data-user-actions-menu>
            <button
              type="button"
              disabled={isBusy}
              aria-expanded={menuOpen}
              onClick={() => setOpenMenuUserId(menuOpen ? null : row.id)}
              className={cx(
                "rounded-pill border px-2.5 py-1 text-caption font-medium transition disabled:opacity-50",
                menuOpen
                  ? "border-success/50 bg-success/15 text-success"
                  : "border-border bg-surface-2 text-text-primary hover:border-border-strong"
              )}
            >
              {isBusy ? "…" : t("adminUsers.actionsMenu")}
            </button>

            {menuOpen ? (
              <div
                role="menu"
                className={cx(
                  "absolute right-0 z-30 w-48 overflow-hidden rounded-control border border-border bg-surface-1 p-1 shadow-card-lg",
                  flipUp ? "bottom-full mb-1.5" : "top-full mt-1.5"
                )}
              >
                {canVerify ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleVerifyEmail(row)}
                    className="flex w-full items-center rounded-control px-3 py-2 text-left text-caption font-medium text-text-primary transition hover:bg-surface-2"
                  >
                    {t("adminUsers.actionVerifyEmail")}
                  </button>
                ) : null}
                {canUnblockQcm ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleToggleQcmBlock(row, false)}
                    className="flex w-full items-center rounded-control px-3 py-2 text-left text-caption font-medium text-success transition hover:bg-success/10"
                  >
                    {t("adminUsers.actionUnblockQcm")}
                  </button>
                ) : null}
                {canBlockQcm ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleToggleQcmBlock(row, true)}
                    className="flex w-full items-center rounded-control px-3 py-2 text-left text-caption font-medium text-warning transition hover:bg-warning/10"
                  >
                    {t("adminUsers.actionBlockQcm")}
                  </button>
                ) : null}
                {canRevokeGrants ? (
                  <button
                    type="button"
                    role="menuitem"
                    data-revoke-user-grants-btn={row.id}
                    onClick={() => {
                      setOpenMenuUserId(null);
                      setRevokeError(null);
                      setRevokeReason("");
                      setRevokeTarget(row);
                    }}
                    className="flex w-full items-center rounded-control px-3 py-2 text-left text-caption font-medium text-danger transition hover:bg-danger/10"
                  >
                    {t("adminUsers.actionRevokeAccess")}
                  </button>
                ) : null}
                {canSuspend ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenuUserId(null);
                      setSuspendError(null);
                      setSuspendTarget(row);
                    }}
                    className="flex w-full items-center rounded-control px-3 py-2 text-left text-caption font-medium text-danger transition hover:bg-danger/10"
                  >
                    {t("adminUsers.actionSuspend")}
                  </button>
                ) : null}
                {canReactivate ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleReactivate(row)}
                    className="flex w-full items-center rounded-control px-3 py-2 text-left text-caption font-medium text-success transition hover:bg-success/10"
                  >
                    {t("adminUsers.actionReactivate")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  function renderMobileActions(row: AdminUserRow) {
    const isSelf = row.id === user?.id;
    const isSuperAdmin = row.roles.includes("super_admin");
    const isBusy = busyUserId === row.id;
    const isQcmBlocked = Boolean(row.qcmBlockedAt);

    const canVerify = !row.emailVerifiedAt && row.status !== "deleted";
    const canUnblockQcm = isQcmBlocked && row.status !== "deleted";
    const canBlockQcm = !isQcmBlocked && row.status === "active" && !isSelf && !isSuperAdmin;
    const canRevokeGrants =
      Boolean(row.plan) && row.plan?.toLowerCase() !== "free" && row.status !== "deleted";
    const canSuspend = row.status === "active" && !isSelf && !isSuperAdmin;
    const canReactivate = row.status === "suspended";

    if (row.status === "deleted") {
      return <span className="text-caption text-text-tertiary">—</span>;
    }

    const basePill =
      "inline-flex min-h-[36px] items-center justify-center rounded-pill border px-3 py-1.5 text-caption font-medium transition disabled:opacity-50";

    return (
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={`/admin/roles?userId=${row.id}`}
          className={cx(
            basePill,
            "border-border bg-surface-1 text-text-secondary hover:border-success/40 hover:bg-success/10 hover:text-success"
          )}
        >
          {t("adminUsers.linkRoles")}
        </Link>
        {canSuspend ? (
          <Link
            href={`/admin/reports?restrictUserId=${row.id}`}
            className={cx(
              basePill,
              "border-border bg-surface-1 text-text-secondary hover:border-danger/40 hover:bg-danger/10 hover:text-danger"
            )}
          >
            {t("adminUsers.linkRestrict")}
          </Link>
        ) : null}
        {canVerify ? (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleVerifyEmail(row)}
            className={cx(
              basePill,
              "border-border bg-surface-2 text-text-primary hover:border-border-strong"
            )}
          >
            {t("adminUsers.actionVerifyEmail")}
          </button>
        ) : null}
        {canUnblockQcm ? (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleToggleQcmBlock(row, false)}
            className={cx(
              basePill,
              "border-success/40 bg-success/10 text-success hover:bg-success/15"
            )}
          >
            {t("adminUsers.actionUnblockQcm")}
          </button>
        ) : null}
        {canBlockQcm ? (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleToggleQcmBlock(row, true)}
            className={cx(
              basePill,
              "border-warning/40 bg-warning/10 text-warning hover:bg-warning/15"
            )}
          >
            {t("adminUsers.actionBlockQcm")}
          </button>
        ) : null}
        {canRevokeGrants ? (
          <button
            type="button"
            disabled={isBusy}
            data-revoke-user-grants-mobile-btn={row.id}
            onClick={() => {
              setRevokeError(null);
              setRevokeReason("");
              setRevokeTarget(row);
            }}
            className={cx(
              basePill,
              "border-danger/40 bg-danger/10 text-danger hover:bg-danger/15"
            )}
          >
            {t("adminUsers.actionRevokeAccess")}
          </button>
        ) : null}
        {canSuspend ? (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              setSuspendError(null);
              setSuspendTarget(row);
            }}
            className={cx(
              basePill,
              "border-danger/40 bg-danger/10 text-danger hover:bg-danger/15"
            )}
          >
            {t("adminUsers.actionSuspend")}
          </button>
        ) : null}
        {canReactivate ? (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleReactivate(row)}
            className={cx(
              basePill,
              "border-success/40 bg-success/10 text-success hover:bg-success/15"
            )}
          >
            {t("adminUsers.actionReactivate")}
          </button>
        ) : null}
      </div>
    );
  }

  const suspiciousCount = summary?.suspiciousCount ?? 0;
  const qcmBlockedCount = summary?.qcmBlockedCount ?? 0;
  const suspendedCount = summary?.suspendedCount ?? 0;
  const safetyAlertsTotal = qcmBlockedCount + suspiciousCount;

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

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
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
        <div className="space-y-section-gap">
          {/* Hero Header Card */}
          <Card className="rounded-2xl border-border bg-gradient-to-br from-surface-1 via-surface-1 to-success/[0.06]">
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
                    <circle cx="9" cy="8" r="3.2" />
                    <path d="M3.5 19c.7-3 3-4.6 5.5-4.6s4.8 1.6 5.5 4.6" strokeLinecap="round" />
                    <circle cx="16.8" cy="9.2" r="2.4" />
                    <path d="M16.5 14.5c2 .3 3.6 1.6 4 4" strokeLinecap="round" />
                  </svg>
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="font-display text-h2 font-bold text-text-primary">
                      {t("adminUsers.title")}
                    </h1>
                    {summary ? (
                      <span className="rounded-pill border border-success/30 bg-success/15 px-2.5 py-0.5 text-caption font-semibold text-success tabular-nums">
                        {summary.totalActive.toLocaleString(localeFor(lang))}
                      </span>
                    ) : null}
                  </div>
                  <p className="max-w-2xl text-meta text-text-secondary">
                    {t("adminUsers.subtitle")}
                  </p>
                </div>
              </div>

              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={usersRes.isLoading}
                onClick={() => void usersRes.refetch()}
                className="shrink-0"
              >
                {t("adminUsers.refresh")}
              </Button>
            </div>
          </Card>

          {/* 4 Clickable KPI Stat Cards */}
          <div className="grid grid-cols-2 gap-card-gap lg:grid-cols-4">
            {/* 1. Total Active Users */}
            <button
              type="button"
              onClick={() => {
                setSuspiciousOnly(false);
                setStatusFilter("all");
                setPage(1);
              }}
              className={cx(
                "flex flex-col gap-2 rounded-2xl border bg-surface-1 p-4 text-left transition hover:border-border-strong",
                !suspiciousOnly && statusFilter === "all"
                  ? "border-success/50 ring-1 ring-success/20"
                  : "border-border"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-caption font-medium text-text-secondary">
                  {t("adminUsers.kpiActive")}
                </span>
                <span className="flex h-8 w-8 items-center justify-center rounded-control bg-success/15 text-success">
                  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
                    <circle cx="10" cy="6.5" r="3" />
                    <path d="M4.5 16.5c.8-2.8 2.8-4.2 5.5-4.2s4.7 1.4 5.5 4.2" strokeLinecap="round" />
                  </svg>
                </span>
              </div>
              {usersRes.isLoading && !summary ? (
                <LoadingSkeleton className="h-8 w-16 rounded-control" />
              ) : (
                <p className="font-display text-h2 font-bold tabular-nums text-text-primary">
                  {(summary?.totalActive ?? 0).toLocaleString(localeFor(lang))}
                </p>
              )}
              {summary ? (
                <p className="text-[11px] text-text-tertiary tabular-nums">
                  {t("adminUsers.kpiPremium")}: {summary.premiumCount.toLocaleString(localeFor(lang))} ·{" "}
                  {t("adminUsers.kpiActive7d")}: {summary.activeLast7d.toLocaleString(localeFor(lang))}
                </p>
              ) : null}
            </button>

            {/* 2. Verified Emails */}
            <button
              type="button"
              onClick={() => {
                setSuspiciousOnly(false);
                setStatusFilter("active");
                setPage(1);
              }}
              className={cx(
                "flex flex-col gap-2 rounded-2xl border bg-surface-1 p-4 text-left transition hover:border-border-strong",
                !suspiciousOnly && statusFilter === "active"
                  ? "border-success/50 ring-1 ring-success/20"
                  : "border-border"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-caption font-medium text-text-secondary">
                  {t("adminUsers.kpiVerified")}
                </span>
                <span className="flex h-8 w-8 items-center justify-center rounded-control bg-accent-suivi/15 text-accent-soft">
                  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden>
                    <path d="m4.5 10.5 3.5 3.5 7.5-8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              </div>
              {usersRes.isLoading && !summary ? (
                <LoadingSkeleton className="h-8 w-16 rounded-control" />
              ) : (
                <p className="font-display text-h2 font-bold tabular-nums text-text-primary">
                  {(summary?.verifiedCount ?? 0).toLocaleString(localeFor(lang))}
                </p>
              )}
            </button>

            {/* 3. Suspended */}
            <button
              type="button"
              onClick={() => {
                setSuspiciousOnly(false);
                setStatusFilter("suspended");
                setPage(1);
              }}
              className={cx(
                "flex flex-col gap-2 rounded-2xl border bg-surface-1 p-4 text-left transition hover:border-border-strong",
                !suspiciousOnly && statusFilter === "suspended"
                  ? "border-warning/50 ring-1 ring-warning/20"
                  : "border-border"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-caption font-medium text-text-secondary">
                  {t("adminUsers.kpiSuspended")}
                </span>
                <span className="flex h-8 w-8 items-center justify-center rounded-control bg-warning/15 text-warning">
                  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
                    <circle cx="10" cy="10" r="6.5" />
                    <path d="m6 6 8 8" strokeLinecap="round" />
                  </svg>
                </span>
              </div>
              {usersRes.isLoading && !summary ? (
                <LoadingSkeleton className="h-8 w-16 rounded-control" />
              ) : (
                <p className="font-display text-h2 font-bold tabular-nums text-text-primary">
                  {suspendedCount.toLocaleString(localeFor(lang))}
                </p>
              )}
            </button>

            {/* 4. QCM Blocked / Suspicious */}
            <button
              type="button"
              onClick={() => {
                if (qcmBlockedCount > 0 || suspiciousCount === 0) {
                  setSuspiciousOnly(false);
                  setStatusFilter("qcm_blocked");
                } else {
                  setStatusFilter("all");
                  setSuspiciousOnly(true);
                }
                setPage(1);
              }}
              className={cx(
                "flex flex-col gap-2 rounded-2xl border bg-surface-1 p-4 text-left transition hover:border-border-strong",
                statusFilter === "qcm_blocked" || suspiciousOnly
                  ? "border-danger/50 ring-1 ring-danger/20"
                  : "border-border"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-caption font-medium text-text-secondary">
                  {t("adminUsers.kpiSafety")}
                </span>
                <span className="flex h-8 w-8 items-center justify-center rounded-control bg-danger/15 text-danger">
                  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
                    <path d="M10 3 3.5 16h13L10 3Z" strokeLinejoin="round" />
                    <path d="M10 8v3.5m0 2.3h.01" strokeLinecap="round" />
                  </svg>
                </span>
              </div>
              {usersRes.isLoading && !summary ? (
                <LoadingSkeleton className="h-8 w-16 rounded-control" />
              ) : (
                <p
                  className={cx(
                    "font-display text-h2 font-bold tabular-nums",
                    safetyAlertsTotal > 0 ? "text-danger" : "text-text-primary"
                  )}
                >
                  {safetyAlertsTotal.toLocaleString(localeFor(lang))}
                </p>
              )}
            </button>
          </div>

          {/* Red Alert Banners when QCM-blocked or suspicious accounts exist */}
          {qcmBlockedCount > 0 || suspiciousCount > 0 ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              {qcmBlockedCount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSuspiciousOnly(false);
                    setStatusFilter("qcm_blocked");
                    setPage(1);
                  }}
                  className="flex flex-1 flex-wrap items-center justify-between gap-2 rounded-2xl border border-danger/40 bg-danger/10 px-4 py-3 text-left transition hover:bg-danger/15"
                >
                  <span className="flex items-center gap-2 text-meta font-medium text-danger">
                    <span aria-hidden className="h-2 w-2 rounded-full bg-danger" />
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
                  className="flex flex-1 flex-wrap items-center justify-between gap-2 rounded-2xl border border-danger/40 bg-danger/10 px-4 py-3 text-left transition hover:bg-danger/15"
                >
                  <span className="flex items-center gap-2 text-meta font-medium text-danger">
                    <span aria-hidden className="h-2 w-2 rounded-full bg-danger" />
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

          {/* Unified Filter Toolbar */}
          <Card as="section" aria-label={t("adminUsers.searchLabel")} className="rounded-2xl space-y-4">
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
                id="admin-users-search"
                type="search"
                value={searchInput}
                placeholder={t("adminUsers.searchPh")}
                aria-label={t("adminUsers.searchLabel")}
                onChange={(e) => {
                  setManualSearch(e.target.value);
                  setPage(1);
                }}
                className="w-full rounded-control border border-border bg-surface-1 py-2.5 pl-10 pr-3.5 text-base text-text-primary placeholder:text-text-tertiary transition focus:border-success focus:outline-none focus:ring-2 focus:ring-success/20 sm:text-body"
              />
            </div>

            <div className="flex flex-col gap-3 border-t border-border pt-3 lg:flex-row lg:items-center lg:justify-between">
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
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-h3 font-semibold text-text-primary">
                  {t("adminUsers.listTitle")}
                </h2>
                {activeUrlUserId ? (
                  <button
                    type="button"
                    onClick={() => {
                      setClearedUserId(urlUserId);
                      setPage(1);
                      router.replace("/admin/users");
                    }}
                    className="inline-flex items-center gap-1.5 rounded-pill border border-success/40 bg-success/15 px-3 py-1 text-caption font-semibold text-success transition hover:bg-success/20"
                    title={t("adminUsers.filteredByUserId")}
                  >
                    {t("adminUsers.clearUserFilter")}
                  </button>
                ) : null}
              </div>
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
              <LoadingSkeleton className="h-64 w-full rounded-2xl" />
            ) : usersRes.error ? (
              <ErrorState message={usersRes.error} onRetry={() => void usersRes.refetch()} />
            ) : users.length === 0 ? (
              <Card className="rounded-2xl py-10 text-center">
                <p className="text-meta text-text-secondary">
                  {effectiveSearch
                    ? t("adminUsers.emptySearch", { query: effectiveSearch })
                    : t("adminUsers.empty")}
                </p>
              </Card>
            ) : (
              <>
                {/* Desktop Table */}
                <Card className="hidden overflow-visible rounded-2xl p-0 lg:block">
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left">
                      <thead>
                        <tr className="border-b border-border bg-surface-2/60 text-caption font-semibold uppercase tracking-wide text-text-secondary">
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
                        {users.map((row, rowIndex) => {
                          const displayName = row.fullName || row.name;
                          const roleList = row.roles.length > 0 ? row.roles : [row.role];
                          const isCopied = copiedPhoneId === row.id;
                          const flipUp = users.length >= 3 && rowIndex >= users.length - 2;
                          return (
                            <tr key={row.id} className="transition hover:bg-surface-2/40">
                              <td className="px-4 py-3.5 align-top">
                                <div className="flex items-start gap-2.5">
                                  <div
                                    aria-hidden
                                    className={cx(
                                      "flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-caption font-bold ring-1",
                                      avatarGradientClass(roleList)
                                    )}
                                  >
                                    {getInitials(displayName, row.email)}
                                  </div>
                                  <div className="min-w-0">
                                    <p
                                      className={cx(
                                        "font-semibold",
                                        displayName
                                          ? "text-text-primary"
                                          : "italic text-text-tertiary"
                                      )}
                                    >
                                      {displayName ?? t("adminUsers.noName")}
                                    </p>
                                    {row.facultyName || row.yearLabel ? (
                                      <p className="mt-0.5 text-caption text-text-tertiary">
                                        {[row.facultyName, formatYearLabel(row.yearLabel, lang)]
                                          .filter(Boolean)
                                          .join(" · ")}
                                      </p>
                                    ) : null}
                                  </div>
                                </div>
                              </td>

                              <td className="px-4 py-3.5 align-top">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="break-all text-text-primary">
                                    {row.email ?? "—"}
                                  </span>
                                  {row.email ? (
                                    <span
                                      className={cx(
                                        "rounded-pill border px-2 py-0.5 text-[11px] font-medium",
                                        row.emailVerifiedAt
                                          ? "border-success/40 bg-success/15 text-success"
                                          : "border-warning/40 bg-warning/15 text-warning"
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
                                    onClick={() => void handleCopyPhone(row.id, row.phone!)}
                                    title={t("adminUsers.copyPhone")}
                                    className="mt-1 inline-flex items-center gap-1 rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-caption text-text-secondary tabular-nums transition hover:border-border-strong hover:text-text-primary"
                                  >
                                    <span>{row.phone}</span>
                                    {isCopied ? (
                                      <span className="text-[11px] font-semibold text-success">
                                        {t("adminUsers.copiedShort")}
                                      </span>
                                    ) : null}
                                  </button>
                                ) : null}
                              </td>

                              <td className="px-4 py-3.5 align-top">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={cx(
                                      "rounded-pill border px-2 py-0.5 text-[11px] font-semibold",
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
                                  {row.qcmBlockedAt ? (
                                    <span
                                      title={row.qcmBlockedReason ?? t("adminUsers.qcmBlockedBadge")}
                                      className="rounded-pill border border-danger/50 bg-danger/15 px-2 py-0.5 text-[11px] font-semibold text-danger"
                                    >
                                      {t("adminUsers.qcmBlockedBadge")}
                                    </span>
                                  ) : null}
                                  {roleList.map((r) => (
                                    <span
                                      key={r}
                                      className={cx(
                                        "rounded-pill border px-2 py-0.5 text-[11px] font-medium",
                                        roleBadgeClass(r)
                                      )}
                                    >
                                      {r}
                                    </span>
                                  ))}
                                </div>
                              </td>

                              <td className="px-4 py-3.5 align-top">
                                <div className="flex flex-col items-start gap-1">
                                  <span
                                    className={cx(
                                      "inline-block rounded-pill border px-2.5 py-0.5 text-caption font-medium",
                                      row.plan
                                        ? "border-success/40 bg-success/15 text-success"
                                        : "border-border bg-surface-2 text-text-secondary"
                                    )}
                                  >
                                    {row.plan ?? t("adminUsers.planFree")}
                                  </span>
                                  {row.latestPackOrder ? (
                                    <Link
                                      href={`/admin/packs?tab=orders&status=${encodeURIComponent(
                                        row.latestPackOrder.status
                                      )}&q=${encodeURIComponent(row.email ?? row.latestPackOrder.orderRef)}`}
                                      className="text-[11px] font-medium text-accent-soft hover:underline"
                                      data-user-orders-link
                                    >
                                      {row.latestPackOrder.orderRef} ·{" "}
                                      {formatPaymentMethodLabel(
                                        row.latestPackOrder.paymentMethod,
                                        row.latestPackOrder.finalPriceDzd,
                                        null,
                                        lang
                                      )}{" "}
                                      ({row.latestPackOrder.finalPriceDzd.toLocaleString("fr-FR")} DA) →
                                    </Link>
                                  ) : row.email ? (
                                    <Link
                                      href={`/admin/packs?tab=orders&status=approved&q=${encodeURIComponent(row.email)}`}
                                      className="text-[11px] text-text-tertiary hover:text-accent-soft hover:underline"
                                    >
                                      Commandes →
                                    </Link>
                                  ) : null}
                                </div>
                              </td>

                              <td className="whitespace-nowrap px-4 py-3.5 text-right align-top tabular-nums">
                                <div className="flex items-center justify-end gap-1.5">
                                  <span
                                    className={cx(
                                      "font-semibold",
                                      row.isSuspicious
                                        ? "text-danger"
                                        : "text-text-primary"
                                    )}
                                  >
                                    {row.sessionsLast24h.toLocaleString(localeFor(lang))}
                                  </span>
                                  {row.isSuspicious ? (
                                    <span className="rounded-pill border border-danger/40 bg-danger/15 px-2 py-0.5 text-[11px] font-semibold text-danger">
                                      {t("adminUsers.suspiciousBadge")}
                                    </span>
                                  ) : null}
                                </div>
                                <p className="mt-0.5 text-[11px] text-text-tertiary">
                                  {t("adminUsers.qcm24hActivity", {
                                    opened: row.openedQuestions24h.toLocaleString(localeFor(lang)),
                                    answered: row.answeredQuestions24h.toLocaleString(localeFor(lang)),
                                  })}
                                </p>
                              </td>

                              <td className="whitespace-nowrap px-4 py-3.5 align-top text-caption text-text-secondary tabular-nums">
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

                              <td className="px-4 py-3.5 align-top text-right">
                                {renderTidyActions(row, { flipUp })}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </Card>

                {/* Mobile Cards (zero horizontal scroll) */}
                <div className="space-y-3 lg:hidden">
                  {users.map((row) => {
                    const displayName = row.fullName || row.name;
                    const roleList = row.roles.length > 0 ? row.roles : [row.role];
                    const isCopied = copiedPhoneId === row.id;
                    return (
                      <Card key={row.id} className="rounded-2xl space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <div
                              aria-hidden
                              className={cx(
                                "flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-caption font-bold ring-1",
                                avatarGradientClass(roleList)
                              )}
                            >
                              {getInitials(displayName, row.email)}
                            </div>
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
                                <p className="truncate text-caption text-text-tertiary">
                                  {[row.facultyName, row.yearLabel].filter(Boolean).join(" · ")}
                                </p>
                              ) : null}
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-col items-end gap-0.5">
                            <span
                              className={cx(
                                "rounded-pill border px-2 py-0.5 text-[11px] font-semibold",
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
                                  "rounded-pill border px-2 py-0.5 text-[11px] font-medium",
                                  row.emailVerifiedAt
                                    ? "border-success/40 bg-success/15 text-success"
                                    : "border-warning/40 bg-warning/15 text-warning"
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
                              onClick={() => void handleCopyPhone(row.id, row.phone!)}
                              title={t("adminUsers.copyPhone")}
                              className="inline-flex items-center gap-1.5 rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-primary tabular-nums transition active:scale-[0.98]"
                            >
                              <span>{row.phone}</span>
                              {isCopied ? (
                                <span className="text-[11px] font-semibold text-success">
                                  {t("adminUsers.copiedShort")}
                                </span>
                              ) : null}
                            </button>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {roleList.map((r) => (
                            <span
                              key={r}
                              className={cx(
                                "rounded-pill border px-2 py-0.5 text-[11px] font-medium",
                                roleBadgeClass(r)
                              )}
                            >
                              {r}
                            </span>
                          ))}
                          <span
                            className={cx(
                              "rounded-pill border px-2 py-0.5 text-[11px] font-medium",
                              row.plan
                                ? "border-success/40 bg-success/15 text-success"
                                : "border-border bg-surface-2 text-text-secondary"
                            )}
                          >
                            {row.plan ?? t("adminUsers.planFree")}
                          </span>
                          <span className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-[11px] text-text-secondary tabular-nums">
                            {t("adminUsers.qcm24hActivity", {
                              opened: row.openedQuestions24h.toLocaleString(localeFor(lang)),
                              answered: row.answeredQuestions24h.toLocaleString(localeFor(lang)),
                            })}
                          </span>
                          {row.qcmBlockedAt ? (
                            <span
                              title={row.qcmBlockedReason ?? t("adminUsers.qcmBlockedBadge")}
                              className="rounded-pill border border-danger/50 bg-danger/15 px-2 py-0.5 text-[11px] font-semibold text-danger"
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
                          {renderMobileActions(row)}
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

      <Modal
        open={Boolean(revokeTarget)}
        onClose={() => {
          if (busyUserId !== revokeTarget?.id) {
            setRevokeTarget(null);
            setRevokeReason("");
            setRevokeError(null);
          }
        }}
        title={t("adminUsers.revokeModalTitle")}
        footer={
          revokeTarget ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busyUserId === revokeTarget.id}
                onClick={() => {
                  setRevokeTarget(null);
                  setRevokeReason("");
                  setRevokeError(null);
                }}
              >
                {t("common.cancel")}
              </Button>
              <button
                type="button"
                disabled={busyUserId === revokeTarget.id}
                onClick={() => void handleConfirmRevokeGrants()}
                className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-danger px-5 text-meta font-semibold text-on-accent transition hover:brightness-110 disabled:opacity-50"
              >
                {busyUserId === revokeTarget.id ? t("common.loading") : t("adminUsers.revokeConfirm")}
              </button>
            </>
          ) : null
        }
      >
        {revokeTarget ? (
          <div className="flex flex-col gap-4">
            <p className="text-meta text-text-secondary">
              {t("adminUsers.revokeModalDesc", {
                user:
                  revokeTarget.fullName ||
                  revokeTarget.name ||
                  revokeTarget.email ||
                  revokeTarget.id,
              })}
            </p>
            <Input
              id="admin-users-revoke-reason"
              label={t("adminUsers.revokeReasonLabel")}
              maxLength={500}
              value={revokeReason}
              onChange={(e) => setRevokeReason(e.target.value)}
            />
            {revokeError ? <ErrorState message={revokeError} /> : null}
          </div>
        ) : null}
      </Modal>
    </PageShell>
  );
}

export default function AdminUsersPage() {
  return (
    <Suspense fallback={null}>
      <AdminUsersPageContent />
    </Suspense>
  );
}
