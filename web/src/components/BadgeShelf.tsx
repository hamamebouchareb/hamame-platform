"use client";

import { useMemo } from "react";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type I18nKey, type UiLanguage } from "@/lib/i18n";
import { EmptyState } from "@/components/EmptyState";

export interface EarnedBadge {
  id: string;
  name: string;
  criteria: {
    type?: string;
    days?: number;
    count?: number;
    threshold?: number;
    minAttempts?: number;
  } & Record<string, unknown>;
  earnedAt: string | null;
}

function formatDateShort(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleDateString(localeFor(lang), { dateStyle: "medium" });
}

function badgeAccent(type?: string): { border: string; medallion: string; glow: string } {
  if (type === "streak") {
    return {
      border: "border-amber-500/40",
      medallion: "bg-amber-500/15 text-amber-600 ring-1 ring-amber-500/30 dark:text-amber-400",
      glow: "from-amber-500/10 via-surface-1 to-surface-1",
    };
  }
  if (type === "accuracy") {
    return {
      border: "border-emerald-500/40",
      medallion: "bg-emerald-500/15 text-emerald-600 ring-1 ring-emerald-500/30 dark:text-emerald-400",
      glow: "from-emerald-500/10 via-surface-1 to-surface-1",
    };
  }
  return {
    border: "border-indigo-500/40",
    medallion: "bg-indigo-500/15 text-indigo-600 ring-1 ring-indigo-500/30 dark:text-indigo-400",
    glow: "from-indigo-500/10 via-surface-1 to-surface-1",
  };
}

function unlockHint(
  criteria: EarnedBadge["criteria"] | null | undefined,
  t: (key: I18nKey, vars?: Record<string, string | number>) => string
): string {
  if (!criteria || typeof criteria !== "object") return t("badges.hintGeneric");
  if (criteria.type === "streak" && typeof criteria.days === "number") {
    return t("badges.hintStreak", { days: criteria.days });
  }
  if (criteria.type === "accuracy" && typeof criteria.threshold === "number") {
    if (typeof criteria.minAttempts === "number" && criteria.minAttempts > 1) {
      return t("badges.hintAccuracyMin", {
        threshold: criteria.threshold,
        min: criteria.minAttempts,
      });
    }
    return t("badges.hintAccuracy", { threshold: criteria.threshold });
  }
  if (criteria.type === "session_count" && typeof criteria.count === "number") {
    return t(criteria.count === 1 ? "badges.hintSessionsOne" : "badges.hintSessionsMany", {
      count: criteria.count,
    });
  }
  return t("badges.hintGeneric");
}

/** Per-criteria-type glyph. aria-hidden — the badge name carries the meaning. */
function BadgeIcon({ type, earned }: { type?: string; earned: boolean }) {
  const common = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  const accent = badgeAccent(type);
  return (
    <span
      className={cx(
        "flex h-11 w-11 shrink-0 items-center justify-center rounded-pill",
        earned ? accent.medallion : "bg-surface-2 text-text-tertiary ring-1 ring-border"
      )}
    >
      {type === "streak" ? (
        <svg viewBox="0 0 24 24" className="h-5 w-5" {...common} aria-hidden>
          <path d="M12 3c1.5 3-1 4.5-1 7a4 4 0 008 .5c1.5 5.5-2.5 10.5-7 10.5S4.5 17 5.5 12c.8 1.2 2 1.8 3 1.5C7 10 8 5.5 12 3z" />
        </svg>
      ) : type === "accuracy" ? (
        <svg viewBox="0 0 24 24" className="h-5 w-5" {...common} aria-hidden>
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="3.5" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="h-5 w-5" {...common} aria-hidden>
          <circle cx="12" cy="9" r="5.5" />
          <path d="M8.5 13.5L7 21l5-2.5L17 21l-1.5-7.5" />
        </svg>
      )}
    </span>
  );
}

function LockIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-3 w-3 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 018 0v4" />
    </svg>
  );
}

/**
 * Trophy-case badge shelf for the profile page. Renders the full catalog from
 * GET /api/badges (earned first, newest to oldest, then locked preview cards
 * with human-readable unlock hints). Shows EmptyState only when the catalog
 * itself is empty.
 */
export function BadgeShelf({
  badges,
  loading,
  className,
}: {
  badges: EarnedBadge[];
  loading?: boolean;
  className?: string;
}) {
  const { lang, t } = useLanguage();

  const { sorted, earnedCount } = useMemo(() => {
    const earned: EarnedBadge[] = [];
    const locked: EarnedBadge[] = [];
    for (const badge of badges) {
      if (badge.earnedAt) earned.push(badge);
      else locked.push(badge);
    }
    earned.sort((a, b) => Date.parse(b.earnedAt!) - Date.parse(a.earnedAt!));
    return { sorted: [...earned, ...locked], earnedCount: earned.length };
  }, [badges]);

  return (
    <section aria-label={t("badges.title")} className={cx("mt-section-gap", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h2 className="font-display text-h2 font-semibold text-text-primary">
            {t("badges.title")}
          </h2>
          {!loading && badges.length > 0 ? (
            <span className="inline-flex items-center rounded-pill border border-accent-primary/35 bg-accent-primary/10 px-2.5 py-0.5 text-caption font-semibold tabular-nums text-accent-primary">
              {t("badges.unlockedCount", { earned: earnedCount, total: badges.length })}
            </span>
          ) : null}
        </div>
      </div>

      {loading ? (
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="hamame-skeleton h-24 w-full rounded-card" />
          ))}
        </div>
      ) : sorted.length === 0 ? (
        <div className="mt-3">
          <EmptyState
            title={t("badges.empty")}
            description={t("badges.emptyDesc")}
            action={{ label: t("dashboard.createQcm"), href: "/qcm" }}
          />
        </div>
      ) : (
        <ul className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {sorted.map((badge) => {
            const isEarned = Boolean(badge.earnedAt);
            const accent = badgeAccent(badge.criteria?.type);

            return (
              <li
                key={badge.id}
                className={cx(
                  "flex items-center gap-3.5 rounded-card border p-3.5 transition",
                  isEarned
                    ? cx("bg-gradient-to-br shadow-card", accent.border, accent.glow)
                    : "border-border/80 bg-surface-1/60 opacity-80"
                )}
              >
                <BadgeIcon type={badge.criteria?.type} earned={isEarned} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <p
                      className={cx(
                        "truncate text-body font-semibold",
                        isEarned ? "text-text-primary" : "text-text-secondary"
                      )}
                    >
                      {badge.name}
                    </p>
                    {!isEarned ? (
                      <span
                        className="inline-flex shrink-0 items-center gap-1 rounded-pill border border-border bg-surface-2 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-tertiary"
                        aria-label={t("badges.locked")}
                      >
                        <LockIcon />
                        <span>{t("badges.locked")}</span>
                      </span>
                    ) : null}
                  </div>
                  {isEarned && badge.earnedAt ? (
                    <p className="mt-0.5 text-caption font-medium text-text-secondary">
                      {t("badges.earnedOn", { date: formatDateShort(badge.earnedAt, lang) })}
                    </p>
                  ) : (
                    <p className="mt-0.5 text-caption text-text-tertiary">
                      {unlockHint(badge.criteria, t)}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
