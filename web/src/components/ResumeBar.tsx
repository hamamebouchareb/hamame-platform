"use client";

import Link from "next/link";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";

export interface ResumeBarProps {
  title: string;
  subtitle?: string;
  /** Optional short context pill (e.g. "3 révisions à faire"). */
  meta?: string;
  metaLoading?: boolean;
  /** Primary call-to-action label. Defaults to the "resume studying" string. */
  primaryLabel?: string;
  primaryHref: string;
  onDismiss?: () => void;
  dismissLabel?: string;
  className?: string;
}

/**
 * Top-of-dashboard resume bar: tells the student what to pick back up and offers a
 * single primary action. Rendered before any other section so the resume action never
 * competes with the KPI row or the secondary column.
 */
export function ResumeBar({
  title,
  subtitle,
  meta,
  metaLoading,
  primaryLabel,
  primaryHref,
  onDismiss,
  dismissLabel,
  className,
}: ResumeBarProps) {
  const { t } = useLanguage();
  const resolvedLabel = primaryLabel ?? t("dashboard.resume");
  return (
    <section
      aria-label={resolvedLabel}
      className={cx(
        "flex flex-col gap-4 rounded-card-lg border border-border bg-surface-1 p-card-padding shadow-card sm:flex-row sm:items-center sm:justify-between",
        className
      )}
    >
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 font-display text-h3 font-semibold text-text-primary">
          {title}
          {meta ? (
            <span className="rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-secondary">
              {meta}
            </span>
          ) : null}
          {metaLoading ? <LoadingSkeleton className="h-5 w-24 rounded-pill" ariaLabel={t("resume.loading")} /> : null}
        </p>
        {subtitle ? <p className="mt-1 text-meta text-text-secondary">{subtitle}</p> : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Link
          href={primaryHref}
          className="inline-flex min-h-touch-target min-w-0 flex-1 items-center justify-center rounded-control bg-accent-primary px-5 text-body font-semibold text-on-accent shadow-glow-primary transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:flex-initial sm:px-6"
        >
          {resolvedLabel}
        </Link>
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            data-testid="resume-dismiss"
            aria-label={dismissLabel ?? t("banner.dismiss")}
            className="inline-flex min-h-touch-target min-w-touch-target shrink-0 items-center justify-center rounded-control border border-border bg-surface-2 px-2 text-body text-text-secondary transition hover:bg-surface-3 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            ×
          </button>
        ) : null}
      </div>
    </section>
  );
}
