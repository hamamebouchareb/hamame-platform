"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { cx } from "@/lib/cx";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useResetCountdown, type LiveAiCredits } from "@/lib/ai-credits-ui";
import { useAllPaidPacksFree } from "@/lib/pack-free-mode";
import { ButtonLink } from "@/components/Button";

/**
 * Shown once the student's AI credits are spent: when they come back (live countdown)
 * and one way to get more (Packs). Pass `resetAt` or `credits` when the caller already
 * knows the reset time (429 details, live sync) to skip the GET /api/ai/credits.
 */
export function AiUpgradePrompt({
  className,
  resetAt,
  credits,
}: {
  className?: string;
  resetAt?: string | null;
  credits?: LiveAiCredits | null;
}) {
  const { t, lang } = useLanguage();
  const { user } = useAuth();
  const isAdmin = Boolean(user?.roles?.some((r) => r === "admin" || r === "super_admin"));
  const allPaidPacksFree = useAllPaidPacksFree() && !isAdmin;
  const knownResetAt = resetAt ?? credits?.resetAt ?? null;
  const [fetchedResetAt, setFetchedResetAt] = useState<string | null>(null);

  useEffect(() => {
    if (knownResetAt) return;
    let cancelled = false;
    apiFetch<{ resetAt?: string }>("/ai/credits")
      .then((data) => {
        if (!cancelled) setFetchedResetAt(data.resetAt ?? null);
      })
      .catch(() => {
        // The countdown is a nicety; the prompt still renders without it.
      });
    return () => {
      cancelled = true;
    };
  }, [knownResetAt]);

  const countdown = useResetCountdown(knownResetAt ?? fetchedResetAt, lang);

  return (
    <div className={cx("rounded-card border border-accent-secondary/40 bg-surface-2 p-4 shadow-glow-secondary", className)}>
      <p className="font-display text-body font-semibold text-text-primary">{t("aiUpgrade.title")}</p>
      {countdown ? (
        <p className="mt-1 text-meta font-medium tabular-nums text-accent-soft" aria-live="polite">
          {t("aiUpgrade.resetsIn", { time: countdown })}
        </p>
      ) : null}
      <p className="mt-1 text-meta text-text-secondary">
        {allPaidPacksFree ? t("aiUpgrade.packsDescFreeMode") : t("aiUpgrade.packsDesc")}
      </p>
      <ButtonLink href="/offres" accent="secondary" width="full" className="mt-3">
        {allPaidPacksFree ? t("freeMode.claimFreePackCta") : t("aiUpgrade.viewPacks")}
      </ButtonLink>
    </div>
  );
}
