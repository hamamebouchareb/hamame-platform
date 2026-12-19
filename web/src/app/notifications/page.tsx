"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { apiFetch, ApiError } from "@/lib/api";
import {
  AppHeader,
  Button,
  EmptyState,
  Footer,
  Icon,
  Input,
  LoadingSkeleton,
  useToast,
} from "@/components";
import { cx } from "@/lib/cx";
import {
  EMPTY_UNREAD_BY_CATEGORY,
  formatExactNotificationTime,
  formatRelativeNotificationTime,
  getNotificationCategoryMeta,
  getNotificationDateBucket,
  inferNotificationRoute,
  normalizeNotificationText,
  type NotificationDateBucket,
  type UnreadByCategory,
} from "@/lib/notification-helpers";
import {
  emitFriendsChanged,
  emitNotificationsChanged,
  onFriendsChanged,
  onNotificationsChanged,
} from "@/lib/sync-events";
import type { NotificationItem } from "@/components/NotificationsBell";

type NotificationTab = "all" | "social" | "prix" | "systeme";

const TABS: {
  id: NotificationTab;
  labelKey: "notifs.tabAll" | "notifs.tabSocial" | "notifs.tabPrice" | "notifs.tabSystem";
}[] = [
  { id: "all", labelKey: "notifs.tabAll" },
  { id: "social", labelKey: "notifs.tabSocial" },
  { id: "prix", labelKey: "notifs.tabPrice" },
  { id: "systeme", labelKey: "notifs.tabSystem" },
];

const BUCKET_ORDER: NotificationDateBucket[] = ["today", "thisWeek", "older"];

const PAGE_LIMIT = 20;

