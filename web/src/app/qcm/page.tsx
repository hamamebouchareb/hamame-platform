"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type I18nKey, type UiLanguage } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { PageShell, ButtonLink, Card, ErrorState, Icon, LoadingSkeleton, ProgressBar } from "@/components";
import { cx } from "@/lib/cx";
import type { Entitlements, PacksCatalogResponse, PackSummary, SessionHistoryEntry } from "@/lib/types";

interface HistoryResponse {
  sessions: SessionHistoryEntry[];
  pagination: { page: number; limit: number; total: number };
}

const EXTERNAT_TITLE_KEYS: Record<number, I18nKey> = {
  1: "packs.externatYear1",
  2: "packs.externatYear2",
  3: "packs.externatYear3",
  4: "packs.externatYear4",
  5: "packs.externatYear5",
  6: "packs.externatYear6",
};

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

function ReadyPacksStrip({
  canFetch,
  isStaff,
}: {
  canFetch: boolean;
  isStaff: boolean;
}) {
  const { lang, t } = useLanguage();
  const packsRes = useApiResource<PacksCatalogResponse>(canFetch ? "/packs" : null);
  const entitlementsRes = useApiResource<Entitlements>(
    canFetch ? "/subscriptions/me/entitlements" : null
  );
  const activePackAccess = entitlementsRes.data?.premium?.packAccess ?? null;

  const readyPacks = useMemo(() => {
    const all = (packsRes.data?.packs ?? []).filter((p) => p.accessMode !== "hidden");
    const unlocked: PackSummary[] = [];
    const freeAnnales: PackSummary[] = [];

    for (const pack of all) {
      const isFree =
        pack.isFree ||
        pack.access === "free" ||
        pack.accessMode === "free" ||
        (pack.pricing?.startingPriceDzd ?? null) === 0;
      const isOwned =
        !isFree &&
        (pack.access === "unlocked" ||
          (activePackAccess !== null && activePackAccess.packKey === pack.packKey) ||
          isStaff);
      if (isOwned) {
        unlocked.push(pack);
      } else if (isFree && pack.kind === "annales") {
        freeAnnales.push(pack);
      }
    }

    // Show unlocked packs first, then Free Annales (deduplicated, capped cleanly for staff)
    const combined = [...unlocked.slice(0, 4), ...freeAnnales.slice(0, 2)];
    return combined;
  }, [packsRes.data, activePackAccess, isStaff]);

  function packTitle(pack: PackSummary): string {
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

  return (
    <section aria-label={t("qcm.readyPacksTitle")} className="mt-section-gap">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-h3 font-semibold text-text-primary">
          {t("qcm.readyPacksTitle")}
        </h2>
        <Link
          href="/offres"
          className="text-meta font-semibold text-accent-soft transition hover:underline"
        >
          {t("qcm.allPacksLink")}
        </Link>
      </div>

      {packsRes.isLoading && !packsRes.data ? (
        <div className="grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <LoadingSkeleton key={i} className="h-32 w-full rounded-card" />
          ))}
        </div>
      ) : packsRes.error ? (
        <ErrorState message={packsRes.error} onRetry={packsRes.refetch} />
      ) : (
        <div className="grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3">
          {readyPacks.length === 0 ? (
            <Link
              href="/qcm/packs/annales-national"
              className="group flex flex-col justify-between gap-2 rounded-card border border-emerald-500/40 bg-emerald-500/[0.04] p-4 shadow-card transition hover:border-emerald-500/70"
            >
              <div>
                <span className="inline-flex rounded-pill border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                  {t("dashboard.packFree")}
                </span>
                <p className="mt-2 font-display text-body font-bold text-text-primary group-hover:text-accent-primary">
                  {t("packs.annalesNational")}
                </p>
              </div>
              <span className="text-meta font-semibold text-emerald-700 dark:text-emerald-300">
                {t("dashboard.packOpen")}
              </span>
            </Link>
          ) : (
            readyPacks.map((pack) => {
              const isFree =
                pack.isFree ||
                pack.access === "free" ||
                pack.accessMode === "free" ||
                (pack.pricing?.startingPriceDzd ?? null) === 0;
              const facultyQuery =
                pack.kind === "externat" && activePackAccess?.facultySlug
                  ? `?faculty=${encodeURIComponent(activePackAccess.facultySlug)}`
                  : "";
              const href = `/qcm/packs/${encodeURIComponent(pack.packKey)}${facultyQuery}`;
              const pct =
                pack.totalQuestions > 0
                  ? Math.min(100, Math.round((pack.progress.resolved / pack.totalQuestions) * 100))
                  : 0;
              return (
                <Link
                  key={pack.packKey}
                  href={href}
                  className={cx(
                    "group flex flex-col justify-between gap-3 rounded-card border bg-surface-1 p-4 shadow-card transition hover:border-border-strong",
                    isFree
                      ? "border-emerald-500/40 bg-emerald-500/[0.03]"
                      : "border-success/45 bg-success/[0.03]"
                  )}
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={cx(
                          "inline-flex rounded-pill border px-2.5 py-0.5 text-[11px] font-bold",
                          isFree
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                            : "border-success/40 bg-success/15 text-success"
                        )}
                      >
                        {isFree ? t("dashboard.packFree") : t("dashboard.packActive")}
                      </span>
                      <span className="text-caption tabular-nums text-text-tertiary">
                        {pack.totalQuestions.toLocaleString(localeFor(lang))} QCM
                      </span>
                    </div>
                    <p className="font-display text-body font-bold text-text-primary group-hover:text-accent-primary">
                      {packTitle(pack)}
                    </p>
                    {pack.progress.resolved > 0 ? (
                      <ProgressBar value={pct} label={packTitle(pack)} tone={isFree ? "primary" : "success"} />
                    ) : null}
                  </div>
                  <span className="text-meta font-semibold text-accent-soft group-hover:underline">
                    {isFree ? t("dashboard.packOpen") : t("dashboard.packLaunchQcm")}
                  </span>
                </Link>
              );
            })
          )}

          {/* Compact "+ Tous les packs & offres →" card */}
          <Link
            href="/offres"
            className="group flex flex-col items-start justify-between gap-2 rounded-card border border-dashed border-border-strong bg-surface-2/40 p-4 transition hover:border-accent-primary/50 hover:bg-surface-2"
          >
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-control bg-accent-primary/12 text-accent-soft">
              <Icon name="offers" size={18} />
            </span>
            <div>
              <p className="font-display text-body font-bold text-text-primary group-hover:text-accent-primary">
                {t("qcm.exploreOffersCardTitle")}
              </p>
              <p className="mt-0.5 text-caption text-text-secondary">
                {t("qcm.exploreOffersCardDesc")}
              </p>
            </div>
            <span className="text-meta font-semibold text-accent-soft group-hover:underline">
              {t("qcm.allPacksLink")}
            </span>
          </Link>
        </div>
      )}
    </section>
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
            <ButtonLink href="/qcm/builder" variant="primary">
              {t("qcm.launcherExternatCta")}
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
  const canFetch = isHydrated && !!user;
  const isStaff = Boolean(user?.roles.some((role) => role === "admin" || role === "super_admin"));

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
      {/* 1. Ready-to-study personal packs + link to /offres */}
      <ReadyPacksStrip canFetch={canFetch} isStaff={isStaff} />

      {/* 2. Fast 2-tap Externat / Résidanat Session Launchers */}
      <section aria-label={t("qcm.launchersTitle")} className="mt-section-gap">
        <h2 className="mb-3 font-display text-h3 font-semibold text-text-primary">
          {t("qcm.launchersTitle")}
        </h2>
        <div className="grid grid-cols-1 gap-card-gap md:grid-cols-2">
          <Card className="flex flex-col justify-between gap-4 border-accent-qcm/40 bg-gradient-to-br from-accent-qcm/[0.06] to-surface-1">
            <div>
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-control bg-accent-qcm/15 text-accent-qcm">
                <Icon name="qcm" size={20} />
              </span>
              <h3 className="mt-3 font-display text-h3 font-bold text-text-primary">
                {t("qcm.launcherExternatTitle")}
              </h3>
              <p className="mt-1 text-meta text-text-secondary">
                {t("qcm.launcherExternatDesc")}
              </p>
            </div>
            <div>
              <ButtonLink href="/qcm/builder" variant="primary" size="sm">
                {t("qcm.launcherExternatCta")} →
              </ButtonLink>
            </div>
          </Card>

          <Card className="flex flex-col justify-between gap-4 border-accent-secondary/40 bg-gradient-to-br from-accent-secondary/[0.06] to-surface-1">
            <div>
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-control bg-accent-secondary/15 text-accent-secondary">
                <Icon name="trophy" size={20} />
              </span>
              <h3 className="mt-3 font-display text-h3 font-bold text-text-primary">
                {t("qcm.launcherResidanatTitle")}
              </h3>
              <p className="mt-1 text-meta text-text-secondary">
                {t("qcm.launcherResidanatDesc")}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <ButtonLink href="/qcm/packs/residanat-national" variant="primary" size="sm">
                {t("qcm.launcherResidanatCta")} →
              </ButtonLink>
              <ButtonLink href="/qcm/packs/annales-national" variant="outline" size="sm">
                {t("packs.annalesNational")}
              </ButtonLink>
            </div>
          </Card>
        </div>
      </section>

      {/* 3. Recent Sessions */}
      <RecentSessions canFetch={canFetch} />

      <p className="mt-section-gap text-center text-meta text-text-tertiary">{t("qcm.footnote")}</p>
    </PageShell>
  );
}
