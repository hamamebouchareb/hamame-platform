"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { apiFetch } from "@/lib/api";
import { showRewardedQcmAd } from "@/lib/admob";
import { useIsNativeApp } from "@/lib/capacitor";
import { cx } from "@/lib/cx";
import { useToast } from "@/components/Toast";
import type { Entitlements } from "@/lib/types";

interface AdRewardStatus {
  todayAdsWatched: number;
  maxAdsPerDay: number;
  bonusQuestionsPerAd: number;
  bonusQuestionsToday: number;
}

export interface RewardedQcmAdCardProps {
  refreshKey?: number;
  onRewarded?: () => void;
  className?: string;
}

/**
 * Opt-in AdMob Rewarded Video card (+15 bonus QCMs per ad, max 4/day).
 * Renders ONLY inside the native Capacitor Android shell for free-tier users —
 * never shown on web browsers, never shown to Premium/Admin users, and never
 * interrupts an active QCM session.
 */
export function RewardedQcmAdCard({ refreshKey = 0, onRewarded, className }: RewardedQcmAdCardProps) {
  const { user } = useAuth();
  const { t } = useLanguage();
  const toast = useToast();
  const isNative = useIsNativeApp();

  const [status, setStatus] = useState<AdRewardStatus | null>(null);
  const [isFreeTier, setIsFreeTier] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isNative || !user) return;
    let cancelled = false;
    Promise.all([
      apiFetch<Entitlements>("/subscriptions/me/entitlements"),
      apiFetch<AdRewardStatus>("/ads/reward-status"),
    ])
      .then(([ent, adStatus]) => {
        if (cancelled) return;
        setIsFreeTier(!ent.premium && !ent.dailyQuestions.isUnlimited);
        setStatus(adStatus);
      })
      .catch(() => {
        if (!cancelled) setStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isNative, user, refreshKey]);

  if (!isNative || !user || !isFreeTier || !status) {
    return null;
  }

  const capReached = status.todayAdsWatched >= status.maxAdsPerDay;

  async function handleWatchAd() {
    if (!user || !status || busy || capReached) return;
    setBusy(true);
    setError(null);
    const baseline = status.todayAdsWatched;
    try {
      const earned = await showRewardedQcmAd(user.id);
      if (!earned) return;

      // Poll SSV status briefly while Google's server-side callback lands.
      let updated = status;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 500 : 900));
        const next = await apiFetch<AdRewardStatus>("/ads/reward-status");
        updated = next;
        if (next.todayAdsWatched > baseline) break;
      }

      // Dev/test fallback: only active if backend ALLOW_TEST_AD_REWARDS=true.
      if (updated.todayAdsWatched <= baseline) {
        try {
          updated = await apiFetch<AdRewardStatus>("/ads/test-grant", {
            method: "POST",
            body: JSON.stringify({}),
          });
        } catch {
          // Production disables /test-grant (404) — ignore silently.
        }
      }

      setStatus(updated);
      if (updated.todayAdsWatched > baseline) {
        toast.success({ title: t("adReward.granted", { n: updated.bonusQuestionsPerAd }) });
        onRewarded?.();
      }
    } catch {
      setError(t("adReward.error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label={t("adReward.title")}
      data-testid="rewarded-qcm-ad-card"
      className={cx(
        "flex flex-wrap items-center justify-between gap-3 rounded-control border border-border bg-surface-2 px-4 py-3",
        className
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="text-meta font-semibold text-text-primary">{t("adReward.title")}</p>
        <p className="mt-0.5 text-caption text-text-secondary">
          {capReached
            ? t("adReward.maxReached", { max: status.maxAdsPerDay })
            : t("adReward.desc", { used: status.todayAdsWatched, max: status.maxAdsPerDay })}
        </p>
        {error ? (
          <p role="alert" className="mt-1 text-caption text-danger">
            {error}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        disabled={busy || capReached}
        onClick={() => void handleWatchAd()}
        className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-pill bg-accent-primary px-4 text-meta font-semibold text-on-accent transition hover:brightness-110 disabled:opacity-50"
      >
        {busy ? t("adReward.loading") : t("adReward.cta")}
      </button>
    </section>
  );
}
