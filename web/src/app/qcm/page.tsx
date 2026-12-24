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

const EXTERNAT_TITLE_KEYS: Record<number, I18nKey> = {
  1: "packs.externatYear1",
  2: "packs.externatYear2",
  3: "packs.externatYear3",
  4: "packs.externatYear4",
  5: "packs.externatYear5",
  6: "packs.externatYear6",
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
  const [explicitNationalForPack, setExplicitNationalForPack] = useState<string | null>(null);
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
    (userFacultyId ? (faculties.find((f) => f.facultyId === userFacultyId)?.slug ?? null) : null);

  const pickedFacultySlug =
    urlFacultySlug ?? (explicitNationalForPack === effectivePackKey ? "__national__" : null);

  const effectiveFacultySlug =
    selectedPackObj?.kind === "externat"
      ? (pickedFacultySlug === "__national__" ? null : (pickedFacultySlug ?? defaultFacultySlug))
      : null;

  function packPillLabel(pack: PackSummary): string {
    if (pack.kind === "annales") {
      return pack.shortFacultyName
        ? t("packs.annalesFaculty", { faculty: pack.shortFacultyName })
        : t("packs.annalesNational");
    }
    if (pack.kind === "externat" && pack.yearNumber && EXTERNAT_TITLE_KEYS[pack.yearNumber]) {
      return t(EXTERNAT_TITLE_KEYS[pack.yearNumber]);
    }
    if (pack.packKey === "residanat-national") return t("packs.residanatNational");
    return t("packs.residanatFaculty", {
      faculty: pack.shortFacultyName ?? pack.facultyName ?? "",
    });
  }

  function selectPackInUrl(nextPackKey: string, nextFacultySlug?: string | null) {
    const nextPack = visiblePacks.find((p) => p.packKey === nextPackKey);
    const facForUrl =
      nextPack?.kind === "externat"
        ? (nextFacultySlug === undefined
            ? effectiveFacultySlug
            : nextFacultySlug === "__national__"
              ? null
              : nextFacultySlug)
        : null;
    if (nextPack?.kind !== "externat") {
      setExplicitNationalForPack(null);
    } else if (nextFacultySlug === "__national__") {
      setExplicitNationalForPack(nextPackKey);
    } else if (nextFacultySlug !== undefined) {
      setExplicitNationalForPack(null);
    } else if (effectiveFacultySlug === null && explicitNationalForPack !== null) {
      setExplicitNationalForPack(nextPackKey);
    }
    const qs = new URLSearchParams({ pack: nextPackKey });
    if (facForUrl) qs.set("faculty", facForUrl);
    router.replace(`/qcm?${qs.toString()}`, { scroll: false });
  }

  function selectFacultyInUrl(nextSlug: string) {
    setExplicitNationalForPack(nextSlug === "__national__" ? effectivePackKey : null);
    const qs = new URLSearchParams({ pack: effectivePackKey });
    if (nextSlug !== "__national__") qs.set("faculty", nextSlug);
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
        <div className="mt-3 flex flex-col gap-2">
          {/* Top 1-tap Pack Switcher Bar */}
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              {allPacksFree ? (
                <span className="inline-flex shrink-0 self-start items-center rounded-pill border border-success/40 bg-success/15 px-3 py-1 text-caption font-bold text-success sm:order-2 sm:self-auto">
                  {t("freeMode.badge")}
                </span>
              ) : hasLockedPacks ? (
                <Link
                  href="/offres"
                  className="inline-flex min-h-touch-target shrink-0 self-start items-center text-meta font-semibold text-accent-soft transition hover:underline sm:order-2 sm:self-auto"
                >
                  {t("qcm.unlockOtherPacks")}
                </Link>
              ) : null}

              <ScrollablePillBar
                role="tablist"
                ariaLabel={t("qcm.packSwitcherAria")}
                className="w-full sm:order-1 sm:flex-1"
                listClassName="gap-2 py-0.5"
                depsKey={`${visiblePacks.length}:${effectivePackKey}`}
              >
                {visiblePacks.map((pack) => {
                  const active = pack.packKey === effectivePackKey;
                  const isFree = isPackSummaryFree(pack);
                  const isLocked = !accessibleKeySet.has(pack.packKey);
                  return (
                    <button
                      key={pack.packKey}
                      ref={active ? activePackTabRef : null}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => selectPackInUrl(pack.packKey)}
                      className={cx(
                        "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border px-3.5 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                        active
                          ? "border-accent-qcm bg-accent-qcm text-on-accent shadow-glow-qcm"
                          : isLocked
                            ? "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                            : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                      )}
                    >
                      {isLocked ? <span aria-hidden>🔒</span> : null}
                      <span>{packPillLabel(pack)}</span>
                      {pack.isPartialFree ? (
                        <span
                          className={cx(
                            "rounded-pill border px-1.5 py-0.5 text-[10px] font-bold",
                            active
                              ? "border-on-accent/30 bg-on-accent/20 text-on-accent"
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
                            active ? "bg-on-accent/20 text-on-accent" : "bg-success/15 text-success"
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

            {/* Subtle Faculty Selector when viewing an Externat pack (only locked when student owns 1 specific faculty for THIS year) */}
            {selectedPackObj?.kind === "externat" &&
            ownedExternatForSelectedYear.length !== 1 &&
            faculties.length > 0 ? (
              <ScrollablePillBar
                ariaLabel={t("packs.facultySwitcherAria")}
                listClassName="gap-1.5 py-0.5"
                depsKey={`${faculties.length}:${effectiveFacultySlug ?? "national"}`}
              >
                <button
                  type="button"
                  aria-pressed={effectiveFacultySlug === null}
                  onClick={() => selectFacultyInUrl("__national__")}
                  className={cx(
                    "inline-flex h-8 shrink-0 items-center rounded-pill border px-3 text-caption font-semibold transition",
                    effectiveFacultySlug === null
                      ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                      : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                  )}
                >
                  {t("packs.facultyNational")}
                </button>
                {faculties.map((fac) => {
                  const active = effectiveFacultySlug === fac.slug;
                  return (
                    <button
                      key={fac.slug}
                      type="button"
                      aria-pressed={active}
                      onClick={() => selectFacultyInUrl(fac.slug)}
                      className={cx(
                        "inline-flex h-8 shrink-0 items-center rounded-pill border px-3 text-caption font-semibold transition",
                        active
                          ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                          : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                      )}
                    >
                      {fac.shortName}
                    </button>
                  );
                })}
              </ScrollablePillBar>
            ) : null}
          </div>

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
