export const DEFAULT_UNTIMED_SESSION_CAP_SECONDS = 5400; // 90 min — matches backend daily-goal.ts & progress.routes.ts

/**
 * Computes a session's elapsed duration in seconds, floored at 0 and clamped to
 * `timeLimitSeconds` (or 90 minutes for untimed sessions) so sessions left open
 * overnight never display absurd multi-hour durations.
 */
export function computeSessionDurationSeconds(
  startedAt: string | Date,
  completedAt: string | Date | null | undefined,
  timeLimitSeconds?: number | null
): number | null {
  if (!completedAt) return null;
  const startMs = startedAt instanceof Date ? startedAt.getTime() : Date.parse(startedAt);
  const endMs = completedAt instanceof Date ? completedAt.getTime() : Date.parse(completedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;

  const elapsed = Math.max(0, Math.round((endMs - startMs) / 1000));
  const cap =
    typeof timeLimitSeconds === "number" && Number.isFinite(timeLimitSeconds) && timeLimitSeconds > 0
      ? timeLimitSeconds
      : DEFAULT_UNTIMED_SESSION_CAP_SECONDS;

  return Math.min(elapsed, cap);
}

/**
 * Formats a study duration in seconds cleanly for compact UI badges and KPI tiles:
 * - `< 60s`    -> `45s`
 * - `< 3600s`  -> `12 min 05s` or `12 min`
 * - `>= 3600s` -> `1h 12m` or `1h`
 */
export function formatStudyDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) {
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return rem === 0 ? `${mins} min` : `${mins} min ${rem.toString().padStart(2, "0")}s`;
  }
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  return mins === 0 ? `${hours}h` : `${hours}h ${mins.toString().padStart(2, "0")}m`;
}
