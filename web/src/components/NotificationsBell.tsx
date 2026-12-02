"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { cx } from "@/lib/cx";
import {
  emitFriendsChanged,
  emitNotificationsChanged,
  onFriendsChanged,
  onNotificationsChanged,
} from "@/lib/sync-events";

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

const TABS: { id: NotificationTab; labelKey: "notifs.tabAll" | "notifs.tabSocial" | "notifs.tabPrice" | "notifs.tabSystem" }[] = [
  { id: "all", labelKey: "notifs.tabAll" },
  { id: "social", labelKey: "notifs.tabSocial" },
  { id: "prix", labelKey: "notifs.tabPrice" },
  { id: "systeme", labelKey: "notifs.tabSystem" },
];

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

/** Header notification bell with unread badge + categorized dropdown panel. */
export function NotificationsBell() {
  const { lang, t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<NotificationTab>("all");
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [requests, setRequests] = useState<{ userId: string; fullName: string | null }[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const isOpenRef = useRef(open);
  const tabRef = useRef<NotificationTab>(tab);

  const refreshUnread = useCallback(async () => {
    try {
      const data = await apiFetch<{ unreadCount: number }>("/notifications/unread-count");
      setUnreadCount(data.unreadCount);
    } catch {
      // Badge stays hidden when unreachable — never blocks the header.
    }
  }, []);

  /* eslint-disable react-hooks/set-state-in-effect -- initial unread-count refresh on mount, refresh fans out to setState */
  useEffect(() => {
    void refreshUnread();
  }, [refreshUnread]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const loadList = useCallback(
    async (nextTab: NotificationTab) => {
      setIsLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: "10" });
        if (nextTab !== "all") params.set("category", nextTab);
        const data = await apiFetch<{ notifications: NotificationItem[]; unreadCount: number }>(
          `/notifications?${params.toString()}`
        );
        setItems(data.notifications);
        setUnreadCount(data.unreadCount);
        if (nextTab === "all" || nextTab === "social") {
          const pending = await apiFetch<{ requests: { userId: string; fullName: string | null }[] }>("/friends/requests");
          setRequests(pending.requests);
        } else {
          setRequests([]);
        }
      } catch {
        setError(t("notifs.loadError"));
      } finally {
        setIsLoading(false);
      }
    },
    [t]
  );

  /* eslint-disable react-hooks/set-state-in-effect -- dropdown list load on open/tab change, loader fans out to setState */
  useEffect(() => {
    if (open) void loadList(tab);
  }, [open, tab, loadList]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    isOpenRef.current = open;
    tabRef.current = tab;
  }, [open, tab]);

  /* Poll so a friend request / new message becomes visible without a manual
   * reload: quiet 45s unread-count heartbeat (badge), and an immediate catch-up
   * when the tab regains focus. The open dropdown's list also refreshes so its
   * content can't stay stale across a poll boundary. */
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState !== "visible") return;
      void refreshUnread();
      if (isOpenRef.current) void loadList(tabRef.current);
    }
    const interval = window.setInterval(() => {
      void refreshUnread();
      if (isOpenRef.current) void loadList(tabRef.current);
    }, 45_000);
    const unsubFriends = onFriendsChanged(() => {
      void refreshUnread();
      if (isOpenRef.current) void loadList(tabRef.current);
    });
    const unsubNotifs = onNotificationsChanged(() => {
      void refreshUnread();
      if (isOpenRef.current) void loadList(tabRef.current);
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
  }, [open ]);

  async function markRead(item: NotificationItem) {
    if (item.isRead) return;
    setActionError(null);
    setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)));
    setUnreadCount((c) => Math.max(0, c - 1));
    try {
      await apiFetch(`/notifications/${item.id}/read`, { method: "PATCH" });
      emitNotificationsChanged();
    } catch (err) {
      setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, isRead: false } : n)));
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
      setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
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
      await loadList(tab);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notifs.actionError"));
    } finally {
      setBusyRequestId(null);
    }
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
          className="hamame-dialog-enter fixed inset-x-3 top-16 z-50 max-h-[75vh] overflow-y-auto rounded-card border border-border bg-surface-2 p-2 shadow-card-lg sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80"
        >
          <div className="flex items-center justify-between gap-2 px-2 py-1">
            <p className="text-body font-semibold text-text-primary">{t("nav.notifications")}</p>
            {unreadCount > 0 ? (
              <button
                type="button"
                disabled={markingAll}
                onClick={() => void markAllRead()}
                className="min-h-touch-target px-2 text-meta font-semibold text-text-primary underline underline-offset-2 transition hover:opacity-80 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {markingAll ? "…" : t("notifs.markAll")}
              </button>
            ) : null}
          </div>
          {actionError ? (
            <p role="alert" className="mx-2 mb-1 rounded-control border border-danger/40 bg-surface-1 px-2.5 py-1.5 text-caption text-danger">
              {actionError}
            </p>
          ) : null}
          <div className="flex gap-1 overflow-x-auto px-1 py-1" role="group" aria-label={t("notifs.filterAria")}>
            {TABS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={tab === entry.id}
                onClick={() => setTab(entry.id)}
                className={cx(
                  "shrink-0 rounded-pill px-3 py-1 text-meta font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                  tab === entry.id
                    ? "bg-accent-primary text-on-accent"
                    : "text-text-secondary hover:bg-surface-3 hover:text-text-primary"
                )}
              >
                {t(entry.labelKey)}
              </button>
            ))}
          </div>
          {requests.length > 0 ? (
            <ul className="mb-1 flex flex-col gap-1 border-b border-border pb-2">
              {requests.map((request) => (
                <li key={request.userId} className="rounded-control px-3 py-2">
                  <p className="truncate text-body font-medium text-text-primary">{request.fullName ?? "—"}</p>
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
            <p className="px-3 py-6 text-center text-meta text-text-tertiary">{t("builder.loadingShort")}</p>
          ) : error ? (
            <p role="alert" className="px-3 py-6 text-center text-meta text-danger">{error}</p>
          ) : items.length === 0 ? (
            <p className="px-3 py-6 text-center text-meta text-text-secondary">{t("notifs.empty")}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void markRead(item)}
                    className="block w-full rounded-control px-3 py-2 text-left transition hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    <span className="flex items-center gap-2">
                      {!item.isRead ? (
                        <span className="h-2 w-2 shrink-0 rounded-full bg-accent-primary" aria-hidden />
                      ) : null}
                      <span className="min-w-0 flex-1 truncate text-body font-medium text-text-primary">
                        {item.title}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-meta text-text-secondary">{item.body}</span>
                    <span className="mt-0.5 block text-caption text-text-tertiary">{formatWhen(item.createdAt, lang)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-1 border-t border-border px-2 pb-1 pt-2">
            <Link
              href="/notifications"
              onClick={() => setOpen(false)}
              className="block rounded-control px-3 py-2 text-center text-body font-semibold text-text-primary transition hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("bell.viewAll")}
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
