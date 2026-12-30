// Outbound email via the Resend HTTP API (no SDK dependency — plain fetch).
//
// Env:
//   RESEND_API_KEY — required to actually send. When unset, sending is skipped
//     (dev fallback): the caller keeps working and the raw token stays available
//     via the server log + the non-production response body, same as before.
//   EMAIL_FROM — sender identity, e.g. "Hamame <noreply@hamame.app>". Must be a
//     verified sender/domain in Resend. Defaults to "Hamame <noreply@hamame.app>".
//   FRONTEND_URL — base URL of the web app, used to build the /verify?token= and
//     /reset-password?token= links (e.g. "https://hamame-platform-wcpk.vercel.app").
//     Defaults to the local frontend dev server so local setups work with zero config.
//
// Warn-only policy: sending is best-effort. This module never throws — failures
// return false and log a warning so auth flows can never hard-fail on email.

const RESEND_API_URL = "https://api.resend.com/emails";
const EMAIL_REPLY_TO = "support@hamame.app";

export interface VerificationEmailInput {
  to: string;
  token: string;
  fullName: string | null;
  code?: string;
}

export interface PasswordResetEmailInput {
  to: string;
  token: string;
  fullName: string | null;
}

export function buildVerificationLink(token: string): string {
  const base = (process.env.FRONTEND_URL ?? "http://localhost:3001").replace(/\/+$/, "");
  return `${base}/verify?token=${encodeURIComponent(token)}`;
}

export function buildPasswordResetLink(token: string): string {
  const base = (process.env.FRONTEND_URL ?? "http://localhost:3001").replace(/\/+$/, "");
  return `${base}/reset-password?token=${encodeURIComponent(token)}`;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatOtpForDisplay(code: string): string {
  const digits = code.replace(/\D+/g, "");
  if (digits.length === 6) {
    return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  }
  return code;
}

async function sendViaResend(
  to: string,
  kind: string,
  subject: string,
  text: string,
  html?: string
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`[email] RESEND_API_KEY not set — skipping ${kind} email to ${to}`);
    return false;
  }

  const from = process.env.EMAIL_FROM ?? "Hamame <noreply@hamame.app>";

  try {
    const payload: Record<string, unknown> = {
      from,
      reply_to: EMAIL_REPLY_TO,
      to: [to],
      subject,
      text,
    };
    if (html) {
      payload.html = html;
    }

    const response = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.warn(`[email] Resend rejected ${kind} email to ${to}: ${response.status} ${detail}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[email] Failed to send ${kind} email to ${to}: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

export async function sendVerificationEmail(input: VerificationEmailInput): Promise<boolean> {
  const greeting = input.fullName ? `Bonjour ${input.fullName},` : "Bonjour,";
  const link = buildVerificationLink(input.token);

  if (input.code) {
    const formattedCode = formatOtpForDisplay(input.code);
    const subject = `${formattedCode} — Code de vérification Hamame`;
    const text =
      `${greeting}\n\n` +
      `Votre code de vérification Hamame (valable 15 minutes) :\n\n` +
      `${formattedCode}\n\n` +
      `Vous pouvez aussi confirmer votre adresse en un clic (valable 24 heures) :\n${link}\n\n` +
      `Si vous n'avez pas créé ce compte, ignorez simplement cet email.\n` +
      `Besoin d'aide ? Contactez-nous à support@hamame.app.`;

    const safeGreeting = escapeHtml(greeting);
    const safeCode = escapeHtml(formattedCode);
    const safeLink = escapeHtml(link);
    const html = `<!doctype html>
<html lang="fr">
  <body style="margin:0;padding:24px;background-color:#f4f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #d7deea;border-radius:16px;padding:32px;">
      <p style="margin:0 0 8px;font-size:13px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#2563eb;">Hamame</p>
      <h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#0f172a;">Confirmez votre adresse e-mail</h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#475569;">${safeGreeting}<br />Saisissez ce code à 6 chiffres dans Hamame pour vérifier votre compte (valable 15 minutes) :</p>
      <div style="margin:24px 0;padding:20px;text-align:center;background:#eef1f7;border:1px solid #d7deea;border-radius:12px;">
        <span style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:32px;font-weight:700;letter-spacing:0.18em;color:#0f172a;">${safeCode}</span>
      </div>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#475569;">Vous préférez confirmer en un clic ? Utilisez le bouton ci-dessous (valable 24 heures) :</p>
      <p style="margin:0 0 24px;text-align:center;">
        <a href="${safeLink}" style="display:inline-block;padding:12px 24px;background:#2563eb;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;border-radius:9999px;">Vérifier mon adresse e-mail</a>
      </p>
      <p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;">Si vous n'avez pas créé ce compte, ignorez simplement cet e-mail. Besoin d'aide ? Contactez-nous à support@hamame.app.</p>
    </div>
  </body>
</html>`;

    return sendViaResend(input.to, "verification", subject, text, html);
  }

  return sendViaResend(
    input.to,
    "verification",
    "Vérifiez votre adresse email — Hamame",
    `${greeting}\n\nMerci de vous être inscrit sur Hamame. Confirmez votre adresse email en cliquant sur ce lien (valable 24 heures) :\n\n${link}\n\nSi vous n'avez pas créé ce compte, ignorez simplement cet email.\nBesoin d'aide ? Contactez-nous à support@hamame.app.`
  );
}

export async function sendPasswordResetEmail(input: PasswordResetEmailInput): Promise<boolean> {
  const greeting = input.fullName ? `Bonjour ${input.fullName},` : "Bonjour,";
  const link = buildPasswordResetLink(input.token);
  return sendViaResend(
    input.to,
    "password-reset",
    "Réinitialisez votre mot de passe — Hamame",
    `${greeting}\n\nVous avez demandé la réinitialisation de votre mot de passe Hamame. Cliquez sur ce lien (valable 1 heure) :\n\n${link}\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez simplement cet email.\nBesoin d'aide ? Contactez-nous à support@hamame.app.`
  );
}

