"use client";

import { useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { cx } from "@/lib/cx";
import { Card } from "@/components";

const ZEN_SIZES = ["text-caption", "text-meta", "text-body"] as const;

export function BentoShowcase() {
  const { t } = useLanguage();
  const [zenSizeIdx, setZenSizeIdx] = useState<number>(1);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  return (
    <section className="py-8 md:py-12" aria-labelledby="landing-bento-heading">
      <h2 id="landing-bento-heading" className="font-display text-h2 font-bold text-text-primary">
        {t("landing.bentoTitle")}
      </h2>
      <p className="mt-2 max-w-2xl text-body text-text-secondary">
        {t("landing.bentoLead")}
      </p>

      <div className="mt-section-gap grid grid-cols-1 gap-card-gap md:grid-cols-6">
        {/* a) Mode Zen & Confort de lecture */}
        <Card className="flex flex-col justify-between gap-4 rounded-card-lg border-t-[3px] border-t-accent-qcm p-card-padding md:col-span-3">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-h3 font-bold text-text-primary">
                {t("landing.bentoZenTitle")}
              </h3>
              <div className="inline-flex shrink-0 items-center gap-1 rounded-pill border border-border bg-surface-2 p-1">
                <button
                  type="button"
                  onClick={() => setZenSizeIdx((i) => Math.max(0, i - 1))}
                  disabled={zenSizeIdx === 0}
                  aria-label={t("landing.bentoZenDecrease")}
                  className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-pill text-caption font-bold text-text-primary transition hover:bg-surface-3 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  A-
                </button>
                <button
                  type="button"
                  onClick={() => setZenSizeIdx((i) => Math.min(ZEN_SIZES.length - 1, i + 1))}
                  disabled={zenSizeIdx === ZEN_SIZES.length - 1}
                  aria-label={t("landing.bentoZenIncrease")}
                  className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-pill text-caption font-bold text-text-primary transition hover:bg-surface-3 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  A+
                </button>
              </div>
            </div>
            <p className="mt-1.5 text-meta text-text-secondary">
              {t("landing.bentoZenBody")}
            </p>
          </div>

          <div className="rounded-panel border border-border bg-surface-2/80 p-3.5">
            <p
              className={cx(
                "font-medium leading-relaxed text-text-primary transition-all duration-200 motion-reduce:transition-none",
                ZEN_SIZES[zenSizeIdx]
              )}
            >
              {t("landing.bentoZenSample")}
            </p>
          </div>
        </Card>

        {/* b) AskHamame IA */}
        <Card className="flex flex-col justify-between gap-4 rounded-card-lg border-t-[3px] border-t-accent-secondary p-card-padding md:col-span-3">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-h3 font-bold text-text-primary">
                {t("landing.bentoAiTitle")}
              </h3>
              <span className="rounded-pill border border-success/40 bg-success/15 px-2.5 py-0.5 text-caption font-bold text-success">
                {t("landing.bentoAiBadge")}
              </span>
            </div>
            <p className="mt-1.5 text-meta text-text-secondary">
              {t("landing.bentoAiBody")}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {(
              [
                "landing.bentoAiChip1",
                "landing.bentoAiChip2",
                "landing.bentoAiChip3",
                "landing.bentoAiChip4",
              ] as const
            ).map((key, idx) => (
              <span
                key={key}
                className={cx(
                  "rounded-pill border px-3 py-1 text-caption font-semibold",
                  idx === 0
                    ? "border-accent-primary/40 bg-accent-primary/15 text-accent-soft"
                    : "border-border bg-surface-2 text-text-secondary"
                )}
              >
                {t(key)}
              </span>
            ))}
          </div>
        </Card>

        {/* c) Répétition Espacée (SM-2) & Fiches */}
        <Card className="flex flex-col justify-between gap-4 rounded-card-lg border-t-[3px] border-t-accent-revision p-card-padding md:col-span-2">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-body font-bold text-text-primary">
                {t("landing.bentoSrsTitle")}
              </h3>
              <span className="rounded-pill border border-accent-revision/40 bg-accent-revision/15 px-2.5 py-0.5 text-[11px] font-bold text-accent-soft">
                {t("landing.bentoSrsBadge")}
              </span>
            </div>
            <p className="mt-1.5 text-meta text-text-secondary">
              {t("landing.bentoSrsBody")}
            </p>
          </div>

          <div className="flex items-center justify-between gap-1 rounded-panel border border-border bg-surface-2/80 px-3 py-2.5">
            {(
              [
                "landing.bentoSrsDays1",
                "landing.bentoSrsDays3",
                "landing.bentoSrsDays7",
                "landing.bentoSrsDays21",
              ] as const
            ).map((dayKey, idx) => (
              <div key={dayKey} className="flex items-center gap-1">
                <span
                  className={cx(
                    "inline-flex h-7 min-w-8 items-center justify-center rounded-pill px-2 text-caption font-bold tabular-nums",
                    idx === 3
                      ? "bg-success/20 text-success"
                      : "bg-accent-primary/15 text-accent-soft"
                  )}
                >
                  {t(dayKey)}
                </span>
                {idx < 3 ? (
                  <span aria-hidden className="text-caption text-text-tertiary">
                    →
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        </Card>

        {/* d) Simulations & Classement Promo */}
        <Card className="flex flex-col justify-between gap-4 rounded-card-lg border-t-[3px] border-t-accent-suivi p-card-padding md:col-span-2">
          <div>
            <h3 className="font-display text-body font-bold text-text-primary">
              {t("landing.bentoSimTitle")}
            </h3>
            <p className="mt-1.5 text-meta text-text-secondary">
              {t("landing.bentoSimBody")}
            </p>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-panel border border-border bg-surface-2/80 p-3">
            <div className="flex items-center gap-2.5">
              <svg viewBox="0 0 44 44" className="h-12 w-12 shrink-0" aria-hidden>
                <circle
                  cx="22"
                  cy="22"
                  r="18"
                  fill="none"
                  stroke="var(--color-surface-3)"
                  strokeWidth="4.5"
                />
                <circle
                  cx="22"
                  cy="22"
                  r="18"
                  fill="none"
                  stroke="var(--color-accent-primary)"
                  strokeWidth="4.5"
                  strokeLinecap="round"
                  strokeDasharray="113.1"
                  strokeDashoffset="18.1"
                  transform="rotate(-90 22 22)"
                />
                <text
                  x="22"
                  y="25"
                  textAnchor="middle"
                  className="fill-text-primary text-[11px] font-bold"
                >
                  84%
                </text>
              </svg>
              <span className="text-caption font-semibold text-text-secondary">
                {t("landing.bentoSimReadiness")}
              </span>
            </div>

            <div className="flex items-end gap-1" aria-hidden>
              <div className="flex h-7 w-5 items-center justify-center rounded-t bg-surface-3 text-[10px] font-bold text-text-secondary">
                2
              </div>
              <div className="flex h-10 w-5 items-center justify-center rounded-t bg-accent-primary text-[10px] font-bold text-on-accent">
                1
              </div>
              <div className="flex h-5 w-5 items-center justify-center rounded-t bg-surface-3 text-[10px] font-bold text-text-secondary">
                3
              </div>
            </div>
          </div>
        </Card>

        {/* e) 41 500+ Images Cliniques HD */}
        <Card className="flex flex-col justify-between gap-4 rounded-card-lg border-t-[3px] border-t-accent-library p-card-padding md:col-span-2">
          <div>
            <h3 className="font-display text-body font-bold text-text-primary">
              {t("landing.bentoImagesTitle")}
            </h3>
            <p className="mt-1.5 text-meta text-text-secondary">
              {t("landing.bentoImagesBody")}
            </p>
          </div>

          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            aria-label={t("landing.bentoImagesZoom")}
            className="group relative flex flex-col gap-1.5 rounded-panel border border-border bg-surface-2/80 p-3 text-left transition hover:border-border-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            <svg viewBox="0 0 220 48" className="h-11 w-full" aria-hidden>
              <path
                d="M0 28 H32 L38 22 L44 28 H56 L62 34 L70 8 L78 38 L85 20 Q95 14 106 24 H134 L140 22 L146 28 H158 L164 34 L172 8 L180 38 L187 20 Q197 14 208 24 H220"
                fill="none"
                stroke="var(--color-accent-primary)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="flex items-center justify-between text-[11px] font-semibold text-accent-soft">
              <span className="truncate">ECG · V1–V4</span>
              <span className="shrink-0 group-hover:underline">⤢ HD</span>
            </span>
          </button>
        </Card>

        {/* f) Pensé pour l'Algérie */}
        <Card className="flex flex-col justify-between gap-3 rounded-card-lg border-t-[3px] border-t-success p-card-padding sm:flex-row sm:items-center md:col-span-6">
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-h3 font-bold text-text-primary">
              {t("landing.bentoDzTitle")}
            </h3>
            <p className="mt-1 text-meta text-text-secondary">
              {t("landing.bentoDzBody")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className="rounded-pill border border-success/40 bg-success/15 px-3 py-1 text-caption font-bold text-success">
              {t("landing.bentoDzTag1")}
            </span>
            <span className="rounded-pill border border-border bg-surface-2 px-3 py-1 text-caption font-semibold text-text-primary">
              {t("landing.bentoDzTag2")}
            </span>
            <span className="rounded-pill border border-accent-primary/35 bg-accent-primary/10 px-3 py-1 text-caption font-semibold text-accent-soft">
              {t("landing.bentoDzTag3")}
            </span>
          </div>
        </Card>
      </div>

      {/* Lightweight inline clinical image lightbox */}
      {lightboxOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("landing.bentoImagesCaption")}
          onClick={() => setLightboxOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-card-lg border border-border-strong bg-surface-1 p-5 shadow-card-lg"
          >
            <div className="flex items-center justify-between gap-3">
              <p className="font-display text-body font-bold text-text-primary">
                {t("landing.bentoImagesCaption")}
              </p>
              <button
                type="button"
                onClick={() => setLightboxOpen(false)}
                aria-label={t("landing.bentoImagesClose")}
                className="inline-flex min-h-touch-target min-w-touch-target items-center justify-center rounded-pill border border-border bg-surface-2 text-body font-bold text-text-primary hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                ✕
              </button>
            </div>
            <div className="mt-4 rounded-panel border border-border bg-surface-2 p-4">
              <svg viewBox="0 0 360 110" className="h-28 w-full" aria-hidden>
                <defs>
                  <pattern id="ecg-grid" width="18" height="18" patternUnits="userSpaceOnUse">
                    <path
                      d="M 18 0 L 0 0 0 18"
                      fill="none"
                      stroke="var(--color-border)"
                      strokeWidth="0.6"
                    />
                  </pattern>
                </defs>
                <rect width="360" height="110" fill="url(#ecg-grid)" />
                <path
                  d="M0 64 H44 L54 52 L64 64 H82 L92 78 L106 16 L120 90 L132 42 Q152 28 172 54 H216 L226 52 L236 64 H254 L264 78 L278 16 L292 90 L304 42 Q324 28 344 54 H360"
                  fill="none"
                  stroke="var(--color-accent-primary)"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
