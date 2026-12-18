"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { cx } from "@/lib/cx";
import {
  AppHeader,
  BackLink,
  Button,
  EmptyState,
  Footer,
  Icon,
  Input,
  LoadingSkeleton,
  Modal,
  useToast,
} from "@/components";
import type { Faculty, LeaderboardEntry, Year } from "@/lib/types";

interface LeaderboardResponse {
  leaderboard: LeaderboardEntry[];
  generatedAt?: string | null;
}

type BoardType = "score" | "contributors";

const selectClass =
  "min-h-touch-target w-full rounded-input border border-border bg-surface-2 px-4 text-body text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

export default function LeaderboardPage() {
  const router = useRouter();
  const { logout } = useAuth();
  const { user, isHydrated } = useRequireAuth();
  const { lang, t } = useLanguage();
  const toast = useToast();

  const [facultyId, setFacultyId] = useState("");
  const [yearId, setYearId] = useState("");
  const [boardType, setBoardType] = useState<BoardType>("score");
  const [searchQuery, setSearchQuery] = useState("");
  const [rulesOpen, setRulesOpen] = useState(false);

  // One-shot auto-default guards so manual dropdown changes/clears are never overwritten.
  const didInitFacultyRef = useRef(false);
  const didInitYearRef = useRef(false);

  const faculties = useApiResource<{ faculties: Faculty[] }>("/faculties");
  const years = useApiResource<{ years: Year[] }>(facultyId ? `/faculties/${facultyId}/years` : null);

  const facultyList = useMemo(() => faculties.data?.faculties ?? [], [faculties.data]);
  const yearList = useMemo(() => years.data?.years ?? [], [years.data]);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (
      !didInitFacultyRef.current &&
      user?.facultyId &&
      facultyList.some((f) => f.id === user.facultyId)
    ) {
      didInitFacultyRef.current = true;
      setFacultyId(user.facultyId);
    }
  }, [user, facultyList]);

  useEffect(() => {
    if (
      !didInitYearRef.current &&
      facultyId &&
      user?.facultyId === facultyId &&
      user?.yearId &&
      yearList.some((y) => y.id === user.yearId)
    ) {
      didInitYearRef.current = true;
      setYearId(user.yearId);
    }
  }, [facultyId, user, yearList]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const boardPath =
    facultyId && yearId
      ? `/leaderboard?facultyId=${facultyId}&yearId=${yearId}&type=${boardType}`
      : null;
  const board = useApiResource<LeaderboardResponse>(boardPath);
  const rows = useMemo(() => board.data?.leaderboard ?? [], [board.data]);
  const generatedAt = board.data?.generatedAt ?? null;

  const isRowSelf = (row: LeaderboardEntry) =>
    row.isCurrentUser !== undefined
      ? row.isCurrentUser
      : user?.fullName !== null && user?.fullName !== undefined && row.fullName === user.fullName;

  const myRowIndex = useMemo(() => rows.findIndex((r) => isRowSelf(r)), [rows, user]); // eslint-disable-line react-hooks/exhaustive-deps
  const myRow = myRowIndex >= 0 ? rows[myRowIndex]! : null;
  const aboveRow = myRowIndex > 0 ? rows[myRowIndex - 1]! : null;

  const hasOwnCohort = Boolean(user?.facultyId && user?.yearId);
  const isOwnCohort = hasOwnCohort && facultyId === user?.facultyId && yearId === user?.yearId;

  const topMetric = useMemo(
    () => rows.reduce((max, r) => (r.score > max ? r.score : max), 0),
    [rows]
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;
  const showPodium = !isSearching && rows.length >= 3;
  const podiumRows = showPodium ? rows.slice(0, 3) : [];
  const listRows = useMemo(() => {
    if (isSearching) {
      return rows.filter((r) => r.fullName.toLowerCase().includes(normalizedQuery));
    }
    return showPodium ? rows.slice(3) : rows;
  }, [rows, isSearching, normalizedQuery, showPodium]);

  const currentFacultyName = facultyList.find((f) => f.id === facultyId)?.name ?? "";
  const currentYearLabel = yearList.find((y) => y.id === yearId)?.label ?? "";

  function formatMetric(value: number): string {
    if (boardType === "score") {
      return `${value.toLocaleString(localeFor(lang), {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })} %`;
    }
    return t(value === 1 ? "classement.sessionsOne" : "classement.sessionsMany", { count: value });
  }

  function barWidthPct(score: number): number {
    if (boardType === "score") return Math.min(100, Math.max(0, Math.round(score)));
    if (topMetric <= 0) return 0;
    return Math.min(100, Math.max(4, Math.round((score / topMetric) * 100)));
  }

  function jumpToMyCohort() {
    if (!user?.facultyId || !user?.yearId) return;
    didInitFacultyRef.current = true;
    didInitYearRef.current = true;
    setFacultyId(user.facultyId);
    setYearId(user.yearId);
    setSearchQuery("");
  }

  async function handleShareRank() {
    if (!myRow) return;
    const percentile = Math.max(1, Math.ceil((myRow.rank / rows.length) * 100));
    const cohortLabel = [currentFacultyName, currentYearLabel].filter(Boolean).join(" · ");
    const shareText = t("classement.shareText", {
      rank: myRow.rank,
      total: rows.length,
      pct: percentile,
      cohort: cohortLabel || t("nav.leaderboard"),
      metric: formatMetric(myRow.score),
    });

    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({
          title: t("nav.leaderboard"),
          text: shareText,
        });
        return;
      }
    } catch {
      // User cancelled or share failed — fall through to clipboard
    }

    try {
      await navigator.clipboard.writeText(shareText);
      toast.success({ title: t("classement.shareCopied") });
    } catch {
      toast.error({ title: t("classement.shareError") });
    }
  }

  function handleLogout() {
    logout();
    router.push("/login");
  }

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center px-card-padding">
        <LoadingSkeleton className="h-8 w-48" ariaLabel={t("common.loading")} />
      </main>
    );
  }

  // Gap calculation to overtake the student directly above
  const gapLabel = (() => {
    if (!myRow) return null;
    if (myRow.rank === 1) return null;
    if (!aboveRow) return null;
    if (boardType === "score") {
      const diff = Math.max(0.1, Number((aboveRow.score - myRow.score).toFixed(1)));
      const formatted = diff.toLocaleString(localeFor(lang), {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      });
      return t("classement.gapScore", { diff: formatted, target: aboveRow.rank });
    }
    const diffSessions = Math.max(1, Math.ceil(aboveRow.score - myRow.score) || 1);
    return t(diffSessions === 1 ? "classement.gapSessionsOne" : "classement.gapSessionsMany", {
      diff: diffSessions,
      target: aboveRow.rank,
    });
  })();

  const myPercentile = myRow && rows.length > 0 ? Math.max(1, Math.ceil((myRow.rank / rows.length) * 100)) : null;

  return (
    <>
      <AppHeader user={user} onLogout={handleLogout} />

      <main className="mx-auto w-full max-w-3xl flex-1 px-card-padding py-section-gap">
        <BackLink href="/dashboard">{t("classement.backToDashboard")}</BackLink>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-h2 font-bold text-text-primary sm:text-h1">
              {t("nav.leaderboard")}
            </h1>
            <p className="mt-1.5 text-body text-text-secondary">{t("classement.subtitle")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasOwnCohort && !isOwnCohort ? (
              <Button type="button" variant="primary" size="sm" onClick={jumpToMyCohort}>
                {t("classement.myCohort")}
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={() => setRulesOpen(true)}>
              {t("classement.howItWorks")}
            </Button>
          </div>
        </div>

        {/* Cohort pickers */}
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="board-faculty" className="mb-1.5 block text-meta font-medium text-text-secondary">
              {t("settings.faculty")}
            </label>
            <select
              id="board-faculty"
              value={facultyId}
              onChange={(event) => {
                didInitFacultyRef.current = true;
                didInitYearRef.current = true;
                setFacultyId(event.target.value);
                setYearId("");
                setSearchQuery("");
              }}
              disabled={faculties.isLoading}
              className={selectClass}
            >
              <option value="">
                {faculties.isLoading ? t("builder.loadingShort") : t("classement.pickFaculty")}
              </option>
              {facultyList.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="board-year" className="mb-1.5 block text-meta font-medium text-text-secondary">
              {t("settings.year")}
            </label>
            <select
              id="board-year"
              value={yearId}
              onChange={(event) => {
                didInitYearRef.current = true;
                setYearId(event.target.value);
                setSearchQuery("");
              }}
              disabled={!facultyId || years.isLoading}
              className={selectClass}
            >
              <option value="">
                {years.isLoading ? t("builder.loadingShort") : t("classement.pickYear")}
              </option>
              {yearList.map((y) => (
                <option key={y.id} value={y.id}>
                  {y.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Board type switch */}
        <div className="mt-4 flex gap-2" role="group" aria-label={t("classement.boardType")}>
          {(["score", "contributors"] as BoardType[]).map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => setBoardType(type)}
              aria-pressed={boardType === type}
              className={cx(
                "inline-flex min-h-touch-target flex-1 items-center justify-center rounded-control border px-4 text-body font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                boardType === type
                  ? "border-accent-qcm bg-accent-qcm/15 text-text-primary shadow-card"
                  : "border-border text-text-secondary hover:bg-surface-2"
              )}
            >
              {type === "score" ? t("classement.scores") : t("classement.participation")}
            </button>
          ))}
        </div>

        <div className="mt-4 flex flex-col gap-4">
          {!boardPath ? (
            <p className="rounded-panel border border-border bg-surface-2 px-4 py-3 text-meta text-text-tertiary">
              {t("classement.pickCohort")}
            </p>
          ) : board.isLoading && rows.length === 0 ? (
            <div className="flex flex-col gap-3" aria-busy="true">
              <LoadingSkeleton className="h-28 w-full rounded-card" />
              {[0, 1, 2].map((i) => (
                <LoadingSkeleton key={i} className="h-16 w-full rounded-card" />
              ))}
            </div>
          ) : board.error ? (
            <div className="rounded-card border border-danger bg-surface-1 p-card-padding">
              <p role="alert" className="text-body text-danger">
                {board.error}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={board.refetch} className="mt-3">
                {t("common.retry")}
              </Button>
            </div>
          ) : (
            <>
              {/* Your Position Hero Card */}
              {myRow ? (
                <section
                  aria-label={t("classement.yourPositionAria")}
                  className="rounded-card border border-accent-primary/50 bg-gradient-to-br from-accent-primary/15 via-surface-1 to-accent-secondary/10 p-card-padding shadow-card"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3.5">
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent-primary font-display text-h3 font-bold tabular-nums text-on-accent shadow-glow-primary">
                        #{myRow.rank}
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-display text-h3 font-bold tabular-nums text-text-primary">
                            #{myRow.rank} / {rows.length}
                          </span>
                          {myPercentile !== null ? (
                            <span className="rounded-pill border border-accent-primary/40 bg-accent-primary/15 px-2.5 py-0.5 text-caption font-semibold text-accent-soft">
                              {t("classement.topPercent", { pct: myPercentile })}
                            </span>
                          ) : null}
                          {myRow.rank === 1 ? (
                            <span className="rounded-pill border border-warning/60 bg-warning/15 px-2.5 py-0.5 text-caption font-bold text-warning">
                              {t("classement.firstPlaceBadge")}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-1 text-meta text-text-secondary">
                          <strong className="text-text-primary">{formatMetric(myRow.score)}</strong>
                          {gapLabel ? (
                            <>
                              <span className="mx-1.5 text-border">·</span>
                              <span className="text-accent-soft">{gapLabel}</span>
                            </>
                          ) : null}
                        </p>
                      </div>
                    </div>

                    <Button type="button" variant="outline" size="sm" onClick={() => void handleShareRank()}>
                      <Icon name="send" size={15} />
                      <span>{t("classement.shareRank")}</span>
                    </Button>
                  </div>
                </section>
              ) : isOwnCohort ? (
                <section
                  aria-label={t("classement.yourPositionAria")}
                  className="flex flex-col items-start justify-between gap-3 rounded-card border border-accent-secondary/40 bg-surface-1 p-card-padding shadow-card sm:flex-row sm:items-center"
                >
                  <div>
                    <p className="font-display text-body font-bold text-text-primary">
                      {t("classement.notRankedTitle")}
                    </p>
                    <p className="mt-0.5 text-meta text-text-secondary">
                      {t("classement.notRankedDesc")}
                    </p>
                  </div>
                  <Link
                    href="/qcm"
                    className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-control bg-accent-primary px-4 text-meta font-semibold text-on-accent shadow-glow-primary transition hover:brightness-110"
                  >
                    {t("dashboard.createQcm")}
                  </Link>
                </section>
              ) : null}

              {rows.length === 0 ? (
                <EmptyState
                  title={t("classement.emptyTitle")}
                  description={t("classement.emptyDesc")}
                  action={{ label: t("dashboard.createQcm"), href: "/qcm" }}
                />
              ) : (
                <>
                  {/* Instant search + updated timestamp */}
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <label htmlFor="board-search" className="sr-only">
                        {t("classement.searchAria")}
                      </label>
                      <Input
                        id="board-search"
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder={t("classement.searchPh")}
                      />
                    </div>
                    {generatedAt ? (
                      <p className="shrink-0 text-caption text-text-tertiary">
                        {t("classement.updatedAt", {
                          date: new Date(generatedAt).toLocaleString(localeFor(lang), {
                            dateStyle: "medium",
                            timeStyle: "short",
                          }),
                        })}
                      </p>
                    ) : null}
                  </div>

                  {/* Top-3 Podium */}
                  {showPodium ? (
                    <section aria-label={t("classement.podiumAria")} className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
                      {podiumRows.map((row) => {
                        const isSelf = isRowSelf(row);
                        const isFirst = row.rank === 1;
                        const isSecond = row.rank === 2;
                        const medal = isFirst ? "🥇" : isSecond ? "🥈" : "🥉";
                        const orderClass = isFirst
                          ? "order-1 sm:order-2 sm:-mt-3"
                          : isSecond
                            ? "order-2 sm:order-1"
                            : "order-3 sm:order-3";
                        const frameClass = isFirst
                          ? "border-warning/60 bg-gradient-to-b from-warning/15 to-surface-1"
                          : isSecond
                            ? "border-border-strong bg-gradient-to-b from-surface-3/60 to-surface-1"
                            : "border-accent-secondary/40 bg-gradient-to-b from-accent-secondary/12 to-surface-1";

                        return (
                          <article
                            key={`podium-${row.rank}-${row.fullName}`}
                            className={cx(
                              "flex flex-col items-center rounded-card border p-4 text-center shadow-card transition",
                              orderClass,
                              frameClass,
                              isSelf && "ring-2 ring-accent-primary/60"
                            )}
                          >
                            <span className="text-xl" aria-hidden>
                              {medal}
                            </span>
                            <div
                              className={cx(
                                "mt-2 flex items-center justify-center rounded-full font-display font-bold",
                                isFirst
                                  ? "h-14 w-14 bg-warning/20 text-h3 text-warning ring-2 ring-warning/50"
                                  : isSecond
                                    ? "h-12 w-12 bg-surface-3 text-body text-text-primary ring-2 ring-border-strong"
                                    : "h-12 w-12 bg-accent-secondary/20 text-body text-accent-soft ring-2 ring-accent-secondary/40"
                              )}
                              aria-hidden
                            >
                              {getInitials(row.fullName)}
                            </div>
                            <p className="mt-2.5 line-clamp-1 font-display text-body font-bold text-text-primary">
                              {row.fullName}
                            </p>
                            {isSelf ? (
                              <span className="mt-1 rounded-pill border border-accent-qcm/50 bg-accent-qcm/15 px-2 py-0.5 text-[11px] font-semibold text-accent-soft">
                                {t("classement.you")}
                              </span>
                            ) : null}
                            <span className="mt-2 rounded-pill border border-border bg-surface-2 px-3 py-0.5 text-meta font-bold tabular-nums text-text-primary">
                              {formatMetric(row.score)}
                            </span>
                          </article>
                        );
                      })}
                    </section>
                  ) : null}

                  {/* Ranked List (4+ when podium shown, or all filtered rows when searching) */}
                  {listRows.length === 0 && isSearching ? (
                    <p className="rounded-panel border border-border bg-surface-1 px-4 py-6 text-center text-meta text-text-secondary">
                      {t("classement.noSearchResults")}
                    </p>
                  ) : listRows.length > 0 ? (
                    <ol className="flex flex-col gap-2">
                      {listRows.map((row) => {
                        const isSelf = isRowSelf(row);
                        const pct = barWidthPct(row.score);
                        return (
                          <li
                            key={`${row.rank}-${row.fullName}`}
                            className={cx(
                              "rounded-card border bg-surface-1 px-4 py-3 shadow-card transition",
                              isSelf ? "border-accent-qcm bg-accent-qcm/[0.06]" : "border-border"
                            )}
                          >
                            <div className="flex items-center gap-3">
                              <span
                                aria-label={t("classement.rank", { rank: row.rank })}
                                className={cx(
                                  "flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-display text-meta font-bold tabular-nums",
                                  isSelf
                                    ? "bg-accent-qcm text-on-accent"
                                    : "bg-surface-3 text-text-primary"
                                )}
                              >
                                {row.rank}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="min-w-0 truncate text-body font-medium text-text-primary">
                                    {row.fullName}
                                    {isSelf ? (
                                      <span className="ml-2 rounded-pill border border-accent-qcm/50 bg-accent-qcm/10 px-2 py-0.5 text-caption font-semibold text-accent-soft">
                                        {t("classement.you")}
                                      </span>
                                    ) : null}
                                  </span>
                                  <span className="shrink-0 text-meta font-semibold tabular-nums text-text-primary">
                                    {formatMetric(row.score)}
                                  </span>
                                </div>
                                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-pill bg-surface-3">
                                  <div
                                    className={cx(
                                      "h-full rounded-pill transition-[width] duration-300",
                                      isSelf ? "bg-accent-qcm" : "bg-accent-primary/60"
                                    )}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>

        <Modal open={rulesOpen} onClose={() => setRulesOpen(false)} title={t("classement.rulesTitle")}>
          <div className="flex flex-col gap-3 text-body text-text-secondary">
            <p>
              <strong className="text-text-primary">{t("classement.rulesScores")}</strong>
              {t("classement.rulesScoresBody1")}
              <strong className="text-text-primary">{t("classement.rulesScoresBody2")}</strong>
              {t("classement.rulesScoresBody3")}
            </p>
            <p>
              <strong className="text-text-primary">{t("classement.rulesCohort")}</strong>
              {t("classement.rulesCohortBody1")}
              <strong className="text-text-primary">{t("classement.rulesCohortBody2")}</strong>
              {t("classement.rulesCohortBody3")}
            </p>
            <p>
              <strong className="text-text-primary">{t("classement.rulesParticipation")}</strong>
              {t("classement.rulesParticipationBody")}
            </p>
            <p>
              <strong className="text-text-primary">{t("classement.rulesRefresh")}</strong>
              {t("classement.rulesRefreshBody")}
            </p>
            <p>
              <strong className="text-text-primary">{t("classement.rulesPrivacy")}</strong>
              {t("classement.rulesPrivacyBody")}
            </p>
          </div>
        </Modal>
      </main>

      <Footer />
    </>
  );
}
