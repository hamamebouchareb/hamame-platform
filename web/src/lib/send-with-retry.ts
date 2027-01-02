export interface SendWithRetryOptions {
  /** True when the server refused the item for good, so retrying cannot help. */
  isFinalRejection: (error: unknown) => boolean;
  /** Wait before each retry round; an empty list means a single attempt. */
  retryDelaysMs?: readonly number[];
  concurrency?: number;
  /** Give up once this long has passed without a single item getting through. */
  noProgressLimitMs?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

export interface SendWithRetryResult<T> {
  /** Not delivered, but still deliverable: keep them and let the user retry. */
  failed: T[];
  /** Refused for good by the server. */
  rejected: T[];
}

// The no-progress limit stays under the server's 30 s exam grace period
// (EXAM_ANSWER_GRACE_MS). A slow connection that keeps delivering is not cut off.
const DEFAULT_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_NO_PROGRESS_LIMIT_MS = 25_000;

/** Sends every item, retrying failures with backoff. Never throws: inspect the result. */
export async function sendWithRetry<T>(
  items: readonly T[],
  send: (item: T) => Promise<void>,
  options: SendWithRetryOptions
): Promise<SendWithRetryResult<T>> {
  const retryDelays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const noProgressLimit = options.noProgressLimitMs ?? DEFAULT_NO_PROGRESS_LIMIT_MS;
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const rejected: T[] = [];
  let pending = [...items];
  let lastProgressAt = now();

  for (let round = 0; pending.length > 0; round += 1) {
    const failed: T[] = [];
    for (let start = 0; start < pending.length; start += concurrency) {
      if (start > 0 && now() - lastProgressAt >= noProgressLimit) {
        failed.push(...pending.slice(start));
        break;
      }
      const batch = pending.slice(start, start + concurrency);
      const results = await Promise.allSettled(batch.map((item) => send(item)));
      results.forEach((result, index) => {
        const item = batch[index]!;
        if (result.status === "fulfilled") lastProgressAt = now();
        else if (options.isFinalRejection(result.reason)) rejected.push(item);
        else failed.push(item);
      });
    }
    pending = failed;

    const delay = retryDelays[round];
    if (pending.length === 0 || delay === undefined) break;
    if (now() - lastProgressAt + delay >= noProgressLimit) break;
    await wait(delay);
  }

  return { failed: pending, rejected };
}
