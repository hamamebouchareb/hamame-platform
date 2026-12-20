"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import type { I18nKey } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import { formatStudyDuration } from "@/lib/format-duration";
import { emitFriendsChanged } from "@/lib/sync-events";
import {
  AppHeader,
  AvatarPickerModal,
  BadgeShelf,
  Button,
  ButtonLink,
  Card,
  EmptyState,
  Footer,
  MetricCard,
  ProgressBar,
  UserAvatar,
  useToast,
} from "@/components";
import { avatarBannerGradient } from "@/components/UserAvatar";
import type { EarnedBadge } from "@/components";
import { Icon } from "@/components/Icon";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import type {
  ExamReadiness,
  FriendSummary,
  LeaderboardEntry,
  ProgressSummary,
  QcmStats,
  Subscription,
  UserSearchResult,
} from "@/lib/types";

interface MasteryTier {
  level: number;
  nameKey: I18nKey;
  minQcms: number;
}

const MASTERY_TIERS: readonly MasteryTier[] = [
  { level: 1, nameKey: "profile.tier1", minQcms: 0 },
  { level: 2, nameKey: "profile.tier2", minQcms: 500 },
  { level: 3, nameKey: "profile.tier3", minQcms: 2000 },
  { level: 4, nameKey: "profile.tier4", minQcms: 6000 },
  { level: 5, nameKey: "profile.tier5", minQcms: 15000 },
];

function computeMasteryTier(totalQcms: number) {
  const effectivePoints = Math.max(0, totalQcms);
  let currentIdx = 0;
  for (let i = MASTERY_TIERS.length - 1; i >= 0; i--) {
    if (effectivePoints >= MASTERY_TIERS[i]!.minQcms) {
      currentIdx = i;
      break;
    }
  }
  const current = MASTERY_TIERS[currentIdx]!;
  const next = MASTERY_TIERS[currentIdx + 1] ?? null;
  if (!next) {
    return { current, next: null, pct: 100, remaining: 0 };
  }
  const span = Math.max(1, next.minQcms - current.minQcms);
  const gained = Math.max(0, effectivePoints - current.minQcms);
  const pct = Math.min(100, Math.round((gained / span) * 100));
  const remaining = Math.max(1, next.minQcms - effectivePoints);
  return { current, next, pct, remaining };
}

function subscriptionStatusLabel(
  sub: Subscription | null,
  t: (key: "profile.free" | "profile.cancelled") => string
): string {
  if (!sub) return t("profile.free");
  if (sub.status === "active") return sub.plan.name;
  if (sub.status === "cancelled") return t("profile.cancelled");
  return sub.status;
}

