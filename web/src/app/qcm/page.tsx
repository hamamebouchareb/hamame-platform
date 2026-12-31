"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import type { I18nKey } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { isAllPacksFree, isPackSummaryFree } from "@/lib/pack-free-mode";
import { cx } from "@/lib/cx";
import { ErrorState, LoadingSkeleton, PageShell } from "@/components";
import PackDetailClient from "@/app/qcm/packs/[slug]/PackDetailClient";
import type { Entitlements, PacksCatalogResponse, PackSummary, Year } from "@/lib/types";

type PackCategory = "annales" | "externat" | "residanat";

const CATEGORY_ORDER: readonly PackCategory[] = ["annales", "externat", "residanat"];

const CATEGORY_TAB_KEYS: Record<PackCategory, I18nKey> = {
  annales: "qcm.scopeTabAnnales",
  externat: "qcm.scopeTabExternat",
  residanat: "qcm.scopeTabResidanat",
};

const EXTERNAT_SHORT_YEAR_KEYS: Record<number, I18nKey> = {
  1: "qcm.yearShort1",
  2: "qcm.yearShort2",
  3: "qcm.yearShort3",
  4: "qcm.yearShort4",
  5: "qcm.yearShort5",
  6: "qcm.yearShort6",
};

function extractYearNumber(label: string | null): number | null {
  if (!label) return null;
  const frMatch = /\b([1-6])\s*(?:ère|ere|ème|eme|e)?\s*ann[ée]e\b/i.exec(label);
  if (frMatch) return Number(frMatch[1]);
  const enMatch = /\byear\s*([1-6])\b/i.exec(label);
  if (enMatch) return Number(enMatch[1]);
  return null;
}

function ScrollablePillBar({
  role,
  ariaLabel,
  className,
  listClassName,
  depsKey,
  children,
}: {
  role?: string;
  ariaLabel: string;
  className?: string;
  listClassName?: string;
  depsKey?: string;
  children: ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanLeft(el.scrollLeft > 4);
    setCanRight(maxScroll - el.scrollLeft > 4);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const rafId = window.requestAnimationFrame(updateScrollState);
    el.addEventListener("scroll", updateScrollState, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(updateScrollState);
      observer.observe(el);
    }
    return () => {
      window.cancelAnimationFrame(rafId);
      el.removeEventListener("scroll", updateScrollState);
      observer?.disconnect();
    };
  }, [updateScrollState, depsKey]);

  function scrollByAmount(delta: number) {
    scrollRef.current?.scrollBy({ left: delta, behavior: "smooth" });
  }

  return (
    <div className={cx("relative flex min-w-0 items-center gap-1", className)}>
      {canLeft ? (
        <button
          type="button"
          aria-label="‹"
          onClick={() => scrollByAmount(-240)}
          className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-pill border border-border bg-surface-1 text-body font-semibold text-text-secondary shadow-card transition hover:border-border-strong hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:inline-flex"
        >
          <span aria-hidden>‹</span>
        </button>
      ) : null}

      <div
        ref={scrollRef}
        role={role}
        aria-label={ariaLabel}
        className={cx("no-scrollbar flex min-w-0 flex-1 overflow-x-auto", listClassName)}
      >
        {children}
      </div>

      {canRight ? (
        <button
          type="button"
          aria-label="›"
          onClick={() => scrollByAmount(240)}
          className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-pill border border-border bg-surface-1 text-body font-semibold text-text-secondary shadow-card transition hover:border-border-strong hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:inline-flex"
        >
          <span aria-hidden>›</span>
        </button>
      ) : null}
    </div>
  );
}

