"use client";

import { useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useApiResource } from "@/lib/useApiResource";
import { cx } from "@/lib/cx";
import { Button, ErrorState, LoadingSkeleton, Modal, useToast } from "@/components";

export interface SimulationLeaderboardResponse {
  simulationId: string;
  title: string;
  status: "scheduled" | "live" | "completed" | "cancelled";
  isFinal: boolean;
  participantCount: number;
  averagePercent: number;
  averageOutOf20: number;
  topPercent: number;
  topOutOf20: number;
  distributionBuckets: Array<{
    label: "<10" | "10-12" | "12-14" | "14-16" | "16+";
    count: number;
  }>;
  top10: Array<{
    rank: number;
    displayName: string;
    facultyName: string | null;
    scorePercent: number;
    scoreOutOf20: number;
    durationSeconds: number;
    isMe: boolean;
  }>;
  me: {
    rank: number;
    total: number;
    percentileTop: number;
    scorePercent: number;
    scoreOutOf20: number;
    deltaVsAverageOutOf20: number;
    durationSeconds: number;
  } | null;
}

function formatDurationShort(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}h${String(m).padStart(2, "0")}`;
  }
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, "0")}s` : `${secs}s`;
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to textarea fallback
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function SimulationLeaderboardModal({
  open,
  simulationId,
  simulationTitle,
  onClose,
}: {
  open: boolean;
  simulationId: string | null;
  simulationTitle?: string;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  const { data, error, isLoading, refetch } = useApiResource<SimulationLeaderboardResponse>(
    open && simulationId ? `/simulations/${simulationId}/leaderboard` : null
  );

  async function handleShare() {
    if (!data?.me) return;
    const shareText = t("sims.lb.shareText", {
      title: data.title,
      score: data.me.scoreOutOf20.toFixed(2),
      rank: data.me.rank,
      total: data.me.total,
      top: data.me.percentileTop,
    });
    const ok = await copyTextWithFallback(shareText);
    if (ok) {
      setCopied(true);
      toast.success({ title: t("sims.lb.shareCopied") });
      window.setTimeout(() => setCopied(false), 2000);
    } else {
      toast.error({ title: t("sims.lb.shareFailed") });
    }
  }

  const maxBucketCount = Math.max(
    1,
    ...(data?.distributionBuckets.map((b) => b.count) ?? [1])
  );

  const podium = data?.top10.slice(0, 3) ?? [];
  const podiumOrder =
    podium.length === 3
      ? [podium[1], podium[0], podium[2]]
      : podium;

  const bucketTone = (label: string) => {
    if (label === "<10") return "bg-danger";
    if (label === "10-12") return "bg-warning";
    if (label === "12-14") return "bg-info";
    if (label === "14-16") return "bg-accent-primary";
    return "bg-success";
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={data?.title ?? simulationTitle ?? t("sims.lb.title")}
      className="max-w-2xl"
    >
      {isLoading ? (
        <div className="flex flex-col gap-3 py-2" aria-busy="true">
          <LoadingSkeleton className="h-20 w-full rounded-card" />
          <LoadingSkeleton className="h-28 w-full rounded-card" />
          <LoadingSkeleton className="h-40 w-full rounded-card" />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={refetch} />
      ) : !data ? null : (
        <div className="flex flex-col gap-4">
          {/* Header status badge + global KPIs */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={cx(
                "rounded-pill border px-2.5 py-0.5 text-caption font-semibold",
                data.isFinal
                  ? "border-success/50 bg-success/10 text-success"
                  : "border-warning/50 bg-warning/10 text-warning"
              )}
            >
              {data.isFinal ? t("sims.lb.officialBadge") : t("sims.lb.provisionalBadge")}
            </span>
            <span className="text-meta tabular-nums text-text-secondary">
              {t("sims.lb.participants", { count: data.participantCount })}
            </span>
          </div>

          {data.participantCount === 0 ? (
            <div className="rounded-panel border border-border bg-surface-1 p-card-padding text-center text-body text-text-secondary">
              {t("sims.lb.empty")}
            </div>
          ) : (
            <>
              {/* Global summary row */}
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-card border border-border bg-surface-1 p-3 text-center">
                  <p className="text-caption text-text-tertiary">{t("sims.lb.avgLabel")}</p>
                  <p className="mt-1 font-display text-h3 font-bold tabular-nums text-text-primary">
                    {data.averageOutOf20.toFixed(2)}/20
                  </p>
                </div>
                <div className="rounded-card border border-border bg-surface-1 p-3 text-center">
                  <p className="text-caption text-text-tertiary">{t("sims.lb.topLabel")}</p>
                  <p className="mt-1 font-display text-h3 font-bold tabular-nums text-success">
                    {data.topOutOf20.toFixed(2)}/20
                  </p>
                </div>
                <div className="rounded-card border border-border bg-surface-1 p-3 text-center">
                  <p className="text-caption text-text-tertiary">{t("sims.lb.participantsShort")}</p>
                  <p className="mt-1 font-display text-h3 font-bold tabular-nums text-text-primary">
                    {data.participantCount}
                  </p>
                </div>
              </div>

              {/* Viewer's personal rank highlight */}
              {data.me ? (
                <div className="rounded-card border border-accent-primary/50 bg-accent-primary/10 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-caption font-semibold uppercase tracking-wide text-accent-soft">
                        {t("sims.lb.myRankLabel")}
                      </p>
                      <p className="mt-0.5 font-display text-h2 font-bold tabular-nums text-text-primary">
                        #{data.me.rank}{" "}
                        <span className="text-body font-medium text-text-secondary">
                          / {data.me.total} · Top {data.me.percentileTop}%
                        </span>
                      </p>
                      <p className="mt-1 text-meta tabular-nums text-text-secondary">
                        <strong className="text-text-primary">{data.me.scoreOutOf20.toFixed(2)}/20</strong>{" "}
                        ({Math.round(data.me.scorePercent)}%) ·{" "}
                        <span
                          className={
                            data.me.deltaVsAverageOutOf20 >= 0 ? "text-success" : "text-danger"
                          }
                        >
                          {data.me.deltaVsAverageOutOf20 >= 0 ? "+" : ""}
                          {data.me.deltaVsAverageOutOf20.toFixed(2)} {t("sims.lb.vsAverage")}
                        </span>
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void handleShare()}
                    >
                      {copied ? t("sims.lb.shareCopied") : t("sims.lb.shareBtn")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* Top 3 visual podium */}
              {podium.length > 0 ? (
                <div>
                  <h3 className="text-meta font-semibold uppercase tracking-wide text-text-tertiary">
                    {t("sims.lb.podiumTitle")}
                  </h3>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3 sm:items-end">
                    {podiumOrder.map((entry) => {
                      const isFirst = entry.rank === 1;
                      const isSecond = entry.rank === 2;
                      return (
                        <div
                          key={`${entry.rank}-${entry.displayName}`}
                          className={cx(
                            "rounded-card border p-3 text-center",
                            isFirst
                              ? "border-warning/60 bg-warning/10 sm:py-4"
                              : isSecond
                                ? "border-accent-primary/40 bg-surface-1"
                                : "border-border bg-surface-1"
                          )}
                        >
                          <div
                            className={cx(
                              "mx-auto inline-flex h-8 w-8 items-center justify-center rounded-pill text-meta font-bold tabular-nums",
                              isFirst
                                ? "bg-warning text-background"
                                : isSecond
                                  ? "bg-accent-primary text-on-accent"
                                  : "bg-surface-3 text-text-primary"
                            )}
                          >
                            #{entry.rank}
                          </div>
                          <p className="mt-2 truncate text-body font-semibold text-text-primary">
                            {entry.displayName}
                          </p>
                          {entry.facultyName ? (
                            <p className="truncate text-caption text-text-tertiary">
                              {entry.facultyName}
                            </p>
                          ) : null}
                          <p className="mt-1 font-display text-h3 font-bold tabular-nums text-text-primary">
                            {entry.scoreOutOf20.toFixed(2)}/20
                          </p>
                          <p className="text-caption tabular-nums text-text-tertiary">
                            {formatDurationShort(entry.durationSeconds)}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Score distribution bar */}
              <div className="rounded-card border border-border bg-surface-1 p-3.5">
                <h3 className="text-meta font-semibold text-text-primary">
                  {t("sims.lb.distributionTitle")}
                </h3>
                <div className="mt-3 flex flex-col gap-2">
                  {data.distributionBuckets.map((bucket) => {
                    const widthPct = Math.round((bucket.count / maxBucketCount) * 100);
                    return (
                      <div key={bucket.label} className="flex items-center gap-3 text-caption">
                        <span className="w-12 shrink-0 font-semibold tabular-nums text-text-secondary">
                          {bucket.label}
                        </span>
                        <div className="h-2.5 flex-1 overflow-hidden rounded-pill bg-surface-3">
                          <div
                            className={cx("h-full rounded-pill transition-[width] duration-300", bucketTone(bucket.label))}
                            style={{ width: `${bucket.count > 0 ? Math.max(4, widthPct) : 0}%` }}
                          />
                        </div>
                        <span className="w-8 shrink-0 text-right tabular-nums text-text-tertiary">
                          {bucket.count}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Top 10 table */}
              <div>
                <h3 className="text-meta font-semibold uppercase tracking-wide text-text-tertiary">
                  {t("sims.lb.top10Title")}
                </h3>
                <ul className="mt-2 divide-y divide-border rounded-card border border-border bg-surface-1">
                  {data.top10.map((row) => (
                    <li
                      key={`${row.rank}-${row.displayName}`}
                      className={cx(
                        "flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm",
                        row.isMe && "bg-accent-primary/10"
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="w-6 shrink-0 font-semibold tabular-nums text-text-tertiary">
                          #{row.rank}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-text-primary">
                            {row.displayName}
                            {row.isMe ? (
                              <span className="ml-1.5 rounded-pill border border-accent-primary/40 bg-accent-primary/15 px-2 py-0.5 text-[11px] font-semibold text-accent-soft">
                                {t("sims.lb.youTag")}
                              </span>
                            ) : null}
                          </p>
                          {row.facultyName ? (
                            <p className="truncate text-caption text-text-tertiary">
                              {row.facultyName}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        <p className="font-semibold text-text-primary">
                          {row.scoreOutOf20.toFixed(2)}/20
                        </p>
                        <p className="text-caption text-text-tertiary">
                          {formatDurationShort(row.durationSeconds)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
