"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type I18nKey, type UiLanguage } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { PageShell, ButtonLink, Card, ErrorState, LoadingSkeleton } from "@/components";
import { PackCard } from "@/components/PackCard";
import { cx } from "@/lib/cx";
import type { Entitlements, PacksCatalogResponse, SessionHistoryEntry, Year } from "@/lib/types";

interface HistoryResponse {
  sessions: SessionHistoryEntry[];
  pagination: { page: number; limit: number; total: number };
}

type StudyTrack = "medecine" | "dentaire" | "pharmacie";

const STUDY_TRACKS: readonly { id: StudyTrack; labelKey: I18nKey; soon: boolean }[] = [
  { id: "medecine", labelKey: "onboard.trackMed", soon: false },
  { id: "dentaire", labelKey: "onboard.trackDent", soon: true },
  { id: "pharmacie", labelKey: "onboard.trackPharma", soon: true },
];

function extractYearNumber(label: string | null): number | null {
  if (!label) return null;
  const frMatch = /\b([1-6])\s*(?:ère|ere|ème|eme|e)?\s*ann[ée]e\b/i.exec(label);
  if (frMatch) return Number(frMatch[1]);
  const enMatch = /\byear\s*([1-6])\b/i.exec(label);
  if (enMatch) return Number(enMatch[1]);
  return null;
}

function formatDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleString(localeFor(lang), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function accuracy(answered: number, correct: number): string {
  if (answered === 0) return "—";
  return `${Math.round((correct / answered) * 100)} %`;
}

function PacksCatalog({
  canFetch,
  userFacultyId,
  userYearId,
}: {
  canFetch: boolean;
  userFacultyId: string | null;
  userYearId: string | null;
}) {
  const { t } = useLanguage();
  const [selectedTrack, setSelectedTrack] = useState<StudyTrack>("medecine");
  const [selectedFaculty, setSelectedFaculty] = useState<string>("national");
  const profileFacultyApplied = useRef(false);

  const packsEndpoint = canFetch
    ? selectedFaculty && selectedFaculty !== "national"
      ? `/packs?faculty=${encodeURIComponent(selectedFaculty)}`
      : "/packs"
    : null;
  const packsRes = useApiResource<PacksCatalogResponse>(packsEndpoint);
  const entitlementsRes = useApiResource<Entitlements>(
    canFetch ? "/subscriptions/me/entitlements" : null
  );
  const activePackAccess = entitlementsRes.data?.premium?.packAccess ?? null;

  const profileYears = useApiResource<{ years: Year[] }>(
    canFetch && userFacultyId && userYearId ? `/faculties/${userFacultyId}/years` : null
  );

  // Auto-select the logged-in student's active Premium faculty first, falling back to profile faculty.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (profileFacultyApplied.current || !packsRes.data?.faculties) return;
    if (entitlementsRes.isLoading && !entitlementsRes.data) return;
    const preferredFacultyId = activePackAccess?.facultyId ?? userFacultyId;
    if (!preferredFacultyId) return;
    profileFacultyApplied.current = true;
    const match = packsRes.data.faculties.find((f) => f.facultyId === preferredFacultyId);
    if (match) setSelectedFaculty(match.slug);
  }, [activePackAccess, userFacultyId, packsRes.data, entitlementsRes.isLoading, entitlementsRes.data]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const userYearLabel = useMemo(() => {
    if (!userYearId || !profileYears.data?.years) return null;
    return profileYears.data.years.find((y) => y.id === userYearId)?.label ?? null;
  }, [userYearId, profileYears.data]);
  const userYearNumber = useMemo(() => extractYearNumber(userYearLabel), [userYearLabel]);

  const faculties = packsRes.data?.faculties ?? [];
  const activeFacultyObj = faculties.find((f) => f.slug === selectedFaculty) ?? null;

  const freePacks = useMemo(
    () => (packsRes.data?.packs ?? []).filter((p) => p.kind === "annales"),
    [packsRes.data]
  );
  const externatPacks = useMemo(
    () => (packsRes.data?.packs ?? []).filter((p) => p.kind === "externat"),
    [packsRes.data]
  );
  const residanatPacks = useMemo(
    () => (packsRes.data?.packs ?? []).filter((p) => p.kind === "residanat"),
    [packsRes.data]
  );

  if (packsRes.isLoading && !packsRes.data) {
    return (
      <div className="mt-section-gap grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <LoadingSkeleton key={i} className="h-48 w-full rounded-card-lg" />
        ))}
      </div>
    );
  }

  if (packsRes.error) {
    return <ErrorState className="mt-section-gap" message={packsRes.error} onRetry={packsRes.refetch} />;
  }

  const selectedTrackLabel =
    selectedTrack === "dentaire"
      ? t("onboard.trackDent")
      : selectedTrack === "pharmacie"
        ? t("onboard.trackPharma")
        : t("onboard.trackMed");

  return (
    <div id="packs-catalog" className="mt-section-gap flex flex-col gap-section-gap">
      {/* TRACK SWITCHER BAR */}
      <section aria-label={t("packs.trackSwitcherAria")}>
        <div className="-mx-1 flex flex-wrap gap-2 px-1">
          {STUDY_TRACKS.map((tr) => {
            const active = selectedTrack === tr.id;
            return (
              <button
                key={tr.id}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedTrack(tr.id)}
                className={cx(
                  "inline-flex min-h-touch-target shrink-0 items-center gap-2 rounded-pill border px-4 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                  active
                    ? "border-accent-qcm bg-accent-qcm text-white shadow-glow-qcm"
                    : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                )}
              >
                <span>{t(tr.labelKey)}</span>
                {tr.soon ? (
                  <span
                    className={cx(
                      "rounded-pill px-2 py-0.5 text-caption font-medium",
                      active ? "bg-white/20 text-white" : "bg-surface-3 text-text-secondary"
                    )}
                  >
                    {t("onboard.soonBadge")}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </section>

      {selectedTrack !== "medecine" ? (
        <Card className="border-accent-qcm/30 bg-surface-1 p-card-padding">
          <div className="flex flex-col gap-3 sm:max-w-xl">
            <span className="w-fit rounded-pill border border-border bg-surface-2 px-3 py-1 text-caption font-semibold text-text-secondary">
              {t("onboard.soonBadge")}
            </span>
            <h2 className="font-display text-h2 font-semibold text-text-primary">
              {t("packs.comingSoonTitle", { track: selectedTrackLabel })}
            </h2>
            <p className="text-body text-text-secondary">
              {t("packs.comingSoonDesc", { track: selectedTrackLabel })}
            </p>
            <div className="mt-1">
              <button
                type="button"
                onClick={() => setSelectedTrack("medecine")}
                className="inline-flex min-h-touch-target items-center justify-center gap-2 rounded-control bg-accent-qcm px-5 text-body font-semibold text-on-accent shadow-glow-qcm transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("packs.backToMedicine")}
              </button>
            </div>
          </div>
        </Card>
      ) : (
        <>
          {/* FACULTY SWITCHER BAR */}
      {faculties.length > 0 ? (
        <section aria-label={t("packs.facultySwitcherAria")}>
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1.5">
            <button
              type="button"
              aria-pressed={selectedFaculty === "national"}
              onClick={() => setSelectedFaculty("national")}
              className={cx(
                "inline-flex min-h-touch-target shrink-0 items-center gap-2 rounded-pill border px-4 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                selectedFaculty === "national"
                  ? "border-accent-qcm bg-accent-qcm text-white shadow-glow-qcm"
                  : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
              )}
            >
              {t("packs.facultyNational")}
            </button>
            {faculties.map((fac) => {
              const active = selectedFaculty === fac.slug;
              const totalFacCount = fac.externatCount + fac.residanatCount;
              return (
                <button
                  key={fac.slug}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedFaculty(fac.slug)}
                  className={cx(
                    "inline-flex min-h-touch-target shrink-0 items-center gap-2 rounded-pill border px-3.5 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                    active
                      ? "border-accent-qcm bg-accent-qcm text-white shadow-glow-qcm"
                      : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                  )}
                >
                  <span>{fac.shortName}</span>
                  <span
                    className={cx(
                      "rounded-pill px-1.5 py-0.5 text-caption font-semibold tabular-nums",
                      active ? "bg-white/20 text-white" : "bg-surface-3 text-text-secondary"
                    )}
                  >
                    {totalFacCount.toLocaleString()}
                  </span>
                </button>
              );
            })}
          </div>
          {activeFacultyObj ? (
            <p className="mt-1.5 text-caption text-text-secondary">
              {t("packs.facultyScopeHint", { faculty: activeFacultyObj.shortName })}
            </p>
          ) : null}
        </section>
      ) : null}

      {/* DEDICATED FREE PACK: PACK ANNALES OFFICIELLES */}
      {freePacks.length > 0 ? (
        <section aria-labelledby="packs-free-heading">
          <div>
            <h2 id="packs-free-heading" className="font-display text-h3 font-semibold text-text-primary">
              {t("packs.freeSection")}
            </h2>
            <p className="mt-1 text-meta text-text-secondary">{t("packs.freeSectionSub")}</p>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-card-gap md:grid-cols-2">
            {freePacks.map((pack) => (
              <PackCard
                key={pack.packKey}
                pack={pack}
                selectedFacultySlug={activeFacultyObj?.slug ?? null}
                isUserMatch={false}
              />
            ))}
          </div>
        </section>
      ) : null}

      {/* EXTERNAT PACKS (YEARS 1–6) */}
      <section aria-labelledby="packs-externat-heading">
        <div>
          <h2 id="packs-externat-heading" className="font-display text-h3 font-semibold text-text-primary">
            {t("packs.externatSection")}
          </h2>
          <p className="mt-1 text-meta text-text-secondary">{t("packs.externatSectionSub")}</p>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3">
          {externatPacks.map((pack) => {
            const isMatch = activePackAccess
              ? activePackAccess.kind === "externat" && pack.yearNumber === activePackAccess.yearNumber
              : (userYearLabel !== null && userYearLabel === pack.yearLabel) ||
                (userYearNumber !== null && pack.yearNumber === userYearNumber);
            return (
              <PackCard
                key={pack.packKey}
                pack={pack}
                selectedFacultySlug={activeFacultyObj?.slug ?? null}
                isUserMatch={isMatch}
                matchBadgeLabel={t("packs.myYearBadge")}
                onResetToNational={() => setSelectedFaculty("national")}
              />
            );
          })}
        </div>
      </section>

      {/* RÉSIDANAT PACKS */}
      {residanatPacks.length > 0 ? (
        <section aria-labelledby="packs-residanat-heading">
          <div>
            <h2 id="packs-residanat-heading" className="font-display text-h3 font-semibold text-text-primary">
              {t("packs.residanatSection")}
            </h2>
            <p className="mt-1 text-meta text-text-secondary">{t("packs.residanatSectionSub")}</p>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3">
            {residanatPacks.map((pack) => {
              const isMatch = activePackAccess
                ? activePackAccess.kind === "residanat" &&
                  pack.facultyId !== null &&
                  pack.facultyId === activePackAccess.facultyId
                : (pack.facultyId !== null && pack.facultyId === userFacultyId) ||
                  (pack.packKey === "residanat-national" && userYearLabel === "Résidanat");
              return (
                <PackCard
                  key={pack.packKey}
                  pack={pack}
                  selectedFacultySlug={activeFacultyObj?.slug ?? null}
                  isUserMatch={isMatch}
                  matchBadgeLabel={
                    pack.facultyId !== null ? t("packs.myFacultyBadge") : t("packs.myYearBadge")
                  }
                />
              );
            })}
          </div>
        </section>
      ) : null}
        </>
      )}
    </div>
  );
}

function RecentSessions({ canFetch }: { canFetch: boolean }) {
  const { lang, t } = useLanguage();
  const { data, error, isLoading, refetch } = useApiResource<HistoryResponse>(
    canFetch ? "/sessions?page=1&limit=6" : null
  );

  const groups = useMemo(() => {
    const map = new Map<string, SessionHistoryEntry[]>();
    for (const session of data?.sessions ?? []) {
      const first = session.units[0];
      const key = first ? `${first.facultyName} · ${first.yearLabel}` : t("history.others");
      const list = map.get(key) ?? [];
      list.push(session);
      map.set(key, list);
    }
    return [...map.entries()]
      .slice(0, 2)
      .map(([label, list]) => [label, list.slice(0, 3)] as const);
  }, [data, t]);

  const isEmpty = !isLoading && !error && (data?.sessions.length ?? 0) === 0;

  return (
    <section aria-label={t("qcm.recentTitle")} className="mt-section-gap">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-display text-h3 font-semibold text-text-primary">{t("qcm.recentTitle")}</h2>
          <p className="mt-1 text-meta text-text-secondary">{t("qcm.recentSub")}</p>
        </div>
        {!isLoading && !error && !isEmpty ? (
          <Link
            href="/historique"
            className="inline-flex min-h-touch-target items-center text-meta font-medium text-accent-soft transition hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("qcm.viewAll")}
          </Link>
        ) : null}
      </div>

      {isLoading && !data ? (
        <div className="mt-4 flex flex-col gap-3" aria-busy="true">
          {[0, 1].map((i) => (
            <LoadingSkeleton key={i} className="h-24 w-full rounded-card" />
          ))}
        </div>
      ) : null}

      {error ? <ErrorState className="mt-4" message={error} onRetry={refetch} /> : null}

      {isEmpty ? (
        <Card className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-meta text-text-secondary">{t("qcm.emptyOpenPackHint")}</p>
          <div className="flex flex-wrap gap-2">
            <ButtonLink href="#packs-catalog" variant="primary">
              {t("qcm.openPackCta")}
            </ButtonLink>
            <ButtonLink href="/qcm/packs/annales-national" variant="outline">
              {t("rb.tryFreeAnnalesCta")}
            </ButtonLink>
          </div>
        </Card>
      ) : null}

      {groups.map(([groupLabel, groupSessions]) => (
        <section key={groupLabel} aria-label={groupLabel} className="mt-4">
          <h3 className="font-display text-body font-semibold text-text-primary">{groupLabel}</h3>
          <ul className="mt-2 flex flex-col gap-3">
            {groupSessions.map((session) => {
              const completed = session.completedAt !== null;
              return (
                <Card as="li" key={session.id}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body font-semibold text-text-primary">{session.name}</p>
                      <p className="mt-0.5 text-meta text-text-tertiary">
                        {session.mode === "exam" ? t("builder.nameExam") : t("builder.namePractice")} ·{" "}
                        {formatDate(session.startedAt, lang)}
                      </p>
                      <p className="mt-1 text-meta text-text-secondary">
                        {t("history.answered", { a: session.stats.answered, t: session.stats.total })}
                        {" · "}
                        {t("history.accuracy", { v: accuracy(session.stats.answered, session.stats.correct) })}
                        {completed && session.score !== null ? ` · ${t("history.score", { v: Math.round(session.score) })}` : null}
                        {completed ? ` · ${t("history.done")}` : ` · ${t("dashboard.inProgress")}`}
                      </p>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-pill bg-surface-3" aria-hidden>
                        <div
                          className="h-full rounded-pill bg-accent-qcm"
                          style={{
                            width: `${session.stats.total === 0 ? 0 : Math.round((session.stats.answered / session.stats.total) * 100)}%`,
                          }}
                        />
                      </div>
                    </div>
                    <ButtonLink
                      href={completed ? `/sessions/${session.id}/results` : `/sessions/${session.id}`}
                      variant="outline"
                    >
                      {completed ? t("history.review") : t("history.continue")}
                    </ButtonLink>
                  </div>
                </Card>
              );
            })}
          </ul>
        </section>
      ))}
    </section>
  );
}

export default function QcmPage() {
  const { logout } = useAuth();
  const router = useRouter();
  const { user, isHydrated } = useRequireAuth();
  const { t } = useLanguage();

  function handleLogout() {
    logout();
    router.push("/login");
  }

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      kicker={t("qcm.kicker")}
      title={t("qcm.title")}
      titleSize="hero"
      description={t("qcm.subtitle")}
    >
      <PacksCatalog
        canFetch={isHydrated && !!user}
        userFacultyId={user?.facultyId ?? null}
        userYearId={user?.yearId ?? null}
      />

      <RecentSessions canFetch={isHydrated && !!user} />

      <p className="mt-section-gap text-center text-meta text-text-tertiary">{t("qcm.footnote")}</p>
    </PageShell>
  );
}
