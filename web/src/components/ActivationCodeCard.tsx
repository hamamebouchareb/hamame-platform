"use client";

import { useState } from "react";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api";
import { invalidateApiResourceCache } from "@/lib/useApiResource";
import { useIsNativeApp } from "@/lib/capacitor";
import { useLanguage } from "@/context/LanguageContext";
import { useToast } from "@/components/Toast";
import { cx } from "@/lib/cx";

interface UnlockedInfo {
  faculty: string;
  year: string;
  grantedDays?: number;
  currentPeriodEnd?: string;
}

/**
 * "Activer un code" — single-use activation-code redemption (FR-65/BR-18), shown
 * next to the upgrade prompt. Success shows the unlocked faculty-year, granted
 * duration, and new expiry date; API error messages surface verbatim.
 * `onRedeemed` lets the parent refresh its subscription state.
 */
export interface ActivationContacts {
  whatsapp?: string | null;
  telegram?: string | null;
  instagram?: string | null;
  facebook?: string | null;
}

export function ActivationCodeCard({
  onRedeemed,
  contacts,
  className,
}: {
  onRedeemed?: () => void;
  contacts?: ActivationContacts;
  className?: string;
}) {
  const toast = useToast();
  const { t, lang } = useLanguage();
  const isNative = useIsNativeApp();
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState<UnlockedInfo | null>(null);

  async function handleSubmit() {
    const normalized = code.trim();
    if (!normalized) return;
    setError(null);
    setSubmitting(true);
    try {
      const data = await apiFetch<{
        unlocked: { faculty: string; year: string };
        grantedDays?: number;
        currentPeriodEnd?: string;
        message: string;
      }>("/activation-codes/redeem", {
        method: "POST",
        body: JSON.stringify({ code: normalized }),
      });
      setUnlocked({
        faculty: data.unlocked.faculty,
        year: data.unlocked.year,
        grantedDays: data.grantedDays,
        currentPeriodEnd: data.currentPeriodEnd,
      });
      setCode("");
      invalidateApiResourceCache("/packs");
      invalidateApiResourceCache("/subscriptions/me");
      invalidateApiResourceCache("/subscriptions/me/entitlements");
      toast.success({ title: t("activation.success") });
      onRedeemed?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("activation.fail"));
    } finally {
      setSubmitting(false);
    }
  }

  const locale = lang === "en" ? "en-GB" : "fr-FR";
  const formattedEndDate = unlocked?.currentPeriodEnd
    ? new Date(unlocked.currentPeriodEnd).toLocaleDateString(locale)
    : null;

  return (
    <section
      aria-label={t("activation.title")}
      className={cx("rounded-card border border-border bg-surface-1 p-card-padding shadow-card", className)}
    >
      <h2 className="font-display text-h3 font-semibold text-text-primary">{t("activation.title")}</h2>
      <p className="mt-1 text-meta text-text-secondary">
        {t("activation.desc")}
      </p>
      {/* P15 year-context hint: a code always unlocks exactly one faculty-year
          (shown back after redemption below). The backend cannot reveal what an
          unredeemed code unlocks — a pre-entry lookup would be a code-validity
          oracle — so this states the rule up front instead of faking it. */}
      <p className="mt-2 text-meta text-text-tertiary">
        {t("activation.hint")}
      </p>

      {unlocked ? (
        <p
          role="status"
          className="mt-3 rounded-panel border border-success/30 bg-success/10 px-3 py-2 text-body text-success"
        >
          {unlocked.grantedDays && formattedEndDate
            ? t("activation.unlockedDetails", {
                f: unlocked.faculty,
                y: unlocked.year,
                days: String(unlocked.grantedDays),
                date: formattedEndDate,
              })
            : t("activation.unlocked", { f: unlocked.faculty, y: unlocked.year })}
        </p>
      ) : (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <label htmlFor="activation-code" className="sr-only">
            {t("activation.codeSr")}
          </label>
          <input
            id="activation-code"
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && code.trim() && !submitting) void handleSubmit();
            }}
            placeholder="Ex. AC-3F9A2B7C01D4E5F6A7B8"
            autoComplete="off"
            className="h-11 w-full rounded-input border border-border bg-surface-2 px-3 text-body text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          />
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={submitting || !code.trim()}
            className="inline-flex h-11 shrink-0 items-center justify-center rounded-control bg-accent-primary px-5 text-body font-medium text-on-accent shadow-glow-primary transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50 disabled:pointer-events-none"
          >
            {submitting ? t("activation.submitting") : t("activation.submit")}
          </button>
        </div>
      )}

      {error ? (
        <p role="alert" className="mt-2 rounded-panel border border-danger/30 bg-danger/10 px-3 py-2 text-meta text-danger">
          {error}
        </p>
      ) : null}

      {!isNative && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <span className="text-meta text-text-secondary">{t("activation.getCode")}</span>
          {[
            { name: "WhatsApp", href: contacts?.whatsapp },
            { name: "Telegram", href: contacts?.telegram },
            { name: "Instagram", href: contacts?.instagram },
            { name: "Facebook", href: contacts?.facebook },
          ]
            .filter((c): c is { name: string; href: string } => Boolean(c.href && /^https?:\/\//i.test(c.href)))
            .map((c) => (
              <a
                key={c.name}
                href={c.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-touch-target items-center rounded-pill border border-border bg-surface-2 px-3 py-1 text-meta font-medium text-text-primary transition hover:bg-surface-3"
              >
                {c.name}
              </a>
            ))}
          <Link
            href="/offres"
            className="inline-flex min-h-touch-target items-center text-meta font-semibold text-accent-soft hover:underline"
          >
            {t("activation.orOffers")} →
          </Link>
        </div>
      )}
    </section>
  );
}
