import { prisma } from "../lib/prisma";

const DEFAULT_DM_RETENTION_DAYS = 30;
const MIN_DM_RETENTION_DAYS = 1;
const MAX_DM_RETENTION_DAYS = 365;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface PurgeExpiredDirectMessagesResult {
  deleted: number;
  skipped: boolean;
}

export interface PurgeExpiredDirectMessagesOptions {
  now?: Date;
  db?: {
    directMessage: {
      deleteMany: typeof prisma.directMessage.deleteMany;
    };
  };
}

/**
 * Parses `DM_RETENTION_DAYS`:
 * - unset / blank / invalid → 30 days
 * - `"0"` or `"off"` (case-insensitive) → null (skip deletion)
 * - positive integer → clamped to [1, 365]
 */
export function resolveDmRetentionDays(raw: string | undefined): number | null {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return DEFAULT_DM_RETENTION_DAYS;
  if (trimmed === "0" || trimmed === "off") return null;
  if (!/^\d+$/.test(trimmed)) return DEFAULT_DM_RETENTION_DAYS;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_DM_RETENTION_DAYS;
  return Math.min(MAX_DM_RETENTION_DAYS, Math.max(MIN_DM_RETENTION_DAYS, parsed));
}

// Daily DM retention cleanup: deletes DirectMessage rows older than DM_RETENTION_DAYS
// (default 30 days) while keeping Conversation rows intact so classmates stay in the
// inbox and empty threads show the study starters.
//
// Swallows all errors and logs via console.error so a DB hiccup at boot or on a 03:00
// tick can never crash the server.
export async function purgeExpiredDirectMessages(
  options: PurgeExpiredDirectMessagesOptions = {}
): Promise<PurgeExpiredDirectMessagesResult> {
  const retentionDays = resolveDmRetentionDays(process.env.DM_RETENTION_DAYS);
  if (retentionDays === null) {
    return { deleted: 0, skipped: true };
  }

  try {
    const now = options.now ?? new Date();
    const cutoff = new Date(now.getTime() - retentionDays * MS_PER_DAY);
    const db = options.db ?? prisma;
    const result = await db.directMessage.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    if (result.count > 0) {
      // eslint-disable-next-line no-console
      console.log(
        `[purgeExpiredDirectMessages] Deleted ${result.count} direct message(s) older than ${retentionDays} days.`
      );
    }
    return { deleted: result.count, skipped: false };
  } catch (err) {
    console.error("[purgeExpiredDirectMessages] Failed to purge expired direct messages:", err);
    return { deleted: 0, skipped: false };
  }
}
