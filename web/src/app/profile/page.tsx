"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { emitFriendsChanged } from "@/lib/sync-events";
import {
  AppHeader,
  AvatarPickerModal,
  BadgeShelf,
  Button,
  ButtonLink,
  EmptyState,
  Footer,
  MetricCard,
  UserAvatar,
} from "@/components";
import { avatarBannerGradient } from "@/components/UserAvatar";
import type { EarnedBadge } from "@/components";
import { Icon } from "@/components/Icon";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import type {
  ExamReadiness,
  FriendSummary,
  ProgressSummary,
  QcmStats,
  Subscription,
  UserSearchResult,
} from "@/lib/types";

function subscriptionStatusLabel(
  sub: Subscription | null,
  t: (key: "profile.free" | "profile.cancelled") => string
): string {
  if (!sub) return t("profile.free");
  if (sub.status === "active") return sub.plan.name;
  if (sub.status === "cancelled") return t("profile.cancelled");
  return sub.status;
}

/**
 * P16 cohort-rank chip for the metrics row. Reads the same Phase 3 leaderboard
 * snapshots as /classement (score board, viewer's own cohort) and matches the
 * viewer's row by display name — the response carries no user ids by design.
 * Renders "—" while loading, on error, or when unranked: never an error card.
 */
function RankMetricCard({ facultyId, yearId, fullName }: { facultyId: string; yearId: string; fullName: string }) {
  const board = useApiResource<{ leaderboard: { rank: number; score: number; fullName: string }[] }>(
    `/leaderboard?facultyId=${facultyId}&yearId=${yearId}`
  );
  const rank = useMemo(
    () => board.data?.leaderboard.find((row) => row.fullName === fullName)?.rank ?? null,
    [board.data, fullName]
  );
  const { t } = useLanguage();
  return (
    <MetricCard
      label={t("nav.leaderboard")}
      value={rank !== null ? `#${rank}` : "—"}
      subtitle={t("profile.cohort")}
      loading={board.isLoading}
      tone="primary"
    />
  );
}

