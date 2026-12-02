"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { apiFetch, ApiError } from "@/lib/api";
import { emitFriendsChanged, onFriendsChanged } from "@/lib/sync-events";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/Icon";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { PresenceDot } from "@/components/PresenceDot";
import { UserAvatar } from "@/components/UserAvatar";
import type { UserSearchResult } from "@/lib/types";

interface Person {
  id: string;
  fullName: string | null;
  profilePhotoUrl?: string | null;
  online?: boolean;
}

/** Dashboard friends: search, incoming requests, and a chat shortcut. */
export function FriendsPanel({ className }: { className?: string }) {
  const { t } = useLanguage();
  const router = useRouter();
  const [friends, setFriends] = useState<Person[]>([]);
  const [incoming, setIncoming] = useState<Person[]>([]);
  const [outgoing, setOutgoing] = useState<Person[]>([]);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<UserSearchResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [friendData, requestData, outgoingData] = await Promise.all([
      apiFetch<{ friends: Person[] }>("/friends"),
      apiFetch<{ requests: { userId: string; fullName: string | null; profilePhotoUrl?: string | null }[] }>("/friends/requests"),
      apiFetch<{ requests: { userId: string; fullName: string | null; profilePhotoUrl?: string | null }[] }>("/friends/outgoing"),
    ]);
    setFriends(friendData.friends);
    setIncoming(
      requestData.requests.map((row) => ({
        id: row.userId,
        fullName: row.fullName,
        profilePhotoUrl: row.profilePhotoUrl ?? null,
      }))
    );
    setOutgoing(
      outgoingData.requests.map((row) => ({
        id: row.userId,
        fullName: row.fullName,
        profilePhotoUrl: row.profilePhotoUrl ?? null,
      }))
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await reload();
      } catch (err: unknown) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : t("dashboard.friendsError", { error: "" }));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchSearch = useCallback(async (q: string) => {
    const data = await apiFetch<{ users: UserSearchResult[] }>(`/users/search?q=${encodeURIComponent(q)}`);
    setFound(data.users);
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 3) return;
    const handle = window.setTimeout(() => {
      fetchSearch(q).catch(() => setFound([]));
    }, 250);
    return () => window.clearTimeout(handle);
  }, [query, fetchSearch]);

  const converge = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    void reload().catch(() => undefined);
    const q = query.trim();
    if (q.length >= 3) void fetchSearch(q).catch(() => undefined);
  }, [query, reload, fetchSearch]);

  useEffect(() => {
    window.addEventListener("focus", converge);
    document.addEventListener("visibilitychange", converge);
    const unsubFriends = onFriendsChanged(() => {
      void reload().catch(() => undefined);
      const q = query.trim();
      if (q.length >= 3) void fetchSearch(q).catch(() => undefined);
    });
    const interval = window.setInterval(converge, 20_000);
    return () => {
      window.removeEventListener("focus", converge);
      document.removeEventListener("visibilitychange", converge);
      unsubFriends();
      window.clearInterval(interval);
    };
  }, [converge, query, reload, fetchSearch]);

  async function add(userId: string) {
    if (busyId) return;
    setBusyId(userId);
    setNotice(null);
    setActionError(null);
    try {
      await apiFetch("/friends", { method: "POST", body: JSON.stringify({ userId }) });
      setNotice(t("friends.sent"));
      setQuery("");
      setFound([]);
      emitFriendsChanged();
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("friends.actionError"));
    } finally {
      setBusyId(null);
    }
  }

  async function accept(userId: string) {
    if (busyId) return;
    setBusyId(userId);
    setActionError(null);
    try {
      await apiFetch(`/friends/${userId}/accept`, { method: "POST" });
      emitFriendsChanged();
      await reload();
      const q = query.trim();
      if (q.length >= 3) await fetchSearch(q).catch(() => undefined);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("friends.actionError"));
    } finally {
      setBusyId(null);
    }
  }

  async function remove(userId: string) {
    if (busyId) return;
    setBusyId(userId);
    setActionError(null);
    try {
      await apiFetch(`/friends/${userId}`, { method: "DELETE" });
      emitFriendsChanged();
      await reload();
      const q = query.trim();
      if (q.length >= 3) await fetchSearch(q).catch(() => undefined);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("friends.actionError"));
    } finally {
      setBusyId(null);
    }
  }

  async function message(userId: string) {
    if (busyId) return;
    setBusyId(userId);
    setActionError(null);
    try {
      const data = await apiFetch<{ conversation: { id: string } }>("/dms/conversations", {
        method: "POST",
        body: JSON.stringify({ userId }),
      });
      router.push(`/messages?c=${data.conversation.id}`);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("friends.messageFailed"));
    } finally {
      setBusyId(null);
    }
  }

  const friendIds = new Set(friends.map((friend) => friend.id));
  const pendingOut = outgoing.filter((person) => !friendIds.has(person.id));
  const talkButton =
    "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-pill border border-accent-qcm/50 bg-accent-qcm px-3 text-caption font-semibold text-on-accent transition hover:brightness-110 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";
  const approvePill =
    "inline-flex min-h-8 shrink-0 items-center rounded-pill bg-accent-primary px-3 text-caption font-semibold text-on-accent transition hover:brightness-110 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";
  const addPill =
    "inline-flex min-h-8 shrink-0 items-center rounded-pill border border-border bg-surface-2 px-3 text-caption font-semibold text-text-primary transition hover:border-border-strong hover:bg-surface-3 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";
  const dangerPill =
    "inline-flex min-h-8 shrink-0 items-center rounded-pill border border-danger/40 px-3 text-caption font-medium text-danger transition hover:bg-surface-2 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";

  return (
    <section className={cx("rounded-card border border-border bg-surface-1 p-card-padding shadow-card", className)}>
      <p className="text-meta font-medium uppercase tracking-wide text-text-secondary">{t("profile.friends")}</p>
      <label className="sr-only" htmlFor="friend-search">{t("friends.searchPh")}</label>
      <input
        id="friend-search"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setFound([]);
        }}
        placeholder={t("friends.searchPh")}
        className="mt-2 h-10 w-full rounded-control border border-border bg-surface-2 px-3 text-meta text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
      />
      {notice ? <p className="mt-2 text-caption text-success">{notice}</p> : null}
      {actionError ? (
        <p role="alert" className="mt-2 rounded-control border border-danger/40 bg-surface-2 px-2.5 py-1.5 text-caption text-danger">
          {actionError}
        </p>
      ) : null}
      {query.trim().length >= 3 ? (
        <ul className="mt-2 flex flex-col gap-2">
          {found.length === 0 ? (
            <li className="text-caption text-text-tertiary">{t("friends.noResults")}</li>
          ) : (
            found.map((person) => {
              const isBusy = busyId === person.id;
              const chip =
                person.relationship === "friend" ? (
                  <span className="shrink-0 text-caption text-text-tertiary">{t("friends.alreadyFriends")}</span>
                ) : person.relationship === "pending_sent" ? (
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="text-caption text-text-tertiary">{t("friends.pending")}</span>
                    <button type="button" disabled={isBusy} onClick={() => void remove(person.id)} className={dangerPill}>
                      {isBusy ? "…" : t("friends.cancel")}
                    </button>
                  </span>
                ) : person.relationship === "pending_received" ? (
                  <button type="button" disabled={isBusy} onClick={() => void accept(person.id)} className={approvePill}>
                    {isBusy ? "…" : t("friends.approve")}
                  </button>
                ) : (
                  <button type="button" disabled={isBusy} onClick={() => void add(person.id)} className={addPill}>
                    {isBusy ? "…" : t("friends.add")}
                  </button>
                );
              return (
                <li key={person.id} className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <UserAvatar name={person.fullName} seed={person.id} photoUrl={person.profilePhotoUrl} size={28} />
                    <span className="min-w-0 truncate text-body text-text-primary">{person.fullName ?? "—"}</span>
                  </span>
                  {chip}
                </li>
              );
            })
          )}
        </ul>
      ) : null}

      {loading ? (
        <LoadingSkeleton className="mt-3 h-12 w-full" />
      ) : error ? (
        <p className="mt-2 text-meta text-danger">{error}</p>
      ) : (
        <>
          {incoming.length > 0 ? (
            <div className="mt-3">
              <p className="text-caption font-medium uppercase tracking-wide text-text-tertiary">{t("friends.requests")}</p>
              <ul className="mt-1 flex flex-col gap-2">
                {incoming.map((person) => {
                  const isBusy = busyId === person.id;
                  return (
                    <li key={person.id} className="rounded-control border border-border px-2.5 py-2">
                      <div className="flex items-center gap-2">
                        <UserAvatar name={person.fullName} seed={person.id} photoUrl={person.profilePhotoUrl} size={28} />
                        <p className="min-w-0 truncate text-body font-medium text-text-primary">{person.fullName ?? "—"}</p>
                      </div>
                      <div className="mt-2 flex gap-2">
                        <button type="button" disabled={isBusy} onClick={() => void accept(person.id)} className={approvePill}>
                          {isBusy ? "…" : t("friends.approve")}
                        </button>
                        <button type="button" disabled={isBusy} onClick={() => void remove(person.id)} className={dangerPill}>
                          {t("friends.decline")}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
          {query.trim().length < 3 ? (
            <>
              {pendingOut.length > 0 ? (
                <div className="mt-3">
                  <p className="text-caption font-medium uppercase tracking-wide text-text-tertiary">{t("friends.outgoing")}</p>
                  <ul className="mt-1 flex flex-col gap-1.5">
                    {pendingOut.map((person) => {
                      const isBusy = busyId === person.id;
                      return (
                        <li key={person.id} className="flex items-center justify-between gap-2 rounded-control px-1 py-1">
                          <span className="flex min-w-0 items-center gap-2">
                            <UserAvatar name={person.fullName} seed={person.id} photoUrl={person.profilePhotoUrl} size={28} />
                            <span className="min-w-0 truncate text-meta text-text-secondary">{person.fullName ?? "—"}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-2">
                            <span className="text-caption text-text-tertiary">{t("friends.pending")}</span>
                            <button type="button" disabled={isBusy} onClick={() => void remove(person.id)} className={dangerPill}>
                              {isBusy ? "…" : t("friends.cancel")}
                            </button>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
              {friends.length === 0 && incoming.length === 0 ? (
                <div className="mt-3">
                  <EmptyState
                    title={t("dashboard.noFriends")}
                    description={t("dashboard.noFriendsDesc")}
                    action={{ label: t("profile.addFriend"), onClick: () => document.getElementById("friend-search")?.focus() }}
                  />
                </div>
              ) : (
                <ul className="mt-2 flex flex-col gap-1">
                  {friends.map((friend) => (
                    <li key={friend.id} className="flex min-h-touch-target items-center gap-2 rounded-card px-1 py-1">
                      <Link
                        href={`/amis/${friend.id}`}
                        title={t("friends.viewProfile")}
                        className="flex min-w-0 flex-1 items-center gap-2 rounded-control focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                      >
                        <span className="relative shrink-0">
                          <UserAvatar
                            name={friend.fullName}
                            seed={friend.id}
                            photoUrl={friend.profilePhotoUrl}
                            size={32}
                          />
                          <PresenceDot online={friend.online} />
                        </span>
                        <span className="min-w-0 truncate text-body font-medium text-text-primary">{friend.fullName ?? "—"}</span>
                      </Link>
                      <button
                        type="button"
                        disabled={busyId === friend.id}
                        onClick={() => void message(friend.id)}
                        className={talkButton}
                      >
                        <Icon name="messages" size={14} />
                        {t("friends.message")}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
