"use client";

import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingSkeleton,
  PageShell,
  useToast,
} from "@/components";

interface AdminStaffUser {
  id: string;
  fullName: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  roles: string[];
}

interface AdminUsersLookupResponse {
  users: AdminStaffUser[];
}

const ACTIVE_STAFF_ROLES = [
  "support_agent",
  "moderator",
  "instructor",
  "academic_reviewer",
  "admin",
  "super_admin",
] as const;

type StaffRole = (typeof ACTIVE_STAFF_ROLES)[number];
type FilterGroup =
  | "all"
  | "admins"
  | "support_agent"
  | "moderator"
  | "academic_reviewer"
  | "instructor";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENSITIVE_GRANT_ROLES = new Set<string>(["admin", "super_admin"]);
const ACTIVE_STAFF_ROLE_SET = new Set<string>(ACTIVE_STAFF_ROLES);

function canManageRoles(roles: string[] | undefined): boolean {
  if (!roles) return false;
  return roles.includes("admin") || roles.includes("super_admin");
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

function primaryRoleOf(roles: string[]): string {
  const priority = [
    "super_admin",
    "admin",
    "moderator",
    "support_agent",
    "academic_reviewer",
    "instructor",
  ];
  for (const r of priority) {
    if (roles.includes(r)) return r;
  }
  return roles[0] ?? "student_free";
}

function avatarGradientClass(roles: string[]): string {
  const top = primaryRoleOf(roles);
  switch (top) {
    case "super_admin":
      return "from-amber-500/25 via-emerald-500/20 to-teal-500/25 text-amber-800 dark:text-amber-200 ring-amber-500/35";
    case "admin":
      return "from-violet-500/25 to-purple-500/20 text-violet-800 dark:text-violet-200 ring-violet-500/35";
    case "support_agent":
      return "from-blue-500/25 to-sky-500/20 text-blue-800 dark:text-blue-200 ring-blue-500/35";
    case "moderator":
      return "from-rose-500/25 to-pink-500/20 text-rose-800 dark:text-rose-200 ring-rose-500/35";
    case "academic_reviewer":
      return "from-teal-500/25 to-emerald-500/20 text-teal-800 dark:text-teal-200 ring-teal-500/35";
    case "instructor":
      return "from-indigo-500/25 to-blue-500/20 text-indigo-800 dark:text-indigo-200 ring-indigo-500/35";
    default:
      return "from-surface-3 to-surface-2 text-text-secondary ring-border";
  }
}

function rolePillClass(role: string): string {
  switch (role) {
    case "super_admin":
      return "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300";
    case "admin":
      return "border-violet-500/40 bg-violet-500/15 text-violet-800 dark:text-violet-300";
    case "support_agent":
      return "border-blue-500/40 bg-blue-500/15 text-blue-800 dark:text-blue-300";
    case "moderator":
      return "border-rose-500/40 bg-rose-500/15 text-rose-800 dark:text-rose-300";
    case "academic_reviewer":
      return "border-teal-500/40 bg-teal-500/15 text-teal-800 dark:text-teal-300";
    case "instructor":
      return "border-indigo-500/40 bg-indigo-500/15 text-indigo-800 dark:text-indigo-300";
    default:
      return "border-border bg-surface-2 text-text-secondary";
  }
}

function roleIconBgClass(role: StaffRole, active: boolean): string {
  if (active) {
    return "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300";
  }
  switch (role) {
    case "super_admin":
      return "bg-amber-500/15 text-amber-700 dark:text-amber-300";
    case "admin":
      return "bg-violet-500/15 text-violet-700 dark:text-violet-300";
    case "support_agent":
      return "bg-blue-500/15 text-blue-700 dark:text-blue-300";
    case "moderator":
      return "bg-rose-500/15 text-rose-700 dark:text-rose-300";
    case "academic_reviewer":
      return "bg-teal-500/15 text-teal-700 dark:text-teal-300";
    case "instructor":
      return "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300";
  }
}

function statusBadgeClass(status: string): string {
  if (status === "active") return "border-success/40 bg-success/10 text-success";
  if (status === "suspended") return "border-warning/40 bg-warning/10 text-warning";
  return "border-danger/40 bg-danger/10 text-danger";
}

function RoleIcon({ role }: { role: StaffRole }): ReactNode {
  switch (role) {
    case "support_agent":
      return (
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
          <path d="M4 11V9a6 6 0 1 1 12 0v2" strokeLinecap="round" />
          <rect x="2.5" y="10.5" width="3" height="5" rx="1.2" />
          <rect x="14.5" y="10.5" width="3" height="5" rx="1.2" />
          <path d="M14.5 15.5a2.5 2.5 0 0 1-2.5 2h-2" strokeLinecap="round" />
        </svg>
      );
    case "moderator":
      return (
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
          <path d="M10 2.5 4 5v4.5c0 4 2.6 6.8 6 8 3.4-1.2 6-4 6-8V5l-6-2.5Z" strokeLinejoin="round" />
          <path d="M10 7v3.5m0 2.5h.01" strokeLinecap="round" />
        </svg>
      );
    case "instructor":
      return (
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
          <path d="M3 6.5 10 3l7 3.5-7 3.5-7-3.5Z" strokeLinejoin="round" />
          <path d="M5.5 8v4.5c0 1.4 2 2.5 4.5 2.5s4.5-1.1 4.5-2.5V8" strokeLinecap="round" />
        </svg>
      );
    case "academic_reviewer":
      return (
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
          <path d="M5 3.5h8.5L16 6v10.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1Z" strokeLinejoin="round" />
          <path d="M7.5 11.5 9.3 13.3 13 9.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "admin":
      return (
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
          <circle cx="10" cy="10" r="2.5" />
          <path
            d="M10 3v1.8m0 10.4V17m7-7h-1.8M4.8 10H3m11.95-4.95-1.27 1.27M6.32 13.68l-1.27 1.27m9.9 0-1.27-1.27M6.32 6.32 5.05 5.05"
            strokeLinecap="round"
          />
        </svg>
      );
    case "super_admin":
      return (
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
          <path d="M3.5 14.5 5 6.5l5 3.5 5-3.5 1.5 8h-13Z" strokeLinejoin="round" />
          <path d="M4.5 17h11" strokeLinecap="round" />
        </svg>
      );
  }
}

function AdminRolesPageContent() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const toast = useToast();
  const searchParams = useSearchParams();

  const canFetch = isHydrated && !!user;
  const allowed = canManageRoles(user?.roles);
  const viewerIsSuperAdmin = Boolean(user?.roles?.includes("super_admin"));

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const editorSectionRef = useRef<HTMLDivElement | null>(null);
  const scrolledDeepLinkRef = useRef<string | null>(null);

  // Deep-link ?userId=<uuid> from /admin/users via useSearchParams (SSR + client-nav safe)
  const rawUrlUserId = searchParams.get("userId")?.trim() ?? "";
  const urlUserId = UUID_RE.test(rawUrlUserId) ? rawUrlUserId : "";
  const [manualUserId, setManualUserId] = useState<string | null>(null);
  const [pickedUser, setPickedUser] = useState<AdminStaffUser | null>(null);
  const [rolesOverride, setRolesOverride] = useState<{ userId: string; roles: string[] } | null>(
    null
  );

  const effectiveUserId = manualUserId !== null ? manualUserId : urlUserId;

  // Filter strip state
  const [roleFilter, setRoleFilter] = useState<FilterGroup>("all");

  // Staff Directory at top
  const staffRes = useApiResource<AdminUsersLookupResponse>(
    allowed && canFetch ? "/admin/users?staffOnly=1&limit=50" : null
  );
  const staffMembers = useMemo(() => staffRes.data?.users ?? [], [staffRes.data]);

  // Deep-link / selected user loader
  const deepLinkRes = useApiResource<AdminUsersLookupResponse>(
    allowed && canFetch && effectiveUserId
      ? `/admin/users?userId=${encodeURIComponent(effectiveUserId)}&limit=1`
      : null
  );

  const selectedUser = useMemo<AdminStaffUser | null>(() => {
    const base =
      (pickedUser && pickedUser.id === effectiveUserId ? pickedUser : null) ??
      deepLinkRes.data?.users?.[0] ??
      pickedUser ??
      null;
    if (!base) return null;
    if (rolesOverride && rolesOverride.userId === base.id) {
      return { ...base, roles: rolesOverride.roles };
    }
    const freshFromStaff = staffMembers.find((m) => m.id === base.id);
    if (freshFromStaff) return freshFromStaff;
    return base;
  }, [pickedUser, effectiveUserId, deepLinkRes.data, rolesOverride, staffMembers]);

  // Smoothly scroll Role Editor into view when arriving via ?userId=
  useEffect(() => {
    if (!urlUserId || manualUserId !== null) return;
    if (selectedUser && selectedUser.id === urlUserId && scrolledDeepLinkRef.current !== urlUserId) {
      scrolledDeepLinkRef.current = urlUserId;
      editorSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [urlUserId, manualUserId, selectedUser]);

  // Filter counts & filtered staff members
  const filterCounts = useMemo(() => {
    let admins = 0;
    let support = 0;
    let moderators = 0;
    let reviewers = 0;
    let instructors = 0;
    for (const m of staffMembers) {
      if (m.roles.includes("admin") || m.roles.includes("super_admin")) admins += 1;
      if (m.roles.includes("support_agent")) support += 1;
      if (m.roles.includes("moderator")) moderators += 1;
      if (m.roles.includes("academic_reviewer")) reviewers += 1;
      if (m.roles.includes("instructor")) instructors += 1;
    }
    return {
      all: staffMembers.length,
      admins,
      support_agent: support,
      moderator: moderators,
      academic_reviewer: reviewers,
      instructor: instructors,
    };
  }, [staffMembers]);

  const filteredStaff = useMemo(() => {
    if (roleFilter === "all") return staffMembers;
    if (roleFilter === "admins") {
      return staffMembers.filter(
        (m) => m.roles.includes("admin") || m.roles.includes("super_admin")
      );
    }
    return staffMembers.filter((m) => m.roles.includes(roleFilter));
  }, [staffMembers, roleFilter]);

  // Spotlight live search (debounced 250ms, min 2 chars)
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const searchRes = useApiResource<AdminUsersLookupResponse>(
    allowed && canFetch && debouncedSearch.length >= 2
      ? `/admin/users?search=${encodeURIComponent(debouncedSearch)}&limit=10`
      : null
  );
  const searchResults = useMemo(() => searchRes.data?.users ?? [], [searchRes.data]);

  // Mutation & confirm dialog state
  const [pendingGrant, setPendingGrant] = useState<{
    target: AdminStaffUser;
    role: StaffRole;
  } | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<{
    target: AdminStaffUser;
    role: string;
  } | null>(null);
  const [busyRoleKey, setBusyRoleKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  function roleTitle(role: StaffRole): string {
    switch (role) {
      case "support_agent":
        return t("admin.roleNameSupportAgent");
      case "moderator":
        return t("admin.roleNameModerator");
      case "instructor":
        return t("admin.roleNameInstructor");
      case "academic_reviewer":
        return t("admin.roleNameAcademicReviewer");
      case "admin":
        return t("admin.roleNameAdmin");
      case "super_admin":
        return t("admin.roleNameSuperAdmin");
    }
  }

  function roleDescription(role: StaffRole): string {
    switch (role) {
      case "support_agent":
        return t("admin.roleDescSupportAgent");
      case "moderator":
        return t("admin.roleDescModerator");
      case "academic_reviewer":
        return t("admin.roleDescAcademicReviewer");
      case "instructor":
        return t("admin.roleDescInstructor");
      case "admin":
        return t("admin.roleDescAdmin");
      case "super_admin":
        return t("admin.roleDescSuperAdmin");
    }
  }

  function statusLabel(status: string): string {
    if (status === "active") return t("adminUsers.statusActive");
    if (status === "suspended") return t("adminUsers.statusSuspended");
    if (status === "deleted") return t("adminUsers.statusDeleted");
    return status;
  }

  function isRevokeProtected(targetUserId: string, role: string): {
    blocked: boolean;
    reason?: string;
  } {
    const isSelf = Boolean(user && targetUserId === user.id);
    if (isSelf && (role === "admin" || role === "super_admin")) {
      return { blocked: true, reason: t("admin.selfRevokeBlocked") };
    }
    if (role === "super_admin" && !viewerIsSuperAdmin) {
      return { blocked: true, reason: t("admin.rolesSuperAdminOnly") };
    }
    return { blocked: false };
  }

  function selectUserForEditor(member: AdminStaffUser, shouldScroll = false) {
    setManualUserId(member.id);
    setPickedUser(member);
    setRolesOverride(null);
    setActionError(null);
    if (shouldScroll) {
      editorSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function focusAddMemberSearch() {
    searchInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 220);
  }

  async function executeGrant(target: AdminStaffUser, role: StaffRole) {
    setActionError(null);
    setBusyRoleKey(`${target.id}:${role}`);
    try {
      const res = await apiFetch<{ user: { id: string; roles: string[] } }>(
        `/admin/users/${target.id}/roles`,
        {
          method: "POST",
          body: JSON.stringify({ roleName: role }),
        }
      );
      if (selectedUser && selectedUser.id === target.id) {
        setRolesOverride({ userId: target.id, roles: res.user.roles });
      }
      setPendingGrant(null);
      toast.success({ title: t("admin.rolesGrantSuccess", { role }) });
      void staffRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("auth.genericError");
      setActionError(msg);
      toast.error({ title: t("admin.rolesGrant"), description: msg });
    } finally {
      setBusyRoleKey(null);
    }
  }

  async function executeRevoke() {
    if (!pendingRevoke) return;
    const { target, role } = pendingRevoke;
    setActionError(null);
    setBusyRoleKey(`${target.id}:${role}`);
    try {
      const res = await apiFetch<{ user: { id: string; roles: string[] } }>(
        `/admin/users/${target.id}/roles/${role}`,
        { method: "DELETE" }
      );
      if (selectedUser && selectedUser.id === target.id) {
        setRolesOverride({ userId: target.id, roles: res.user.roles });
      }
      setPendingRevoke(null);
      toast.success({ title: t("admin.rolesRevokeSuccess", { role }) });
      void staffRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("auth.genericError");
      setActionError(msg);
      toast.error({ title: t("admin.rolesRevoke"), description: msg });
    } finally {
      setBusyRoleKey(null);
    }
  }

  function handleRoleCardClick(role: StaffRole) {
    if (!selectedUser || busyRoleKey !== null) return;
    const hasRole = selectedUser.roles.includes(role);
    if (hasRole) {
      const guard = isRevokeProtected(selectedUser.id, role);
      if (guard.blocked) return;
      setActionError(null);
      setPendingRevoke({ target: selectedUser, role });
      return;
    }

    if (role === "super_admin" && !viewerIsSuperAdmin) return;

    if (SENSITIVE_GRANT_ROLES.has(role)) {
      setActionError(null);
      setPendingGrant({ target: selectedUser, role });
    } else {
      void executeGrant(selectedUser, role);
    }
  }

  const filterPills: Array<{ key: FilterGroup; label: string; dotClass: string }> = [
    { key: "all", label: t("admin.rolesFilterAll"), dotClass: "bg-emerald-500" },
    { key: "admins", label: t("admin.rolesFilterAdmins"), dotClass: "bg-violet-500" },
    { key: "support_agent", label: t("admin.rolesFilterSupport"), dotClass: "bg-blue-500" },
    { key: "moderator", label: t("admin.rolesFilterModerators"), dotClass: "bg-rose-500" },
    { key: "academic_reviewer", label: t("admin.rolesFilterReviewers"), dotClass: "bg-teal-500" },
    { key: "instructor", label: t("admin.rolesFilterInstructors"), dotClass: "bg-indigo-500" },
  ];

  const visibleRoleCards = useMemo<StaffRole[]>(() => {
    return ACTIVE_STAFF_ROLES.filter((role) => {
      if (role !== "super_admin") return true;
      return viewerIsSuperAdmin || Boolean(selectedUser?.roles.includes("super_admin"));
    });
  }, [viewerIsSuperAdmin, selectedUser]);

  const legacyRolesOnSelected = useMemo(() => {
    if (!selectedUser) return [];
    return selectedUser.roles.filter((r) => !ACTIVE_STAFF_ROLE_SET.has(r));
  }, [selectedUser]);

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
          {/* 1. Hero Header Card */}
          <Card className="relative overflow-hidden border-border bg-gradient-to-br from-surface-1 via-surface-1 to-emerald-500/[0.06]">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-card border border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                  <svg
                    viewBox="0 0 24 24"
                    className="h-6 w-6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    aria-hidden
                  >
                    <path
                      d="M12 3 4.5 6v5.25c0 4.9 3.2 8.4 7.5 9.75 4.3-1.35 7.5-4.85 7.5-9.75V6L12 3Z"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M9.2 12.2 11.1 14l3.8-4.1"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="font-display text-h2 font-bold text-text-primary">
                      {t("admin.rolesStudioTitle")}
                    </h1>
                    <span className="rounded-pill border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 text-caption font-semibold text-emerald-700 tabular-nums dark:text-emerald-300">
                      {t("admin.rolesStaffCount", { count: String(staffMembers.length) })}
                    </span>
                  </div>
                  <p className="max-w-2xl text-meta text-text-secondary">
                    {t("admin.rolesStudioSubtitle")}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={staffRes.isLoading}
                  onClick={() => void staffRes.refetch()}
                >
                  {t("adminUsers.refresh")}
                </Button>
                <Button type="button" size="sm" variant="primary" onClick={focusAddMemberSearch}>
                  {t("admin.rolesAddMember")}
                </Button>
              </div>
            </div>
          </Card>

          {/* 2. Interactive Role Filter Strip */}
          <div
            role="tablist"
            aria-label={t("admin.rolesStaffTitle")}
            className="flex items-center gap-2 overflow-x-auto pb-1"
          >
            {filterPills.map((pill) => {
              const active = roleFilter === pill.key;
              const count = filterCounts[pill.key];
              return (
                <button
                  key={pill.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setRoleFilter(pill.key)}
                  className={cx(
                    "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-pill border px-3.5 py-1.5 text-caption font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                    active
                      ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-800 shadow-sm dark:text-emerald-200"
                      : "border-border bg-surface-1 text-text-secondary hover:border-border-strong hover:bg-surface-2 hover:text-text-primary"
                  )}
                >
                  <span aria-hidden className={cx("h-2 w-2 rounded-full", pill.dotClass)} />
                  <span>{pill.label}</span>
                  <span
                    className={cx(
                      "rounded-pill px-1.5 py-0.5 text-[11px] tabular-nums",
                      active
                        ? "bg-emerald-500/20 text-emerald-900 dark:text-emerald-100"
                        : "bg-surface-2 text-text-tertiary"
                    )}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* 3. Modern Staff Directory Card Grid */}
          <section aria-label={t("admin.rolesStaffTitle")} className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-h3 font-semibold text-text-primary">
                {t("admin.rolesStaffTitle")}
              </h2>
              <span className="text-caption text-text-tertiary tabular-nums">
                {filteredStaff.length} / {staffMembers.length}
              </span>
            </div>

            {staffRes.isLoading && !staffRes.data ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <LoadingSkeleton className="h-40 w-full rounded-card" />
                <LoadingSkeleton className="h-40 w-full rounded-card" />
              </div>
            ) : staffRes.error ? (
              <ErrorState message={staffRes.error} onRetry={() => void staffRes.refetch()} />
            ) : filteredStaff.length === 0 ? (
              <Card>
                <p className="text-meta text-text-secondary">
                  {roleFilter === "all"
                    ? t("admin.rolesStaffEmpty")
                    : t("admin.rolesFilterEmpty")}
                </p>
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {filteredStaff.map((member) => {
                  const displayName = member.fullName || member.name || t("adminUsers.noName");
                  const isYou = Boolean(user && member.id === user.id);
                  const isSystem = member.email === "seed-author@hamame.dz";
                  const isSelected = selectedUser?.id === member.id;

                  return (
                    <Card
                      key={member.id}
                      className={cx(
                        "flex flex-col justify-between gap-4 transition",
                        isSelected
                          ? "border-emerald-500/50 ring-1 ring-emerald-500/25"
                          : "hover:border-border-strong"
                      )}
                    >
                      <div className="space-y-3">
                        {/* Identity row */}
                        <div className="flex items-start gap-3">
                          <div
                            aria-hidden
                            className={cx(
                              "flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-meta font-bold ring-1",
                              avatarGradientClass(member.roles)
                            )}
                          >
                            {getInitials(displayName, member.email)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="truncate text-body font-semibold text-text-primary">
                                {displayName}
                              </p>
                              {isYou ? (
                                <span className="rounded-pill border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  {t("admin.rolesBadgeYou")}
                                </span>
                              ) : null}
                              {isSystem ? (
                                <span className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-text-tertiary">
                                  {t("admin.rolesBadgeSystem")}
                                </span>
                              ) : null}
                            </div>
                            <p className="truncate text-caption text-text-secondary">
                              {member.email ?? member.phone ?? member.id}
                            </p>
                          </div>
                        </div>

                        {/* Role pills with direct 1-click × revoke */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {member.roles.map((role) => {
                            const guard = isRevokeProtected(member.id, role);
                            return (
                              <span
                                key={role}
                                className={cx(
                                  "inline-flex items-center gap-1 rounded-pill border px-2.5 py-1 text-caption font-medium sm:py-0.5",
                                  rolePillClass(role)
                                )}
                              >
                                <span>{role}</span>
                                {guard.blocked ? (
                                  <span
                                    title={guard.reason}
                                    aria-label={guard.reason}
                                    className="ml-0.5 inline-flex items-center opacity-70"
                                  >
                                    <svg
                                      viewBox="0 0 16 16"
                                      className="h-3 w-3"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.6"
                                      aria-hidden
                                    >
                                      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
                                      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
                                    </svg>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={busyRoleKey !== null}
                                    onClick={() => {
                                      setActionError(null);
                                      setPendingRevoke({ target: member, role });
                                    }}
                                    aria-label={`${t("admin.rolesRevoke")} ${role}`}
                                    title={t("admin.rolesRevoke")}
                                    className="ml-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full text-current opacity-75 transition hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15 sm:h-5 sm:w-5"
                                  >
                                    ×
                                  </button>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      </div>

                      {/* Card footer */}
                      <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                        <Button
                          type="button"
                          size="sm"
                          variant={isSelected ? "primary" : "outline"}
                          onClick={() => selectUserForEditor(member, true)}
                        >
                          {t("admin.rolesManageRolesBtn")}
                        </Button>
                        <Link
                          href={`/admin/users?search=${encodeURIComponent(
                            member.email || member.fullName || ""
                          )}`}
                          className="text-caption font-semibold text-text-secondary transition hover:text-text-primary"
                        >
                          {t("admin.rolesProfileLink")}
                        </Link>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </section>

          {/* 4. Spotlight Member Search + Visual Role Cards Editor */}
          <div className="grid grid-cols-1 gap-section-gap lg:grid-cols-12 lg:items-start">
            {/* Left (5 cols): Spotlight Member Search */}
            <Card
              as="section"
              aria-label={t("admin.rolesSpotlightTitle")}
              className="space-y-4 lg:col-span-5"
            >
              <div>
                <h2 className="font-display text-h3 font-semibold text-text-primary">
                  {t("admin.rolesSpotlightTitle")}
                </h2>
                <p className="mt-0.5 text-caption text-text-tertiary">
                  {t("admin.rolesSpotlightHint")}
                </p>
              </div>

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
                  ref={searchInputRef}
                  id="admin-roles-search"
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={t("adminUsers.searchPh")}
                  aria-label={t("adminUsers.searchLabel")}
                  className="w-full rounded-control border border-border bg-surface-1 py-2.5 pl-10 pr-3.5 text-base text-text-primary placeholder:text-text-tertiary transition focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 sm:text-body"
                />
              </div>

              {searchRes.isLoading ? (
                <div className="space-y-2">
                  <LoadingSkeleton className="h-14 w-full rounded-control" />
                  <LoadingSkeleton className="h-14 w-full rounded-control" />
                </div>
              ) : searchRes.error ? (
                <ErrorState message={searchRes.error} />
              ) : debouncedSearch.length < 2 ? (
                <p className="rounded-control border border-dashed border-border bg-surface-2/40 px-3.5 py-4 text-center text-caption text-text-tertiary">
                  {t("admin.rolesSpotlightIdle")}
                </p>
              ) : searchResults.length === 0 ? (
                <p className="text-meta text-text-secondary">{t("admin.rolesNoMatch")}</p>
              ) : (
                <ul className="space-y-2">
                  {searchResults.map((u) => {
                    const displayName = u.fullName || u.name || t("adminUsers.noName");
                    const isPicked = selectedUser?.id === u.id;
                    const staffChips = u.roles.filter((r) => ACTIVE_STAFF_ROLE_SET.has(r));
                    return (
                      <li key={u.id}>
                        <button
                          type="button"
                          onClick={() => selectUserForEditor(u, false)}
                          className={cx(
                            "flex w-full items-center gap-3 rounded-control border p-3 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                            isPicked
                              ? "border-emerald-500/50 bg-emerald-500/10"
                              : "border-border bg-surface-1 hover:border-border-strong hover:bg-surface-2/70"
                          )}
                        >
                          <div
                            aria-hidden
                            className={cx(
                              "flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-caption font-bold ring-1",
                              avatarGradientClass(u.roles)
                            )}
                          >
                            {getInitials(displayName, u.email)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-meta font-semibold text-text-primary">
                              {displayName}
                            </p>
                            <p className="truncate text-caption text-text-secondary">
                              {[u.email, u.phone].filter(Boolean).join(" · ") || u.id}
                            </p>
                            {staffChips.length > 0 ? (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {staffChips.map((r) => (
                                  <span
                                    key={r}
                                    className={cx(
                                      "rounded-pill border px-1.5 py-0.5 text-[11px] font-medium",
                                      rolePillClass(r)
                                    )}
                                  >
                                    {r}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>

            {/* Right (7 cols): Visual Role Permission Cards Editor */}
            <div ref={editorSectionRef} className="lg:col-span-7">
              <Card as="section" aria-label={t("admin.rolesManagerTitle")} className="space-y-5">
                {deepLinkRes.isLoading && !selectedUser ? (
                  <LoadingSkeleton className="h-56 w-full rounded-control" />
                ) : !selectedUser ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <div className="flex h-12 w-12 items-center justify-center rounded-full border border-border bg-surface-2 text-text-tertiary">
                      <svg
                        viewBox="0 0 24 24"
                        className="h-6 w-6"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        aria-hidden
                      >
                        <circle cx="12" cy="8" r="3.5" />
                        <path d="M5 19.5c.8-3.2 3.5-5 7-5s6.2 1.8 7 5" strokeLinecap="round" />
                      </svg>
                    </div>
                    <h2 className="mt-3 font-display text-h3 font-semibold text-text-primary">
                      {t("admin.rolesEmptyEditorTitle")}
                    </h2>
                    <p className="mt-1 max-w-md text-meta text-text-secondary">
                      {t("admin.rolesEmptyEditorDesc")}
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Selected User Header */}
                    <div className="flex flex-col gap-3 rounded-control border border-border bg-surface-2/50 p-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-center gap-3">
                        <div
                          aria-hidden
                          className={cx(
                            "flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-meta font-bold ring-1",
                            avatarGradientClass(selectedUser.roles)
                          )}
                        >
                          {getInitials(
                            selectedUser.fullName || selectedUser.name,
                            selectedUser.email
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="truncate text-body font-semibold text-text-primary">
                              {selectedUser.fullName ||
                                selectedUser.name ||
                                t("adminUsers.noName")}
                            </p>
                            <span
                              className={cx(
                                "rounded-pill border px-2 py-0.5 text-[11px] font-medium",
                                statusBadgeClass(selectedUser.status)
                              )}
                            >
                              {statusLabel(selectedUser.status)}
                            </span>
                          </div>
                          <p className="truncate text-caption text-text-secondary">
                            {[selectedUser.email, selectedUser.phone].filter(Boolean).join(" · ") ||
                              selectedUser.id}
                          </p>
                        </div>
                      </div>

                      <Link
                        href={`/admin/users?search=${encodeURIComponent(
                          selectedUser.email || selectedUser.fullName || ""
                        )}`}
                        className="shrink-0 text-caption font-semibold text-emerald-700 underline underline-offset-2 hover:text-emerald-600 dark:text-emerald-300 dark:hover:text-emerald-200"
                      >
                        {t("admin.rolesViewInUsers")}
                      </Link>
                    </div>

                    {/* Visual Role Permission Cards (2-col grid) */}
                    <div data-current-roles className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {visibleRoleCards.map((role) => {
                        const isActive = selectedUser.roles.includes(role);
                        const revokeGuard = isRevokeProtected(selectedUser.id, role);
                        const grantBlocked = role === "super_admin" && !viewerIsSuperAdmin;
                        const isLocked = isActive ? revokeGuard.blocked : grantBlocked;
                        const isBusy = busyRoleKey === `${selectedUser.id}:${role}`;

                        return (
                          <button
                            key={role}
                            type="button"
                            disabled={isLocked || busyRoleKey !== null}
                            title={isLocked ? revokeGuard.reason ?? t("admin.rolesSuperAdminOnly") : undefined}
                            onClick={() => handleRoleCardClick(role)}
                            className={cx(
                              "group flex flex-col gap-2.5 rounded-card border p-4 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                              isActive
                                ? "border-emerald-500/50 bg-emerald-500/[0.08] hover:bg-emerald-500/[0.12]"
                                : "border-border bg-surface-1 hover:border-border-strong hover:bg-surface-2/70",
                              isLocked ? "cursor-not-allowed opacity-75" : "cursor-pointer"
                            )}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2.5">
                                <span
                                  className={cx(
                                    "flex h-9 w-9 shrink-0 items-center justify-center rounded-control",
                                    roleIconBgClass(role, isActive)
                                  )}
                                >
                                  {isBusy ? (
                                    <span
                                      aria-hidden
                                      className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"
                                    />
                                  ) : (
                                    <RoleIcon role={role} />
                                  )}
                                </span>
                                <div className="min-w-0">
                                  <p className="text-meta font-semibold text-text-primary">
                                    {roleTitle(role)}
                                  </p>
                                  <p className="font-mono text-[11px] text-text-tertiary">{role}</p>
                                </div>
                              </div>

                              {isActive ? (
                                <span
                                  className={cx(
                                    "inline-flex shrink-0 items-center gap-1 rounded-pill border px-2 py-0.5 text-[11px] font-semibold",
                                    isLocked
                                      ? "border-border bg-surface-2 text-text-secondary"
                                      : "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  )}
                                >
                                  {isLocked ? (
                                    <>
                                      <svg
                                        viewBox="0 0 16 16"
                                        className="h-3 w-3"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="1.6"
                                        aria-hidden
                                      >
                                        <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
                                        <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
                                      </svg>
                                      <span>{t("admin.rolesCardLocked")}</span>
                                    </>
                                  ) : (
                                    <>
                                      <svg
                                        viewBox="0 0 16 16"
                                        className="h-3 w-3"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        aria-hidden
                                      >
                                        <path
                                          d="M3.5 8.5 6.5 11.5 12.5 4.5"
                                          strokeLinecap="round"
                                          strokeLinejoin="round"
                                        />
                                      </svg>
                                      <span>{t("admin.rolesCardActive")}</span>
                                    </>
                                  )}
                                </span>
                              ) : null}
                            </div>

                            <p className="text-caption leading-relaxed text-text-secondary">
                              {roleDescription(role)}
                            </p>
                          </button>
                        );
                      })}
                    </div>

                    {/* Legacy / non-staff roles still removable if present */}
                    {legacyRolesOnSelected.length > 0 ? (
                      <div className="space-y-2 border-t border-border pt-3">
                        <p className="text-caption font-medium text-text-tertiary">
                          {t("admin.rolesOtherRoles")}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {legacyRolesOnSelected.map((role) => (
                            <span
                              key={role}
                              className="inline-flex items-center gap-1.5 rounded-pill border border-border bg-surface-2 px-2.5 py-1 text-caption text-text-secondary sm:py-0.5"
                            >
                              <span>{role}</span>
                              <button
                                type="button"
                                disabled={busyRoleKey !== null}
                                onClick={() => {
                                  setActionError(null);
                                  setPendingRevoke({ target: selectedUser, role });
                                }}
                                aria-label={`${t("admin.rolesRevoke")} ${role}`}
                                title={t("admin.rolesRevoke")}
                                className="inline-flex h-6 w-6 items-center justify-center rounded-full opacity-75 transition hover:bg-surface-3 hover:opacity-100 sm:h-5 sm:w-5"
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {actionError ? <ErrorState message={actionError} /> : null}
                  </>
                )}
              </Card>
            </div>
          </div>

          {/* Confirm Grant Dialog (admin / super_admin only) */}
          <ConfirmDialog
            open={pendingGrant !== null}
            title={t("admin.rolesGrant")}
            description={
              pendingGrant ? t("admin.rolesGrantConfirm", { role: pendingGrant.role }) : undefined
            }
            confirmLabel={t("admin.rolesGrantGo")}
            cancelLabel={t("common.cancel")}
            isConfirming={busyRoleKey !== null}
            confirmError={actionError}
            onConfirm={() => {
              if (pendingGrant) {
                void executeGrant(pendingGrant.target, pendingGrant.role);
              }
            }}
            onCancel={() => {
              setPendingGrant(null);
              setActionError(null);
            }}
          />

          {/* Confirm Revoke Dialog */}
          <ConfirmDialog
            open={pendingRevoke !== null}
            title={t("admin.rolesRevoke")}
            description={
              pendingRevoke
                ? t("admin.rolesRevokeConfirm", { role: pendingRevoke.role })
                : undefined
            }
            confirmLabel={t("admin.rolesRevokeGo")}
            cancelLabel={t("common.cancel")}
            tone="danger"
            isConfirming={busyRoleKey !== null}
            confirmError={actionError}
            onConfirm={() => void executeRevoke()}
            onCancel={() => {
              setPendingRevoke(null);
              setActionError(null);
            }}
          />
        </div>
      )}
    </PageShell>
  );
}

export default function AdminRolesPage() {
  return (
    <Suspense fallback={null}>
      <AdminRolesPageContent />
    </Suspense>
  );
}
