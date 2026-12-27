"use client";

import { useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { cx } from "@/lib/cx";
import { ButtonLink } from "@/components";

export const ALGERIAN_FACULTIES_11: readonly string[] = [
  "Alger",
  "Constantine",
  "Béjaïa",
  "Sétif",
  "Oran",
  "Annaba",
  "Tlemcen",
  "Blida",
  "Batna",
  "Sidi Bel Abbès",
  "Tizi Ouzou",
];

export function FacultyExplorer() {
  const { t } = useLanguage();
  const [selectedFaculty, setSelectedFaculty] = useState<string>("Alger");

  return (
    <section className="py-6 md:py-8" aria-labelledby="landing-faculties-heading">
      <div className="rounded-card-lg border border-border bg-surface-1 p-card-padding shadow-card">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2
              id="landing-faculties-heading"
              className="font-display text-h3 font-bold text-text-primary sm:text-h2"
            >
              {t("landing.facultiesTitle")}
            </h2>
            <p className="mt-1 text-meta text-text-secondary">
              {t("landing.facultiesLead")}
            </p>
          </div>
          <span className="rounded-pill border border-accent-primary/35 bg-accent-primary/10 px-3 py-1 text-caption font-bold text-accent-soft">
            {t("landing.proofFacultiesValue", { count: ALGERIAN_FACULTIES_11.length })}
          </span>
        </div>

        <div
          role="tablist"
          aria-label={t("landing.facultiesTitle")}
          className="mt-4 flex flex-wrap gap-2"
        >
          {ALGERIAN_FACULTIES_11.map((fac) => {
            const active = selectedFaculty === fac;
            return (
              <button
                key={fac}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedFaculty(fac)}
                className={cx(
                  "inline-flex min-h-touch-target items-center rounded-pill border px-3.5 text-caption font-semibold transition duration-200 ease-standard motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                  active
                    ? "border-accent-primary bg-accent-primary text-on-accent shadow-card"
                    : "border-border bg-surface-2 text-text-primary hover:border-border-strong hover:bg-surface-3"
                )}
              >
                {fac}
              </button>
            );
          })}
        </div>

        {/* Interactive Faculty Spotlight */}
        <div
          role="tabpanel"
          className="mt-4 flex flex-col justify-between gap-4 rounded-card border border-border bg-surface-2/70 p-4 sm:flex-row sm:items-center"
        >
          <div className="min-w-0 flex-1">
            <p className="font-display text-body font-bold text-text-primary">
              {t("landing.facultySpotlightTitle", { faculty: selectedFaculty })}
            </p>
            <ul className="mt-2 flex flex-col gap-1.5 text-meta text-text-secondary">
              <li className="flex items-start gap-2">
                <span aria-hidden className="font-bold text-accent-soft">✓</span>
                <span>{t("landing.facultySpotlightExt", { faculty: selectedFaculty })}</span>
              </li>
              <li className="flex items-start gap-2">
                <span aria-hidden className="font-bold text-accent-soft">✓</span>
                <span>{t("landing.facultySpotlightRes", { faculty: selectedFaculty })}</span>
              </li>
              <li className="flex items-start gap-2">
                <span aria-hidden className="font-bold text-success">✓</span>
                <span className="font-medium text-text-primary">
                  {t("landing.facultySpotlightAnnales")}
                </span>
              </li>
            </ul>
          </div>

          <ButtonLink href="/register" size="md" width="full-mobile" className="shrink-0">
            {t("landing.facultySpotlightCta", { faculty: selectedFaculty })} →
          </ButtonLink>
        </div>
      </div>
    </section>
  );
}
