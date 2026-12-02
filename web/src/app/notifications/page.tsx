"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { apiFetch, ApiError } from "@/lib/api";
import { AppHeader, EmptyState, Footer, LoadingSkeleton } from "@/components";
import { cx } from "@/lib/cx";
import {
  emitFriendsChanged,
  emitNotificationsChanged,
  onFriendsChanged,
  onNotificationsChanged,
} from "@/lib/sync-events";
import type { NotificationItem } from "@/components/NotificationsBell";

type NotificationTab = "all" | "social" | "prix" | "systeme";

const TABS: { id: NotificationTab; labelKey: "notifs.tabAll" | "notifs.tabSocial" | "notifs.tabPrice" | "notifs.tabSystem" }[] = [
  { id: "all", labelKey: "notifs.tabAll" },
  { id: "social", labelKey: "notifs.tabSocial" },
  { id: "prix", labelKey: "notifs.tabPrice" },
  { id: "systeme", labelKey: "notifs.tabSystem" },
];

const PAGE_LIMIT = 20;

function formatWhen(iso: string, lang: UiLanguage): string {
  try {
    return new Date(iso).toLocaleString(localeFor(lang), {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export default function NotificationsPage() {
  const { logout } = useAuth();
  const router = useRouter();
  const { user, isHydrated } = useRequireAuth();
  const { lang, t } = useLanguage();

  const [tab, setTab] = useState<NotificationTab>("all");
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [requests, setRequests] = useState<{ userId: string; fullName: string | null }[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);

  function handleLogout() {
    logout();
    router.push("/login");
  }

  const loadPage = useCallback(
    async (nextPage: number, nextTab: NotificationTab) => {
      setIsLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          page: String(nextPage),
          limit: String(PAGE_LIMIT),
        });
        if (nextTab !== "all") params.set("category", nextTab);
        const [data, pending] = await Promise.all([
          apiFetch<{
            notifications: NotificationItem[];
            unreadCount: number;
            pagination: { page: number; limit: number; total: number };
          }>(`/notifications?${params.toString()}`),
          nextTab === "all" || nextTab === "social"
            ? apiFetch<{ requests: { userId: string; fullName: string | null }[] }>("/friends/requests")
            : Promise.resolve({ requests: [] as { userId: string; fullName: string | null }[] }),
        ]);
        setItems(data.notifications);
        setUnreadCount(data.unreadCount);
        setTotal(data.pagination.total);
        setPage(data.pagination.page);
        setRequests(pending.requests);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : t("notifs.loadError"));
      } finally {
        setIsLoading(false);
      }
    },
    [t]
  );

  /* eslint-disable react-hooks/set-state-in-effect -- initial notification page load on hydrate/tab change, loader fans out to setState */
  useEffect(() => {
    if (isHydrated && user) void loadPage(1, tab);
  }, [isHydrated, user, tab, loadPage]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (!isHydrated || !user) return;
    const unsubFriends = onFriendsChanged(() => void loadPage(page, tab));
    const unsubNotifs = onNotificationsChanged(() => void loadPage(page, tab));
    return () => {
      unsubFriends();
      unsubNotifs();
    };
  }, [isHydrated, user, page, tab, loadPage]);

  async function markRead(item: NotificationItem) {
    if (item.isRead) return;
    setActionError(null);
    setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)));
    setUnreadCount((c) => Math.max(0, c - 1));
    try {
      await apiFetch(`/notifications/${item.id}/read`, { method: "PATCH" });
      emitNotificationsChanged();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notifs.actionError"));
      if (user) void loadPage(page, tab);
    }
  }

  async function markAllRead() {
    setActionError(null);
    try {
      await apiFetch("/notifications/read-all", { method: "POST" });
      setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
      emitNotificationsChanged();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notifs.actionError"));
      if (user) void loadPage(page, tab);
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
      await loadPage(page, tab);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notifs.actionError"));
    } finally {
      setBusyRequestId(null);
    }
  }

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center px-card-padding">
        <LoadingSkeleton className="h-8 w-48" ariaLabel={t("common.loading")} />
      </main>
    );
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  return (
    <>
      <AppHeader user={user} onLogout={handleLogout} />

      <main className="mx-auto w-full max-w-3xl flex-1 px-card-padding py-section-gap">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-h2 font-bold leading-tight text-text-primary sm:text-h1">{t("nav.notifications")}</h1>
            <p className="mt-1 text-body text-text-secondary">
              {unreadCount > 0 ? t(unreadCount === 1 ? "notifs.unreadOne" : "notifs.unreadMany", { count: unreadCount }) : t("notifs.allRead")}
            </p>
          </div>
          {unreadCount > 0 && !isLoading ? (
            <button
              type="button"
              onClick={() => void markAllRead()}
              className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-control border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2"
            >
              {t("notifs.markAll")}
            </button>
          ) : null}
        </div>

        <div className="mt-4 flex gap-1 overflow-x-auto pb-1" role="group" aria-label={t("notifs.filterAria")}>
          {TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={tab === entry.id}
              onClick={() => {
                setTab(entry.id);
                setPage(1);
              }}
              className={cx(
                "shrink-0 rounded-pill px-4 py-1.5 text-body font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                tab === entry.id
                  ? "bg-accent-primary text-on-accent"
                  : "text-text-secondary hover:bg-surface-2 hover:text-text-primary"
              )}
            >
              {t(entry.labelKey)}
            </button>
          ))}
        </div>

        {actionError ? (
          <p role="alert" className="mt-3 rounded-control border border-danger/40 bg-surface-2 px-3 py-2 text-sm text-danger">
            {actionError}
          </p>
        ) : null}

        {tab === "all" || tab === "social" ? (
          requests.length > 0 ? (
            <div className="mt-4 rounded-card border border-border bg-surface-1 p-card-padding shadow-card">
              <p className="text-caption font-medium uppercase tracking-wide text-text-tertiary">{t("friends.requests")}</p>
              <ul className="mt-2 flex flex-col gap-2">
                {requests.map((request) => (
                  <li key={request.userId} className="rounded-control border border-border px-3 py-2">
                    <p className="truncate text-body font-semibold text-text-primary">{request.fullName ?? "—"}</p>
                    <div className="mt-2 flex gap-2">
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
            <p role="alert" className="text-body text-danger">{error}</p>
            <button
              type="button"
              onClick={() => void loadPage(page, tab)}
              className="mt-3 inline-flex min-h-touch-target w-full items-center justify-center rounded-control border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2 sm:w-auto"
            >
              {t("common.retry")}
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              title={t("notifs.empty")}
              description={t("notifs.emptyDesc")}
              action={{ label: t("classement.backToDashboard"), href: "/dashboard" }}
            />
          </div>
        ) : (
          <>
            <ul className="mt-4 flex flex-col gap-card-gap">
              {items.map((item) => (
                <li
                  key={item.id}
                  className="rounded-card border border-border bg-surface-1 p-card-padding shadow-card"
                >
                  <button
                    type="button"
                    onClick={() => void markRead(item)}
                    aria-label={item.isRead ? item.title : t("notifs.markRead", { title: item.title })}
                    className="block w-full rounded-control text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    <span className="flex items-center gap-2">
                      {!item.isRead ? (
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent-primary" aria-hidden />
                      ) : null}
                      <span className="min-w-0 flex-1 truncate text-body font-semibold text-text-primary">
                        {item.title}
                      </span>
                      <span className="shrink-0 text-caption text-text-tertiary">{formatWhen(item.createdAt, lang)}</span>
                    </span>
                    <span className="mt-1 block text-body text-text-secondary">{item.body}</span>
                  </button>
                </li>
              ))}
            </ul>
            {totalPages > 1 ? (
              <div className="mt-4 flex items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => void loadPage(page - 1, tab)}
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
                  onClick={() => void loadPage(page + 1, tab)}
                  className="inline-flex min-h-touch-target items-center justify-center rounded-control border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-40"
                >
                  {t("player.next")}
                </button>
              </div>
            ) : null}
          </>
        )}
      </main>

      <Footer />
    </>
  );
}
