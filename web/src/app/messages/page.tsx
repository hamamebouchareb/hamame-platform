"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { apiFetch, ApiError } from "@/lib/api";
import { AppHeader, EmptyState, Footer, LoadingSkeleton, UserAvatar } from "@/components";
import { cx } from "@/lib/cx";
import { isQuestionShare, shareLabel } from "@/lib/share-message";
import { MessageBody } from "@/components/ShareWithFriend";
import { PresenceDot } from "@/components/PresenceDot";
import { DmComposer } from "@/components/DmComposer";
import { FriendsPanel } from "@/components/FriendsPanel";
import { Icon } from "@/components/Icon";
import { onFriendsChanged } from "@/lib/sync-events";
import type { ConversationSummary, DirectMessageItem } from "@/lib/dm-types";

export type { ConversationSummary } from "@/lib/dm-types";

interface FriendItem {
  id: string;
  fullName: string | null;
}

interface StudyInviteIncoming {
  id: string;
  sender: { id: string; fullName: string | null };
  module: { id: string; name: string } | null;
  createdAt: string;
}

interface StudyInviteOutgoing {
  id: string;
  recipient: { id: string; fullName: string | null };
  module: { id: string; name: string } | null;
  status: string;
  createdAt: string;
}

type InboxFilter = "all" | "unread" | "online";

const POLL_INTERVAL_MS = 12000;
const INVITES_POLL_EVERY_N_TICKS = 5;
const MESSAGE_LIMIT = 50;
const NEAR_BOTTOM_PX = 120;
const GROUP_WINDOW_MS = 3 * 60 * 1000;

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

