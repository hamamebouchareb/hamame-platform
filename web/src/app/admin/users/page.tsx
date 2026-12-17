"use client";

import { useEffect, useState } from "react";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { useApiResource } from "@/lib/useApiResource";
import { cx } from "@/lib/cx";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingSkeleton,
  PageShell,
  PaginationControls,
} from "@/components";

interface AdminUserRow {
  id: string;
  name: string | null;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  role: string;
  roles: string[];
  plan: string | null;
  points: number;
  facultyName: string | null;
  yearLabel: string | null;
  emailVerifiedAt: string | null;
  lastActiveAt: string | null;
  createdAt: string;
}

interface AdminUsersResponse {
  total: number;
  users: AdminUserRow[];
  pagination?: { page: number; limit: number; total: number; totalPages: number };
}

const USERS_PAGE_SIZE = 50;

function formatSignupDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleString(localeFor(lang), {
    dateStyle: "medium",
    timeStyle: "short",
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

export default function AdminUsersPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();

  const isAdmin = Boolean(
    user?.roles?.some((r) => r === "admin" || r === "super_admin")
  );

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const query = new URLSearchParams({ page: String(page), limit: String(USERS_PAGE_SIZE) });
  if (debouncedSearch) query.set("search", debouncedSearch);
  const endpoint = isAdmin ? `/admin/users?${query.toString()}` : null;

  const usersRes = useApiResource<AdminUsersResponse>(endpoint);
  const total = usersRes.data?.total ?? 0;
  const users = usersRes.data?.users ?? [];
  const totalPages = usersRes.data?.pagination?.totalPages ?? 1;

  function statusLabel(status: string): string {
    if (status === "active") return t("adminUsers.statusActive");
    if (status === "suspended") return t("adminUsers.statusSuspended");
    if (status === "deleted") return t("adminUsers.statusDeleted");
    return status;
  }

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
          {/* KPI card */}
          <div className="grid gap-card-gap sm:grid-cols-2 lg:grid-cols-3">
            <Card as="section" aria-label={t("adminUsers.totalLabel")} className="flex flex-col gap-1.5">
              <p className="text-meta font-medium text-text-secondary">
                {t("adminUsers.totalLabel")}
              </p>
              {usersRes.isLoading && !usersRes.data ? (
                <LoadingSkeleton className="mt-1 h-9 w-28 rounded-control" />
              ) : (
                <p className="font-display text-hero font-bold tabular-nums text-text-primary">
                  {total.toLocaleString(localeFor(lang))}
                </p>
              )}
              {debouncedSearch && usersRes.data ? (
                <p className="text-caption text-text-tertiary tabular-nums">
                  {t("adminUsers.showingFiltered", {
                    shown: users.length.toLocaleString(localeFor(lang)),
                    total: total.toLocaleString(localeFor(lang)),
                  })}
                </p>
              ) : null}
            </Card>
          </div>

          {/* Search & Refresh bar */}
          <Card as="section" aria-label={t("adminUsers.searchLabel")}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1">
                <Input
                  id="admin-users-search"
                  label={t("adminUsers.searchLabel")}
                  placeholder={t("adminUsers.searchPh")}
                  value={searchInput}
                  onChange={(e) => {
                    setSearchInput(e.target.value);
                    // A new search always starts from page 1.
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
          </Card>

          {/* Users table */}
          <section aria-label={t("adminUsers.listTitle")} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-h3 font-semibold text-text-primary">
                {t("adminUsers.listTitle")}
              </h2>
              {usersRes.data ? (
                <span className="text-caption text-text-tertiary tabular-nums">
                  {users.length.toLocaleString(localeFor(lang))} / {total.toLocaleString(localeFor(lang))}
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
              <Card className="overflow-hidden p-0">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] border-collapse text-left">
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
                          {t("adminUsers.colPlanPoints")}
                        </th>
                        <th scope="col" className="px-4 py-3 text-right">
                          {t("adminUsers.colCreatedAt")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border text-meta">
                      {users.map((row) => {
                        const displayName = row.fullName || row.name;
                        const roleList = row.roles.length > 0 ? row.roles : [row.role];
                        return (
                          <tr
                            key={row.id}
                            className="transition hover:bg-surface-2/50"
                          >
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
                              <p className="break-all text-text-primary">
                                {row.email ?? "—"}
                              </p>
                              {row.phone ? (
                                <p className="mt-0.5 text-caption text-text-tertiary tabular-nums">
                                  {row.phone}
                                </p>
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
                              </div>
                            </td>

                            <td className="px-4 py-3 align-top">
                              <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                                <span className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-caption font-medium text-text-primary">
                                  {row.plan ?? t("adminUsers.planFree")}
                                </span>
                                <span className="text-caption text-text-secondary">
                                  {row.points.toLocaleString(localeFor(lang))} {t("pts.unit")}
                                </span>
                              </div>
                            </td>

                            <td className="whitespace-nowrap px-4 py-3 text-right align-top text-caption text-text-secondary tabular-nums">
                              {formatSignupDate(row.createdAt, lang)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>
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
    </PageShell>
  );
}
