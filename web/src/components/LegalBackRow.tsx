"use client";

import Link from "next/link";
import { useLanguage } from "@/context/LanguageContext";
import { useTheme, type ThemeChoice } from "@/context/ThemeContext";
import { LanguageToggle } from "@/components";

const THEME_CYCLE: Record<ThemeChoice, { next: ThemeChoice; glyph: string; labelKey: "theme.light" | "theme.dark" | "theme.system" }> = {
  light: { next: "dark", glyph: "☀", labelKey: "theme.light" },
  dark: { next: "system", glyph: "☾", labelKey: "theme.dark" },
  system: { next: "light", glyph: "◐", labelKey: "theme.system" },
};

/** Home + Offres + theme + language switch row for public legal & offers pages. */
export function LegalBackRow() {
  const { t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const currentTheme = THEME_CYCLE[theme];

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-3">
        <Link
          href="/"
          className="inline-flex min-h-touch-target items-center gap-1 text-meta font-medium text-text-secondary transition hover:text-accent-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          <span aria-hidden>←</span> {t("errors.backHome")}
        </Link>
        <Link
          href="/offres"
          className="inline-flex min-h-touch-target items-center text-meta font-medium text-text-secondary transition hover:text-accent-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t("landing.offers")}
        </Link>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setTheme(currentTheme.next)}
          aria-label={`${t("theme.label")} — ${t(currentTheme.labelKey)}`}
          title={`${t("theme.label")} — ${t(currentTheme.labelKey)}`}
          className="inline-flex min-h-touch-target min-w-touch-target items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          <span aria-hidden className="text-body leading-none">
            {currentTheme.glyph}
          </span>
        </button>
        <LanguageToggle />
      </div>
    </div>
  );
}
