"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { apiFetch, ApiError } from "@/lib/api";
import { useIsNativeApp } from "@/lib/capacitor";
import { cx } from "@/lib/cx";
import {
  ActivationCodeCard,
  Button,
  ButtonLink,
  Card,
  ErrorState,
  LoadingSkeleton,
  PageShell,
  PromoCodeCard,
  Select,
} from "@/components";
import type { Entitlements, Faculty, PremiumOffer, Year } from "@/lib/types";

// Premium is bought with wallet jetons for one faculty-year (offers and
// prices come from GET /api/wallet). Activation and promo codes still work.

function formatDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleDateString(localeFor(lang), { dateStyle: "medium" });
}

function formatNumber(value: number, lang: UiLanguage): string {
  return new Intl.NumberFormat(localeFor(lang)).format(value);
}

type YearKind = { kind: "externat"; yearNumber: number } | { kind: "residanat" };

function classifyPackYear(label: string | null | undefined): YearKind | null {
  if (!label) return null;
  const trimmed = label.trim();
  if (/^r[ée]sidanat$/i.test(trimmed)) return { kind: "residanat" };
  const en = /^year\s*([1-6])$/i.exec(trimmed);
  if (en) return { kind: "externat", yearNumber: Number(en[1]) };
  const fr = /^([1-6])\s*(?:ère|ere|ème|eme|e)?\s*ann[ée]e$/i.exec(trimmed);
  if (fr) return { kind: "externat", yearNumber: Number(fr[1]) };
  return null;
}

function yearLabelsMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const ca = classifyPackYear(a);
  const cb = classifyPackYear(b);
  if (!ca || !cb || ca.kind !== cb.kind) return false;
  if (ca.kind === "residanat") return true;
  return cb.kind === "externat" && ca.yearNumber === cb.yearNumber;
}

