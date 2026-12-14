"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import { Button, Card, ErrorState, Input, LoadingSkeleton, PageShell, UserAvatar } from "@/components";
import { AVATAR_COLORS, buildAvatarPreset } from "@/components/UserAvatar";
import type { Faculty, Year } from "@/lib/types";

type Track = "medecine" | "dentaire" | "pharmacie";

const TRACKS: { id: Track; labelKey: "onboard.trackMed" | "onboard.trackDent" | "onboard.trackPharma" }[] = [
  { id: "medecine", labelKey: "onboard.trackMed" },
  { id: "dentaire", labelKey: "onboard.trackDent" },
  { id: "pharmacie", labelKey: "onboard.trackPharma" },
];

const SKIP_KEY = "hamame_onboarding_skip";

// Local avatar presets (zero external CDN dependency).
const AVATAR_PRESETS = AVATAR_COLORS.slice(0, 6).map((c) => buildAvatarPreset("initials", c.id));

export default function BienvenuePage() {
  const router = useRouter();
  const { refreshProfile } = useAuth();
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const canFetch = isHydrated && !!user;

  const [step, setStep] = useState(0);
  const [track, setTrack] = useState<Track | null>(null);
  const [facultyId, setFacultyId] = useState("");
  const [yearId, setYearId] = useState("");
  const [fullName, setFullName] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const faculties = useApiResource<{ faculties: Faculty[] }>(canFetch ? "/faculties?selectable=true" : null);
  const years = useApiResource<{ years: Year[] }>(
    canFetch && facultyId ? `/faculties/${facultyId}/years` : null
  );

  const facultyList = useMemo(
    () => (faculties.data?.faculties ?? []).filter((f) => f.slug.startsWith("fac-")),
    [faculties.data]
  );
  // Scope strictly to the selected track — never silently fall back to Medicine's
  // years if a coming-soon track has no years yet.
  const yearList = useMemo(() => {
    const all = years.data?.years ?? [];
    if (!track) return all;
    return all.filter((y) => y.track === track);
  }, [years.data, track]);

  // Prefill from the signed-in profile once (names are editable below).
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (user && !nameTouched) {
      if (user.fullName) setFullName(user.fullName);
      if (!facultyId && user.facultyId) setFacultyId(user.facultyId);
    }
  }, [user, nameTouched, facultyId]);
  /* eslint-enable react-hooks/set-state-in-effect */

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
      if (photoUrl.trim()) body.profilePhotoUrl = photoUrl.trim();
      await apiFetch("/users/me", { method: "PUT", body: JSON.stringify(body) });
      await refreshProfile();
      router.push("/dashboard");
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : t("onboard.saveError"));
    } finally {
      setSaving(false);
    }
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

  const seed = fullName.trim() || "Hamame";

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="narrow"
      title={t("onboard.welcome")}
      description={t("onboard.intro")}
      loadingLabel={t("common.loading")}
    >
      <>
        <div className="mt-4 flex items-center justify-between gap-3">
          <p className="text-meta font-medium text-text-secondary">{t("onboard.stepOf", { i: step + 1 })}</p>
          <button
            type="button"
            onClick={skip}
            className="text-meta font-medium text-accent-soft underline underline-offset-2 hover:text-accent-soft/80"
          >
            {t("onboard.skip")}
          </button>
        </div>
        <div className="mt-2 flex gap-1.5" aria-hidden>
          {[0, 1, 2, 3].map((i) => (
            <span
              key={i}
              className={cx("h-1.5 flex-1 rounded-pill", i <= step ? "bg-accent-primary" : "bg-surface-3")}
            />
          ))}
        </div>

        {step === 0 ? (
          <section aria-label={t("onboard.trackTitle")} className="mt-section-gap">
            <h2 className="font-display text-h2 font-semibold text-text-primary">{t("onboard.trackTitle")}</h2>
            <p className="mt-1 text-body text-text-secondary">{t("onboard.trackSub")}</p>
            <div className="mt-4 grid gap-card-gap sm:grid-cols-3">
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
                      "flex min-h-touch-target flex-col items-center justify-center gap-1.5 rounded-card border px-4 py-5 text-center font-display text-h3 font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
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
                <p className="mt-1.5 text-body text-text-secondary">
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
          <section aria-label={t("onboard.facultyTitle")} className="mt-section-gap">
            <h2 className="font-display text-h2 font-semibold text-text-primary">{t("onboard.facultyTitle")}</h2>
            <p className="mt-1 text-body text-text-secondary">{t("onboard.facultySub")}</p>
            {faculties.isLoading && facultyList.length === 0 ? (
              <div className="mt-4 flex flex-col gap-3" aria-busy="true">
                {[0, 1, 2].map((i) => (
                  <LoadingSkeleton key={i} className="h-14 w-full rounded-card" />
                ))}
              </div>
            ) : faculties.error ? (
              <ErrorState className="mt-4" message={faculties.error} onRetry={faculties.refetch} />
            ) : (
              <ul className="mt-4 flex flex-col gap-2">
                {facultyList.map((faculty) => {
                  const active = facultyId === faculty.id;
                  return (
                    <li key={faculty.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setFacultyId(faculty.id);
                          setYearId("");
                        }}
                        aria-pressed={active}
                        className={cx(
                          "flex min-h-touch-target w-full items-center justify-between gap-3 rounded-control border px-4 text-left text-body font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                          active
                            ? "border-accent-primary bg-accent-primary/15 text-text-primary"
                            : "border-border bg-surface-1 text-text-primary hover:bg-surface-2"
                        )}
                      >
                        {faculty.name}
                        {active ? <span aria-hidden className="text-accent-soft">✓</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : null}

        {step === 2 ? (
          <section aria-label={t("onboard.yearTitle")} className="mt-section-gap">
            <h2 className="font-display text-h2 font-semibold text-text-primary">{t("onboard.yearTitle")}</h2>
            <p className="mt-1 text-body text-text-secondary">{t("onboard.yearSub")}</p>
            {years.isLoading && yearList.length === 0 ? (
              <div className="mt-4 flex flex-col gap-3" aria-busy="true">
                {[0, 1, 2].map((i) => (
                  <LoadingSkeleton key={i} className="h-14 w-full rounded-card" />
                ))}
              </div>
            ) : years.error ? (
              <ErrorState className="mt-4" message={years.error} onRetry={years.refetch} />
            ) : (
              <ul className="mt-4 flex flex-col gap-2">
                {yearList.map((year) => {
                  const active = yearId === year.id;
                  const noExams = year.label === "Internat";
                  return (
                    <li key={year.id}>
                      <button
                        type="button"
                        onClick={() => setYearId(year.id)}
                        aria-pressed={active}
                        className={cx(
                          "flex min-h-touch-target w-full flex-col justify-center gap-0.5 rounded-control border px-4 py-2 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                          active
                            ? "border-accent-primary bg-accent-primary/15"
                            : "border-border bg-surface-1 hover:bg-surface-2"
                        )}
                      >
                        <span className="text-body font-medium text-text-primary">{year.label}</span>
                        {noExams ? (
                          <span className="text-caption text-text-tertiary">{t("onboard.noExamsNote")}</span>
                        ) : null}
                      </button>
                      {active ? <span className="sr-only">✓</span> : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : null}

        {step === 3 ? (
          <section aria-label={t("onboard.profileTitle")} className="mt-section-gap">
            <h2 className="font-display text-h2 font-semibold text-text-primary">{t("onboard.profileTitle")}</h2>
            <p className="mt-1 text-body text-text-secondary">{t("onboard.profileSub")}</p>
            <Card className="mt-4">
              <div className="flex items-center gap-4">
                <UserAvatar
                  name={fullName.trim() || seed}
                  seed={user?.id ?? seed}
                  photoUrl={photoUrl.trim() || null}
                  size={64}
                />
                <div className="min-w-0">
                  <p className="truncate font-display text-h3 font-semibold text-text-primary">
                    {fullName.trim() || seed}
                  </p>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2" role="group" aria-label={t("onboard.profileTitle")}>
                {AVATAR_PRESETS.map((preset) => {
                  const active = photoUrl.trim() === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setPhotoUrl(preset)}
                      aria-pressed={active}
                      aria-label={preset}
                      className={cx(
                        "flex min-h-touch-target items-center justify-center rounded-control border transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                        active ? "border-accent-primary bg-accent-muted" : "border-border hover:bg-surface-2"
                      )}
                    >
                      <UserAvatar
                        name={fullName.trim() || seed}
                        seed={user?.id ?? seed}
                        photoUrl={preset}
                        size={40}
                      />
                    </button>
                  );
                })}
              </div>
              <Input
                id="onboard-name"
                label={t("settings.fullName")}
                type="text"
                required
                autoComplete="name"
                value={fullName}
                fieldClassName="mt-4"
                onChange={(e) => {
                  setFullName(e.target.value);
                  setNameTouched(true);
                }}
              />
              <Input
                id="onboard-photo"
                label={t("onboard.photoLabel")}
                type="url"
                inputMode="url"
                placeholder="https://"
                value={photoUrl}
                fieldClassName="mt-3"
                onChange={(e) => setPhotoUrl(e.target.value)}
              />
            </Card>
            {saveError ? <ErrorState message={saveError} className="mt-3" /> : null}
          </section>
        ) : null}

        <div className="mt-section-gap flex gap-2">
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
      </>
    </PageShell>
  );
}
