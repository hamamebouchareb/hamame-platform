"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import { Button, Card, ErrorState, LoadingSkeleton, PageShell, useToast } from "@/components";
import { Select } from "@/components/Field";
import { SimulationLeaderboardModal } from "@/components/SimulationLeaderboardModal";
import { SimulationAiDebriefModal } from "@/components/SimulationAiDebriefPanel";
import { SimulationModulePicker } from "@/components/SimulationModulePicker";
import type { CurriculumModule, Faculty, Year } from "@/lib/types";

type SimulationStatus = "scheduled" | "live" | "completed" | "cancelled";
type TrackKind = "externat" | "residanat";
type ScopeKind = "annales" | "all";

interface SimulationConfig {
  accessMode: "public_free" | "pack_required";
  scope: "all" | "annales";
  moduleIds: string[];
}

interface SimulationItem {
  id: string;
  title: string;
  description: string | null;
  config?: SimulationConfig;
  faculty: { id: string; name: string };
  year: { id: string; label: string } | null;
  scheduledAt: string;
  endsAt: string;
  durationMinutes: number;
  questionCount: number;
  status: SimulationStatus;
  registeredCount: number;
  registered: boolean;
  mySession?: {
    id: string;
    completedAt: string | null;
    score: number | null;
  } | null;
}

const EXTERNAT_PRESETS = [
  { id: "emd_fast", labelKey: "sims.preset.emdFast" as const, questions: 30, minutes: 45 },
  { id: "emd_std", labelKey: "sims.preset.emdStd" as const, questions: 50, minutes: 60 },
  { id: "emd_full", labelKey: "sims.preset.emdFull" as const, questions: 80, minutes: 90 },
];

const RESIDANAT_PRESETS = [
  { id: "res_1", labelKey: "sims.preset.resOne" as const, questions: 50, minutes: 80 },
  { id: "res_long", labelKey: "sims.preset.resLong" as const, questions: 100, minutes: 160 },
  { id: "res_official", labelKey: "sims.preset.resOfficial" as const, questions: 150, minutes: 240 },
];

