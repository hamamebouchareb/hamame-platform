import type { I18nKey } from "@/lib/i18n";
import type { IconName } from "@/components/Icon";

/**
 * Single source of truth for the primary navigation.
 *
 * The design-system audit (§4.16) defines the app around exactly five primary
 * tabs. Every route renders this same set via the shared <AppHeader>, so the
 * primary nav can never drift per-route again. `active` is computed by
 * AppHeader from the current pathname, so callers must not set it.
 *
 * Labels are dictionary keys resolved by AppHeader via useLanguage() — never
 * hard-code a display string here, or it will not translate.
 */
export interface NavKeyEntry {
  href: string;
  labelKey: I18nKey;
  icon?: IconName;
  comingSoon?: boolean;
}

export const PRIMARY_NAV: NavKeyEntry[] = [
  { href: "/dashboard", labelKey: "nav.dashboard", icon: "dashboard" },
  { href: "/qcm", labelKey: "nav.qcm", icon: "qcm" },
  { href: "/faculties", labelKey: "nav.library", icon: "library", comingSoon: true },
  { href: "/suivi", labelKey: "nav.progress", icon: "progress" },
  { href: "/revision", labelKey: "nav.revision", icon: "revision" },
  { href: "/offres", labelKey: "nav.offers", icon: "offers" },
];

export interface NavGroup {
  id: "study" | "community";
  labelKey: I18nKey;
  items: NavKeyEntry[];
}

/**
 * Secondary destinations, grouped. The sidebar shows each group as a
 * collapsible section (so the rail fits without scrolling) and the mobile
 * drawer lists them under the same headings. Profile, settings and
 * notifications are not here: they live in the avatar menu and the bell.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    id: "study",
    labelKey: "nav.groupStudy",
    items: [
      { href: "/simulations", labelKey: "nav.simulations", icon: "simulations" },
      { href: "/notes", labelKey: "nav.notes", icon: "notes" },
      { href: "/ai-chat", labelKey: "nav.assistant", icon: "ai" },
      { href: "/historique", labelKey: "nav.history", icon: "history" },
      { href: "/couverture", labelKey: "nav.coverage", icon: "coverage" },
    ],
  },
  {
    id: "community",
    labelKey: "nav.groupCommunity",
    items: [
      { href: "/messages", labelKey: "nav.messages", icon: "messages" },
      { href: "/groups", labelKey: "nav.groups", icon: "groups" },
      { href: "/classement", labelKey: "nav.leaderboard", icon: "trophy" },
    ],
  },
];

export const SECONDARY_NAV: NavKeyEntry[] = NAV_GROUPS.flatMap((group) => group.items);

/**
 * Avatar-menu links. Account actions only (logout is a separate control owned
 * by UserMenu, not a nav entry): every other destination lives in the sidebar
 * on desktop and in the mobile drawer on phones.
 */
export const ACCOUNT_NAV: NavKeyEntry[] = [
  { href: "/profile", labelKey: "nav.profile", icon: "profile" },
  { href: "/notifications", labelKey: "nav.notifications", icon: "bell" },
  { href: "/settings", labelKey: "nav.settings", icon: "settings" },
];

/**
 * Admin destinations (admin UI plan, docs/state/11-admin-ui-plan.md).
 * Rendered by AppHeader/Sidebar ONLY for role holders (see adminNavForRoles)
 * — never in PRIMARY_NAV / SECONDARY_NAV, so non-holders see no admin
 * entries anywhere. Labels resolve via useLanguage like every other entry.
 */
export interface AdminNavGroup {
  id: "sales" | "content" | "users";
  labelKey: I18nKey;
  items: NavKeyEntry[];
}

