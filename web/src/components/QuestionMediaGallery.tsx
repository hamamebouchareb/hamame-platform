"use client";

import { useState } from "react";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { MedicalImageLightbox } from "@/components/MedicalImageLightbox";

export interface QuestionMediaGalleryProps {
  images: string[];
  /** Optional alt captions matching `images` indices. */
  alts?: string[];
  className?: string;
}

/**
 * Renders medical figures (ECGs, X-rays, histology, diagrams) at their natural
 * aspect ratio without blurry upscaling inside a clean light-canvas frame
 * (preserving dark-ink legibility in Dark Mode), with graceful French fallback
 * on load error and a full-screen portal-based MedicalImageLightbox.
 */
export function QuestionMediaGallery({ images, alts, className }: QuestionMediaGalleryProps) {
  const { t } = useLanguage();
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  if (images.length === 0) return null;

  const validImages = images.filter((url) => !failedUrls.has(url));
  const validAlts = images
    .map((url, idx) => ({ url, alt: alts?.[idx] || t("qmedia.figureAlt", { n: idx + 1 }) }))
    .filter((item) => !failedUrls.has(item.url))
    .map((item) => item.alt);

  function handleError(url: string) {
    setFailedUrls((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }

  function openLightbox(url: string) {
    const idx = validImages.indexOf(url);
    if (idx >= 0) setActiveIndex(idx);
  }

  return (
    <>
      <div
        className={cx(
          "grid gap-3",
          images.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1",
          className
        )}
      >
        {images.map((url, index) => {
          const isFailed = failedUrls.has(url);
          const alt = alts?.[index] || t("qmedia.figureAlt", { n: index + 1 });

          if (isFailed) {
            return (
              <div
                key={`${url}-${index}`}
                role="status"
                className="flex min-h-[4.5rem] w-full items-center justify-center gap-2 rounded-input border border-border bg-surface-2 px-4 py-3 text-caption font-medium text-text-tertiary"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-4 w-4 shrink-0 text-text-tertiary"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                  <line x1="3" y1="3" x2="21" y2="21" />
                </svg>
                <span>{t("qmedia.unavailable")}</span>
              </div>
            );
          }

          return (
            <button
              key={`${url}-${index}`}
              type="button"
              onClick={() => openLightbox(url)}
              aria-haspopup="dialog"
              aria-label={t("qmedia.zoomAria", { n: index + 1 })}
              className="group relative flex min-h-[4.5rem] w-full cursor-zoom-in items-center justify-center overflow-hidden rounded-input border border-border bg-white/95 p-2.5 transition hover:border-accent-qcm/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:p-3"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={url}
                alt={alt}
                loading="lazy"
                decoding="async"
                onError={() => handleError(url)}
                className="mx-auto block h-auto max-h-80 w-auto max-w-full rounded-[6px] object-contain sm:max-h-[26rem]"
              />
              <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-pill bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white opacity-75 transition group-hover:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-visible:opacity-100">
                <svg
                  viewBox="0 0 24 24"
                  className="h-3 w-3"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m21 21-4.3-4.3" />
                  <path d="M11 8v6" />
                  <path d="M8 11h6" />
                </svg>
                <span>{t("qmedia.zoomHint")}</span>
              </span>
            </button>
          );
        })}
      </div>

      <MedicalImageLightbox
        images={validImages}
        alts={validAlts}
        activeIndex={activeIndex}
        onClose={() => setActiveIndex(null)}
        onIndexChange={setActiveIndex}
      />
    </>
  );
}
