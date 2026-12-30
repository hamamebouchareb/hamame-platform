"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useTheme, type ThemeChoice } from "@/context/ThemeContext";
import { apiFetch } from "@/lib/api";
import { cx } from "@/lib/cx";
import { localeFor, type I18nKey } from "@/lib/i18n";
import { computeLandingAllPaidPacksFree } from "@/lib/pack-free-mode";
import { BrandLockup, ButtonLink, Card, Footer, LanguageToggle, LoadingSkeleton } from "@/components";
import { HeroMiniSimulator } from "@/components/landing/HeroMiniSimulator";
import { FacultyExplorer } from "@/components/landing/FacultyExplorer";
import { BentoShowcase } from "@/components/landing/BentoShowcase";
import { StudyPaceCalculator } from "@/components/landing/StudyPaceCalculator";
import { StickyMobileCta } from "@/components/landing/StickyMobileCta";

interface LandingSummaryPack {
  id: string;
  slug: string;
  name: string;
  category: "annales" | "externat" | "residanat";
  priceDzd: number;
  originalPriceDzd: number | null;
  isFree: boolean;
  durationDays: number;
  durationLabel: string;
  description: string;
}

interface LandingSummaryLimits {
  freeDailyAiCredits: number;
  paidDailyAiCredits: number;
  freeDailyQcmLimit: number | null;
  paidDailyQcmLimit: number | null;
}

interface LandingSummary {
  stats: {
    totalQuestions: number;
    totalQroc: number;
    externatQuestions: number;
    residanatQuestions: number;
    annalesQuestions: number;
    explainedPercent: number;
    totalModules: number;
    totalFaculties: number;
  };
  packs: LandingSummaryPack[];
  limits: LandingSummaryLimits;
  freeModeActive: boolean;
}

const FALLBACK_STATS: LandingSummary["stats"] = {
  totalQuestions: 289000,
  totalQroc: 10900,
  externatQuestions: 255000,
  residanatQuestions: 34000,
  annalesQuestions: 34000,
  explainedPercent: 99,
  totalModules: 89,
  totalFaculties: 11,
};

function roundFloorThousands(value: number): number {
  if (value >= 1000) return Math.floor(value / 1000) * 1000;
  return value;
}

const THEME_CYCLE: Record<
  ThemeChoice,
  { next: ThemeChoice; glyph: string; labelKey: "theme.light" | "theme.dark" | "theme.system" }
> = {
  light: { next: "dark", glyph: "☀", labelKey: "theme.light" },
  dark: { next: "system", glyph: "☾", labelKey: "theme.dark" },
  system: { next: "light", glyph: "◐", labelKey: "theme.system" },
};

const STEPS: { titleKey: I18nKey; bodyKey: I18nKey }[] = [
  { titleKey: "landing.how1Title", bodyKey: "landing.how1Body" },
  { titleKey: "landing.how2Title", bodyKey: "landing.how2Body" },
  { titleKey: "landing.how3Title", bodyKey: "landing.how3Body" },
];

const FAQS: { qKey: I18nKey; aKey: I18nKey; freeModeAKey?: I18nKey }[] = [
  { qKey: "landing.faq1Q", aKey: "landing.faq1A", freeModeAKey: "landing.faq1AFreeMode" },
  { qKey: "landing.faq2Q", aKey: "landing.faq2A" },
  { qKey: "landing.faq3Q", aKey: "landing.faq3A", freeModeAKey: "landing.faq3AFreeMode" },
  { qKey: "landing.faq4Q", aKey: "landing.faq4A" },
];

/**
 * Public marketing surface. Signed-in visitors are redirected to `/dashboard`.
 */
