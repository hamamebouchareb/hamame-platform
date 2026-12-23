export const DEVICE_ID_STORAGE_KEY = "hamame_device_id";
export const REVOKED_DEVICE_SESSION_KEY = "hamame_session_revoked_device";

function generateDeviceUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const randomPart = () => Math.random().toString(16).slice(2, 10);
  return `dev-${Date.now().toString(16)}-${randomPart()}-${randomPart()}`;
}

/**
 * Returns a persistent per-browser device identifier stored in localStorage.
 * Allows same-device re-login without triggering a single-device conflict.
 */
export function getOrCreateDeviceId(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && existing.trim().length >= 4) {
      return existing.trim();
    }
    const created = generateDeviceUuid();
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return undefined;
  }
}
