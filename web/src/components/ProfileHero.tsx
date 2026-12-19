"use client";

import Link from "next/link";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";

export interface ProfileHeroProps {
  greeting: string;
  /** Full-name for the empty/welcome state. */
  name?: string;
  score?: number | null;
  scoreLabel?: string | null;
  insufficientData?: boolean;
  emptyMessage?: string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  ctaLabel?: string;
  ctaHref?: string;
  className?: string;
}

export function ProfileHero({
  greeting,
  score,
  scoreLabel,
  insufficientData = false,
  emptyMessage,
  loading,
  error,
  onRetry,
  ctaLabel,
  ctaHref,
  className,
}: ProfileHeroProps) {
  const { t } = useLanguage();
  const heroSurface =
    "rounded-card-lg border border-border bg-gradient-to-br from-accent-primary/10 via-surface-1 to-accent-qcm/8 p-card-padding shadow-card";

  if (loading) {
    return (
      <section aria-busy="true" aria-label={t("hero.loading")} className={cx(heroSurface, className)}>
        {/* Heading must exist in every branch so the page always exposes its h1,
            even transiently while data loads (axe: page-has-heading-one). */}
        <h1 className="sr-only">{greeting}</h1>
        <div className="flex flex-col gap-3" aria-hidden>
          <LoadingSkeleton className="h-4 w-40" />
          <LoadingSkeleton className="h-10 w-56" />
          <LoadingSkeleton className="h-4 w-72" />
          <LoadingSkeleton className="mt-2 h-11 w-full max-w-xs" />
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section className={cx(heroSurface, className)}>
        <div className="flex flex-col gap-3">
          <h1 className="font-display text-h3 font-semibold text-text-primary">{greeting}</h1>
          <p className="text-body text-danger">{t("hero.scoreError", { error })}</p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex min-h-touch-target w-full items-center justify-center rounded-control bg-accent-primary px-4 text-body font-medium text-on-accent transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:w-auto sm:px-5"
            >
              {t("common.retry")}
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  if (insufficientData || score === null || score === undefined) {
    return (
      <section className={cx(heroSurface, className)}>
        <div className="flex flex-col gap-3">
          <h1 className="font-display text-h3 font-semibold text-text-primary">{greeting}</h1>
          {emptyMessage ? <p className="text-body text-text-secondary">{emptyMessage}</p> : null}
          {ctaHref ? (
            <Link
              href={ctaHref}
              className="inline-flex min-h-touch-target w-full items-center justify-center rounded-control bg-accent-primary px-4 text-body font-medium text-on-accent shadow-glow-primary transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:w-auto sm:px-5"
            >
              {ctaLabel ?? t("hero.startStudy")}
            </Link>
          ) : null}
        </div>
      </section>
    );
  }

  const clampedScore = Math.max(0, Math.min(100, Math.round(score)));
  const radius = 36;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clampedScore / 100);
  const ringTone =
    clampedScore >= 70
      ? "text-success"
      : clampedScore >= 40
        ? "text-accent-primary"
        : "text-warning";
  const badgeTone =
    clampedScore >= 70
      ? "border-success/35 bg-success/12 text-success"
      : clampedScore >= 40
        ? "border-accent-primary/35 bg-accent-primary/12 text-accent-soft"
        : "border-warning/40 bg-warning/12 text-warning";

  return (
    <section className={cx(heroSurface, className)}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4">
          {/* Circular SVG Readiness Ring */}
          <div
            className="relative flex h-[84px] w-[84px] shrink-0 items-center justify-center"
            role="img"
            aria-label={`${clampedScore}/100${scoreLabel ? ` — ${scoreLabel}` : ""}`}
          >
            <svg viewBox="0 0 84 84" className="h-full w-full -rotate-90" aria-hidden>
              <circle
                cx="42"
                cy="42"
                r={radius}
                fill="none"
                stroke="currentColor"
                strokeWidth="7"
                className="text-surface-3"
              />
              <circle
                cx="42"
                cy="42"
                r={radius}
                fill="none"
                stroke="currentColor"
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
                className={cx(ringTone, "transition-[stroke-dashoffset] duration-700 ease-out")}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="font-display text-h2 font-bold leading-none tabular-nums text-text-primary">
                {clampedScore}
              </span>
              <span className="mt-0.5 text-[10px] font-semibold leading-none text-text-tertiary">
                /100
              </span>
            </div>
          </div>

          <div className="min-w-0">
            <h1 className="font-display text-h2 font-bold leading-tight text-text-primary">
              {greeting}
            </h1>
            {scoreLabel ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <span
                  className={cx(
                    "inline-flex items-center rounded-pill border px-2.5 py-0.5 text-caption font-semibold",
                    badgeTone
                  )}
                >
                  {t("hero.prep", { label: scoreLabel })}
                </span>
              </div>
            ) : null}
          </div>
        </div>

        {ctaHref ? (
          <Link
            href={ctaHref}
            className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-control bg-accent-primary px-5 text-body font-medium text-on-accent shadow-glow-primary transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {ctaLabel ?? t("dashboard.resume")}
          </Link>
        ) : null}
      </div>
    </section>
  );
}
