"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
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
  Input,
  LoadingSkeleton,
  PageShell,
  Select,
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
  "academic_reviewer",
  "instructor",
  "admin",
  "super_admin",
] as const;

type StaffRole = (typeof ACTIVE_STAFF_ROLES)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function canManageRoles(roles: string[] | undefined): boolean {
  if (!roles) return false;
  return roles.includes("admin") || roles.includes("super_admin");
}

function roleBadgeClass(role: string): string {
  if (role === "super_admin" || role === "admin") {
    return "border-accent-primary/40 bg-accent-primary/15 text-accent-soft";
  }
  if (
    role === "instructor" ||
    role === "academic_reviewer" ||
    role === "moderator" ||
    role === "support_agent"
  ) {
    return "border-accent-secondary/40 bg-accent-secondary/15 text-accent-soft";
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

export default function AdminRolesPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const toast = useToast();

  const canFetch = isHydrated && !!user;
  const allowed = canManageRoles(user?.roles);
  const viewerIsSuperAdmin = Boolean(user?.roles?.includes("super_admin"));

  // Deep-link ?userId=<uuid> from /admin/users
  const [deepLinkUserId] = useState<string | null>(() => readUuidQueryParam("userId"));
  const [pickedUser, setPickedUser] = useState<AdminStaffUser | null>(null);
  const [rolesOverride, setRolesOverride] = useState<{ userId: string; roles: string[] } | null>(
    null
  );

  // Staff Directory at top
  const staffRes = useApiResource<AdminUsersLookupResponse>(
    allowed && canFetch ? "/admin/users?staffOnly=1&limit=50" : null
  );
  const staffMembers = useMemo(() => staffRes.data?.users ?? [], [staffRes.data]);

  // Deep-link user loader
  const deepLinkRes = useApiResource<AdminUsersLookupResponse>(
    allowed && canFetch && deepLinkUserId
      ? `/admin/users?userId=${encodeURIComponent(deepLinkUserId)}&limit=1`
      : null
  );

  const selectedUser = useMemo<AdminStaffUser | null>(() => {
    const base = pickedUser ?? deepLinkRes.data?.users?.[0] ?? null;
    if (!base) return null;
    if (rolesOverride && rolesOverride.userId === base.id) {
      return { ...base, roles: rolesOverride.roles };
    }
    return base;
  }, [pickedUser, deepLinkRes.data, rolesOverride]);

  // Debounced live admin user search (name, email, phone)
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

  // Role Manager actions
  const grantableRoles = useMemo<StaffRole[]>(
    () =>
      ACTIVE_STAFF_ROLES.filter(
        (role) => role !== "super_admin" || viewerIsSuperAdmin
      ),
    [viewerIsSuperAdmin]
  );

  const [grantName, setGrantName] = useState<StaffRole>("support_agent");
  const [confirmGrant, setConfirmGrant] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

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

  function selectUser(u: AdminStaffUser) {
    setPickedUser(u);
    setRolesOverride(null);
    setRevokeTarget(null);
    setActionError(null);
  }

  async function handleGrant() {
    if (!selectedUser) return;
    setActionError(null);
    setWorking(true);
    try {
      const res = await apiFetch<{ user: { id: string; roles: string[] } }>(
        `/admin/users/${selectedUser.id}/roles`,
        {
          method: "POST",
          body: JSON.stringify({ roleName: grantName }),
        }
      );
      setRolesOverride({ userId: selectedUser.id, roles: res.user.roles });
      setConfirmGrant(false);
      toast.success({
        title: t("admin.rolesGrantSuccess", { role: grantName }),
      });
      void staffRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("auth.genericError");
      setActionError(msg);
      toast.error({ title: t("admin.rolesGrant"), description: msg });
    } finally {
      setWorking(false);
    }
  }

  async function handleRevoke() {
    if (!selectedUser || !revokeTarget) return;
    setActionError(null);
    setWorking(true);
    try {
      const res = await apiFetch<{ user: { id: string; roles: string[] } }>(
        `/admin/users/${selectedUser.id}/roles/${revokeTarget}`,
        { method: "DELETE" }
      );
      setRolesOverride({ userId: selectedUser.id, roles: res.user.roles });
      const revoked = revokeTarget;
      setRevokeTarget(null);
      toast.success({
        title: t("admin.rolesRevokeSuccess", { role: revoked }),
      });
      void staffRes.refetch();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("auth.genericError");
      setActionError(msg);
      toast.error({ title: t("admin.rolesRevoke"), description: msg });
    } finally {
      setWorking(false);
    }
  }

  const isSelf = Boolean(user && selectedUser && selectedUser.id === user.id);

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      title={t("admin.roles")}
      description={t("admin.rolesSubtitle")}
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
          {/* Team / Staff Directory */}
          <Card as="section" aria-label={t("admin.rolesStaffTitle")} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-h3 font-semibold text-text-primary">
                  {t("admin.rolesStaffTitle")}
                </h2>
                <p className="text-caption text-text-tertiary">
                  {t("admin.rolesStaffSubtitle")}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={staffRes.isLoading}
                onClick={() => void staffRes.refetch()}
              >
                {t("adminUsers.refresh")}
              </Button>
            </div>

            {staffRes.isLoading && !staffRes.data ? (
              <LoadingSkeleton className="h-28 w-full rounded-control" />
            ) : staffRes.error ? (
              <ErrorState message={staffRes.error} onRetry={() => void staffRes.refetch()} />
            ) : staffMembers.length === 0 ? (
              <p className="text-meta text-text-secondary">{t("admin.rolesStaffEmpty")}</p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {staffMembers.map((member) => {
                  const displayName = member.fullName || member.name || t("adminUsers.noName");
                  const isSelected = selectedUser?.id === member.id;
                  return (
                    <div
                      key={member.id}
                      className={cx(
                        "flex flex-col justify-between gap-3 rounded-control border p-3.5 transition",
                        isSelected
                          ? "border-accent-primary bg-accent-primary/5"
                          : "border-border bg-surface-1 hover:border-border-strong"
                      )}
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-body font-semibold text-text-primary">
                              {displayName}
                            </p>
                            <p className="truncate text-caption text-text-secondary">
                              {member.email ?? member.phone ?? member.id}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant={isSelected ? "primary" : "outline"}
                            onClick={() => selectUser(member)}
                            className="shrink-0"
                          >
                            {t("admin.rolesManageBtn")}
                          </Button>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {member.roles.map((r) => (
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
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Two-column workspace: Live Search + Role Manager */}
          <div className="grid gap-section-gap lg:grid-cols-2 lg:items-start">
            {/* Live Admin User Search */}
            <Card as="section" aria-label={t("admin.rolesLookup")} className="space-y-4">
              <div>
                <h2 className="font-display text-h3 font-semibold text-text-primary">
                  {t("admin.rolesLookup")}
                </h2>
                <p className="mt-0.5 text-caption text-text-tertiary">
                  {t("admin.rolesLiveSearchHint")}
                </p>
              </div>

              <Input
                id="admin-roles-search"
                label={t("adminUsers.searchLabel")}
                placeholder={t("adminUsers.searchPh")}
                value={searchInput}
                className="text-base sm:text-body"
                onChange={(e) => setSearchInput(e.target.value)}
              />

              {searchRes.isLoading ? (
                <LoadingSkeleton className="h-16 w-full rounded-control" />
              ) : searchRes.error ? (
                <ErrorState message={searchRes.error} />
              ) : debouncedSearch.length >= 2 && searchResults.length === 0 ? (
                <p className="text-meta text-text-secondary">{t("admin.rolesNoMatch")}</p>
              ) : searchResults.length > 0 ? (
                <ul className="space-y-2">
                  {searchResults.map((u) => {
                    const displayName = u.fullName || u.name || t("adminUsers.noName");
                    const isPicked = selectedUser?.id === u.id;
                    return (
                      <li key={u.id}>
                        <button
                          type="button"
                          onClick={() => selectUser(u)}
                          className={cx(
                            "flex w-full flex-col gap-1.5 rounded-control border p-3 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                            isPicked
                              ? "border-accent-primary bg-accent-primary/10"
                              : "border-border bg-surface-1 hover:bg-surface-2"
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-body font-medium text-text-primary">
                              {displayName}
                            </span>
                            <span
                              className={cx(
                                "shrink-0 rounded-pill border px-2 py-0.5 text-caption font-medium",
                                statusBadgeClass(u.status)
                              )}
                            >
                              {statusLabel(u.status)}
                            </span>
                          </div>
                          <p className="truncate text-caption text-text-secondary">
                            {[u.email, u.phone].filter(Boolean).join(" · ") || u.id}
                          </p>
                          <div className="flex flex-wrap gap-1">
                            {(u.roles.length > 0 ? u.roles : ["student_free"]).map((r) => (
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
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </Card>

            {/* Role Manager Card */}
            <Card as="section" aria-label={t("admin.rolesManagerTitle")} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-h3 font-semibold text-text-primary">
                  {t("admin.rolesManagerTitle")}
                </h2>
                {selectedUser ? (
                  <Link
                    href={`/admin/users?search=${encodeURIComponent(
                      selectedUser.email || selectedUser.fullName || ""
                    )}`}
                    className="text-caption font-semibold text-accent-soft underline underline-offset-2 hover:text-accent-primary"
                  >
                    {t("admin.rolesViewInUsers")}
                  </Link>
                ) : null}
              </div>

              {deepLinkRes.isLoading && !selectedUser ? (
                <LoadingSkeleton className="h-32 w-full rounded-control" />
              ) : !selectedUser ? (
                <p className="text-meta text-text-secondary">{t("admin.rolesSelectPrompt")}</p>
              ) : (
                <div className="space-y-4">
                  {/* Selected user header */}
                  <div className="rounded-control border border-border bg-surface-2/60 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-body font-semibold text-text-primary">
                        {selectedUser.fullName || selectedUser.name || t("adminUsers.noName")}
                      </p>
                      <span
                        className={cx(
                          "rounded-pill border px-2 py-0.5 text-caption font-medium",
                          statusBadgeClass(selectedUser.status)
                        )}
                      >
                        {statusLabel(selectedUser.status)}
                      </span>
                    </div>
                    <p className="mt-0.5 break-all text-caption text-text-secondary">
                      {[selectedUser.email, selectedUser.phone].filter(Boolean).join(" · ") ||
                        selectedUser.id}
                    </p>
                  </div>

                  {/* Current role pills with 1-click × revoke */}
                  <div className="space-y-2">
                    <p className="text-caption font-semibold uppercase tracking-wide text-text-secondary">
                      {t("admin.rolesCurrent")}
                    </p>
                    <div data-current-roles className="flex flex-wrap gap-2">
                      {selectedUser.roles.length === 0 ? (
                        <span className="rounded-pill border border-border bg-surface-2 px-2.5 py-1 text-caption text-text-secondary">
                          student_free
                        </span>
                      ) : (
                        selectedUser.roles.map((role) => {
                          const selfAdminProtected =
                            isSelf && (role === "admin" || role === "super_admin");
                          const superAdminProtected =
                            role === "super_admin" && !viewerIsSuperAdmin;
                          const canRevoke = !selfAdminProtected && !superAdminProtected;

                          return (
                            <span
                              key={role}
                              className={cx(
                                "inline-flex items-center gap-1.5 rounded-pill border px-2.5 py-1 text-caption font-medium",
                                roleBadgeClass(role)
                              )}
                            >
                              <span>{role}</span>
                              {canRevoke ? (
                                <button
                                  type="button"
                                  disabled={working}
                                  onClick={() => {
                                    setActionError(null);
                                    setRevokeTarget(role);
                                  }}
                                  aria-label={`${t("admin.rolesRevoke")} ${role}`}
                                  title={t("admin.rolesRevoke")}
                                  className="inline-flex h-4 w-4 items-center justify-center rounded-full text-current opacity-75 transition hover:bg-surface-3 hover:opacity-100"
                                >
                                  ×
                                </button>
                              ) : (
                                <span
                                  title={
                                    selfAdminProtected
                                      ? t("admin.selfRevokeBlocked")
                                      : t("admin.rolesSuperAdminOnly")
                                  }
                                  className="text-[11px] opacity-60"
                                  aria-hidden
                                >
                                  🔒
                                </span>
                              )}
                            </span>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Grant Staff Role */}
                  <div className="space-y-2 border-t border-border pt-4">
                    <Select
                      id="admin-roles-grant"
                      label={t("admin.rolesGrant")}
                      value={grantName}
                      onChange={(e) => setGrantName(e.target.value as StaffRole)}
                    >
                      {grantableRoles.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </Select>
                    <p className="text-caption text-text-tertiary">
                      {roleDescription(grantName)}
                    </p>
                    <Button
                      type="button"
                      width="full"
                      disabled={working || selectedUser.roles.includes(grantName)}
                      onClick={() => {
                        setActionError(null);
                        setConfirmGrant(true);
                      }}
                    >
                      {selectedUser.roles.includes(grantName)
                        ? t("admin.rolesAlreadyHeld")
                        : t("admin.rolesGrantGo")}
                    </Button>
                  </div>

                  {actionError ? <ErrorState message={actionError} /> : null}
                </div>
              )}
            </Card>
          </div>

          <ConfirmDialog
            open={confirmGrant && selectedUser !== null}
            title={t("admin.rolesGrant")}
            description={t("admin.rolesGrantConfirm", { role: grantName })}
            confirmLabel={t("admin.rolesGrantGo")}
            cancelLabel={t("common.cancel")}
            isConfirming={working}
            confirmError={actionError}
            onConfirm={() => void handleGrant()}
            onCancel={() => {
              setConfirmGrant(false);
              setActionError(null);
            }}
          />

          <ConfirmDialog
            open={revokeTarget !== null && selectedUser !== null}
            title={t("admin.rolesRevoke")}
            description={
              revokeTarget ? t("admin.rolesRevokeConfirm", { role: revokeTarget }) : undefined
            }
            confirmLabel={t("admin.rolesRevokeGo")}
            cancelLabel={t("common.cancel")}
            tone="danger"
            isConfirming={working}
            confirmError={actionError}
            onConfirm={() => void handleRevoke()}
            onCancel={() => {
              setRevokeTarget(null);
              setActionError(null);
            }}
          />
        </div>
      )}
    </PageShell>
  );
}
