"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useAuth } from "@/context/AuthContext";
import { apiFetch } from "@/lib/api";

export type ThemeChoice = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const THEME_STORAGE_KEY = "hamame_theme";
const THEME_SET_KEY = "hamame_theme_set";

export const DEFAULT_THEME: ThemeChoice = "light";

function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === "light" || value === "dark" || value === "system";
}

function systemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

// External store for OS dark-mode preference so `resolved` updates reactively
// whenever the user flips their OS theme while `theme === "system"`.
function subscribeOsTheme(callback: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => undefined;
  }
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

function getOsThemeServerSnapshot(): ResolvedTheme {
  return "light";
}

// External store for localStorage theme choice (+ in-memory fallback when
// storage is unavailable, e.g. Safari private mode). Encoded as a primitive
// string so Object.is stability is guaranteed without extra allocations.
let sessionThemeOverride: ThemeChoice | null = null;
const storageListeners = new Set<() => void>();

function emitStorageChange() {
  for (const listener of storageListeners) {
    listener();
  }
}

function subscribeStoredTheme(callback: () => void): () => void {
  storageListeners.add(callback);
  if (typeof window === "undefined") {
    return () => {
      storageListeners.delete(callback);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === THEME_STORAGE_KEY || event.key === THEME_SET_KEY) {
      callback();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    storageListeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

function getStoredThemeSnapshot(): string {
  if (sessionThemeOverride) return `set:${sessionThemeOverride}`;
  if (typeof window === "undefined") return "none";
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (!isThemeChoice(raw)) return "none";
    const explicit = window.localStorage.getItem(THEME_SET_KEY) === "1";
    return `${explicit ? "set" : "stored"}:${raw}`;
  } catch {
    return "none";
  }
}

function getStoredThemeServerSnapshot(): string {
  return "none";
}

interface ThemeContextValue {
  /** What the student picked (system = follow the OS). */
  theme: ThemeChoice;
  /** What is actually painted (system resolved via matchMedia). */
  resolved: ResolvedTheme;
  setTheme: (next: ThemeChoice) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

/**
 * UI theme state, defaulting to light mode.
 * Precedence:
 *   1. Explicit local choice (THEME_SET_KEY === "1") wins.
 *   2. Otherwise adopt valid server preference (`user?.theme`).
 *   3. Otherwise stored local value, falling back to DEFAULT_THEME ("light").
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();

  const storedSnapshot = useSyncExternalStore(
    subscribeStoredTheme,
    getStoredThemeSnapshot,
    getStoredThemeServerSnapshot
  );
  const osTheme = useSyncExternalStore(
    subscribeOsTheme,
    systemTheme,
    getOsThemeServerSnapshot
  );

  const serverTheme: ThemeChoice | null = isThemeChoice(user?.theme) ? user.theme : null;

  const theme: ThemeChoice = useMemo(() => {
    if (storedSnapshot.startsWith("set:")) {
      const value = storedSnapshot.slice(4);
      if (isThemeChoice(value)) return value;
    }
    if (serverTheme) return serverTheme;
    if (storedSnapshot.startsWith("stored:")) {
      const value = storedSnapshot.slice(7);
      if (isThemeChoice(value)) return value;
    }
    return DEFAULT_THEME;
  }, [storedSnapshot, serverTheme]);

  // Mirror adopted server theme into localStorage so the pre-paint script in
  // layout.tsx matches on the next page load without a flash.
  useEffect(() => {
    if (storedSnapshot.startsWith("set:") || !serverTheme) return;
    try {
      if (window.localStorage.getItem(THEME_STORAGE_KEY) !== serverTheme) {
        window.localStorage.setItem(THEME_STORAGE_KEY, serverTheme);
      }
    } catch {
      // Ignore storage errors.
    }
  }, [storedSnapshot, serverTheme]);

  const resolved: ResolvedTheme = theme === "system" ? osTheme : theme;

  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
  }, [resolved]);

  const setTheme = useCallback(
    (next: ThemeChoice) => {
      sessionThemeOverride = next;
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
        window.localStorage.setItem(THEME_SET_KEY, "1");
      } catch {
        // Ignore — sessionThemeOverride keeps state accurate for this session.
      }
      emitStorageChange();
      if (user) {
        // Best-effort only: the toggle must work even if the save fails.
        void apiFetch("/users/me/preferences", {
          method: "PUT",
          body: JSON.stringify({ theme: next }),
        }).catch(() => undefined);
      }
    },
    [user]
  );

  const value = useMemo(() => ({ theme, resolved, setTheme }), [theme, resolved, setTheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return ctx;
}