export default function ProfilePage() {
  const { logout } = useAuth();
  const router = useRouter();
  const { user, isHydrated } = useRequireAuth();
  const { t } = useLanguage();
  const toast = useToast();
  // Admin/super-admin are silently treated as lifetime Premium by the backend
  // (entitlements.ts resolves an unrestricted scope) — the status chip mirrors that.
  const isStaff = user?.roles.some((role) => role === "admin" || role === "super_admin") ?? false;
  const canFetch = isHydrated && !!user;

  // Single /progress/me fetch covers both progress AND streak (no redundant /streaks/me).
  const progress = useApiResource<ProgressSummary>(canFetch ? "/progress/me" : null);
  const qcmStats = useApiResource<QcmStats>(canFetch ? "/progress/qcm-stats" : null);
  const badgesData = useApiResource<{ badges: EarnedBadge[] }>(canFetch ? "/badges" : null);
  const readiness = useApiResource<ExamReadiness>(canFetch ? "/progress/readiness" : null);
  const friendsData = useApiResource<{ friends: FriendSummary[] }>(canFetch ? "/friends" : null);
  const subscription = useApiResource<{ subscription: Subscription | null }>(canFetch ? "/subscriptions/me" : null);

  // Cohort leaderboard fetched once when cohort is set — drives both RankMetricCard and Share Stats.
  const leaderboard = useApiResource<{ leaderboard: LeaderboardEntry[] }>(
    canFetch && user?.facultyId && user?.yearId
      ? `/leaderboard?facultyId=${user.facultyId}&yearId=${user.yearId}`
      : null
  );
  const cohortRows = useMemo(() => leaderboard.data?.leaderboard ?? [], [leaderboard.data]);
  const cohortRank = useMemo(() => {
    const match = cohortRows.find((row) =>
      row.isCurrentUser !== undefined
        ? row.isCurrentUser === true
        : Boolean(user?.fullName) && row.fullName === user?.fullName
    );
    return match?.rank ?? null;
  }, [cohortRows, user]);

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
  const friends = useMemo(() => friendsData.data?.friends ?? [], [friendsData.data]);
  const filteredFriends = useMemo(() => {
    if (!friendSearch.trim()) return friends;
    const q = friendSearch.toLowerCase();
    return friends.filter((f) => (f.fullName ?? "").toLowerCase().includes(q));
  }, [friends, friendSearch]);

  const [userQuery, setUserQuery] = useState("");
  const [userResults, setUserResults] = useState<UserSearchResult[]>([]);
  const [userSearching, setUserSearching] = useState(false);
  const [userSearchError, setUserSearchError] = useState<string | null>(null);
  const [userSearched, setUserSearched] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [friendActionError, setFriendActionError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [sharedCopied, setSharedCopied] = useState(false);
  const findFriendsRef = useRef<HTMLInputElement | null>(null);

  const submittedQueryRef = useRef("");

  // Live convergence on focus/visibility + quiet 20s poll for active friend search
  const convergeSearch = useCallback(
    (refetchList: boolean) => {
      if (document.visibilityState !== "visible") return;
      const q = submittedQueryRef.current.trim();
      if (userSearched && q.length >= 3) {
        void apiFetch<{ users: UserSearchResult[] }>(`/users/search?q=${encodeURIComponent(q)}`)
          .then((data) => setUserResults(data.users))
          .catch(() => undefined);
      }
      if (refetchList) friendsData.refetch();
    },
    [userSearched, friendsData]
  );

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
      const msg = err instanceof ApiError ? err.message : t("friends.messageFailed");
      setFriendActionError(msg);
      toast.error({ title: msg });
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
      setUserResults((prev) =>
        prev.map((row) => (row.id === targetId ? { ...row, relationship: "pending_sent" as const } : row))
      );
      emitFriendsChanged();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("profile.friendActionError");
      setRequestError(msg);
      toast.error({ title: msg });
    } finally {
      setSendingId(null);
    }
  }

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
      const msg = err instanceof ApiError ? err.message : t("profile.friendActionError");
      setRequestError(msg);
      toast.error({ title: msg });
    } finally {
      setSendingId(null);
    }
  }

  const readinessData = readiness.data && !readiness.data.insufficientData ? readiness.data : null;
  const curriculumCoverage = readiness.data?.components.curriculumCoverage;

  const qcmCorrect = qcmStats.data?.correctCount ?? 0;
  const qcmIncorrect = qcmStats.data?.incorrectCount ?? 0;
  const gradedCount = qcmCorrect + qcmIncorrect;
  const overallAccuracy =
    qcmStats.data && gradedCount > 0 ? Math.round((qcmCorrect / gradedCount) * 100) : null;

  const totalQcms = qcmStats.data?.totalQuestionsAnswered ?? 0;
  const ungradedCount = Math.max(0, totalQcms - gradedCount);
  const sessionsCompleted = qcmStats.data?.sessionsCompleted ?? progress.data?.totalCompletedSessions ?? 0;
  const tier = useMemo(() => computeMasteryTier(totalQcms), [totalQcms]);

  async function handleShareStats() {
    const currentStreak = progress.data?.streak.currentStreakDays ?? 0;
    const rankPart =
      cohortRank !== null
        ? t("profile.shareRankPart", { rank: cohortRank, total: cohortRows.length })
        : "";
    const text = t("profile.shareText", {
      tier: t(tier.current.nameKey),
      streak: currentStreak,
      accuracy: overallAccuracy !== null ? `${overallAccuracy}%` : "—",
      sessions: sessionsCompleted,
      rankPart,
    });

    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({ title: t("profile.shareTitle"), text });
        return;
      }
    } catch {
      // User dismissed or share unavailable — fall through to clipboard
    }

    try {
      await navigator.clipboard.writeText(text);
      setSharedCopied(true);
      toast.success({ title: t("profile.shareCopied") });
      setTimeout(() => setSharedCopied(false), 2500);
    } catch {
      toast.error({ title: t("profile.shareError") });
    }
  }

  function handleLogout() {
    logout();
    router.push("/login");
  }

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-dvh items-center justify-center px-card-padding">
        <p className="text-meta text-text-secondary">{t("common.loadingMore")}</p>
      </main>
    );
  }

  const profileIncomplete = !user.facultyId || !user.yearId || !user.wilaya;

  return (
    <>
      <AppHeader user={user} onLogout={handleLogout} />

      <main className="mx-auto w-full max-w-4xl flex-1 overflow-x-clip px-card-padding py-section-gap pb-24 md:pb-section-gap">
        {/* Hero card: Digital Medical Student Card */}
        <section
          aria-label={t("profile.aria")}
          className="overflow-hidden rounded-card-lg border border-border bg-surface-1 shadow-card"
        >
          <div
            aria-hidden
            className="relative h-32 overflow-hidden"
            style={{
              backgroundImage: avatarBannerGradient(user.profilePhotoUrl),
            }}
          >
            {/* Subtle geometric dot overlay */}
            <div
              className="absolute inset-0 opacity-60"
              style={{
                backgroundImage:
                  "radial-gradient(color-mix(in srgb, var(--color-on-accent) 28%, transparent) 1px, transparent 1px)",
                backgroundSize: "16px 16px",
              }}
            />
            <div className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/20 to-transparent" />
          </div>
          <div className="space-y-5 p-card-padding">
            {/* Top row: overlapping avatar + identity + action buttons */}
            <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-end sm:justify-between">
              <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-end">
                <div className="relative -mt-16 shrink-0">
                  <UserAvatar
                    name={user.fullName}
                    seed={user.id}
                    photoUrl={user.profilePhotoUrl}
                    size={88}
                    className="shadow-md ring-4 ring-surface-1"
                  />
                  <button
                    type="button"
                    onClick={() => setAvatarOpen(true)}
                    aria-label={t("avatar.editButton")}
                    title={t("avatar.editButton")}
                    className="absolute -bottom-0.5 -right-0.5 inline-flex h-8 w-8 items-center justify-center rounded-full border-2 border-surface-1 bg-accent-primary text-on-accent shadow-card transition hover:brightness-110 active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    <Icon name="camera" size={14} />
                  </button>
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

              <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 sm:justify-end">
                <ButtonLink href="/settings" variant="outline" size="sm">
                  {t("profile.editProfile")}
                </ButtonLink>
                <Button type="button" variant="outline" size="sm" onClick={() => void handleShareStats()}>
                  <Icon name="send" size={14} />
                  <span>{sharedCopied ? `✓ ${t("aiExplain.copied")}` : t("profile.shareStats")}</span>
                </Button>
              </div>
            </div>

            {/* Study Level / Mastery Tier Strip */}
            <div className="rounded-panel border border-border bg-surface-2/60 px-4 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="rounded-pill bg-accent-primary px-2.5 py-0.5 text-caption font-bold text-on-accent">
                    {t("profile.levelBadge", { level: tier.current.level })}
                  </span>
                  <span className="font-display text-body font-bold text-text-primary">
                    {t(tier.current.nameKey)}
                  </span>
                </div>
                <span className="text-caption text-text-secondary">
                  {tier.next
                    ? t("profile.nextTierHint", {
                        remaining: tier.remaining,
                        nextTier: t(tier.next.nameKey),
                      })
                    : t("profile.maxTierReached")}
                </span>
              </div>

              {/* 5-step milestone bar */}
              <div className="mt-3 flex items-center justify-between gap-1" aria-hidden>
                {MASTERY_TIERS.map((step, index) => {
                  const isCompleted = step.level < tier.current.level;
                  const isActive = step.level === tier.current.level;
                  return (
                    <div key={step.level} className="flex flex-1 items-center last:flex-none">
                      <div className="flex flex-col items-center gap-1">
                        <span
                          className={cx(
                            "inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold transition",
                            isCompleted
                              ? "bg-accent-primary text-on-accent"
                              : isActive
                                ? "bg-accent-primary text-on-accent ring-4 ring-accent-primary/20"
                                : "border border-border-strong bg-surface-1 text-text-tertiary"
                          )}
                        >
                          {isCompleted ? <Icon name="check" size={11} strokeWidth={2.5} /> : step.level}
                        </span>
                        <span
                          className={cx(
                            "whitespace-nowrap text-[11px] leading-none tabular-nums",
                            isActive
                              ? "font-semibold text-accent-primary"
                              : isCompleted
                                ? "font-medium text-text-secondary"
                                : "text-text-tertiary"
                          )}
                        >
                          {t("profile.tierLevelShort", { level: step.level })}
                        </span>
                      </div>
                      {index < MASTERY_TIERS.length - 1 ? (
                        <div
                          className={cx(
                            "mx-1.5 mb-4 h-0.5 flex-1 rounded-pill transition-colors",
                            step.level < tier.current.level ? "bg-accent-primary" : "bg-border"
                          )}
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>

              <ProgressBar
                className="mt-2.5"
                value={tier.pct}
                label={t("profile.tierProgressAria")}
                tone={tier.next ? "primary" : "success"}
              />
            </div>

            {/* Profile Completeness Nudge */}
            {profileIncomplete ? (
              <div className="flex flex-col items-start justify-between gap-2.5 rounded-panel border border-warning/40 bg-warning/10 px-4 py-3 sm:flex-row sm:items-center">
                <p className="text-meta text-text-primary">{t("profile.incompleteNudge")}</p>
                <Link
                  href="/settings"
                  className="inline-flex h-8 shrink-0 items-center rounded-pill border border-warning/60 bg-surface-1 px-3 text-caption font-semibold text-warning transition hover:bg-warning/15"
                >
                  {t("profile.completeProfileCta")}
                </Link>
              </div>
            ) : null}

            {/* Headline 5-KPI Row (Streak, Accuracy, Avg Score, Readiness, Clickable Cohort Rank) */}
            <div className="grid w-full grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <MetricCard
                label={t("profile.streak")}
                value={progress.data?.streak.currentStreakDays ?? 0}
                subtitle={t("profile.streakBest", {
                  n: progress.data?.streak.longestStreakDays ?? 0,
                })}
                icon={
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-control bg-accent-primary/12 text-accent-soft">
                    <Icon name="flame" size={16} />
                  </span>
                }
                loading={progress.isLoading}
                tone="primary"
              />
              <MetricCard
                label={t("suivi.accuracy")}
                value={overallAccuracy !== null ? `${overallAccuracy}%` : "—"}
                subtitle={t("suivi.accuracySubtitle")}
                icon={
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-control bg-success/12 text-success">
                    <Icon name="target" size={16} />
                  </span>
                }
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
                icon={
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-control bg-accent-qcm/15 text-accent-qcm">
                    <Icon name="progress" size={16} />
                  </span>
                }
                loading={progress.isLoading}
                tone="qcm"
              />
              <MetricCard
                label={t("profile.readiness")}
                value={readinessData ? readinessData.score : "—"}
                subtitle="/100"
                icon={
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-control bg-accent-secondary/15 text-accent-secondary">
                    <Icon name="ai" size={16} />
                  </span>
                }
                loading={readiness.isLoading}
                tone={
                  readinessData && readinessData.score !== null && readinessData.score >= 70
                    ? "success"
                    : "primary"
                }
              />
              {user.facultyId && user.yearId ? (
                <Link
                  href="/classement"
                  aria-label={t("profile.openLeaderboard")}
                  className="col-span-2 block rounded-card transition hover:brightness-105 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:col-span-1"
                >
                  <MetricCard
                    label={t("nav.leaderboard")}
                    value={cohortRank !== null ? `#${cohortRank}` : "—"}
                    subtitle={
                      cohortRank !== null && cohortRows.length > 0
                        ? t("profile.cohortRankOf", { total: cohortRows.length })
                        : t("profile.cohort")
                    }
                    icon={
                      <span className="inline-flex h-8 w-8 items-center justify-center rounded-control bg-accent-primary/15 text-accent-primary">
                        <Icon name="trophy" size={16} />
                      </span>
                    }
                    loading={leaderboard.isLoading}
                    tone="primary"
                    className="h-full hover:border-accent-primary/60"
                  />
                </Link>
              ) : null}
            </div>
          </div>
        </section>

        {/* Friends section with count badge + live search + 20s convergence */}
        <section aria-label={t("profile.friends")} className="mt-section-gap">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-h2 font-semibold text-text-primary">
                {t("profile.friends")}
              </h2>
              <span className="rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-semibold tabular-nums text-text-secondary">
                {friends.length}
              </span>
            </div>
            {friends.length > 0 && (
              <div className="relative w-full sm:w-56">
                <input
                  type="search"
                  value={friendSearch}
                  onChange={(e) => setFriendSearch(e.target.value)}
                  placeholder={t("profile.searchFriendPh")}
                  aria-label={t("profile.searchFriend")}
                  className="h-10 w-full rounded-control border border-border bg-surface-2 px-3 pr-8 text-[16px] text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:text-body"
                />
                <svg
                  viewBox="0 0 20 20"
                  className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden
                >
                  <circle cx="9" cy="9" r="6" />
                  <path d="M13.5 13.5L17 17" strokeLinecap="round" />
                </svg>
              </div>
            )}
          </div>

          {friendActionError ? (
            <p role="alert" className="mt-3 text-meta text-danger">
              {friendActionError}
            </p>
          ) : null}
          {friendsData.isLoading ? (
            <div className="mt-3 flex flex-col gap-2" aria-busy="true">
              {[0, 1, 2].map((i) => (
                <LoadingSkeleton key={i} className="h-14 w-full rounded-card" />
              ))}
            </div>
          ) : friendsData.error ? (
            <p
              role="alert"
              className="mt-3 rounded-panel border border-danger/30 bg-danger/10 px-3 py-2 text-meta text-danger"
            >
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
            <p className="mt-3 text-meta text-text-tertiary">
              {t("profile.noMatchFriends", { q: friendSearch })}
            </p>
          ) : (
            <ul className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {filteredFriends.map((friend) => (
                <li
                  key={friend.id}
                  className="flex min-h-touch-target items-center gap-3 rounded-card border border-border bg-surface-1 p-3 shadow-card transition hover:border-border-strong hover:bg-surface-2"
                >
                  <Link
                    href={`/amis/${friend.id}`}
                    title={t("friends.viewProfile")}
                    className="flex min-w-0 flex-1 items-center gap-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    <UserAvatar
                      name={friend.fullName}
                      seed={friend.id}
                      photoUrl={friend.profilePhotoUrl}
                      size={40}
                    />
                    <span className="truncate text-body font-semibold text-text-primary">
                      {friend.fullName}
                    </span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => void messageFriend(friend.id)}
                    className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-pill border border-accent-qcm/50 bg-accent-qcm px-3.5 text-caption font-semibold text-on-accent transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    <Icon name="messages" size={14} />
                    {t("friends.message")}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {/* Find new friends: server search + request */}
          <form onSubmit={handleUserSearch} className="mt-4 rounded-card border border-border bg-surface-1 p-3">
            <label htmlFor="find-friends" className="block text-body font-medium text-text-primary">
              {t("profile.addFriend")}
            </label>
            <p className="mt-0.5 text-meta text-text-tertiary">{t("profile.findHint")}</p>
            <div className="mt-2 flex gap-2">
              <input
                ref={findFriendsRef}
                id="find-friends"
                type="search"
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                placeholder={t("profile.findPlaceholder")}
                aria-label={t("profile.findAria")}
                className="h-11 min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-3 text-[16px] text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:text-body"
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
                        <span className="shrink-0 text-meta font-medium text-text-tertiary">
                          {t("friends.alreadyFriends")}
                        </span>
                      ) : result.relationship === "pending_sent" ? (
                        <span className="shrink-0 text-meta font-medium text-success">
                          {t("profile.requestSent")}
                        </span>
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

        {/* De-duplicated QCM Stats with segmented Correct vs. Incorrect bar */}
        <section aria-label={t("profile.qcmStats")} className="mt-section-gap">
          <h2 className="font-display text-h2 font-semibold text-text-primary">
            {t("profile.qcmStats")}
          </h2>

          {/* Segmented Correct vs. Incorrect Ratio Card */}
          {qcmStats.isLoading ? (
            <LoadingSkeleton className="mt-3 h-24 w-full rounded-card" ariaLabel={t("common.loading")} />
          ) : qcmStats.data ? (
            <Card className="mt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-meta font-semibold text-text-primary">
                  {t("profile.answeredSummary", { total: totalQcms })}
                </p>
                {gradedCount > 0 || ungradedCount > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 text-caption font-semibold tabular-nums">
                    {gradedCount > 0 ? (
                      <>
                        <span className="inline-flex items-center gap-1 rounded-pill border border-success/35 bg-success/12 px-2.5 py-0.5 text-success">
                          ✓ {t("suivi.qcmCorrectCount", { count: qcmCorrect, pct: overallAccuracy ?? 0 })}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-pill border border-danger/35 bg-danger/12 px-2.5 py-0.5 text-danger">
                          ✕{" "}
                          {t("suivi.qcmIncorrectCount", {
                            count: qcmIncorrect,
                            pct: 100 - (overallAccuracy ?? 0),
                          })}
                        </span>
                      </>
                    ) : null}
                    {ungradedCount > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-text-secondary">
                        {t("profile.ungradedCount", { count: ungradedCount })}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <span className="text-caption text-text-tertiary">{t("profile.noGradedYet")}</span>
                )}
              </div>
              <div
                className="mt-3 flex h-3.5 w-full overflow-hidden rounded-pill bg-surface-3"
                role="img"
                aria-label={t("suivi.qcmRatioAria", { correct: qcmCorrect, incorrect: qcmIncorrect })}
              >
                {gradedCount > 0 ? (
                  <>
                    <div
                      className="h-full bg-success transition-[width] duration-500 ease-out"
                      style={{ width: `${overallAccuracy ?? 0}%` }}
                    />
                    <div
                      className="h-full bg-danger transition-[width] duration-500 ease-out"
                      style={{ width: `${100 - (overallAccuracy ?? 0)}%` }}
                    />
                  </>
                ) : null}
              </div>
            </Card>
          ) : null}

          <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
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
                  ? formatStudyDuration(qcmStats.data.averageSessionDurationSeconds)
                  : "—"
              }
              subtitle={`max ${
                qcmStats.data && qcmStats.data.longestSessionDurationSeconds > 0
                  ? formatStudyDuration(qcmStats.data.longestSessionDurationSeconds)
                  : "—"
              }`}
              loading={qcmStats.isLoading}
              tone="suivi"
            />
          </div>

          {/* Programme Coverage Progress Strip */}
          {readiness.isLoading ? (
            <LoadingSkeleton className="mt-3 h-20 w-full rounded-card" ariaLabel={t("common.loading")} />
          ) : (
            <Card className="mt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-control bg-accent-library/15 text-accent-library">
                    <Icon name="library" size={15} />
                  </span>
                  <div>
                    <p className="text-meta font-semibold text-text-primary">{t("profile.coverage")}</p>
                    <p className="text-caption text-text-tertiary">{t("profile.lessonsViewed")}</p>
                  </div>
                </div>
                <span className="font-display text-h3 font-bold tabular-nums text-text-primary">
                  {curriculumCoverage !== undefined ? `${curriculumCoverage}%` : "—"}
                </span>
              </div>
              <ProgressBar
                className="mt-2.5"
                value={curriculumCoverage ?? 0}
                label={t("profile.coverage")}
                tone={curriculumCoverage !== undefined && curriculumCoverage >= 70 ? "success" : "secondary"}
              />
            </Card>
          )}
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
