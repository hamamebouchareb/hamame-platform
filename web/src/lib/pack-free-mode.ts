import { useApiResource } from "@/lib/useApiResource";
import type { PacksCatalogResponse, PackSummary } from "@/lib/types";

/**
 * Returns true when an individual pack is explicitly free (`isFree`, `access === "free"`,
 * or `accessMode === "free"`). Never infers free status from a 0 price on a partial-free group.
 */
export function isPackSummaryFree(pack: PackSummary): boolean {
  if (pack.isPartialFree) return false;
  return Boolean(pack.isFree || pack.access === "free" || pack.accessMode === "free");
}

/**
 * Resolves the effective price in DZD for a catalog pack summary.
 * Returns 0 when the pack is free or has a 0 DA effective duration price.
 */
export function getPackEffectivePriceDzd(pack: PackSummary): number {
  if (isPackSummaryFree(pack)) return 0;
  const oneMonthFinal = pack.pricing?.durations?.["1m"]?.finalDzd;
  if (typeof oneMonthFinal === "number" && Number.isFinite(oneMonthFinal)) {
    return oneMonthFinal;
  }
  if (pack.pricing?.isTotalDiscount) return 0;
  if (typeof pack.pricing?.startingPriceDzd === "number" && Number.isFinite(pack.pricing.startingPriceDzd)) {
    return pack.pricing.startingPriceDzd;
  }
  return 1;
}

/**
 * Computes dynamic Free-Mode from live catalog packs.
 * True ONLY when there is at least one active (non-hidden) non-Annales pack
 * (Externat or Résidanat) and EVERY active non-Annales pack has effectivePriceDzd === 0.
 * Defaults to false while loading or if any active non-Annales pack > 0 DA.
 */
export function computeAllPaidPacksFree(packs: readonly PackSummary[] | undefined): boolean {
  if (!packs) return false;
  const activeNonAnnales = packs.filter(
    (p) => p.kind !== "annales" && p.accessMode !== "hidden"
  );
  return (
    activeNonAnnales.length > 0 &&
    activeNonAnnales.every((p) => !p.isPartialFree && getPackEffectivePriceDzd(p) === 0)
  );
}

/**
 * Backwards-compatible alias of `computeAllPaidPacksFree`.
 */
export function computeAllPacksFree(packs: readonly PackSummary[] | undefined): boolean {
  return computeAllPaidPacksFree(packs);
}

/**
 * Single source of truth for live Free-Mode from GET /api/packs.
 * Uses the live active non-Annales pack prices when `packs` is present,
 * falling back to `data.allPacksFree` only if `packs` is empty/absent.
 */
export function isAllPaidPacksFree(data?: PacksCatalogResponse | null): boolean {
  if (!data) return false;
  if (Array.isArray(data.packs) && data.packs.length > 0) {
    return computeAllPaidPacksFree(data.packs);
  }
  return Boolean(data.allPacksFree);
}

/**
 * Backwards-compatible alias of `isAllPaidPacksFree`.
 */
export function isAllPacksFree(data?: PacksCatalogResponse | null): boolean {
  return isAllPaidPacksFree(data);
}

/**
 * Computes dynamic Free-Mode for landing-page summary packs (GET /api/public/landing-summary).
 * True ONLY when at least one non-Annales pack is present and all non-Annales packs
 * are currently 0 DA (never relies on Annales Officielles, which is always 0 DA).
 */
export function computeLandingAllPaidPacksFree(
  packs: readonly { category: string; priceDzd: number; isFree?: boolean }[] | undefined,
  freeModeActive?: boolean
): boolean {
  if (!packs || packs.length === 0) return Boolean(freeModeActive);
  const nonAnnales = packs.filter((p) => p.category !== "annales");
  if (nonAnnales.length === 0) return false;
  return nonAnnales.every((p) => p.priceDzd === 0 || Boolean(p.isFree));
}

/**
 * Lightweight hook returning live `allPaidPacksFree` from the shared cached `/packs` catalog.
 * Reuses `useApiResource`'s in-memory cache so no redundant network calls are made.
 * Always defaults to `false` while loading.
 */
export function useAllPaidPacksFree(enabled = true): boolean {
  const res = useApiResource<PacksCatalogResponse>(enabled ? "/packs" : null);
  return isAllPaidPacksFree(res.data);
}