function shortFacultyLabel(name: string): string {
  return name.replace(/^Facult[ée] de M[ée]decine\s*(—\s*|d'|de\s+)/i, "").trim() || name;
}

function formatWhen(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleString(localeFor(lang), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (days > 0) return `${days}j ${pad(hours)}h ${pad(mins)}m`;
  return `${pad(hours)}h ${pad(mins)}m ${pad(secs)}s`;
}

function formatPace(durationMinutes: number, questionCount: number): string {
  if (questionCount <= 0) return "—";
  const secPerQ = Math.round((durationMinutes * 60) / questionCount);
  const mins = Math.floor(secPerQ / 60);
  const secs = secPerQ % 60;
  if (mins === 0) return `~${secs}s / QCM`;
  return `~${mins} min ${String(secs).padStart(2, "0")}s / QCM`;
}

function deriveEffectiveStatus(sim: SimulationItem, nowMs: number): SimulationStatus {
  if (sim.status === "cancelled") return "cancelled";
  const startMs = new Date(sim.scheduledAt).getTime();
  const endMs = new Date(sim.endsAt).getTime();
  if (nowMs < startMs) return "scheduled";
  if (nowMs > endMs) return "completed";
  return "live";
}

function toIcsUtc(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function downloadSimulationIcs(sim: SimulationItem) {
  const escapeIcs = (s: string) => s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Hamame//Simulations//FR",
    "BEGIN:VEVENT",
    `UID:hamame-sim-${sim.id}@hamame.dz`,
    `DTSTAMP:${toIcsUtc(new Date().toISOString())}`,
    `DTSTART:${toIcsUtc(sim.scheduledAt)}`,
    `DTEND:${toIcsUtc(sim.endsAt)}`,
    `SUMMARY:${escapeIcs(sim.title)}`,
    `DESCRIPTION:${escapeIcs(sim.description ?? `${sim.faculty.name} — ${sim.questionCount} QCM (${sim.durationMinutes} min)`)}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT15M",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeIcs(sim.title)}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  const blob = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${sim.title.toLowerCase().replace(/[^a-z0-9]+/gi, "-").slice(0, 48) || "simulation"}.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function SimulationCard({
  sim,
  effectiveStatus,
  nowMs,
  busyId,
  actionError,
  onRegister,
  onUnregister,
  onStart,
  onOpenLeaderboard,
  onOpenDebrief,
}: {
  sim: SimulationItem;
  effectiveStatus: SimulationStatus;
  nowMs: number;
  busyId: string | null;
  actionError: { id: string; code?: string; message: string } | null;
  onRegister: (id: string) => void;
  onUnregister: (id: string) => void;
  onStart: (id: string) => void;
  onOpenLeaderboard: (sim: SimulationItem) => void;
  onOpenDebrief: (sessionId: string, title: string) => void;
}) {
  const { lang, t } = useLanguage();
  const busy = busyId === sim.id;
  const startMs = new Date(sim.scheduledAt).getTime();
  const endMs = new Date(sim.endsAt).getTime();
  const mySession = sim.mySession ?? null;
  const isPackRequired = sim.config?.accessMode === "pack_required";
  const moduleCount = sim.config?.moduleIds?.length ?? 0;

  const scoreOutOf20 =
    mySession?.completedAt && typeof mySession.score === "number"
      ? (mySession.score * 0.2).toFixed(2)
      : null;

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-display text-h3 font-semibold text-text-primary">{sim.title}</h3>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {effectiveStatus === "live" ? (
              <span className="rounded-pill border border-danger/50 bg-danger/10 px-2.5 py-0.5 text-caption font-semibold text-danger">
                {t("sims.live")}
              </span>
            ) : effectiveStatus === "cancelled" ? (
              <span className="rounded-pill border border-border bg-surface-3 px-2.5 py-0.5 text-caption font-medium text-text-tertiary">
                {t("sims.cancelled")}
              </span>
            ) : effectiveStatus === "completed" ? (
              <span className="rounded-pill border border-border bg-surface-3 px-2.5 py-0.5 text-caption font-medium text-text-tertiary">
                {t("sims.completed")}
              </span>
            ) : sim.registered ? (
              <span className="rounded-pill border border-accent-qcm/50 bg-accent-qcm/10 px-2.5 py-0.5 text-caption font-medium text-accent-soft">
                {t("sims.registered")}
              </span>
            ) : null}

            <span
              className={cx(
                "rounded-pill border px-2.5 py-0.5 text-caption font-semibold",
                isPackRequired
                  ? "border-accent-secondary/50 bg-accent-secondary/15 text-accent-soft"
                  : "border-success/40 bg-success/10 text-success"
              )}
            >
              {isPackRequired ? t("sims.accessPack") : t("sims.accessFree")}
            </span>

            {moduleCount > 0 ? (
              <span className="rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-secondary">
                {t("sims.moduleCountBadge", { count: moduleCount })}
              </span>
            ) : null}

            {scoreOutOf20 !== null ? (
              <span className="rounded-pill border border-warning/50 bg-warning/10 px-2.5 py-0.5 text-caption font-semibold tabular-nums text-warning">
                ★ {scoreOutOf20}/20
              </span>
            ) : null}
          </div>
        </div>

        {/* Live 1-second countdown */}
        {effectiveStatus === "scheduled" && startMs > nowMs ? (
          <span className="rounded-pill border border-accent-primary/40 bg-accent-primary/10 px-3 py-1 text-caption font-semibold tabular-nums text-accent-soft">
            {t("sims.countdownStartsIn", { time: formatCountdown(startMs - nowMs) })}
          </span>
        ) : effectiveStatus === "live" && endMs > nowMs ? (
          <span className="rounded-pill border border-danger/40 bg-danger/10 px-3 py-1 text-caption font-semibold tabular-nums text-danger">
            {t("sims.countdownRemaining", {
              mins: Math.max(1, Math.ceil((endMs - nowMs) / 60_000)),
            })}
          </span>
        ) : null}
      </div>

      {sim.description ? (
        <p className="mt-2 text-body text-text-secondary">{sim.description}</p>
      ) : null}

      <p className="mt-2 text-meta text-text-secondary">
        {sim.faculty.name}
        {sim.year ? ` · ${sim.year.label}` : null}
      </p>
      <p className="mt-0.5 text-meta tabular-nums text-text-secondary">
        {t("sims.meta", { q: sim.questionCount, d: sim.durationMinutes })}
        {" · "}
        {t(sim.registeredCount === 1 ? "sims.seatsOne" : "sims.seatsMany", {
          count: sim.registeredCount,
        })}
      </p>
      <p className="mt-0.5 text-meta tabular-nums text-text-tertiary">
        {t("sims.startsAt", { date: formatWhen(sim.scheduledAt, lang) })}
        {" · "}
        {t("sims.endsAt", { date: formatWhen(sim.endsAt, lang) })}
      </p>

      {/* Actions */}
      <div className="mt-3 flex flex-wrap gap-2">
        {effectiveStatus === "live" ? (
          mySession && !mySession.completedAt ? (
            <Link
              href={`/sessions/${mySession.id}`}
              className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-primary px-4 text-sm font-semibold text-on-accent transition hover:brightness-110"
            >
              {t("sims.resumeExam")}
            </Link>
          ) : mySession && mySession.completedAt ? (
            <>
              <Button type="button" variant="outline" onClick={() => onOpenLeaderboard(sim)}>
                {t("sims.viewLeaderboard")}
              </Button>
              <Button
                type="button"
                accent="revision"
                onClick={() => onOpenDebrief(mySession.id, sim.title)}
              >
                {t("sims.aiDebriefBtn")}
              </Button>
              <Link
                href={`/sessions/${mySession.id}/results`}
                className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border bg-surface-2 px-4 text-sm font-medium text-text-primary transition hover:bg-surface-3"
              >
                {t("sims.reviewAnswers")}
              </Link>
            </>
          ) : (
            <Button
              accent="qcm"
              onClick={() => onStart(sim.id)}
              disabled={busy}
              className="flex-1 sm:flex-none"
            >
              {t("sims.joinNow")}
            </Button>
          )
        ) : null}

        {effectiveStatus === "scheduled" ? (
          <>
            {sim.registered ? (
              <Button
                variant="outline"
                onClick={() => onUnregister(sim.id)}
                disabled={busy}
              >
                {t("sims.unregister")}
              </Button>
            ) : (
              <Button
                onClick={() => onRegister(sim.id)}
                disabled={busy}
                className="flex-1 sm:flex-none"
              >
                {t("sims.register")}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => downloadSimulationIcs(sim)}
            >
              {t("sims.addToCalendar")}
            </Button>
          </>
        ) : null}

        {effectiveStatus === "completed" ? (
          <>
            <Button type="button" variant="outline" onClick={() => onOpenLeaderboard(sim)}>
              {t("sims.viewLeaderboard")}
            </Button>
            {mySession?.completedAt ? (
              <>
                <Button
                  type="button"
                  accent="revision"
                  onClick={() => onOpenDebrief(mySession.id, sim.title)}
                >
                  {t("sims.aiDebriefFullBtn")}
                </Button>
                <Link
                  href={`/sessions/${mySession.id}/results`}
                  className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border bg-surface-2 px-4 text-sm font-medium text-text-primary transition hover:bg-surface-3"
                >
                  {t("sims.reviewAnswers")}
                </Link>
              </>
            ) : null}
          </>
        ) : null}
      </div>

      {actionError?.id === sim.id ? (
        <div className="mt-2">
          <ErrorState message={actionError.message} />
          {actionError.code === "SIMULATION_PACK_REQUIRED" ? (
            <Link
              href="/offres"
              className="mt-2 inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-secondary px-4 text-sm font-semibold text-on-accent transition hover:brightness-110"
            >
              {t("sims.unlockPackCta")}
            </Link>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

export default function SimulationsPage() {
  const router = useRouter();
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const toast = useToast();
  const canFetch = isHydrated && !!user;

  // 1-second live clock for ticking countdowns & automatic Upcoming -> Live transitions
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Scheduled simulations
  const simsRes = useApiResource<{ simulations: SimulationItem[] }>(canFetch ? "/simulations" : null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ id: string; code?: string; message: string } | null>(null);

  // Modals
  const [leaderboardSim, setLeaderboardSim] = useState<{ id: string; title: string } | null>(null);
  const [debriefModal, setDebriefModal] = useState<{ sessionId: string; title: string } | null>(null);

  // On-demand Simulator Builder state
  const { data: facultiesData } = useApiResource<{ faculties: Faculty[] }>(
    canFetch ? "/faculties" : null
  );
  const allFaculties = useMemo(() => facultiesData?.faculties ?? [], [facultiesData]);
  const cityFaculties = useMemo(
    () => allFaculties.filter((f) => f.slug.startsWith("fac-")),
    [allFaculties]
  );
  const medicineFaculty = useMemo(
    () => allFaculties.find((f) => f.slug === "medicine") ?? null,
    [allFaculties]
  );

  // Auto-select Externat if user has a 1ère-6ème yearId, else Résidanat.
  const [track, setTrack] = useState<TrackKind>("residanat");
  const [trackInitialized, setTrackInitialized] = useState(false);
  const [selectedFacultyId, setSelectedFacultyId] = useState<string>("");
  const [selectedYearId, setSelectedYearId] = useState<string>("");
  const [selectedModuleIds, setSelectedModuleIds] = useState<string[]>([]);
  const [scope, setScope] = useState<ScopeKind>("annales");
  const [adaptiveMode, setAdaptiveMode] = useState<boolean>(false);
  const [questionCount, setQuestionCount] = useState<number>(50);
  const [durationMinutes, setDurationMinutes] = useState<number>(80);
  const [launchingCustom, setLaunchingCustom] = useState(false);
  const [customError, setCustomError] = useState<string | null>(null);

  // Fetch years for selected city faculty + shared medicine faculty (Externat years).
  const { data: facultyYearsData } = useApiResource<{ years: Year[] }>(
    canFetch && selectedFacultyId ? `/faculties/${selectedFacultyId}/years` : null
  );
  const { data: medicineYearsData } = useApiResource<{ years: Year[] }>(
    canFetch && medicineFaculty ? `/faculties/${medicineFaculty.id}/years` : null
  );

  const facultyYears = useMemo(() => facultyYearsData?.years ?? [], [facultyYearsData]);
  const medicineYears = useMemo(() => medicineYearsData?.years ?? [], [medicineYearsData]);

  const externatYears = useMemo(() => {
    const cityExternat = facultyYears.filter((y) => !/r[ée]sidanat/i.test(y.label));
    if (cityExternat.length > 0) return cityExternat;
    return medicineYears.filter((y) => !/r[ée]sidanat/i.test(y.label));
  }, [facultyYears, medicineYears]);

  const residanatYear = useMemo(
    () => facultyYears.find((y) => /r[ée]sidanat/i.test(y.label)) ?? null,
    [facultyYears]
  );

  // Pre-select faculty from user profile once loaded
  useEffect(() => {
    if (selectedFacultyId || cityFaculties.length === 0) return;
    if (user?.facultyId && cityFaculties.some((f) => f.id === user.facultyId)) {
      setSelectedFacultyId(user.facultyId);
    } else {
      setSelectedFacultyId(cityFaculties[0].id);
    }
  }, [cityFaculties, selectedFacultyId, user?.facultyId]);

  // Auto-detect initial track from user.yearId once years load
  useEffect(() => {
    if (trackInitialized || !user) return;
    if (medicineYears.length === 0 && facultyYears.length === 0) return;
    const isUserExternat =
      Boolean(user.yearId) &&
      externatYears.some((y) => y.id === user.yearId);
    if (isUserExternat) {
      setTrack("externat");
      setQuestionCount(50);
      setDurationMinutes(60);
      setScope("all");
      if (user.yearId) setSelectedYearId(user.yearId);
    } else {
      setTrack("residanat");
      setQuestionCount(50);
      setDurationMinutes(80);
      setScope("annales");
    }
    setTrackInitialized(true);
  }, [trackInitialized, user, medicineYears, facultyYears, externatYears]);

  // Keep selectedYearId valid on Externat tab
  useEffect(() => {
    if (track !== "externat") return;
    if (externatYears.length === 0) return;
    if (!selectedYearId || !externatYears.some((y) => y.id === selectedYearId)) {
      const preferred =
        user?.yearId && externatYears.some((y) => y.id === user.yearId)
          ? user.yearId
          : externatYears[0].id;
      setSelectedYearId(preferred);
    }
  }, [track, externatYears, selectedYearId, user?.yearId]);

  // Active yearId for module loading & counting
  const activeYearId = track === "externat" ? selectedYearId : residanatYear?.id ?? "";

  const { data: modulesData, isLoading: modulesLoading } = useApiResource<{
    modules: CurriculumModule[];
  }>(canFetch && activeYearId ? `/years/${activeYearId}/modules` : null);

  const availableModules = useMemo(() => modulesData?.modules ?? [], [modulesData]);

  // Clear selected modules when switching track / faculty / year
  useEffect(() => {
    setSelectedModuleIds([]);
  }, [track, selectedFacultyId, activeYearId]);

  // Live pool counter via GET /simulations/custom-count
  const customCountUrl = useMemo(() => {
    if (!canFetch || !selectedFacultyId) return null;
    const params = new URLSearchParams();
    params.set("facultyId", selectedFacultyId);
    if (activeYearId) params.set("yearId", activeYearId);
    if (selectedModuleIds.length > 0) params.set("moduleIds", selectedModuleIds.join(","));
    params.set("scope", track === "residanat" ? scope : "all");
    return `/simulations/custom-count?${params.toString()}`;
  }, [canFetch, selectedFacultyId, activeYearId, selectedModuleIds, track, scope]);

  const { data: countData, isLoading: countLoading } = useApiResource<{ availableCount: number }>(
    customCountUrl
  );
  const availableCount = countData?.availableCount ?? null;
  const effectiveLaunchCount =
    availableCount !== null && availableCount > 0
      ? Math.min(questionCount, availableCount)
      : questionCount;

  // Auto-generated title reflecting user selection
  const autoTitle = useMemo(() => {
    const selectedNames = availableModules
      .filter((m) => selectedModuleIds.includes(m.id))
      .map((m) => m.name);
    const fac = cityFaculties.find((f) => f.id === selectedFacultyId);
    const facShort = fac ? shortFacultyLabel(fac.name) : "";
    const yr = externatYears.find((y) => y.id === selectedYearId);

    if (track === "externat") {
      if (selectedNames.length === 1) return `EMD · ${selectedNames[0]}`;
      if (selectedNames.length === 2) return `EMD · ${selectedNames[0]} + ${selectedNames[1]}`;
      if (selectedNames.length > 2) return `EMD · ${selectedNames.length} modules`;
      return yr ? `EMD · ${yr.label}` : "Simulation Externat";
    }
    if (selectedNames.length === 1) return `Concours Blanc · ${selectedNames[0]}`;
    if (selectedNames.length === 2) return `Concours Blanc · ${selectedNames[0]} + ${selectedNames[1]}`;
    if (selectedNames.length > 2) return `Concours Blanc · ${selectedNames.length} modules`;
    return facShort ? `Concours Blanc Résidanat · ${facShort}` : "Concours Blanc Résidanat";
  }, [track, availableModules, selectedModuleIds, cityFaculties, selectedFacultyId, externatYears, selectedYearId]);

  function switchTrack(next: TrackKind) {
    setTrack(next);
    setCustomError(null);
    if (next === "externat") {
      setQuestionCount(50);
      setDurationMinutes(60);
      setScope("all");
    } else {
      setQuestionCount(50);
      setDurationMinutes(80);
      setScope("annales");
    }
  }

  async function handleLaunchCustom() {
    if (launchingCustom) return;
    if (availableCount === 0) return;
    setLaunchingCustom(true);
    setCustomError(null);
    try {
      const res = await apiFetch<{
        session: { id: string };
        adaptiveUsedFallback?: boolean;
      }>("/simulations/custom", {
        method: "POST",
        body: JSON.stringify({
          track,
          facultyId: selectedFacultyId || undefined,
          yearId: activeYearId || null,
          moduleIds: selectedModuleIds.length > 0 ? selectedModuleIds : undefined,
          questionCount: Math.max(10, Math.min(200, effectiveLaunchCount)),
          durationMinutes: Math.max(10, Math.min(240, durationMinutes)),
          scope: track === "residanat" ? scope : "all",
          adaptiveMode,
          title: autoTitle,
        }),
      });
      if (res.adaptiveUsedFallback) {
        toast.info({ title: t("sims.builder.adaptiveFallbackToast") });
      }
      router.push(`/sessions/${res.session.id}`);
    } catch (err) {
      setCustomError(err instanceof ApiError ? err.message : t("player.submitError"));
      setLaunchingCustom(false);
    }
  }

  async function mutate(id: string, path: string, method: string) {
    setBusyId(id);
    setActionError(null);
    try {
      await apiFetch(path, { method });
      await simsRes.refetch();
    } catch (err) {
      setActionError({
        id,
        code: err instanceof ApiError ? err.code : undefined,
        message: err instanceof ApiError ? err.message : t("player.submitError"),
      });
    } finally {
      setBusyId(null);
    }
  }

  function handleStart(id: string) {
    setBusyId(id);
    setActionError(null);
    apiFetch<{ session: { id: string }; alreadyCompleted?: boolean }>(`/simulations/${id}/start`, {
      method: "POST",
    })
      .then(({ session, alreadyCompleted }) => {
        if (alreadyCompleted) {
          router.push(`/sessions/${session.id}/results`);
        } else {
          router.push(`/sessions/${session.id}`);
        }
      })
      .catch((err: unknown) => {
        setActionError({
          id,
          code: err instanceof ApiError ? err.code : undefined,
          message: err instanceof ApiError ? err.message : t("player.submitError"),
        });
        setBusyId(null);
      });
  }

  const sims = simsRes.data?.simulations ?? [];
  const categorized = useMemo(() => {
    const live: SimulationItem[] = [];
    const upcoming: SimulationItem[] = [];
    const past: SimulationItem[] = [];
    for (const s of sims) {
      const st = deriveEffectiveStatus(s, nowMs);
      if (st === "live") live.push(s);
      else if (st === "scheduled") upcoming.push(s);
      else past.push(s);
    }
    return { live, upcoming, past };
  }, [sims, nowMs]);

  const presets = track === "externat" ? EXTERNAT_PRESETS : RESIDANAT_PRESETS;

  function renderSection(
    titleKey: "sims.live" | "sims.upcoming" | "sims.past",
    emptyKey: "sims.emptyLive" | "sims.emptyUpcoming" | "sims.emptyPast",
    items: SimulationItem[]
  ) {
    return (
      <section aria-label={t(titleKey)} className="mx-auto mt-section-gap max-w-4xl">
        <h2 className="font-display text-h2 font-semibold text-text-primary">{t(titleKey)}</h2>
        {items.length === 0 ? (
          <p className="mt-2 text-body text-text-tertiary">{t(emptyKey)}</p>
        ) : (
          <div className="mt-3 flex flex-col gap-3">
            {items.map((sim) => (
              <SimulationCard
                key={sim.id}
                sim={sim}
                effectiveStatus={deriveEffectiveStatus(sim, nowMs)}
                nowMs={nowMs}
                busyId={busyId}
                actionError={actionError}
                onRegister={(id) => void mutate(id, `/simulations/${id}/register`, "POST")}
                onUnregister={(id) => void mutate(id, `/simulations/${id}/register`, "DELETE")}
                onStart={handleStart}
                onOpenLeaderboard={(s) => setLeaderboardSim({ id: s.id, title: s.title })}
                onOpenDebrief={(sessionId, title) => setDebriefModal({ sessionId, title })}
              />
            ))}
          </div>
        )}
      </section>
    );
  }

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      loadingLabel={t("common.loading")}
    >
      <section aria-label={t("nav.simulations")} className="mx-auto max-w-3xl text-center">
        <h1 className="mt-2 font-display text-h1 font-bold leading-tight text-text-primary md:text-hero">
          {t("nav.simulations")}
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-body text-text-secondary">{t("sims.subtitle")}</p>
      </section>

      {/* Top Hero Card: On-Demand Exam Simulator (Always available 24/7) */}
      <section aria-label={t("sims.builder.title")} className="mx-auto mt-section-gap max-w-4xl">
        <Card className="border-accent-primary/40 bg-surface-2 p-card-padding shadow-card-lg">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-h2 font-bold text-text-primary">
                {t("sims.builder.title")}
              </h2>
              <p className="mt-1 text-meta text-text-secondary">
                {t("sims.builder.subtitle")}
              </p>
            </div>
            <span className="rounded-pill border border-accent-primary/40 bg-accent-primary/10 px-3 py-1 text-caption font-semibold text-accent-soft">
              {formatPace(durationMinutes, effectiveLaunchCount)}
            </span>
          </div>

          {/* 2-tab switch: Externat vs Résidanat */}
          <div className="mt-4 grid grid-cols-2 gap-2 rounded-pill border border-border bg-surface-1 p-1">
            <button
              type="button"
              onClick={() => switchTrack("externat")}
              className={cx(
                "min-h-touch-target rounded-pill px-4 text-sm font-semibold transition duration-200",
                track === "externat"
                  ? "bg-accent-primary text-on-accent shadow-glow-primary"
                  : "text-text-secondary hover:text-text-primary"
              )}
            >
              {t("sims.builder.tabExternat")}
            </button>
            <button
              type="button"
              onClick={() => switchTrack("residanat")}
              className={cx(
                "min-h-touch-target rounded-pill px-4 text-sm font-semibold transition duration-200",
                track === "residanat"
                  ? "bg-accent-secondary text-on-accent shadow-glow-secondary"
                  : "text-text-secondary hover:text-text-primary"
              )}
            >
              {t("sims.builder.tabResidanat")}
            </button>
          </div>

          {/* Official Algerian presets */}
          <div className="mt-4 flex flex-wrap gap-2">
            {presets.map((p) => {
              const active = questionCount === p.questions && durationMinutes === p.minutes;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setQuestionCount(p.questions);
                    setDurationMinutes(p.minutes);
                  }}
                  className={cx(
                    "rounded-pill border px-3.5 py-2 text-caption font-semibold transition duration-150",
                    active
                      ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                      : "border-border bg-surface-1 text-text-secondary hover:border-border-strong hover:text-text-primary"
                  )}
                >
                  {t(p.labelKey)}
                </button>
              );
            })}
          </div>

          {/* Faculty / Year / Question Count / Duration selectors */}
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Select
              id="sim-builder-faculty"
              label={t("sims.builder.facultyLabel")}
              value={selectedFacultyId}
              onChange={(e) => setSelectedFacultyId(e.target.value)}
            >
              {cityFaculties.map((f) => (
                <option key={f.id} value={f.id}>
                  {shortFacultyLabel(f.name)}
                </option>
              ))}
            </Select>

            {track === "externat" ? (
              <Select
                id="sim-builder-year"
                label={t("sims.builder.yearLabel")}
                value={selectedYearId}
                onChange={(e) => setSelectedYearId(e.target.value)}
              >
                {externatYears.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label}
                  </option>
                ))}
              </Select>
            ) : (
              <div className="flex flex-col gap-1.5">
                <span className="text-meta font-medium text-text-secondary">
                  {t("sims.builder.sourceLabel")}
                </span>
                <div className="grid grid-cols-2 gap-1 rounded-input border border-border bg-surface-1 p-1">
                  <button
                    type="button"
                    onClick={() => setScope("annales")}
                    className={cx(
                      "rounded-lg px-2 py-1.5 text-caption font-semibold transition",
                      scope === "annales"
                        ? "bg-success/20 text-success"
                        : "text-text-secondary hover:text-text-primary"
                    )}
                  >
                    {t("sims.builder.scopeAnnales")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setScope("all")}
                    className={cx(
                      "rounded-lg px-2 py-1.5 text-caption font-semibold transition",
                      scope === "all"
                        ? "bg-accent-primary/20 text-accent-soft"
                        : "text-text-secondary hover:text-text-primary"
                    )}
                  >
                    {t("sims.builder.scopeAll")}
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor="sim-builder-qcount" className="text-meta font-medium text-text-secondary">
                {t("sims.builder.questionCountLabel")}
              </label>
              <input
                id="sim-builder-qcount"
                type="number"
                min={10}
                max={200}
                value={questionCount}
                onChange={(e) =>
                  setQuestionCount(Math.max(10, Math.min(200, Number(e.target.value) || 10)))
                }
                className="min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-3 text-sm tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="sim-builder-duration" className="text-meta font-medium text-text-secondary">
                {t("sims.builder.durationLabel")}
              </label>
              <input
                id="sim-builder-duration"
                type="number"
                min={10}
                max={240}
                value={durationMinutes}
                onChange={(e) =>
                  setDurationMinutes(Math.max(10, Math.min(240, Number(e.target.value) || 10)))
                }
                className="min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-3 text-sm tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
              />
            </div>
          </div>

          {/* Multi-Module Chip Picker (BOTH tabs) */}
          {availableModules.length > 0 || modulesLoading ? (
            <div className="mt-4">
              <SimulationModulePicker
                modules={availableModules.map((m) => ({ id: m.id, name: m.name }))}
                selectedIds={selectedModuleIds}
                onChange={setSelectedModuleIds}
                isLoading={modulesLoading}
              />
            </div>
          ) : null}

          {/* Smart Weak-Spot Adaptive Mode toggle */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-surface-1 p-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-text-primary">
                {t("sims.builder.adaptiveTitle")}
              </p>
              <p className="text-caption text-text-secondary">
                {t("sims.builder.adaptiveDesc")}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={adaptiveMode}
              onClick={() => setAdaptiveMode((prev) => !prev)}
              className={cx(
                "rounded-pill border px-4 py-2 text-caption font-semibold transition duration-200",
                adaptiveMode
                  ? "border-accent-secondary bg-accent-secondary text-on-accent"
                  : "border-border bg-surface-2 text-text-secondary hover:text-text-primary"
              )}
            >
              {adaptiveMode ? t("sims.builder.adaptiveOn") : t("sims.builder.adaptiveOff")}
            </button>
          </div>

          {/* Live pool counter + Launch button */}
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-meta text-text-secondary">
              <p className="font-medium text-text-primary">{autoTitle}</p>
              <p className="mt-0.5 text-caption tabular-nums">
                {countLoading
                  ? t("common.loading")
                  : availableCount !== null
                    ? t("sims.builder.poolAvailable", { count: availableCount })
                    : null}
              </p>
              {availableCount === 0 && track === "residanat" && scope === "annales" ? (
                <button
                  type="button"
                  onClick={() => setScope("all")}
                  className="mt-1 text-caption font-semibold text-accent-soft hover:underline"
                >
                  {t("sims.builder.switchToAllScope")}
                </button>
              ) : null}
            </div>

            <Button
              type="button"
              accent={track === "residanat" ? "revision" : "qcm"}
              disabled={launchingCustom || countLoading || availableCount === 0 || !selectedFacultyId}
              onClick={() => void handleLaunchCustom()}
              className="sm:min-w-[220px]"
            >
              {launchingCustom
                ? t("sims.builder.launching")
                : t("sims.builder.launchBtn", { count: effectiveLaunchCount })}
            </Button>
          </div>

          {customError ? <ErrorState message={customError} className="mt-3" /> : null}
        </Card>
      </section>

      {/* Scheduled Simulations */}
      {simsRes.isLoading && sims.length === 0 ? (
        <div className="mx-auto mt-section-gap flex max-w-4xl flex-col gap-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <LoadingSkeleton key={i} className="h-28 w-full rounded-card" />
          ))}
        </div>
      ) : simsRes.error ? (
        <ErrorState
          className="mx-auto mt-section-gap max-w-4xl"
          message={t("sims.loadError")}
          onRetry={() => void simsRes.refetch()}
        />
      ) : (
        <>
          {renderSection("sims.live", "sims.emptyLive", categorized.live)}
          {renderSection("sims.upcoming", "sims.emptyUpcoming", categorized.upcoming)}
          {renderSection("sims.past", "sims.emptyPast", categorized.past)}
        </>
      )}

      <SimulationLeaderboardModal
        open={leaderboardSim !== null}
        simulationId={leaderboardSim?.id ?? null}
        simulationTitle={leaderboardSim?.title}
        onClose={() => setLeaderboardSim(null)}
      />

      <SimulationAiDebriefModal
        open={debriefModal !== null}
        sessionId={debriefModal?.sessionId ?? null}
        title={debriefModal?.title}
        onClose={() => setDebriefModal(null)}
      />
    </PageShell>
  );
}
