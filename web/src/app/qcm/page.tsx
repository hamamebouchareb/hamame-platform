"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type I18nKey, type UiLanguage } from "@/lib/i18n";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { PageShell, ButtonLink, Card, ErrorState, LoadingSkeleton, Icon } from "@/components";
import { accentText, accentVar, type AccentTone } from "@/components/FeatureCard";
import { cx } from "@/lib/cx";
import type { IconName } from "@/components/Icon";
import type { PackSummary, SessionHistoryEntry, Year } from "@/lib/types";

interface HistoryResponse {
  sessions: SessionHistoryEntry[];
  pagination: { page: number; limit: number; total: number };
}

type QcmTopView = "packs" | "custom";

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

interface DecisionCardProps {
  href: string;
  title: string;
  description: string;
  points: string[];
  cta: string;
  tone: AccentTone;
  icon: IconName;
}

function DecisionCard({ href, title, description, points, cta, tone, icon }: DecisionCardProps) {
  const { t } = useLanguage();
  return (
    <Link
      href={href}
      className="group flex flex-col gap-4 rounded-card-lg border border-border bg-surface-1 p-card-padding shadow-card transition hover:border-border-strong hover:bg-surface-2 hover:shadow-glow-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2"
      style={{ borderTop: `3px solid ${accentVar(tone)}` }}
    >
      <div className="flex items-start justify-between gap-3">
        <span
          className="inline-flex h-11 w-11 items-center justify-center rounded-control text-on-accent"
          style={{ background: accentVar(tone) }}
          aria-hidden
        >
          <Icon name={icon} size={22} />
        </span>
        <span className={cxBadge(tone)}>{t("qcm.freeBadge")}</span>
      </div>
      <h2 className={cxFont(tone)}>{title}</h2>
      <p className="text-body text-text-secondary">{description}</p>
      <ul className="flex flex-col gap-1.5">
        {points.map((point) => (
          <li key={point} className="flex items-center gap-2 text-meta text-text-secondary">
            <span className="h-1.5 w-1.5 shrink-0 rounded-pill bg-current opacity-60" aria-hidden />
            {point}
          </li>
        ))}
      </ul>
      <span className={cxCta(tone)}>
        {cta}
        <span aria-hidden className="transition-transform group-hover:translate-x-1">
          →
        </span>
      </span>
    </Link>
  );
}

function cxFont(tone: AccentTone): string {
  return cx(`font-display text-h3 font-semibold ${accentText(tone)}`);
}

function cxBadge(tone: AccentTone): string {
  return cx(
    "shrink-0 rounded-pill border px-2.5 py-0.5 text-caption font-medium",
    tone === "secondary"
      ? "border-accent-secondary/40 bg-accent-secondary/15 text-accent-soft"
      : "border-accent-qcm/40 bg-accent-qcm/15 text-accent-soft"
  );
}

function cxCta(tone: AccentTone): string {
  const base =
    "inline-flex min-h-touch-target w-fit items-center justify-center gap-2 rounded-control px-5 text-body font-semibold text-on-accent transition group-hover:brightness-110 active:scale-[0.98]";
  return cx(
    base,
    tone === "secondary" ? "bg-accent-secondary shadow-glow-secondary" : "bg-accent-qcm shadow-glow-qcm"
  );
}

