"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import type { I18nKey } from "@/lib/i18n";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { trackOnboardingComplete } from "@/lib/analytics";
import { cx } from "@/lib/cx";
import { BrandMark, Button, Card, ErrorState, Icon, Input, LoadingSkeleton, UserAvatar } from "@/components";
import {
  AVATAR_COLORS,
  AVATAR_ICONS,
  AvatarGlyph,
  avatarBannerGradient,
  buildAvatarPreset,
  parseAvatarPreset,
  type AvatarColorId,
  type AvatarIconId,
} from "@/components/UserAvatar";
import type { Faculty, Year } from "@/lib/types";

type Track = "medecine" | "dentaire" | "pharmacie";

const TRACKS: { id: Track; labelKey: "onboard.trackMed" | "onboard.trackDent" | "onboard.trackPharma" }[] = [
  { id: "medecine", labelKey: "onboard.trackMed" },
  { id: "dentaire", labelKey: "onboard.trackDent" },
  { id: "pharmacie", labelKey: "onboard.trackPharma" },
];

const ICON_LABEL_KEYS: Record<AvatarIconId, I18nKey> = {
  initials: "avatar.icon.initials",
  stethoscope: "avatar.icon.stethoscope",
  dna: "avatar.icon.dna",
  heart: "avatar.icon.heart",
  book: "avatar.icon.book",
  microscope: "avatar.icon.microscope",
  brain: "avatar.icon.brain",
  graduation: "avatar.icon.graduation",
};

const SKIP_KEY = "hamame_onboarding_skip";
const DEFAULT_AVATAR_PRESET = buildAvatarPreset("initials", "indigo");

