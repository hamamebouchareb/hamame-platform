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

export function normalizeNotificationText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Infer the most helpful verified destination route from a notification's
 * accent-normalized title + body and category. Every returned route exists
 * under `web/src/app/`.
 */
export function inferNotificationRoute(item: {
  category: string;
  title: string;
  body: string;
}): string {
  const text = normalizeNotificationText(`${item.title} ${item.body}`);

  // 1. Friend requests / new friends → inline Friends panel on /messages
  if (/(demande d['’]ami|nouvel ami|nouvelle amie|\bami\b|\bamis\b|\bfriend\b|\bfriends\b)/.test(text)) {
    return "/messages?tab=friends";
  }

  // 2. Direct messages & study invites
  if (/(vous a ecrit|invitation d['’]etude|\betudier\b|\bdm\b|\bmessage\b|\bmessages\b|\bconversation\b|\bchat\b)/.test(text)) {
    return "/messages";
  }

  // 3. Study groups (disabled — redirect safely to /qcm)
  if (/\b(groupe|groupes|group|groups)\b/.test(text)) {
    return "/qcm";
  }

  // 4. Admin-facing new-order alerts
  if (/(nouvelle commande|commande en attente|a verifier|nouveau recu|en attente de validation)/.test(text)) {
    return "/admin/packs";
  }

  // 5. Pack activated / Premium activated / Pack orders / Offers
  if (/(pack active|premium active|\bcommande\b|\bpack\b|\boffre\b|\boffres\b|\babonnement\b|\bsubscription\b|\bpromo\b|code d['’]activation|\bactivation\b)/.test(text)) {
    return "/offres";
  }

  // 6. Referral rewards
  if (/\b(parrainage|filleul|parrain|referral)\b/.test(text)) {
    return "/profile";
  }

  // 7. Wallet / Recharge / Deposit
  if (/\b(recharge|versement|jeton|jetons|portefeuille|wallet|recu|receipt|paiement|payment)\b/.test(text)) {
    return "/offres";
  }

  // 8. AI Credits
  if (/(credits ia|credit ia|\bai credit)/.test(text)) {
    return "/ai-chat";
  }

  // 9. Points (/points is hidden from student UI — route safely to /dashboard)
  if (/\bpoints\b/.test(text)) {
    return "/dashboard";
  }

  // 10. Leaderboard vs Badges / Streak
  if (/\b(classement|leaderboard|podium|\brang\b)\b/.test(text)) {
    return "/classement";
  }
  if (/\b(badge|badges|trophee|trophees|serie|streak)\b/.test(text)) {
    return "/profile";
  }

  // 11. Spaced repetition / Flashcards & Simulations
  if (/\b(revision|rappel|spaced|flashcard|flashcards)\b/.test(text)) {
    return "/revision";
  }
  if (/\b(simulation|simulations|concours blanc|mock)\b/.test(text)) {
    return "/simulations";
  }

  // 12. Internship reviews (no /stages route exists — route safely to /dashboard)
  if (/\b(stage|stages)\b/.test(text)) {
    return "/dashboard";
  }

  // 13. Moderation / Content review
  if (/\b(approuve|approuvee|refuse|refusee|question|lecon|moderation)\b/.test(text)) {
    return "/review";
  }

  if (item.category === "social") return "/messages";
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
