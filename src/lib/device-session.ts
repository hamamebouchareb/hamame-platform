export const ACTIVE_SESSION_WINDOW_MS = 30 * 60 * 1000; // 30 minutes
export const MAX_DAILY_TAKEOVERS = 5; // rolling 24h window
export const TAKEOVER_WARNING_THRESHOLD = 4;

const TAKEOVER_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_STORE_ENTRIES = 10_000;
const UNKNOWN_DEVICE_LABEL = "Appareil inconnu";

interface DeviceSessionRecord {
  deviceId: string | null;
  deviceLabel: string;
  lastSeenAt: number;
  takeoverTimestamps: number[];
}

export interface ActiveDeviceConflict {
  deviceLabel: string;
  lastActiveAt: string;
}

export type TakeoverCheckResult =
  | {
      allowed: true;
      usedToday: number;
      maxPerDay: number;
      warning: boolean;
    }
  | {
      allowed: false;
      usedToday: number;
      maxPerDay: number;
      nextAllowedAt: string;
    };

const deviceSessions = new Map<string, DeviceSessionRecord>();

function setRecord(userId: string, record: DeviceSessionRecord): void {
  if (deviceSessions.has(userId)) {
    deviceSessions.delete(userId);
  } else if (deviceSessions.size >= MAX_STORE_ENTRIES) {
    const oldestKey = deviceSessions.keys().next().value;
    if (oldestKey !== undefined) {
      deviceSessions.delete(oldestKey);
    }
  }
  deviceSessions.set(userId, record);
}

function pruneTakeovers(timestamps: number[], now: number): number[] {
  const cutoff = now - TAKEOVER_WINDOW_MS;
  return timestamps.filter((ts) => ts > cutoff);
}

/**
 * Converts a raw User-Agent header into a clean, user-friendly device label
 * such as "iPhone · Safari", "Android · Chrome", "Windows · Chrome",
 * "Mac · Safari", "Linux · Firefox", or "Appareil inconnu".
 */
export function parseDeviceLabel(userAgent?: string | null): string {
  if (!userAgent || !userAgent.trim()) {
    return UNKNOWN_DEVICE_LABEL;
  }

  const ua = userAgent.trim();

  let os: string | null = null;
  if (/iPhone/i.test(ua)) {
    os = "iPhone";
  } else if (/iPad/i.test(ua)) {
    os = "iPad";
  } else if (/Android/i.test(ua)) {
    os = "Android";
  } else if (/Windows/i.test(ua)) {
    os = "Windows";
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    os = "Mac";
  } else if (/Linux/i.test(ua)) {
    os = "Linux";
  }

  let browser: string | null = null;
  if (/Edg(?:A|iOS)?\//i.test(ua)) {
    browser = "Edge";
  } else if (/OPR\/|Opera/i.test(ua)) {
    browser = "Opera";
  } else if (/SamsungBrowser\//i.test(ua)) {
    browser = "Samsung Internet";
  } else if (/FxiOS\/|Firefox\//i.test(ua)) {
    browser = "Firefox";
  } else if (/CriOS\/|Chrome\//i.test(ua)) {
    browser = "Chrome";
  } else if (/Safari\//i.test(ua)) {
    browser = "Safari";
  }

  if (os && browser) return `${os} · ${browser}`;
  if (os) return os;
  if (browser) return browser;
  return UNKNOWN_DEVICE_LABEL;
}

export function registerActiveDevice(
  userId: string,
  options: { deviceId?: string | null; deviceLabel: string }
): void {
  const now = Date.now();
  const existing = deviceSessions.get(userId);
  const takeoverTimestamps = existing ? pruneTakeovers(existing.takeoverTimestamps, now) : [];
  const normalizedDeviceId = options.deviceId?.trim() || null;

  setRecord(userId, {
    deviceId: normalizedDeviceId,
    deviceLabel: options.deviceLabel || UNKNOWN_DEVICE_LABEL,
    lastSeenAt: now,
    takeoverTimestamps,
  });
}

export function clearActiveDevice(userId: string): void {
  const existing = deviceSessions.get(userId);
  if (!existing) return;

  const recentTakeovers = pruneTakeovers(existing.takeoverTimestamps, Date.now());
  if (recentTakeovers.length === 0) {
    deviceSessions.delete(userId);
    return;
  }

  // Keep recent takeover timestamps so logging out cannot reset the 24h anti-sharing limit.
  setRecord(userId, {
    deviceId: null,
    deviceLabel: UNKNOWN_DEVICE_LABEL,
    lastSeenAt: 0,
    takeoverTimestamps: recentTakeovers,
  });
}