function normalizeFacultyCity(name: string): string {
  const cleaned = name
    .trim()
    .replace(/^facult[ée]\s+de\s+m[ée]decine\s*(?:[—–-]\s*|d['’]\s*|de\s+|du\s+)/i, "")
    .trim();
  return cleaned || name.trim();
}

function extractExternatNumber(label: string): number | null {
  const frMatch = /\b([1-6])\s*(?:ère|ere|ème|eme|e)?\s*ann[ée]e\b/i.exec(label);
  if (frMatch) return Number(frMatch[1]);
  const enMatch = /\byear\s*([1-6])\b/i.exec(label);
  if (enMatch) return Number(enMatch[1]);
  return null;
}

function initialsPreview(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "HM";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export default function BienvenuePage() {
  const router = useRouter();
  const { refreshProfile } = useAuth();
  const { user, isHydrated } = useAuthedPage();
  const { t } = useLanguage();
  const canFetch = isHydrated && !!user;

  const [step, setStep] = useState(0);
  const [track, setTrack] = useState<Track>("medecine");
  const [facultyIdDraft, setFacultyIdDraft] = useState<string | null>(null);
  const [facultyQuery, setFacultyQuery] = useState("");
  const [yearId, setYearId] = useState("");
  const [fullNameDraft, setFullNameDraft] = useState<string | null>(null);
  const [photoUrlDraft, setPhotoUrlDraft] = useState<string | null>(null);
  const [showCustomPhotoUrl, setShowCustomPhotoUrl] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const facultyId = facultyIdDraft ?? user?.facultyId ?? "";
  const fullName = fullNameDraft ?? user?.fullName ?? "";
  const effectivePhotoUrl =
    photoUrlDraft ?? (user?.profilePhotoUrl?.trim() ? user.profilePhotoUrl.trim() : DEFAULT_AVATAR_PRESET);

  const activePreset = parseAvatarPreset(effectivePhotoUrl);
  const selectedIcon: AvatarIconId = activePreset?.icon ?? "initials";
  const selectedColor: AvatarColorId = activePreset?.color ?? "indigo";
  const selectedColorDef = AVATAR_COLORS.find((c) => c.id === selectedColor) ?? AVATAR_COLORS[0];
  const customPhotoInputValue = activePreset ? "" : effectivePhotoUrl;

  const faculties = useApiResource<{ faculties: Faculty[] }>(canFetch ? "/faculties?selectable=true" : null);
  const years = useApiResource<{ years: Year[] }>(
    canFetch && facultyId ? `/faculties/${facultyId}/years` : null
  );

  const facultyList = useMemo(() => {
    return (faculties.data?.faculties ?? [])
      .filter((f) => f.slug.startsWith("fac-"))
      .map((faculty) => ({
        faculty,
        city: normalizeFacultyCity(faculty.name),
      }))
      .sort((a, b) => a.city.localeCompare(b.city, "fr", { sensitivity: "base" }));
  }, [faculties.data]);

  const filteredFaculties = useMemo(() => {
    const q = facultyQuery.trim().toLowerCase();
    if (!q) return facultyList;
    return facultyList.filter(
      ({ faculty, city }) => city.toLowerCase().includes(q) || faculty.name.toLowerCase().includes(q)
    );
  }, [facultyList, facultyQuery]);

  // Scope strictly to the selected track — never silently fall back to Medicine's
  // years if a coming-soon track has no years yet.
  const yearList = useMemo(() => {
    const all = years.data?.years ?? [];
    return all.filter((y) => y.track === track);
  }, [years.data, track]);

  const { externatYears, advancedYears } = useMemo(() => {
    const ext: { year: Year; num: number }[] = [];
    const adv: Year[] = [];
    for (const year of yearList) {
      const num = extractExternatNumber(year.label);
      if (num !== null) {
        ext.push({ year, num });
      } else {
        adv.push(year);
      }
    }
    ext.sort((a, b) => a.num - b.num);
    adv.sort((a, b) => {
      const aIsRes = /r[ée]sidanat/i.test(a.label) ? 0 : 1;
      const bIsRes = /r[ée]sidanat/i.test(b.label) ? 0 : 1;
      return aIsRes - bIsRes;
    });
    return { externatYears: ext, advancedYears: adv };
  }, [yearList]);

  const selectedFacultyCity = useMemo(
    () => facultyList.find((item) => item.faculty.id === facultyId)?.city ?? null,
    [facultyList, facultyId]
  );

  const selectedYearLabel = useMemo(
    () => yearList.find((y) => y.id === yearId)?.label ?? null,
    [yearList, yearId]
  );

  // Smoothly scroll back to top when switching steps so headings are never clipped.
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [step]);

  // Already complete (e.g. direct visit) — nothing to do here.
  useEffect(() => {
    if (isHydrated && user && user.facultyId && user.yearId) {
      router.replace("/dashboard");
    }
  }, [isHydrated, user, router]);

  function skip() {
    try {
      window.localStorage.setItem(SKIP_KEY, "1");
    } catch {
      // Private mode — the gate simply asks again next visit.
    }
    router.push("/dashboard");
  }

  async function finish() {
    if (!facultyId || !yearId || !fullName.trim()) return;
    setSaving(true);
    setSaveError(null);
    try {
      const body: Record<string, unknown> = { facultyId, yearId };
      if (fullName.trim() !== user?.fullName) body.fullName = fullName.trim();
      if (effectivePhotoUrl.trim()) body.profilePhotoUrl = effectivePhotoUrl.trim();
      await apiFetch("/users/me", { method: "PUT", body: JSON.stringify(body) });
      trackOnboardingComplete({
        track,
        wilaya: selectedFacultyCity ?? undefined,
        studyLevel: selectedYearLabel ?? undefined,
      });
      await refreshProfile();
      router.push("/dashboard");
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : t("onboard.saveError"));
    } finally {
      setSaving(false);
    }
  }

  if (!isHydrated || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center px-card-padding">
        <LoadingSkeleton className="h-8 w-48" ariaLabel={t("common.loading")} />
      </main>
    );
  }

  const isComingSoonTrack = track === "dentaire" || track === "pharmacie";
  const selectedTrackLabel =
    track === "dentaire"
      ? t("onboard.trackDent")
      : track === "pharmacie"
        ? t("onboard.trackPharma")
        : t("onboard.trackMed");

  const canNext =
    step === 0
      ? track === "medecine"
      : step === 1
        ? facultyId !== ""
        : step === 2
          ? yearId !== ""
          : fullName.trim() !== "";

  const displayName = fullName.trim() || "Hamame";
  const studentPill = [selectedFacultyCity, selectedYearLabel].filter(Boolean).join(" · ");

  return (
    <div className="flex min-h-screen flex-col">
      {/* Minimal, distraction-free onboarding header */}
      <header className="sticky top-0 z-20 border-b border-border/70 bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3 px-card-padding py-3">
          <div className="inline-flex shrink-0 items-center gap-2">
            <BrandMark size={28} />
            <span className="font-display text-body font-bold tracking-tight text-text-primary sm:text-h3">
              Hamame
            </span>
          </div>

          <div className="flex min-w-0 flex-1 flex-col items-center gap-1.5 px-2">
            <span className="text-caption font-medium text-text-secondary">
              {t("onboard.stepOf", { i: step + 1 })}
            </span>
            <div className="flex w-full max-w-[160px] gap-1.5" aria-hidden>
              {[0, 1, 2, 3].map((i) => (
                <span
                  key={i}
                  className={cx(
                    "h-1.5 flex-1 rounded-pill transition-colors duration-200",
                    i <= step ? "bg-accent-primary" : "bg-surface-3"
                  )}
                />
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={skip}
            className="inline-flex min-h-touch-target shrink-0 items-center rounded-pill px-2.5 text-meta font-medium text-text-secondary transition hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("onboard.skip")}
          </button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-card-padding py-5 sm:py-7">
        {step === 0 ? (
          <section aria-label={t("onboard.trackTitle")} className="flex flex-col">
            <p className="text-caption font-semibold uppercase tracking-wide text-accent-soft">
              {t("onboard.welcome")}
            </p>
            <h1 className="mt-1 font-display text-h2 font-bold text-text-primary">
              {t("onboard.trackTitle")}
            </h1>
            <p className="mt-1 text-meta text-text-secondary">{t("onboard.trackSub")}</p>

            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              {TRACKS.map((option) => {
                const active = track === option.id;
                const soon = option.id !== "medecine";
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setTrack(option.id)}
                    aria-pressed={active}
                    className={cx(
                      "flex min-h-[112px] flex-col items-center justify-center gap-2 rounded-card border px-4 py-5 text-center font-display text-h3 font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                      active
                        ? "border-accent-primary bg-accent-primary/15 text-text-primary shadow-glow-primary"
                        : "border-border bg-surface-1 text-text-primary hover:border-border-strong hover:bg-surface-2"
                    )}
                  >
                    <span>{t(option.labelKey)}</span>
                    {soon ? (
                      <span className="rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 font-sans text-caption font-medium text-text-secondary">
                        {t("onboard.soonBadge")}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {isComingSoonTrack ? (
              <Card className="mt-4 border-accent-primary/30 bg-surface-2">
                <p className="font-display text-h3 font-semibold text-text-primary">
                  {t("onboard.comingSoonTitle", { track: selectedTrackLabel })}
                </p>
                <p className="mt-1.5 text-meta text-text-secondary">
                  {t("onboard.comingSoonDesc", { track: selectedTrackLabel })}
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button type="button" onClick={() => setTrack("medecine")}>
                    {t("onboard.switchToMed")}
                  </Button>
                  <Button type="button" variant="outline" onClick={skip}>
                    {t("onboard.skipForNow")}
                  </Button>
                </div>
              </Card>
            ) : null}
          </section>
        ) : null}

        {step === 1 ? (
          <section aria-label={t("onboard.facultyTitle")} className="flex flex-col">
            <h1 className="font-display text-h2 font-bold text-text-primary">{t("onboard.facultyTitle")}</h1>
            <p className="mt-1 text-meta text-text-secondary">{t("onboard.facultySub")}</p>

            {facultyList.length > 8 ? (
              <div className="relative mt-3.5">
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-y-0 start-3.5 flex items-center text-text-tertiary"
                >
                  <Icon name="search" size={16} />
                </span>
                <input
                  type="search"
                  value={facultyQuery}
                  onChange={(e) => setFacultyQuery(e.target.value)}
                  placeholder={t("onboard.facultySearchPh")}
                  aria-label={t("onboard.facultySearchPh")}
                  className="h-10 w-full rounded-input border border-border bg-surface-1 ps-10 pe-3 text-meta text-text-primary placeholder:text-text-tertiary transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                />
              </div>
            ) : null}

            {faculties.isLoading && facultyList.length === 0 ? (
              <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2" aria-busy="true">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <LoadingSkeleton key={i} className="h-14 w-full rounded-card" />
                ))}
              </div>
            ) : faculties.error ? (
              <ErrorState className="mt-4" message={faculties.error} onRetry={faculties.refetch} />
            ) : filteredFaculties.length === 0 ? (
              <Card className="mt-4 bg-surface-1">
                <p className="text-meta text-text-secondary">{t("onboard.facultyNoMatch")}</p>
              </Card>
            ) : (
              <ul className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {filteredFaculties.map(({ faculty, city }) => {
                  const active = facultyId === faculty.id;
                  return (
                    <li key={faculty.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setFacultyIdDraft(faculty.id);
                          setYearId("");
                        }}
                        aria-pressed={active}
                        className={cx(
                          "flex min-h-touch-target w-full items-center justify-between gap-2.5 rounded-card border px-3.5 py-2.5 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                          active
                            ? "border-accent-primary bg-accent-primary/15 text-text-primary shadow-glow-primary"
                            : "border-border bg-surface-1 text-text-primary hover:border-border-strong hover:bg-surface-2"
                        )}
                      >
                        <div className="min-w-0">
                          <p className="truncate font-display text-body font-semibold text-text-primary">
                            {city}
                          </p>
                          <p className="truncate text-caption text-text-tertiary">
                            {t("onboard.facultyCardSub")}
                          </p>
                        </div>
                        {active ? (
                          <span
                            aria-hidden
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-primary text-caption font-bold text-on-accent"
                          >
                            ✓
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : null}

        {step === 2 ? (
          <section aria-label={t("onboard.yearTitle")} className="flex flex-col">
            <h1 className="font-display text-h2 font-bold text-text-primary">{t("onboard.yearTitle")}</h1>
            <p className="mt-1 text-meta text-text-secondary">{t("onboard.yearSub")}</p>

            {years.isLoading && yearList.length === 0 ? (
              <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3" aria-busy="true">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <LoadingSkeleton key={i} className="h-16 w-full rounded-card" />
                ))}
              </div>
            ) : years.error ? (
              <ErrorState className="mt-4" message={years.error} onRetry={years.refetch} />
            ) : (
              <div className="mt-4 flex flex-col gap-4">
                {externatYears.length > 0 ? (
                  <div>
                    <p className="mb-2 text-caption font-semibold uppercase tracking-wide text-text-tertiary">
                      {t("onboard.externatGroup")}
                    </p>
                    <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                      {externatYears.map(({ year, num }) => {
                        const active = yearId === year.id;
                        const cycleLabel =
                          num <= 3 ? t("onboard.cyclePreclinical") : t("onboard.cycleClinical");
                        return (
                          <li key={year.id}>
                            <button
                              type="button"
                              onClick={() => setYearId(year.id)}
                              aria-pressed={active}
                              className={cx(
                                "flex min-h-[72px] w-full flex-col items-start justify-between gap-1.5 rounded-card border px-3.5 py-3 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                                active
                                  ? "border-accent-primary bg-accent-primary/15 shadow-glow-primary"
                                  : "border-border bg-surface-1 hover:border-border-strong hover:bg-surface-2"
                              )}
                            >
                              <div className="flex w-full items-center justify-between gap-2">
                                <span className="font-display text-body font-semibold text-text-primary">
                                  {year.label}
                                </span>
                                {active ? (
                                  <span aria-hidden className="text-caption font-bold text-accent-soft">
                                    ✓
                                  </span>
                                ) : null}
                              </div>
                              <span className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-text-secondary">
                                {cycleLabel}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}

                {advancedYears.length > 0 ? (
                  <div>
                    <p className="mb-2 text-caption font-semibold uppercase tracking-wide text-text-tertiary">
                      {t("onboard.concoursGroup")}
                    </p>
                    <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {advancedYears.map((year) => {
                        const active = yearId === year.id;
                        const isResidanat = /r[ée]sidanat/i.test(year.label);
                        const isInternat = /internat/i.test(year.label);
                        return (
                          <li key={year.id}>
                            <button
                              type="button"
                              onClick={() => setYearId(year.id)}
                              aria-pressed={active}
                              className={cx(
                                "flex min-h-[76px] w-full flex-col justify-center gap-1 rounded-card border px-4 py-3 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                                active
                                  ? isResidanat
                                    ? "border-accent-secondary bg-accent-secondary/15 shadow-glow-secondary"
                                    : "border-accent-primary bg-accent-primary/15 shadow-glow-primary"
                                  : isResidanat
                                    ? "border-accent-secondary/40 bg-surface-1 hover:border-accent-secondary hover:bg-surface-2"
                                    : "border-border bg-surface-1 hover:border-border-strong hover:bg-surface-2"
                              )}
                            >
                              <div className="flex w-full items-center justify-between gap-2">
                                <span className="font-display text-body font-semibold text-text-primary">
                                  {year.label}
                                </span>
                                {active ? (
                                  <span aria-hidden className="text-caption font-bold text-accent-soft">
                                    ✓
                                  </span>
                                ) : null}
                              </div>
                              {isResidanat ? (
                                <span className="text-caption text-text-secondary">
                                  {t("onboard.residanatNote")}
                                </span>
                              ) : isInternat ? (
                                <span className="text-caption text-text-secondary">
                                  {t("onboard.internatNote")}
                                </span>
                              ) : null}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
              </div>
            )}
          </section>
        ) : null}

        {step === 3 ? (
          <section aria-label={t("onboard.profileTitle")} className="flex flex-col">
            <h1 className="font-display text-h2 font-bold text-text-primary">{t("onboard.profileTitle")}</h1>
            <p className="mt-1 text-meta text-text-secondary">{t("onboard.profileSub")}</p>

            <Card className="mt-4 overflow-hidden p-0">
              {/* Live Student Card preview */}
              <div
                style={{ background: avatarBannerGradient(effectivePhotoUrl) }}
                className="relative px-card-padding py-5"
              >
                <div className="flex items-center gap-4">
                  <UserAvatar
                    name={displayName}
                    seed={user.id}
                    photoUrl={effectivePhotoUrl}
                    size={68}
                    className="ring-2 ring-on-accent/40 shadow-card-lg"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-display text-h3 font-bold text-on-accent">
                      {displayName}
                    </p>
                    {studentPill ? (
                      <span className="mt-1.5 inline-flex max-w-full items-center truncate rounded-pill bg-background/30 px-2.5 py-0.5 text-caption font-semibold text-on-accent backdrop-blur-sm">
                        {studentPill}
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="flex flex-col gap-4 p-card-padding">
                {/* Row 1: 8 circular medical icon buttons */}
                <div>
                  <p className="mb-2 text-caption font-semibold uppercase tracking-wide text-text-secondary">
                    {t("onboard.avatarIconLabel")}
                  </p>
                  <div
                    className="grid grid-cols-4 gap-2 sm:grid-cols-8"
                    role="group"
                    aria-label={t("onboard.avatarIconLabel")}
                  >
                    {AVATAR_ICONS.map((iconId) => {
                      const active = activePreset !== null && selectedIcon === iconId;
                      return (
                        <button
                          key={iconId}
                          type="button"
                          onClick={() => setPhotoUrlDraft(buildAvatarPreset(iconId, selectedColor))}
                          aria-pressed={active}
                          aria-label={t(ICON_LABEL_KEYS[iconId])}
                          title={t(ICON_LABEL_KEYS[iconId])}
                          style={{ background: selectedColorDef.bg }}
                          className={cx(
                            "mx-auto flex h-11 w-11 items-center justify-center rounded-full text-on-accent transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                            active
                              ? "scale-105 ring-2 ring-text-primary ring-offset-2 ring-offset-surface-1"
                              : "opacity-75 hover:scale-105 hover:opacity-100"
                          )}
                        >
                          {iconId === "initials" ? (
                            <span className="font-display text-caption font-bold tracking-tight">
                              {initialsPreview(displayName)}
                            </span>
                          ) : (
                            <AvatarGlyph icon={iconId} size={34} />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Row 2: 8 distinct color swatches */}
                <div>
                  <p className="mb-2 text-caption font-semibold uppercase tracking-wide text-text-secondary">
                    {t("onboard.avatarColorLabel")}
                  </p>
                  <div
                    className="flex flex-wrap items-center gap-2.5"
                    role="group"
                    aria-label={t("onboard.avatarColorLabel")}
                  >
                    {AVATAR_COLORS.map((c) => {
                      const active = activePreset !== null && selectedColor === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setPhotoUrlDraft(buildAvatarPreset(selectedIcon, c.id))}
                          aria-pressed={active}
                          aria-label={c.id}
                          style={{ backgroundColor: c.swatch }}
                          className={cx(
                            "h-9 w-9 rounded-full transition-transform focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                            active
                              ? "scale-110 ring-2 ring-text-primary ring-offset-2 ring-offset-surface-1"
                              : "opacity-90 hover:scale-105 hover:opacity-100"
                          )}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* Full name */}
                <Input
                  id="onboard-name"
                  label={t("settings.fullName")}
                  type="text"
                  required
                  autoComplete="name"
                  maxLength={80}
                  value={fullName}
                  onChange={(e) => setFullNameDraft(e.target.value)}
                />

                {/* Collapsible custom photo URL */}
                <div>
                  <button
                    type="button"
                    aria-expanded={showCustomPhotoUrl}
                    onClick={() => setShowCustomPhotoUrl((prev) => !prev)}
                    className="text-caption font-medium text-accent-soft transition hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    {showCustomPhotoUrl ? t("onboard.customPhotoHide") : t("onboard.customPhotoToggle")}
                  </button>
                  {showCustomPhotoUrl ? (
                    <Input
                      id="onboard-photo"
                      label={t("onboard.photoLabel")}
                      type="url"
                      inputMode="url"
                      placeholder="https://"
                      value={customPhotoInputValue}
                      fieldClassName="mt-2.5"
                      onChange={(e) => setPhotoUrlDraft(e.target.value)}
                    />
                  ) : null}
                </div>
              </div>
            </Card>
            {saveError ? <ErrorState message={saveError} className="mt-3" /> : null}
          </section>
        ) : null}

        <div className="mt-6 flex gap-2.5">
          {step > 0 ? (
            <Button variant="outline" onClick={() => setStep((s) => s - 1)} disabled={saving}>
              {t("onboard.back")}
            </Button>
          ) : null}
          {step < 3 ? (
            <Button onClick={() => setStep((s) => s + 1)} disabled={!canNext || saving} className="flex-1">
              {t("onboard.next")}
            </Button>
          ) : (
            <Button onClick={finish} disabled={!canNext || saving} className="flex-1">
              {saving ? t("onboard.saving") : t("onboard.finish")}
            </Button>
          )}
        </div>
      </main>
    </div>
  );
}
