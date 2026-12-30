export type OrderLabelLang = "fr" | "en";

const FRENCH_YEAR_ORDINALS: Record<number, string> = {
  1: "1ère année",
  2: "2ème année",
  3: "3ème année",
  4: "4ème année",
  5: "5ème année",
  6: "6ème année",
};

export function formatOrderDuration(
  duration: string | null | undefined,
  lang: OrderLabelLang = "fr"
): string {
  const normalized = duration?.trim().toLowerCase() ?? "";
  if (normalized === "1m") return lang === "en" ? "1 month" : "1 mois";
  if (normalized === "3m") return lang === "en" ? "3 months" : "3 mois";
  if (normalized === "1y") return lang === "en" ? "1 year" : "1 an";
  return duration?.trim() || "-";
}

export function formatYearLabel(
  yearLabel: string | null | undefined,
  lang: OrderLabelLang = "fr"
): string {
  const trimmed = yearLabel?.trim() ?? "";
  if (!trimmed) return "";
  if (lang === "fr") {
    const match = trimmed.match(/^year\s*([1-6])$/i);
    if (match) {
      const n = Number(match[1]);
      return FRENCH_YEAR_ORDINALS[n] ?? trimmed;
    }
  }
  return trimmed;
}

export function formatPackDisplayName(opts: {
  packSlug?: string | null;
  facultyName?: string | null;
  yearLabel?: string | null;
  lang?: OrderLabelLang;
}): string {
  const lang = opts.lang ?? "fr";
  const slug = opts.packSlug?.trim() ?? "";
  const facultyName = opts.facultyName?.trim() || null;
  const formattedYear = formatYearLabel(opts.yearLabel, lang);

  let baseTitle = "";

  const externatMatch = slug.match(/^externat-y([1-6])$/i);
  if (externatMatch) {
    const n = Number(externatMatch[1]);
    baseTitle =
      lang === "en"
        ? `Externat Year ${n}`
        : `Externat ${FRENCH_YEAR_ORDINALS[n] ?? `${n}ème année`}`;
  } else if (/^residanat(?:-[a-z0-9-]+)?$/i.test(slug)) {
    baseTitle = "Résidanat";
  } else if (/^annales(?:-[a-z0-9-]+)?$/i.test(slug)) {
    baseTitle = lang === "en" ? "Official Past Exams" : "Annales Officielles";
  } else if (formattedYear) {
    baseTitle = formattedYear;
  } else if (slug) {
    baseTitle = slug;
  }

  if (facultyName) {
    return baseTitle ? `${baseTitle} · ${facultyName}` : facultyName;
  }
  return baseTitle || "-";
}

export function formatPaymentMethodLabel(
  method: string | null | undefined,
  finalPriceDzd?: number | null,
  discountReason?: string | null,
  lang: OrderLabelLang = "fr"
): string {
  const normalized = method?.trim().toLowerCase() ?? "";
  if (
    finalPriceDzd === 0 ||
    normalized === "promo_100" ||
    normalized === "free" ||
    discountReason === "free"
  ) {
    return lang === "en" ? "Free offer (0 DA)" : "Offre gratuite (0 DA)";
  }
  if (normalized === "slickpay") {
    return lang === "en"
      ? "CIB / Edahabia Card (Slick-Pay)"
      : "Carte CIB / Edahabia (Slick-Pay)";
  }
  if (normalized === "edahabia_cib") {
    return "Edahabia / CIB (Chargily)";
  }
  if (normalized === "baridimob") {
    return "BaridiMob";
  }
  if (normalized === "ccp") {
    return "CCP";
  }
  if (normalized === "activation_code") {
    return lang === "en" ? "Activation code" : "Code d'activation";
  }
  return method?.trim() || "-";
}

export function formatOrderStatusLabel(
  status: string | null | undefined,
  lang: OrderLabelLang = "fr"
): string {
  const normalized = status?.trim().toLowerCase() ?? "";
  if (normalized === "approved") return lang === "en" ? "Approved" : "Validée";
  if (normalized === "pending") return lang === "en" ? "Pending" : "En attente";
  if (normalized === "rejected") return lang === "en" ? "Rejected" : "Refusée";
  return status?.trim() || "-";
}

export function formatOrderDecisionNote(
  note: string | null | undefined,
  lang: OrderLabelLang = "fr"
): string {
  const trimmed = note?.trim() ?? "";
  if (!trimmed) return "";
  if (lang !== "fr") return trimmed;

  const lower = trimmed.toLowerCase();
  if (lower === "paid via slick-pay webhook (cib / edahabia)") {
    return "Payé automatiquement via webhook Slick-Pay (CIB / Edahabia)";
  }
  if (lower === "paid via slick-pay (cib / edahabia)") {
    return "Payé via Slick-Pay (CIB / Edahabia)";
  }
  if (lower === "paid via chargily webhook (edahabia/cib)" || lower === "paid via chargily webhook (edahabia / cib)") {
    return "Payé automatiquement via webhook Chargily (Edahabia / CIB)";
  }
  if (lower === "paid via chargily (edahabia/cib)" || lower === "paid via chargily (edahabia / cib)") {
    return "Payé via Chargily (Edahabia / CIB)";
  }
  if (/^slick-pay:\s*(failed|canceled|cancelled|expired|rejected)$/i.test(trimmed)) {
    return "Paiement Slick-Pay échoué ou annulé";
  }
  if (/^chargily:\s*(failed|canceled|cancelled|expired|rejected)$/i.test(trimmed)) {
    return "Paiement Chargily échoué ou annulé";
  }
  if (lower === "100% promo code instant unlock") {
    return "Activation instantanée (code promo 100 %)";
  }
  if (lower === "slick-pay provider error" || lower === "provider error") {
    return "Erreur temporaire du prestataire de paiement";
  }

  return trimmed;
}
