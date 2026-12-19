import type { PacksCatalogResponse, PackSummary } from "@/lib/types";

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
 * Computes live Free-Mode from a list of packs, ignoring hidden packs.
 * True when at least one visible pack exists and EVERY visible pack is free.
 */
export function computeAllPacksFree(packs: readonly PackSummary[] | undefined): boolean {
  if (!packs) return false;
  const visible = packs.filter((p) => p.accessMode !== "hidden");
  return visible.length > 0 && visible.every(isPackSummaryFree);
}

/**
 * Single source of truth for live Free-Mode from GET /api/packs.
 * Prefers the backend-computed `allPacksFree` boolean when present, falling back
 * to `computeAllPacksFree(data?.packs)`.
 */
export function isAllPacksFree(data?: PacksCatalogResponse | null): boolean {
  if (!data) return false;
  if (typeof data.allPacksFree === "boolean") return data.allPacksFree;
  return computeAllPacksFree(data.packs);
}
