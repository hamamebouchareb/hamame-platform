"use client";

import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import type { LiveAiCredits } from "@/lib/ai-credits-ui";

/** Live AI credit balance: "✦ Illimité" for staff, otherwise remaining / daily plus a +N bonus badge. */
export function AiCreditsPill({
  credits,
  size = "md",
  className,
}: {
  credits: LiveAiCredits;
  size?: "sm" | "md";
  className?: string;
}) {
  const { t } = useLanguage();
  const sizing = size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-3 py-1.5 text-caption";

  if (credits.isUnlimited) {
    return (
      <span
        className={cx(
          "inline-flex items-center gap-1 rounded-pill border border-accent-primary/40 bg-accent-primary/10 font-semibold text-accent-soft",
          sizing,
          className
        )}
      >
        <span aria-hidden>✦</span>
        {t("aiCredits.unlimited")}
      </span>
    );
  }

  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 rounded-pill border border-border bg-surface-1 font-semibold tabular-nums text-text-primary",
        sizing,
        className
      )}
    >
      <span>
        <span aria-hidden>✦ </span>
        {credits.remainingToday} / {credits.dailyAllowance}
      </span>
      {credits.purchasedCredits > 0 ? (
        <span className="rounded-pill bg-success/15 px-1.5 text-success">+{credits.purchasedCredits}</span>
      ) : null}
    </span>
  );
}