export default function SubscriptionPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();
  const isNative = useIsNativeApp();
  const canFetch = isHydrated && !!user;
  // Admin/super_admin: the backend resolves an unrestricted Premium scope
  // (entitlements.ts), so the buy/activate sections below are noise — hide them.
  const isStaff = user?.roles.some((role) => role === "admin" || role === "super_admin") ?? false;

  const [entitlements, setEntitlements] = useState<Entitlements | null>(null);
  const [defaultOffers, setDefaultOffers] = useState<PremiumOffer[]>([]);
  const [offers, setOffers] = useState<PremiumOffer[]>([]);
  const [packPricingMeta, setPackPricingMeta] = useState<{
    yearId: string;
    packKey: string;
    facultySlug: string;
    accessMode: "free" | "premium" | "hidden";
    isCustomized: boolean;
  } | null>(null);
  const [balance, setBalance] = useState(0);
  const [contacts, setContacts] = useState<{
    whatsapp?: string | null;
    telegram?: string | null;
    instagram?: string | null;
    facebook?: string | null;
  }>({});
  const [faculties, setFaculties] = useState<Faculty[]>([]);
  const [years, setYears] = useState<Year[]>([]);
  const [facultyId, setFacultyId] = useState("");
  const [yearId, setYearId] = useState("");
  const [pendingYearLabel, setPendingYearLabel] = useState<string | null>(null);
  const queryAppliedRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [busyOfferId, setBusyOfferId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string; topUp?: boolean } | null>(null);

  const load = useCallback(async () => {
    const ent = await apiFetch<Entitlements>("/subscriptions/me/entitlements");
    const wallet = await apiFetch<{
      balance: number;
      premiumOffers: PremiumOffer[];
      contacts?: {
        whatsapp?: string | null;
        telegram?: string | null;
        instagram?: string | null;
        facebook?: string | null;
      };
    }>("/wallet");
    const facultyData = await apiFetch<{ faculties: Faculty[] }>("/faculties?selectable=true");
    const selectableFaculties = facultyData.faculties.filter((f) => f.slug.startsWith("fac-"));
    setEntitlements(ent);
    setDefaultOffers(wallet.premiumOffers);
    setOffers(wallet.premiumOffers);
    setBalance(wallet.balance);
    setContacts(wallet.contacts ?? {});
    setFaculties(selectableFaculties);
    return { ent, selectableFaculties };
  }, []);

  useEffect(() => {
    if (!canFetch) return;
    let cancelled = false;
    (async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const { ent, selectableFaculties } = await load();
        if (cancelled) return;
        const params =
          typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
        const qFacultyId = !queryAppliedRef.current ? params?.get("facultyId") ?? null : null;
        const qYearLabel = !queryAppliedRef.current ? params?.get("yearLabel") ?? null : null;
        queryAppliedRef.current = true;

        const validQueryFac =
          qFacultyId && selectableFaculties.some((f) => f.id === qFacultyId) ? qFacultyId : null;
        const initialFacId = validQueryFac ?? ent.premium?.facultyId ?? user?.facultyId ?? "";
        const isSelectableInitial = selectableFaculties.some((f) => f.id === initialFacId);
        setFacultyId(isSelectableInitial ? initialFacId : "");
        if (qYearLabel) {
          setPendingYearLabel(qYearLabel);
          setYearId("");
        } else {
          setYearId(ent.premium?.yearId ?? user?.yearId ?? "");
        }
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : t("auth.genericError"));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canFetch, load, t, user?.facultyId, user?.yearId]);

  useEffect(() => {
    if (!facultyId) return;
    let cancelled = false;
    apiFetch<{ years: Year[] }>(`/faculties/${facultyId}/years`)
      .then((data) => {
        if (cancelled) return;
        const packYears = data.years.filter(
          (y) => (y.track === "medecine" || !y.track) && classifyPackYear(y.label) !== null
        );
        setYears(packYears);
        if (pendingYearLabel) {
          const matched = packYears.find((y) => yearLabelsMatch(y.label, pendingYearLabel));
          if (matched) setYearId(matched.id);
          setPendingYearLabel(null);
        }
      })
      .catch(() => {
        if (!cancelled) setYears([]);
      });
    return () => {
      cancelled = true;
    };
  }, [facultyId, pendingYearLabel]);

  useEffect(() => {
    let cancelled = false;
    if (!canFetch || !yearId) {
      Promise.resolve().then(() => {
        if (cancelled) return;
        setPackPricingMeta(null);
        setOffers(defaultOffers);
      });
      return () => {
        cancelled = true;
      };
    }
    apiFetch<{
      yearId: string;
      packKey: string;
      facultySlug: string;
      accessMode: "free" | "premium" | "hidden";
      isCustomized: boolean;
      premiumOffers: PremiumOffer[];
    }>(`/wallet/pack-pricing?yearId=${encodeURIComponent(yearId)}`)
      .then((res) => {
        if (cancelled) return;
        setPackPricingMeta({
          yearId: res.yearId,
          packKey: res.packKey,
          facultySlug: res.facultySlug,
          accessMode: res.accessMode,
          isCustomized: res.isCustomized,
        });
        setOffers(res.premiumOffers);
      })
      .catch(() => {
        if (cancelled) return;
        setPackPricingMeta(null);
        setOffers(defaultOffers);
      });
    return () => {
      cancelled = true;
    };
  }, [canFetch, yearId, defaultOffers]);

  function changeFaculty(id: string) {
    setFacultyId(id);
    setYearId("");
    setYears([]);
    setPackPricingMeta(null);
  }

  async function refresh() {
    try {
      await load();
    } catch {
      // The notice from the action that triggered this refresh stays visible.
    }
  }

  async function retryLoad() {
    setLoadError(null);
    setIsLoading(true);
    try {
      const { ent } = await load();
      setFacultyId(ent.premium?.facultyId ?? user?.facultyId ?? "");
      setYearId(ent.premium?.yearId ?? user?.yearId ?? "");
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setIsLoading(false);
    }
  }

  async function buy(offer: PremiumOffer) {
    setNotice(null);
    if (!yearId) {
      setNotice({ kind: "error", text: t("prem.pickYear") });
      return;
    }
    setBusyOfferId(offer.id);
    try {
      const result = await apiFetch<{ subscription: { currentPeriodEnd: string } }>("/wallet/premium", {
        method: "POST",
        body: JSON.stringify({ offerId: offer.id, yearId }),
      });
      setNotice({ kind: "success", text: t("prem.bought", { date: formatDate(result.subscription.currentPeriodEnd, lang) }) });
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === "INSUFFICIENT_JETONS") {
        setNotice({
          kind: "error",
          text: t("prem.insufficient", { price: offer.priceJetons, balance: Number(err.details?.balance ?? balance) }),
          topUp: true,
        });
      } else if (err instanceof ApiError && err.code === "PREMIUM_OTHER_YEAR") {
        const until = typeof err.details?.currentPeriodEnd === "string" ? err.details.currentPeriodEnd : null;
        setNotice({ kind: "error", text: t("prem.otherYear", { date: until ? formatDate(until, lang) : "—" }) });
      } else {
        setNotice({ kind: "error", text: err instanceof ApiError ? err.message : t("auth.genericError") });
      }
    } finally {
      setBusyOfferId(null);
    }
  }

  const premium = entitlements?.premium ?? null;
  const activePackAccess = premium?.packAccess ?? null;
  const activePackHref = useMemo(() => {
    if (!activePackAccess) return null;
    if (activePackAccess.kind === "externat") {
      return `/qcm/packs/${activePackAccess.packKey}?faculty=${encodeURIComponent(activePackAccess.facultySlug)}`;
    }
    return `/qcm/packs/${activePackAccess.packKey}`;
  }, [activePackAccess]);

  const selectedFacultyObj = faculties.find((f) => f.id === facultyId) ?? null;
  const selectedYearObj = years.find((y) => y.id === yearId) ?? null;
  const selectedYearKind = classifyPackYear(selectedYearObj?.label);
  const monthlyOffer = offers.find((offer) => offer.durationDays <= 31);

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      title={t("nav.subscription")}
      loadingLabel={t("billing.loading")}
    >
      {isLoading && <LoadingSkeleton className="mt-section-gap h-40 w-full rounded-card" ariaLabel={t("billing.loadingSub")} />}
      {loadError && <ErrorState message={loadError} onRetry={() => void retryLoad()} className="mt-section-gap" />}

      {entitlements && (
        <div className="mt-section-gap flex flex-col gap-section-gap">
          <Card radius="card-lg" accentTone="primary" data-entitlements>
            {isStaff && premium ? (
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
                <p className="mt-1 text-meta text-text-secondary">{t("prem.until", { date: formatDate(premium.currentPeriodEnd, lang) })}</p>
                {activePackHref && (
                  <div className="mt-3">
                    <ButtonLink href={activePackHref} size="sm">
                      {t("prem.openPackCta")} →
                    </ButtonLink>
                  </div>
                )}
                {!premium.yearId && (
                  <p className="mt-1 text-meta text-text-secondary">
                    {t("prem.statusPremiumNoYear")}
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="font-display text-h3 font-bold text-text-primary">{t("prem.statusFree")}</p>
                <p className="mt-1 text-meta text-text-secondary">
                  {t("prem.statusFreeDesc")}
                </p>
              </>
            )}
            {!isStaff && (
              <Link href="/offres" className="mt-3 inline-block text-meta font-semibold text-accent-primary hover:underline">
                {t("prem.compareLink")} →
              </Link>
            )}
          </Card>

          {!isStaff && !isNative && (
            <section aria-labelledby="premium-offers">
            <h2 id="premium-offers" className="font-display text-h3 font-bold text-text-primary">
              {t("prem.offersTitle")}
            </h2>
            <p className="mt-1 text-meta text-text-secondary">{t("prem.offersDesc")}</p>

            <Card className="mt-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Select id="premium-faculty" label={t("prem.faculty")} value={facultyId} onChange={(e) => changeFaculty(e.target.value)}>
                  <option value="">—</option>
                  {faculties.map((faculty) => (
                    <option key={faculty.id} value={faculty.id}>
                      {faculty.name}
                    </option>
                  ))}
                </Select>
                <Select
                  id="premium-year"
                  label={t("prem.year")}
                  value={yearId}
                  onChange={(e) => setYearId(e.target.value)}
                  disabled={!facultyId}
                >
                  <option value="">—</option>
                  {years.map((year) => (
                    <option key={year.id} value={year.id}>
                      {year.label}
                    </option>
                  ))}
                </Select>
              </div>
              {selectedFacultyObj && selectedYearObj && selectedYearKind ? (
                <div
                  data-unlocked-pack-preview
                  className="mt-4 rounded-control border border-accent-primary/35 bg-accent-primary/10 px-4 py-3"
                >
                  <p className="text-caption font-semibold uppercase tracking-wide text-accent-soft">
                    {t("prem.previewTitle")}
                  </p>
                  <p className="mt-1 font-display text-body font-semibold text-text-primary">
                    {selectedYearKind.kind === "residanat"
                      ? t("prem.previewResidanatTitle", { faculty: selectedFacultyObj.name })
                      : t("prem.previewExternatTitle", {
                          year: selectedYearObj.label,
                          faculty: selectedFacultyObj.name,
                        })}
                  </p>
                  <p className="mt-0.5 text-meta text-text-secondary">
                    {selectedYearKind.kind === "residanat"
                      ? t("prem.previewResidanatDesc")
                      : t("prem.previewExternatDesc")}
                  </p>
                </div>
              ) : null}
              <p className="mt-3 text-caption text-text-secondary">{t("prem.freeAnnalesNote")}</p>
              <p className="mt-1 text-caption text-text-tertiary">{t("prem.extendNote")}</p>
            </Card>

            <p className="mt-4 text-meta font-medium text-text-primary">
              {t("prem.balance", { n: formatNumber(balance, lang) })} ·{" "}
              <Link href="/wallet" className="font-semibold text-accent-primary hover:underline">
                {t("prem.topUp")}
              </Link>
            </p>

            {notice && (
              <div
                role={notice.kind === "error" ? "alert" : "status"}
                className={cx(
                  "mt-3 flex flex-wrap items-center justify-between gap-3 rounded-control border px-4 py-3 text-meta font-medium",
                  notice.kind === "success" ? "border-success text-text-primary" : "border-danger text-danger"
                )}
              >
                <span>{notice.text}</span>
                {notice.topUp && (
                  <ButtonLink href="/wallet" size="sm">
                    {t("prem.topUp")}
                  </ButtonLink>
                )}
              </div>
            )}

            {packPricingMeta?.accessMode === "free" ? (
              <Card
                data-pack-already-free
                className="mt-4 border-success/50 bg-success/10"
              >
                <p className="font-display text-body font-semibold text-success">
                  {t("prem.packAlreadyFreeTitle")}
                </p>
                <p className="mt-1 text-meta text-text-secondary">
                  {t("prem.packAlreadyFreeDesc")}
                </p>
                <div className="mt-3">
                  <ButtonLink
                    href={
                      packPricingMeta.packKey.startsWith("externat-")
                        ? `/qcm/packs/${packPricingMeta.packKey}?faculty=${encodeURIComponent(packPricingMeta.facultySlug)}`
                        : `/qcm/packs/${packPricingMeta.packKey}`
                    }
                    size="sm"
                  >
                    {t("prem.openPackCta")} →
                  </ButtonLink>
                </div>
              </Card>
            ) : packPricingMeta?.accessMode === "hidden" ? (
              <Card className="mt-4 border-border bg-surface-2">
                <p className="text-meta text-text-secondary">{t("prem.packHiddenDesc")}</p>
              </Card>
            ) : (
            <ul className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-3" data-premium-offers>
              {offers.map((offer) => {
                const months = Math.max(Math.round(offer.durationDays / 30), 1);
                const saving =
                  monthlyOffer && offer.id !== monthlyOffer.id
                    ? Math.round((1 - offer.priceJetons / (monthlyOffer.priceJetons * months)) * 100)
                    : 0;
                return (
                  <Card
                    as="li"
                    key={offer.id}
                    className={cx("relative flex flex-col gap-2", offer.badge === "recommended" && "border-accent-primary")}
                  >
                    {offer.badge && (
                      <span className="absolute -top-3 left-4 rounded-full bg-accent-primary px-3 py-0.5 text-caption font-semibold text-on-accent">
                        {offer.badge === "recommended" ? t("wal.badgeRecommended") : t("wal.badgeBestValue")}
                      </span>
                    )}
                    <p className="font-display text-h3 font-bold text-text-primary">{offer.label}</p>
                    <p className="text-meta text-text-secondary">{t("prem.days", { n: offer.durationDays })}</p>
                    <p className="font-display text-h2 font-bold text-text-primary">
                      {formatNumber(offer.priceJetons, lang)}{" "}
                      <span className="text-body font-semibold text-text-secondary">{t("wal.unit")}</span>
                    </p>
                    <p className="text-meta text-text-secondary">
                      {formatNumber(offer.priceDzd, lang)} DA · {t("prem.perMonth", { n: formatNumber(Math.round(offer.priceDzd / months), lang) })}
                      {saving > 0 ? ` · −${saving}%` : ""}
                    </p>
                    <Button
                      width="full"
                      className="mt-auto"
                      disabled={busyOfferId !== null}
                      onClick={() => void buy(offer)}
                    >
                      {busyOfferId === offer.id ? t("prem.buying") : t("prem.buy", { n: offer.priceJetons })}
                    </Button>
                  </Card>
                );
              })}
            </ul>
            )}
            </section>
          )}

          {!isStaff && (
            <section aria-labelledby="premium-codes">
            <h2 id="premium-codes" className="font-display text-h3 font-bold text-text-primary">
              {t("prem.codesTitle")}
            </h2>
            <div className="mt-4 flex flex-col gap-card-gap">
              <ActivationCodeCard onRedeemed={() => void refresh()} contacts={contacts} />
              <PromoCodeCard onRedeemed={() => void refresh()} />
            </div>
          </section>
            )}
        </div>
      )}
    </PageShell>
  );
}