export interface PackOrderReceiptEmailInput {
  to: string;
  fullName: string | null;
  orderRef: string;
  packLabel: string;
  duration: string;
  expiresAt: Date | null;
  amountDzd: number;
  paymentMethodLabel: string;
  providerCheckoutId?: string | null;
}

function formatDurationFr(duration: string): string {
  const normalized = duration.trim().toLowerCase();
  if (normalized === "1y") return "1 an";
  if (normalized === "3m") return "3 mois";
  if (normalized === "1m") return "1 mois";
  return duration.trim() || "1 mois";
}

export async function sendPackOrderReceiptEmail(
  input: PackOrderReceiptEmailInput
): Promise<boolean> {
  const greeting = input.fullName ? `Bonjour ${input.fullName},` : "Bonjour,";
  const durationLabel = formatDurationFr(input.duration);
  const expiryLabel = input.expiresAt
    ? input.expiresAt.toLocaleDateString("fr-FR", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : null;
  const amountLabel = `${new Intl.NumberFormat("fr-FR").format(input.amountDzd)} DA`;
  const base = (process.env.FRONTEND_URL ?? "http://localhost:3001").replace(/\/+$/, "");
  const offersLink = `${base}/offres?tab=mine`;

  const subject = `Reçu de confirmation ${input.orderRef} — Pack activé sur Hamame`;
  const textLines = [
    greeting,
    "",
    "Votre paiement a été confirmé et votre pack est désormais actif sur Hamame.",
    "",
    `Référence commande : ${input.orderRef}`,
    `Pack : ${input.packLabel}`,
    `Durée : ${durationLabel}${expiryLabel ? ` (actif jusqu'au ${expiryLabel})` : ""}`,
    `Montant : ${amountLabel}`,
    `Méthode de paiement : ${input.paymentMethodLabel}`,
    ...(input.providerCheckoutId ? [`ID Transaction : ${input.providerCheckoutId}`] : []),
    "",
    `Retrouvez vos packs et reçus : ${offersLink}`,
    "",
    "Bon courage pour vos révisions !",
    "L'équipe Hamame — support@hamame.app",
  ];

  const html = `<!doctype html>
<html lang="fr">
  <body style="margin:0;padding:24px;background-color:#f4f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:540px;margin:0 auto;background:#ffffff;border:1px solid #d7deea;border-radius:16px;padding:32px;">
      <p style="margin:0 0 8px;font-size:13px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#10b981;">Hamame · Reçu de confirmation</p>
      <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#0f172a;">Votre pack est activé !</h1>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#475569;">${escapeHtml(greeting)}<br />Votre commande a bien été validée. Voici votre récapitulatif :</p>
      <table style="width:100%;border-collapse:collapse;background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;margin-bottom:24px;">
        <tr><td style="padding:10px 14px;font-size:13px;color:#64748b;">Référence</td><td style="padding:10px 14px;font-size:13px;font-weight:700;font-family:monospace;color:#0f172a;text-align:right;">${escapeHtml(input.orderRef)}</td></tr>
        <tr><td style="padding:10px 14px;font-size:13px;color:#64748b;border-top:1px solid #e2e8f0;">Pack</td><td style="padding:10px 14px;font-size:13px;font-weight:600;color:#0f172a;text-align:right;border-top:1px solid #e2e8f0;">${escapeHtml(input.packLabel)}</td></tr>
        <tr><td style="padding:10px 14px;font-size:13px;color:#64748b;border-top:1px solid #e2e8f0;">Durée</td><td style="padding:10px 14px;font-size:13px;font-weight:600;color:#0f172a;text-align:right;border-top:1px solid #e2e8f0;">${escapeHtml(durationLabel)}${expiryLabel ? ` (jusqu'au ${escapeHtml(expiryLabel)})` : ""}</td></tr>
        <tr><td style="padding:10px 14px;font-size:13px;color:#64748b;border-top:1px solid #e2e8f0;">Montant</td><td style="padding:10px 14px;font-size:14px;font-weight:700;color:#0f172a;text-align:right;border-top:1px solid #e2e8f0;">${escapeHtml(amountLabel)}</td></tr>
        <tr><td style="padding:10px 14px;font-size:13px;color:#64748b;border-top:1px solid #e2e8f0;">Méthode</td><td style="padding:10px 14px;font-size:13px;font-weight:600;color:#0f172a;text-align:right;border-top:1px solid #e2e8f0;">${escapeHtml(input.paymentMethodLabel)}</td></tr>
        ${input.providerCheckoutId ? `<tr><td style="padding:10px 14px;font-size:13px;color:#64748b;border-top:1px solid #e2e8f0;">ID Transaction</td><td style="padding:10px 14px;font-size:12px;font-family:monospace;color:#0f172a;text-align:right;border-top:1px solid #e2e8f0;">${escapeHtml(input.providerCheckoutId)}</td></tr>` : ""}
      </table>
      <p style="margin:0 0 24px;text-align:center;">
        <a href="${escapeHtml(offersLink)}" style="display:inline-block;padding:12px 24px;background:#2563eb;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;border-radius:9999px;">Voir mes packs &amp; reçus</a>
      </p>
      <p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;">Conservez cet e-mail comme justificatif. Besoin d'aide ? Contactez-nous à support@hamame.app.</p>
    </div>
  </body>
</html>`;

  return sendViaResend(input.to, "pack-order-receipt", subject, textLines.join("\n"), html);
}
