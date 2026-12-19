"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api";
import { useLanguage } from "@/context/LanguageContext";
import { cx } from "@/lib/cx";
import {
  EMPTY_UNREAD_BY_CATEGORY,
  formatExactNotificationTime,
  formatRelativeNotificationTime,
  getNotificationCategoryMeta,
  inferNotificationRoute,
  type UnreadByCategory,
} from "@/lib/notification-helpers";
import {
  emitFriendsChanged,
  emitNotificationsChanged,
  onFriendsChanged,
  onNotificationsChanged,
} from "@/lib/sync-events";
import { Icon } from "@/components/Icon";

export type NotificationCategory = "social" | "prix" | "systeme";
type NotificationTab = "all" | NotificationCategory;

export interface NotificationItem {
  id: string;
  category: string;
  title: string;
  body: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

const TABS: {
  id: NotificationTab;
  labelKey: "notifs.tabAll" | "notifs.tabSocial" | "notifs.tabPrice" | "notifs.tabSystem";
}[] = [
  { id: "all", labelKey: "notifs.tabAll" },
  { id: "social", labelKey: "notifs.tabSocial" },
  { id: "prix", labelKey: "notifs.tabPrice" },
  { id: "systeme", labelKey: "notifs.tabSystem" },
];

/** Header notification bell with unread badge, category pills, unread filter, contextual navigation, and dismiss. */
export function NotificationsBell() {
  const router = useRouter();
  const { lang, t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<NotificationTab>("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [requests, setRequests] = useState<{ userId: string; fullName: string | null }[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadByCategory, setUnreadByCategory] = useState<UnreadByCategory>(EMPTY_UNREAD_BY_CATEGORY);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const rootRef = useRef<HTMLDivElement>(null);
  const isOpenRef = useRef(open);
  const tabRef = useRef<NotificationTab>(tab);
  const unreadOnlyRef = useRef(unreadOnly);

  const refreshUnread = useCallback(async () => {
    try {
      const data = await apiFetch<{
        unreadCount: number;
        unreadByCategory?: UnreadByCategory;
      }>("/notifications/unread-count");
      setUnreadCount(data.unreadCount);
      if (data.unreadByCategory) setUnreadByCategory(data.unreadByCategory);
    } catch {
      // Badge stays hidden when unreachable — never blocks the header.
    }
  }, []);

  /* eslint-disable react-hooks/set-state-in-effect -- initial unread-count refresh on mount */
  useEffect(() => {
    void refreshUnread();
  }, [refreshUnread]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const loadList = useCallback(
    async (nextTab: NotificationTab, nextUnreadOnly: boolean) => {
      setIsLoading(true);
      setError(null);
      setNowMs(Date.now());
      const params = new URLSearchParams({ limit: "10" });
      if (nextTab !== "all") params.set("category", nextTab);
      if (nextUnreadOnly) params.set("unreadOnly", "true");

      // Isolate /friends/requests so a friends failure never breaks the notifications dropdown.
      const [notifsResult, friendsResult] = await Promise.allSettled([
        apiFetch<{
          notifications: NotificationItem[];
          unreadCount: number;
          unreadByCategory?: UnreadByCategory;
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
      } else {
        setError(t("notifs.loadError"));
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

  /* eslint-disable react-hooks/set-state-in-effect -- dropdown list load on open/filter change */
  useEffect(() => {
    if (open) void loadList(tab, unreadOnly);
  }, [open, tab, unreadOnly, loadList]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    isOpenRef.current = open;
    tabRef.current = tab;
    unreadOnlyRef.current = unreadOnly;
  }, [open, tab, unreadOnly]);

  // 45s poll — skips background fetches when tab is hidden!
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState !== "visible") return;
      void refreshUnread();
      if (isOpenRef.current) void loadList(tabRef.current, unreadOnlyRef.current);
    }
    const interval = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refreshUnread();
      if (isOpenRef.current) void loadList(tabRef.current, unreadOnlyRef.current);
    }, 45_000);
    const unsubFriends = onFriendsChanged(() => {
      void refreshUnread();
      if (isOpenRef.current) void loadList(tabRef.current, unreadOnlyRef.current);
    });
    const unsubNotifs = onNotificationsChanged(() => {
      void refreshUnread();
      if (isOpenRef.current) void loadList(tabRef.current, unreadOnlyRef.current);
    });
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      unsubFriends();
      unsubNotifs();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshUnread, loadList]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function decrementCategory(category: string) {
    if (category === "social" || category === "prix" || category === "systeme") {
      setUnreadByCategory((prev) => ({ ...prev, [category]: Math.max(0, prev[category] - 1) }));
    }
  }

  async function handleOpenNotification(item: NotificationItem) {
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
      try {
        await apiFetch(`/notifications/${item.id}/read`, { method: "PATCH" });
        emitNotificationsChanged();
      } catch {
        void refreshUnread();
      }
    }
    setOpen(false);
    router.push(dest);
  }

  async function dismissOne(item: NotificationItem) {
    setActionError(null);
    const snapshot = items;
    setItems((prev) => prev.filter((n) => n.id !== item.id));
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
      void refreshUnread();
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
    } finally {
      setMarkingAll(false);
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
      await loadList(tab, unreadOnly);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notifs.actionError"));
    } finally {
      setBusyRequestId(null);
    }
  }

  function tabUnreadCount(id: NotificationTab): number {
    if (id === "all") return unreadCount;
    return unreadByCategory[id];
  }

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={unreadCount > 0 ? t("bell.unread", { count: unreadCount }) : t("nav.notifications")}
        onClick={() => setOpen((prev) => !prev)}
        className="relative inline-flex min-h-touch-target min-w-touch-target items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unreadCount > 0 ? (
          <span
            aria-hidden
            className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-pill bg-accent-primary px-1 text-[10px] font-bold tabular-nums text-on-accent"
          >
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="menu"
          data-testid="notifications-panel"
          aria-label={t("nav.notifications")}
          className="hamame-dialog-enter fixed inset-x-3 top-16 z-50 max-h-[75vh] overflow-y-auto rounded-card border border-border bg-surface-2 p-2 shadow-card-lg sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96"
        >
          <div className="flex items-center justify-between gap-2 px-2 py-1">
            <p className="text-body font-semibold text-text-primary">{t("nav.notifications")}</p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-pressed={unreadOnly}
                onClick={() => setUnreadOnly((v) => !v)}
                className={cx(
                  "rounded-pill border px-2.5 py-0.5 text-[11px] font-semibold transition",
                  unreadOnly
                    ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                    : "border-border bg-surface-1 text-text-secondary hover:text-text-primary"
                )}
              >
                {t("bell.unreadToggle")}
              </button>
              {unreadCount > 0 ? (
                <button
                  type="button"
                  disabled={markingAll}
                  onClick={() => void markAllRead()}
                  className="px-1.5 text-caption font-semibold text-accent-soft underline underline-offset-2 transition hover:opacity-80 disabled:opacity-50"
                >
                  {markingAll ? "…" : t("notifs.markAll")}
                </button>
              ) : null}
            </div>
          </div>

          {actionError ? (
            <p role="alert" className="mx-2 mb-1 rounded-control border border-danger/40 bg-surface-1 px-2.5 py-1.5 text-caption text-danger">
              {actionError}
            </p>
          ) : null}

          <div className="flex gap-1 overflow-x-auto px-1 py-1" role="group" aria-label={t("notifs.filterAria")}>
            {TABS.map((entry) => {
              const count = tabUnreadCount(entry.id);
              const active = tab === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTab(entry.id)}
                  className={cx(
                    "inline-flex shrink-0 items-center gap-1.5 rounded-pill px-2.5 py-1 text-caption font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                    active
                      ? "bg-accent-primary text-on-accent"
                      : "text-text-secondary hover:bg-surface-3 hover:text-text-primary"
                  )}
                >
                  <span>{t(entry.labelKey)}</span>
                  {count > 0 ? (
                    <span
                      className={cx(
                        "rounded-pill px-1.5 text-[10px] font-bold tabular-nums",
                        active ? "bg-white/20 text-on-accent" : "bg-surface-3 text-text-primary"
                      )}
                    >
                      {count > 9 ? "9+" : count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {requests.length > 0 ? (
            <ul className="mb-1 flex flex-col gap-1 border-b border-border pb-2">
              {requests.map((request) => (
                <li key={request.userId} className="rounded-panel bg-surface-1/70 px-3 py-2">
                  <p className="truncate text-meta font-semibold text-text-primary">
                    {request.fullName ?? "—"}
                  </p>
                  <p className="text-caption text-text-secondary">{t("friends.requests")}</p>
                  <div className="mt-1.5 flex gap-2">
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
                      className="inline-flex min-h-8 items-center rounded-pill border border-danger/40 px-3 text-caption font-medium text-danger transition hover:bg-surface-3 disabled:opacity-50"
                    >
                      {t("friends.decline")}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}

          {isLoading ? (
            <p className="px-3 py-6 text-center text-meta text-text-tertiary">
              {t("builder.loadingShort")}
            </p>
          ) : error ? (
            <p role="alert" className="px-3 py-6 text-center text-meta text-danger">
              {error}
            </p>
          ) : items.length === 0 && requests.length === 0 ? (
            <p className="px-3 py-6 text-center text-meta text-text-secondary">
              {t("notifs.empty")}
            </p>
          ) : items.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {items.map((item) => {
                const catMeta = getNotificationCategoryMeta(item.category);
                return (
                  <li
                    key={item.id}
                    className={cx(
                      "group relative flex items-start gap-2 rounded-panel px-2.5 py-2 transition hover:bg-surface-3",
                      !item.isRead && "bg-surface-1/70"
                    )}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleOpenNotification(item)}
                      className="flex min-w-0 flex-1 items-start gap-2.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      <span
                        className={cx(
                          "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
                          catMeta.iconBgClass
                        )}
                        aria-hidden
                      >
                        <Icon name={catMeta.icon} size={15} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          {!item.isRead ? (
                            <span className="h-2 w-2 shrink-0 rounded-full bg-accent-primary" aria-hidden />
                          ) : null}
                          <span className="min-w-0 flex-1 truncate text-meta font-semibold text-text-primary">
                            {item.title}
                          </span>
                        </span>
                        <span className="mt-0.5 line-clamp-2 block text-caption text-text-secondary">
                          {item.body}
                        </span>
                        <span className="mt-1 flex items-center gap-1.5 text-[11px] text-text-tertiary">
                          <span
                            className={cx(
                              "rounded-pill border px-1.5 py-0.2 font-medium",
                              catMeta.badgeClass
                            )}
                          >
                            {t(catMeta.labelKey)}
                          </span>
                          <span title={formatExactNotificationTime(item.createdAt, lang)}>
                            {formatRelativeNotificationTime(item.createdAt, nowMs, lang, t)}
                          </span>
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void dismissOne(item);
                      }}
                      aria-label={t("notifs.dismissOne")}
                      title={t("notifs.dismissOne")}
                      className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-pill text-text-tertiary opacity-70 transition hover:bg-surface-1 hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}

          <div className="mt-1 border-t border-border px-2 pb-1 pt-2">
            <Link
              href="/notifications"
              onClick={() => setOpen(false)}
              className="block rounded-control px-3 py-2 text-center text-meta font-semibold text-text-primary transition hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("bell.viewAll")}
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
