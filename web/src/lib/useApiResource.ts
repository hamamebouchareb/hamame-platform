"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api";

interface ApiResourceState<T> {
  data: T | null;
  error: string | null;
  errorCode: string | null;
  isLoading: boolean;
  /** Re-runs the GET without changing `path`. Local component state (e.g. in-progress answers) is untouched. */
  refetch: () => void;
}

interface CacheEntry {
  data: unknown;
  fetchedAt: number;
}

const MAX_CACHE_ENTRIES = 150;
const FRESH_MS = 20_000;

const responseCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();
let cacheGeneration = 0;

function setCacheEntry(key: string, data: unknown): void {
  if (responseCache.has(key)) {
    responseCache.delete(key);
  }
  responseCache.set(key, { data, fetchedAt: Date.now() });
  while (responseCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey === undefined) break;
    responseCache.delete(oldestKey);
  }
}

function fetchAndCache<T>(path: string): Promise<T> {
  const existing = inFlight.get(path);
  if (existing) {
    return existing as Promise<T>;
  }

  const gen = cacheGeneration;
  const promise = apiFetch<T>(path)
    .then((data) => {
      if (gen === cacheGeneration) {
        setCacheEntry(path, data);
      }
      return data;
    })
    .finally(() => {
      if (inFlight.get(path) === promise) {
        inFlight.delete(path);
      }
    });

  inFlight.set(path, promise);
  return promise;
}

/**
 * Clears all cached GET responses and in-flight deduplication entries.
 * Called on logout, account switch, or 401/403 so data never leaks across users.
 */
export function clearApiResourceCache(): void {
  cacheGeneration += 1;
  responseCache.clear();
  inFlight.clear();
}

/**
 * Evicts cached GET responses (and in-flight deduplication entries) matching
 * `pathOrPrefix` (exact match, or followed by `?` or `/`). Call before
 * `refetch()` after a mutation so the UI never snaps back to stale data.
 */
export function invalidateApiResourceCache(pathOrPrefix: string): void {
  const matches = (key: string) =>
    key === pathOrPrefix ||
    key.startsWith(`${pathOrPrefix}?`) ||
    key.startsWith(`${pathOrPrefix}/`);
  for (const key of Array.from(responseCache.keys())) {
    if (matches(key)) responseCache.delete(key);
  }
  for (const key of Array.from(inFlight.keys())) {
    if (matches(key)) inFlight.delete(key);
  }
}

/**
 * Fetches a GET endpoint with an in-memory Stale-While-Revalidate (SWR) cache and
 * in-flight request deduplication. Pass `null` to skip fetching (e.g. while waiting
 * for auth to hydrate).
 */
export function useApiResource<T>(path: string | null): ApiResourceState<T> {
  const [nonce, setNonce] = useState(0);
  const prevPathRef = useRef<string | null>(path);
  const forceRefetchRef = useRef(false);

  const [state, setState] = useState<Omit<ApiResourceState<T>, "refetch">>(() => {
    if (path === null) {
      return { data: null, error: null, errorCode: null, isLoading: false };
    }
    const cached = responseCache.get(path);
    if (cached) {
      return { data: cached.data as T, error: null, errorCode: null, isLoading: false };
    }
    return { data: null, error: null, errorCode: null, isLoading: true };
  });

  // Syncing with the module-level SWR cache and kicking off a network request when
  // `path` or `nonce` changes is an external-system synchronization effect.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (prevPathRef.current !== path) {
      prevPathRef.current = path;
      forceRefetchRef.current = false;
    }

    if (path === null) {
      setState({ data: null, error: null, errorCode: null, isLoading: false });
      return;
    }

    const isExplicitRefetch = forceRefetchRef.current;
    const cached = responseCache.get(path);

    if (cached) {
      setState({
        data: cached.data as T,
        error: null,
        errorCode: null,
        isLoading: false,
      });

      const isFresh = Date.now() - cached.fetchedAt < FRESH_MS;
      if (isFresh && !isExplicitRefetch) {
        return;
      }
    } else {
      setState((prev) => ({
        // Keep prior data visible during refetch so answered-question UI is not blanked.
        data: prev.data,
        error: null,
        errorCode: null,
        isLoading: true,
      }));
    }

    let cancelled = false;

    fetchAndCache<T>(path)
      .then((data) => {
        if (!cancelled) {
          forceRefetchRef.current = false;
          setState({ data, error: null, errorCode: null, isLoading: false });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          forceRefetchRef.current = false;
          setState((prev) => ({
            data: prev.data,
            error: err instanceof ApiError ? err.message : "Something went wrong. Please try again.",
            errorCode: err instanceof ApiError ? err.code : null,
            isLoading: false,
          }));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [path, nonce]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const refetch = useCallback(() => {
    forceRefetchRef.current = true;
    setNonce((n) => n + 1);
  }, []);

  return {
    ...state,
    refetch,
  };
}
