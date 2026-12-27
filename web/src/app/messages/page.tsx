"use client";

import Image from "next/image";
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
import { isQuestionShare, parseShare, shareLabel } from "@/lib/share-message";
import { MessageBody } from "@/components/ShareWithFriend";
import { PresenceDot } from "@/components/PresenceDot";
import { DmComposer } from "@/components/DmComposer";
import { FriendsPanel } from "@/components/FriendsPanel";
import { Icon } from "@/components/Icon";
import { onFriendsChanged } from "@/lib/sync-events";
import type {
  ConversationSummary,
  DirectMessageItem,
  DirectMessagesResponse,
} from "@/lib/dm-types";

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
type StudyToolsTab = "prompts" | "resource" | "image";

const POLL_INTERVAL_MS = 12000;
const INVITES_POLL_EVERY_N_TICKS = 5;
const MESSAGE_LIMIT = 50;
const NEAR_BOTTOM_PX = 120;
const GROUP_WINDOW_MS = 3 * 60 * 1000;

function timestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = new Date(iso).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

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

function applyReadReceipts(
  list: DirectMessageItem[],
  myUserId: string | undefined,
  otherUserLastReadAt: string | null | undefined
): DirectMessageItem[] {
  if (!myUserId || !otherUserLastReadAt) return list;
  const cutoff = timestampMs(otherUserLastReadAt);
  if (cutoff === 0) return list;
  let changed = false;
  const next = list.map((msg) => {
    if (msg.senderId === myUserId && !msg.readAt && timestampMs(msg.createdAt) <= cutoff) {
      changed = true;
      return { ...msg, readAt: otherUserLastReadAt };
    }
    return msg;
  });
  return changed ? next : list;
}

function isGroupedPair(a: DirectMessageItem | null, b: DirectMessageItem | null): boolean {
  if (!a || !b) return false;
  if (a.senderId !== b.senderId) return false;
  if (calendarDayKey(a.createdAt) !== calendarDayKey(b.createdAt)) return false;
  return Math.abs(timestampMs(b.createdAt) - timestampMs(a.createdAt)) <= GROUP_WINDOW_MS;
}

function bubbleRadiiClass(fromMe: boolean, groupedPrev: boolean, groupedNext: boolean): string {
  if (fromMe) {
    if (groupedPrev && groupedNext) return "rounded-2xl rounded-r-md";
    if (groupedPrev) return "rounded-2xl rounded-tr-md rounded-br-sm";
    if (groupedNext) return "rounded-2xl rounded-br-md";
    return "rounded-2xl rounded-br-sm";
  }
  if (groupedPrev && groupedNext) return "rounded-2xl rounded-l-md";
  if (groupedPrev) return "rounded-2xl rounded-tl-md rounded-bl-sm";
  if (groupedNext) return "rounded-2xl rounded-bl-md";
  return "rounded-2xl rounded-bl-sm";
}

