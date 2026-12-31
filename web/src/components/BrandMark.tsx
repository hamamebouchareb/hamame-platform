"use client";

import Image from "next/image";
import Link from "next/link";
import { cx } from "@/lib/cx";

/**
 * Hamame mark: Meta-Style Loop H transparent PNG asset (/brand-mark.png)
 * rendered cleanly on both dark and light surfaces at 28px, 32px, and 40px.
 */
export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <Image
      src="/brand-mark.png"
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      unoptimized
      className={cx("shrink-0 object-contain", className)}
    />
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
