"use client";

import { useId } from "react";
import Link from "next/link";
import { cx } from "@/lib/cx";

/**
 * Hamame mark: Meta-Style Loop H on a dark #0A0E17 rounded-square tile with a
 * subtle #263252 inner border so it stays crisp on both light and dark surfaces.
 * Uses React useId() for gradient/filter IDs so multiple instances never collide.
 */
export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  const rawId = useId().replace(/:/g, "");
  const mainGradId = `hm-loop-main-${rawId}`;
  const backGradId = `hm-loop-back-${rawId}`;
  const shadowId = `hm-loop-shadow-${rawId}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={cx("shrink-0", className)}
      aria-hidden
      focusable="false"
    >
      <defs>
        <linearGradient id={mainGradId} x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="48%" stopColor="#2563EB" />
          <stop offset="100%" stopColor="#7C3AED" />
        </linearGradient>
        <linearGradient id={backGradId} x1="14" y1="14" x2="50" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1D4ED8" />
          <stop offset="55%" stopColor="#4F46E5" />
          <stop offset="100%" stopColor="#6D28D9" />
        </linearGradient>
        <filter id={shadowId} x="-25%" y="-25%" width="150%" height="150%">
          <feDropShadow dx="0" dy="1.4" stdDeviation="1.4" floodColor="#000000" floodOpacity="0.42" />
        </filter>
      </defs>
      <rect x="1" y="1" width="62" height="62" rx="16" fill="#0A0E17" stroke="#263252" strokeWidth="1.5" />
      <g transform="translate(0, 0)">
        <path
          d="M25 40.5V46.5A5 5 0 0 1 15 46.5V40.5C15 32 25 31.5 32 31.5C39 31.5 49 31 49 22.5V17.5A5 5 0 0 0 39 17.5V23C39 30.2 32 32.8 25 40.5"
          fill="none"
          stroke={`url(#${backGradId})`}
          strokeWidth="5.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M25 23C25 32 39 32 39 41V46.5A5 5 0 0 0 49 46.5V40"
          fill="none"
          stroke={`url(#${mainGradId})`}
          strokeWidth="5.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M25 23V17.5A5 5 0 0 0 15 17.5V24C15 33.8 23 36.8 32 32C41 27.2 49 30.2 49 40"
          fill="none"
          stroke={`url(#${mainGradId})`}
          strokeWidth="5.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          filter={`url(#${shadowId})`}
        />
      </g>
    </svg>
  );
}

export function BrandLockup({
  href = "/dashboard",
  size = 32,
  wordmark = true,
  ariaLabel,
  className,
}: {
  href?: string;
  size?: number;
  wordmark?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <Link
      href={href}
      aria-label={ariaLabel}
      className={cx(
        "inline-flex min-h-touch-target shrink-0 items-center gap-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
        className
      )}
    >
      <BrandMark size={size} />
      {wordmark ? (
        <span className="font-display text-h3 font-bold tracking-tight text-text-primary">Hamame</span>
      ) : (
        <span className="sr-only">Hamame</span>
      )}
    </Link>
  );
}
