"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type I18nKey, type UiLanguage } from "@/lib/i18n";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { useIsNativeApp } from "@/lib/capacitor";
import { isAllPacksFree } from "@/lib/pack-free-mode";
import { cx } from "@/lib/cx";
import {
  ActivationCodeCard,
  Button,
  ButtonLink,
  Card,
  ErrorState,
  Footer,
  Icon,
  LoadingSkeleton,
  PageShell,
} from "@/components";
import { PackCard } from "@/components/PackCard";
import { LegalBackRow } from "@/components/LegalBackRow";
import type {
  Entitlements,
  Faculty,
  PackOrderSummary,
  PacksCatalogResponse,
  PricingSettings,
  Year,
} from "@/lib/types";

interface PlanRow {
  name: string;
  features: { aiCredits?: { dailyAllowance: number } };
}

interface MyOrdersResponse {
  referralCode: string;
  referralStats: { rewardedCount: number };
  pricingSettings: PricingSettings;
  orders: PackOrderSummary[];
}

type OffersTab = "catalog" | "mine";
type StudyTrack = "medecine" | "dentaire" | "pharmacie";

const DEFAULT_FACULTY_SLUG = "fac-alger";

const STUDY_TRACKS: readonly { id: StudyTrack; labelKey: I18nKey; soon: boolean }[] = [
  { id: "medecine", labelKey: "onboard.trackMed", soon: false },
  { id: "dentaire", labelKey: "onboard.trackDent", soon: true },
  { id: "pharmacie", labelKey: "onboard.trackPharma", soon: true },
];

function formatNumber(value: number, lang: UiLanguage): string {
  return new Intl.NumberFormat(localeFor(lang)).format(value);
}

function formatDate(iso: string, lang: UiLanguage): string {
  try {
    return new Date(iso).toLocaleDateString(localeFor(lang), { dateStyle: "medium" });
  } catch {
    return "";
  }
}

function extractYearNumber(label: string | null): number | null {
  if (!label) return null;
  const frMatch = /\b([1-6])\s*(?:ère|ere|ème|eme|e)?\s*ann[ée]e\b/i.exec(label);
  if (frMatch) return Number(frMatch[1]);
  const enMatch = /\byear\s*([1-6])\b/i.exec(label);
  if (enMatch) return Number(enMatch[1]);
  return null;
}

