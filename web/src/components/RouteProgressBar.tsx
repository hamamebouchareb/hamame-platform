"use client";

import { Suspense, useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";

function RouteProgressBarInner() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const routeKey = `${pathname}?${searchParams.toString()}`;

  const barRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef(false);
  const progressRef = useRef(0);
  const tickTimerRef = useRef<number | null>(null);
  const doneTimerRef = useRef<number | null>(null);
  const safetyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearTimers = () => {
      if (tickTimerRef.current !== null) {
        window.clearInterval(tickTimerRef.current);
        tickTimerRef.current = null;
      }
      if (doneTimerRef.current !== null) {
        window.clearTimeout(doneTimerRef.current);
        doneTimerRef.current = null;
      }
      if (safetyTimerRef.current !== null) {
        window.clearTimeout(safetyTimerRef.current);
        safetyTimerRef.current = null;
      }
    };

    const paint = (scale: number, visible: boolean) => {
      const el = barRef.current;
      if (!el) return;
      el.style.transform = `scaleX(${scale})`;
      el.style.opacity = visible ? "1" : "0";
    };

    const start = () => {
      clearTimers();
      activeRef.current = true;
      const reducedMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      progressRef.current = reducedMotion ? 0.6 : 0.2;
      paint(progressRef.current, true);

      if (!reducedMotion) {
        tickTimerRef.current = window.setInterval(() => {
          if (!activeRef.current) return;
          const remaining = 0.88 - progressRef.current;
          if (remaining <= 0.01) return;
          progressRef.current = Math.min(0.88, progressRef.current + remaining * 0.22);
          paint(progressRef.current, true);
        }, 180);
      }

      // Safety fallback in case a navigation is cancelled or prevented downstream.
      safetyTimerRef.current = window.setTimeout(() => {
        activeRef.current = false;
        clearTimers();
        paint(0, false);
      }, 8000);
    };

    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }

      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.hasAttribute("download")) return;
      const targetAttr = anchor.getAttribute("target");
      if (targetAttr && targetAttr !== "_self") return;

      try {
        const nextUrl = new URL(anchor.href, window.location.href);
        if (nextUrl.origin !== window.location.origin) return;
        const currentPathAndSearch = `${window.location.pathname}${window.location.search}`;
        const nextPathAndSearch = `${nextUrl.pathname}${nextUrl.search}`;
        if (nextPathAndSearch === currentPathAndSearch) return;
        start();
      } catch {
        // Malformed href — ignore.
      }
    };

    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      clearTimers();
    };
  }, []);

  useEffect(() => {
    if (!activeRef.current) return;
    activeRef.current = false;

    if (tickTimerRef.current !== null) {
      window.clearInterval(tickTimerRef.current);
      tickTimerRef.current = null;
    }
    if (safetyTimerRef.current !== null) {
      window.clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }

    const el = barRef.current;
    if (!el) return;
    progressRef.current = 1;
    el.style.transform = "scaleX(1)";
    el.style.opacity = "1";

    doneTimerRef.current = window.setTimeout(() => {
      if (barRef.current) {
        barRef.current.style.opacity = "0";
      }
      doneTimerRef.current = window.setTimeout(() => {
        if (barRef.current && !activeRef.current) {
          barRef.current.style.transform = "scaleX(0)";
        }
      }, 180);
    }, 120);
  }, [routeKey]);

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden"
    >
      <div
        ref={barRef}
        style={{ transform: "scaleX(0)", opacity: 0 }}
        className="h-full w-full origin-left bg-accent-primary transition-[transform,opacity] duration-150 ease-standard motion-reduce:transition-none"
      />
    </div>
  );
}

export function RouteProgressBar() {
  return (
    <Suspense fallback={null}>
      <RouteProgressBarInner />
    </Suspense>
  );
}