function PackCard({
  pack,
  isUserMatch,
  matchBadgeLabel,
}: {
  pack: PackSummary;
  isUserMatch: boolean;
  matchBadgeLabel?: string;
}) {
  const { t } = useLanguage();
  const tone: AccentTone = pack.kind === "residanat" ? "secondary" : "qcm";
  const title =
    pack.kind === "externat" && pack.yearNumber && EXTERNAT_TITLE_KEYS[pack.yearNumber]
      ? t(EXTERNAT_TITLE_KEYS[pack.yearNumber])
      : pack.packKey === "residanat-national"
        ? t("packs.residanatNational")
        : t("packs.residanatFaculty", {
            faculty: pack.shortFacultyName ?? pack.facultyName ?? "",
          });

  const pct =
    pack.totalQuestions > 0
      ? Math.min(100, Math.round((pack.progress.resolved / pack.totalQuestions) * 100))
      : 0;
  const hasStarted = pack.progress.resolved > 0;

  return (
    <Link
      href={`/qcm/packs/${pack.packKey}`}
      className={cx(
        "group flex min-w-0 flex-col justify-between gap-4 rounded-card-lg border bg-surface-1 p-card-padding shadow-card transition hover:border-border-strong hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring active:bg-surface-2",
        isUserMatch ? "border-accent-qcm/60" : "border-border"
      )}
      style={{ borderTop: `3px solid ${accentVar(tone)}` }}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="rounded-pill bg-surface-2 px-2.5 py-0.5 text-caption font-semibold tabular-nums text-text-primary">
            {t("packs.totalQcm", { count: pack.totalQuestions.toLocaleString() })}
          </span>
          {isUserMatch && matchBadgeLabel ? (
            <span className={cxBadge(tone)}>{matchBadgeLabel}</span>
          ) : pack.packKey === "residanat-national" ? (
            <span className={cxBadge("secondary")}>{t("packs.residanatNationalBadge")}</span>
          ) : null}
        </div>

        <h3 className="mt-3 truncate font-display text-h3 font-semibold text-text-primary">
          {title}
        </h3>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-meta text-text-secondary">
          <span>
            {t(pack.kind === "residanat" ? "packs.specialtiesCount" : "packs.modulesCount", {
              count: pack.moduleCount,
            })}
          </span>
          {pack.minExamYear && pack.maxExamYear ? (
            <>
              <span aria-hidden>·</span>
              <span className="tabular-nums">
                {pack.minExamYear === pack.maxExamYear
                  ? t("packs.yearsSingle", { year: pack.minExamYear })
                  : t("packs.yearsRange", { min: pack.minExamYear, max: pack.maxExamYear })}
              </span>
            </>
          ) : null}
        </div>
      </div>

      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-text-secondary tabular-nums">
          <span>
            {t("packs.progressSolved", {
              resolved: pack.progress.resolved.toLocaleString(),
              total: pack.totalQuestions.toLocaleString(),
            })}
          </span>
          <span>
            {pack.progress.accuracy !== null
              ? t("packs.progressAccuracy", { pct: pack.progress.accuracy })
              : hasStarted
                ? t("packs.progressNoAccuracy")
                : `${pct} %`}
          </span>
        </div>
        <div className="mt-1.5 h-2 overflow-hidden rounded-pill bg-surface-3" aria-hidden>
          <div
            className={cx(
              "h-full rounded-pill transition-all duration-300",
              tone === "secondary" ? "bg-accent-secondary" : "bg-accent-qcm"
            )}
            style={{ width: `${pct}%` }}
          />
        </div>

        <div className="mt-3.5 flex items-center justify-between gap-2">
          <span className="text-caption text-text-tertiary tabular-nums">
            QCS {pack.byType.QCS.toLocaleString()} · QCM {pack.byType.QCM.toLocaleString()}
            {pack.byType.QROC > 0 ? ` · QROC ${pack.byType.QROC.toLocaleString()}` : ""}
          </span>
          <span
            className={cx(
              "inline-flex min-h-touch-target shrink-0 items-center gap-1.5 rounded-pill px-4 text-meta font-semibold text-on-accent transition group-hover:brightness-110",
              tone === "secondary" ? "bg-accent-secondary" : "bg-accent-qcm"
            )}
          >
            {hasStarted ? t("packs.continuePack") : t("packs.openPack")}
            <span aria-hidden className="transition-transform group-hover:translate-x-0.5">
              →
            </span>
          </span>
        </div>
      </div>
    </Link>
  );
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
  const packsRes = useApiResource<{ packs: PackSummary[] }>(canFetch ? "/packs" : null);
  const profileYears = useApiResource<{ years: Year[] }>(
    canFetch && userFacultyId && userYearId ? `/faculties/${userFacultyId}/years` : null
  );

  const userYearLabel = useMemo(() => {
    if (!userYearId || !profileYears.data?.years) return null;
    return profileYears.data.years.find((y) => y.id === userYearId)?.label ?? null;
  }, [userYearId, profileYears.data]);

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

  return (
    <div className="mt-section-gap flex flex-col gap-section-gap">
      <section aria-labelledby="packs-externat-heading">
        <div>
          <h2 id="packs-externat-heading" className="font-display text-h3 font-semibold text-text-primary">
            {t("packs.externatSection")}
          </h2>
          <p className="mt-1 text-meta text-text-secondary">{t("packs.externatSectionSub")}</p>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-2 lg:grid-cols-3">
          {externatPacks.map((pack) => {
            const isMatch = userYearLabel !== null && userYearLabel === pack.yearLabel;
            return (
              <PackCard
                key={pack.packKey}
                pack={pack}
                isUserMatch={isMatch}
                matchBadgeLabel={t("packs.myYearBadge")}
              />
            );
          })}
        </div>
      </section>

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
              const isMatch =
                (pack.facultyId !== null && pack.facultyId === userFacultyId) ||
                (pack.packKey === "residanat-national" && userYearLabel === "Résidanat");
              return (
                <PackCard
                  key={pack.packKey}
                  pack={pack}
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
        <Card className="mt-4">
          <ButtonLink href="/qcm/builder?mode=practice">{t("qcm.practiceCta")}</ButtonLink>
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
  const [view, setView] = useState<QcmTopView>("packs");

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("view") === "custom") {
      setView("custom");
    }
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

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
      {/* Top 2-pill switcher: Packs | Session personnalisée */}
      <div
        role="tablist"
        aria-label={t("qcm.viewAria")}
        className="mt-section-gap grid max-w-md grid-cols-2 gap-1 rounded-pill border border-border bg-surface-2 p-1"
      >
        {(["packs", "custom"] as const).map((tabKey) => {
          const active = view === tabKey;
          return (
            <button
              key={tabKey}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setView(tabKey)}
              className={cx(
                "min-h-touch-target truncate rounded-pill px-4 text-body font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                active
                  ? "bg-accent-qcm text-white shadow-glow-qcm"
                  : "text-text-secondary hover:text-text-primary"
              )}
            >
              {t(tabKey === "packs" ? "qcm.tabPacks" : "qcm.tabCustom")}
            </button>
          );
        })}
      </div>

      {view === "packs" ? (
        <PacksCatalog
          canFetch={isHydrated && !!user}
          userFacultyId={user?.facultyId ?? null}
          userYearId={user?.yearId ?? null}
        />
      ) : (
        <section aria-label={t("qcm.modeAria")} className="mt-section-gap grid grid-cols-1 gap-card-gap md:grid-cols-2">
          <DecisionCard
            href="/qcm/builder?mode=practice"
            title={t("qcm.practiceTitle")}
            description={t("qcm.practiceDesc")}
            points={[t("qcm.practiceP1"), t("qcm.practiceP2"), t("qcm.practiceP3")]}
            cta={t("qcm.practiceCta")}
            tone="qcm"
            icon="qcm"
          />
          <DecisionCard
            href="/qcm/builder?mode=exam"
            title={t("builder.nameExam")}
            description={t("qcm.examDesc")}
            points={[t("qcm.examP1"), t("qcm.examP2"), t("qcm.examP3")]}
            cta={t("qcm.examCta")}
            tone="secondary"
            icon="simulations"
          />
        </section>
      )}

      <RecentSessions canFetch={isHydrated && !!user} />

      <p className="mt-section-gap text-center text-meta text-text-tertiary">{t("qcm.footnote")}</p>
    </PageShell>
  );
}
