import { localeFor, type I18nKey, type UiLanguage } from "@/lib/i18n";
import type { IconName } from "@/components/Icon";

export interface UnreadByCategory {
  social: number;
  prix: number;
  systeme: number;
}

export const EMPTY_UNREAD_BY_CATEGORY: UnreadByCategory = {
  social: 0,
  prix: 0,
  systeme: 0,
};

export interface NotificationCategoryMeta {
  icon: IconName;
  labelKey: I18nKey;
  badgeClass: string;
  iconBgClass: string;
}

export function getNotificationCategoryMeta(category: string): NotificationCategoryMeta {
  switch (category) {
    case "social":
      return {
        icon: "groups",
        labelKey: "notifs.tabSocial",
        badgeClass: "border-accent-primary/40 bg-accent-primary/12 text-accent-soft",
        iconBgClass: "bg-accent-primary/15 text-accent-soft",
      };
    case "prix":
      return {
        icon: "offers",
        labelKey: "notifs.tabPrice",
        badgeClass: "border-warning/45 bg-warning/12 text-warning",
        iconBgClass: "bg-warning/15 text-warning",
      };
    default:
      return {
        icon: "bell",
        labelKey: "notifs.tabSystem",
        badgeClass: "border-accent-secondary/40 bg-accent-secondary/12 text-accent-soft",
        iconBgClass: "bg-accent-secondary/15 text-accent-soft",
      };
  }
}

/**
 * Infer the most helpful destination route from a notification's category + keywords.
 */
export function inferNotificationRoute(item: {
  category: string;
  title: string;
  body: string;
}): string {
  const text = `${item.title} ${item.body}`.toLowerCase();

  if (/\b(dm|message|conversation|chat)\b/.test(text)) return "/messages";
  if (/\b(groupe|group)\b/.test(text)) return "/groups";
  if (/\b(ami|amis|friend|friends|demande d'ami)\b/.test(text)) return "/profile";
  if (/\b(wallet|portefeuille|jeton|jetons|reçu|recu|receipt|paiement|payment|crédit|credit)\b/.test(text)) {
    return "/wallet";
  }
  if (/\b(pack|offre|offres|abonnement|subscription|promo|code d'activation|activation)\b/.test(text)) {
    return "/offres";
  }
  if (/\b(badge|rang|classement|leaderboard|podium|trophée|trophee)\b/.test(text)) {
    return "/classement";
  }
  if (/\b(révision|revision|rappel|spaced|flashcard)\b/.test(text)) {
    return "/revision";
  }
  if (/\b(simulation|concours blanc|mock)\b/.test(text)) {
    return "/simulations";
  }

  if (item.category === "social") return "/profile";
  if (item.category === "prix") return "/offres";
  return "/dashboard";
}

type RelativeTimeT = (
  key: "notifs.justNow" | "notifs.minutesAgo" | "notifs.hoursAgo" | "notifs.yesterday",
  vars?: Record<string, string | number | null | undefined>
) => string;

export function formatRelativeNotificationTime(
  iso: string,
  nowMs: number,
  lang: UiLanguage,
  t: RelativeTimeT
): string {
  try {
    const time = new Date(iso).getTime();
    if (!Number.isFinite(time)) return "";
    const diffSec = Math.max(0, Math.floor((nowMs - time) / 1000));
    if (diffSec < 60) return t("notifs.justNow");
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return t("notifs.minutesAgo", { n: diffMin });
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return t("notifs.hoursAgo", { n: diffHours });
    if (diffHours < 48) return t("notifs.yesterday");
    return new Date(iso).toLocaleDateString(localeFor(lang), {
      day: "numeric",
      month: "short",
    });
  } catch {
    return "";
  }
}

export function formatExactNotificationTime(iso: string, lang: UiLanguage): string {
  try {
    return new Date(iso).toLocaleString(localeFor(lang), {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return "";
  }
}

export type NotificationDateBucket = "today" | "thisWeek" | "older";

export function getNotificationDateBucket(iso: string, nowMs: number): NotificationDateBucket {
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return "older";
  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (time >= startOfToday) return "today";
  const sevenDaysAgo = startOfToday - 6 * 24 * 60 * 60 * 1000;
  if (time >= sevenDaysAgo) return "thisWeek";
  return "older";
}
