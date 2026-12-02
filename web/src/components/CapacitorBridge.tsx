"use client";

import { useEffect } from "react";
import { isNativeApp } from "@/lib/capacitor";

/**
 * Native Capacitor bridge: handles Android hardware back-button navigation and
 * status-bar / splash-screen coordination when running inside the mobile shell.
 * Renders nothing and no-ops in standard browsers.
 */
export function CapacitorBridge() {
  useEffect(() => {
    if (!isNativeApp()) return;

    let removeBackListener: (() => Promise<void>) | undefined;
    let cancelled = false;

    void (async () => {
      try {
        const [{ App }, { SplashScreen }, { StatusBar, Style }] = await Promise.all([
          import("@capacitor/app"),
          import("@capacitor/splash-screen"),
          import("@capacitor/status-bar"),
        ]);
        if (cancelled) return;

        await SplashScreen.hide().catch(() => {});
        await StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
        await StatusBar.setBackgroundColor({ color: "#0a0e17" }).catch(() => {});

        const handle = await App.addListener("backButton", ({ canGoBack }) => {
          if (canGoBack && window.history.length > 1) {
            window.history.back();
          } else {
            void App.exitApp();
          }
        });
        if (cancelled) {
          await handle.remove();
        } else {
          removeBackListener = () => handle.remove();
        }
      } catch {
        // Native bridge plugins unavailable — ignore gracefully.
      }
    })();

    return () => {
      cancelled = true;
      if (removeBackListener) {
        void removeBackListener();
      }
    };
  }, []);

  return null;
}
