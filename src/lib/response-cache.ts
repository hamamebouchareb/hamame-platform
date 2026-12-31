/**
 * Bounded in-memory TTL + Stale-While-Revalidate (SWR) cache with LRU eviction
 * and in-flight request coalescing (thundering-herd / stampede protection).
 *
 * When 1,000 students hit the same heavy read endpoint simultaneously, only ONE
 * Postgres query executes; all concurrent callers share the in-flight promise.
 * With `staleTtlMs` (or `getOrLoadCachedSWR`), requests past the fresh TTL but
 * within the stale window receive the cached value immediately while a single
 * coalesced background refresh updates the cache safely.
 *
 * In test mode (`NODE_ENV === "test"`), caching is bypassed by default so
 * cross-test database state never leaks via stale entries. Unit tests that
 * specifically test this module pass `{ bypassTestMode: true }`.
 */

const MAX_CACHE_ENTRIES = 500;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  staleUntil: number;
}

export interface CacheLoadOptions {
  /** Force caching even when `NODE_ENV === "test"` (for response-cache unit tests). */
  bypassTestMode?: boolean;
  /**
   * Total stale window in ms from write time (e.g. `ttlMs = 15m`, `staleTtlMs = 60m`).
   * Between `expiresAt` and `staleUntil`, callers receive the stale value immediately
   * and a single coalesced background refresh is triggered.
   */
  staleTtlMs?: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();

function shouldBypassCache(options?: CacheLoadOptions): boolean {
  if (options?.bypassTestMode) return false;
  return process.env.NODE_ENV === "test";
}

function setLruEntry<T>(key: string, value: T, ttlMs: number, staleTtlMs?: number): void {
  if (cache.has(key)) {
    cache.delete(key);
  }
  const now = Date.now();
  const safeFresh = Math.max(0, ttlMs);
  const safeStale = Math.max(safeFresh, staleTtlMs ?? safeFresh);
  cache.set(key, {
    value,
    expiresAt: now + safeFresh,
    staleUntil: now + safeStale,
  });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

function startFlight<T>(
  key: string,
  ttlMs: number,
  staleTtlMs: number | undefined,
  loader: () => Promise<T>
): Promise<T> {
  const promise = Promise.resolve()
    .then(() => loader())
    .then((value) => {
      // Only write if this promise is still the active flight (not invalidated mid-flight).
      if (inFlight.get(key) === promise && (ttlMs > 0 || (staleTtlMs ?? 0) > 0)) {
        setLruEntry(key, value, ttlMs, staleTtlMs);
      }
      return value;
    })
    .finally(() => {
      if (inFlight.get(key) === promise) {
        inFlight.delete(key);
      }
    });

  inFlight.set(key, promise);
  return promise;
}

export async function getOrLoadCached<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  options?: CacheLoadOptions
): Promise<T> {
  if (shouldBypassCache(options)) {
    return loader();
  }

  const now = Date.now();
  const existing = cache.get(key);
  if (existing !== undefined) {
    if (existing.expiresAt > now) {
      // Fresh hit — refresh LRU recency.
      cache.delete(key);
      cache.set(key, existing);
      return existing.value as T;
    }
    if (existing.staleUntil > now) {
      // Stale hit — serve immediately and trigger one coalesced background refresh.
      cache.delete(key);
      cache.set(key, existing);
      if (!inFlight.has(key)) {
        void startFlight(key, ttlMs, options?.staleTtlMs, loader).catch((err) => {
          console.warn(
            `[response-cache] background SWR refresh failed for "${key}":`,
            err instanceof Error ? err.message : err
          );
        });
      }
      return existing.value as T;
    }
    cache.delete(key);
  }

  const pending = inFlight.get(key);
  if (pending !== undefined) {
    return pending as Promise<T>;
  }

  return startFlight(key, ttlMs, options?.staleTtlMs, loader);
}

export async function getOrLoadCachedSWR<T>(
  key: string,
  freshTtlMs: number,
  staleTtlMs: number,
  loader: () => Promise<T>,
  options?: Omit<CacheLoadOptions, "staleTtlMs">
): Promise<T> {
  return getOrLoadCached(key, freshTtlMs, loader, {
    ...options,
    staleTtlMs,
  });
}

export function invalidateResponseCache(prefix?: string): void {
  if (!prefix) {
    cache.clear();
    inFlight.clear();
    return;
  }
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(prefix)) {
      cache.delete(key);
    }
  }
  for (const key of Array.from(inFlight.keys())) {
    if (key.startsWith(prefix)) {
      inFlight.delete(key);
    }
  }
}

export function resetResponseCacheForTests(): void {
  cache.clear();
  inFlight.clear();
}
