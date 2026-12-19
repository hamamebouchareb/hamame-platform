"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { useApiResource } from "@/lib/useApiResource";
import { cx } from "@/lib/cx";
import { ButtonLink, Card, ErrorState, Footer, LoadingSkeleton, PageShell } from "@/components";
import { PackCard } from "@/components/PackCard";
import { LegalBackRow } from "@/components/LegalBackRow";
import type { AiCreditPack, PacksCatalogResponse } from "@/lib/types";

interface PlanRow {
  name: string;
  features: { aiCredits?: { dailyAllowance: number } };
}

interface Catalog {
  aiCreditPacks: AiCreditPack[];
}

function formatNumber(value: number, lang: UiLanguage): string {
  return new Intl.NumberFormat(localeFor(lang)).format(value);
}

export default function OffersPage() {
  const { user, isHydrated, logout } = useAuth();
  const { lang, t } = useLanguage();
  const [selectedFaculty, setSelectedFaculty] = useState<string>("national");

  const packsEndpoint =
    selectedFaculty && selectedFaculty !== "national"
      ? `/packs?faculty=${encodeURIComponent(selectedFaculty)}`
      : "/packs";

  const packsRes = useApiResource<PacksCatalogResponse>(packsEndpoint);
  const plans = useApiResource<{ plans: PlanRow[] }>("/plans");
  const catalog = useApiResource<Catalog>("/wallet/catalog");

  const free = plans.data?.plans.find((plan) => plan.name === "free");
  const premium = plans.data?.plans.find((plan) => plan.name === "premium");
  const freeAi = free?.features.aiCredits?.dailyAllowance ?? 5;
  const premiumAi = premium?.features.aiCredits?.dailyAllowance ?? 30;

  const faculties = packsRes.data?.faculties ?? [];
  const activeFacultyObj = faculties.find((f) => f.slug === selectedFaculty) ?? null;

  const freePacks = useMemo(
    () => (packsRes.data?.packs ?? []).filter((p) => p.kind === "annales"),
    [packsRes.data]
  );
  const externatPacks = useMemo(
    () => (packsRes.data?.packs ?? []).filter((p) => p.kind === "externat"),
    [packsRes.data]
  );
  const residanatPacks = useMemo(
    () => (packsRes.data?.packs ?? []).filter((p) => p.kind === "residanat"),
    [packsRes.data]
  );

  const settings = packsRes.data?.pricingSettings;

  const rows: { label: string; free: string; premium: string }[] = [
    { label: t("offers.rowQuestions"), free: t("offers.freeQuestions"), premium: t("offers.premQuestions") },
    { label: t("offers.rowResources"), free: t("offers.freeResources"), premium: t("offers.premResources") },
    {
      label: t("offers.rowAi"),
      free: t("offers.aiPerDay", { n: freeAi }),
      premium: t("offers.aiPerDayPremium", { n: premiumAi }),
    },
    { label: t("offers.rowExtraAi"), free: t("offers.extraAi"), premium: t("offers.extraAi") },
    { label: t("offers.rowSimulations"), free: t("offers.included"), premium: t("offers.included") },
  ];

  const faqs = [
    [t("offers.faq1q"), t("offers.faq1a")],
    [t("offers.faq2q"), t("offers.faq2a")],
    [t("offers.faq3q"), t("offers.faq3a")],
    [t("offers.faq4q"), t("offers.faq4a")],
  ];

  const error = packsRes.error ?? plans.error ?? catalog.error;
  const loading = packsRes.isLoading && !packsRes.data;

  const content = (
    <>
      {loading && (
        <LoadingSkeleton className="mt-section-gap h-64 w-full rounded-card" ariaLabel={t("common.loading")} />
      )}
      {error && <ErrorState message={error} onRetry={packsRes.refetch} className="mt-section-gap" />}

      {packsRes.data && (
        <div className="mt-section-gap flex flex-col gap-section-gap" data-offers>
          {/* Faculty switcher (no Mensuel/Semestriel/Annuel toggle!) */}
          {faculties.length > 0 ? (
            <section aria-label={t("packs.facultySwitcherAria")}>
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1.5">
                <button
                  type="button"
                  aria-pressed={selectedFaculty === "national"}
                  onClick={() => setSelectedFaculty("national")}
                  className={cx(
                    "inline-flex min-h-touch-target shrink-0 items-center gap-2 rounded-pill border px-4 text-meta font-semibold transition",
                    selectedFaculty === "national"
                      ? "border-accent-qcm bg-accent-qcm text-white shadow-glow-qcm"
                      : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                  )}
                >
                  {t("packs.facultyNational")}
                </button>
                {faculties.map((fac) => {
                  const active = selectedFaculty === fac.slug;
                  return (
                    <button
                      key={fac.slug}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedFaculty(fac.slug)}
                      className={cx(
                        "inline-flex min-h-touch-target shrink-0 items-center gap-2 rounded-pill border px-3.5 text-meta font-semibold transition",
                        active
                          ? "border-accent-qcm bg-accent-qcm text-white shadow-glow-qcm"
                          : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                      )}
                    >
                      <span>{fac.shortName}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* Group & Referral highlight banner */}
          {settings && (settings.groupEnabled || settings.referralEnabled) ? (
            <div className="grid grid-cols-1 gap-card-gap sm:grid-cols-2">
              {settings.groupEnabled ? (
                <Card className="border-accent-primary/35 bg-accent-primary/5">
                  <p className="font-display text-body font-semibold text-accent-primary">
                    {t("checkout.groupTitle", {
                      min: settings.groupMinSize,
                      pct: settings.groupDiscountPercent,
                    })}
                  </p>
                  <p className="mt-1 text-meta text-text-secondary">
                    {t("checkout.groupDesc", {
                      others: Math.max(1, settings.groupMinSize - 1),
                      pct: settings.groupDiscountPercent,
                    })}
                  </p>
                </Card>
              ) : null}
              {settings.referralEnabled ? (
                <Card className="border-success/35 bg-success/5">
                  <p className="font-display text-body font-semibold text-success">
                    {t("sub.referralTitle")} · -{settings.referralDiscountPercent}%
                  </p>
                  <p className="mt-1 text-meta text-text-secondary">
                    {t("sub.referralDesc", {
                      discount: settings.referralDiscountPercent,
                      days: settings.referralRewardDays,
                      credits: settings.referralRewardAiCredits,
                    })}
                  </p>
                </Card>
              ) : null}
            </div>
          ) : null}

          {/* Unified Pack Cards — Annales */}
          {freePacks.length > 0 ? (
            <section aria-labelledby="offers-annales-heading">
              <h2 id="offers-annales-heading" className="font-display text-h3 font-bold text-text-primary">
                {t("packs.freeSection")}
              </h2>
              <div className="mt-4 grid grid-cols-1 gap-card-gap md:grid-cols-2">
                {freePacks.map((pack) => (
                  <PackCard
                    key={pack.packKey}
                    pack={pack}
                    selectedFacultySlug={activeFacultyObj?.slug ?? null}
                    showProgress={false}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {/* Unified Pack Cards — Externat */}
          <section aria-labelledby="offers-externat-heading">
            <h2 id="offers-externat-heading" className="font-display text-h3 font-bold text-text-primary">
              {t("packs.externatSection")}
            </h2>
            <p className="mt-1 text-meta text-text-secondary">{t("packs.externatSectionSub")}</p>
            <div className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3">
              {externatPacks.map((pack) => (
                <PackCard
                  key={pack.packKey}
                  pack={pack}
                  selectedFacultySlug={activeFacultyObj?.slug ?? null}
                  onResetToNational={() => setSelectedFaculty("national")}
                  showProgress={false}
                />
              ))}
            </div>
          </section>

          {/* Unified Pack Cards — Résidanat */}
          {residanatPacks.length > 0 ? (
            <section aria-labelledby="offers-residanat-heading">
              <h2 id="offers-residanat-heading" className="font-display text-h3 font-bold text-text-primary">
                {t("packs.residanatSection")}
              </h2>
              <p className="mt-1 text-meta text-text-secondary">{t("packs.residanatSectionSub")}</p>
              <div className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3">
                {residanatPacks.map((pack) => (
                  <PackCard
                    key={pack.packKey}
                    pack={pack}
                    selectedFacultySlug={activeFacultyObj?.slug ?? null}
                    showProgress={false}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {/* Free vs Premium feature table */}
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-left text-meta">
              <thead>
                <tr className="border-b border-border">
                  <th scope="col" className="px-4 py-3 font-semibold text-text-secondary">{t("offers.colFeature")}</th>
                  <th scope="col" className="px-4 py-3 font-display text-body font-bold text-text-primary">{t("offers.free")}</th>
                  <th scope="col" className="px-4 py-3 font-display text-body font-bold text-accent-primary">{t("offers.premium")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.label} className="border-b border-border last:border-b-0">
                    <th scope="row" className="px-4 py-3 font-medium text-text-primary">{row.label}</th>
                    <td className="px-4 py-3 text-text-secondary">{row.free}</td>
                    <td className="px-4 py-3 font-semibold text-text-primary">{row.premium}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          {/* How DA checkout works */}
          <section aria-labelledby="offers-how">
            <h2 id="offers-how" className="font-display text-h3 font-bold text-text-primary">{t("offers.jetonsTitle")}</h2>
            <p className="mt-2 text-body text-text-secondary">{t("offers.jetonsBody")}</p>
            <ol className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-3">
              {[t("offers.step1"), t("offers.step2"), t("offers.step3")].map((step, index) => (
                <Card as="li" key={step} className="flex items-center gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-primary font-semibold text-on-accent">
                    {index + 1}
                  </span>
                  <span className="text-meta font-medium text-text-primary">{step}</span>
                </Card>
              ))}
            </ol>
          </section>

          {/* Isolated Optional Crédits IA section */}
          {catalog.data && catalog.data.aiCreditPacks.length > 0 ? (
            <section aria-labelledby="offers-ai">
              <h2 id="offers-ai" className="font-display text-h3 font-bold text-text-primary">{t("wal.aiTitle")}</h2>
              <p className="mt-2 text-meta text-text-secondary">{t("wal.aiDesc")}</p>
              <ul className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-3">
                {catalog.data.aiCreditPacks.map((pack) => (
                  <Card as="li" key={pack.id} className="flex flex-col gap-1">
                    <p className="font-display text-h3 font-bold text-text-primary">{t("wal.aiCredits", { n: pack.credits })}</p>
                    <p className="text-meta text-text-secondary">
                      {formatNumber(pack.priceDzd, lang)} DA
                    </p>
                  </Card>
                ))}
              </ul>
              <ButtonLink href={user ? "/wallet" : "/register"} variant="outline" className="mt-4">
                {user ? t("offers.ctaWallet") : t("landing.ctaPrimary")}
              </ButtonLink>
            </section>
          ) : null}

          <section aria-labelledby="offers-faq">
            <h2 id="offers-faq" className="font-display text-h3 font-bold text-text-primary">{t("offers.faqTitle")}</h2>
            <div className="mt-4 flex flex-col gap-card-gap">
              {faqs.map(([question, answer]) => (
                <Card key={question}>
                  <h3 className="text-body font-semibold text-text-primary">{question}</h3>
                  <p className="mt-1 text-meta text-text-secondary">{answer}</p>
                </Card>
              ))}
            </div>
          </section>
        </div>
      )}
    </>
  );

  if (isHydrated && user) {
    return (
      <PageShell
        user={user}
        isHydrated={isHydrated}
        onLogout={logout}
        width="wide"
        title={t("offers.title")}
        description={t("offers.subtitle")}
        loadingLabel={t("common.loading")}
      >
        {content}
      </PageShell>
    );
  }

  return (
    <>
      <main className="mx-auto w-full max-w-6xl flex-1 px-card-padding py-section-gap">
        <LegalBackRow />
        <header className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-h2 font-bold leading-tight text-text-primary sm:text-h1">
              {t("offers.title")}
            </h1>
            <p className="mt-2 text-body text-text-secondary">{t("offers.subtitle")}</p>
          </div>
          <Link
            href="/login"
            className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-control bg-accent-primary px-4 text-body font-semibold text-on-accent transition hover:brightness-110"
          >
            {t("auth.loginCta")}
          </Link>
        </header>
        {content}
      </main>
      <Footer />
    </>
  );
}
