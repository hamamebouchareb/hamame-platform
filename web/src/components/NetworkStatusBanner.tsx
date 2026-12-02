"use client";

import { useEffect, useRef, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";

type NetworkState = "online" | "offline" | "restored";

const RESTORED_BANNER_MS = 3000;

/**
 * Hydration-safe global connectivity banner. Renders nothing during SSR and on
 * initial hydration; subscribes to window offline/online events on mount.
 */
export function NetworkStatusBanner() {
  const { t } = useLanguage();
  const [state, setState] = useState<NetworkState>("online");
  const stateRef = useRef<NetworkState>("online");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const handleOffline = () => {
      clearTimer();
      stateRef.current = "offline";
      setState("offline");
    };

    const handleOnline = () => {
      if (stateRef.current !== "offline") return;
      clearTimer();
      stateRef.current = "restored";
      setState("restored");
      timerRef.current = setTimeout(() => {
        stateRef.current = "online";
        setState("online");
        timerRef.current = null;
      }, RESTORED_BANNER_MS);
    };

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      queueMicrotask(handleOffline);
    }

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      clearTimer();
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, []);

  if (state === "online") {
    return null;
  }

  const isOffline = state === "offline";

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="network-status-banner"
      data-network-state={state}
      className={`sticky top-0 z-50 w-full border-b px-4 py-2 text-center text-sm font-medium bg-surface-2 text-text-primary ${
        isOffline ? "border-warning/60" : "border-success/60"
      }`}
    >
      <span className="inline-flex items-center justify-center gap-2">
        <span
          aria-hidden="true"
          className={`inline-block h-2 w-2 rounded-full ${isOffline ? "bg-warning" : "bg-success"}`}
        />
        <span>{isOffline ? t("network.offline") : t("network.restored")}</span>
      </span>
    </div>
  );
}
