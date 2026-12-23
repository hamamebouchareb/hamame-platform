import dns from "dns";

export const DISPOSABLE_DOMAINS: ReadonlySet<string> = new Set([
  // Yopmail family
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "cool.fr.nf",
  "jetable.fr.nf",
  "nospam.ze.tc",
  "nomail.xl.cx",
  "mega.zik.dj",
  "speed.1s.fr",
  "courriel.fr.nf",
  "moncourrier.fr.nf",
  "monemail.fr.nf",
  "monmail.fr.nf",
  // Temp-mail / 10minutemail / Guerrillamail / Mailinator
  "tempmail.com",
  "temp-mail.org",
  "temp-mail.io",
  "temp-mail.ru",
  "temp-mail.de",
  "tempmailo.com",
  "tempmailaddress.com",
  "tempmailer.com",
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.org",
  "10minutemail.co.uk",
  "10minmail.com",
  "10mail.org",
  "20minutemail.com",
  "20minutemail.it",
  "guerrillamail.com",
  "guerrillamail.org",
  "guerrillamail.net",
  "guerrillamail.biz",
  "guerrillamail.de",
  "guerrillamail.info",
  "guerrillamailblock.com",
  "sharklasers.com",
  "grr.la",
  "pokemail.net",
  "spam4.me",
  "mailinator.com",
  "mailinator.net",
  "mailinator.org",
  "mailinator2.com",
  "maildrop.cc",
  "trashmail.com",
  "trashmail.me",
  "trashmail.net",
  "trashmail.org",
  "trashmail.de",
  "trashmail.io",
  "trash-mail.com",
  "trashemail.de",
  // Mohmal / Nada / Dispostable / Fakemail / Burner / Throwaway
  "mohmal.com",
  "mohmal.im",
  "mohmal.in",
  "mohmal.tech",
  "getnada.com",
  "nada.email",
  "nada.ltd",
  "dispostable.com",
  "fakemail.net",
  "fakemailgenerator.com",
  "fakeinbox.com",
  "emailondeck.com",
  "burnermail.io",
  "minuteinbox.com",
  "throwawaymail.com",
  "throwaway.email",
  "tempinbox.com",
  "mytemp.email",
  "mailnesia.com",
  "tempail.com",
  "inboxkitten.com",
  // Additional high-frequency disposable providers
  "mailcatch.com",
  "mailtemp.net",
  "mailsac.com",
  "mailnull.com",
  "mailnator.com",
  "mailhazard.com",
  "mailscrap.com",
  "mailseal.de",
  "mailshell.com",
  "mailsiphon.com",
  "mailzilla.com",
  "mintemail.com",
  "mytrashmail.com",
  "harakirimail.com",
  "incognitomail.org",
  "incognitomail.com",
  "instant-mail.de",
  "jetable.org",
  "jetable.net",
  "jetable.com",
  "kasmail.com",
  "koszmail.pl",
  "kurzepost.de",
  "meltmail.com",
  "moakt.com",
  "moakt.ws",
  "moakt.cc",
  "mt2015.com",
  "nwytg.net",
  "objectmail.com",
  "one-time.email",
  "opayq.com",
  "owlpic.com",
  "pookmail.com",
  "proxymail.eu",
  "putthisinyourspamdatabase.com",
  "quickinbox.com",
  "rcpt.at",
  "rhyta.com",
  "rppkn.com",
  "safe-mail.net",
  "selfdestructingmail.com",
  "sendspamhere.com",
  "shitmail.me",
  "skeefmail.com",
  "slaskpost.se",
  "slipry.net",
  "smellfear.com",
  "snakemail.com",
  "sneakemail.com",
  "sofimail.com",
  "sofort-mail.de",
  "sogetthis.com",
  "spamavert.com",
  "spambox.us",
  "spamcannon.com",
  "spamcero.com",
  "spamcorptastic.com",
  "spamcowboy.com",
  "spamday.com",
  "spamex.com",
  "spamfree24.org",
  "spamgourmet.com",
  "spamherelots.com",
  "spamhereplease.com",
  "spamhole.com",
  "spaml.com",
  "spammotel.com",
  "spamobox.com",
  "spamoff.de",
  "spamslicer.com",
  "spamspot.com",
  "spamthis.co.uk",
  "spamtrail.com",
  "superrito.com",
  "teleworm.us",
  "temp-link.net",
  "tempemail.net",
  "tempemail.org",
  "tempmail.de",
  "tempmail.eu",
  "tempmail.us",
  "tempr.email",
  "thankyou2010.com",
  "thisisnotmyrealemail.com",
  "tmail.ws",
  "tmailinator.com",
  "tmpmail.org",
  "tmpmail.net",
  "wegwerfmail.de",
  "wegwerfmail.net",
  "wegwerfmail.org",
  "wh4f.org",
  "willselfdestruct.com",
  "zehnminuten.de",
  "zippymail.info",
  "crazymailing.com",
  "dropmail.me",
  "emailfake.com",
  "emkei.cz",
  "eyepaste.com",
  "filzmail.com",
  "fivemail.de",
  "fleckens.hu",
  "generator.email",
  "getairmail.com",
  "gishpuppy.com",
  "guerillamail.com",
  "armyspy.com",
  "cuvox.de",
  "dayrep.com",
  "einrot.com",
  "gustr.com",
  "jourrapide.com",
  "teleworm.com",
]);