export default function NotificationsPage() {
  const { logout } = useAuth();
  const router = useRouter();
  const { user, isHydrated } = useRequireAuth();
  const { lang, t } = useLanguage();
  const toast = useToast();

  const [tab, setTab] = useState<NotificationTab>("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [requests, setRequests] = useState<{ userId: string; fullName: string | null }[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadByCategory, setUnreadByCategory] = useState<UnreadByCategory>(EMPTY_UNREAD_BY_CATEGORY);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const [clearingRead, setClearingRead] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  function handleLogout() {
    logout();
    router.push("/login");
  }

  const loadPage = useCallback(
    async (nextPage: number, nextTab: NotificationTab, nextUnreadOnly: boolean) => {
      setIsLoading(true);
      setError(null);
      setNowMs(Date.now());
      const params = new URLSearchParams({
        page: String(nextPage),
        limit: String(PAGE_LIMIT),
      });
      if (nextTab !== "all") params.set("category", nextTab);
      if (nextUnreadOnly) params.set("unreadOnly", "true");

      // Isolate /friends/requests so friends fetch failures never break the main list.
      const [notifsResult, friendsResult] = await Promise.allSettled([
        apiFetch<{
          notifications: NotificationItem[];
          unreadCount: number;
          unreadByCategory?: UnreadByCategory;
          pagination: { page: number; limit: number; total: number };
        }>(`/notifications?${params.toString()}`),
        nextTab === "all" || nextTab === "social"
          ? apiFetch<{ requests: { userId: string; fullName: string | null }[] }>("/friends/requests")
          : Promise.resolve({ requests: [] as { userId: string; fullName: string | null }[] }),
      ]);

      if (notifsResult.status === "fulfilled") {
        setItems(notifsResult.value.notifications);
        setUnreadCount(notifsResult.value.unreadCount);
        if (notifsResult.value.unreadByCategory) {
          setUnreadByCategory(notifsResult.value.unreadByCategory);
        }
        setTotal(notifsResult.value.pagination.total);
        setPage(notifsResult.value.pagination.page);
      } else {
        const err = notifsResult.reason;
        setError(err instanceof ApiError ? err.message : t("notifs.loadError"));
      }

      if (friendsResult.status === "fulfilled") {
        setRequests(friendsResult.value.requests);
      } else if (nextTab !== "all" && nextTab !== "social") {
        setRequests([]);
      }

      setIsLoading(false);
    },
    [t]
  );

  /* eslint-disable react-hooks/set-state-in-effect -- initial page load on hydrate/filter change */
  useEffect(() => {
    if (isHydrated && user) void loadPage(1, tab, unreadOnly);
  }, [isHydrated, user, tab, unreadOnly, loadPage]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (!isHydrated || !user) return;
    const unsubFriends = onFriendsChanged(() => void loadPage(page, tab, unreadOnly));
    const unsubNotifs = onNotificationsChanged(() => void loadPage(page, tab, unreadOnly));
    return () => {
      unsubFriends();
      unsubNotifs();
    };
  }, [isHydrated, user, page, tab, unreadOnly, loadPage]);

  function decrementCategory(category: string) {
    if (category === "social" || category === "prix" || category === "systeme") {
      setUnreadByCategory((prev) => ({ ...prev, [category]: Math.max(0, prev[category] - 1) }));
    }
  }

  function openNotification(item: NotificationItem) {
    const dest = inferNotificationRoute(item);
    if (!item.isRead) {
      setActionError(null);
      setItems((prev) =>
        unreadOnly
          ? prev.filter((n) => n.id !== item.id)
          : prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      decrementCategory(item.category);
      void apiFetch(`/notifications/${item.id}/read`, { method: "PATCH" })
        .then(() => emitNotificationsChanged())
        .catch((err) => {
          setActionError(err instanceof ApiError ? err.message : t("notifs.actionError"));
        });
    }
    router.push(dest);
  }

  async function deleteOne(item: NotificationItem) {
    setActionError(null);
    const snapshot = items;
    setItems((prev) => prev.filter((n) => n.id !== item.id));
    setTotal((prev) => Math.max(0, prev - 1));
    if (!item.isRead) {
      setUnreadCount((c) => Math.max(0, c - 1));
      decrementCategory(item.category);
    }
    try {
      await apiFetch(`/notifications/${item.id}`, { method: "DELETE" });
      emitNotificationsChanged();
    } catch (err) {
      setItems(snapshot);
      setActionError(err instanceof ApiError ? err.message : t("notifs.actionError"));
      if (user) void loadPage(page, tab, unreadOnly);
    }
  }

  async function markAllRead() {
    if (markingAll) return;
    setMarkingAll(true);
    setActionError(null);
    try {
      await apiFetch("/notifications/read-all", { method: "POST" });
      setItems((prev) => (unreadOnly ? [] : prev.map((n) => ({ ...n, isRead: true }))));
      setUnreadCount(0);
      setUnreadByCategory(EMPTY_UNREAD_BY_CATEGORY);
      emitNotificationsChanged();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notifs.actionError"));
      if (user) void loadPage(page, tab, unreadOnly);
    } finally {
      setMarkingAll(false);
    }
  }

  async function clearRead() {
    if (clearingRead) return;
    setClearingRead(true);
    setActionError(null);
    try {
      const res = await apiFetch<{ deleted: number }>("/notifications/read", { method: "DELETE" });
      setItems((prev) => prev.filter((n) => !n.isRead));
      setTotal((prev) => Math.max(0, prev - res.deleted));
      emitNotificationsChanged();
      toast.success({ title: t("notifs.clearedRead", { count: res.deleted }) });
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notifs.actionError"));
    } finally {
      setClearingRead(false);
    }
  }

  async function handleFriendDecision(userId: string, action: "accept" | "decline") {
    if (busyRequestId) return;
    setBusyRequestId(userId);
    setActionError(null);
    try {
      if (action === "accept") {
        await apiFetch(`/friends/${userId}/accept`, { method: "POST" });
      } else {
        await apiFetch(`/friends/${userId}`, { method: "DELETE" });
      }
      emitFriendsChanged();
      await loadPage(page, tab, unreadOnly);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notifs.actionError"));
    } finally {
      setBusyRequestId(null);
    }
  }

  const normalizedSearch = normalizeNotificationText(searchQuery.trim());
  const visibleItems = useMemo(() => {
    if (!normalizedSearch) return items;
    return items.filter(
      (n) =>
        normalizeNotificationText(n.title).includes(normalizedSearch) ||
        normalizeNotificationText(n.body).includes(normalizedSearch)
    );
  }, [items, normalizedSearch]);

  const groupedItems = useMemo(() => {
    const groups: Record<NotificationDateBucket, NotificationItem[]> = {
      today: [],
      thisWeek: [],
      older: [],
    };
    for (const item of visibleItems) {
      groups[getNotificationDateBucket(item.createdAt, nowMs)].push(item);
    }
    return BUCKET_ORDER.map((bucket) => ({
      bucket,
      items: groups[bucket],
    })).filter((g) => g.items.length > 0);
  }, [visibleItems, nowMs]);

  const hasReadItems = items.some((n) => n.isRead) || total > unreadCount;

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-dvh items-center justify-center px-card-padding">
        <LoadingSkeleton className="h-8 w-48" ariaLabel={t("common.loading")} />
      </main>
    );
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  function tabUnreadCount(id: NotificationTab): number {
    if (id === "all") return unreadCount;
    return unreadByCategory[id];
  }

  function bucketLabel(bucket: NotificationDateBucket): string {
    if (bucket === "today") return t("notifs.bucketToday");
    if (bucket === "thisWeek") return t("notifs.bucketWeek");
    return t("notifs.bucketOlder");
  }

  return (
    <>
      <AppHeader user={user} onLogout={handleLogout} />

      <main className="mx-auto w-full max-w-3xl flex-1 px-card-padding py-section-gap">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-h2 font-bold leading-tight text-text-primary sm:text-h1">
              {t("nav.notifications")}
            </h1>
            <p className="mt-1 text-body text-text-secondary">
              {unreadCount > 0
                ? t(unreadCount === 1 ? "notifs.unreadOne" : "notifs.unreadMany", { count: unreadCount })
                : t("notifs.allRead")}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {unreadCount > 0 && !isLoading ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={markingAll}
                onClick={() => void markAllRead()}
              >
                {markingAll ? "…" : t("notifs.markAll")}
              </Button>
            ) : null}
            {hasReadItems && !isLoading ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={clearingRead}
                onClick={() => void clearRead()}
              >
                {clearingRead ? "…" : t("notifs.clearRead")}
              </Button>
            ) : null}
          </div>
        </div>

        {/* Category tabs with unread pills + Unread-only toggle + Search */}
        <div className="mt-4 flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-3.5 shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1 overflow-x-auto pb-0.5" role="group" aria-label={t("notifs.filterAria")}>
              {TABS.map((entry) => {
                const count = tabUnreadCount(entry.id);
                const active = tab === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setTab(entry.id);
                      setPage(1);
                    }}
                    className={cx(
                      "inline-flex shrink-0 items-center gap-1.5 rounded-pill px-3.5 py-1.5 text-meta font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                      active
                        ? "bg-accent-primary text-on-accent"
                        : "text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                    )}
                  >
                    <span>{t(entry.labelKey)}</span>
                    {count > 0 ? (
                      <span
                        className={cx(
                          "rounded-pill px-1.5 text-[11px] font-bold tabular-nums",
                          active ? "bg-white/20 text-on-accent" : "bg-surface-3 text-text-primary"
                        )}
                      >
                        {count > 99 ? "99+" : count}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              aria-pressed={unreadOnly}
              onClick={() => {
                setUnreadOnly((v) => !v);
                setPage(1);
              }}
              className={cx(
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-pill border px-3 text-caption font-semibold transition",
                unreadOnly
                  ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                  : "border-border bg-surface-2 text-text-secondary hover:text-text-primary"
              )}
            >
              <span>{t("notifs.unreadOnly")}</span>
            </button>
          </div>

          <label htmlFor="notifs-search" className="block">
            <span className="sr-only">{t("notifs.searchAria")}</span>
            <Input
              id="notifs-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("notifs.searchPh")}
            />
          </label>
        </div>

        {actionError ? (
          <p role="alert" className="mt-3 rounded-control border border-danger/40 bg-surface-2 px-3 py-2 text-sm text-danger">
            {actionError}
          </p>
        ) : null}

        {/* Pending friend requests */}
        {tab === "all" || tab === "social" ? (
          requests.length > 0 ? (
            <div className="mt-4 rounded-card border border-accent-primary/35 bg-surface-1 p-card-padding shadow-card">
              <p className="text-caption font-semibold uppercase tracking-wide text-accent-soft">
                {t("friends.requests")} ({requests.length})
              </p>
              <ul className="mt-2.5 flex flex-col gap-2">
                {requests.map((request) => (
                  <li
                    key={request.userId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-panel border border-border bg-surface-2/60 px-3.5 py-2.5"
                  >
                    <Link
                      href={`/amis/${request.userId}`}
                      className="min-w-0 truncate text-body font-semibold text-text-primary underline-offset-2 hover:underline"
                    >
                      {request.fullName ?? "—"}
                    </Link>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busyRequestId === request.userId}
                        onClick={() => void handleFriendDecision(request.userId, "accept")}
                        className="inline-flex min-h-8 items-center rounded-pill bg-accent-primary px-3 text-caption font-semibold text-on-accent transition hover:brightness-110 disabled:opacity-50"
                      >
                        {busyRequestId === request.userId ? "…" : t("friends.approve")}
                      </button>
                      <button
                        type="button"
                        disabled={busyRequestId === request.userId}
                        onClick={() => void handleFriendDecision(request.userId, "decline")}
                        className="inline-flex min-h-8 items-center rounded-pill border border-danger/40 px-3 text-caption font-medium text-danger transition hover:bg-surface-2 disabled:opacity-50"
                      >
                        {t("friends.decline")}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null
        ) : null}

        {isLoading ? (
          <div className="mt-4 flex flex-col gap-3" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <LoadingSkeleton key={i} className="h-20 w-full rounded-card" />
            ))}
          </div>
        ) : error ? (
          <div className="mt-4 rounded-card border border-danger bg-surface-1 p-card-padding">
            <p role="alert" className="text-body text-danger">
              {error}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadPage(page, tab, unreadOnly)}
              className="mt-3"
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : visibleItems.length === 0 && requests.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              title={normalizedSearch ? t("notifs.noSearchResults") : t("notifs.empty")}
              description={normalizedSearch ? t("notifs.noSearchResultsDesc") : t("notifs.emptyDesc")}
              action={
                normalizedSearch
                  ? { label: t("notes.clearFilters"), onClick: () => setSearchQuery("") }
                  : { label: t("classement.backToDashboard"), href: "/dashboard" }
              }
            />
          </div>
        ) : groupedItems.length > 0 ? (
          <>
            <div className="mt-4 flex flex-col gap-5">
              {groupedItems.map((group) => (
                <section key={group.bucket} aria-label={bucketLabel(group.bucket)}>
                  <h2 className="mb-2 text-caption font-semibold uppercase tracking-wide text-text-tertiary">
                    {bucketLabel(group.bucket)}
                  </h2>
                  <ul className="flex flex-col gap-2.5">
                    {group.items.map((item) => {
                      const catMeta = getNotificationCategoryMeta(item.category);
                      return (
                        <li
                          key={item.id}
                          className={cx(
                            "group relative flex items-start gap-3 rounded-card border border-border bg-surface-1 p-card-padding shadow-card transition hover:border-border-strong",
                            !item.isRead && "border-l-4 border-l-accent-primary bg-accent-primary/[0.03]"
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => void openNotification(item)}
                            aria-label={item.isRead ? item.title : t("notifs.markRead", { title: item.title })}
                            className="flex min-w-0 flex-1 items-start gap-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                          >
                            <span
                              className={cx(
                                "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full",
                                catMeta.iconBgClass
                              )}
                              aria-hidden
                            >
                              <Icon name={catMeta.icon} size={17} />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-center gap-2">
                                {!item.isRead ? (
                                  <span className="h-2 w-2 shrink-0 rounded-full bg-accent-primary" aria-hidden />
                                ) : null}
                                <span className="min-w-0 flex-1 truncate text-body font-semibold text-text-primary">
                                  {item.title}
                                </span>
                                <span
                                  className="shrink-0 text-caption text-text-tertiary"
                                  title={formatExactNotificationTime(item.createdAt, lang)}
                                >
                                  {formatRelativeNotificationTime(item.createdAt, nowMs, lang, t)}
                                </span>
                              </span>
                              <span className="mt-1 block text-meta leading-relaxed text-text-secondary">
                                {item.body}
                              </span>
                              <span className="mt-2 flex flex-wrap items-center gap-2 text-caption">
                                <span
                                  className={cx(
                                    "rounded-pill border px-2 py-0.5 font-medium",
                                    catMeta.badgeClass
                                  )}
                                >
                                  {t(catMeta.labelKey)}
                                </span>
                                <span className="font-semibold text-accent-soft group-hover:underline">
                                  {t("notifs.openAction")}
                                </span>
                              </span>
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => void deleteOne(item)}
                            aria-label={t("notifs.dismissOne")}
                            title={t("notifs.dismissOne")}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-pill text-text-tertiary transition hover:bg-surface-2 hover:text-danger focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
                          >
                            ×
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>

            {totalPages > 1 ? (
              <div className="mt-5 flex items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => void loadPage(page - 1, tab, unreadOnly)}
                  className="inline-flex min-h-touch-target items-center justify-center rounded-control border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-40"
                >
                  {t("player.prev")}
                </button>
                <p className="text-meta tabular-nums text-text-secondary">
                  Page {page} / {totalPages}
                </p>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => void loadPage(page + 1, tab, unreadOnly)}
                  className="inline-flex min-h-touch-target items-center justify-center rounded-control border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-40"
                >
                  {t("player.next")}
                </button>
              </div>
            ) : null}
          </>
        ) : null}
      </main>

      <Footer />
    </>
  );
}
