import { DAY_MS } from "./srs";

export function autoReviewEnabled(settings: { isEnabled: boolean } | null) {
  return settings?.isEnabled ?? true;
}

// The product calendar is Algeria's local day (UTC+1, no DST), not the
// Railway host's calendar. Today's due work already has its own counter.
function algeriaDate(value: Date) {
  return new Date(value.getTime() + 3_600_000).toISOString().slice(0, 10);
}

export function newReviewStats(now: Date) {
  return {
    totalQueued: 0,
    masteredCount: 0,
    forecast: Array.from({ length: 7 }, (_, i) => ({
      date: algeriaDate(new Date(now.getTime() + (i + 1) * DAY_MS)),
      count: 0,
    })),
  };
}

export function countReview(
  stats: ReturnType<typeof newReviewStats>,
  item: { dueAt: Date; lastReviewedAt: Date | null }
) {
  stats.totalQueued++;
  if (item.lastReviewedAt && item.dueAt.getTime() - item.lastReviewedAt.getTime() >= 21 * DAY_MS) {
    stats.masteredCount++;
  }
  const date = algeriaDate(item.dueAt);
  const day = stats.forecast.find((entry) => entry.date === date);
  if (day) day.count++;
}

export function reviewQuestion<T extends {
  bodyRichtext: unknown;
  explanationRichtext: unknown;
  options: { id: string; bodyText: string; orderIndex: number; isCorrect: boolean }[];
}>(question: T, locked: boolean) {
  return {
    ...question,
    explanationLocked: locked,
    bodyRichtext: locked ? null : question.bodyRichtext,
    explanationRichtext: locked ? null : question.explanationRichtext,
    options: locked ? [] : question.options,
  };
}