export const COMMON_DOMAIN_TYPOS: ReadonlyMap<string, string> = new Map([
  ["gamil.com", "gmail.com"],
  ["gmaill.com", "gmail.com"],
  ["gmial.com", "gmail.com"],
  ["gnail.com", "gmail.com"],
  ["gmail.con", "gmail.com"],
  ["gmail.co", "gmail.com"],
  ["gmail.cm", "gmail.com"],
  ["gmail.dz", "gmail.com"],
  ["hotmal.com", "hotmail.com"],
  ["hotmial.com", "hotmail.com"],
  ["hotmail.con", "hotmail.com"],
  ["outlok.com", "outlook.com"],
  ["outllok.com", "outlook.com"],
  ["outlook.con", "outlook.com"],
  ["yaho.com", "yahoo.com"],
  ["yahooo.com", "yahoo.com"],
  ["yahoo.con", "yahoo.com"],
  ["iclod.com", "icloud.com"],
  ["icloud.con", "icloud.com"],
  ["live.con", "live.com"],
]);

export const TRUSTED_FAST_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "outlook.fr",
  "hotmail.com",
  "hotmail.fr",
  "yahoo.com",
  "yahoo.fr",
  "icloud.com",
  "live.com",
  "live.fr",
  "proton.me",
  "protonmail.com",
]);

export type EmailRealnessResult =
  | { ok: true }
  | { ok: false; code: "EMAIL_TYPO_SUGGESTION"; suggestedEmail: string; message: string }
  | { ok: false; code: "DISPOSABLE_EMAIL_NOT_ALLOWED"; message: string }
  | { ok: false; code: "INVALID_EMAIL_DOMAIN"; message: string };

const MX_CACHE_MAX_ENTRIES = 5000;
const MX_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MX_TIMEOUT_MS = 2000;

const mxCache = new Map<string, { valid: boolean; expiresAt: number }>();

function setMxCache(domain: string, valid: boolean): void {
  const now = Date.now();
  if (mxCache.has(domain)) {
    mxCache.delete(domain);
  } else if (mxCache.size >= MX_CACHE_MAX_ENTRIES) {
    const oldestKey = mxCache.keys().next().value;
    if (oldestKey !== undefined) {
      mxCache.delete(oldestKey);
    }
  }
  mxCache.set(domain, { valid, expiresAt: now + MX_CACHE_TTL_MS });
}

function getMxCache(domain: string): boolean | null {
  const entry = mxCache.get(domain);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    mxCache.delete(domain);
    return null;
  }
  return entry.valid;
}

export function isDisposableDomain(domain: string): boolean {
  const normalized = domain.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized) return false;
  if (DISPOSABLE_DOMAINS.has(normalized)) return true;

  // Match subdomains (e.g., sub.yopmail.com -> yopmail.com)
  const parts = normalized.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    const candidate = parts.slice(i).join(".");
    if (DISPOSABLE_DOMAINS.has(candidate)) {
      return true;
    }
  }
  return false;
}

async function resolveMxWithTimeout(domain: string): Promise<"valid" | "invalid" | "transient"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<"transient">((resolve) => {
    timer = setTimeout(() => resolve("transient"), MX_TIMEOUT_MS);
  });

  const lookupPromise = dns.promises
    .resolveMx(domain)
    .then((records): "valid" | "invalid" => (Array.isArray(records) && records.length > 0 ? "valid" : "invalid"))
    .catch((err: NodeJS.ErrnoException): "invalid" | "transient" => {
      if (err?.code === "ENOTFOUND" || err?.code === "ENODATA") {
        return "invalid";
      }
      // EAI_AGAIN, ESERVFAIL, ETIMEOUT, etc. -> fail-open
      return "transient";
    });

  try {
    return await Promise.race([lookupPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function validateEmailRealness(
  email: string,
  options?: { skipMxCheck?: boolean }
): Promise<EmailRealnessResult> {
  const trimmed = email.trim();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return {
      ok: false,
      code: "INVALID_EMAIL_DOMAIN",
      message: "Ce domaine e-mail n'est pas valide. Vérifiez votre adresse e-mail.",
    };
  }

  const localPart = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1).toLowerCase().replace(/\.+$/, "");

  const suggestedDomain = COMMON_DOMAIN_TYPOS.get(domain);
  if (suggestedDomain) {
    const suggestedEmail = `${localPart}@${suggestedDomain}`;
    return {
      ok: false,
      code: "EMAIL_TYPO_SUGGESTION",
      suggestedEmail,
      message: `Vouliez-vous dire ${suggestedEmail} ?`,
    };
  }

  if (isDisposableDomain(domain)) {
    return {
      ok: false,
      code: "DISPOSABLE_EMAIL_NOT_ALLOWED",
      message:
        "Les adresses e-mail temporaires ou jetables ne sont pas autorisées. Utilisez votre adresse personnelle.",
    };
  }

  if (
    TRUSTED_FAST_DOMAINS.has(domain) ||
    options?.skipMxCheck ||
    process.env.NODE_ENV === "test"
  ) {
    return { ok: true };
  }

  const cached = getMxCache(domain);
  if (cached !== null) {
    if (cached) return { ok: true };
    return {
      ok: false,
      code: "INVALID_EMAIL_DOMAIN",
      message:
        "Ce domaine e-mail ne semble pas pouvoir recevoir d'e-mails. Vérifiez votre adresse.",
    };
  }

  const mxStatus = await resolveMxWithTimeout(domain);
  if (mxStatus === "valid") {
    setMxCache(domain, true);
    return { ok: true };
  }
  if (mxStatus === "invalid") {
    setMxCache(domain, false);
    return {
      ok: false,
      code: "INVALID_EMAIL_DOMAIN",
      message:
        "Ce domaine e-mail ne semble pas pouvoir recevoir d'e-mails. Vérifiez votre adresse.",
    };
  }

  // Transient DNS error or timeout -> fail-open without caching
  return { ok: true };
}

export function resetMxCacheForTests(): void {
  mxCache.clear();
}
