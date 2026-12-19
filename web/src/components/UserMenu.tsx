"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { AuthUser } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import type { I18nKey } from "@/lib/i18n";
import { cx } from "@/lib/cx";
import { Icon, type IconName } from "@/components/Icon";
import { UserAvatar } from "@/components/UserAvatar";

export interface UserMenuLink {
  href: string;
  label: string;
  icon?: IconName;
}

export interface UserMenuProps {
  user: AuthUser;
  onLogout: () => void;
  links?: UserMenuLink[];
}

const menuItemBase =
  "flex w-full items-center gap-2.5 rounded-control px-3 py-2 text-left text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-3";

const STUDENT_ROLES = new Set(["student", "student_free", "student_paid"]);

const ROLE_KEY_MAP: Record<string, I18nKey> = {
  super_admin: "usermenu.role.super_admin",
  admin: "usermenu.role.admin",
  moderator: "usermenu.role.moderator",
  academic_reviewer: "usermenu.role.academic_reviewer",
  instructor: "usermenu.role.instructor",
  student: "usermenu.role.student",
  student_free: "usermenu.role.student",
  student_paid: "usermenu.role.student",
};

function iconForHref(href: string): IconName {
  if (href === "/profile" || href.startsWith("/profile/")) return "profile";
  if (href === "/settings" || href.startsWith("/settings/")) return "settings";
  if (href === "/notifications" || href.startsWith("/notifications/")) return "bell";
  if (href === "/offres" || href.startsWith("/offres/")) return "subscription";
  if (href === "/wallet" || href.startsWith("/wallet/")) return "wallet";
  if (href === "/dashboard" || href.startsWith("/dashboard/")) return "dashboard";
  if (href.startsWith("/admin")) return "shield";
  return "arrowRight";
}

function visibleRoles(roles: string[]): string[] {
  const hasStaff = roles.some((r) => !STUDENT_ROLES.has(r));
  const filtered = hasStaff ? roles.filter((r) => !STUDENT_ROLES.has(r)) : roles;
  // Deduplicate after mapping student variants so we never show two "Student" pills.
  const seen = new Set<string>();
  const result: string[] = [];
  for (const role of filtered) {
    const dedupKey = STUDENT_ROLES.has(role) ? "student" : role;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    result.push(role);
  }
  return result;
}

/** Avatar button that opens a dropdown with identity, links, and logout. */
export function UserMenu({ user, onLogout, links = [] }: UserMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const { t } = useLanguage();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const rolePills = visibleRoles(user.roles);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        // The visible full name is hidden below the sm breakpoint (initials-only
        // avatar), which leaves the button with no accessible text on mobile.
        aria-label={t("usermenu.account", { name: user.fullName })}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex min-h-touch-target min-w-touch-target items-center justify-center gap-1 rounded-pill border border-border bg-surface-1 px-2 text-body font-medium text-text-primary transition hover:border-border-strong hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2 sm:gap-2 sm:px-3"
      >
        <UserAvatar
          name={user.fullName}
          seed={user.id}
          photoUrl={user.profilePhotoUrl}
          size={28}
        />
        <span className="hidden max-w-[10rem] truncate sm:inline">{user.fullName}</span>
        <svg viewBox="0 0 20 20" className={cx("h-4 w-4 text-text-tertiary transition", open && "rotate-180")} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <path d="M6 8l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open ? (
        <div
          role="menu"
          aria-label={t("usermenu.menu")}
          className="absolute right-0 top-full z-40 mt-2 w-72 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-card-lg border border-border-strong bg-surface-1/95 shadow-card-lg backdrop-blur-md"
        >
          {/* Top identity header with subtle accent gradient strip */}
          <div className="border-b border-border bg-gradient-to-br from-accent-primary/12 via-surface-2/60 to-surface-1 px-4 py-3.5">
            <div className="flex items-center gap-3">
              <UserAvatar
                name={user.fullName}
                seed={user.id}
                photoUrl={user.profilePhotoUrl}
                size={40}
                className="shrink-0 ring-2 ring-accent-primary/25"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate font-display text-body font-semibold text-text-primary">
                  {user.fullName}
                </p>
                {user.email ? (
                  <p className="truncate text-caption text-text-secondary">{user.email}</p>
                ) : null}
              </div>
            </div>
            {rolePills.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {rolePills.map((role) => {
                  const key = ROLE_KEY_MAP[role];
                  const label = key ? t(key) : role.replace(/_/g, " ");
                  const isStaffRole = !STUDENT_ROLES.has(role);
                  return (
                    <span
                      key={role}
                      className={cx(
                        "rounded-pill border px-2 py-0.5 text-[11px] font-semibold leading-tight",
                        isStaffRole
                          ? "border-accent-primary/35 bg-accent-primary/12 text-accent-soft"
                          : "border-border bg-surface-2 text-text-secondary"
                      )}
                    >
                      {label}
                    </span>
                  );
                })}
              </div>
            ) : null}
          </div>

          {/* Navigation links */}
          <div className="p-1.5">
            {links.map((link) => {
              const iconName = link.icon ?? iconForHref(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  role="menuitem"
                  onClick={() => setOpen(false)}
                  className={menuItemBase}
                >
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-control bg-surface-2 text-text-secondary">
                    <Icon name={iconName} size={15} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{link.label}</span>
                </Link>
              );
            })}
          </div>

          {/* Subtle divider + red-tinted logout button */}
          <div className="border-t border-border p-1.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onLogout();
              }}
              className={cx(
                menuItemBase,
                "text-danger hover:bg-danger/10 active:bg-danger/15"
              )}
            >
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-control bg-danger/10 text-danger">
                <Icon name="logout" size={15} />
              </span>
              <span>{t("usermenu.logout")}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