function searchableMessageText(body: string): string {
  const parsed = parseShare(body);
  if (!parsed) return body;
  const label = shareLabel(body) ?? "";
  const note = parsed.note ?? "";
  return `${label} ${note}`.trim();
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
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [newMessagesBelowCount, setNewMessagesBelowCount] = useState(0);

  const [inboxSearch, setInboxSearch] = useState("");
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>("all");

  // Per-conversation unsent drafts
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  // In-thread message search
  const [threadSearchOpen, setThreadSearchOpen] = useState(false);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");

  // Study tools & share drawer
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [toolsTab, setToolsTab] = useState<StudyToolsTab>("prompts");
  const [imageUrl, setImageUrl] = useState("");
  const [imagePreviewError, setImagePreviewError] = useState(false);
  const [resourceQuery, setResourceQuery] = useState("");
  const [resourceHits, setResourceHits] = useState<{ id: string; title: string }[]>([]);
  const [resourceSearching, setResourceSearching] = useState(false);
  const [sendingQuick, setSendingQuick] = useState(false);

  // Copy feedback
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [friendsOpen, setFriendsOpen] = useState(false);

  const historyRef = useRef<HTMLDivElement>(null);
  const shouldAutoScrollRef = useRef(true);
  const isPrependingRef = useRef(false);
  const prevMessageCountRef = useRef(0);
  const selectedIdRef = useRef<string | null>(null);
  const queryOpened = useRef(false);
  const inFlightPollRef = useRef(false);
  const pollTickRef = useRef(0);
  const resourceSearchSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const messagesRef = useRef<DirectMessageItem[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Smart auto-scroll: scroll automatically on thread switch, own send, or when already near bottom.
  // Skip when prepending older messages (scroll position is restored manually).
  useEffect(() => {
    const el = historyRef.current;
    const prevCount = prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;
    if (!el || messages.length === 0) return;

    if (isPrependingRef.current) {
      isPrependingRef.current = false;
      return;
    }

    const forceScroll = shouldAutoScrollRef.current;
    if (forceScroll || isNearBottom(el)) {
      shouldAutoScrollRef.current = false;
      el.scrollTo({ top: el.scrollHeight, behavior: forceScroll ? "auto" : "smooth" });
      setNewMessagesBelowCount(0);
    } else if (messages.length > prevCount) {
      const added = messages.length - prevCount;
      setNewMessagesBelowCount((prev) => prev + added);
    }
  }, [selectedId, messages.length]);

  function handleLogout() {
    logout();
    router.push("/login");
  }

  const loadConversations = useCallback(async (keepActiveReadId?: string | null) => {
    const data = await apiFetch<{ conversations: ConversationSummary[] }>(
      "/dms/conversations?page=1&limit=50"
    );
    const activeId = keepActiveReadId ?? selectedIdRef.current;
    const nextList = activeId
      ? data.conversations.map((c) => (c.id === activeId ? { ...c, unreadCount: 0 } : c))
      : data.conversations;
    setConversations(nextList);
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

  const loadMessages = useCallback(
    async (conversationId: string, after?: string) => {
      const query = after
        ? `?after=${encodeURIComponent(after)}&limit=${MESSAGE_LIMIT}`
        : `?limit=${MESSAGE_LIMIT}`;
      const data = await apiFetch<DirectMessagesResponse>(
        `/dms/conversations/${conversationId}/messages${query}`
      );
      if (selectedIdRef.current !== conversationId) return;

      if (!after) {
        setHasMoreMessages(Boolean(data.hasMore));
        setMessages(applyReadReceipts(data.messages, user?.id, data.otherUserLastReadAt));
      } else {
        setMessages((prev) => {
          let merged = prev;
          if (data.messages.length > 0) {
            const known = new Set(prev.map((m) => m.id));
            const fresh = data.messages.filter((m) => !known.has(m.id));
            if (fresh.length > 0) {
              merged = [...prev, ...fresh];
            }
          }
          return applyReadReceipts(merged, user?.id, data.otherUserLastReadAt);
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
    },
    [user?.id]
  );

  const loadOlderMessages = useCallback(async () => {
    const conversationId = selectedIdRef.current;
    if (!conversationId || loadingOlder || !hasMoreMessages) return;
    const oldest = messagesRef.current[0];
    if (!oldest) return;

    const el = historyRef.current;
    const prevScrollHeight = el?.scrollHeight ?? 0;
    const prevScrollTop = el?.scrollTop ?? 0;

    setLoadingOlder(true);
    setSendError(null);
    try {
      const query = `?before=${encodeURIComponent(oldest.createdAt)}&limit=${MESSAGE_LIMIT}`;
      const data = await apiFetch<DirectMessagesResponse>(
        `/dms/conversations/${conversationId}/messages${query}`
      );
      if (selectedIdRef.current !== conversationId) return;

      setHasMoreMessages(Boolean(data.hasMore));
      if (data.messages.length > 0) {
        isPrependingRef.current = true;
        setMessages((prev) => {
          const known = new Set(prev.map((m) => m.id));
          const fresh = data.messages.filter((m) => !known.has(m.id));
          const combined = fresh.length > 0 ? [...fresh, ...prev] : prev;
          return applyReadReceipts(combined, user?.id, data.otherUserLastReadAt);
        });
        window.requestAnimationFrame(() => {
          const container = historyRef.current;
          if (container) {
            const delta = container.scrollHeight - prevScrollHeight;
            container.scrollTop = prevScrollTop + delta;
          }
        });
      }
    } catch (err) {
      if (selectedIdRef.current === conversationId) {
        setSendError(err instanceof ApiError ? err.message : t("dms.loadFailed"));
      }
    } finally {
      setLoadingOlder(false);
    }
  }, [hasMoreMessages, loadingOlder, t, user?.id]);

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

  const selectConversation = useCallback(
    (conversationId: string) => {
      shouldAutoScrollRef.current = true;
      isPrependingRef.current = false;
      prevMessageCountRef.current = 0;
      setNewMessagesBelowCount(0);
      setHasMoreMessages(false);
      setLoadingOlder(false);
      setThreadSearchOpen(false);
      setThreadSearchQuery("");
      setExtrasOpen(false);
      setSelectedId(conversationId);
      setLoadingThreadId(conversationId);
      setMessages([]);
      setSendError(null);
      setConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, unreadCount: 0 } : c))
      );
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
    },
    [loadMessages, t]
  );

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
      queueMicrotask(() => {
        selectConversation(id);
      });
    }
  }, [conversations, isLoading, selectConversation]);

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
        const current = selectedIdRef.current;
        if (current) {
          const last = messagesRef.current[messagesRef.current.length - 1];
          await loadMessages(current, last?.createdAt);
        }
        await loadConversations(current);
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
      await loadConversations(data.conversation.id);
      selectConversation(data.conversation.id);
    } catch (err) {
      setActionNotice(err instanceof ApiError ? err.message : t("dms.loadFailed"));
    }
  }

  // Race-safe debounced resource search
  useEffect(() => {
    const q = resourceQuery.trim();
    if (q.length < 2) {
      resourceSearchSeqRef.current += 1;
      return;
    }
    let cancelled = false;
    const seq = ++resourceSearchSeqRef.current;
    const handle = window.setTimeout(() => {
      apiFetch<{ resources: { id: string; title: string }[] }>(`/search?q=${encodeURIComponent(q)}`)
        .then((data) => {
          if (cancelled || resourceSearchSeqRef.current !== seq) return;
          setResourceHits(data.resources);
        })
        .catch(() => {
          if (cancelled || resourceSearchSeqRef.current !== seq) return;
          setResourceHits([]);
        })
        .finally(() => {
          if (!cancelled && resourceSearchSeqRef.current === seq) {
            setResourceSearching(false);
          }
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [resourceQuery]);

  function handleSentMessage(conversationId: string, message: DirectMessageItem) {
    shouldAutoScrollRef.current = true;
    setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
    setConversations((prev) => {
      const updated = prev.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              unreadCount: 0,
              lastMessage: { body: message.body, fromMe: true, createdAt: message.createdAt },
              lastMessageAt: message.createdAt,
            }
          : c
      );
      return [...updated].sort(
        (a, b) => timestampMs(b.lastMessageAt) - timestampMs(a.lastMessageAt)
      );
    });
  }

  async function sendQuickMessage(text: string) {
    const conversationId = selectedId;
    if (!conversationId || sendingQuick) return;
    setSendingQuick(true);
    setSendError(null);
    try {
      const data = await apiFetch<{ message: DirectMessageItem }>(
        `/dms/conversations/${conversationId}/messages`,
        { method: "POST", body: JSON.stringify({ body: text }) }
      );
      setExtrasOpen(false);
      handleSentMessage(conversationId, data.message);
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : t("dms.sendFailed"));
    } finally {
      setSendingQuick(false);
    }
  }

  async function sendShare(payload: { imageUrl?: string; resourceId?: string }) {
    const conversationId = selectedId;
    if (!conversationId || sendingQuick) return;
    setSendingQuick(true);
    setSendError(null);
    try {
      const data = await apiFetch<{ message: DirectMessageItem }>(
        `/dms/conversations/${conversationId}/messages`,
        { method: "POST", body: JSON.stringify(payload) }
      );
      setImageUrl("");
      setImagePreviewError(false);
      setResourceQuery("");
      setResourceHits([]);
      setResourceSearching(false);
      setExtrasOpen(false);
      handleSentMessage(conversationId, data.message);
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : t("dms.sendFailed"));
    } finally {
      setSendingQuick(false);
    }
  }

  async function copyPlainText(messageId: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMessageId(messageId);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedMessageId((curr) => (curr === messageId ? null : curr));
      }, 1800);
    } catch {
      // Clipboard unavailable — ignore silently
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

  const normalizedThreadNeedle = threadSearchQuery.trim().toLowerCase();
  const visibleMessages = useMemo(() => {
    if (!threadSearchOpen || !normalizedThreadNeedle) return messages;
    return messages.filter((m) =>
      searchableMessageText(m.body).toLowerCase().includes(normalizedThreadNeedle)
    );
  }, [messages, threadSearchOpen, normalizedThreadNeedle]);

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

  const studyPrompts = [
    t("dms.promptQcmSeries"),
    t("dms.promptPomodoro"),
    t("dms.promptCourseTip"),
    t("dms.promptExplainTrap"),
  ];

  const trimmedImageUrl = imageUrl.trim();
  const isValidHttpsImage = trimmedImageUrl.startsWith("https://") && trimmedImageUrl.length > 10;

  return (
    <>
      <AppHeader user={user} onLogout={handleLogout} />

      <main
        className={cx(
          "mx-auto w-full max-w-5xl flex-1 px-card-padding",
          selectedId ? "py-2 md:py-section-gap" : "py-section-gap"
        )}
      >
        <div
          className={cx(
            "flex-wrap items-center justify-between gap-3",
            selectedId ? "hidden md:flex" : "flex"
          )}
        >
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
                "inline-flex min-h-touch-target shrink-0 items-center justify-center gap-2 rounded-pill border px-4 text-body font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring motion-reduce:transition-none",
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
              className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-pill bg-accent-primary px-4 text-body font-medium text-on-accent transition hover:bg-accent-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring motion-reduce:transition-none"
            >
              {t("dms.newConversation")}
            </button>
          </div>
        </div>

        {friendsOpen ? (
          <div className={cx("mt-4", selectedId ? "hidden md:block" : "")}>
            <FriendsPanel />
          </div>
        ) : null}

        {pickerOpen ? (
          <div
            className={cx(
              "mt-4 rounded-card border border-border bg-surface-1 p-card-padding",
              selectedId ? "hidden md:block" : ""
            )}
          >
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
                      className="inline-flex min-h-touch-target items-center rounded-pill border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring motion-reduce:transition-none"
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
          <p
            role="status"
            className="mt-3 rounded-card border border-border bg-surface-1 px-4 py-2.5 text-meta text-text-secondary"
          >
            {actionNotice}
          </p>
        ) : null}

        {hasAnyInvites ? (
          <section
            className={cx(
              "mt-4 rounded-card border border-border bg-surface-1 p-card-padding",
              selectedId ? "hidden md:block" : ""
            )}
            aria-label={t("dms.invitesTitle")}
          >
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
                        <span className="text-text-secondary">
                          {" "}
                          {t("dms.inviteFromModule", { module: invite.module.name })}
                        </span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      onClick={() => void decideInvite(invite.id, "accept")}
                      className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-primary px-4 text-body font-medium text-on-accent transition hover:bg-accent-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring motion-reduce:transition-none"
                    >
                      {t("dms.accept")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void decideInvite(invite.id, "decline")}
                      className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring motion-reduce:transition-none"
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
                        className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border px-4 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring motion-reduce:transition-none"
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
            <p role="alert" className="text-body text-danger">
              {error}
            </p>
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
          <div
            className={cx(
              "grid overflow-hidden rounded-card-lg border border-border bg-surface-1 shadow-card md:mt-4 md:h-[calc(100dvh-10rem)] md:min-h-[30rem] md:grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)]",
              selectedId
                ? "mt-0 h-[calc(100dvh-5.75rem)] min-h-[26rem]"
                : "mt-4 min-h-[24rem]"
            )}
          >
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
                          "inline-flex items-center gap-1 rounded-pill px-2.5 py-1 text-caption font-semibold transition motion-reduce:transition-none",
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
                    const isSelected = selectedId === conversation.id;
                    const savedDraft = !isSelected ? drafts[conversation.id]?.trim() : "";
                    return (
                      <li key={conversation.id}>
                        <button
                          type="button"
                          onClick={() => selectConversation(conversation.id)}
                          aria-current={isSelected ? "true" : undefined}
                          className={cx(
                            "flex w-full items-center gap-3 px-3 py-2.5 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring motion-reduce:transition-none",
                            isSelected ? "bg-surface-3" : "hover:bg-surface-2"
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
                              {savedDraft ? (
                                <>
                                  <span className="font-semibold text-accent-primary">
                                    {t("dms.draftPrefix")} :{" "}
                                  </span>
                                  <span>{savedDraft}</span>
                                </>
                              ) : conversation.lastMessage ? (
                                conversation.lastMessage.fromMe ? (
                                  t("dms.fromMe", {
                                    message:
                                      shareLabel(conversation.lastMessage.body) ??
                                      conversation.lastMessage.body,
                                  })
                                ) : (
                                  (shareLabel(conversation.lastMessage.body) ??
                                    conversation.lastMessage.body)
                                )
                              ) : (
                                ""
                              )}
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

            {/* Thread pane — bounded flex column on mobile AND desktop. */}
            <section
              className={cx(
                "flex min-h-0 min-w-0 flex-col bg-surface-1",
                selectedId ? "flex h-full" : "hidden md:flex md:h-full"
              )}
            >
              {selectedConversation ? (
                <div className="flex h-full min-h-0 flex-col">
                  {/* Pinned Thread Header */}
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2.5 sm:px-card-padding">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedId(null)}
                        aria-label={t("dms.backToList")}
                        className="-ml-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary md:hidden motion-reduce:transition-none"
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
                            size={38}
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
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        aria-pressed={threadSearchOpen}
                        aria-label={t("dms.threadSearchToggle")}
                        title={t("dms.threadSearchToggle")}
                        onClick={() => {
                          setThreadSearchOpen((open) => {
                            if (open) setThreadSearchQuery("");
                            return !open;
                          });
                        }}
                        className={cx(
                          "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-pill border transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring motion-reduce:transition-none",
                          threadSearchOpen
                            ? "border-accent-primary bg-accent-primary/15 text-accent-primary"
                            : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                        )}
                      >
                        <Icon name="search" size={16} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void inviteToStudy(selectedConversation.id)}
                        aria-label={t("dms.inviteToStudy")}
                        title={t("dms.inviteToStudy")}
                        className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-pill border border-border bg-surface-1 px-2.5 text-caption font-medium text-text-primary transition hover:border-accent-primary/50 hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:px-3.5 sm:text-meta motion-reduce:transition-none"
                      >
                        <Icon name="simulations" size={15} className="text-accent-primary" />
                        <span className="hidden sm:inline">{t("dms.inviteToStudy")}</span>
                      </button>
                    </div>
                  </div>

                  {/* Collapsible In-Thread Search Bar */}
                  {threadSearchOpen ? (
                    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface-2/60 px-3 py-2 sm:px-card-padding">
                      <Icon name="search" size={15} className="shrink-0 text-text-tertiary" />
                      <input
                        type="search"
                        value={threadSearchQuery}
                        onChange={(e) => setThreadSearchQuery(e.target.value)}
                        placeholder={t("dms.threadSearchPlaceholder")}
                        aria-label={t("dms.threadSearchPlaceholder")}
                        autoFocus
                        className="min-w-0 flex-1 bg-transparent text-[16px] text-text-primary placeholder:text-text-tertiary focus:outline-none sm:text-meta"
                      />
                      {normalizedThreadNeedle ? (
                        <span className="shrink-0 rounded-pill bg-surface-3 px-2 py-0.5 text-caption font-medium tabular-nums text-text-secondary">
                          {visibleMessages.length > 0
                            ? t("dms.threadSearchCount", { count: visibleMessages.length })
                            : t("dms.threadSearchNoMatches")}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          setThreadSearchQuery("");
                          setThreadSearchOpen(false);
                        }}
                        aria-label={t("dms.clearSearch")}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-3 hover:text-text-primary motion-reduce:transition-none"
                      >
                        <Icon name="close" size={14} />
                      </button>
                    </div>
                  ) : null}

                  {/* Scrollable Message History */}
                  <div className="relative min-h-0 flex-1">
                    <div
                      ref={historyRef}
                      onScroll={() => {
                        if (historyRef.current && isNearBottom(historyRef.current)) {
                          setNewMessagesBelowCount(0);
                        }
                      }}
                      className="h-full overflow-y-auto px-3 py-3 sm:p-card-padding"
                    >
                      <div className="mb-3 flex flex-col items-center gap-2">
                        <p
                          data-dm-retention-notice=""
                          className="inline-flex items-center rounded-pill border border-border bg-surface-2/70 px-3 py-1 text-center text-xs text-text-tertiary"
                        >
                          {t("dms.retentionNotice")}
                        </p>
                        {!isThreadLoading && hasMoreMessages && !normalizedThreadNeedle ? (
                          <button
                            type="button"
                            disabled={loadingOlder}
                            onClick={() => void loadOlderMessages()}
                            className="inline-flex items-center gap-1.5 rounded-pill border border-border bg-surface-1 px-3.5 py-1.5 text-caption font-medium text-accent-primary shadow-sm transition hover:border-accent-primary/50 hover:bg-surface-2 disabled:opacity-50 motion-reduce:transition-none"
                          >
                            {loadingOlder ? t("dms.loadingOlder") : t("dms.loadOlder")}
                          </button>
                        ) : null}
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
                                disabled={sendingQuick}
                                onClick={() => void sendQuickMessage(starter)}
                                className="min-h-touch-target rounded-pill border border-border bg-surface-2 px-3.5 py-1.5 text-meta font-medium text-text-primary transition hover:border-accent-primary/50 hover:bg-surface-3 disabled:opacity-50 motion-reduce:transition-none"
                              >
                                {starter}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : visibleMessages.length === 0 && normalizedThreadNeedle ? (
                        <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
                          <p className="text-meta text-text-secondary">{t("dms.threadSearchNoMatches")}</p>
                          <button
                            type="button"
                            onClick={() => setThreadSearchQuery("")}
                            className="rounded-pill border border-border px-3 py-1 text-caption font-medium text-accent-primary hover:bg-surface-2"
                          >
                            {t("dms.clearSearch")}
                          </button>
                        </div>
                      ) : (
                        <ul className="flex flex-col">
                          {visibleMessages.map((message, index) => {
                            const prev = index > 0 ? visibleMessages[index - 1] : null;
                            const next = index < visibleMessages.length - 1 ? visibleMessages[index + 1] : null;
                            const dayKey = calendarDayKey(message.createdAt);
                            const prevDayKey = prev ? calendarDayKey(prev.createdAt) : null;
                            const showDayDivider = dayKey !== prevDayKey;
                            const groupedPrev = !showDayDivider && isGroupedPair(prev, message);
                            const groupedNext = isGroupedPair(message, next);

                            const fromMe = message.senderId === user.id;
                            const questionCard = isQuestionShare(message.body);
                            const isPlainText = !parseShare(message.body);
                            const isCopied = copiedMessageId === message.id;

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
                                    "group flex items-end gap-1.5",
                                    fromMe ? "justify-end" : "justify-start",
                                    index === 0 || showDayDivider
                                      ? ""
                                      : groupedPrev
                                        ? "mt-0.5"
                                        : "mt-2.5"
                                  )}
                                >
                                  {fromMe && isPlainText ? (
                                    <button
                                      type="button"
                                      onClick={() => void copyPlainText(message.id, message.body)}
                                      aria-label={isCopied ? t("dms.copied") : t("dms.copyMessage")}
                                      title={isCopied ? t("dms.copied") : t("dms.copyMessage")}
                                      className="mb-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-pill text-text-tertiary opacity-0 transition hover:bg-surface-2 hover:text-text-primary focus-visible:opacity-100 group-hover:opacity-100 motion-reduce:transition-none"
                                    >
                                      <Icon name={isCopied ? "check" : "copy"} size={13} />
                                    </button>
                                  ) : null}

                                  <div
                                    className={cx(
                                      questionCard
                                        ? "w-full max-w-sm"
                                        : cx(
                                            "max-w-[82%] px-3 py-2 text-body sm:max-w-[75%]",
                                            bubbleRadiiClass(fromMe, groupedPrev, groupedNext),
                                            fromMe
                                              ? "bg-accent-primary text-on-accent"
                                              : "bg-surface-2 text-text-primary"
                                          ),
                                      normalizedThreadNeedle
                                        ? "ring-2 ring-accent-primary/40 ring-offset-1 ring-offset-surface-1"
                                        : ""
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
                                          aria-label={
                                            message.readAt
                                              ? t("dms.readReceiptRead")
                                              : t("dms.readReceiptSent")
                                          }
                                          title={
                                            message.readAt
                                              ? t("dms.readReceiptRead")
                                              : t("dms.readReceiptSent")
                                          }
                                        >
                                          {message.readAt ? "✓✓" : "✓"}
                                        </span>
                                      ) : null}
                                    </p>
                                  </div>

                                  {!fromMe && isPlainText ? (
                                    <button
                                      type="button"
                                      onClick={() => void copyPlainText(message.id, message.body)}
                                      aria-label={isCopied ? t("dms.copied") : t("dms.copyMessage")}
                                      title={isCopied ? t("dms.copied") : t("dms.copyMessage")}
                                      className="mb-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-pill text-text-tertiary opacity-0 transition hover:bg-surface-2 hover:text-text-primary focus-visible:opacity-100 group-hover:opacity-100 motion-reduce:transition-none"
                                    >
                                      <Icon name={isCopied ? "check" : "copy"} size={13} />
                                    </button>
                                  ) : null}
                                </li>
                              </Fragment>
                            );
                          })}
                        </ul>
                      )}
                    </div>

                    {newMessagesBelowCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          const el = historyRef.current;
                          if (el) {
                            el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                          }
                          setNewMessagesBelowCount(0);
                        }}
                        className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-pill bg-accent-primary px-3.5 py-1.5 text-caption font-semibold text-on-accent shadow-card transition hover:brightness-110 motion-reduce:transition-none"
                      >
                        {t("dms.newMessagesCount", { count: newMessagesBelowCount })}
                      </button>
                    ) : null}
                  </div>

                  {sendError ? (
                    <p role="alert" className="shrink-0 px-card-padding pb-2 text-caption text-danger">
                      {sendError}
                    </p>
                  ) : null}

                  {/* Quick Study Tools Drawer (above composer when open) */}
                  {extrasOpen ? (
                    <div className="shrink-0 border-t border-border bg-surface-2/50 px-3 py-2.5 sm:px-card-padding">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1" role="tablist">
                          {(
                            [
                              { id: "prompts" as const, label: t("dms.toolsTabPrompts"), icon: "ai" as const },
                              { id: "resource" as const, label: t("dms.toolsTabResource"), icon: "library" as const },
                              { id: "image" as const, label: t("dms.toolsTabImage"), icon: "image" as const },
                            ]
                          ).map((tab) => {
                            const active = toolsTab === tab.id;
                            return (
                              <button
                                key={tab.id}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                onClick={() => setToolsTab(tab.id)}
                                className={cx(
                                  "inline-flex items-center gap-1.5 rounded-pill px-3 py-1 text-caption font-semibold transition motion-reduce:transition-none",
                                  active
                                    ? "bg-accent-primary text-on-accent"
                                    : "bg-surface-1 text-text-secondary hover:bg-surface-3 hover:text-text-primary"
                                )}
                              >
                                <Icon name={tab.icon} size={13} />
                                <span>{tab.label}</span>
                              </button>
                            );
                          })}
                        </div>
                        <button
                          type="button"
                          onClick={() => setExtrasOpen(false)}
                          aria-label={t("common.close")}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-3 hover:text-text-primary motion-reduce:transition-none"
                        >
                          <Icon name="close" size={14} />
                        </button>
                      </div>

                      {toolsTab === "prompts" ? (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {studyPrompts.map((prompt) => (
                            <button
                              key={prompt}
                              type="button"
                              disabled={sendingQuick}
                              onClick={() => void sendQuickMessage(prompt)}
                              className="rounded-pill border border-border bg-surface-1 px-3 py-1.5 text-caption font-medium text-text-primary transition hover:border-accent-primary/50 hover:bg-surface-2 disabled:opacity-50 motion-reduce:transition-none"
                            >
                              {prompt}
                            </button>
                          ))}
                        </div>
                      ) : toolsTab === "resource" ? (
                        <div className="mt-2.5 flex flex-col gap-2">
                          <input
                            type="search"
                            value={resourceQuery}
                            onChange={(event) => {
                              const next = event.target.value;
                              setResourceQuery(next);
                              if (next.trim().length < 2) {
                                setResourceHits([]);
                                setResourceSearching(false);
                              } else {
                                setResourceSearching(true);
                              }
                            }}
                            placeholder={t("friends.resourcePh")}
                            aria-label={t("friends.resourcePh")}
                            className="min-h-10 w-full rounded-pill border border-border bg-surface-1 px-3.5 text-[16px] text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:text-meta"
                          />
                          {resourceQuery.trim().length < 2 ? (
                            <p className="px-1 text-caption text-text-tertiary">
                              {t("dms.resourceSearchHint")}
                            </p>
                          ) : resourceSearching ? (
                            <p className="px-1 text-caption text-text-tertiary">
                              {t("common.loading")}
                            </p>
                          ) : resourceHits.length === 0 ? (
                            <p className="px-1 text-caption text-text-tertiary">
                              {t("dms.resourceSearchEmpty")}
                            </p>
                          ) : (
                            <ul className="max-h-32 overflow-y-auto rounded-control border border-border bg-surface-1 p-1" aria-label={t("friends.resourcePh")}>
                              {resourceHits.map((resource) => (
                                <li key={resource.id}>
                                  <button
                                    type="button"
                                    disabled={sendingQuick}
                                    onClick={() => void sendShare({ resourceId: resource.id })}
                                    className="block w-full truncate rounded-control px-2.5 py-1.5 text-left text-meta text-text-primary transition hover:bg-surface-2 disabled:opacity-50 motion-reduce:transition-none"
                                  >
                                    {resource.title}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ) : (
                        <div className="mt-2.5 flex flex-col gap-2">
                          <div className="flex gap-2">
                            <input
                              type="url"
                              value={imageUrl}
                              onChange={(event) => {
                                setImageUrl(event.target.value);
                                setImagePreviewError(false);
                              }}
                              placeholder={t("friends.photoPh")}
                              aria-label={t("friends.photoPh")}
                              className="min-h-10 min-w-0 flex-1 rounded-pill border border-border bg-surface-1 px-3.5 text-[16px] text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:text-meta"
                            />
                            <button
                              type="button"
                              disabled={!isValidHttpsImage || sendingQuick}
                              onClick={() => void sendShare({ imageUrl: trimmedImageUrl })}
                              aria-label={t("friends.share")}
                              className="shrink-0 rounded-pill bg-accent-primary px-4 py-1.5 text-caption font-semibold text-on-accent transition hover:brightness-110 disabled:opacity-40 motion-reduce:transition-none"
                            >
                              {t("friends.share")}
                            </button>
                          </div>
                          {isValidHttpsImage && !imagePreviewError ? (
                            <div className="flex items-center gap-3 rounded-control border border-border bg-surface-1 p-2">
                              <Image
                                src={trimmedImageUrl}
                                alt={t("dms.imagePreview")}
                                width={96}
                                height={64}
                                unoptimized
                                onError={() => setImagePreviewError(true)}
                                className="h-14 w-20 rounded-control object-cover"
                              />
                              <span className="min-w-0 flex-1 truncate text-caption text-text-secondary">
                                {trimmedImageUrl}
                              </span>
                            </div>
                          ) : (
                            <p className="px-1 text-caption text-text-tertiary">
                              {t("dms.imageUrlHint")}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  ) : null}

                  {/* Anchored Composer with inline + study tools toggle */}
                  <DmComposer
                    key={selectedConversation.id}
                    className="shrink-0 px-3 py-2 sm:px-card-padding"
                    conversationId={selectedConversation.id}
                    initialDraft={drafts[selectedConversation.id] ?? ""}
                    onDraftChange={(nextDraft) => {
                      const convId = selectedConversation.id;
                      setDrafts((prev) => {
                        if ((prev[convId] ?? "") === nextDraft) return prev;
                        return { ...prev, [convId]: nextDraft };
                      });
                    }}
                    leadingSlot={
                      <button
                        type="button"
                        onClick={() => setExtrasOpen((open) => !open)}
                        aria-expanded={extrasOpen}
                        aria-label={t("dms.studyToolsToggle")}
                        title={t("dms.studyToolsToggle")}
                        className={cx(
                          "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-pill border transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring motion-reduce:transition-none",
                          extrasOpen
                            ? "border-accent-primary bg-accent-primary/15 text-accent-primary"
                            : "border-border bg-surface-2 text-text-secondary hover:bg-surface-3 hover:text-text-primary"
                        )}
                      >
                        <Icon name={extrasOpen ? "close" : "plus"} size={16} />
                      </button>
                    }
                    onSent={(message) => handleSentMessage(selectedConversation.id, message)}
                  />
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-section-gap text-center">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
                    <Icon name="messages" size={26} />
                  </div>
                  <div className="space-y-1">
                    <p className="text-body font-semibold text-text-primary">{t("dms.emptyThread")}</p>
                    <p className="max-w-xs text-meta text-text-secondary">{t("dms.emptyThreadHint")}</p>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      <div className={selectedId ? "hidden md:block" : undefined}>
        <Footer />
      </div>
    </>
  );
}
