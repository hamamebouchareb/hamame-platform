export const DAY_MS = 24 * 60 * 60 * 1000;
export const MIN_EASE_FACTOR = 1.3;
export const MAX_INTERVAL_DAYS = 180;

export interface NextReviewScheduleInput {
  easeFactor: number;
  lastReviewedAt: Date | null;
  quality: number;
  now: Date;
}

export interface NextReviewScheduleResult {
  easeFactor: number;
  lastReviewedAt: Date | null;
  dueAt: Date;
  intervalDays: number;
}

/**
 * Computes the next spaced-repetition review schedule (SM-2 adapted to
 * ReviewQueueItem's schema, which tracks `easeFactor` and `lastReviewedAt`
 * without explicit repetition count or previous interval columns).
 */
export function computeNextReviewSchedule({
  easeFactor,
  lastReviewedAt,
  quality,
  now,
}: NextReviewScheduleInput): NextReviewScheduleResult {
  if (quality < 3) {
    const intervalDays = 1;
    return {
      easeFactor,
      lastReviewedAt: null,
      dueAt: new Date(now.getTime() + intervalDays * DAY_MS),
      intervalDays,
    };
  }

  const newEaseFactor = Math.max(
    MIN_EASE_FACTOR,
    easeFactor + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02))
  );

  let rawIntervalDays: number;
  if (lastReviewedAt === null) {
    if (quality === 3) {
      rawIntervalDays = 1;
    } else if (quality === 4) {
      rawIntervalDays = 3;
    } else {
      rawIntervalDays = 6;
    }
  } else {
    const daysSince = Math.max(1, (now.getTime() - lastReviewedAt.getTime()) / DAY_MS);
    if (quality === 3) {
      rawIntervalDays = Math.max(1, daysSince * 1.2);
    } else if (quality === 4) {
      rawIntervalDays = Math.max(1, daysSince * newEaseFactor);
    } else {
      rawIntervalDays = Math.max(1, daysSince * newEaseFactor * 1.3);
    }
  }

  const intervalDays = Math.min(rawIntervalDays, MAX_INTERVAL_DAYS);
  const dueAt = new Date(now.getTime() + intervalDays * DAY_MS);

  return {
    easeFactor: newEaseFactor,
    lastReviewedAt: now,
    dueAt,
    intervalDays,
  };
}
