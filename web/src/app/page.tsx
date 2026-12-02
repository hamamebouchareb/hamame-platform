"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useTheme, type ThemeChoice } from "@/context/ThemeContext";
import { BrandLockup, ButtonLink, Card, FeatureCard, Footer, LanguageToggle } from "@/components";
import type { AccentTone } from "@/components/FeatureCard";
import type { I18nKey } from "@/lib/i18n";

/** Thin stroke icons, inline so the landing page adds no icon dependency. */
function Icon({ path }: { path: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

const THEME_CYCLE: Record<ThemeChoice, { next: ThemeChoice; glyph: string; labelKey: "theme.light" | "theme.dark" | "theme.system" }> = {
  light: { next: "dark", glyph: "☀", labelKey: "theme.light" },
  dark: { next: "system", glyph: "☾", labelKey: "theme.dark" },
  system: { next: "light", glyph: "◐", labelKey: "theme.system" },
};

const FEATURES: { titleKey: I18nKey; bodyKey: I18nKey; tone: AccentTone; path: string }[] = [
  // 1. Banque de QCM & Annales
  { titleKey: "landing.f1Title", bodyKey: "landing.f1Body", tone: "qcm", path: "M9 11l3 3L22 4M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" },
  // 2. Assistant IA & Explications instantanées
  { titleKey: "landing.f2Title", bodyKey: "landing.f2Body", tone: "primary", path: "M12 3l1.9 4.5L18.5 9l-4.6 1.5L12 15l-1.9-4.5L5.5 9l4.6-1.5L12 3zm6 12l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9L18 15z" },
  // 3. Révision espacée & Flashcards
  { titleKey: "landing.f3Title", bodyKey: "landing.f3Body", tone: "revision", path: "M21 12a9 9 0 01-9 9 9 9 0 01-8.5-6M3 12a9 9 0 019-9 9 9 0 018.5 6M3 5v5h5m13 9v-5h-5" },
  // 4. Examens blancs & Simulations chronométrées
  { titleKey: "landing.f4Title", bodyKey: "landing.f4Body", tone: "library", path: "M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z" },
  // 5. Notes personnelles synchronisées
  { titleKey: "landing.f5Title", bodyKey: "landing.f5Body", tone: "suivi", path: "M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" },
  // 6. Groupes d'étude, Classement & Points gratuits
  { titleKey: "landing.f6Title", bodyKey: "landing.f6Body", tone: "secondary", path: "M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2m8-10a4 4 0 100-8 4 4 0 000 8zm14 10v-2a4 4 0 00-3-3.87m-4-12a4 4 0 010 7.75" },
];

const STATS: { valueKey: I18nKey; labelKey: I18nKey }[] = [
  { valueKey: "landing.stat1Value", labelKey: "landing.stat1Label" },
  { valueKey: "landing.stat2Value", labelKey: "landing.stat2Label" },
  { valueKey: "landing.stat3Value", labelKey: "landing.stat3Label" },
  { valueKey: "landing.stat4Value", labelKey: "landing.stat4Label" },
];

const STEPS: { titleKey: I18nKey; bodyKey: I18nKey }[] = [
  { titleKey: "landing.how1Title", bodyKey: "landing.how1Body" },
  { titleKey: "landing.how2Title", bodyKey: "landing.how2Body" },
  { titleKey: "landing.how3Title", bodyKey: "landing.how3Body" },
];

const FAQS: { qKey: I18nKey; aKey: I18nKey }[] = [
  { qKey: "landing.faq1Q", aKey: "landing.faq1A" },
  { qKey: "landing.faq2Q", aKey: "landing.faq2A" },
  { qKey: "landing.faq3Q", aKey: "landing.faq3A" },
  { qKey: "landing.faq4Q", aKey: "landing.faq4A" },
];

/**
 * Public marketing surface. Signed-in visitors are redirected to `/dashboard`.
 */
export default function Home() {
  const router = useRouter();
  const { user, isHydrated } = useAuth();
  const { t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const currentTheme = THEME_CYCLE[theme];

  useEffect(() => {
    if (isHydrated && user) router.replace("/dashboard");
  }, [isHydrated, user, router]);

  return (
    <>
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
        {/* Hero */}
        <section className="flex flex-col items-center gap-5 py-10 text-center md:py-16">
          <p className="rounded-pill border border-border bg-surface-1 px-4 py-1.5 text-meta font-medium text-accent-soft">
            {t("landing.badge")}
          </p>
          <h1 className="max-w-3xl font-display text-h1 font-bold leading-tight text-text-primary md:text-hero">
            {t("landing.heroTitle")}
          </h1>
          <p className="max-w-2xl text-body text-text-secondary">{t("landing.heroLead")}</p>
          <div className="mt-2 flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:justify-center">
            <ButtonLink href="/register" size="lg" width="full-mobile">
              {t("landing.ctaPrimary")}
            </ButtonLink>
            <ButtonLink href="/login" variant="outline" size="lg" width="full-mobile">
              {t("landing.ctaSecondary")}
            </ButtonLink>
          </div>

          {/* Live Proof Strip */}
          <div className="mt-6 grid w-full grid-cols-2 gap-3 text-left lg:grid-cols-4">
            {STATS.map((stat) => (
              <Card key={stat.valueKey} className="flex flex-col gap-0.5 p-4">
                <p className="font-display text-body font-bold text-text-primary sm:text-h3">
                  {t(stat.valueKey)}
                </p>
                <p className="text-caption text-text-secondary">{t(stat.labelKey)}</p>
              </Card>
            ))}
          </div>
        </section>

        {/* Feature Grid */}
        <section className="py-8 md:py-12">
          <h2 className="font-display text-h2 font-bold text-text-primary">{t("landing.featuresTitle")}</h2>
          <p className="mt-2 max-w-2xl text-body text-text-secondary">{t("landing.featuresLead")}</p>

          <div className="mt-section-gap grid gap-card-gap sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((feature) => (
              <FeatureCard
                key={feature.titleKey}
                icon={<Icon path={feature.path} />}
                title={t(feature.titleKey)}
                description={t(feature.bodyKey)}
                tone={feature.tone}
              />
            ))}
          </div>
        </section>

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
                <p className="mt-2.5 text-meta text-text-secondary">{t(faq.aKey)}</p>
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
    </>
  );
}
