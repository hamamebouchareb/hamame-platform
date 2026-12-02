import { useSyncExternalStore } from "react";

/**
 * Returns true when running inside a native Capacitor WebView shell (Android/iOS),
 * and false in standard web browsers or during SSR.
 */
export function isNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  return (
    (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.() === true
  );
}

/**
 * Hydration-safe hook for gating native-only behavior (e.g. Google Play Billing
 * compliance) without causing SSR/client markup mismatches.
 */
export function useIsNativeApp(): boolean {
  return useSyncExternalStore(
    () => () => {},
    isNativeApp,
    () => false
  );
}
