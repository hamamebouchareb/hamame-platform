"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  ActivationCodeCard,
  Button,
  ButtonLink,
  Card,
  ErrorState,
  LoadingSkeleton,
  PageShell,
} from "@/components";
import type { Entitlements, PackOrderSummary, PricingSettings } from "@/lib/types";

interface MyOrdersResponse {
  referralCode: string;
  referralStats: { rewardedCount: number };
  pricingSettings: PricingSettings;
  orders: PackOrderSummary[];
}

function formatDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleDateString(localeFor(lang), { dateStyle: "medium" });
}

function fmtDzd(value: number, lang: UiLanguage): string {
  return `${new Intl.NumberFormat(localeFor(lang)).format(value)} DA`;
}

export default function SubscriptionPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();
  const canFetch = isHydrated && !!user;
  const isStaff = user?.roles.some((role) => role === "admin" || role === "super_admin") ?? false;

  const [entitlements, setEntitlements] = useState<Entitlements | null>(null);
  const [ordersData, setOrdersData] = useState<MyOrdersResponse | null>(null);
  const [contacts, setContacts] = useState<{
    whatsapp?: string | null;
    telegram?: string | null;
    instagram?: string | null;
    facebook?: string | null;
  }>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [copiedRef, setCopiedRef] = useState(false);

  const load = useCallback(async () => {
    const ent = await apiFetch<Entitlements>("/subscriptions/me/entitlements");
    const orders = await apiFetch<MyOrdersResponse>("/packs/orders/me");
    const wallet = await apiFetch<{
      contacts?: {
        whatsapp?: string | null;
        telegram?: string | null;
        instagram?: string | null;
        facebook?: string | null;
      };
    }>("/wallet").catch(() => ({ contacts: {} }));
    setEntitlements(ent);
    setOrdersData(orders);
    setContacts(wallet.contacts ?? {});
  }, []);

  useEffect(() => {
    if (!canFetch) return;
    let cancelled = false;
    (async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        await load();
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : t("auth.genericError"));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canFetch, load, t]);

  function copyReferralCode() {
    if (!ordersData?.referralCode) return;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(ordersData.referralCode).catch(() => {});
      setCopiedRef(true);
      setTimeout(() => setCopiedRef(false), 2000);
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

  const settings = ordersData?.pricingSettings;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      title={t("nav.subscription")}
      loadingLabel={t("billing.loading")}
    >
      {isLoading && (
        <LoadingSkeleton className="mt-section-gap h-40 w-full rounded-card" ariaLabel={t("billing.loadingSub")} />
      )}
      {loadError && <ErrorState message={loadError} onRetry={() => void load()} className="mt-section-gap" />}

      {entitlements && (
        <div className="mt-section-gap flex flex-col gap-section-gap">
          {/* 1. Active Pack Status */}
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
                <p className="mt-1 text-meta text-text-secondary">
                  {t("prem.until", { date: formatDate(premium.currentPeriodEnd, lang) })}
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {activePackHref ? (
                    <ButtonLink href={activePackHref} size="sm">
                      {t("prem.openPackCta")} →
                    </ButtonLink>
                  ) : null}
                  <ButtonLink href="/offres" variant="outline" size="sm">
                    {t("sub.browseOffersCta")}
                  </ButtonLink>
                </div>
              </>
            ) : (
              <>
                <p className="font-display text-h3 font-bold text-text-primary">{t("prem.statusFree")}</p>
                <p className="mt-1 text-meta text-text-secondary">{t("prem.statusFreeDesc")}</p>
                <div className="mt-4">
                  <ButtonLink href="/offres">{t("sub.browseOffersCta")} →</ButtonLink>
                </div>
              </>
            )}
          </Card>

          {/* 2. Student Personal Referral Code (Parrainage) */}
          {!isStaff && ordersData ? (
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
                    {t("sub.referralStats", { count: ordersData.referralStats.rewardedCount })}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <code
                    data-referral-code
                    className="rounded-control border border-border bg-surface-1 px-4 py-2 font-mono text-h3 font-bold tracking-wider text-text-primary"
                  >
                    {ordersData.referralCode}
                  </code>
                  <Button type="button" size="sm" onClick={copyReferralCode} data-copy-referral-btn>
                    {copiedRef ? t("sub.referralCopied") : t("sub.referralCopy")}
                  </Button>
                </div>
              </div>
            </Card>
          ) : null}

          {/* 3. My Pack Orders (Pending / Approved / Rejected) */}
          {!isStaff && ordersData ? (
            <section aria-labelledby="my-orders-heading" data-my-orders>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="my-orders-heading" className="font-display text-h3 font-bold text-text-primary">
                  {t("sub.myOrdersTitle")}
                </h2>
                <Link href="/offres" className="text-meta font-semibold text-accent-primary hover:underline">
                  {t("sub.browseOffersCta")} →
                </Link>
              </div>

              {ordersData.orders.length === 0 ? (
                <Card className="mt-3">
                  <p className="text-meta text-text-secondary">{t("sub.myOrdersEmpty")}</p>
                </Card>
              ) : (
                <ul className="mt-3 flex flex-col gap-3">
                  {ordersData.orders.map((order) => {
                    const statusLabel =
                      order.status === "approved"
                        ? t("sub.statusApproved")
                        : order.status === "rejected"
                          ? t("sub.statusRejected")
                          : t("sub.statusPending");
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
                              ({order.duration === "1y" ? t("checkout.dur1y") : order.duration === "3m" ? t("checkout.dur3m") : t("checkout.dur1m")})
                            </span>
                          </div>
                          <span
                            className={cx(
                              "rounded-pill px-2.5 py-0.5 text-caption font-semibold",
                              order.status === "approved"
                                ? "bg-success/15 text-success"
                                : order.status === "rejected"
                                  ? "bg-danger/15 text-danger"
                                  : "bg-accent-primary/15 text-accent-primary"
                            )}
                          >
                            {statusLabel}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-text-secondary">
                          <span className="tabular-nums font-semibold text-text-primary">
                            {fmtDzd(order.finalPriceDzd, lang)}
                            {order.discountDzd > 0 ? (
                              <span className="ml-2 text-caption font-normal text-success">
                                (-{fmtDzd(order.discountDzd, lang)})
                              </span>
                            ) : null}
                          </span>
                          <span className="text-caption text-text-tertiary">
                            {formatDate(order.createdAt, lang)}
                          </span>
                        </div>
                        {order.groupMemberEmails && order.groupMemberEmails.length > 0 ? (
                          <p className="text-caption text-text-secondary">
                            Groupe ({order.groupMemberEmails.length} étudiants) :{" "}
                            {order.groupMemberEmails.map((m) => m.email).join(", ")}
                          </p>
                        ) : null}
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

          {/* 4. Prepaid Activation Code */}
          {!isStaff ? (
            <section aria-labelledby="premium-codes">
              <h2 id="premium-codes" className="font-display text-h3 font-bold text-text-primary">
                {t("prem.codesTitle")}
              </h2>
              <div className="mt-4">
                <ActivationCodeCard onRedeemed={() => void load()} contacts={contacts} />
              </div>
            </section>
          ) : null}
        </div>
      )}
    </PageShell>
  );
}