export default function ProfilePage() {
  const { logout } = useAuth();
  const router = useRouter();
  const { user, isHydrated } = useRequireAuth();
  const { t } = useLanguage();
  // Admin/super-admin are silently treated as lifetime Premium by the backend
  // (entitlements.ts resolves an unrestricted scope) — the status chip mirrors that.
  const isStaff = user?.roles.some((role) => role === "admin" || role === "super_admin") ?? false;
  const canFetch = isHydrated && !!user;

  const streak = useApiResource<{ streak: { currentStreakDays: number; longestStreakDays: number } }>(
    canFetch ? "/streaks/me" : null
  );
  const progress = useApiResource<ProgressSummary>(canFetch ? "/progress/me" : null);
  const qcmStats = useApiResource<QcmStats>(canFetch ? "/progress/qcm-stats" : null);
  const badgesData = useApiResource<{ badges: EarnedBadge[] }>(canFetch ? "/badges/me" : null);
  const readiness = useApiResource<ExamReadiness>(canFetch ? "/progress/readiness" : null);
  const friendsData = useApiResource<{ friends: FriendSummary[] }>(canFetch ? "/friends" : null);
  const subscription = useApiResource<{ subscription: Subscription | null }>(canFetch ? "/subscriptions/me" : null);

  const facultyData = useApiResource<{ faculties: { id: string; name: string }[] }>(
    canFetch ? "/faculties" : null
  );
  const facultyName = useMemo(() => {
    if (!user?.facultyId || !facultyData.data) return null;
    return facultyData.data.faculties.find((f) => f.id === user.facultyId)?.name ?? null;
  }, [user, facultyData]);

  const yearData = useApiResource<{ years: { id: string; label: string }[] }>(
    canFetch && user?.facultyId ? `/faculties/${user.facultyId}/years` : null
  );
  const yearLabel = useMemo(() => {
    if (!user?.yearId || !yearData.data) return null;
    return yearData.data.years.find((y) => y.id === user.yearId)?.label ?? null;
  }, [user, yearData]);

  const [friendSearch, setFriendSearch] = useState("");
  const friends = useMemo(() => friendsData.data?.friends ?? [], [friendsData.data]);  const filteredFriends = useMemo(() => {
    if (!friendSearch.trim()) return friends;
    const q = friendSearch.toLowerCase();
    return friends.filter((f) => (f.fullName ?? "").toLowerCase().includes(q));
  }, [friends, friendSearch]);

  // Find-new-friends search (GET /api/users/search — id + fullName +
  // server-derived relationship, min 3 chars server-side). The old client-side
  // sentRequests map is gone: a locally-tracked "request sent" flag went stale
  // the instant the other person accepted the request (the reported bug) —
  // the relationship field is the database's truth at search time.
  const [userQuery, setUserQuery] = useState("");
  const [userResults, setUserResults] = useState<UserSearchResult[]>([]);
  const [userSearching, setUserSearching] = useState(false);
  const [userSearchError, setUserSearchError] = useState<string | null>(null);
  const [userSearched, setUserSearched] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [friendActionError, setFriendActionError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const findFriendsRef = useRef<HTMLInputElement | null>(null);

  // The query as SUBMITTED (not the live input value): convergence below must
  // re-run exactly the search that is on screen, even if the user kept typing.
  const submittedQueryRef = useRef("");

  // The OTHER person accepts the request OUTSIDE this tab while the results
  // sit on screen; without a re-fetch the chip stayed "Demande envoyée" until
  // a manual re-search (FriendsPanel had this convergence, /profile did not —
  // the remaining half of the reported "En attente" bug). Focus, visibility
  // and a quiet 20s poll re-run the active search so it converges to server
  // truth without any user action. The friends LIST refreshes on
  // focus/visibility only: refetch() flips isLoading, which would flicker the
  // list to a skeleton every 20s if it rode the interval too.
  const convergeSearch = useCallback((refetchList: boolean) => {
    if (document.visibilityState !== "visible") return;
    const q = submittedQueryRef.current.trim();
    if (userSearched && q.length >= 3) {
      void apiFetch<{ users: UserSearchResult[] }>(`/users/search?q=${encodeURIComponent(q)}`)
        .then((data) => setUserResults(data.users))
        .catch(() => undefined);
    }
    if (refetchList) friendsData.refetch();
  }, [userSearched, friendsData]);

  useEffect(() => {
    const onFocus = () => convergeSearch(true);
    const onVisible = () => convergeSearch(true);
    const interval = window.setInterval(() => convergeSearch(false), 20_000);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(interval);
    };
  }, [convergeSearch]);

  async function messageFriend(userId: string) {
    setFriendActionError(null);
    try {
      const data = await apiFetch<{ conversation: { id: string } }>("/dms/conversations", {
        method: "POST",
        body: JSON.stringify({ userId }),
      });
      router.push(`/messages?c=${data.conversation.id}`);
    } catch (err) {
      setFriendActionError(err instanceof ApiError ? err.message : t("friends.messageFailed"));
    }
  }

  async function handleUserSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = userQuery.trim();
    if (query.length < 3) {
      setUserSearchError(t("profile.queryShort"));
      return;
    }
    submittedQueryRef.current = query;
    setUserSearching(true);
    setUserSearchError(null);
    try {
      const data = await apiFetch<{ users: UserSearchResult[] }>(
        `/users/search?q=${encodeURIComponent(query)}`
      );
      setUserResults(data.users);
      setUserSearched(true);
    } catch (err) {
      setUserSearchError(err instanceof ApiError ? err.message : t("profile.searchFailed"));
    } finally {
      setUserSearching(false);
    }
  }

  async function handleSendRequest(targetId: string) {
    setSendingId(targetId);
    setRequestError(null);
    try {
      await apiFetch("/friends", {
        method: "POST",
        body: JSON.stringify({ userId: targetId }),
      });
      // 200 (already pending) and 201 (created) both mean a request now exists.
      // The chip flips WITHOUT a re-search for snappiness; the next search
      // (or re-search on focus) replaces it with fresh server truth.
      setUserResults((prev) =>
        prev.map((row) => (row.id === targetId ? { ...row, relationship: "pending_sent" as const } : row))
      );
      emitFriendsChanged();
    } catch (err) {
      setRequestError(err instanceof ApiError ? err.message : t("profile.friendActionError"));
    } finally {
      setSendingId(null);
    }
  }

  // Inline accept for a search hit whose row is pending_received (THEY sent
  // the request to me) — mirrors FriendsPanel so both search surfaces behave
  // alike and a caught-up chip can never claim an unaccepted request.
  async function handleAcceptRequest(targetId: string) {
    setSendingId(targetId);
    setRequestError(null);
    try {
      await apiFetch(`/friends/${targetId}/accept`, { method: "POST" });
      setUserResults((prev) =>
        prev.map((row) => (row.id === targetId ? { ...row, relationship: "friend" as const } : row))
      );
      emitFriendsChanged();
      friendsData.refetch();
    } catch (err) {
      setRequestError(err instanceof ApiError ? err.message : t("profile.friendActionError"));
    } finally {
      setSendingId(null);
    }
  }

  const readinessData = readiness.data && !readiness.data.insufficientData ? readiness.data : null;

  // Overall accuracy straight from the qcm-stats counts (graded attempts only —
  // correctCount + incorrectCount excludes ungraded QROC rows by construction).
  const gradedCount = (qcmStats.data?.correctCount ?? 0) + (qcmStats.data?.incorrectCount ?? 0);
  const overallAccuracy =
    qcmStats.data && gradedCount > 0 ? Math.round((qcmStats.data.correctCount / gradedCount) * 100) : null;

  function formatDuration(seconds: number): string {
    if (seconds <= 0) return "—";
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return m > 0 ? `${m} min ${s.toString().padStart(2, "0")}s` : `${s}s`;
  }

  function handleLogout() {
    logout();
    router.push("/login");
  }

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center px-card-padding">
        <p className="text-meta text-text-secondary">{t("common.loadingMore")}</p>
      </main>
    );
  }

  return (
    <>
      <AppHeader user={user} onLogout={handleLogout} />

      <main className="mx-auto w-full max-w-4xl flex-1 px-card-padding py-section-gap">
        {/* Hero — one card: cover band + overlapping avatar + identity.
            A3-REDO preview (profile hero only): band mirrors MedSparkDZ's
            measured 96px cover using the approved Blue→Violet stops; avatar
            pulled up to overlap it. Decorative band is aria-hidden. */}
        <section aria-label={t("profile.aria")} className="overflow-hidden rounded-card-lg border border-border bg-surface-1 shadow-card">
          <div
            aria-hidden
            className="h-28"
            style={{
              backgroundImage: avatarBannerGradient(user.profilePhotoUrl),
            }}
          />
          <div className="space-y-6 p-card-padding">
            {/* Top row: overlapping avatar + identity + action buttons */}
            <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-end sm:justify-between">
              <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-end">
                <div className="-mt-16 shrink-0">
                  <UserAvatar
                    name={user.fullName}
                    seed={user.id}
                    photoUrl={user.profilePhotoUrl}
                    size={88}
                    className="ring-4 ring-surface-1 shadow-md"
                  />
                </div>
                <div className="min-w-0 text-center sm:text-left">
                  <h1 className="font-display text-h2 font-bold text-text-primary sm:text-h1">
                    {user.fullName || "—"}
                  </h1>
                  {user.email ? <p className="mt-0.5 text-meta text-text-secondary">{user.email}</p> : null}
                  {user.phone ? <p className="mt-0.5 text-meta text-text-tertiary">{user.phone}</p> : null}
                  <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2 sm:justify-start">
                    {facultyName ? (
                      <span className="rounded-pill border border-accent-library/35 bg-accent-library/12 px-2.5 py-0.5 text-caption font-medium text-accent-library">
                        {facultyName}
                      </span>
                    ) : null}
                    {yearLabel ? (
                      <span className="rounded-pill border border-accent-suivi/35 bg-accent-suivi/12 px-2.5 py-0.5 text-caption font-medium text-accent-suivi">
                        {yearLabel}
                      </span>
                    ) : null}
                    {user.wilaya ? (
                      <span className="rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-secondary">
                        {user.wilaya}
                      </span>
                    ) : null}
                    <span className="rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-secondary">
                      {isStaff
                        ? `${t("premium.adminPlan")} · ${t("premium.adminAll")}`
                        : subscriptionStatusLabel(subscription.data?.subscription ?? null, t)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-end shrink-0">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setAvatarOpen(true)}
                >
                  {t("avatar.editButton")}
                </Button>
                <ButtonLink href="/settings" variant="outline" size="sm">
                  {t("profile.editProfile")}
                </ButtonLink>
              </div>
            </div>

            {/* Bottom row: full-width headline KPIs */}
            <div className="grid w-full grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <MetricCard
                label={t("profile.streak")}
                value={streak.data?.streak.currentStreakDays ?? 0}
                subtitle={t("profile.streakBest", { n: streak.data?.streak.longestStreakDays ?? 0 })}
                loading={streak.isLoading}
                tone="primary"
              />
              <MetricCard
                label={t("suivi.accuracy")}
                value={overallAccuracy !== null ? `${overallAccuracy}%` : "—"}
                subtitle={t("suivi.accuracySubtitle")}
                loading={qcmStats.isLoading}
                tone="suivi"
              />
              <MetricCard
                label={t("suivi.avgScore")}
                value={
                  progress.data?.averageScore !== null && progress.data?.averageScore !== undefined
                    ? `${progress.data.averageScore}%`
                    : "—"
                }
                subtitle={t("suivi.avgScoreSubtitle")}
                loading={progress.isLoading}
                tone="qcm"
              />
              <MetricCard
                label={t("profile.readiness")}
                value={readinessData ? readinessData.score : "—"}
                subtitle="/100"
                loading={readiness.isLoading}
                tone={readinessData && readinessData.score !== null && readinessData.score >= 70 ? "success" : "primary"}
              />
              {user.facultyId && user.yearId ? (
                <RankMetricCard facultyId={user.facultyId} yearId={user.yearId} fullName={user.fullName ?? ""} />
              ) : null}
            </div>
          </div>
        </section>

        {/* Friends section */}
        <section aria-label={t("profile.friends")} className="mt-section-gap">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-h2 font-semibold text-text-primary">{t("profile.friends")}</h2>
            {friends.length > 0 && (
              <div className="relative">
                <input
                  type="search"
                  value={friendSearch}
                  onChange={(e) => setFriendSearch(e.target.value)}
                  placeholder={t("profile.searchFriendPh")}
                  aria-label={t("profile.searchFriend")}
                  className="h-10 w-full rounded-control border border-border bg-surface-2 px-3 pr-8 text-body text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                />
                <svg viewBox="0 0 20 20" className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                  <circle cx="9" cy="9" r="6" />
                  <path d="M13.5 13.5L17 17" strokeLinecap="round" />
                </svg>
              </div>
            )}
          </div>

          {friendActionError ? (
            <p role="alert" className="mt-3 text-meta text-danger">{friendActionError}</p>
          ) : null}
          {friendsData.isLoading ? (
            <div className="mt-3 flex flex-col gap-2" aria-busy="true">
              {[0, 1, 2].map((i) => (
                <LoadingSkeleton key={i} className="h-14 w-full rounded-card" />
              ))}
            </div>
          ) : friendsData.error ? (
            <p role="alert" className="mt-3 rounded-panel border border-danger/30 bg-danger/10 px-3 py-2 text-meta text-danger">
              {friendsData.error}
            </p>
          ) : friends.length === 0 ? (
            <div className="mt-3">
              <EmptyState
                title={t("dashboard.noFriends")}
                description={t("profile.noFriendsDesc")}
                action={{ label: t("profile.findBtn"), onClick: () => findFriendsRef.current?.focus() }}
              />
            </div>
          ) : filteredFriends.length === 0 ? (
            <p className="mt-3 text-meta text-text-tertiary">{t("profile.noMatchFriends", { q: friendSearch })}</p>
          ) : (
            <ul className="mt-3 flex flex-col gap-1">
              {filteredFriends.map((friend) => (
                <li
                  key={friend.id}
                  className="flex min-h-touch-target items-center gap-3 rounded-card border border-border bg-surface-1 px-3 py-2 shadow-card transition hover:border-border-strong hover:bg-surface-2"
                >
                  {/* Friend rows open the friend profile (progress view). */}
                  <Link
                    href={`/amis/${friend.id}`}
                    title={t("friends.viewProfile")}
                    className="flex min-w-0 flex-1 items-center gap-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    <UserAvatar
                      name={friend.fullName}
                      seed={friend.id}
                      photoUrl={friend.profilePhotoUrl}
                      size={32}
                    />
                    <span className="truncate text-body font-medium text-text-primary">{friend.fullName}</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => void messageFriend(friend.id)}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-pill border border-accent-qcm/50 bg-accent-qcm px-3 text-caption font-semibold text-on-accent transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    <Icon name="messages" size={14} />
                    {t("friends.message")}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {/* Find new friends: server search (id + name only) + request */}
          <form onSubmit={handleUserSearch} className="mt-4 rounded-card border border-border bg-surface-1 p-3">
            <label htmlFor="find-friends" className="block text-body font-medium text-text-primary">
              {t("profile.addFriend")}
            </label>
            <p className="mt-0.5 text-meta text-text-tertiary">
              {t("profile.findHint")}
            </p>
            <div className="mt-2 flex gap-2">
              <input
                ref={findFriendsRef}
                id="find-friends"
                type="search"
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                placeholder={t("profile.findPlaceholder")}
                aria-label={t("profile.findAria")}
                className="h-11 min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-3 text-body text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              />
              <button
                type="submit"
                disabled={userSearching}
                className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-control bg-accent-qcm px-4 text-body font-medium text-on-accent transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
              >
                {userSearching ? "…" : t("profile.search")}
              </button>
            </div>
            {userSearchError ? (
              <p role="alert" className="mt-2 text-meta text-danger">
                {userSearchError}
              </p>
            ) : null}
            {requestError ? (
              <p role="alert" className="mt-2 text-meta text-danger">
                {requestError}
              </p>
            ) : null}
            {userSearched && !userSearching && !userSearchError ? (
              userResults.length === 0 ? (
                <p className="mt-2 text-meta text-text-tertiary">{t("profile.noUsers")}</p>
              ) : (
                <ul className="mt-2 flex flex-col gap-1">
                  {userResults.map((result) => (
                    <li
                      key={result.id}
                      className="flex min-h-touch-target items-center gap-3 rounded-control border border-border bg-surface-2 px-3 py-2"
                    >
                      <UserAvatar
                        name={result.fullName}
                        seed={result.id}
                        photoUrl={result.profilePhotoUrl}
                        size={32}
                      />
                      <p className="min-w-0 flex-1 truncate text-body font-medium text-text-primary">
                        {result.fullName ?? "—"}
                      </p>
                      {result.relationship === "friend" ? (
                        <span className="shrink-0 text-meta font-medium text-text-tertiary">{t("friends.alreadyFriends")}</span>
                      ) : result.relationship === "pending_sent" ? (
                        <span className="shrink-0 text-meta font-medium text-success">{t("profile.requestSent")}</span>
                      ) : result.relationship === "pending_received" ? (
                        <button
                          type="button"
                          onClick={() => void handleAcceptRequest(result.id)}
                          disabled={sendingId === result.id}
                          className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-control border border-accent-secondary/50 bg-accent-secondary/10 px-3 text-meta font-semibold text-accent-secondary transition hover:bg-accent-secondary/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
                        >
                          {sendingId === result.id ? "…" : t("friends.approve")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleSendRequest(result.id)}
                          disabled={sendingId === result.id}
                          className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-control border border-border px-3 text-meta font-medium text-text-primary transition hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
                        >
                          {sendingId === result.id ? "…" : t("profile.add")}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </form>
        </section>

        <BadgeShelf badges={badgesData.data?.badges ?? []} loading={badgesData.isLoading} />

        {/* QCM Stats */}
        <section aria-label={t("profile.qcmStats")} className="mt-section-gap">
          <h2 className="font-display text-h2 font-semibold text-text-primary">{t("profile.qcmStats")}</h2>
          <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3">
            <MetricCard
              label={t("suivi.sessionsDone")}
              value={qcmStats.data?.sessionsCompleted ?? 0}
              subtitle={t("common.total")}
              loading={qcmStats.isLoading}
              tone="qcm"
            />
            <MetricCard
              label={t("suivi.recentAccuracy")}
              value={
                qcmStats.data?.accuracyRecent20 !== null && qcmStats.data?.accuracyRecent20 !== undefined
                  ? `${qcmStats.data.accuracyRecent20}%`
                  : "—"
              }
              subtitle={t("profile.last20")}
              loading={qcmStats.isLoading}
              tone="primary"
            />
            <MetricCard
              label={t("profile.mockExams")}
              value={qcmStats.data?.mockExamsCompleted ?? 0}
              subtitle={t("profile.completed")}
              loading={qcmStats.isLoading}
              tone="qcm"
            />
            <MetricCard
              label={t("profile.avgDuration")}
              value={
                qcmStats.data && qcmStats.data.averageSessionDurationSeconds > 0
                  ? formatDuration(qcmStats.data.averageSessionDurationSeconds)
                  : "—"
              }
              subtitle={`max ${qcmStats.data ? formatDuration(qcmStats.data.longestSessionDurationSeconds) : "—"}`}
              loading={qcmStats.isLoading}
              tone="suivi"
            />
            <MetricCard
              label={t("profile.coverage")}
              value={
                readinessData
                  ? `${readinessData.components.curriculumCoverage}%`
                  : "—"
              }
              subtitle={t("profile.lessonsViewed")}
              loading={readiness.isLoading}
              tone="library"
            />
            <MetricCard
              label={t("profile.recordStreak")}
              value={qcmStats.data?.streakRecord ?? 0}
              subtitle={t("profile.streakDays")}
              loading={qcmStats.isLoading}
              tone="success"
            />
          </div>
        </section>
      </main>

      <AvatarPickerModal
        open={avatarOpen}
        onClose={() => setAvatarOpen(false)}
        currentPhotoUrl={user.profilePhotoUrl}
        userName={user.fullName}
        userId={user.id}
      />

      <Footer />
    </>
  );
}
