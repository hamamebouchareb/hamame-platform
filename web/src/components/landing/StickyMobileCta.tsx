"use client";

import { useEffect, useState, type RefObject } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { ButtonLink } from "@/components";

export function StickyMobileCta({
  sentinelRef,
}: {
  sentinelRef: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useLanguage();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setVisible(!entry.isIntersecting && entry.boundingClientRect.top < 0);
      },
      { threshold: 0 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [sentinelRef]);

  if (!visible) return null;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border-strong bg-surface-1/95 px-3 py-2.5 shadow-card-lg backdrop-blur md:hidden"
      style={{ paddingBottom: "calc(0.625rem + env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto flex max-w-lg items-center justify-between gap-3">
        <p className="truncate text-caption font-semibold text-text-primary">
          {t("landing.stickyMobileText")}
        </p>
        <ButtonLink href="/register" size="sm" className="shrink-0">
          {t("landing.stickyMobileCta")} →
        </ButtonLink>
      </div>
    </div>
  );
}