export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
  {
    id: "sales",
    labelKey: "admin.groupSales",
    items: [
      { href: "/admin/packs", labelKey: "admin.packs", icon: "offers" },
      { href: "/admin/wallet", labelKey: "admin.wallet", icon: "wallet" },
      { href: "/admin/codes", labelKey: "admin.codes", icon: "key" },
      { href: "/admin/payouts", labelKey: "admin.payouts", icon: "payout" },
      { href: "/admin/points", labelKey: "admin.points", icon: "points" },
    ],
  },
  {
    id: "content",
    labelKey: "admin.groupContent",
    items: [
      { href: "/admin/faculties", labelKey: "admin.faculties", icon: "building" },
      { href: "/admin/simulations", labelKey: "admin.simulations", icon: "simulations" },
      { href: "/review", labelKey: "admin.review", icon: "revision" },
      { href: "/authoring", labelKey: "admin.authoring", icon: "notes" },
    ],
  },
  {
    id: "users",
    labelKey: "admin.groupUsers",
    items: [
      { href: "/admin/users", labelKey: "admin.users", icon: "profile" },
      { href: "/admin/roles", labelKey: "admin.roles", icon: "shield" },
      { href: "/admin/reports", labelKey: "admin.reports", icon: "flag" },
      { href: "/admin/limits", labelKey: "admin.limits", icon: "settings" },
    ],
  },
];

export const ADMIN_NAV: NavKeyEntry[] = ADMIN_NAV_GROUPS.flatMap((group) => group.items);

/** Groups a role-filtered admin nav list into non-empty sidebar sections. */
export function groupAdminNav(entries: NavKeyEntry[]): AdminNavGroup[] {
  const allowed = new Set(entries.map((e) => e.href));
  return ADMIN_NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => allowed.has(item.href)),
  })).filter((group) => group.items.length > 0);
}
// NOTE: admin.applications / admin.promos / admin.notifications / admin.jobs
// keys stay in i18n for the pages when they are built; only entries with a
// real page.tsx may appear here (every href below must resolve to a page).

const ADMIN_FAMILY = ["admin", "super_admin"];

/** Same gate for the queue request, sidebar, drawer and search. */
export function canReviewContent(roles: string[] | undefined): boolean {
  return roles?.some((role) => role === "academic_reviewer" || ADMIN_FAMILY.includes(role)) ?? false;
}

/**
 * Visible admin entries for a role list (roles from GET /api/users/me via
 * AuthContext — client-side UX gating only; every endpoint re-checks
 * server-side and 403s regardless).
 */
export function adminNavForRoles(roles: string[] | undefined): NavKeyEntry[] {
  if (!roles || roles.length === 0) return [];
  if (roles.some((r) => ADMIN_FAMILY.includes(r))) return ADMIN_NAV;
  const hrefs = new Set<string>();
  if (roles.includes("support_agent")) {
    hrefs.add("/admin/codes");
    hrefs.add("/admin/wallet");
  }
  if (roles.includes("moderator")) hrefs.add("/admin/reports");
  const reviewer = canReviewContent(roles);
  if (reviewer) hrefs.add("/review");
  if (reviewer || roles.includes("content_author") || roles.includes("instructor")) {
    hrefs.add("/authoring");
  }
  return ADMIN_NAV.filter((e) => hrefs.has(e.href));
}

/**
 * Returns true when `pathname` is "within" `href`, used to mark the active tab.
 * Exact match, or any nested sub-route (e.g. /qcm/builder → QCM, /faculties/123
 * → Bibliothèque), so nested curriculum pages highlight the right primary tab.
 */
export function isNavActive(pathname: string, href: string): boolean {
  const isPackCheckout = /^\/qcm\/packs\/[^/]+\/acheter(?:\/|$)/.test(pathname);
  if (isPackCheckout) {
    return href === "/offres";
  }
  if (pathname === href) return true;
  return pathname.startsWith(`${href}/`);
}

/** Destinations the top search bar can jump to (roles gate admin entries). */
export function searchableNav(roles: string[] | undefined): NavKeyEntry[] {
  return [...PRIMARY_NAV, ...SECONDARY_NAV, ...ACCOUNT_NAV, ...adminNavForRoles(roles)];
}
