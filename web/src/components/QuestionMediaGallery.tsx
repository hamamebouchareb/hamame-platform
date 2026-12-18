"use client";

import { useEffect, useState } from "react";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";

export interface QuestionMediaGalleryProps {
  images: string[];
  className?: string;
}

/**
 * Renders QCM question/explanation figures in a light high-contrast frame (so
 * black-line ECGs and transparent diagrams stay readable in dark mode) with a
 * full-screen tap-to-zoom lightbox and graceful error hiding.
 */
export function QuestionMediaGallery({ images, className }: QuestionMediaGalleryProps) {
  const { t } = useLanguage();
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [activeUrl, setActiveUrl] = useState<string | null>(null);

  const visibleImages = images.filter((url) => !failedUrls.has(url));

  useEffect(() => {
    if (!activeUrl) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setActiveUrl(null);
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeUrl]);

  if (visibleImages.length === 0) return null;

  function handleError(url: string) {
    setFailedUrls((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
    setActiveUrl((current) => (current === url ? null : current));
  }

  return (
    <>
      <div
        className={cx(
          "grid gap-3",
          visibleImages.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1",
          className
        )}
      >
        {visibleImages.map((url, index) => (
          <button
            key={url}
            type="button"
            onClick={() => setActiveUrl(url)}
            aria-haspopup="dialog"
            aria-label={t("qmedia.zoomAria", { n: index + 1 })}
            className="group relative flex w-full cursor-zoom-in items-center justify-center overflow-hidden rounded-input border border-border bg-white/95 p-2.5 transition hover:border-accent-qcm/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={url}
              alt={t("qmedia.figureAlt", { n: index + 1 })}
              loading="lazy"
              decoding="async"
              onError={() => handleError(url)}
              className="mx-auto max-h-72 w-auto max-w-full rounded-[6px] object-contain sm:max-h-96"
            />
            <span className="pointer-events-none absolute right-2 bottom-2 rounded-pill bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white opacity-80 transition group-hover:opacity-100">
              {t("qmedia.zoomHint")}
            </span>
          </button>
        ))}
      </div>

      {activeUrl ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("qmedia.lightboxAria")}
          onClick={() => setActiveUrl(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 backdrop-blur-sm sm:p-6"
        >
          <button
            type="button"
            onClick={() => setActiveUrl(null)}
            aria-label={t("qmedia.closeLightbox")}
            className="fixed top-3 right-3 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/70 text-2xl leading-none text-white transition hover:bg-black/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:top-5 sm:right-5"
          >
            ×
          </button>
          <div
            onClick={(event) => event.stopPropagation()}
            className="flex max-h-[90dvh] max-w-[95vw] items-center justify-center overflow-auto rounded-card bg-white p-2 shadow-2xl sm:p-3"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={activeUrl}
              alt={t("qmedia.lightboxAria")}
              decoding="async"
              onError={() => handleError(activeUrl)}
              className="max-h-[calc(90dvh-1.5rem)] w-auto max-w-full object-contain"
            />
          </div>
        </div>
      ) : null}
    </>
  );
}