function OffersPageContent() {
  const { user, isHydrated, logout } = useAuth();
  const { lang, t } = useLanguage();
  const searchParams = useSearchParams();
  const isNative = useIsNativeApp();
  const isAuthed = isHydrated && !!user;
  const isStaff = Boolean(user?.roles.some((role) => role === "admin" || role === "super_admin"));

  const urlTabParam = searchParams.get("tab");
  const [tabOverride, setTabOverride] = useState<{
    urlTabParam: string | null;
    tab: OffersTab;
  } | null>(null);
  const activeTabOverride =
    tabOverride && tabOverride.urlTabParam === urlTabParam ? tabOverride.tab : null;
  const tab: OffersTab = isAuthed
    ? (activeTabOverride ?? (urlTabParam === "mine" ? "mine" : "catalog"))
    : "catalog";

  function setTab(nextTab: OffersTab) {
    setTabOverride({ urlTabParam, tab: nextTab });
  }

  const urlFacultyParam = searchParams.get("faculty");
  const [selectedTrack, setSelectedTrack] = useState<StudyTrack>("medecine");
  const [userPickedFaculty, setUserPickedFaculty] = useState<string | null>(null);
  const [annalesScope, setAnnalesScope] = useState<"national" | "faculty">("national");
  const [copiedRef, setCopiedRef] = useState(false);

  const plans = useApiResource<{ plans: PlanRow[] }>("/plans");
  const entitlementsRes = useApiResource<Entitlements>(
    isAuthed ? "/subscriptions/me/entitlements" : null
  );
  const ordersRes = useApiResource<MyOrdersResponse>(
    isAuthed && !isStaff ? "/packs/orders/me" : null
  );
  const userFacultyId = user?.facultyId ?? null;
  const userYearId = user?.yearId ?? null;
  const profileYearsRes = useApiResource<{ years: Year[] }>(
    isAuthed && userFacultyId && userYearId ? `/faculties/${userFacultyId}/years` : null
  );

  const premium = entitlementsRes.data?.premium ?? null;
  const activePackAccess = premium?.packAccess ?? null;

  // Resolve user's profile faculty slug deterministically before fetching /packs
  // so the very first /packs request is already scoped to the right faculty.
  const needsProfileFacultySlug = Boolean(
    isAuthed && userFacultyId && !activePackAccess?.facultySlug && !urlFacultyParam
  );
  const facultiesLookupRes = useApiResource<{ faculties: Faculty[] }>(
    needsProfileFacultySlug ? "/faculties" : null
  );
  const profileFacultySlug = useMemo(() => {
    if (!userFacultyId || !facultiesLookupRes.data?.faculties) return null;
    return facultiesLookupRes.data.faculties.find((f) => f.id === userFacultyId)?.slug ?? null;
  }, [userFacultyId, facultiesLookupRes.data]);

  const waitingForInitialFaculty =
    !isHydrated ||
    (isAuthed && entitlementsRes.isLoading && !entitlementsRes.data) ||
    (needsProfileFacultySlug && facultiesLookupRes.isLoading && !facultiesLookupRes.data);

  const resolvedInitialFaculty = waitingForInitialFaculty
    ? null
    : (urlFacultyParam?.trim() ||
        (isAuthed ? (activePackAccess?.facultySlug ?? profileFacultySlug) : null) ||
        DEFAULT_FACULTY_SLUG);

  const selectedFaculty = userPickedFaculty ?? resolvedInitialFaculty ?? "";

  const packsEndpoint = selectedFaculty
    ? `/packs?faculty=${encodeURIComponent(selectedFaculty)}`
    : null;

  const packsRes = useApiResource<PacksCatalogResponse>(packsEndpoint);
  const nationalCatalogRes = useApiResource<PacksCatalogResponse>(
    selectedFaculty && annalesScope === "national" ? "/packs" : null
  );

  // If the resolved/default faculty slug isn't present in the live catalog, fall back to faculties[0].
  useEffect(() => {
    const list = packsRes.data?.faculties;
    if (!list || list.length === 0 || !selectedFaculty) return;
    if (!list.some((f) => f.slug === selectedFaculty)) {
      queueMicrotask(() => setUserPickedFaculty(list[0].slug));
    }
  }, [packsRes.data?.faculties, selectedFaculty]);

  const ownedPackAccesses = useMemo(() => {
    const list = entitlementsRes.data?.premium?.packAccesses;
    if (list && list.length > 0) return list;
    return activePackAccess ? [activePackAccess] : [];
  }, [entitlementsRes.data?.premium?.packAccesses, activePackAccess]);

  const activePackHref = useMemo(() => {
    if (!activePackAccess) return isStaff ? "/qcm" : null;
    if (activePackAccess.kind === "externat") {
      return `/qcm/packs/${encodeURIComponent(activePackAccess.packKey)}?faculty=${encodeURIComponent(activePackAccess.facultySlug)}`;
    }
    return `/qcm/packs/${encodeURIComponent(activePackAccess.packKey)}`;
  }, [activePackAccess, isStaff]);

  const userYearLabel = useMemo(() => {
    if (!userYearId || !profileYearsRes.data?.years) return null;
    return profileYearsRes.data.years.find((y) => y.id === userYearId)?.label ?? null;
  }, [userYearId, profileYearsRes.data]);
  const userYearNumber = useMemo(() => extractYearNumber(userYearLabel), [userYearLabel]);

  const faculties = useMemo(() => packsRes.data?.faculties ?? [], [packsRes.data]);
  const activeFacultyObj = faculties.find((f) => f.slug === selectedFaculty) ?? faculties[0] ?? null;
  const activeFacultySlug = activeFacultyObj?.slug ?? (selectedFaculty || null);
  const packsMatchActiveFaculty =
    Boolean(activeFacultySlug) && packsRes.data?.selectedFaculty === activeFacultySlug;
  const allPacksFree = packsMatchActiveFaculty && isAllPacksFree(packsRes.data);
  const userFacultySlug = useMemo(
    () => (userFacultyId ? (faculties.find((f) => f.facultyId === userFacultyId)?.slug ?? null) : null),
    [userFacultyId, faculties]
  );

  const annalesPacks = useMemo(() => {
    if (annalesScope === "national") {
      const source = selectedFaculty
        ? (nationalCatalogRes.data?.packs ?? [])
        : (packsRes.data?.packs ?? []);
      return source.filter((p) => p.kind === "annales" && p.accessMode !== "hidden");
    }
    if (!packsMatchActiveFaculty) return [];
    return (packsRes.data?.packs ?? []).filter(
      (p) => p.kind === "annales" && p.accessMode !== "hidden"
    );
  }, [annalesScope, selectedFaculty, nationalCatalogRes.data, packsRes.data, packsMatchActiveFaculty]);
  const externatPacks = useMemo(() => {
    if (!packsMatchActiveFaculty) return [];
    return (packsRes.data?.packs ?? []).filter(
      (p) => p.kind === "externat" && p.accessMode !== "hidden"
    );
  }, [packsRes.data, packsMatchActiveFaculty]);
  const residanatPacks = useMemo(() => {
    if (!packsMatchActiveFaculty) return [];
    const all = (packsRes.data?.packs ?? []).filter(
      (p) => p.kind === "residanat" && p.accessMode !== "hidden"
    );
    if (!activeFacultySlug) return all;
    return all.filter(
      (p) =>
        p.facultySlug === activeFacultySlug ||
        p.packKey === `residanat-${activeFacultySlug}`
    );
  }, [packsRes.data, packsMatchActiveFaculty, activeFacultySlug]);
  const annalesAreFree = annalesPacks.length > 0 && annalesPacks.every((p) => p.accessMode === "free");
  const externatAreFree = externatPacks.length > 0 && externatPacks.every((p) => p.accessMode === "free");
  const residanatAreFree = residanatPacks.length > 0 && residanatPacks.every((p) => p.accessMode === "free");

  const settings = packsRes.data?.pricingSettings ?? ordersRes.data?.pricingSettings;
  const freePlan = plans.data?.plans.find((plan) => plan.name === "free");
  const premPlan = plans.data?.plans.find((plan) => plan.name === "premium");
  const freeAi = freePlan?.features.aiCredits?.dailyAllowance ?? null;
  const premiumAi = premPlan?.features.aiCredits?.dailyAllowance ?? null;
  const plansLoading = plans.isLoading && !plans.data;

  const selectedTrackLabel =
    selectedTrack === "dentaire"
      ? t("onboard.trackDent")
      : selectedTrack === "pharmacie"
        ? t("onboard.trackPharma")
        : t("onboard.trackMed");

  const faqs = [
    [t("offers.faq1q"), t("offers.faq1a")],
    [t("offers.faq2q"), t("offers.faq2a")],
    [t("offers.faq3q"), t("offers.faq3a")],
    [t("offers.faq4q"), t("offers.faq4a")],
  ];

  const pastOrders = useMemo(() => ordersRes.data?.orders ?? [], [ordersRes.data]);
  const pendingOrders = useMemo(
    () =>
      pastOrders.filter(
        (o) => o.status === "pending" && (o.paymentMethod === "baridimob" || o.paymentMethod === "ccp")
      ),
    [pastOrders]
  );
  const pendingOrdersCount = pendingOrders.length;

  function jumpToMyOrders() {
    if (tab !== "mine") {
      setTab("mine");
      window.setTimeout(() => {
        document.getElementById("offers-my-orders")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 60);
    } else {
      document.getElementById("offers-my-orders")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function copyReferralCode() {
    const code = ordersRes.data?.referralCode;
    if (!code || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(code).catch(() => {});
    setCopiedRef(true);
    window.setTimeout(() => setCopiedRef(false), 2000);
  }

  function handleCodeRedeemed() {
    invalidateApiResourceCache("/subscriptions/me/entitlements");
    invalidateApiResourceCache("/packs");
    invalidateApiResourceCache("/packs/orders/me");
    entitlementsRes.refetch();
    ordersRes.refetch();
    packsRes.refetch();
  }

  const catalogError = packsRes.error ?? plans.error;
  const catalogLoading = waitingForInitialFaculty || (packsRes.isLoading && !packsRes.data);

  const content = (
    <div className="mt-section-gap flex flex-col gap-section-gap overflow-x-clip" data-offers>
      {/* Top Pending-Order Status Banner (high-contrast, visible immediately on /offres) */}
      {isAuthed && !isStaff && pendingOrders.length > 0 ? (
        <div role="status">
          <Card
            data-pending-orders-banner
            className="flex flex-col gap-3 border-warning/60 bg-warning/10 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center rounded-pill border border-warning/50 bg-warning/20 px-2.5 py-0.5 text-caption font-bold text-warning">
                  {t("sub.statusPending")}
                </span>
                <code className="rounded bg-surface-1 px-2 py-0.5 font-mono text-caption font-bold text-text-primary">
                  {pendingOrders[0].orderRef}
                </code>
              </div>
              <p className="mt-1.5 font-display text-body font-bold text-text-primary">
                {pendingOrders.length === 1
                  ? t("offers.pendingBannerTitleOne")
                  : t("offers.pendingBannerTitleMany", { count: pendingOrders.length })}
              </p>
              <p className="mt-0.5 text-meta text-text-secondary">
                {t("offers.pendingBannerMeta", {
                  ref: pendingOrders[0].orderRef,
                  pack: pendingOrders[0].facultyName
                    ? `${pendingOrders[0].packSlug} · ${pendingOrders[0].facultyName}`
                    : pendingOrders[0].packSlug,
                })}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-pending-orders-cta
              onClick={jumpToMyOrders}
              className="w-full shrink-0 sm:w-auto"
            >
              {t("offers.pendingBannerCta")} →
            </Button>
          </Card>
        </div>
      ) : null}

      {/* 2-Tab Switcher for logged-in students */}
      {isAuthed ? (
        <div role="tablist" aria-label={t("nav.offers")} className="flex flex-wrap gap-2">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "catalog"}
            onClick={() => setTab("catalog")}
            className={cx(
              "inline-flex min-h-touch-target items-center gap-2 rounded-pill border px-4 text-meta font-semibold transition",
              tab === "catalog"
                ? "border-accent-primary bg-accent-primary text-on-accent"
                : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
            )}
          >
            {t("offers.tabCatalog")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "mine"}
            onClick={() => setTab("mine")}
            className={cx(
              "inline-flex min-h-touch-target items-center gap-2 rounded-pill border px-4 text-meta font-semibold transition",
              tab === "mine"
                ? "border-accent-primary bg-accent-primary text-on-accent"
                : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
            )}
          >
            <span>{t("offers.tabMine")}</span>
            {pendingOrdersCount > 0 ? (
              <span
                className={cx(
                  "inline-flex min-w-5 items-center justify-center rounded-pill px-1.5 py-0.5 text-[11px] font-bold tabular-nums",
                  tab === "mine" ? "bg-white/20 text-on-accent" : "bg-warning/20 text-warning"
                )}
              >
                {pendingOrdersCount}
              </span>
            ) : null}
          </button>
        </div>
      ) : null}

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* TAB 1: PACKS CATALOG                                              */}
      {/* ══════════════════════════════════════════════════════════════════ */}
      {tab === "catalog" ? (
        <>
          {/* Live Free-Mode Banner (when ALL visible packs are free) */}
          {allPacksFree ? (
            <Card className="flex flex-wrap items-center justify-between gap-3 border-success/45 bg-success/[0.08]">
              <div className="min-w-0 flex-1">
                <span className="inline-flex items-center rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-bold text-success">
                  {t("freeMode.badge")}
                </span>
                <p className="mt-1.5 font-display text-body font-bold text-text-primary">
                  {t("freeMode.bannerTitle")}
                </p>
                <p className="mt-0.5 text-meta text-text-secondary">{t("freeMode.bannerDesc")}</p>
              </div>
              <ButtonLink href={isAuthed ? "/qcm" : "/register"} size="sm">
                {isAuthed ? t("dashboard.packLaunchQcm") : t("landing.ctaPrimary")}
              </ButtonLink>
            </Card>
          ) : isAuthed && (isStaff || premium) ? (
            <Card className="flex flex-wrap items-center justify-between gap-3 border-success/45 bg-success/[0.06]">
              <div className="min-w-0 flex-1">
                <p className="text-caption font-bold uppercase tracking-wide text-success">
                  {t("dashboard.packActive")}
                </p>
                <p className="mt-0.5 font-display text-body font-bold text-text-primary">
                  {isStaff
                    ? t("premium.adminPlan")
                    : activePackAccess
                      ? activePackAccess.kind === "residanat"
                        ? t("prem.previewResidanatTitle", { faculty: activePackAccess.facultyName })
                        : t("prem.previewExternatTitle", {
                            year: premium?.year ?? activePackAccess.yearLabel,
                            faculty: activePackAccess.facultyName,
                          })
                      : t("prem.statusPremiumNoYear")}
                </p>
                {!isStaff && premium?.currentPeriodEnd ? (
                  <p className="text-caption text-text-secondary">
                    {t("prem.until", { date: formatDate(premium.currentPeriodEnd, lang) })}
                  </p>
                ) : null}
              </div>
              {activePackHref ? (
                <ButtonLink href={activePackHref} size="sm">
                  {t("prem.openPackCta")} →
                </ButtonLink>
              ) : null}
            </Card>
          ) : null}

          {catalogLoading ? (
            <div className="grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <LoadingSkeleton key={i} className="h-48 w-full rounded-card-lg" ariaLabel={t("common.loading")} />
              ))}
            </div>
          ) : null}

          {catalogError ? <ErrorState message={catalogError} onRetry={packsRes.refetch} /> : null}

          {packsRes.data ? (
            <div id="packs-catalog" className="flex flex-col gap-section-gap">
              {/* Track Switcher Bar (proven PacksCatalog pattern) */}
              <section aria-label={t("packs.trackSwitcherAria")}>
                <div className="-mx-1 flex flex-wrap gap-2 px-1">
                  {STUDY_TRACKS.map((tr) => {
                    const active = selectedTrack === tr.id;
                    return (
                      <button
                        key={tr.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedTrack(tr.id)}
                        className={cx(
                          "inline-flex min-h-touch-target shrink-0 items-center gap-2 rounded-pill border px-4 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                          active
                            ? "border-accent-qcm bg-accent-qcm text-white shadow-glow-qcm"
                            : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                        )}
                      >
                        <span>{t(tr.labelKey)}</span>
                        {tr.soon ? (
                          <span
                            className={cx(
                              "rounded-pill px-2 py-0.5 text-caption font-medium",
                              active ? "bg-white/20 text-white" : "bg-surface-3 text-text-secondary"
                            )}
                          >
                            {t("onboard.soonBadge")}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </section>

              {selectedTrack !== "medecine" ? (
                <Card className="border-accent-qcm/30 bg-surface-1 p-card-padding">
                  <div className="flex flex-col gap-3 sm:max-w-xl">
                    <span className="w-fit rounded-pill border border-border bg-surface-2 px-3 py-1 text-caption font-semibold text-text-secondary">
                      {t("onboard.soonBadge")}
                    </span>
                    <h2 className="font-display text-h2 font-semibold text-text-primary">
                      {t("packs.comingSoonTitle", { track: selectedTrackLabel })}
                    </h2>
                    <p className="text-body text-text-secondary">
                      {t("packs.comingSoonDesc", { track: selectedTrackLabel })}
                    </p>
                    <div className="mt-1">
                      <button
                        type="button"
                        onClick={() => setSelectedTrack("medecine")}
                        className="inline-flex min-h-touch-target items-center justify-center gap-2 rounded-control bg-accent-qcm px-5 text-body font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110"
                      >
                        {t("packs.backToMedicine")}
                      </button>
                    </div>
                  </div>
                </Card>
              ) : (
                <>
                  {/* Faculty Switcher Bar (per-faculty only; National scope lives exclusively on Annales Officielles) */}
                  {faculties.length > 0 ? (
                    <section aria-label={t("packs.facultySwitcherAria")}>
                      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1.5">
                        {faculties.map((fac) => {
                          const active = (activeFacultyObj?.slug ?? selectedFaculty) === fac.slug;
                          const totalFacCount = fac.externatCount + fac.residanatCount;
                          return (
                            <button
                              key={fac.slug}
                              type="button"
                              aria-pressed={active}
                              onClick={() => {
                                setUserPickedFaculty(fac.slug);
                              }}
                              className={cx(
                                "inline-flex min-h-touch-target shrink-0 items-center gap-2 rounded-pill border px-3.5 text-meta font-semibold transition",
                                active
                                  ? "border-accent-qcm bg-accent-qcm text-white shadow-glow-qcm"
                                  : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                              )}
                            >
                              <span>{fac.shortName}</span>
                              <span
                                className={cx(
                                  "rounded-pill px-1.5 py-0.5 text-caption font-semibold tabular-nums",
                                  active ? "bg-white/20 text-white" : "bg-surface-3 text-text-secondary"
                                )}
                              >
                                {formatNumber(totalFacCount, lang)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {activeFacultyObj ? (
                        <p className="mt-1.5 text-caption text-text-secondary">
                          {t("packs.facultyScopeHint", { faculty: activeFacultyObj.shortName })}
                        </p>
                      ) : null}
                    </section>
                  ) : null}

                  {/* Group & Referral promo banners — ONLY when !allPacksFree and !isNative */}
                  {!allPacksFree && !isNative && settings && (settings.groupEnabled || settings.referralEnabled) ? (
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

                  {/* Pack Cards — Annales Officielles (only section offering National vs Faculty scope) */}
                  {annalesPacks.length > 0 ? (
                    <section aria-labelledby="offers-annales-heading">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 id="offers-annales-heading" className="font-display text-h3 font-bold text-text-primary">
                            {t("packs.annalesSection")}
                          </h2>
                          {annalesAreFree ? (
                            <span className="rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-semibold text-success">
                              {t("packs.alwaysFreeBadge")}
                            </span>
                          ) : null}
                        </div>
                        {activeFacultyObj ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              aria-pressed={annalesScope === "national"}
                              onClick={() => setAnnalesScope("national")}
                              className={cx(
                                "inline-flex h-8 shrink-0 items-center rounded-pill border px-3 text-caption font-semibold transition",
                                annalesScope === "national"
                                  ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                                  : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                              )}
                            >
                              {t("packs.facultyNational")}
                            </button>
                            <button
                              type="button"
                              aria-pressed={annalesScope === "faculty"}
                              onClick={() => setAnnalesScope("faculty")}
                              className={cx(
                                "inline-flex h-8 shrink-0 items-center rounded-pill border px-3 text-caption font-semibold transition",
                                annalesScope === "faculty"
                                  ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                                  : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                              )}
                            >
                              {activeFacultyObj.shortName}
                            </button>
                          </div>
                        ) : null}
                      </div>
                      <p className="mt-1 text-meta text-text-secondary">
                        {annalesAreFree ? t("packs.freeSectionSub") : t("packs.annalesSectionSub")}
                      </p>
                      <div className="mt-4 grid grid-cols-1 gap-card-gap md:grid-cols-2">
                        {annalesPacks.map((pack) => (
                          <PackCard
                            key={pack.packKey}
                            pack={pack}
                            selectedFacultySlug={annalesScope === "faculty" ? (activeFacultyObj?.slug ?? null) : null}
                            showProgress={isAuthed}
                          />
                        ))}
                      </div>
                    </section>
                  ) : null}

                  {/* Loading placeholder while faculty-scoped packs are syncing */}
                  {!packsMatchActiveFaculty ? (
                    <div
                      className="grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3"
                      aria-busy="true"
                    >
                      {[0, 1, 2].map((i) => (
                        <LoadingSkeleton
                          key={i}
                          className="h-48 w-full rounded-card-lg"
                          ariaLabel={t("common.loading")}
                        />
                      ))}
                    </div>
                  ) : null}

                  {/* Pack Cards — Externat */}
                  {externatPacks.length > 0 ? (
                    <section aria-labelledby="offers-externat-heading">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 id="offers-externat-heading" className="font-display text-h3 font-bold text-text-primary">
                          {t("packs.externatSection")}
                        </h2>
                        {externatAreFree ? (
                          <span className="rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-semibold text-success">
                            {t("packs.freeBadge")}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-meta text-text-secondary">{t("packs.externatSectionSub")}</p>
                      <div className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3">
                        {externatPacks.map((pack) => {
                          const isMatch =
                            ownedPackAccesses.some(
                              (pa) => pa.kind === "externat" && pack.yearNumber === pa.yearNumber
                            ) ||
                            (ownedPackAccesses.length === 0 &&
                              ((userYearLabel !== null && userYearLabel === pack.yearLabel) ||
                                (userYearNumber !== null && pack.yearNumber === userYearNumber)));
                          return (
                            <PackCard
                              key={pack.packKey}
                              pack={pack}
                              selectedFacultySlug={activeFacultyObj?.slug ?? null}
                              isUserMatch={isMatch}
                              matchBadgeLabel={t("packs.myYearBadge")}
                              showProgress={isAuthed}
                            />
                          );
                        })}
                      </div>
                    </section>
                  ) : null}

                  {/* Pack Cards — Résidanat */}
                  {residanatPacks.length > 0 ? (
                    <section aria-labelledby="offers-residanat-heading">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 id="offers-residanat-heading" className="font-display text-h3 font-bold text-text-primary">
                          {t("packs.residanatSection")}
                        </h2>
                        {residanatAreFree ? (
                          <span className="rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-semibold text-success">
                            {t("packs.freeBadge")}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-meta text-text-secondary">{t("packs.residanatSectionSub")}</p>
                      <div className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3">
                        {residanatPacks.map((pack) => {
                          const isMatch =
                            ownedPackAccesses.some(
                              (pa) =>
                                pa.kind === "residanat" &&
                                pack.facultyId !== null &&
                                pack.facultyId === pa.facultyId
                            ) ||
                            (ownedPackAccesses.length === 0 &&
                              ((pack.facultyId !== null && pack.facultyId === userFacultyId) ||
                                (userFacultySlug !== null && pack.packKey === `residanat-${userFacultySlug}`)));
                          return (
                            <PackCard
                              key={pack.packKey}
                              pack={pack}
                              selectedFacultySlug={activeFacultyObj?.slug ?? null}
                              isUserMatch={isMatch}
                              matchBadgeLabel={t("packs.myFacultyBadge")}
                              showProgress={isAuthed}
                            />
                          );
                        })}
                      </div>
                    </section>
                  ) : null}

                  {/* How DA checkout works — hidden in Free-Mode or on Native Android */}
                  {!allPacksFree && !isNative ? (
                    <section aria-labelledby="offers-how">
                      <h2 id="offers-how" className="font-display text-h3 font-bold text-text-primary">
                        {t("offers.jetonsTitle")}
                      </h2>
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
                  ) : null}

                  {/* Mobile-friendly 2-card comparison (only when !allPacksFree) */}
                  {!allPacksFree ? (
                    <section aria-labelledby="offers-compare">
                      <h2 id="offers-compare" className="font-display text-h3 font-bold text-text-primary">
                        {t("offers.compareTitle")}
                      </h2>
                      <div className="mt-3 grid grid-cols-1 gap-card-gap md:grid-cols-2">
                        <Card className="flex flex-col gap-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="font-display text-h3 font-bold text-text-primary">{t("offers.free")}</h3>
                            <span className="rounded-pill border border-success/40 bg-success/12 px-2.5 py-0.5 text-caption font-bold text-success">
                              0 DA
                            </span>
                          </div>
                          <ul className="flex flex-col gap-1.5 text-meta text-text-secondary">
                            <li className="flex items-start gap-2">
                              <Icon name="check" size={16} className="mt-0.5 shrink-0 text-success" />
                              <span>{t("offers.freeQuestions")}</span>
                            </li>
                            <li className="flex items-start gap-2">
                              <Icon name="check" size={16} className="mt-0.5 shrink-0 text-success" />
                              {plansLoading ? (
                                <LoadingSkeleton className="mt-0.5 h-4 w-40" ariaLabel={t("common.loading")} />
                              ) : freeAi !== null ? (
                                <span>{t("offers.aiPerDay", { n: formatNumber(freeAi, lang) })}</span>
                              ) : null}
                            </li>
                          </ul>
                        </Card>
                        <Card className="flex flex-col gap-2.5 border-accent-primary/45 bg-accent-primary/[0.04]">
                          <h3 className="font-display text-h3 font-bold text-accent-primary">
                            {t("offers.unlockedTierTitle")}
                          </h3>
                          <ul className="flex flex-col gap-1.5 text-meta text-text-primary">
                            <li className="flex items-start gap-2">
                              <Icon name="check" size={16} className="mt-0.5 shrink-0 text-accent-primary" />
                              <span className="font-medium">{t("offers.premQuestions")}</span>
                            </li>
                            <li className="flex items-start gap-2">
                              <Icon name="check" size={16} className="mt-0.5 shrink-0 text-accent-primary" />
                              {plansLoading ? (
                                <LoadingSkeleton className="mt-0.5 h-4 w-40" ariaLabel={t("common.loading")} />
                              ) : premiumAi !== null ? (
                                <span className="font-medium">
                                  {t("offers.aiPerDayPremium", { n: formatNumber(premiumAi, lang) })}
                                </span>
                              ) : null}
                            </li>
                          </ul>
                        </Card>
                      </div>
                    </section>
                  ) : null}

                  {/* Collapsible Accordion FAQ */}
                  <section aria-labelledby="offers-faq">
                    <h2 id="offers-faq" className="font-display text-h3 font-bold text-text-primary">
                      {t("offers.faqTitle")}
                    </h2>
                    <div className="mt-3 flex flex-col gap-2.5">
                      {faqs.map(([question, answer]) => (
                        <details
                          key={question}
                          className="group rounded-card border border-border bg-surface-1 px-4 py-3 shadow-card"
                        >
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-body font-semibold text-text-primary">
                            <span>{question}</span>
                            <Icon
                              name="chevronDown"
                              size={16}
                              className="shrink-0 text-text-secondary transition-transform group-open:rotate-180"
                            />
                          </summary>
                          <p className="mt-2.5 border-t border-border pt-2.5 text-meta leading-relaxed text-text-secondary">
                            {answer}
                          </p>
                        </details>
                      ))}
                    </div>
                  </section>
                </>
              )}
            </div>
          ) : null}
        </>
      ) : null}

      {/* ══════════════════════════════════════════════════════════════════ */}
      {/* TAB 2: MES PACKS & COMMANDES (Authenticated Students Only)        */}
      {/* ══════════════════════════════════════════════════════════════════ */}
      {tab === "mine" && isAuthed ? (
        <div className="flex flex-col gap-section-gap">
          {allPacksFree ? (
            <Card className="border-success/45 bg-success/[0.08]">
              <span className="inline-flex rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-bold text-success">
                {t("freeMode.badge")}
              </span>
              <p className="mt-2 font-display text-h3 font-bold text-text-primary">
                {t("freeMode.bannerTitle")}
              </p>
              <p className="mt-1 text-meta text-text-secondary">{t("freeMode.bannerDesc")}</p>
              <div className="mt-4">
                <ButtonLink href="/qcm" size="sm">
                  {t("dashboard.packLaunchQcm")}
                </ButtonLink>
              </div>
            </Card>
          ) : entitlementsRes.isLoading && !entitlementsRes.data ? (
            <LoadingSkeleton className="h-36 w-full rounded-card" ariaLabel={t("common.loading")} />
          ) : entitlementsRes.error ? (
            <ErrorState message={entitlementsRes.error} onRetry={entitlementsRes.refetch} />
          ) : (
            <Card radius="card-lg" accentTone="primary" data-entitlements>
              {isStaff ? (
                <>
                  <p className="font-display text-h3 font-bold text-text-primary">{t("premium.adminPlan")}</p>
                  <p className="mt-1 text-meta text-text-secondary">{t("premium.adminAll")}</p>
                </>
              ) : premium ? (
                <>
                  <p className="font-display text-h3 font-bold text-text-primary">
                    {activePackAccess
                      ? activePackAccess.kind === "residanat"
                        ? t("prem.previewResidanatTitle", { faculty: activePackAccess.facultyName })
                        : t("prem.previewExternatTitle", {
                            year: premium.year ?? activePackAccess.yearLabel,
                            faculty: activePackAccess.facultyName,
                          })
                      : premium.year
                        ? t("prem.statusPremium", { faculty: premium.faculty ?? "", year: premium.year })
                        : t("prem.statusPremiumNoYear")}
                  </p>
                  <p className="mt-1 text-meta text-text-secondary">
                    {t("prem.until", { date: formatDate(premium.currentPeriodEnd, lang) })}
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {activePackHref ? (
                      <ButtonLink href={activePackHref} size="sm">
                        {t("prem.openPackCta")} →
                      </ButtonLink>
                    ) : null}
                    <Button type="button" variant="outline" size="sm" onClick={() => setTab("catalog")}>
                      {t("offers.tabCatalog")}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p className="font-display text-h3 font-bold text-text-primary">{t("prem.statusFree")}</p>
                  <p className="mt-1 text-meta text-text-secondary">{t("prem.statusFreeDesc")}</p>
                  <div className="mt-4">
                    <Button type="button" onClick={() => setTab("catalog")}>
                      {t("sub.browseOffersCta")} →
                    </Button>
                  </div>
                </>
              )}
            </Card>
          )}

          {/* Referral Code Card — hidden in Free-Mode and for staff */}
          {!allPacksFree && !isStaff && ordersRes.data ? (
            <Card className="border-success/40 bg-success/5" data-referral-card>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-display text-h3 font-bold text-text-primary">
                    {t("sub.referralTitle")}
                  </h2>
                  <p className="mt-1 text-meta text-text-secondary">
                    {t("sub.referralDesc", {
                      discount: settings?.referralDiscountPercent ?? 10,
                      days: settings?.referralRewardDays ?? 15,
                      credits: settings?.referralRewardAiCredits ?? 20,
                    })}
                  </p>
                  <p className="mt-1 text-caption font-medium text-success">
                    {t("sub.referralStats", { count: ordersRes.data.referralStats.rewardedCount })}
                  </p>
                </div>
                <div className="flex flex-wrap shrink-0 items-center gap-2">
                  <code
                    data-referral-code
                    className="rounded-control border border-border bg-surface-1 px-4 py-2 font-mono text-body font-bold tracking-wider text-text-primary sm:text-h3"
                  >
                    {ordersRes.data.referralCode}
                  </code>
                  <Button type="button" size="sm" onClick={copyReferralCode} data-copy-referral-btn>
                    {copiedRef ? t("sub.referralCopied") : t("sub.referralCopy")}
                  </Button>
                </div>
              </div>
            </Card>
          ) : null}

          {/* Order History — shown when !allPacksFree OR when user has past orders */}
          {!isStaff && (!allPacksFree || pastOrders.length > 0) ? (
            <section aria-labelledby="offers-my-orders" data-my-orders>
              <h2 id="offers-my-orders" className="font-display text-h3 font-bold text-text-primary">
                {t("sub.myOrdersTitle")}
              </h2>
              {ordersRes.isLoading && !ordersRes.data ? (
                <LoadingSkeleton className="mt-3 h-28 w-full rounded-card" ariaLabel={t("common.loading")} />
              ) : ordersRes.error ? (
                <ErrorState message={ordersRes.error} onRetry={ordersRes.refetch} className="mt-3" />
              ) : pastOrders.length === 0 ? (
                <Card className="mt-3">
                  <p className="text-meta text-text-secondary">{t("sub.myOrdersEmpty")}</p>
                </Card>
              ) : (
                <ul className="mt-3 flex flex-col gap-3">
                  {pastOrders.map((order) => {
                    const statusLabel =
                      order.status === "approved"
                        ? t("sub.statusApproved")
                        : order.status === "rejected"
                          ? t("sub.statusRejected")
                          : t("sub.statusPending");
                    const paymentMethodLabel =
                      order.finalPriceDzd === 0 ||
                      order.paymentMethod === "promo_100" ||
                      order.discountReason === "free" ||
                      !order.paymentMethod
                        ? t("sub.paymentFreeOffer")
                        : order.paymentMethod === "baridimob"
                          ? "BaridiMob"
                          : order.paymentMethod === "ccp"
                            ? "CCP"
                            : order.paymentMethod === "slickpay"
                              ? t("checkout.methodSlickPay")
                              : order.paymentMethod === "edahabia_cib"
                                ? "Edahabia / CIB (Chargily)"
                                : order.paymentMethod === "activation_code"
                                  ? t("sub.paymentActivationCode")
                                  : order.paymentMethod;
                    return (
                      <Card as="li" key={order.id} className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <code className="rounded bg-surface-2 px-2 py-0.5 font-mono text-caption font-bold text-text-primary">
                              {order.orderRef}
                            </code>
                            <span className="font-semibold text-text-primary">
                              {order.packSlug}
                              {order.facultyName ? ` · ${order.facultyName}` : ""}
                            </span>
                            <span className="text-caption text-text-secondary">
                              (
                              {order.duration === "1y"
                                ? t("checkout.dur1y")
                                : order.duration === "3m"
                                  ? t("checkout.dur3m")
                                  : t("checkout.dur1m")}
                              )
                            </span>
                          </div>
                          <span
                            className={cx(
                              "rounded-pill px-2.5 py-0.5 text-caption font-semibold",
                              order.status === "approved"
                                ? "bg-success/15 text-success"
                                : order.status === "rejected"
                                  ? "bg-danger/15 text-danger"
                                  : "bg-warning/15 text-warning"
                            )}
                          >
                            {statusLabel}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-text-secondary">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold tabular-nums text-text-primary">
                              {formatNumber(order.finalPriceDzd, lang)} DA
                              {order.discountDzd > 0 ? (
                                <span className="ml-2 text-caption font-normal text-success">
                                  (-{formatNumber(order.discountDzd, lang)} DA)
                                </span>
                              ) : null}
                            </span>
                            <span aria-hidden className="text-text-tertiary">·</span>
                            <span className="text-caption text-text-secondary" data-order-payment-method>
                              {paymentMethodLabel}
                            </span>
                            {order.providerCheckoutId ? (
                              <>
                                <span aria-hidden className="text-text-tertiary">·</span>
                                <code
                                  data-order-provider-id
                                  className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-text-secondary"
                                >
                                  {order.paymentMethod === "slickpay" ? "ID Slick-Pay" : "ID"} :{" "}
                                  {order.providerCheckoutId}
                                </code>
                              </>
                            ) : null}
                          </div>
                          <span className="text-caption text-text-tertiary">
                            {formatDate(order.createdAt, lang)}
                          </span>
                        </div>
                        {order.decisionNote ? (
                          <p className="text-caption text-text-tertiary">{order.decisionNote}</p>
                        ) : null}
                      </Card>
                    );
                  })}
                </ul>
              )}
            </section>
          ) : null}

          {/* Activation Code Card — hidden in Free-Mode and for staff */}
          {!allPacksFree && !isStaff ? (
            <section aria-labelledby="offers-activation-codes">
              <h2 id="offers-activation-codes" className="font-display text-h3 font-bold text-text-primary">
                {t("prem.codesTitle")}
              </h2>
              <div className="mt-3">
                <ActivationCodeCard onRedeemed={handleCodeRedeemed} />
              </div>
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  if (isAuthed) {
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
    <div className="flex min-h-dvh flex-col bg-background">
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
    </div>
  );
}

export default function OffersPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-dvh flex-col bg-background">
          <main className="mx-auto w-full max-w-6xl flex-1 px-card-padding py-section-gap">
            <LoadingSkeleton className="h-44 w-full rounded-card-lg" />
          </main>
        </div>
      }
    >
      <OffersPageContent />
    </Suspense>
  );
}