function QcmPageContent() {
  const { logout } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, isHydrated } = useRequireAuth();
  const { t } = useLanguage();

  const canFetch = isHydrated && !!user;
  const isStaff = Boolean(user?.roles.some((role) => role === "admin" || role === "super_admin"));
  const userFacultyId = user?.facultyId ?? null;
  const userYearId = user?.yearId ?? null;

  // Deep-link ?pack=...&faculty=... via useSearchParams (SSR + in-app navigation safe)
  const pickedPackKey = searchParams.get("pack")?.trim() || null;
  const urlFacultySlug = searchParams.get("faculty")?.trim() || null;
  const activePackTabRef = useRef<HTMLButtonElement | null>(null);

  const packsRes = useApiResource<PacksCatalogResponse>(canFetch ? "/packs" : null);
  const entitlementsRes = useApiResource<Entitlements>(
    canFetch ? "/subscriptions/me/entitlements" : null
  );
  const profileYearsRes = useApiResource<{ years: Year[] }>(
    canFetch && userFacultyId && userYearId ? `/faculties/${userFacultyId}/years` : null
  );

  const activePackAccess = entitlementsRes.data?.premium?.packAccess ?? null;
  const ownedPackAccesses = useMemo(() => {
    const list = entitlementsRes.data?.premium?.packAccesses;
    if (list && list.length > 0) return list;
    return activePackAccess ? [activePackAccess] : [];
  }, [entitlementsRes.data?.premium?.packAccesses, activePackAccess]);
  const allPacksFree = isAllPacksFree(packsRes.data);

  const userYearLabel = useMemo(() => {
    if (!userYearId || !profileYearsRes.data?.years) return null;
    return profileYearsRes.data.years.find((y) => y.id === userYearId)?.label ?? null;
  }, [userYearId, profileYearsRes.data]);
  const userYearNumber = useMemo(() => extractYearNumber(userYearLabel), [userYearLabel]);

  const { rawVisiblePacks, accessiblePacks, accessibleKeySet, ownedKeySet, hasLockedPacks } = useMemo(() => {
    const visible = (packsRes.data?.packs ?? []).filter((p) => p.accessMode !== "hidden");
    const unlocked: PackSummary[] = [];
    const unlockedKeys = new Set<string>();
    const ownedKeys = new Set<string>();
    let lockedCount = 0;

    for (const pack of visible) {
      const owned = ownedPackAccesses.some(
        (pa) =>
          pa.packKey === pack.packKey ||
          (pack.kind === "annales" && pa.kind === "residanat" && pack.facultyId !== null && pack.facultyId === pa.facultyId)
      );
      if (owned) ownedKeys.add(pack.packKey);

      const accessible =
        allPacksFree ||
        isStaff ||
        isPackSummaryFree(pack) ||
        pack.access === "unlocked" ||
        owned;
      if (accessible) {
        unlocked.push(pack);
        unlockedKeys.add(pack.packKey);
      } else {
        lockedCount += 1;
      }
    }

    return {
      rawVisiblePacks: visible,
      accessiblePacks: unlocked,
      accessibleKeySet: unlockedKeys,
      ownedKeySet: ownedKeys,
      hasLockedPacks: !allPacksFree && !isStaff && lockedCount > 0,
    };
  }, [packsRes.data, allPacksFree, isStaff, ownedPackAccesses]);

  const defaultPackKey = useMemo(() => {
    const preferredPool = accessiblePacks.length > 0 ? accessiblePacks : rawVisiblePacks;
    if (preferredPool.length === 0) return "annales-national";
    // 1. Any active paid pack from entitlements
    for (const owned of ownedPackAccesses) {
      const match = preferredPool.find((p) => p.packKey === owned.packKey);
      if (match) return match.packKey;
    }
    // 2. Pack matching student's profile faculty / year
    if (userYearNumber !== null) {
      const yrMatch = preferredPool.find(
        (p) => p.kind === "externat" && p.yearNumber === userYearNumber
      );
      if (yrMatch) return yrMatch.packKey;
    }
    if (userFacultyId) {
      const facMatch = preferredPool.find((p) => p.facultyId === userFacultyId);
      if (facMatch) return facMatch.packKey;
    }
    // 3. First available / free pack (preferring annales-national)
    const annales = preferredPool.find((p) => p.packKey === "annales-national");
    return annales?.packKey ?? preferredPool[0]!.packKey;
  }, [accessiblePacks, rawVisiblePacks, ownedPackAccesses, userYearNumber, userFacultyId]);

  // Smart pack ordering:
  // 1) Active/default pack and student's owned packs FIRST
  // 2) Free packs matching the student's profile next
  // 3) Other accessible/free packs next
  // 4) Locked packs last
  const visiblePacks = useMemo(() => {
    function priorityOf(pack: PackSummary): number {
      if (pack.packKey === defaultPackKey) return 0;
      if (ownedKeySet.has(pack.packKey)) return 1;
      const isFreeOrAccessible = allPacksFree || isPackSummaryFree(pack) || accessibleKeySet.has(pack.packKey);
      const matchesProfile =
        (userYearNumber !== null && pack.kind === "externat" && pack.yearNumber === userYearNumber) ||
        (userFacultyId !== null && pack.facultyId === userFacultyId);
      if (isFreeOrAccessible && matchesProfile) return 2;
      if (isFreeOrAccessible) return 3;
      return 4;
    }

    return rawVisiblePacks
      .map((pack, idx) => ({ pack, idx, rank: priorityOf(pack) }))
      .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx))
      .map((item) => item.pack);
  }, [rawVisiblePacks, defaultPackKey, ownedKeySet, allPacksFree, accessibleKeySet, userYearNumber, userFacultyId]);

  const effectivePackKey =
    pickedPackKey && visiblePacks.some((p) => p.packKey === pickedPackKey)
      ? pickedPackKey
      : defaultPackKey;

  useEffect(() => {
    activePackTabRef.current?.scrollIntoView({
      behavior: "smooth",
      inline: "nearest",
      block: "nearest",
    });
  }, [effectivePackKey, visiblePacks.length]);

  const selectedPackObj = useMemo(
    () => visiblePacks.find((p) => p.packKey === effectivePackKey) ?? null,
    [visiblePacks, effectivePackKey]
  );

  const ownedExternatForSelectedYear = useMemo(
    () =>
      selectedPackObj?.kind === "externat" && selectedPackObj.yearNumber
        ? ownedPackAccesses.filter(
            (pa) => pa.kind === "externat" && pa.yearNumber === selectedPackObj.yearNumber
          )
        : [],
    [selectedPackObj, ownedPackAccesses]
  );

  const faculties = packsRes.data?.faculties ?? [];
  const defaultFacultySlug =
    ownedExternatForSelectedYear[0]?.facultySlug ??
    activePackAccess?.facultySlug ??
    (userFacultyId ? (faculties.find((f) => f.facultyId === userFacultyId)?.slug ?? null) : null) ??
    faculties[0]?.slug ??
    null;

  const validUrlFacultySlug =
    urlFacultySlug && faculties.some((f) => f.slug === urlFacultySlug)
      ? urlFacultySlug
      : null;

  const effectiveFacultySlug =
    selectedPackObj?.kind === "externat"
      ? (validUrlFacultySlug ?? defaultFacultySlug)
      : null;

  const availableCategories = useMemo(
    () => CATEGORY_ORDER.filter((cat) => visiblePacks.some((p) => p.kind === cat)),
    [visiblePacks]
  );

  const activeCategory: PackCategory =
    selectedPackObj?.kind ?? availableCategories[0] ?? "annales";

  const externatYearPacks = useMemo(
    () =>
      visiblePacks
        .filter((p) => p.kind === "externat")
        .sort((a, b) => (a.yearNumber ?? 99) - (b.yearNumber ?? 99)),
    [visiblePacks]
  );

  const scopeCategoryPacks = useMemo(() => {
    const list = visiblePacks.filter((p) => p.kind === activeCategory);
    if (activeCategory === "externat") return externatYearPacks;
    // Keep national pack first when present, then preserve smart pack order
    const national = list.filter((p) => p.packKey.endsWith("-national") || p.facultyId === null);
    const others = list.filter((p) => !p.packKey.endsWith("-national") && p.facultyId !== null);
    return [...national, ...others];
  }, [visiblePacks, activeCategory, externatYearPacks]);

  function pickBestPackInCategory(category: PackCategory): PackSummary | null {
    const pool = visiblePacks.filter((p) => p.kind === category);
    if (pool.length === 0) return null;
    // 1. Owned pack first
    const owned = pool.find((p) => ownedKeySet.has(p.packKey));
    if (owned) return owned;
    // 2. Profile-matching pack
    if (category === "externat" && userYearNumber !== null) {
      const yrMatch = pool.find((p) => p.yearNumber === userYearNumber);
      if (yrMatch) return yrMatch;
    }
    if (userFacultyId) {
      const facMatch = pool.find((p) => p.facultyId === userFacultyId);
      if (facMatch) return facMatch;
    }
    // 3. First free/accessible pack (preferring annales-national)
    if (category === "annales") {
      const nat = pool.find((p) => p.packKey === "annales-national" && accessibleKeySet.has(p.packKey));
      if (nat) return nat;
    }
    const accessible = pool.find((p) => accessibleKeySet.has(p.packKey));
    if (accessible) return accessible;
    // 4. First pack in category
    return pool[0] ?? null;
  }

  function compactScopeLabel(pack: PackSummary): string {
    if (pack.kind === "externat" && pack.yearNumber && EXTERNAT_SHORT_YEAR_KEYS[pack.yearNumber]) {
      return t(EXTERNAT_SHORT_YEAR_KEYS[pack.yearNumber]);
    }
    if (pack.packKey.endsWith("-national") || !pack.shortFacultyName) {
      return pack.shortFacultyName ?? pack.facultyName ?? t("qcm.scopeNational");
    }
    return pack.shortFacultyName;
  }

  function selectPackInUrl(nextPackKey: string, nextFacultySlug?: string | null) {
    const nextPack = visiblePacks.find((p) => p.packKey === nextPackKey);
    const facForUrl =
      nextPack?.kind === "externat"
        ? (nextFacultySlug ?? effectiveFacultySlug ?? defaultFacultySlug)
        : null;
    const qs = new URLSearchParams({ pack: nextPackKey });
    if (facForUrl) qs.set("faculty", facForUrl);
    router.replace(`/qcm?${qs.toString()}`, { scroll: false });
  }

  function selectFacultyInUrl(nextSlug: string) {
    const qs = new URLSearchParams({ pack: effectivePackKey });
    if (nextSlug) qs.set("faculty", nextSlug);
    router.replace(`/qcm?${qs.toString()}`, { scroll: false });
  }

  function handleLogout() {
    logout();
    router.push("/login");
  }

  const isBootstrapping = packsRes.isLoading && !packsRes.data;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      kicker={t("qcm.kicker")}
      title={t("qcm.title")}
      description={t("qcm.workspaceSubtitle")}
    >
      {isBootstrapping ? (
        <div className="mt-3 flex flex-col gap-3" aria-busy="true">
          <div className="flex gap-2 overflow-hidden">
            {[0, 1, 2, 3].map((i) => (
              <LoadingSkeleton key={i} className="h-10 w-36 shrink-0 rounded-pill" />
            ))}
          </div>
          <LoadingSkeleton className="h-44 w-full rounded-card-lg" />
          <LoadingSkeleton className="h-24 w-full rounded-card" />
        </div>
      ) : packsRes.error ? (
        <ErrorState className="mt-3" message={packsRes.error} onRetry={packsRes.refetch} />
      ) : (
        <div className="mt-3 flex flex-col gap-2.5">
          {/* Compact 2-Tier Scope Selector Card */}
          <section
            aria-label={t("qcm.packSwitcherAria")}
            className="flex flex-col gap-2.5 rounded-card border border-border bg-surface-1 p-3 shadow-card"
          >
            {/* Tier 1: 3-Tab Segmented Control (Annales | Externat | Résidanat) + Free Mode / Unlock Link */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div
                role="tablist"
                aria-label={t("qcm.scopeCategoryAria")}
                className={cx(
                  "grid w-full gap-1 rounded-pill border border-border bg-surface-2 p-1 sm:max-w-md",
                  availableCategories.length >= 3
                    ? "grid-cols-3"
                    : availableCategories.length === 2
                      ? "grid-cols-2"
                      : "grid-cols-1"
                )}
              >
                {availableCategories.map((cat) => {
                  const active = activeCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        if (active) return;
                        const best = pickBestPackInCategory(cat);
                        if (best) selectPackInUrl(best.packKey);
                      }}
                      className={cx(
                        "inline-flex min-h-touch-target items-center justify-center truncate rounded-pill px-2.5 text-caption font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:px-3.5 sm:text-meta",
                        active
                          ? "bg-accent-qcm text-on-accent shadow-glow-qcm"
                          : "text-text-secondary hover:text-text-primary"
                      )}
                    >
                      {t(CATEGORY_TAB_KEYS[cat])}
                    </button>
                  );
                })}
              </div>

              {allPacksFree ? (
                <span className="inline-flex shrink-0 self-start items-center rounded-pill border border-success/40 bg-success/15 px-3 py-1 text-caption font-bold text-success sm:self-auto">
                  {t("freeMode.badge")}
                </span>
              ) : hasLockedPacks ? (
                <Link
                  href="/offres"
                  className="inline-flex min-h-touch-target shrink-0 self-start items-center text-meta font-semibold text-accent-soft transition hover:underline sm:self-auto"
                >
                  {t("qcm.unlockOtherPacks")}
                </Link>
              ) : null}
            </div>

            {/* Tier 2: Compact Sub-Selector (Externat: Year pills + Faculty dropdown | Annales & Résidanat: Scope pills) */}
            {activeCategory === "externat" ? (
              <div className="flex flex-col gap-2 border-t border-border/70 pt-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div
                  role="tablist"
                  aria-label={t("qcm.packSwitcherAria")}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {externatYearPacks.map((pack) => {
                    const active = pack.packKey === effectivePackKey;
                    const isFree = isPackSummaryFree(pack);
                    const isPartialFree = Boolean(pack.isPartialFree);
                    const isLocked = !accessibleKeySet.has(pack.packKey);
                    const showLockIcon =
                      !isFree && !isPartialFree && isLocked && pack.access === "locked";
                    return (
                      <button
                        key={pack.packKey}
                        ref={active ? activePackTabRef : null}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => selectPackInUrl(pack.packKey)}
                        className={cx(
                          "inline-flex min-h-touch-target shrink-0 items-center gap-1 whitespace-nowrap rounded-pill border px-3 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                          active
                            ? "border-accent-qcm bg-accent-qcm/15 text-accent-soft"
                            : isLocked
                              ? "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                              : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                        )}
                      >
                        {showLockIcon ? <span aria-hidden className="text-[11px]">🔒</span> : null}
                        <span>{compactScopeLabel(pack)}</span>
                        {isPartialFree ? (
                          <span
                            className={cx(
                              "rounded-pill border px-1.5 py-0.5 text-[10px] font-bold",
                              active
                                ? "border-accent-qcm/40 bg-accent-qcm/20 text-accent-soft"
                                : "border-warning/40 bg-warning/15 text-warning"
                            )}
                          >
                            {t("packs.partialFreeBadge", {
                              free: pack.freeFacultyCount ?? 0,
                              total: pack.totalFacultyCount ?? 0,
                            })}
                          </span>
                        ) : isFree && !allPacksFree ? (
                          <span
                            className={cx(
                              "rounded-pill px-1.5 py-0.5 text-[10px] font-bold",
                              active ? "bg-accent-qcm/20 text-accent-soft" : "bg-success/15 text-success"
                            )}
                          >
                            {t("dashboard.packFree")}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                {ownedExternatForSelectedYear.length !== 1 && faculties.length > 0 ? (
                  <label className="flex shrink-0 items-center gap-2 text-caption font-semibold text-text-secondary">
                    <span className="shrink-0">{t("qcm.scopeFacultyLabel")}</span>
                    <select
                      aria-label={t("packs.facultySwitcherAria")}
                      value={effectiveFacultySlug ?? ""}
                      onChange={(e) => selectFacultyInUrl(e.target.value)}
                      className="min-h-touch-target min-w-0 flex-1 rounded-pill border border-border bg-surface-2 px-3.5 text-meta font-semibold text-text-primary transition hover:border-border-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:flex-initial"
                    >
                      {faculties.map((fac) => (
                        <option key={fac.slug} value={fac.slug}>
                          {fac.shortName}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
            ) : (
              <div className="border-t border-border/70 pt-2">
                <ScrollablePillBar
                  role="tablist"
                  ariaLabel={t("qcm.packSwitcherAria")}
                  className="w-full"
                  listClassName="gap-1.5 py-0.5"
                  depsKey={`${scopeCategoryPacks.length}:${effectivePackKey}`}
                >
                  {scopeCategoryPacks.map((pack) => {
                    const active = pack.packKey === effectivePackKey;
                    const isFree = isPackSummaryFree(pack);
                    const isPartialFree = Boolean(pack.isPartialFree);
                    const isLocked = !accessibleKeySet.has(pack.packKey);
                    const showLockIcon =
                      !isFree && !isPartialFree && isLocked && pack.access === "locked";
                    return (
                      <button
                        key={pack.packKey}
                        ref={active ? activePackTabRef : null}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => selectPackInUrl(pack.packKey)}
                        className={cx(
                          "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border px-3 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                          active
                            ? "border-accent-qcm bg-accent-qcm/15 text-accent-soft"
                            : isLocked
                              ? "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                              : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                        )}
                      >
                        {showLockIcon ? <span aria-hidden className="text-[11px]">🔒</span> : null}
                        <span>{compactScopeLabel(pack)}</span>
                        {isPartialFree ? (
                          <span
                            className={cx(
                              "rounded-pill border px-1.5 py-0.5 text-[10px] font-bold",
                              active
                                ? "border-accent-qcm/40 bg-accent-qcm/20 text-accent-soft"
                                : "border-warning/40 bg-warning/15 text-warning"
                            )}
                          >
                            {t("packs.partialFreeBadge", {
                              free: pack.freeFacultyCount ?? 0,
                              total: pack.totalFacultyCount ?? 0,
                            })}
                          </span>
                        ) : isFree && !allPacksFree ? (
                          <span
                            className={cx(
                              "rounded-pill px-1.5 py-0.5 text-[10px] font-bold",
                              active ? "bg-accent-qcm/20 text-accent-soft" : "bg-success/15 text-success"
                            )}
                          >
                            {t("dashboard.packFree")}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </ScrollablePillBar>
              </div>
            )}
          </section>

          {/* Direct Embedded Study Workspace (Modules, Cours & Session personnalisée) */}
          <PackDetailClient
            key={`${effectivePackKey}:${effectiveFacultySlug ?? "national"}`}
            packKey={effectivePackKey}
            initialFacultySlug={effectiveFacultySlug}
            embedded
          />
        </div>
      )}
    </PageShell>
  );
}

export default function QcmPage() {
  return (
    <Suspense
      fallback={
        <main className="mx-auto w-full max-w-4xl flex-1 px-card-padding py-section-gap">
          <LoadingSkeleton className="h-44 w-full rounded-card-lg" />
        </main>
      }
    >
      <QcmPageContent />
    </Suspense>
  );
}
