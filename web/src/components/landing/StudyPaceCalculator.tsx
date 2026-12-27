"use client";

import { useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor } from "@/lib/i18n";
import { cx } from "@/lib/cx";
import { ButtonLink, Card } from "@/components";

type PaceTrack = "externat" | "residanat";
type DailyPace = 20 | 40 | 80;

const PACE_OPTIONS: readonly {
  daily: DailyPace;
  labelKey: "landing.paceOpt20" | "landing.paceOpt40" | "landing.paceOpt80";
  subKey: "landing.paceOpt20Sub" | "landing.paceOpt40Sub" | "landing.paceOpt80Sub";
}[] = [
  { daily: 20, labelKey: "landing.paceOpt20", subKey: "landing.paceOpt20Sub" },
  { daily: 40, labelKey: "landing.paceOpt40", subKey: "landing.paceOpt40Sub" },
  { daily: 80, labelKey: "landing.paceOpt80", subKey: "landing.paceOpt80Sub" },
];

export function StudyPaceCalculator() {
  const { lang, t } = useLanguage();
  const [track, setTrack] = useState<PaceTrack>("externat");
  const [dailyPace, setDailyPace] = useState<DailyPace>(40);

  const fmt = new Intl.NumberFormat(localeFor(lang));
  const monthlyQcms = dailyPace * 30;
  const threeMonthQcms = monthlyQcms * 3;
  // Realistic Algerian curriculum coverage: ~450 QCM/module (Externat) or ~600 QCM/year of annales (Résidanat).
  const externatModules = Math.max(1, Math.round(threeMonthQcms / 450));
  const residanatYears = Math.max(1, Math.round(threeMonthQcms / 600));

  return (
    <section className="py-6 md:py-8" aria-labelledby="landing-pace-heading">
      <Card className="rounded-card-lg border-border-strong border-t-[3px] border-t-accent-secondary bg-surface-1 p-card-padding shadow-card-lg">
        <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
          <div className="flex flex-col gap-4 lg:col-span-7">
            <div>
              <span className="inline-flex rounded-pill border border-accent-secondary/40 bg-accent-secondary/15 px-3 py-0.5 text-caption font-bold text-accent-soft">
                {t("landing.paceBadge")}
              </span>
              <h2
                id="landing-pace-heading"
                className="mt-2 font-display text-h3 font-bold text-text-primary sm:text-h2"
              >
                {t("landing.paceTitle")}
              </h2>
              <p className="mt-1 text-meta text-text-secondary">
                {t("landing.paceLead")}
              </p>
            </div>

            {/* Track toggle */}
            <div className="inline-flex w-fit rounded-pill border border-border bg-surface-2 p-1">
              {(["externat", "residanat"] as const).map((item) => {
                const active = track === item;
                return (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTrack(item)}
                    className={cx(
                      "min-h-touch-target rounded-pill px-4 text-meta font-semibold transition duration-200 ease-standard motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                      active
                        ? "bg-accent-primary text-on-accent shadow-card"
                        : "text-text-secondary hover:text-text-primary"
                    )}
                  >
                    {item === "externat"
                      ? t("landing.trackExternatShort")
                      : t("landing.trackResidanatShort")}
                  </button>
                );
              })}
            </div>

            {/* Daily pace pills */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {PACE_OPTIONS.map((opt) => {
                const active = dailyPace === opt.daily;
                return (
                  <button
                    key={opt.daily}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDailyPace(opt.daily)}
                    className={cx(
                      "flex min-h-touch-target flex-col items-start justify-center rounded-card border px-3.5 py-2.5 text-left transition duration-200 ease-standard motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                      active
                        ? "border-accent-primary bg-accent-primary/15 text-text-primary ring-1 ring-accent-primary/40"
                        : "border-border bg-surface-2/70 text-text-secondary hover:border-border-strong hover:text-text-primary"
                    )}
                  >
                    <span className="text-meta font-bold text-text-primary">
                      {t(opt.labelKey)}
                    </span>
                    <span className="text-caption text-text-tertiary">
                      {t(opt.subKey)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live computed output */}
          <div className="flex flex-col gap-4 rounded-card border border-border bg-surface-2/80 p-5 lg:col-span-5">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="font-display text-kpi font-bold tabular-nums text-accent-soft">
                  {fmt.format(monthlyQcms)}
                </p>
                <p className="mt-0.5 text-caption text-text-secondary">
                  {t("landing.paceMonthlyLabel")}
                </p>
              </div>
              <div>
                <p className="font-display text-h3 font-bold tabular-nums text-text-primary">
                  {track === "externat"
                    ? t("landing.paceCoverageExtValue", { count: externatModules })
                    : t("landing.paceCoverageResValue", { count: residanatYears })}
                </p>
                <p className="mt-0.5 text-caption text-text-secondary">
                  {track === "externat"
                    ? t("landing.paceCoverageExtLabel")
                    : t("landing.paceCoverageResLabel")}
                </p>
              </div>
            </div>

            <ButtonLink href="/register" size="md" width="full">
              {t("landing.paceCta")} →
            </ButtonLink>
          </div>
        </div>
      </Card>
    </section>
  );
}
