"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useTheme, type ThemeChoice } from "@/context/ThemeContext";
import { apiFetch } from "@/lib/api";
import { cx } from "@/lib/cx";
import { localeFor, type I18nKey } from "@/lib/i18n";
import { BrandLockup, ButtonLink, Card, FeatureCard, Footer, LanguageToggle } from "@/components";
import type { AccentTone } from "@/components/FeatureCard";

interface PublicStatsPack {
  id: string;
  slug: string;
  title: string;
  accessMode: "free" | "premium";
  priceDzd: number;
  durationDays: number;
}

interface PublicStats {
  totalQuestions: number;
  externatQuestions: number;
  residanatQuestions: number;
  annalesQuestions?: number;
  explainedPercent: number;
  totalModules: number;
  totalFaculties: number;
  packs: PublicStatsPack[];
}

const FALLBACK_STATS: PublicStats = {
  totalQuestions: 113000,
  externatQuestions: 86000,
  residanatQuestions: 26000,
  annalesQuestions: 26000,
  explainedPercent: 99,
  totalModules: 89,
  totalFaculties: 10,
  packs: [
    {
      id: "annales-national",
      slug: "annales-national",
      title: "Pack Annales Officielles",
      accessMode: "free",
      priceDzd: 0,
      durationDays: 30,
    },
    {
      id: "externat-y1",
      slug: "externat-y1",
      title: "Externat — 1re année",
      accessMode: "premium",
      priceDzd: 500,
      durationDays: 30,
    },
    {
      id: "externat-y4",
      slug: "externat-y4",
      title: "Externat — 4e année",
      accessMode: "premium",
      priceDzd: 500,
      durationDays: 30,
    },
    {
      id: "residanat-fac-alger",
      slug: "residanat-fac-alger",
      title: "Résidanat — Alger",
      accessMode: "premium",
      priceDzd: 700,
      durationDays: 30,
    },
  ],
};

type MiniQcmTrack = "externat" | "residanat";

interface MiniQcmQuestion {
  track: MiniQcmTrack;
  meta: string;
  stem: string;
  options: readonly { id: string; label: string; isCorrect: boolean }[];
  explanation: string;
}

const MINI_QCM_SAMPLES: Record<MiniQcmTrack, MiniQcmQuestion> = {
  externat: {
    track: "externat",
    meta: "Cardiologie · 4e année · QCS",
    stem: "Un patient de 58 ans consulte pour une douleur thoracique rétrosternale constrictive irradiant vers le bras gauche depuis 45 minutes. L'ECG objective un sus-décalage persistant du segment ST en V1–V4. Quel est le diagnostic le plus probable ?",
    options: [
      { id: "A", label: "Péricardite aiguë virale", isCorrect: false },
      { id: "B", label: "Syndrome coronarien aigu avec sus-décalage du ST (SCA ST+) antérieur", isCorrect: true },
      { id: "C", label: "Embolie pulmonaire massive", isCorrect: false },
      { id: "D", label: "Angor stable d'effort", isCorrect: false },
    ],
    explanation:
      "Un sus-décalage persistant du ST localisé dans le territoire antérieur (V1–V4) associé à une douleur angineuse prolongée (> 20 min) définit un SCA ST+ antérieur, imposant une reperfusion urgente.",
  },
  residanat: {
    track: "residanat",
    meta: "Pneumologie · Résidanat National · QCS",
    stem: "Devant une suspicion d'embolie pulmonaire à probabilité clinique intermédiaire chez un patient hémodynamiquement stable, quel est l'examen de première intention à demander ?",
    options: [
      { id: "A", label: "Angioscanner thoracique d'emblée", isCorrect: false },
      { id: "B", label: "Dosage des D-dimères par méthode ELISA", isCorrect: true },
      { id: "C", label: "Radiographie thoracique seule pour exclure le diagnostic", isCorrect: false },
      { id: "D", label: "Échocardiographie transthoracique", isCorrect: false },
    ],
    explanation:
      "En cas de probabilité clinique faible ou intermédiaire, le dosage des D-dimères (haute valeur prédictive négative) est l'examen de première intention : un résultat négatif exclut l'embolie pulmonaire.",
  },
};

