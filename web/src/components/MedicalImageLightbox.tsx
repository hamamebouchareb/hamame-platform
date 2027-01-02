"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLanguage } from "@/context/LanguageContext";

export interface MedicalImageLightboxProps {
  /** Ordered list of image URLs in the gallery. */
  images: string[];
  /** Currently active image index; null/undefined closes the lightbox. */
  activeIndex: number | null;
  /** Optional alt labels matching `images` indices. */
  alts?: string[];
  onClose: () => void;
  onIndexChange: (nextIndex: number) => void;
}

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const ZOOM_STEP = 0.5;
const DOUBLE_TAP_SCALE = 2.25;
const SWIPE_THRESHOLD_PX = 48;

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(value * 100) / 100));
}

function touchDistance(a: React.Touch, b: React.Touch): number {
  const dx = a.clientX - b.clientX;
  const dy = a.clientY - b.clientY;
  return Math.hypot(dx, dy);
}

/**
 * Full-screen portal-based medical image viewer with smooth pinch/wheel zoom,
 * drag-to-pan, 90° clockwise rotation, multi-image gallery navigation, keyboard
 * shortcuts, body scroll lock, and dark-mode diagram legibility backing.
 */
export function MedicalImageLightbox({
  images,
  activeIndex,
  alts,
  onClose,
  onIndexChange,
}: MedicalImageLightboxProps) {
  const { t } = useLanguage();
  const isOpen = activeIndex !== null && activeIndex >= 0 && activeIndex < images.length;
  const currentUrl = isOpen ? images[activeIndex]! : null;

  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; originX: number; originY: number } | null>(null);
  const pinchStartRef = useRef<{ dist: number; startScale: number } | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTapRef = useRef<number>(0);

  const resetTransform = useCallback(() => {
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
  }, []);

  const goPrev = useCallback(() => {
    if (activeIndex === null || images.length < 2) return;
    resetTransform();
    onIndexChange((activeIndex - 1 + images.length) % images.length);
  }, [activeIndex, images.length, onIndexChange, resetTransform]);

  const goNext = useCallback(() => {
    if (activeIndex === null || images.length < 2) return;
    resetTransform();
    onIndexChange((activeIndex + 1) % images.length);
  }, [activeIndex, images.length, onIndexChange, resetTransform]);

  const zoomIn = useCallback(() => {
    setScale((prev) => clampScale(prev + ZOOM_STEP));
  }, []);

  const zoomOut = useCallback(() => {
    setScale((prev) => {
      const next = clampScale(prev - ZOOM_STEP);
      if (next <= 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  }, []);

  const rotateClockwise = useCallback(() => {
    setRotation((prev) => (prev + 90) % 360);
  }, []);

  // Body scroll lock & keyboard shortcuts
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        goPrev();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        goNext();
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoomIn();
      } else if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        zoomOut();
      } else if (event.key === "0") {
        event.preventDefault();
        resetTransform();
      } else if (event.key === "r" || event.key === "R") {
        event.preventDefault();
        rotateClockwise();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen, onClose, goPrev, goNext, zoomIn, zoomOut, resetTransform, rotateClockwise]);

  // Non-passive wheel listener on the viewport so desktop scroll-wheel zooms smoothly without scrolling page
  useEffect(() => {
    const el = viewportRef.current;
    if (!isOpen || !el) return;
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.25 : -0.25;
      setScale((prev) => {
        const next = clampScale(prev + delta);
        if (next <= 1) setOffset({ x: 0, y: 0 });
        return next;
      });
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [isOpen]);

  // Mouse drag-to-pan when zoomed
  function handleMouseDown(event: React.MouseEvent<HTMLDivElement>) {
    if (scale <= 1 || event.button !== 0) return;
    event.preventDefault();
    setIsDragging(true);
    dragStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      originX: offset.x,
      originY: offset.y,
    };
  }

  function handleMouseMove(event: React.MouseEvent<HTMLDivElement>) {
    if (!dragStartRef.current) return;
    const dx = event.clientX - dragStartRef.current.x;
    const dy = event.clientY - dragStartRef.current.y;
    setOffset({
      x: dragStartRef.current.originX + dx,
      y: dragStartRef.current.originY + dy,
    });
  }

  function handleMouseUp() {
    dragStartRef.current = null;
    setIsDragging(false);
  }

  // Mobile touch gestures: pinch-to-zoom, double-tap zoom, pan when zoomed, swipe Prev/Next at 1x
  function handleTouchStart(event: React.TouchEvent<HTMLDivElement>) {
    if (event.touches.length === 2) {
      pinchStartRef.current = {
        dist: touchDistance(event.touches[0]!, event.touches[1]!),
        startScale: scale,
      };
      dragStartRef.current = null;
      swipeStartRef.current = null;
      return;
    }

    if (event.touches.length === 1) {
      const touch = event.touches[0]!;
      const now = Date.now();
      if (now - lastTapRef.current < 300) {
        // Double-tap toggles 1x <-> 2.25x
        lastTapRef.current = 0;
        setScale((prev) => {
          if (prev > 1.05) {
            setOffset({ x: 0, y: 0 });
            return 1;
          }
          return DOUBLE_TAP_SCALE;
        });
        return;
      }
      lastTapRef.current = now;

      if (scale > 1) {
        dragStartRef.current = {
          x: touch.clientX,
          y: touch.clientY,
          originX: offset.x,
          originY: offset.y,
        };
      } else {
        swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
      }
    }
  }

  function handleTouchMove(event: React.TouchEvent<HTMLDivElement>) {
    if (event.touches.length === 2 && pinchStartRef.current) {
      const dist = touchDistance(event.touches[0]!, event.touches[1]!);
      if (pinchStartRef.current.dist > 0) {
        const nextScale = clampScale(pinchStartRef.current.startScale * (dist / pinchStartRef.current.dist));
        setScale(nextScale);
        if (nextScale <= 1) setOffset({ x: 0, y: 0 });
      }
      return;
    }

    if (event.touches.length === 1 && dragStartRef.current && scale > 1) {
      const touch = event.touches[0]!;
      setOffset({
        x: dragStartRef.current.originX + (touch.clientX - dragStartRef.current.x),
        y: dragStartRef.current.originY + (touch.clientY - dragStartRef.current.y),
      });
    }
  }

  function handleTouchEnd(event: React.TouchEvent<HTMLDivElement>) {
    if (event.touches.length < 2) {
      pinchStartRef.current = null;
    }
    if (event.touches.length === 0) {
      if (swipeStartRef.current && scale <= 1 && images.length > 1 && event.changedTouches[0]) {
        const dx = event.changedTouches[0].clientX - swipeStartRef.current.x;
        const dy = event.changedTouches[0].clientY - swipeStartRef.current.y;
        if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy) * 1.2) {
          if (dx > 0) goPrev();
          else goNext();
        }
      }
      dragStartRef.current = null;
      swipeStartRef.current = null;
    }
  }

  if (!isOpen || !currentUrl || typeof document === "undefined") return null;

  const isCurrentBroken = failedUrls.has(currentUrl);
  const currentAlt = alts?.[activeIndex!] || t("qmedia.figureAlt", { n: activeIndex! + 1 });
  const zoomPercent = Math.round(scale * 100);
  const hasGallery = images.length > 1;

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("qmedia.lightboxAria")}
      onClick={onClose}
      // React events bubble through portals to the component that rendered this
      // one, so a drag here would reach the player's question swipe.
      onTouchStart={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
      onTouchCancel={(event) => event.stopPropagation()}
      className="fixed inset-0 z-[100] flex flex-col bg-black/90 text-white backdrop-blur-sm select-none"
    >
      {/* Top toolbar */}
      <div
        onClick={(event) => event.stopPropagation()}
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-black/75 px-3 py-2.5 sm:px-5"
      >
        <div className="flex items-center gap-2">
          {hasGallery ? (
            <span className="rounded-full border border-white/20 bg-white/10 px-2.5 py-1 text-xs font-semibold tabular-nums text-white">
              {activeIndex! + 1} / {images.length}
            </span>
          ) : (
            <span className="text-xs font-medium text-white/80">{currentAlt}</span>
          )}
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            onClick={zoomOut}
            disabled={scale <= MIN_SCALE}
            aria-label={t("qmedia.zoomOut")}
            title={t("qmedia.zoomOut")}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/20 bg-white/10 text-base font-bold text-white transition hover:bg-white/20 disabled:opacity-35 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
          >
            −
          </button>

          <span
            aria-live="polite"
            className="min-w-[3.25rem] text-center text-xs font-semibold tabular-nums text-white/95"
          >
            {zoomPercent}%
          </span>

          <button
            type="button"
            onClick={zoomIn}
            disabled={scale >= MAX_SCALE}
            aria-label={t("qmedia.zoomIn")}
            title={t("qmedia.zoomIn")}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/20 bg-white/10 text-base font-bold text-white transition hover:bg-white/20 disabled:opacity-35 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
          >
            +
          </button>

          <button
            type="button"
            onClick={resetTransform}
            disabled={scale === 1 && rotation === 0 && offset.x === 0 && offset.y === 0}
            aria-label={t("qmedia.resetZoom")}
            title={t("qmedia.resetZoom")}
            className="inline-flex h-9 items-center justify-center rounded-full border border-white/20 bg-white/10 px-2.5 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-35 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
          >
            100%
          </button>

          <button
            type="button"
            onClick={rotateClockwise}
            aria-label={t("qmedia.rotate")}
            title={t("qmedia.rotate")}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white transition hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label={t("qmedia.closeLightbox")}
            title={t("qmedia.closeLightbox")}
            className="ml-1 inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/30 bg-white/15 text-xl leading-none text-white transition hover:bg-white/25 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
          >
            ×
          </button>
        </div>
      </div>

      {/* Interactive image viewport */}
      <div
        ref={viewportRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3 touch-none sm:p-6"
        style={{
          cursor: scale > 1 ? (isDragging ? "grabbing" : "grab") : "default",
        }}
      >
        {hasGallery ? (
          <>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                goPrev();
              }}
              aria-label={t("qmedia.prevImage")}
              className="absolute left-2.5 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/70 text-xl text-white shadow-lg transition hover:bg-black/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white sm:left-5"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                goNext();
              }}
              aria-label={t("qmedia.nextImage")}
              className="absolute right-2.5 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/70 text-xl text-white shadow-lg transition hover:bg-black/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white sm:right-5"
            >
              ›
            </button>
          </>
        ) : null}

        <div
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={() => {
            setScale((prev) => {
              if (prev > 1.05) {
                setOffset({ x: 0, y: 0 });
                return 1;
              }
              return DOUBLE_TAP_SCALE;
            });
          }}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
            transition: isDragging ? "none" : "transform 160ms ease-out",
          }}
          className="flex items-center justify-center rounded-card bg-white p-2 shadow-2xl sm:p-3"
        >
          {isCurrentBroken ? (
            <div className="flex min-h-[10rem] min-w-[16rem] flex-col items-center justify-center gap-2 rounded-input bg-neutral-100 px-6 py-8 text-center text-sm font-medium text-neutral-600">
              <svg viewBox="0 0 24 24" className="h-7 w-7 text-neutral-400" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                <line x1="3" y1="3" x2="21" y2="21" />
              </svg>
              <span>{t("qmedia.unavailable")}</span>
            </div>
          ) : (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={currentUrl}
              alt={currentAlt}
              decoding="async"
              draggable={false}
              onError={() => {
                setFailedUrls((prev) => {
                  if (prev.has(currentUrl)) return prev;
                  const next = new Set(prev);
                  next.add(currentUrl);
                  return next;
                });
              }}
              className="block h-auto max-h-[calc(100dvh-7.5rem)] w-auto max-w-[calc(100vw-3rem)] object-contain"
            />
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(content, document.body);
}
