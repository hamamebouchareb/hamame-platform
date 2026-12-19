import type { PackSummary } from "@/lib/types";

/**
 * Returns true when an individual pack is free (price 0, accessMode "free", or isFree).
 */
export function isPackSummaryFree(pack: PackSummary): boolean {
  return Boolean(
    pack.isFree ||
      pack.access === "free" ||
      pack.accessMode === "free" ||
      (pack.pricing?.startingPriceDzd ?? null) === 0
  );
}

/**
 * Single source of truth for live Free-Mode derived from GET /api/packs.
 * True when at least one visible pack exists and EVERY visible pack is free.
 */
export function computeAllPacksFree(packs: readonly PackSummary[] | undefined): boolean {
  if (!packs) return false;
  const visible = packs.filter((p) => p.accessMode !== "hidden");
  return visible.length > 0 && visible.every(isPackSummaryFree);
}
