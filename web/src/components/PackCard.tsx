"use client";

import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type I18nKey } from "@/lib/i18n";
import { buildLoginRedirectUrl } from "@/lib/safe-next";
import { accentVar, type AccentTone } from "@/components/FeatureCard";
import { Icon } from "@/components/Icon";
import { cx } from "@/lib/cx";
import { trackBeginCheckout } from "@/lib/analytics";
import type { PackSummary } from "@/lib/types";

const EXTERNAT_TITLE_KEYS: Record<number, I18nKey> = {
  1: "packs.externatYear1",
  2: "packs.externatYear2",
  3: "packs.externatYear3",
  4: "packs.externatYear4",
  5: "packs.externatYear5",
  6: "packs.externatYear6",
};

function cxBadge(tone: AccentTone): string {
  return cx(
    "shrink-0 rounded-pill border px-2.5 py-0.5 text-caption font-medium",
    tone === "secondary"
      ? "border-accent-secondary/40 bg-accent-secondary/15 text-accent-soft"
      : "border-accent-qcm/40 bg-accent-qcm/15 text-accent-soft"
  );
}

export interface PackCardProps {
  pack: PackSummary;
  selectedFacultySlug: string | null;
  isUserMatch?: boolean;
  matchBadgeLabel?: string;
  onResetToNational?: () => void;
  showProgress?: boolean;
}

