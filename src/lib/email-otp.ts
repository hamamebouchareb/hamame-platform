import { createHash, randomBytes, randomInt, timingSafeEqual } from "crypto";

export const OTP_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_SENDS_PER_24H = 5;
export const MAX_OTP_STORE_ENTRIES = 10_000;

const OTP_SEND_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours

interface EmailOtpRecord {
  email: string;
  codeHash: string | null;
  codeSalt: string | null;
  expiresAt: number;
  attempts: number;
  lastSentAt: number;
  sendTimestamps: number[];
}

export type IssueEmailOtpResult =
  | {
      ok: true;
      code: string;
      expiresAt: number;
      cooldownSeconds: number;
    }
  | {
      ok: false;
      code: "OTP_COOLDOWN" | "OTP_DAILY_LIMIT";
      retryAfterSeconds: number;
    };

export type VerifyEmailOtpResult =
  | { ok: true }
  | { ok: false; code: "OTP_EXPIRED_OR_MISSING" }
  | { ok: false; code: "OTP_TOO_MANY_ATTEMPTS" }
  | { ok: false; code: "OTP_INVALID"; remainingAttempts: number };

const otpStore = new Map<string, EmailOtpRecord>();

function setRecord(userId: string, record: EmailOtpRecord): void {
  if (otpStore.has(userId)) {
    otpStore.delete(userId);
  } else if (otpStore.size >= MAX_OTP_STORE_ENTRIES) {
    const oldestKey = otpStore.keys().next().value;
    if (oldestKey !== undefined) {
      otpStore.delete(oldestKey);
    }
  }
  otpStore.set(userId, record);
}

function pruneSends(timestamps: number[], now: number): number[] {
  const cutoff = now - OTP_SEND_WINDOW_MS;
  return timestamps.filter((ts) => ts > cutoff);
}

function hashOtpCode(code: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${code}`).digest("hex");
}

function normalizeOtpEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function issueEmailOtp(
  userId: string,
  email: string,
  options?: { bypassCooldown?: boolean }
): IssueEmailOtpResult {
  const now = Date.now();
  const normalizedEmail = normalizeOtpEmail(email);
  const existing = otpStore.get(userId);
  const recentSends = existing ? pruneSends(existing.sendTimestamps, now) : [];

  if (!options?.bypassCooldown && existing && existing.lastSentAt > 0) {
    const elapsed = now - existing.lastSentAt;
    if (elapsed < OTP_RESEND_COOLDOWN_MS) {
      const retryAfterSeconds = Math.max(1, Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000));
      return {
        ok: false,
        code: "OTP_COOLDOWN",
        retryAfterSeconds,
      };
    }
  }

  if (recentSends.length >= OTP_MAX_SENDS_PER_24H) {
    const oldest = recentSends[0];
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldest + OTP_SEND_WINDOW_MS - now) / 1000)
    );
    if (existing) {
      setRecord(userId, { ...existing, sendTimestamps: recentSends });
    }
    return {
      ok: false,
      code: "OTP_DAILY_LIMIT",
      retryAfterSeconds,
    };
  }

  const code = randomInt(100_000, 1_000_000).toString();
  const codeSalt = randomBytes(16).toString("hex");
  const codeHash = hashOtpCode(code, codeSalt);
  const expiresAt = now + OTP_TTL_MS;

  setRecord(userId, {
    email: normalizedEmail,
    codeHash,
    codeSalt,
    expiresAt,
    attempts: 0,
    lastSentAt: now,
    sendTimestamps: [...recentSends, now],
  });

  return {
    ok: true,
    code,
    expiresAt,
    cooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
  };
}

export function verifyEmailOtp(
  userId: string,
  email: string,
  candidateCode: string
): VerifyEmailOtpResult {
  const now = Date.now();
  const normalizedEmail = normalizeOtpEmail(email);
  const normalizedCode = candidateCode.replace(/[\s-]+/g, "");
  const existing = otpStore.get(userId);

  if (!existing || !existing.codeHash || !existing.codeSalt) {
    return { ok: false, code: "OTP_EXPIRED_OR_MISSING" };
  }

  if (existing.email !== normalizedEmail || now > existing.expiresAt) {
    return { ok: false, code: "OTP_EXPIRED_OR_MISSING" };
  }

  if (existing.attempts >= OTP_MAX_ATTEMPTS) {
    return { ok: false, code: "OTP_TOO_MANY_ATTEMPTS" };
  }

  const expectedBuf = Buffer.from(existing.codeHash, "hex");
  const candidateBuf = Buffer.from(hashOtpCode(normalizedCode, existing.codeSalt), "hex");
  const matches =
    expectedBuf.length === candidateBuf.length && timingSafeEqual(expectedBuf, candidateBuf);

  if (!matches) {
    const nextAttempts = existing.attempts + 1;
    if (nextAttempts >= OTP_MAX_ATTEMPTS) {
      // Burn active code while preserving sendTimestamps & lastSentAt for rate limiting.
      setRecord(userId, {
        ...existing,
        codeHash: null,
        codeSalt: null,
        expiresAt: 0,
        attempts: nextAttempts,
      });
      return { ok: false, code: "OTP_TOO_MANY_ATTEMPTS" };
    }

    setRecord(userId, {
      ...existing,
      attempts: nextAttempts,
    });
    return {
      ok: false,
      code: "OTP_INVALID",
      remainingAttempts: OTP_MAX_ATTEMPTS - nextAttempts,
    };
  }

  // Single-use: clear active code while preserving send history.
  setRecord(userId, {
    ...existing,
    codeHash: null,
    codeSalt: null,
    expiresAt: 0,
    attempts: 0,
  });

  return { ok: true };
}

export function clearEmailOtpForUser(userId: string): void {
  const existing = otpStore.get(userId);
  if (!existing) return;
  const recentSends = pruneSends(existing.sendTimestamps, Date.now());
  if (recentSends.length === 0) {
    otpStore.delete(userId);
    return;
  }
  setRecord(userId, {
    ...existing,
    codeHash: null,
    codeSalt: null,
    expiresAt: 0,
    attempts: 0,
    sendTimestamps: recentSends,
  });
}

export function resetEmailOtpStoreForTests(): void {
  otpStore.clear();
}