export function touchActiveDevice(userId: string, deviceLabel?: string): void {
  const now = Date.now();
  const existing = deviceSessions.get(userId);
  if (!existing) {
    setRecord(userId, {
      deviceId: null,
      deviceLabel: deviceLabel || UNKNOWN_DEVICE_LABEL,
      lastSeenAt: now,
      takeoverTimestamps: [],
    });
    return;
  }

  const nextLabel =
    existing.deviceLabel !== UNKNOWN_DEVICE_LABEL
      ? existing.deviceLabel
      : deviceLabel || UNKNOWN_DEVICE_LABEL;

  setRecord(userId, {
    ...existing,
    deviceLabel: nextLabel,
    lastSeenAt: now,
  });
}

export function getActiveDeviceLabel(userId: string): string | null {
  const existing = deviceSessions.get(userId);
  if (!existing || existing.lastSeenAt <= 0) return null;
  return existing.deviceLabel;
}

export function isSameActiveDevice(
  userId: string,
  incomingDeviceId: string | null | undefined
): boolean {
  const normalizedIncoming = incomingDeviceId?.trim() || null;
  if (!normalizedIncoming) return false;
  const existing = deviceSessions.get(userId);
  return Boolean(existing && existing.lastSeenAt > 0 && existing.deviceId === normalizedIncoming);
}

export function getRecentTakeoverCount(userId: string): number {
  const existing = deviceSessions.get(userId);
  if (!existing) return 0;
  const now = Date.now();
  const recent = pruneTakeovers(existing.takeoverTimestamps, now);
  if (recent.length !== existing.takeoverTimestamps.length) {
    setRecord(userId, { ...existing, takeoverTimestamps: recent });
  }
  return recent.length;
}

export function getActiveDeviceConflict(
  userId: string,
  incomingDeviceId: string | null | undefined,
  dbLastActiveAt: Date | null | undefined
): ActiveDeviceConflict | null {
  const now = Date.now();
  const existing = deviceSessions.get(userId);
  const memLastSeen = existing && existing.lastSeenAt > 0 ? existing.lastSeenAt : 0;
  const dbLastSeen = dbLastActiveAt ? dbLastActiveAt.getTime() : 0;
  const effectiveLastSeen = Math.max(memLastSeen, dbLastSeen);

  if (effectiveLastSeen <= 0 || now - effectiveLastSeen > ACTIVE_SESSION_WINDOW_MS) {
    return null;
  }

  const normalizedIncoming = incomingDeviceId?.trim() || null;
  if (normalizedIncoming && existing?.deviceId && normalizedIncoming === existing.deviceId) {
    return null;
  }

  const deviceLabel =
    existing && existing.lastSeenAt > 0 ? existing.deviceLabel : UNKNOWN_DEVICE_LABEL;

  return {
    deviceLabel,
    lastActiveAt: new Date(effectiveLastSeen).toISOString(),
  };
}

export function checkAndRecordTakeover(userId: string): TakeoverCheckResult {
  const now = Date.now();
  const existing = deviceSessions.get(userId);
  const recent = existing ? pruneTakeovers(existing.takeoverTimestamps, now) : [];

  if (recent.length >= MAX_DAILY_TAKEOVERS) {
    const oldest = recent[0];
    if (existing) {
      setRecord(userId, { ...existing, takeoverTimestamps: recent });
    }
    return {
      allowed: false,
      usedToday: recent.length,
      maxPerDay: MAX_DAILY_TAKEOVERS,
      nextAllowedAt: new Date(oldest + TAKEOVER_WINDOW_MS).toISOString(),
    };
  }

  const updated = [...recent, now];
  setRecord(userId, {
    deviceId: existing?.deviceId ?? null,
    deviceLabel: existing?.deviceLabel ?? UNKNOWN_DEVICE_LABEL,
    lastSeenAt: existing?.lastSeenAt ?? 0,
    takeoverTimestamps: updated,
  });

  return {
    allowed: true,
    usedToday: updated.length,
    maxPerDay: MAX_DAILY_TAKEOVERS,
    warning: updated.length >= TAKEOVER_WARNING_THRESHOLD,
  };
}

export function resetDeviceSessionStoreForTests(): void {
  deviceSessions.clear();
}