export function PackCard({
  pack,
  selectedFacultySlug,
  isUserMatch = false,
  matchBadgeLabel,
  onResetToNational,
  showProgress = true,
}: PackCardProps) {
  const { user, isHydrated } = useAuth();
  const { lang, t } = useLanguage();
  const isAuthed = isHydrated && Boolean(user);
  const tone: AccentTone = pack.kind === "residanat" ? "secondary" : "qcm";
  const title =
    pack.kind === "annales"
      ? pack.shortFacultyName
        ? t("packs.annalesFaculty", { faculty: pack.shortFacultyName })
        : t("packs.annalesNational")
      : pack.kind === "externat" && pack.yearNumber && EXTERNAT_TITLE_KEYS[pack.yearNumber]
        ? t(EXTERNAT_TITLE_KEYS[pack.yearNumber])
        : t("packs.residanatFaculty", {
            faculty: pack.shortFacultyName ?? pack.facultyName ?? "",
          });

  const facultyQuery =
    pack.kind === "externat" && selectedFacultySlug
      ? `?faculty=${encodeURIComponent(selectedFacultySlug)}`
      : "";
  const studyHref = `/qcm?pack=${encodeURIComponent(pack.packKey)}${
    pack.kind === "externat" && selectedFacultySlug
      ? `&faculty=${encodeURIComponent(selectedFacultySlug)}`
      : ""
  }`;
  const buyHref = `/qcm/packs/${encodeURIComponent(pack.packKey)}/acheter${facultyQuery}`;
  const effectiveStudyHref = isAuthed ? studyHref : buildLoginRedirectUrl(studyHref);
  const effectiveBuyHref = isAuthed ? buyHref : buildLoginRedirectUrl(buyHref);

  const isAlwaysFree = pack.kind === "annales";
  const isPartialFree = !isAlwaysFree && Boolean(pack.isPartialFree);
  const isFree =
    isAlwaysFree ||
    (!isPartialFree &&
      (pack.access === "free" || pack.accessMode === "free" || pack.isFree));
  const isFullFree = isFree;
  const isUnlocked = isFree || pack.access === "unlocked";
  const pct =
    pack.totalQuestions > 0
      ? Math.min(100, Math.round((pack.progress.resolved / pack.totalQuestions) * 100))
      : 0;
  const hasStarted = pack.progress.resolved > 0;
  const isEmpty = pack.totalQuestions === 0;

  const fmt = (n: number) => new Intl.NumberFormat(localeFor(lang)).format(n);
  const startingPriceDzd = pack.pricing?.startingPriceDzd ?? (pack.kind === "residanat" ? 700 : 500);
  const isTotalDiscount = Boolean(!isAlwaysFree && !isPartialFree && (pack.pricing?.isTotalDiscount || isFree));

  if (isEmpty) {
    return (
      <div className="flex min-w-0 flex-col justify-between gap-3 rounded-card-lg border border-border bg-surface-1/60 p-card-padding opacity-80">
        <div>
          <span className="rounded-pill bg-surface-2 px-2.5 py-0.5 text-caption font-semibold tabular-nums text-text-tertiary">
            {t("packs.totalQcm", { count: "0" })}
          </span>
          <h3 className="mt-3 truncate font-display text-h3 font-semibold text-text-secondary">
            {title}
          </h3>
          <p className="mt-1.5 text-meta text-text-tertiary">{t("packs.emptyForFaculty")}</p>
        </div>
        {onResetToNational ? (
          <button
            type="button"
            onClick={onResetToNational}
            className="inline-flex min-h-touch-target w-fit items-center gap-1.5 rounded-pill border border-border bg-surface-2 px-4 text-meta font-semibold text-accent-soft transition hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("packs.viewNationalLink")}
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <article
      data-pack-card={pack.packKey}
      className={cx(
        "flex min-w-0 flex-col justify-between gap-4 rounded-card-lg border bg-surface-1 p-card-padding shadow-card transition hover:border-border-strong",
        isFree
          ? "border-success/50"
          : isUserMatch
            ? "border-accent-qcm/60"
            : "border-border"
      )}
      style={{
        borderTop: `3px solid ${isFree ? "var(--color-success)" : accentVar(tone)}`,
      }}
    >
      <div className="min-w-0">
        {/* Top badges */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="rounded-pill bg-surface-2 px-2.5 py-0.5 text-caption font-semibold tabular-nums text-text-primary">
            {t("packs.totalQcm", { count: fmt(pack.totalQuestions) })}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {isAlwaysFree ? (
              <span
                data-always-free-badge
                className="shrink-0 rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-semibold text-success"
              >
                {t("packs.alwaysFreeBadge")}
              </span>
            ) : isPartialFree ? (
              <span
                data-partial-free-badge
                className="shrink-0 rounded-pill border border-warning/40 bg-warning/15 px-2.5 py-0.5 text-caption font-semibold text-warning"
              >
                {t("packs.partialFreeBadge", {
                  free: pack.freeFacultyCount ?? 0,
                  total: pack.totalFacultyCount ?? 0,
                })}
              </span>
            ) : isFullFree ? (
              <span
                data-free-discount-badge
                className="shrink-0 rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-semibold text-success"
              >
                {t("packs.freeDiscountBadge")}
              </span>
            ) : pack.access === "unlocked" ? (
              <span className="shrink-0 rounded-pill border border-accent-primary/40 bg-accent-primary/15 px-2.5 py-0.5 text-caption font-semibold text-accent-soft">
                {t("packs.accessUnlockedBadge")}
              </span>
            ) : (
              <>
                {pack.unlockedFacultyName ? (
                  <span className="shrink-0 rounded-pill border border-accent-primary/30 bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-accent-soft">
                    {t("packs.accessUnlockedFacultyBadge", { faculty: pack.unlockedFacultyName })}
                  </span>
                ) : null}
              </>
            )}
            {!isFree && isUserMatch ? (
              <span className={cxBadge(tone)}>{matchBadgeLabel ?? t("packs.forYourYearBadge")}</span>
            ) : null}
          </div>
        </div>

        {/* Title */}
        <h3 className="mt-3 truncate font-display text-h3 font-semibold text-text-primary">
          {title}
        </h3>

        {/* Module & year metadata */}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-meta text-text-secondary">
          <span>
            {t(pack.kind === "residanat" ? "packs.specialtiesCount" : "packs.modulesCount", {
              count: pack.moduleCount,
            })}
          </span>
          {pack.minExamYear && pack.maxExamYear ? (
            <>
              <span aria-hidden>·</span>
              <span className="tabular-nums">
                {pack.minExamYear === pack.maxExamYear
                  ? t("packs.yearsSingle", { year: pack.minExamYear })
                  : t("packs.yearsRange", { min: pack.minExamYear, max: pack.maxExamYear })}
              </span>
            </>
          ) : null}
        </div>

        {/* Active subscription status pill (unlocked) OR price block in DA (locked / free) */}
        {pack.access === "unlocked" && !isFree ? (
          <div
            data-pack-active-access
            className="mt-3 flex flex-wrap items-center gap-2 rounded-control border border-success/35 bg-success/10 px-3 py-2"
          >
            <span className="inline-flex items-center gap-1.5 text-meta font-semibold text-success">
              <Icon name="check" size={15} className="shrink-0" />
              <span>{t("packs.activeAccess")}</span>
            </span>
            <span aria-hidden className="text-text-tertiary">·</span>
            <span className="text-caption text-text-secondary">
              {t("packs.includedInPlan")}
            </span>
          </div>
        ) : (
          <div
            data-pack-price-block
            className="mt-3 rounded-control border border-border bg-surface-2/70 px-3 py-2"
          >
            {isAlwaysFree ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display text-h3 font-bold text-success">{t("offers.free")}</span>
                <span className="rounded-pill bg-success/15 px-2 py-0.5 text-caption font-semibold text-success">
                  {t("packs.alwaysFreeBadge")}
                </span>
              </div>
            ) : isTotalDiscount ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-meta text-text-tertiary line-through tabular-nums">
                  {fmt(startingPriceDzd)} DA
                </span>
                <span className="font-display text-h3 font-bold text-success tabular-nums">0 DA</span>
                <span className="rounded-pill bg-success/15 px-2 py-0.5 text-caption font-semibold text-success">
                  {t("packs.freeOfferTag")}
                </span>
              </div>
            ) : (
              <p className="text-meta font-semibold text-text-primary tabular-nums">
                {t("packs.fromPricePerMonth", { price: fmt(startingPriceDzd) })}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="min-w-0">
        {showProgress ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-text-secondary tabular-nums">
              <span>
                {t("packs.progressSolved", {
                  resolved: fmt(pack.progress.resolved),
                  total: fmt(pack.totalQuestions),
                })}
              </span>
              <span>
                {pack.progress.accuracy !== null
                  ? t("packs.progressAccuracy", { pct: pack.progress.accuracy })
                  : hasStarted
                    ? t("packs.progressNoAccuracy")
                    : `${pct} %`}
              </span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-pill bg-surface-3" aria-hidden>
              <div
                className={cx(
                  "h-full rounded-pill transition-all duration-300",
                  isFree
                    ? "bg-success"
                    : tone === "secondary"
                      ? "bg-accent-secondary"
                      : "bg-accent-qcm"
                )}
                style={{ width: `${pct}%` }}
              />
            </div>
          </>
        ) : null}

        {/* Primary CTA: unlocked -> Accéder au pack; locked -> Acheter + Voir le contenu */}
        <div className="mt-3.5">
          {isUnlocked ? (
            <Link
              href={effectiveStudyHref}
              data-pack-access-btn
              className={cx(
                "inline-flex min-h-touch-target w-full items-center justify-center gap-1 rounded-pill px-4 text-meta font-semibold text-on-accent transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                isFree ? "bg-success" : tone === "secondary" ? "bg-accent-secondary" : "bg-accent-qcm"
              )}
            >
              {!isAlwaysFree && isTotalDiscount && !hasStarted
                ? t("packs.activateFreeCta")
                : `${t("packs.accessPack")} →`}
            </Link>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Link
                href={effectiveBuyHref}
                data-pack-buy-btn
                onClick={() =>
                  trackBeginCheckout({
                    packId: pack.packKey,
                    packName: title,
                    value: startingPriceDzd,
                    currency: "DZD",
                  })
                }
                className="inline-flex min-h-touch-target min-w-0 items-center justify-center gap-1.5 rounded-pill bg-accent-primary px-3.5 text-center text-meta font-semibold text-on-accent transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                <span className="truncate">{t("packs.buyPack")}</span>
              </Link>
              <Link
                href={effectiveStudyHref}
                data-pack-preview-btn
                className="inline-flex min-h-touch-target min-w-0 items-center justify-center gap-1.5 rounded-pill border border-border bg-surface-2 px-3.5 text-center text-meta font-semibold text-text-primary transition hover:border-border-strong hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                <svg
                  viewBox="0 0 24 24"
                  width={15}
                  height={15}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                  focusable="false"
                  className="shrink-0 text-text-secondary"
                >
                  <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
                <span className="truncate">{t("packs.previewContent")}</span>
              </Link>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
