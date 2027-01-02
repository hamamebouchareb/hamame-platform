import { normalizePhone } from "./normalize-phone";

// Per-account login failure limit, independent of the caller's IP: rotating or
// spoofing addresses does not help, and a classmate on the same Wi-Fi is never
// affected. Identifiers with no account are counted the same way, so a 429 does
// not reveal whether an account exists. In-memory and single-instance, like
// src/middleware/rateLimit.ts.

export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_ENTRIES = 20_000;

interface FailureEntry {
  count: number;
  resetAt: number;
}

const failures = new Map<string, FailureEntry>();

export function loginAttemptKeys(identity: { email?: string | null; phone?: string | null }): string[] {
  return [
    ...(identity.email ? [`email:${identity.email.toLowerCase()}`] : []),
    ...(identity.phone ? [`phone:${normalizePhone(identity.phone)}`] : []),
  ];
}

/**
 * Counts an attempt as failed before the password is checked, so a burst of
 * parallel guesses cannot slip under the limit. Returns null when allowed, or
 * the seconds to wait. Undo with `releaseLoginAttempt` or `clearLoginFailures`.
 */
export function reserveLoginAttempt(keys: readonly string[], now = Date.now()): number | null {
  for (const key of keys) {
    const entry = failures.get(key);
    if (entry && now < entry.resetAt && entry.count >= LOGIN_MAX_FAILURES) {
      return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    }
  }
  for (const key of keys) {
    const entry = failures.get(key);
    if (entry && now < entry.resetAt) {
      entry.count += 1;
    } else {
      failures.delete(key);
      failures.set(key, { count: 1, resetAt: now + LOGIN_FAILURE_WINDOW_MS });
    }
  }
  // Insertion order is expiry order, so the oldest entries are dropped first.
  for (const [key, entry] of failures) {
    if (failures.size <= MAX_ENTRIES && now < entry.resetAt) break;
    failures.delete(key);
  }
  return null;
}

/** Gives one attempt back: the server failed, not the password. */
export function releaseLoginAttempt(keys: readonly string[]): void {
  for (const key of keys) {
    const entry = failures.get(key);
    if (entry && entry.count > 0) entry.count -= 1;
  }
}

/** Correct password or completed reset: the owner starts from zero again. */
export function clearLoginFailures(keys: readonly string[]): void {
  for (const key of keys) failures.delete(key);
}
