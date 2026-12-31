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
const CATALOG_FRESH_MS = 5 * 60 * 1000;
const SESSION_STORAGE_PREFIX = "hamame:api-cache:v1:";
const LEGACY_SESSION_STORAGE_PREFIX = "hamame_swr_v1:";
const MAX_SESSION_STORAGE_ENTRIES = 40;
const MAX_SESSION_STORAGE_BYTES = 128 * 1024;
const CATALOG_PATH_REGEX = /^\/(faculties|years|modules|packs\/catalog)(\/|\?|$)/;
const SESSION_STORAGE_SKIP_PREFIXES = [
  "/auth",
  "/dms",
  "/admin",
  "/wallet",
  "/notifications",
] as const;

const responseCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();
let cacheGeneration = 0;

function isCatalogPath(path: string): boolean {
  if (path.startsWith("/admin/") || path.startsWith("/packs/my-")) return false;
  return CATALOG_PATH_REGEX.test(path);
}

function shouldPersistInSessionStorage(path: string): boolean {
  const normalized = path.replace(/^\/api(?=\/|$)/, "");
  for (const blocked of SESSION_STORAGE_SKIP_PREFIXES) {
    if (
      normalized === blocked ||
      normalized.startsWith(`${blocked}/`) ||
      normalized.startsWith(`${blocked}?`)
    ) {
      return false;
    }
  }
  return true;
}

function freshTtlForPath(path: string): number {
  return isCatalogPath(path) ? CATALOG_FRESH_MS : FRESH_MS;
}

function readSessionStorageEntry(path: string): CacheEntry | undefined {
  if (typeof window === "undefined" || !shouldPersistInSessionStorage(path)) return undefined;
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_STORAGE_PREFIX}${path}`);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<CacheEntry>;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.fetchedAt === "number" &&
      "data" in parsed
    ) {
      return { data: parsed.data, fetchedAt: parsed.fetchedAt };
    }
  } catch {
    // Ignore Safari private mode, disabled storage, or malformed JSON.
  }
  return undefined;
}

function pruneSessionStorageIfNeeded(incomingStorageKey: string): void {
  if (typeof window === "undefined") return;
  try {
    const entries: Array<{ key: string; fetchedAt: number }> = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const storageKey = window.sessionStorage.key(i);
      if (!storageKey || !storageKey.startsWith(SESSION_STORAGE_PREFIX)) continue;
      if (storageKey === incomingStorageKey) continue;
      let fetchedAt = 0;
      try {
        const raw = window.sessionStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<CacheEntry>;
          if (typeof parsed.fetchedAt === "number") fetchedAt = parsed.fetchedAt;
        }
      } catch {
        fetchedAt = 0;
      }
      entries.push({ key: storageKey, fetchedAt });
    }
    if (entries.length >= MAX_SESSION_STORAGE_ENTRIES) {
      entries.sort((a, b) => a.fetchedAt - b.fetchedAt);
      const excess = entries.length - MAX_SESSION_STORAGE_ENTRIES + 1;
      for (let i = 0; i < excess; i += 1) {
        window.sessionStorage.removeItem(entries[i].key);
      }
    }
  } catch {
    // Ignore storage errors.
  }
}

function writeSessionStorageEntry(path: string, entry: CacheEntry): void {
  if (typeof window === "undefined" || !shouldPersistInSessionStorage(path)) return;
  try {
    const serialized = JSON.stringify(entry);
    if (serialized.length > MAX_SESSION_STORAGE_BYTES) {
      return;
    }
    const storageKey = `${SESSION_STORAGE_PREFIX}${path}`;
    pruneSessionStorageIfNeeded(storageKey);
    window.sessionStorage.setItem(storageKey, serialized);
  } catch {
    // Ignore quota exceeded or Safari private mode errors.
  }
}

function getCacheEntry(key: string): CacheEntry | undefined {
  const mem = responseCache.get(key);
  if (mem) return mem;
  const persisted = readSessionStorageEntry(key);
  if (persisted) {
    responseCache.set(key, persisted);
    return persisted;
  }
  return undefined;
}

function setCacheEntry(key: string, data: unknown): void {
  if (responseCache.has(key)) {
    responseCache.delete(key);
  }
  const entry: CacheEntry = { data, fetchedAt: Date.now() };
  responseCache.set(key, entry);
  writeSessionStorageEntry(key, entry);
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
 * Clears all cached GET responses (memory + sessionStorage catalog mirror) and
 * in-flight deduplication entries. Called on logout, account switch, or 401/403
 * so data never leaks across users.
 */
export function clearApiResourceCache(): void {
  cacheGeneration += 1;
  responseCache.clear();
  inFlight.clear();
  if (typeof window !== "undefined") {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const key = window.sessionStorage.key(i);
        if (
          key &&
          (key.startsWith(SESSION_STORAGE_PREFIX) || key.startsWith(LEGACY_SESSION_STORAGE_PREFIX))
        ) {
          toRemove.push(key);
        }
      }
      for (const key of toRemove) {
        window.sessionStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors.
    }
  }
}

/**
 * Evicts cached GET responses (memory + sessionStorage + in-flight) matching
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
  if (typeof window !== "undefined") {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const storageKey = window.sessionStorage.key(i);
        if (!storageKey || !storageKey.startsWith(SESSION_STORAGE_PREFIX)) continue;
        const pathKey = storageKey.slice(SESSION_STORAGE_PREFIX.length);
        if (matches(pathKey)) {
          toRemove.push(storageKey);
        }
      }
      for (const key of toRemove) {
        window.sessionStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors.
    }
  }
}

/**
 * Fetches a GET endpoint with a tiered Stale-While-Revalidate (SWR) cache:
 * - Dynamic user endpoints: 20s freshness in memory
 * - Slow-changing catalog endpoints (/faculties, /years, /modules, /packs/catalog):
 *   5 min freshness in memory + mirrored to sessionStorage for 0ms reload renders.
 */
export function useApiResource<T>(path: string | null): ApiResourceState<T> {
  const [nonce, setNonce] = useState(0);
  const prevPathRef = useRef<string | null>(path);
  const forceRefetchRef = useRef(false);

  const [state, setState] = useState<Omit<ApiResourceState<T>, "refetch">>(() => {
    if (path === null) {
      return { data: null, error: null, errorCode: null, isLoading: false };
    }
    const cached = getCacheEntry(path);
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
    const cached = getCacheEntry(path);

    if (cached) {
      setState({
        data: cached.data as T,
        error: null,
        errorCode: null,
        isLoading: false,
      });

      const isFresh = Date.now() - cached.fetchedAt < freshTtlForPath(path);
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
