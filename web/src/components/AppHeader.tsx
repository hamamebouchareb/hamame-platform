"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@/lib/cx";
import type { AuthUser } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useTheme, type ThemeChoice } from "@/context/ThemeContext";
import { UserMenu } from "@/components/UserMenu";
import { NotificationsBell } from "@/components/NotificationsBell";
import { AskHamameButton } from "@/components/AskHamame";
import { BrandLockup } from "@/components/BrandMark";
import { AppSearch } from "@/components/AppSearch";
import { MessengerDock } from "@/components/MessengerDock";
import { NotesDrawerButton } from "@/components/NotesDrawer";
import { Icon } from "@/components/Icon";
import { ACCOUNT_NAV, NAV_GROUPS, PRIMARY_NAV, adminNavForRoles, isNavActive, type NavKeyEntry } from "@/lib/nav";
import { Sidebar } from "@/components/layout/Sidebar";

export interface AppHeaderNavItem {
  href: string;
  label: string;
  active?: boolean;
}

export interface AppHeaderProps {
  user: AuthUser;
  onLogout: () => void;
  // Custom nav overrides (plain labels, never translated). When omitted, the
  // dictionary-keyed PRIMARY_NAV / ACCOUNT_NAV are resolved via useLanguage.
  // SECONDARY_NAV renders in the sidebar (desktop) and the mobile drawer —
  // never in the avatar menu, which stays account-only.
  nav?: AppHeaderNavItem[] | NavKeyEntry[];
  brandHref?: string;
  menuLinks?: { href: string; label: string }[] | NavKeyEntry[];
}

const THEME_CYCLE: Record<ThemeChoice, { next: ThemeChoice; labelKey: "theme.light" | "theme.dark" | "theme.system" }> = {
  light: { next: "dark", labelKey: "theme.light" },
  dark: { next: "system", labelKey: "theme.dark" },
  system: { next: "light", labelKey: "theme.system" },
};

function ThemeIcon({ theme }: { theme: ThemeChoice }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    className: "shrink-0",
  };

  if (theme === "light") {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2" />
        <path d="M12 20v2" />
        <path d="m4.93 4.93 1.41 1.41" />
        <path d="m17.66 17.66 1.41 1.41" />
        <path d="M2 12h2" />
        <path d="M20 12h2" />
        <path d="m6.34 17.66-1.41 1.41" />
        <path d="m19.07 4.93-1.41 1.41" />
      </svg>
    );
  }
  if (theme === "dark") {
    return (
      <svg {...common}>
        <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8" />
      <path d="M12 17v4" />
    </svg>
  );
}

/** Compact header theme control: one tap cycles Clair → Sombre → Système.
 *  The full three-way choice lives in settings; this is the quick path. */
function ThemeCycleButton({ theme, onCycle }: { theme: ThemeChoice; onCycle: (next: ThemeChoice) => void }) {
  const { t } = useLanguage();
  const current = THEME_CYCLE[theme];
  return (
    <button
      type="button"
      onClick={() => onCycle(current.next)}
      aria-label={`${t("theme.label")} — ${t(current.labelKey)}`}
      title={`${t("theme.label")} — ${t(current.labelKey)}`}
      className="inline-flex min-h-touch-target min-w-touch-target items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
    >
      <ThemeIcon theme={theme} />
    </button>
  );
}

/**
 * Sticky top app bar: Hamame wordmark + primary nav + UserMenu. On mobile the five
 * primary tabs stay reachable in a fixed bottom bar (the hamburger drawer remains
 * for the same links when the bar is covered). The bar is a sibling of <header>,
 * never a child: backdrop-blur on the header would trap a fixed descendant.
 */