export default function Home() {
  const router = useRouter();
  const { user, isHydrated } = useAuth();
  const { lang, t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const currentTheme = THEME_CYCLE[theme];

  const [summary, setSummary] = useState<LandingSummary | null>(null);
  const [isLoadingSummary, setIsLoadingSummary] = useState(true);
  const heroCtaRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isHydrated && user) router.replace("/dashboard");
  }, [isHydrated, user, router]);

  useEffect(() => {
    let active = true;
    apiFetch<LandingSummary>("/public/landing-summary")
      .then((data) => {
        if (!active || !data || !data.stats || data.stats.totalQuestions <= 0) {
          return;
        }
        setSummary({
          stats: {
            totalQuestions: data.stats.totalQuestions,
            totalQroc: data.stats.totalQroc > 0 ? data.stats.totalQroc : FALLBACK_STATS.totalQroc,
            externatQuestions:
              data.stats.externatQuestions > 0
                ? data.stats.externatQuestions
                : FALLBACK_STATS.externatQuestions,
            residanatQuestions:
              data.stats.residanatQuestions > 0
                ? data.stats.residanatQuestions
                : FALLBACK_STATS.residanatQuestions,
            annalesQuestions:
              data.stats.annalesQuestions > 0
                ? data.stats.annalesQuestions
                : data.stats.residanatQuestions > 0
                  ? data.stats.residanatQuestions
                  : FALLBACK_STATS.annalesQuestions,
            explainedPercent:
              data.stats.explainedPercent > 0
                ? data.stats.explainedPercent
                : FALLBACK_STATS.explainedPercent,
            totalModules:
              data.stats.totalModules > 0 ? data.stats.totalModules : FALLBACK_STATS.totalModules,
            totalFaculties:
              data.stats.totalFaculties > 0
                ? data.stats.totalFaculties
                : FALLBACK_STATS.totalFaculties,
          },
          packs: Array.isArray(data.packs) ? data.packs : [],
          limits: data.limits,
          freeModeActive: Boolean(data.freeModeActive),
        });
      })
      .catch(() => {
        // Silent fallback when API is cold or unreachable — never flash stale prices or AI numbers
      })
      .finally(() => {
        if (active) setIsLoadingSummary(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const fmt = useMemo(() => new Intl.NumberFormat(localeFor(lang)), [lang]);

  const stats = summary?.stats ?? FALLBACK_STATS;
  const totalQuestionsDisplay = `${fmt.format(roundFloorThousands(stats.totalQuestions))}+`;
  const totalQrocDisplay = `${fmt.format(roundFloorThousands(stats.totalQroc))}+`;
  const externatDisplay = `${fmt.format(roundFloorThousands(stats.externatQuestions))}+`;
  const residanatDisplay = `${fmt.format(roundFloorThousands(stats.annalesQuestions || stats.residanatQuestions))}+`;
  const facultiesDisplay = fmt.format(stats.totalFaculties);
  const explainedDisplay =
    lang === "fr"
      ? `${fmt.format(stats.explainedPercent)} %`
      : `${fmt.format(stats.explainedPercent)}%`;

  const previewPacks = useMemo(() => (summary?.packs ?? []).slice(0, 4), [summary]);
  const paidCategoryPacks = useMemo(
    () => (summary?.packs ?? []).filter((p) => p.category !== "annales"),
    [summary]
  );
  const allPacksFree = computeLandingAllPaidPacksFree(summary?.packs, summary?.freeModeActive);
  const minPaidPriceDzd = useMemo(() => {
    const paid = paidCategoryPacks
      .filter((p) => !p.isFree && p.priceDzd > 0)
      .map((p) => p.priceDzd);
    return paid.length > 0 ? Math.min(...paid) : null;
  }, [paidCategoryPacks]);
  const showPricingSection = isLoadingSummary || previewPacks.length > 0 || summary !== null;

  return (
    <div className="flex min-h-dvh flex-col overflow-x-clip bg-background pb-16 md:pb-0">
      <a
        href="#landing-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-surface-2 focus:px-4 focus:py-2 focus:text-body focus:text-text-primary"
      >
        {t("landing.skipToContent")}
      </a>

      <header className="sticky top-0 z-20 border-b border-border bg-surface-1/90 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-2 px-3 py-2.5 sm:px-card-padding sm:py-3">
          <BrandLockup href="/" size={28} />

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <Link
              href="/offres"
              className="inline-flex min-h-touch-target items-center rounded-control px-2.5 text-meta font-medium text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("landing.offers")}
            </Link>
            <button
              type="button"
              onClick={() => setTheme(currentTheme.next)}
              aria-label={`${t("theme.label")} — ${t(currentTheme.labelKey)}`}
              title={`${t("theme.label")} — ${t(currentTheme.labelKey)}`}
              className="inline-flex min-h-touch-target min-w-touch-target items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              <span aria-hidden className="text-body leading-none">
                {currentTheme.glyph}
              </span>
            </button>
            <LanguageToggle />
            <nav aria-label={t("landing.navAria")} className="hidden items-center gap-2 sm:flex">
              <ButtonLink href="/login" variant="ghost" size="sm">
                {t("landing.signIn")}
              </ButtonLink>
              <ButtonLink href="/register" size="sm">
                {t("landing.signUp")}
              </ButtonLink>
            </nav>
          </div>
        </div>
      </header>

      <main id="landing-main" className="mx-auto w-full max-w-6xl flex-1 px-card-padding">
        {/* Hero — 2-column desktop, stacked mobile, subtle radial + clinical ECG accent */}
        <section className="relative py-8 md:py-14">
          <div
            aria-hidden
            className="pointer-events-none absolute -inset-x-6 -top-8 bottom-0 -z-10 overflow-hidden"
            style={{
              background:
                "radial-gradient(60% 55% at 22% 18%, color-mix(in srgb, var(--color-accent-primary) 16%, transparent), transparent 70%), radial-gradient(50% 50% at 82% 28%, color-mix(in srgb, var(--color-accent-secondary) 14%, transparent), transparent 70%)",
            }}
          >
            <svg
              viewBox="0 0 1200 180"
              preserveAspectRatio="none"
              className="absolute inset-x-0 top-12 h-36 w-full opacity-[0.11]"
            >
              <defs>
                <linearGradient id="hamame-ecg-grad" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="var(--color-accent-primary)" />
                  <stop offset="55%" stopColor="var(--color-accent-library)" />
                  <stop offset="100%" stopColor="var(--color-accent-secondary)" />
                </linearGradient>
              </defs>
              <path
                d="M0 105 H190 L215 90 L235 105 H280 L295 124 L318 32 L340 152 L360 88 Q386 72 414 105 H620 L645 90 L665 105 H710 L725 124 L748 32 L770 152 L790 88 Q816 72 844 105 H1030 L1052 94 L1072 105 H1200"
                fill="none"
                stroke="url(#hamame-ecg-grad)"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>

          <div className="grid items-start gap-8 lg:grid-cols-12 lg:items-center">
            {/* Left column */}
            <div className="flex flex-col items-start gap-5 text-left lg:col-span-7">
              <p className="rounded-pill border border-border bg-surface-1 px-4 py-1.5 text-meta font-medium text-accent-soft">
                {t("landing.badge")}
              </p>
              {allPacksFree ? (
                <p
                  data-landing-free-mode-note
                  className="rounded-pill border border-success/40 bg-success/10 px-3.5 py-1 text-caption font-semibold text-success"
                >
                  {t("landing.freeModeHeroNote")}
                </p>
              ) : null}
              <h1 className="font-display text-h1 font-bold leading-tight text-text-primary md:text-hero">
                {t("landing.heroTitle")}
              </h1>
              <p className="max-w-2xl text-body text-text-secondary">
                {t("landing.heroLeadDynamic", { count: totalQuestionsDisplay })}
              </p>

              <div ref={heroCtaRef} className="mt-1 flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
                <ButtonLink href="/register" size="lg" width="full-mobile">
                  {t("landing.ctaPrimary")}
                </ButtonLink>
                <ButtonLink href="/login" variant="outline" size="lg" width="full-mobile">
                  {t("landing.ctaSecondary")}
                </ButtonLink>
              </div>

              <p className="text-caption font-medium text-text-tertiary">
                {t("landing.trustLine")}
              </p>
            </div>

            {/* Right column — Interactive 3-Question Mini-Simulator + AskHamame AI Preview */}
            <div className="lg:col-span-5">
              <HeroMiniSimulator />
            </div>
          </div>

          {/* Live Proof Strip (4 crisp cards) */}
          <div className="mt-8 grid w-full grid-cols-2 gap-3 text-left lg:grid-cols-4">
            <Card className="flex flex-col gap-0.5 p-4">
              <p className="font-display text-body font-bold tabular-nums text-text-primary sm:text-h3">
                {t("landing.stat1ValueDynamic", { count: totalQuestionsDisplay })}
              </p>
              <p className="text-caption text-text-secondary">{t("landing.stat1Label")}</p>
            </Card>
            <Card className="flex flex-col gap-0.5 p-4">
              <p className="font-display text-body font-bold tabular-nums text-text-primary sm:text-h3">
                {t("landing.proofQrocValue", { count: totalQrocDisplay })}
              </p>
              <p className="text-caption text-text-secondary">{t("landing.proofQrocLabel")}</p>
            </Card>
            <Card className="flex flex-col gap-0.5 p-4">
              <p className="font-display text-body font-bold tabular-nums text-text-primary sm:text-h3">
                {t("landing.proofFacultiesValue", { count: facultiesDisplay })}
              </p>
              <p className="text-caption text-text-secondary">{t("landing.proofFacultiesLabel")}</p>
            </Card>
            <Card className="flex flex-col gap-0.5 p-4">
              <p className="font-display text-body font-bold tabular-nums text-text-primary sm:text-h3">
                {explainedDisplay}
              </p>
              <p className="text-caption text-text-secondary">{t("landing.proofExplainedLabel")}</p>
            </Card>
          </div>
        </section>

        {/* Interactive 11-Faculty Explorer */}
        <FacultyExplorer />

        {/* Externat vs. Résidanat Track Cards */}
        <section className="py-8 md:py-10" aria-labelledby="landing-tracks-heading">
          <h2 id="landing-tracks-heading" className="font-display text-h2 font-bold text-text-primary">
            {t("landing.tracksTitle")}
          </h2>
          <p className="mt-2 max-w-2xl text-body text-text-secondary">
            {t("landing.tracksLead")}
          </p>

          <div className="mt-section-gap grid gap-card-gap md:grid-cols-2">
            {/* Externat Card */}
            <Card className="flex flex-col justify-between gap-5 rounded-card-lg border-t-[3px] border-t-accent-qcm p-card-padding">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-pill border border-accent-qcm/40 bg-accent-qcm/15 px-3 py-1 text-caption font-semibold text-accent-soft">
                    {t("landing.externatBadge")}
                  </span>
                  <span className="rounded-pill bg-surface-2 px-3 py-1 text-caption font-semibold tabular-nums text-text-primary">
                    {t("landing.externatQcmBadge", { count: externatDisplay })}
                  </span>
                </div>
                <h3 className="mt-3 font-display text-h3 font-bold text-text-primary">
                  {t("landing.externatTitle")}
                </h3>
                <p className="mt-1.5 text-meta text-text-secondary">
                  {t("landing.externatBody")}
                </p>
                <ul className="mt-4 flex flex-col gap-2 text-meta text-text-secondary">
                  <li className="flex items-start gap-2">
                    <span aria-hidden className="text-accent-soft">✓</span>
                    <span>{t("landing.externatPoint1")}</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span aria-hidden className="text-accent-soft">✓</span>
                    <span>{t("landing.externatPoint2")}</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span aria-hidden className="text-accent-soft">✓</span>
                    <span>{t("landing.externatPoint3")}</span>
                  </li>
                </ul>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <ButtonLink href="/register" size="sm">
                  {t("landing.ctaPrimary")}
                </ButtonLink>
                <ButtonLink href="/offres" variant="outline" size="sm">
                  {t("landing.closingSecondary")}
                </ButtonLink>
              </div>
            </Card>

            {/* Résidanat Card */}
            <Card className="flex flex-col justify-between gap-5 rounded-card-lg border-t-[3px] border-t-accent-secondary p-card-padding">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-pill border border-accent-secondary/40 bg-accent-secondary/15 px-3 py-1 text-caption font-semibold text-accent-soft">
                    {t("landing.residanatBadge")}
                  </span>
                  <span className="rounded-pill bg-surface-2 px-3 py-1 text-caption font-semibold tabular-nums text-text-primary">
                    {t("landing.residanatQcmBadge", { count: residanatDisplay })}
                  </span>
                </div>
                <h3 className="mt-3 font-display text-h3 font-bold text-text-primary">
                  {t("landing.residanatTitle")}
                </h3>
                <p className="mt-1.5 text-meta text-text-secondary">
                  {t("landing.residanatBody")}
                </p>
                <ul className="mt-4 flex flex-col gap-2 text-meta text-text-secondary">
                  <li className="flex items-start gap-2">
                    <span aria-hidden className="text-accent-soft">✓</span>
                    <span>{t("landing.residanatPoint1")}</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span aria-hidden className="text-accent-soft">✓</span>
                    <span>{t("landing.residanatPoint2")}</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span aria-hidden className="text-accent-soft">✓</span>
                    <span>{t("landing.residanatPoint3")}</span>
                  </li>
                </ul>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <ButtonLink href="/register" size="sm">
                  {t("landing.ctaPrimary")}
                </ButtonLink>
                <ButtonLink href="/offres" variant="outline" size="sm">
                  {t("landing.closingSecondary")}
                </ButtonLink>
              </div>
            </Card>
          </div>
        </section>

        {/* Interactive Bento Product Showcase */}
        <BentoShowcase />

        {/* Interactive Study Pace Simulator */}
        <StudyPaceCalculator />

        {/* Live Pricing / Gratuit vs. Premium + Pack Preview Section */}
        {showPricingSection ? (
          <section className="py-8 md:py-10" aria-labelledby="landing-packs-heading">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 id="landing-packs-heading" className="font-display text-h2 font-bold text-text-primary">
                    {t("landing.packsTitle")}
                  </h2>
                  {isLoadingSummary ? (
                    <LoadingSkeleton
                      className="h-6 w-32 rounded-pill"
                      ariaLabel={t("common.loading")}
                    />
                  ) : allPacksFree ? (
                    <span className="inline-flex rounded-pill border border-success/40 bg-success/15 px-3 py-1 text-caption font-bold text-success">
                      {t("landing.freeModeBadge")}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1.5 max-w-2xl text-body text-text-secondary">
                  {allPacksFree ? t("landing.freeModeLead") : t("landing.packsLead")}
                </p>
              </div>
              <ButtonLink href="/offres" variant="outline" size="sm">
                {t("landing.packsViewAll")} →
              </ButtonLink>
            </div>

            {/* Live Gratuit vs. Premium comparison synced from /admin/limits */}
            <div className="mt-6 grid gap-card-gap md:grid-cols-2">
              <Card className="flex flex-col justify-between gap-4 rounded-card-lg border-t-[3px] border-t-success p-card-padding">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-h3 font-bold text-text-primary">
                      {t("landing.tierFreeTitle")}
                    </h3>
                    <span className="font-display text-h3 font-bold tabular-nums text-success">0 DA</span>
                  </div>
                  <ul className="mt-4 flex flex-col gap-2 text-meta text-text-secondary">
                    <li className="flex items-start gap-2">
                      <span aria-hidden className="text-success">✓</span>
                      <span className="font-medium text-text-primary">
                        {summary?.limits.freeDailyQcmLimit != null && summary.limits.freeDailyQcmLimit > 0
                          ? t("landing.tierQcmLimit", {
                              count: fmt.format(summary.limits.freeDailyQcmLimit),
                            })
                          : t("landing.tierQcmUnlimited")}
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span aria-hidden className="text-success">✓</span>
                      {isLoadingSummary ? (
                        <LoadingSkeleton
                          className="mt-0.5 h-4 w-52"
                          ariaLabel={t("common.loading")}
                        />
                      ) : summary ? (
                        <span className="font-medium text-text-primary">
                          {t("landing.tierAiLimit", {
                            count: fmt.format(summary.limits.freeDailyAiCredits),
                          })}
                        </span>
                      ) : null}
                    </li>
                    <li className="flex items-start gap-2">
                      <span aria-hidden className="text-success">✓</span>
                      <span>{t("landing.tierFreeFeature1")}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span aria-hidden className="text-success">✓</span>
                      <span>{t("landing.tierFreeFeature2")}</span>
                    </li>
                  </ul>
                </div>
                <ButtonLink href="/register" variant="outline" size="sm" width="full">
                  {t("landing.packCtaFree")}
                </ButtonLink>
              </Card>

              <Card className="flex flex-col justify-between gap-4 rounded-card-lg border-t-[3px] border-t-accent-primary p-card-padding">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-h3 font-bold text-text-primary">
                      {t("landing.tierPremiumTitle")}
                    </h3>
                    {isLoadingSummary ? (
                      <LoadingSkeleton
                        className="h-7 w-28 rounded-pill"
                        ariaLabel={t("common.loading")}
                      />
                    ) : allPacksFree ? (
                      <span className="inline-flex rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-bold text-success">
                        {t("landing.freeModeBadge")}
                      </span>
                    ) : minPaidPriceDzd !== null ? (
                      <span className="font-display text-h3 font-bold tabular-nums text-accent-primary">
                        {t("landing.tierFromPrice", { price: fmt.format(minPaidPriceDzd) })}
                      </span>
                    ) : null}
                  </div>
                  <ul className="mt-4 flex flex-col gap-2 text-meta text-text-secondary">
                    <li className="flex items-start gap-2">
                      <span aria-hidden className="text-accent-primary">✓</span>
                      <span className="font-medium text-text-primary">
                        {summary?.limits.paidDailyQcmLimit != null && summary.limits.paidDailyQcmLimit > 0
                          ? t("landing.tierQcmLimit", {
                              count: fmt.format(summary.limits.paidDailyQcmLimit),
                            })
                          : t("landing.tierQcmUnlimited")}
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span aria-hidden className="text-accent-primary">✓</span>
                      {isLoadingSummary ? (
                        <LoadingSkeleton
                          className="mt-0.5 h-4 w-52"
                          ariaLabel={t("common.loading")}
                        />
                      ) : summary ? (
                        <span className="font-medium text-text-primary">
                          {t("landing.tierAiLimit", {
                            count: fmt.format(summary.limits.paidDailyAiCredits),
                          })}
                        </span>
                      ) : null}
                    </li>
                    <li className="flex items-start gap-2">
                      <span aria-hidden className="text-accent-primary">✓</span>
                      <span>{t("landing.tierPremiumFeature1")}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span aria-hidden className="text-accent-primary">✓</span>
                      <span>{t("landing.tierPremiumFeature2")}</span>
                    </li>
                  </ul>
                </div>
                <ButtonLink href={allPacksFree ? "/register" : "/offres"} size="sm" width="full">
                  {allPacksFree ? t("landing.packCtaClaimFree") : t("landing.packsViewAll")}
                </ButtonLink>
              </Card>
            </div>

            {/* Live Pack Cards synced from /admin/packs */}
            {isLoadingSummary ? (
              <div
                className="mt-section-gap grid gap-card-gap sm:grid-cols-2 lg:grid-cols-4"
                aria-busy="true"
              >
                {[0, 1, 2, 3].map((idx) => (
                  <Card
                    key={idx}
                    className="flex flex-col justify-between gap-4 rounded-card-lg border-t-[3px] border-t-border p-card-padding"
                  >
                    <div className="flex flex-col gap-3">
                      <LoadingSkeleton className="h-5 w-24 rounded-pill" ariaLabel={t("common.loading")} />
                      <LoadingSkeleton className="h-6 w-3/4" ariaLabel={t("common.loading")} />
                      <LoadingSkeleton className="h-7 w-1/2" ariaLabel={t("common.loading")} />
                    </div>
                    <LoadingSkeleton className="h-10 w-full rounded-pill" ariaLabel={t("common.loading")} />
                  </Card>
                ))}
              </div>
            ) : previewPacks.length > 0 ? (
              <div className="mt-section-gap grid gap-card-gap sm:grid-cols-2 lg:grid-cols-4">
                {previewPacks.map((pack) => {
                  const isAlwaysFree = pack.category === "annales";
                  const isTempFree =
                    !isAlwaysFree && (allPacksFree || pack.isFree || pack.priceDzd === 0);
                  const isFree = isAlwaysFree || isTempFree;
                  return (
                    <Card
                      key={pack.id}
                      className={cx(
                        "flex min-w-0 flex-col justify-between gap-4 rounded-card-lg border-t-[3px] p-card-padding",
                        isFree ? "border-t-success" : "border-t-accent-primary"
                      )}
                    >
                      <div className="min-w-0">
                        <span
                          className={cx(
                            "inline-flex rounded-pill border px-2.5 py-0.5 text-caption font-semibold",
                            isFree
                              ? "border-success/40 bg-success/15 text-success"
                              : "border-accent-secondary/40 bg-accent-secondary/15 text-accent-soft"
                          )}
                        >
                          {isAlwaysFree
                            ? t("packs.alwaysFreeBadge")
                            : isTempFree
                              ? t("packs.freeDiscountBadge")
                              : t("offers.premium")}
                        </span>
                        <h3 className="mt-3 font-display text-h4 font-bold text-text-primary">
                          {pack.slug === "residanat-national" ||
                          /^pack\s+r[ée]sidanat\s+national$/i.test(pack.name.trim())
                            ? t("packs.residanatNational")
                            : pack.name}
                        </h3>
                        {pack.description ? (
                          <p className="mt-1.5 line-clamp-2 text-meta text-text-secondary">
                            {pack.description}
                          </p>
                        ) : null}
                        <div className="mt-3 rounded-xl border border-border bg-surface-2/60 px-3 py-2">
                          {isAlwaysFree ? (
                            <p className="font-display text-h3 font-bold text-success">
                              {t("offers.free")}
                            </p>
                          ) : isTempFree ? (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              {pack.originalPriceDzd && pack.originalPriceDzd > 0 ? (
                                <span className="text-meta tabular-nums text-text-tertiary line-through">
                                  {fmt.format(pack.originalPriceDzd)} DA
                                </span>
                              ) : null}
                              <span className="font-display text-h3 font-bold tabular-nums text-success">
                                0 DA
                              </span>
                              <span className="rounded-pill bg-success/15 px-2 py-0.5 text-caption font-semibold text-success">
                                {t("packs.freeOfferTag")}
                              </span>
                            </div>
                          ) : (
                            <p className="font-display text-h3 font-bold tabular-nums text-text-primary">
                              {pack.originalPriceDzd && pack.originalPriceDzd > pack.priceDzd ? (
                                <span className="mr-2 text-meta font-normal text-text-tertiary line-through">
                                  {fmt.format(pack.originalPriceDzd)} DA
                                </span>
                              ) : null}
                              {fmt.format(pack.priceDzd)} DA{" "}
                              <span className="font-sans text-caption font-normal text-text-secondary">
                                / {t("landing.packDurationDays", { days: fmt.format(pack.durationDays) })}
                              </span>
                            </p>
                          )}
                        </div>
                      </div>
                      <ButtonLink
                        href={isFree ? "/register" : "/offres"}
                        variant={isFree ? "primary" : "outline"}
                        size="sm"
                        width="full"
                      >
                        {isTempFree
                          ? t("landing.packCtaClaimFree")
                          : isAlwaysFree
                            ? t("landing.packCtaFree")
                            : t("landing.packCtaPremium")}
                      </ButtonLink>
                    </Card>
                  );
                })}
              </div>
            ) : null}

            {!isLoadingSummary && !allPacksFree && previewPacks.length > 0 ? (
              <p className="mt-4 text-center text-caption font-medium text-text-tertiary">
                {t("landing.packsTrustBar")}
              </p>
            ) : null}
          </section>
        ) : null}

        {/* How It Works */}
        <section className="py-8 md:py-10">
          <h2 className="font-display text-h2 font-bold text-text-primary">{t("landing.howTitle")}</h2>
          <div className="mt-5 grid gap-card-gap md:grid-cols-3">
            {STEPS.map((step) => (
              <Card key={step.titleKey} className="flex flex-col gap-2">
                <h3 className="font-display text-h4 font-semibold text-text-primary">
                  {t(step.titleKey)}
                </h3>
                <p className="text-meta text-text-secondary">{t(step.bodyKey)}</p>
              </Card>
            ))}
          </div>
        </section>

        {/* FAQ */}
        <section className="py-8 md:py-10">
          <h2 className="font-display text-h2 font-bold text-text-primary">{t("landing.faqTitle")}</h2>
          <div className="mt-5 flex flex-col gap-3">
            {FAQS.map((faq) => (
              <details
                key={faq.qKey}
                className="group rounded-card border border-border bg-surface-1 p-4 shadow-card"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-display text-body font-semibold text-text-primary">
                  <span>{t(faq.qKey)}</span>
                  <span aria-hidden className="text-text-tertiary transition-transform group-open:rotate-45">
                    +
                  </span>
                </summary>
                <p className="mt-2.5 text-meta text-text-secondary">
                  {t(allPacksFree && faq.freeModeAKey ? faq.freeModeAKey : faq.aKey)}
                </p>
              </details>
            ))}
          </div>
        </section>

        {/* Closing CTA */}
        <section className="my-8 flex flex-col items-center gap-4 rounded-card-lg border border-border bg-surface-2 px-card-padding py-10 text-center shadow-card md:my-12">
          <h2 className="font-display text-h2 font-bold text-text-primary">{t("landing.closingTitle")}</h2>
          <p className="max-w-xl text-body text-text-secondary">{t("landing.closingLead")}</p>
          <div className="mt-1 flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:justify-center">
            <ButtonLink href="/register" size="lg" width="full-mobile">
              {t("landing.ctaPrimary")}
            </ButtonLink>
            <ButtonLink href="/offres" variant="outline" size="lg" width="full-mobile">
              {t("landing.closingSecondary")}
            </ButtonLink>
          </div>
        </section>
      </main>

      <Footer />
      <StickyMobileCta sentinelRef={heroCtaRef} />
    </div>
  );
}