const ALGERIAN_FACULTIES: readonly string[] = [
  "Alger",
  "Oran",
  "Constantine",
  "Sétif",
  "Annaba",
  "Tlemcen",
  "Blida",
  "Batna",
  "Sidi Bel Abbès",
  "Tizi Ouzou",
];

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
  { titleKey: "landing.f1Title", bodyKey: "landing.f1Body", tone: "qcm", path: "M9 11l3 3L22 4M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" },
  { titleKey: "landing.f2Title", bodyKey: "landing.f2Body", tone: "primary", path: "M12 3l1.9 4.5L18.5 9l-4.6 1.5L12 15l-1.9-4.5L5.5 9l4.6-1.5L12 3zm6 12l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9L18 15z" },
  { titleKey: "landing.f3Title", bodyKey: "landing.f3Body", tone: "revision", path: "M21 12a9 9 0 01-9 9 9 9 0 01-8.5-6M3 12a9 9 0 019-9 9 9 0 018.5 6M3 5v5h5m13 9v-5h-5" },
  { titleKey: "landing.f4Title", bodyKey: "landing.f4Body", tone: "library", path: "M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z" },
  { titleKey: "landing.f5Title", bodyKey: "landing.f5Body", tone: "suivi", path: "M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" },
  { titleKey: "landing.f6Title", bodyKey: "landing.f6Body", tone: "secondary", path: "M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2m8-10a4 4 0 100-8 4 4 0 000 8zm14 10v-2a4 4 0 00-3-3.87m-4-12a4 4 0 010 7.75" },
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
  const { lang, t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const currentTheme = THEME_CYCLE[theme];

  const [stats, setStats] = useState<PublicStats>(FALLBACK_STATS);
  const [isLiveStats, setIsLiveStats] = useState(false);

  const [miniTrack, setMiniTrack] = useState<MiniQcmTrack>("externat");
  const [selectedOption, setSelectedOption] = useState<string | null>(null);

  useEffect(() => {
    if (isHydrated && user) router.replace("/dashboard");
  }, [isHydrated, user, router]);

  useEffect(() => {
    let active = true;
    apiFetch<PublicStats>("/public/stats")
      .then((data) => {
        if (!active || !data || typeof data.totalQuestions !== "number" || data.totalQuestions <= 0) {
          return;
        }
        setStats({
          totalQuestions: data.totalQuestions,
          externatQuestions: data.externatQuestions > 0 ? data.externatQuestions : FALLBACK_STATS.externatQuestions,
          residanatQuestions: data.residanatQuestions > 0 ? data.residanatQuestions : FALLBACK_STATS.residanatQuestions,
          annalesQuestions:
            typeof data.annalesQuestions === "number" && data.annalesQuestions > 0
              ? data.annalesQuestions
              : data.residanatQuestions > 0
                ? data.residanatQuestions
                : FALLBACK_STATS.annalesQuestions,
          explainedPercent: data.explainedPercent > 0 ? data.explainedPercent : FALLBACK_STATS.explainedPercent,
          totalModules: data.totalModules > 0 ? data.totalModules : FALLBACK_STATS.totalModules,
          totalFaculties: data.totalFaculties > 0 ? data.totalFaculties : FALLBACK_STATS.totalFaculties,
          packs: Array.isArray(data.packs) && data.packs.length > 0 ? data.packs : FALLBACK_STATS.packs,
        });
        setIsLiveStats(true);
      })
      .catch(() => {
        // Silent fallback when API is cold or unreachable — never flash 0 or show an error on `/`
      });
    return () => {
      active = false;
    };
  }, []);

  const fmt = useMemo(() => new Intl.NumberFormat(localeFor(lang)), [lang]);

  const totalQuestionsDisplay = isLiveStats
    ? fmt.format(stats.totalQuestions)
    : `${fmt.format(FALLBACK_STATS.totalQuestions)}+`;
  const externatDisplay = isLiveStats
    ? fmt.format(stats.externatQuestions)
    : `${fmt.format(FALLBACK_STATS.externatQuestions)}+`;
  const residanatAnnalesCount = stats.annalesQuestions ?? stats.residanatQuestions;
  const residanatDisplay = isLiveStats
    ? fmt.format(residanatAnnalesCount)
    : `${fmt.format(FALLBACK_STATS.annalesQuestions ?? FALLBACK_STATS.residanatQuestions)}+`;
  const explainedDisplay =
    lang === "fr" ? `${stats.explainedPercent} %` : `${stats.explainedPercent}%`;

  const previewPacks = stats.packs.slice(0, 4);

  const activeQuestion = MINI_QCM_SAMPLES[miniTrack];
  const chosenObj = selectedOption
    ? activeQuestion.options.find((opt) => opt.id === selectedOption) ?? null
    : null;

  function handleTrackSwitch(nextTrack: MiniQcmTrack) {
    setMiniTrack(nextTrack);
    setSelectedOption(null);
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background">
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
        {/* Hero — 2-column on desktop, stacked on mobile, with subtle radial accent glow */}
        <section className="relative py-8 md:py-14">
          <div
            aria-hidden
            className="pointer-events-none absolute -inset-x-6 -top-8 bottom-0 -z-10 overflow-hidden"
            style={{
              background:
                "radial-gradient(60% 55% at 22% 18%, color-mix(in srgb, var(--color-accent-primary) 16%, transparent), transparent 70%), radial-gradient(50% 50% at 82% 28%, color-mix(in srgb, var(--color-accent-secondary) 14%, transparent), transparent 70%)",
            }}
          />

          <div className="grid items-start gap-8 lg:grid-cols-12 lg:items-center">
            {/* Left column */}
            <div className="flex flex-col items-start gap-5 text-left lg:col-span-7">
              <p className="rounded-pill border border-border bg-surface-1 px-4 py-1.5 text-meta font-medium text-accent-soft">
                {t("landing.badge")}
              </p>
              <h1 className="font-display text-h1 font-bold leading-tight text-text-primary md:text-hero">
                {t("landing.heroTitle")}
              </h1>
              <p className="max-w-2xl text-body text-text-secondary">
                {t("landing.heroLeadDynamic", { count: totalQuestionsDisplay })}
              </p>

              <div className="mt-1 flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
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

            {/* Right column — Interactive Mini-QCM Preview Card */}
            <div className="lg:col-span-5">
              <Card className="relative overflow-hidden border-border-strong border-t-[3px] border-t-accent-primary bg-surface-1/95 p-card-padding shadow-card-lg">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-caption font-semibold uppercase tracking-wide text-accent-soft">
                    {t("landing.miniQcmLabel")}
                  </span>
                  <div
                    role="tablist"
                    aria-label={t("landing.miniQcmTrackAria")}
                    className="inline-flex rounded-pill border border-border bg-surface-2 p-0.5"
                  >
                    {(["externat", "residanat"] as const).map((track) => {
                      const active = miniTrack === track;
                      return (
                        <button
                          key={track}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => handleTrackSwitch(track)}
                          className={cx(
                            "rounded-pill px-3 py-1 text-caption font-semibold transition duration-200 ease-standard focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                            active
                              ? "bg-accent-primary text-on-accent"
                              : "text-text-secondary hover:text-text-primary"
                          )}
                        >
                          {track === "externat" ? t("landing.trackExternatShort") : t("landing.trackResidanatShort")}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <p className="mt-3 text-caption font-medium text-text-tertiary">
                  {activeQuestion.meta}
                </p>
                <p className="mt-1.5 text-sm font-medium leading-relaxed text-text-primary">
                  {activeQuestion.stem}
                </p>

                <div className="mt-3.5 flex flex-col gap-2">
                  {activeQuestion.options.map((opt) => {
                    const isPicked = selectedOption === opt.id;
                    const answered = selectedOption !== null;
                    const showCorrect = answered && opt.isCorrect;
                    const showWrong = answered && isPicked && !opt.isCorrect;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSelectedOption(opt.id)}
                        aria-pressed={isPicked}
                        className={cx(
                          "flex min-h-touch-target w-full items-start gap-2.5 rounded-input border px-3 py-2.5 text-left text-meta transition duration-200 ease-standard focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                          showCorrect
                            ? "border-success bg-success/15 text-text-primary"
                            : showWrong
                              ? "border-danger bg-danger/15 text-text-primary"
                              : answered
                                ? "border-border bg-surface-2/40 text-text-secondary"
                                : "border-border bg-surface-2/70 text-text-primary hover:border-border-strong hover:bg-surface-3"
                        )}
                      >
                        <span
                          className={cx(
                            "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-caption font-bold",
                            showCorrect
                              ? "bg-success text-background"
                              : showWrong
                                ? "bg-danger text-background"
                                : "bg-surface-3 text-text-secondary"
                          )}
                        >
                          {opt.id}
                        </span>
                        <span className="flex-1 leading-snug">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>

                {chosenObj ? (
                  <div
                    role="status"
                    className={cx(
                      "mt-3.5 rounded-panel border p-3 text-meta",
                      chosenObj.isCorrect
                        ? "border-success/40 bg-success/10"
                        : "border-danger/40 bg-danger/10"
                    )}
                  >
                    <p
                      className={cx(
                        "font-semibold",
                        chosenObj.isCorrect ? "text-success" : "text-danger"
                      )}
                    >
                      {chosenObj.isCorrect ? t("landing.miniQcmCorrect") : t("landing.miniQcmWrong")}
                    </p>
                    <p className="mt-1 text-caption leading-relaxed text-text-secondary">
                      {activeQuestion.explanation}
                    </p>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <ButtonLink href="/register" size="sm">
                        {t("landing.miniQcmCta")}
                      </ButtonLink>
                      <button
                        type="button"
                        onClick={() => handleTrackSwitch(miniTrack === "externat" ? "residanat" : "externat")}
                        className="text-caption font-semibold text-accent-soft transition hover:underline"
                      >
                        {t("landing.miniQcmTryOther")} →
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="mt-3 text-caption text-text-tertiary">
                    {t("landing.miniQcmHint")}
                  </p>
                )}
              </Card>
            </div>
          </div>

          {/* Live Proof Strip (4 cards) */}
          <div className="mt-8 grid w-full grid-cols-2 gap-3 text-left lg:grid-cols-4">
            <Card className="flex flex-col gap-0.5 p-4">
              <p className="font-display text-body font-bold tabular-nums text-text-primary sm:text-h3">
                {t("landing.stat1ValueDynamic", { count: totalQuestionsDisplay })}
              </p>
              <p className="text-caption text-text-secondary">{t("landing.stat1Label")}</p>
            </Card>
            <Card className="flex flex-col gap-0.5 p-4">
              <p className="font-display text-body font-bold tabular-nums text-text-primary sm:text-h3">
                {explainedDisplay}
              </p>
              <p className="text-caption text-text-secondary">{t("landing.stat2Label")}</p>
            </Card>
            <Card className="flex flex-col gap-0.5 p-4">
              <p className="font-display text-body font-bold text-text-primary sm:text-h3">
                {t("landing.stat3Value")}
              </p>
              <p className="text-caption text-text-secondary">
                {t("landing.stat3LabelDynamic", {
                  modules: fmt.format(stats.totalModules),
                  faculties: fmt.format(stats.totalFaculties),
                })}
              </p>
            </Card>
            <Card className="flex flex-col gap-0.5 p-4">
              <p className="font-display text-body font-bold text-text-primary sm:text-h3">
                {t("landing.stat4Value")}
              </p>
              <p className="text-caption text-text-secondary">{t("landing.stat4Label")}</p>
            </Card>
          </div>
        </section>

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

            {/* Résidanat National Card */}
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

        {/* Algerian Faculties Strip */}
        <section className="py-6 md:py-8" aria-labelledby="landing-faculties-heading">
          <div className="rounded-card-lg border border-border bg-surface-1 p-card-padding">
            <h2 id="landing-faculties-heading" className="font-display text-h4 font-bold text-text-primary">
              {t("landing.facultiesTitle")}
            </h2>
            <p className="mt-1 text-meta text-text-secondary">
              {t("landing.facultiesLead")}
            </p>
            <ul className="mt-4 flex flex-wrap gap-2">
              {ALGERIAN_FACULTIES.map((fac) => (
                <li
                  key={fac}
                  className="rounded-pill border border-border bg-surface-2 px-3.5 py-1.5 text-caption font-semibold text-text-primary"
                >
                  {fac}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Live Pack Preview Section */}
        {previewPacks.length > 0 ? (
          <section className="py-8 md:py-10" aria-labelledby="landing-packs-heading">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="landing-packs-heading" className="font-display text-h2 font-bold text-text-primary">
                  {t("landing.packsTitle")}
                </h2>
                <p className="mt-1.5 max-w-2xl text-body text-text-secondary">
                  {t("landing.packsLead")}
                </p>
              </div>
              <ButtonLink href="/offres" variant="outline" size="sm">
                {t("landing.packsViewAll")} →
              </ButtonLink>
            </div>

            <div className="mt-section-gap grid gap-card-gap sm:grid-cols-2 lg:grid-cols-4">
              {previewPacks.map((pack) => {
                const isFree = pack.accessMode === "free" || pack.priceDzd === 0;
                return (
                  <Card
                    key={pack.id}
                    className={cx(
                      "flex flex-col justify-between gap-4 rounded-card-lg border-t-[3px] p-card-padding",
                      isFree ? "border-t-success" : "border-t-accent-primary"
                    )}
                  >
                    <div>
                      <span
                        className={cx(
                          "inline-flex rounded-pill border px-2.5 py-0.5 text-caption font-semibold",
                          isFree
                            ? "border-success/40 bg-success/15 text-success"
                            : "border-accent-secondary/40 bg-accent-secondary/15 text-accent-soft"
                        )}
                      >
                        {isFree ? t("offers.free") : t("offers.premium")}
                      </span>
                      <h3 className="mt-3 font-display text-h4 font-bold text-text-primary">
                        {pack.title}
                      </h3>
                      <p className="mt-2 font-display text-h3 font-bold tabular-nums text-text-primary">
                        {isFree ? (
                          <span className="text-success">0 DA</span>
                        ) : (
                          <>
                            {fmt.format(pack.priceDzd)} DA{" "}
                            <span className="font-sans text-caption font-normal text-text-secondary">
                              / {t("landing.packDurationDays", { days: pack.durationDays })}
                            </span>
                          </>
                        )}
                      </p>
                    </div>
                    <ButtonLink
                      href={isFree ? "/register" : "/offres"}
                      variant={isFree ? "primary" : "outline"}
                      size="sm"
                      width="full"
                    >
                      {isFree ? t("landing.packCtaFree") : t("landing.packCtaPremium")}
                    </ButtonLink>
                  </Card>
                );
              })}
            </div>
          </section>
        ) : null}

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
    </div>
  );
}