function formatTimeOnly(iso: string, lang: UiLanguage): string {
  try {
    return new Date(iso).toLocaleTimeString(localeFor(lang), {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function calendarDayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDayDivider(
  iso: string,
  lang: UiLanguage,
  todayLabel: string,
  yesterdayLabel: string
): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startMsg = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startToday - startMsg) / (24 * 60 * 60 * 1000));
  if (diffDays === 0) return todayLabel;
  if (diffDays === 1) return yesterdayLabel;
  return d.toLocaleDateString(localeFor(lang), {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

function isNearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
}

export default function MessagesPage() {
  const { logout } = useAuth();
  const router = useRouter();
  const { user, isHydrated } = useRequireAuth();
  const { lang, t } = useLanguage();

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [friends, setFriends] = useState<FriendItem[]>([]);
  const [pendingFriendRequestsCount, setPendingFriendRequestsCount] = useState(0);
  const [incomingInvites, setIncomingInvites] = useState<StudyInviteIncoming[]>([]);
  const [outgoingInvites, setOutgoingInvites] = useState<StudyInviteOutgoing[]>([]);
  const [showPastInvites, setShowPastInvites] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadingThreadId, setLoadingThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<DirectMessageItem[]>([]);
  const [hasNewMessagesBelow, setHasNewMessagesBelow] = useState(false);

  const [inboxSearch, setInboxSearch] = useState("");
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>("all");

  const [imageUrl, setImageUrl] = useState("");
  const [resourceQuery, setResourceQuery] = useState("");
  const [resourceHits, setResourceHits] = useState<{ id: string; title: string }[]>([]);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [sendingStarter, setSendingStarter] = useState(false);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [friendsOpen, setFriendsOpen] = useState(false);

  const historyRef = useRef<HTMLDivElement>(null);
  const shouldAutoScrollRef = useRef(true);
  const prevMessageCountRef = useRef(0);
  const selectedIdRef = useRef<string | null>(null);
  const queryOpened = useRef(false);
  const inFlightPollRef = useRef(false);
  const pollTickRef = useRef(0);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const messagesRef = useRef<DirectMessageItem[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Smart auto-scroll: scroll automatically on thread switch, own send, or when already near bottom.
  // Otherwise surface the floating "Nouveaux messages ↓" pill.
  useEffect(() => {
    const el = historyRef.current;
    const prevCount = prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;
    if (!el || messages.length === 0) return;

    const forceScroll = shouldAutoScrollRef.current;
    if (forceScroll || isNearBottom(el)) {
      shouldAutoScrollRef.current = false;
      el.scrollTo({ top: el.scrollHeight, behavior: forceScroll ? "auto" : "smooth" });
      setHasNewMessagesBelow(false);
    } else if (messages.length > prevCount) {
      setHasNewMessagesBelow(true);
    }
  }, [selectedId, messages.length]);

  function handleLogout() {
    logout();
    router.push("/login");
  }

  const loadConversations = useCallback(async () => {
    const data = await apiFetch<{ conversations: ConversationSummary[] }>(
      "/dms/conversations?page=1&limit=50"
    );
    setConversations(data.conversations);
  }, []);

  const loadFriends = useCallback(async () => {
    const [friendsData, requestsData] = await Promise.all([
      apiFetch<{ friends: FriendItem[] }>("/friends"),
      apiFetch<{ requests: { userId: string }[] }>("/friends/requests"),
    ]);
    setFriends(friendsData.friends);
    setPendingFriendRequestsCount(requestsData.requests.length);
  }, []);

  const loadInvites = useCallback(async () => {
    const data = await apiFetch<{ incoming: StudyInviteIncoming[]; outgoing: StudyInviteOutgoing[] }>(
      "/study-invites"
    );
    setIncomingInvites(data.incoming);
    setOutgoingInvites(data.outgoing);
  }, []);

  const loadMessages = useCallback(async (conversationId: string, after?: string) => {
    const query = after ? `?after=${encodeURIComponent(after)}&limit=${MESSAGE_LIMIT}` : `?limit=${MESSAGE_LIMIT}`;
    const data = await apiFetch<{ messages: DirectMessageItem[] }>(
      `/dms/conversations/${conversationId}/messages${query}`
    );
    if (selectedIdRef.current !== conversationId) return;
    if (!after) {
      setMessages(data.messages);
    } else if (data.messages.length > 0) {
      setMessages((prev) => {
        const known = new Set(prev.map((m) => m.id));
        const fresh = data.messages.filter((m) => !known.has(m.id));
        return fresh.length > 0 ? [...prev, ...fresh] : prev;
      });
    }
    if (data.messages.length > 0) {
      const hasUnreadIncoming = data.messages.some((m) => m.senderId !== user?.id && !m.readAt);
      if (hasUnreadIncoming) {
        await apiFetch(`/dms/conversations/${conversationId}/read`, { method: "POST" });
        setConversations((prev) =>
          prev.map((c) => (c.id === conversationId ? { ...c, unreadCount: 0 } : c))
        );
      }
    }
  }, [user?.id]);

  // Initial page hydration
  useEffect(() => {
    if (!isHydrated || !user) return;
    let cancelled = false;
    (async () => {
      try {
        await loadConversations();
        if (cancelled) return;
        await loadFriends();
        if (cancelled) return;
        await loadInvites();
        if (cancelled) return;
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : t("dms.loadFailed"));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isHydrated, user, loadConversations, loadFriends, loadInvites, t]);

  // Keep friend list & incoming request badge synced when FriendsPanel or NotificationsBell acts
  useEffect(() => {
    if (!isHydrated || !user) return;
    return onFriendsChanged(() => {
      void loadFriends().catch(() => undefined);
    });
  }, [isHydrated, user, loadFriends]);

  // Handle ?c=<conversationId> and ?tab=friends deep links
  useEffect(() => {
    if (queryOpened.current || isLoading) return;
    const params = new URLSearchParams(window.location.search);
    const id = params.get("c");
    const tabParam = params.get("tab");
    if (!id && tabParam !== "friends") return;
    queryOpened.current = true;
    if (tabParam === "friends") {
      queueMicrotask(() => {
        setFriendsOpen(true);
        setPickerOpen(false);
      });
    }
    if (id) {
      selectConversation(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversations, isLoading]);

  // Throttled polling loop (12s, visibility-paused, overlap-guarded, invites every 5th tick)
  // + immediate refresh on tab visibility regain and window focus.
  useEffect(() => {
    if (!isHydrated || !user) return;

    const runPoll = async (forceInvites = false) => {
      if (document.visibilityState !== "visible") return;
      if (inFlightPollRef.current) return;
      inFlightPollRef.current = true;
      try {
        pollTickRef.current += 1;
        await loadConversations();
        const current = selectedIdRef.current;
        if (current) {
          const last = messagesRef.current[messagesRef.current.length - 1];
          await loadMessages(current, last?.createdAt);
        }
        if (forceInvites || pollTickRef.current % INVITES_POLL_EVERY_N_TICKS === 0) {
          await loadInvites();
        }
      } catch {
        // transient poll failure — next tick retries silently
      } finally {
        inFlightPollRef.current = false;
      }
    };

    const interval = window.setInterval(() => {
      void runPoll(false);
    }, POLL_INTERVAL_MS);

    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void runPoll(true);
      }
    };
    const onFocus = () => {
      void runPoll(false);
    };

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [isHydrated, user, loadConversations, loadMessages, loadInvites]);

  async function openWithFriend(friendId: string) {
    setPickerOpen(false);
    setFriendsOpen(false);
    setActionNotice(null);
    try {
      const data = await apiFetch<{ conversation: { id: string } }>("/dms/conversations", {
        method: "POST",
        body: JSON.stringify({ userId: friendId }),
      });
      await loadConversations();
      selectConversation(data.conversation.id);
    } catch (err) {
      setActionNotice(err instanceof ApiError ? err.message : t("dms.loadFailed"));
    }
  }

  function selectConversation(conversationId: string) {
    shouldAutoScrollRef.current = true;
    prevMessageCountRef.current = 0;
    setHasNewMessagesBelow(false);
    setSelectedId(conversationId);
    setLoadingThreadId(conversationId);
    setMessages([]);
    setSendError(null);
    void (async () => {
      try {
        await loadMessages(conversationId);
      } catch {
        if (selectedIdRef.current === conversationId) {
          setSendError(t("dms.loadFailed"));
        }
      } finally {
        setLoadingThreadId((curr) => (curr === conversationId ? null : curr));
      }
    })();
  }

  useEffect(() => {
    const q = resourceQuery.trim();
    if (q.length < 2) return;
    const handle = window.setTimeout(() => {
      apiFetch<{ resources: { id: string; title: string }[] }>(`/search?q=${encodeURIComponent(q)}`)
        .then((data) => setResourceHits(data.resources))
        .catch(() => setResourceHits([]));
    }, 250);
    return () => window.clearTimeout(handle);
  }, [resourceQuery]);

  function handleSentMessage(conversationId: string, message: DirectMessageItem) {
    shouldAutoScrollRef.current = true;
    setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
    setConversations((prev) => {
      const updated = prev.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              lastMessage: { body: message.body, fromMe: true, createdAt: message.createdAt },
              lastMessageAt: message.createdAt,
            }
          : c
      );
      return [...updated].sort(
        (a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime()
      );
    });
  }

  async function sendStarter(text: string) {
    const conversationId = selectedId;
    if (!conversationId || sendingStarter) return;
    setSendingStarter(true);
    setSendError(null);
    try {
      const data = await apiFetch<{ message: DirectMessageItem }>(
        `/dms/conversations/${conversationId}/messages`,
        { method: "POST", body: JSON.stringify({ body: text }) }
      );
      handleSentMessage(conversationId, data.message);
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : t("dms.sendFailed"));
    } finally {
      setSendingStarter(false);
    }
  }

  async function sendShare(payload: { imageUrl?: string; resourceId?: string }) {
    const conversationId = selectedId;
    if (!conversationId) return;
    setSendError(null);
    try {
      const data = await apiFetch<{ message: DirectMessageItem }>(
        `/dms/conversations/${conversationId}/messages`,
        { method: "POST", body: JSON.stringify(payload) }
      );
      setImageUrl("");
      setResourceQuery("");
      setResourceHits([]);
      handleSentMessage(conversationId, data.message);
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : t("dms.sendFailed"));
    }
  }

  async function inviteToStudy(conversationId: string) {
    const conversation = conversations.find((c) => c.id === conversationId);
    if (!conversation) return;
    setActionNotice(null);
    try {
      await apiFetch("/study-invites", {
        method: "POST",
        body: JSON.stringify({ recipientId: conversation.otherUser.id }),
      });
      await loadInvites();
      setActionNotice(t("dms.inviteSent"));
    } catch (err) {
      setActionNotice(err instanceof ApiError ? err.message : t("dms.loadFailed"));
    }
  }

  async function decideInvite(inviteId: string, decision: "accept" | "decline") {
    setActionNotice(null);
    try {
      await apiFetch(`/study-invites/${inviteId}/${decision}`, { method: "POST" });
      await loadInvites();
      setActionNotice(decision === "accept" ? t("dms.inviteAccepted") : t("dms.inviteDeclined"));
    } catch (err) {
      setActionNotice(err instanceof ApiError ? err.message : t("dms.loadFailed"));
    }
  }

  async function cancelInvite(inviteId: string) {
    setActionNotice(null);
    try {
      await apiFetch(`/study-invites/${inviteId}`, { method: "DELETE" });
      await loadInvites();
      setActionNotice(t("dms.inviteCancelled"));
    } catch (err) {
      setActionNotice(err instanceof ApiError ? err.message : t("dms.loadFailed"));
    }
  }

  const unreadConversationsCount = useMemo(
    () => conversations.filter((c) => c.unreadCount > 0).length,
    [conversations]
  );

  const onlineConversationsCount = useMemo(
    () => conversations.filter((c) => c.otherUser.online).length,
    [conversations]
  );

  const filteredConversations = useMemo(() => {
    const needle = inboxSearch.trim().toLowerCase();
    return conversations.filter((c) => {
      if (inboxFilter === "unread" && c.unreadCount === 0) return false;
      if (inboxFilter === "online" && !c.otherUser.online) return false;
      if (!needle) return true;
      const name = (c.otherUser.fullName ?? "").toLowerCase();
      const preview = c.lastMessage
        ? (shareLabel(c.lastMessage.body) ?? c.lastMessage.body).toLowerCase()
        : "";
      return name.includes(needle) || preview.includes(needle);
    });
  }, [conversations, inboxSearch, inboxFilter]);

  const pendingOutgoingInvites = useMemo(
    () => outgoingInvites.filter((inv) => inv.status === "pending"),
    [outgoingInvites]
  );

  const pastOutgoingInvites = useMemo(
    () => outgoingInvites.filter((inv) => inv.status !== "pending"),
    [outgoingInvites]
  );

  const visibleOutgoingInvites = showPastInvites ? outgoingInvites : pendingOutgoingInvites;
  const hasAnyInvites = incomingInvites.length > 0 || outgoingInvites.length > 0;

  function localizeInviteStatus(status: string): string {
    if (status === "pending") return t("dms.inviteStatus.pending");
    if (status === "accepted") return t("dms.inviteStatus.accepted");
    if (status === "declined") return t("dms.inviteStatus.declined");
    return status;
  }

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-dvh items-center justify-center px-card-padding">
        <LoadingSkeleton className="h-8 w-48" ariaLabel={t("common.loading")} />
      </main>
    );
  }

  const selectedConversation = conversations.find((c) => c.id === selectedId) ?? null;
  const isThreadLoading = Boolean(selectedConversation && loadingThreadId === selectedConversation.id);

  const starterChips = [
    t("dms.starterRevise"),
    t("dms.starterAnnales"),
    t("dms.starterTrickyQcm"),
  ];

  return (
    <>
      <AppHeader user={user} onLogout={handleLogout} />

      <main className="mx-auto w-full max-w-5xl flex-1 px-card-padding py-section-gap">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-h2 font-bold leading-tight text-text-primary sm:text-h1">
              {t("dms.title")}
            </h1>
            <p className="mt-1 text-body text-text-secondary">{t("dms.subtitle")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={friendsOpen}
              onClick={() => {
                setFriendsOpen((open) => !open);
                setPickerOpen(false);
              }}
              className={cx(
                "inline-flex min-h-touch-target shrink-0 items-center justify-center gap-2 rounded-pill border px-4 text-body font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                friendsOpen
                  ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                  : "border-border bg-surface-1 text-text-primary hover:bg-surface-2"
              )}
            >
              <span>{t("dms.friendsBtn")}</span>
              {pendingFriendRequestsCount > 0 ? (
                <span className="inline-flex min-w-5 items-center justify-center rounded-pill bg-accent-primary px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-on-accent">
                  {pendingFriendRequestsCount > 99 ? "99+" : pendingFriendRequestsCount}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              aria-pressed={pickerOpen}
              onClick={() => {
                setPickerOpen((open) => !open);
                setFriendsOpen(false);
              }}
              className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-pill bg-accent-primary px-4 text-body font-medium text-on-accent transition hover:bg-accent-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("dms.newConversation")}
            </button>
          </div>
        </div>

        {friendsOpen ? (
          <div className="mt-4">
            <FriendsPanel />
          </div>
        ) : null}

        {pickerOpen ? (
          <div className="mt-4 rounded-card border border-border bg-surface-1 p-card-padding">
            <p className="text-body font-medium text-text-primary">{t("dms.chooseFriend")}</p>
            {friends.length === 0 ? (
              <p className="mt-2 text-body text-text-secondary">{t("dms.noFriends")}</p>
            ) : (
              <ul className="mt-3 flex flex-wrap gap-2">
                {friends.map((friend) => (
                  <li key={friend.id}>
                    <button
                      type="button"
                      onClick={() => void openWithFriend(friend.id)}
                      className="inline-flex min-h-touch-target items-center rounded-pill border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      {friend.fullName ?? "—"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {actionNotice ? (
          <p role="status" className="mt-4 rounded-card border border-border bg-surface-1 p-card-padding text-body text-text-secondary">
            {actionNotice}
          </p>
        ) : null}

        {hasAnyInvites ? (
          <section className="mt-4 rounded-card border border-border bg-surface-1 p-card-padding" aria-label={t("dms.invitesTitle")}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-body font-semibold text-text-primary">{t("dms.invitesTitle")}</h2>
              {pastOutgoingInvites.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setShowPastInvites((v) => !v)}
                  className="text-caption font-medium text-accent-soft hover:underline"
                >
                  {showPastInvites
                    ? t("dms.hidePastInvites")
                    : t("dms.showPastInvites", { count: pastOutgoingInvites.length })}
                </button>
              ) : null}
            </div>
            {incomingInvites.length === 0 && visibleOutgoingInvites.length === 0 ? (
              <p className="mt-2 text-body text-text-secondary">{t("dms.invitesEmpty")}</p>
            ) : (
              <ul className="mt-3 flex flex-col gap-2">
                {incomingInvites.map((invite) => (
                  <li key={invite.id} className="flex flex-wrap items-center gap-2 rounded-control border border-border p-3">
                    <span className="min-w-0 flex-1 text-body text-text-primary">
                      {t("dms.inviteFrom", { name: invite.sender.fullName ?? "—" })}
                      {invite.module ? (
                        <span className="text-text-secondary"> {t("dms.inviteFromModule", { module: invite.module.name })}</span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      onClick={() => void decideInvite(invite.id, "accept")}
                      className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-primary px-4 text-body font-medium text-on-accent transition hover:bg-accent-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      {t("dms.accept")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void decideInvite(invite.id, "decline")}
                      className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      {t("dms.decline")}
                    </button>
                  </li>
                ))}
                {visibleOutgoingInvites.map((invite) => (
                  <li key={invite.id} className="flex flex-wrap items-center gap-2 rounded-control border border-border p-3">
                    <span className="min-w-0 flex-1 text-body text-text-secondary">
                      {invite.recipient.fullName ?? "—"} · {localizeInviteStatus(invite.status)}
                    </span>
                    {invite.status === "pending" ? (
                      <button
                        type="button"
                        onClick={() => void cancelInvite(invite.id)}
                        className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                      >
                        {t("dms.cancel")}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        {isLoading ? (
          <div className="mt-4 flex flex-col gap-3" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <LoadingSkeleton key={i} className="h-16 w-full rounded-card" />
            ))}
          </div>
        ) : error ? (
          <div className="mt-4 rounded-card border border-danger bg-surface-1 p-card-padding">
            <p role="alert" className="text-body text-danger">{error}</p>
          </div>
        ) : conversations.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              title={t("dms.noConversations")}
              description={t("dms.noConversationsDesc")}
              action={{ label: t("dms.newConversation"), onClick: () => setPickerOpen(true) }}
            />
          </div>
        ) : (
          <div className="mt-4 grid min-h-[24rem] overflow-hidden rounded-card-lg border border-border bg-surface-1 shadow-card md:h-[min(calc(100dvh-17rem),46rem)] md:grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)]">
            {/* Conversation list — full pane on mobile until a thread is opened. */}
            <aside
              aria-label={t("dms.title")}
              className={cx(
                "flex min-h-0 min-w-0 flex-col border-b border-border md:border-b-0 md:border-r",
                selectedId ? "hidden md:flex" : "flex"
              )}
            >
              {/* Inbox Search & Filter Bar */}
              <div className="flex shrink-0 flex-col gap-2 border-b border-border p-2.5">
                <input
                  type="search"
                  value={inboxSearch}
                  onChange={(e) => setInboxSearch(e.target.value)}
                  placeholder={t("dms.searchPlaceholder")}
                  aria-label={t("dms.searchPlaceholder")}
                  className="min-h-10 w-full rounded-pill border border-border bg-surface-2 px-3.5 text-[16px] text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:text-meta"
                />
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("dms.filterAria")}>
                  {(
                    [
                      { id: "all" as const, label: t("dms.filterAll"), count: 0 },
                      { id: "unread" as const, label: t("dms.filterUnread"), count: unreadConversationsCount },
                      { id: "online" as const, label: t("dms.filterOnline"), count: onlineConversationsCount },
                    ]
                  ).map((pill) => {
                    const active = inboxFilter === pill.id;
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setInboxFilter(pill.id)}
                        className={cx(
                          "inline-flex items-center gap-1 rounded-pill px-2.5 py-1 text-caption font-semibold transition",
                          active
                            ? "bg-accent-primary text-on-accent"
                            : "bg-surface-2 text-text-secondary hover:bg-surface-3 hover:text-text-primary"
                        )}
                      >
                        <span>{pill.label}</span>
                        {pill.count > 0 ? (
                          <span
                            className={cx(
                              "rounded-pill px-1.5 text-[10px] font-bold tabular-nums",
                              active ? "bg-white/20 text-on-accent" : "bg-surface-3 text-text-primary"
                            )}
                          >
                            {pill.count}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>

              <ul className="min-h-0 flex-1 overflow-y-auto">
                {filteredConversations.length === 0 ? (
                  <li className="px-4 py-8 text-center text-meta text-text-secondary">
                    {t("dms.noMatchingConversations")}
                  </li>
                ) : (
                  filteredConversations.map((conversation) => {
                    const unread = conversation.unreadCount > 0;
                    return (
                      <li key={conversation.id}>
                        <button
                          type="button"
                          onClick={() => selectConversation(conversation.id)}
                          aria-current={selectedId === conversation.id ? "true" : undefined}
                          className={cx(
                            "flex w-full items-center gap-3 px-3 py-2.5 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                            selectedId === conversation.id
                              ? "bg-surface-3"
                              : "hover:bg-surface-2"
                          )}
                        >
                          <span className="relative shrink-0">
                            <UserAvatar
                              name={conversation.otherUser.fullName}
                              seed={conversation.otherUser.id}
                              photoUrl={conversation.otherUser.profilePhotoUrl}
                              size={44}
                            />
                            <PresenceDot online={conversation.otherUser.online} />
                            {unread ? (
                              <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-pill bg-accent-primary ring-2 ring-surface-1" />
                            ) : null}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                className={cx(
                                  "min-w-0 flex-1 truncate text-body",
                                  unread ? "font-bold text-text-primary" : "font-semibold text-text-primary"
                                )}
                              >
                                {conversation.otherUser.fullName ?? "—"}
                              </span>
                              {conversation.lastMessage ? (
                                <span className="shrink-0 text-caption text-text-tertiary">
                                  {formatWhen(conversation.lastMessage.createdAt, lang)}
                                </span>
                              ) : null}
                            </span>
                            <span
                              className={cx(
                                "mt-0.5 block truncate text-[12px]",
                                unread ? "text-text-primary" : "text-text-secondary"
                              )}
                            >
                              {conversation.lastMessage
                                ? conversation.lastMessage.fromMe
                                  ? t("dms.fromMe", {
                                      message: shareLabel(conversation.lastMessage.body) ?? conversation.lastMessage.body,
                                    })
                                  : (shareLabel(conversation.lastMessage.body) ?? conversation.lastMessage.body)
                                : ""}
                            </span>
                          </span>
                          {unread ? (
                            <span className="shrink-0 rounded-pill bg-accent-primary px-2 py-0.5 text-[10px] font-bold text-on-accent tabular-nums">
                              {conversation.unreadCount > 99 ? "99+" : conversation.unreadCount}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })
                )}
              </ul>
            </aside>

            {/* Thread pane — swaps in on mobile once a conversation is open. */}
            <section
              className={cx(
                "flex min-h-0 min-w-0 flex-col",
                selectedId ? "flex" : "hidden md:flex"
              )}
            >
              <div className="min-h-[28rem] bg-surface-1 md:flex md:h-full md:min-h-0 md:flex-col">
                {selectedConversation ? (
                  <div className="flex h-full flex-col md:min-h-0">
                    <div className="flex items-center justify-between gap-2 border-b border-border p-card-padding">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedId(null)}
                          aria-label={t("dms.backToList")}
                          className="-ml-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary md:hidden"
                        >
                          <Icon name="arrowLeft" size={18} />
                        </button>
                        <Link
                          href={`/amis/${selectedConversation.otherUser.id}`}
                          className="group flex min-w-0 items-center gap-2.5 rounded-control focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                        >
                          <span className="relative shrink-0">
                            <UserAvatar
                              name={selectedConversation.otherUser.fullName}
                              seed={selectedConversation.otherUser.id}
                              photoUrl={selectedConversation.otherUser.profilePhotoUrl}
                              size={40}
                            />
                            <PresenceDot online={selectedConversation.otherUser.online} />
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-body font-semibold text-text-primary group-hover:underline">
                              {selectedConversation.otherUser.fullName ?? "—"}
                            </span>
                            {selectedConversation.otherUser.online ? (
                              <span className="block text-caption font-medium text-success">
                                {t("dms.onlineNow")}
                              </span>
                            ) : null}
                          </span>
                        </Link>
                      </div>
                      <button
                        type="button"
                        onClick={() => void inviteToStudy(selectedConversation.id)}
                        className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-pill border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                      >
                        {t("dms.inviteToStudy")}
                      </button>
                    </div>

                    <div className="relative min-h-0 flex-1">
                      <div
                        ref={historyRef}
                        onScroll={() => {
                          if (historyRef.current && isNearBottom(historyRef.current)) {
                            setHasNewMessagesBelow(false);
                          }
                        }}
                        className="h-full overflow-y-auto p-card-padding"
                      >
                        <div className="mb-3 flex justify-center">
                          <p
                            data-dm-retention-notice=""
                            className="inline-flex items-center rounded-pill border border-border bg-surface-2/70 px-3 py-1 text-center text-xs text-text-tertiary"
                          >
                            {t("dms.retentionNotice")}
                          </p>
                        </div>
                        {isThreadLoading ? (
                          <div className="flex flex-col gap-3" aria-busy="true" aria-label={t("common.loading")}>
                            {[0, 1, 2, 3].map((row) => (
                              <div key={row} className={cx("flex", row % 2 ? "justify-end" : "justify-start")}>
                                <LoadingSkeleton className="h-11 w-44 rounded-2xl" />
                              </div>
                            ))}
                          </div>
                        ) : messages.length === 0 ? (
                          <div className="flex h-full flex-col items-center justify-center gap-3 py-6 text-center">
                            <p className="text-body text-text-secondary">{t("dms.emptyThreadHint")}</p>
                            <div className="flex flex-wrap justify-center gap-2">
                              {starterChips.map((starter) => (
                                <button
                                  key={starter}
                                  type="button"
                                  disabled={sendingStarter}
                                  onClick={() => void sendStarter(starter)}
                                  className="min-h-touch-target rounded-pill border border-border bg-surface-2 px-3.5 py-1.5 text-meta font-medium text-text-primary transition hover:border-accent-primary/50 hover:bg-surface-3 disabled:opacity-50"
                                >
                                  {starter}
                                </button>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <ul className="flex flex-col">
                            {messages.map((message, index) => {
                              const prev = index > 0 ? messages[index - 1] : null;
                              const dayKey = calendarDayKey(message.createdAt);
                              const prevDayKey = prev ? calendarDayKey(prev.createdAt) : null;
                              const showDayDivider = dayKey !== prevDayKey;
                              const sameSenderGrouped =
                                !showDayDivider &&
                                prev !== null &&
                                prev.senderId === message.senderId &&
                                Math.abs(
                                  new Date(message.createdAt).getTime() - new Date(prev.createdAt).getTime()
                                ) <= GROUP_WINDOW_MS;

                              const fromMe = message.senderId === user.id;
                              const questionCard = isQuestionShare(message.body);
                              return (
                                <Fragment key={message.id}>
                                  {showDayDivider ? (
                                    <li className="my-3 flex justify-center">
                                      <span className="rounded-pill bg-surface-2 px-3 py-0.5 text-caption font-medium text-text-tertiary">
                                        {formatDayDivider(
                                          message.createdAt,
                                          lang,
                                          t("dms.dayToday"),
                                          t("dms.dayYesterday")
                                        )}
                                      </span>
                                    </li>
                                  ) : null}
                                  <li
                                    className={cx(
                                      "flex",
                                      fromMe ? "justify-end" : "justify-start",
                                      index === 0 || showDayDivider
                                        ? ""
                                        : sameSenderGrouped
                                          ? "mt-0.5"
                                          : "mt-2.5"
                                    )}
                                  >
                                    <div
                                      className={cx(
                                        questionCard
                                          ? "w-full max-w-sm"
                                          : cx(
                                              "max-w-[75%] px-3 py-2 text-body",
                                              fromMe
                                                ? "rounded-2xl rounded-br-sm bg-accent-primary text-on-accent"
                                                : "rounded-2xl rounded-bl-sm bg-surface-2 text-text-primary"
                                            )
                                      )}
                                    >
                                      <MessageBody body={message.body} />
                                      <p
                                        className={cx(
                                          "mt-1 flex items-center gap-1 text-caption",
                                          fromMe ? "justify-end" : "justify-start",
                                          questionCard || !fromMe ? "text-text-tertiary" : "text-on-accent/75"
                                        )}
                                      >
                                        <span>{formatTimeOnly(message.createdAt, lang)}</span>
                                        {fromMe ? (
                                          <span
                                            aria-label={message.readAt ? t("dms.readReceiptRead") : t("dms.readReceiptSent")}
                                            title={message.readAt ? t("dms.readReceiptRead") : t("dms.readReceiptSent")}
                                          >
                                            {message.readAt ? "✓✓" : "✓"}
                                          </span>
                                        ) : null}
                                      </p>
                                    </div>
                                  </li>
                                </Fragment>
                              );
                            })}
                          </ul>
                        )}
                      </div>

                      {hasNewMessagesBelow ? (
                        <button
                          type="button"
                          onClick={() => {
                            const el = historyRef.current;
                            if (el) {
                              el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                            }
                            setHasNewMessagesBelow(false);
                          }}
                          className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-pill bg-accent-primary px-3.5 py-1.5 text-caption font-semibold text-on-accent shadow-card transition hover:brightness-110"
                        >
                          {t("dms.newMessagesBelow")}
                        </button>
                      ) : null}
                    </div>

                    {sendError ? (
                      <p role="alert" className="shrink-0 px-card-padding pb-2 text-caption text-danger">
                        {sendError}
                      </p>
                    ) : null}

                    <DmComposer
                      key={selectedConversation.id}
                      className="shrink-0 px-card-padding"
                      conversationId={selectedConversation.id}
                      onSent={(message) => handleSentMessage(selectedConversation.id, message)}
                    />
                    {extrasOpen ? (
                      <div className="shrink-0 flex flex-col gap-2 border-t border-border px-card-padding py-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-caption font-medium text-text-secondary">
                            {t("dms.extrasShare")}
                          </span>
                          <button
                            type="button"
                            onClick={() => setExtrasOpen(false)}
                            aria-label={t("common.close")}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary"
                          >
                            <Icon name="close" size={14} />
                          </button>
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="url"
                            value={imageUrl}
                            onChange={(event) => setImageUrl(event.target.value)}
                            placeholder={t("friends.photoPh")}
                            aria-label={t("friends.photoPh")}
                            className="min-h-10 min-w-0 flex-1 rounded-pill border border-border bg-surface-2 px-3 text-[16px] text-text-primary placeholder:text-text-tertiary sm:text-meta"
                          />
                          <button
                            type="button"
                            disabled={!imageUrl.trim().startsWith("https://")}
                            onClick={() => void sendShare({ imageUrl: imageUrl.trim() })}
                            aria-label={t("friends.share")}
                            className="shrink-0 rounded-pill px-3 py-1.5 text-caption font-medium text-accent-soft disabled:opacity-40"
                          >
                            {t("friends.share")}
                          </button>
                        </div>
                        <input
                          type="search"
                          value={resourceQuery}
                          onChange={(event) => {
                            const val = event.target.value;
                            setResourceQuery(val);
                            if (val.trim().length < 2) setResourceHits([]);
                          }}
                          placeholder={t("friends.resourcePh")}
                          aria-label={t("friends.resourcePh")}
                          className="min-h-10 w-full rounded-pill border border-border bg-surface-2 px-3 text-[16px] text-text-primary placeholder:text-text-tertiary sm:text-meta"
                        />
                        {resourceHits.length > 0 ? (
                          <ul className="max-h-32 overflow-y-auto" aria-label={t("friends.resourcePh")}>
                            {resourceHits.map((resource) => (
                              <li key={resource.id}>
                                <button
                                  type="button"
                                  onClick={() => void sendShare({ resourceId: resource.id })}
                                  className="block w-full truncate rounded-control px-2 py-1 text-left text-meta text-text-primary hover:bg-surface-2"
                                >
                                  {resource.title}
                                </button>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ) : (
                      <div className="shrink-0 px-2 pb-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setExtrasOpen(true)}
                          aria-expanded={extrasOpen}
                          className="inline-flex min-h-touch-target items-center gap-1.5 rounded-pill px-2 text-caption font-medium text-text-secondary transition hover:bg-surface-2 hover:text-text-primary"
                        >
                          <Icon name="plus" size={14} />
                          {t("dms.extrasShare")}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center gap-1 p-section-gap text-center">
                    <p className="text-body font-semibold text-text-primary">{t("dms.emptyThread")}</p>
                    <p className="max-w-xs text-body text-text-secondary">{t("dms.emptyThreadHint")}</p>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </main>

      <Footer />
    </>
  );
}