export function AppHeader({
  user,
  onLogout,
  nav = PRIMARY_NAV,
  brandHref = "/dashboard",
  menuLinks = ACCOUNT_NAV,
}: AppHeaderProps) {
  const pathname = usePathname();
  const { t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mobileSearch, setMobileSearch] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Resolve dictionary-keyed entries to display labels; plain-label overrides
  // pass through untouched.
  const resolvedNav: AppHeaderNavItem[] = nav.map((item) =>
    "labelKey" in item ? { href: item.href, label: t(item.labelKey) } : item
  );
  // Admin destinations: visible only to role holders. Server-side role checks
  // stay the source of truth — this is UX only.
  const visibleAdminNav = adminNavForRoles(user.roles);
  const resolvedMenuLinks: { href: string; label: string }[] = menuLinks.map((link) =>
    "labelKey" in link ? { href: link.href, label: t(link.labelKey) } : link
  );

  // While the drawer is open it behaves modally: Escape closes and returns focus to
  // the hamburger trigger, and Tab/Shift+Tab wrap within the drawer's own links so
  // focus cannot leak into the page content behind it.
  useEffect(() => {
    if (!drawerOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setDrawerOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (event.key !== "Tab") return;
      const drawer = drawerRef.current;
      if (!drawer) return;
      const focusable = Array.from(
        drawer.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const inside = active !== null && drawer.contains(active);
      if (event.shiftKey && (!inside || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    // Move focus into the drawer as soon as it renders so keyboard users start at
    // the first link instead of staying on the trigger.
    const raf = requestAnimationFrame(() => {
      drawerRef.current?.querySelector<HTMLElement>("a[href], button")?.focus();
    });
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      cancelAnimationFrame(raf);
    };
  }, [drawerOpen]);

  return (
    <>
    <header className="sticky top-0 z-20 border-b border-border bg-surface-1/95 backdrop-blur">
      <div className="flex w-full items-center justify-between gap-1 px-2.5 py-2.5 sm:gap-1.5 sm:px-card-padding lg:gap-3">
        <div className="flex min-w-0 items-center gap-0.5 sm:gap-1 lg:hidden">
          <BrandLockup href={brandHref} size={28} />
          {resolvedNav.length > 0 ? (
            <button
              ref={triggerRef}
              type="button"
              aria-label={drawerOpen ? t("nav.closeMenu") : t("nav.openMenu")}
              aria-expanded={drawerOpen}
              aria-controls="mobile-nav-drawer"
              onClick={() => setDrawerOpen((prev) => !prev)}
              className="inline-flex min-h-touch-target min-w-touch-target shrink-0 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {drawerOpen ? <Icon name="close" size={20} /> : <Icon name="panelLeft" size={20} />}
            </button>
          ) : null}
        </div>

        {resolvedNav.length > 0 ? (
          <AppSearch roles={user.roles} className="hidden min-w-0 flex-1 md:block" />
        ) : (
          <div className="hidden min-w-0 flex-1 md:block" />
        )}

        <div className="flex shrink-0 items-center gap-0 sm:gap-0.5">
          {resolvedNav.length > 0 ? (
            <button
              type="button"
              className="inline-flex min-h-touch-target min-w-touch-target items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring md:hidden"
              aria-label={t("nav.searchOpen")}
              aria-expanded={mobileSearch}
              onClick={() => setMobileSearch((v) => !v)}
            >
              <Icon name="search" size={20} />
            </button>
          ) : null}
          <AskHamameButton />
          {resolvedNav.length > 0 ? (
            <div className="hidden sm:block">
              <NotesDrawerButton />
            </div>
          ) : null}
          {resolvedNav.length > 0 ? (
            <div className="hidden sm:block">
              <MessengerDock userId={user.id} />
            </div>
          ) : null}
          <div className="hidden sm:block">
            <ThemeCycleButton theme={theme} onCycle={setTheme} />
          </div>
          <NotificationsBell />
          <UserMenu user={user} onLogout={onLogout} links={resolvedMenuLinks} />
        </div>
      </div>
      {mobileSearch && resolvedNav.length > 0 ? (
        <div className="border-t border-border px-card-padding py-2 md:hidden">
          <AppSearch roles={user.roles} />
        </div>
      ) : null}

      {/* Mobile nav drawer */}
      {resolvedNav.length > 0 ? (
        <div
          id="mobile-nav-drawer"
          ref={drawerRef}
          role="navigation"
          aria-label={t("nav.mobileAria")}
          className={cx(
            "max-h-[calc(100dvh-3.75rem)] overflow-y-auto overscroll-contain border-t border-border bg-surface-1 px-card-padding lg:hidden",
            drawerOpen ? "block pb-[calc(5.5rem+env(safe-area-inset-bottom))]" : "hidden"
          )}
        >
          <nav className="flex flex-col gap-1 pt-2">
            {PRIMARY_NAV.map((item) => {
              const active = isNavActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setDrawerOpen(false)}
                  className={cx(
                    "inline-flex min-h-touch-target items-center gap-3 rounded-control px-3 text-body font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                    active
                      ? "bg-surface-3 text-accent-soft"
                      : "text-text-secondary hover:bg-surface-2 hover:text-text-primary active:bg-surface-2"
                  )}
                >
                  {item.icon ? <Icon name={item.icon} size={18} /> : null}
                  <span>{t(item.labelKey)}</span>
                  {item.comingSoon ? (
                    <span className="ml-auto shrink-0 rounded-pill border border-border-strong bg-surface-2 px-2 py-0.5 text-[11px] font-semibold leading-none text-text-tertiary">
                      {t("nav.comingSoon")}
                    </span>
                  ) : null}
                </Link>
              );
            })}
            {NAV_GROUPS.map((group) => (
              <div key={group.id}>
                <p className="px-3 pb-1 pt-3 text-caption font-medium uppercase tracking-wide text-text-tertiary">
                  {t(group.labelKey)}
                </p>
                {group.items.map((item) => {
                  const active = isNavActive(pathname, item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      onClick={() => setDrawerOpen(false)}
                      className={cx(
                        "inline-flex min-h-touch-target w-full items-center gap-3 rounded-control px-3 text-meta font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                        active
                          ? "bg-surface-3 text-accent-soft"
                          : "text-text-secondary hover:bg-surface-2 hover:text-text-primary active:bg-surface-2"
                      )}
                    >
                      {item.icon ? <Icon name={item.icon} size={18} /> : null}
                      {t(item.labelKey)}
                    </Link>
                  );
                })}
              </div>
            ))}
            {visibleAdminNav.length > 0 ? (
              <div>
                <p className="px-3 pb-1 pt-3 text-caption font-medium uppercase tracking-wide text-text-tertiary">
                  {t("admin.section")}
                </p>
                {visibleAdminNav.map((item) => {
                  const active = isNavActive(pathname, item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      onClick={() => setDrawerOpen(false)}
                      className={cx(
                        "inline-flex min-h-touch-target w-full items-center gap-3 rounded-control px-3 text-meta font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                        active
                          ? "bg-surface-3 text-accent-soft"
                          : "text-text-secondary hover:bg-surface-2 hover:text-text-primary active:bg-surface-2"
                      )}
                    >
                      {item.icon ? <Icon name={item.icon} size={18} /> : null}
                      {t(item.labelKey)}
                    </Link>
                  );
                })}
              </div>
            ) : null}
            <div className="mt-2 border-t border-border pt-2 sm:hidden">
              <Link
                href="/notes"
                onClick={() => setDrawerOpen(false)}
                className="inline-flex min-h-touch-target w-full items-center gap-3 rounded-control px-3 text-meta font-medium text-text-secondary transition hover:bg-surface-2 hover:text-text-primary"
              >
                <Icon name="notes" size={18} />
                <span>{t("notes.openDrawer")}</span>
              </Link>
              <button
                type="button"
                onClick={() => setTheme(THEME_CYCLE[theme].next)}
                className="inline-flex min-h-touch-target w-full items-center gap-3 rounded-control px-3 text-meta font-medium text-text-secondary transition hover:bg-surface-2 hover:text-text-primary"
              >
                <ThemeIcon theme={theme} />
                <span>{`${t("theme.label")} — ${t(THEME_CYCLE[theme].labelKey)}`}</span>
              </button>
            </div>
          </nav>
        </div>
      ) : null}
    </header>

    {/* Modal backdrop — a sibling of <header>, NOT a child: the header's backdrop-blur
        makes it the containing block for fixed descendants, which would clip a fixed
        inset-0 overlay to just the header box. Clicking it closes the drawer. */}
    {drawerOpen ? (
      <div
        aria-hidden
        onClick={() => setDrawerOpen(false)}
        className="fixed inset-0 z-10 bg-overlay lg:hidden"
      />
    ) : null}

    {resolvedNav.length > 0 ? <Sidebar adminNav={visibleAdminNav} /> : null}

    {resolvedNav.length > 0 ? (
      <nav
        data-hamame-bottom-nav
        aria-label={t("nav.mainAria")}
        className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface-1/95 backdrop-blur-md md:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="grid grid-cols-5">
          {PRIMARY_NAV.filter((item) => item.href !== "/faculties").map((item) => {
            const active = isNavActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-center text-caption font-medium leading-tight focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                  active ? "font-semibold text-accent-soft" : "text-text-secondary"
                )}
              >
                {active ? (
                  <span
                    aria-hidden
                    className="absolute left-1/2 top-0 h-0.5 w-8 -translate-x-1/2 rounded-pill bg-accent-primary"
                  />
                ) : null}
                {item.icon ? <Icon name={item.icon} size={18} /> : null}
                <span className="line-clamp-1 w-full truncate">{t(item.href === "/dashboard" ? "nav.homeShort" : item.labelKey)}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    ) : null}
    </>
  );
}
