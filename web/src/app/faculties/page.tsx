"use client";

import Link from "next/link";
import { useLanguage } from "@/context/LanguageContext";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { Icon, PageShell } from "@/components";

export default function FacultiesPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();

  return (
    <PageShell user={user} isHydrated={isHydrated} onLogout={handleLogout} width="narrow">
      {() => (
        <section
          aria-labelledby="library-soon-title"
          className="mx-auto my-6 max-w-2xl rounded-card-lg border border-border bg-surface-1 p-6 text-center shadow-card sm:my-12 sm:p-10"
        >
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-accent-library/35 bg-accent-library/12 text-accent-soft">
            <Icon name="library" size={28} />
          </div>

          <span className="mt-5 inline-flex items-center gap-1.5 rounded-pill border border-accent-library/40 bg-accent-library/12 px-3 py-1 text-caption font-semibold uppercase tracking-wide text-accent-soft">
            {t("library.soonBadge")}
          </span>

          <h1
            id="library-soon-title"
            className="mt-4 font-display text-h1 font-bold leading-tight text-text-primary sm:text-hero"
          >
            {t("library.soonTitle")}
          </h1>

          <p className="mx-auto mt-3 max-w-xl text-body leading-relaxed text-text-secondary">
            {t("library.soonDesc")}
          </p>

          <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              href="/qcm"
              className="inline-flex min-h-touch-target w-full items-center justify-center gap-2 rounded-pill bg-accent-primary px-6 text-body font-semibold text-on-accent shadow-card transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:scale-[0.99] sm:w-auto"
            >
              <Icon name="qcm" size={18} />
              <span>{t("library.soonCtaQcm")}</span>
            </Link>
            <Link
              href="/notes"
              className="inline-flex min-h-touch-target w-full items-center justify-center gap-2 rounded-pill border border-border bg-surface-2 px-6 text-body font-semibold text-text-primary transition hover:border-border-strong hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:scale-[0.99] sm:w-auto"
            >
              <Icon name="notes" size={18} />
              <span>{t("library.soonCtaNotes")}</span>
            </Link>
          </div>
        </section>
      )}
    </PageShell>
  );
}
