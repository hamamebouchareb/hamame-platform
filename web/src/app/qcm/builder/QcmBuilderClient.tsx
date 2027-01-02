"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useRequireAuth } from "@/lib/useRequireAuth";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { clampSessionName } from "@/lib/session-name";
import {
  Button,
  DailyQuestionsBanner,
  isDailyLimitError,
  PageShell,
  RewardedQcmAdCard,
  SessionBuilder,
  type SessionBuilderPrefill,
  type SessionConfig,
} from "@/components";
import type { Entitlements, SessionDetail } from "@/lib/types";

export interface QcmBuilderClientProps {
  initialMode?: "practice" | "exam";
}

export default function QcmBuilderClient({ initialMode = "practice" }: QcmBuilderClientProps) {
  const router = useRouter();
  const { logout } = useAuth();
  const { user, isHydrated } = useRequireAuth();
  const { t } = useLanguage();
  const [isStarting, setIsStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const startAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      startAbortRef.current?.abort();
    };
  }, []);
  const [quotaKey, setQuotaKey] = useState(0);
  // "Repeat my last quiz" — prefill hydrated from the newest session's derived
  // config echo. idle: button ready; loading: fetching; none: nothing to repeat.
  const [prefill, setPrefill] = useState<SessionBuilderPrefill | null>(null);
  const [repeatState, setRepeatState] = useState<"idle" | "loading" | "none" | "error">("idle");
  const entitlements = useApiResource<Entitlements>(
    isHydrated && user ? `/subscriptions/me/entitlements?_k=${quotaKey}` : null
  );

  function handleLogout() {
    logout();
    router.push("/login");
  }

  async function handleRepeatLast() {
    setRepeatState("loading");
    try {
      const list = await apiFetch<{ sessions: Array<{ id: string }> }>("/sessions?page=1&limit=1");
      const lastId = list.sessions[0]?.id;
      if (!lastId) {
        setRepeatState("none");
        return;
      }
      const { session } = await apiFetch<{ session: SessionDetail }>(`/sessions/${lastId}`);
      const echo = session.config;
      if (!echo) {
        setRepeatState("none");
        return;
      }
      setPrefill({
        mode: echo.mode,
        size: echo.size,
        timeLimitSeconds: echo.timeLimitSeconds,
        resultSort: echo.resultSort,
        showStats: echo.showStats,
        questionTypes: echo.questionTypes.filter(
          (type): type is SessionBuilderPrefill["questionTypes"][number] =>
            type === "QCM" || type === "QCS" || type === "QROC"
        ),
      });
      setRepeatState("idle");
    } catch {
      setRepeatState("error");
    }
  }

  async function handleStart(config: SessionConfig) {
    startAbortRef.current?.abort();
    const controller = new AbortController();
    startAbortRef.current = controller;
    setIsStarting(true);
    setStartError(null);
    try {
      const { session } = await apiFetch<{ session: { id: string } }>("/sessions", {
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify({
          name: clampSessionName(config.name),
          mode: config.mode,
          yearLabel: config.yearLabel,
          ...(config.packKey ? { packKey: config.packKey } : {}),
          ...(config.hasExamYear ? { hasExamYear: true } : {}),
          ...(config.facultyIds.length > 0 ? { facultyIds: config.facultyIds } : {}),
          ...(config.sittingFaculties.length > 0 ? { sittingFaculties: config.sittingFaculties } : {}),
          ...(config.examYears.length > 0 ? { examYears: config.examYears } : {}),
          ...(config.periods.length > 0 ? { periods: config.periods } : {}),
          ...(config.categories.length > 0 ? { categories: config.categories } : {}),
          ...(config.subcategories.length > 0 ? { subcategories: config.subcategories } : {}),
          ...(config.onlyUnanswered ? { onlyUnanswered: true } : {}),
          ...(config.onlyIncorrect ? { onlyIncorrect: true } : {}),
          ...(config.onlyFavorites ? { onlyFavorites: true } : {}),
          ...(config.withImagesOnly ? { withImagesOnly: true } : {}),
          questionTypes: config.questionTypes,
          size: config.size,
          sort: config.resultSort,
          showStats: config.showStats,
          ...(config.mode === "exam" && config.timeLimitSeconds
            ? { timeLimitSeconds: config.timeLimitSeconds }
            : {}),
        }),
      });
      if (controller.signal.aborted) return;
      router.push(`/sessions/${session.id}`);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return;
      }
      if (isDailyLimitError(err)) {
        setStartError(t("quota.reachedDesc"));
        setQuotaKey((key) => key + 1);
      } else {
        setStartError(err instanceof ApiError ? err.message : t("qcmBuilder.startError"));
      }
      setIsStarting(false);
    }
  }

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      back={{ href: "/qcm", label: t("qcmBuilder.back") }}
      title={t("qcmBuilder.title")}
      description={t("qcmBuilder.subtitle")}
    >
      {(authed) => (
        <>
          <nav
            aria-label={t("qcm.viewAria")}
            className="mt-section-gap grid max-w-md grid-cols-2 gap-1 rounded-pill border border-border bg-surface-2 p-1"
          >
            <Link
              href="/qcm"
              className="inline-flex min-h-touch-target items-center justify-center truncate rounded-pill px-4 text-body font-semibold text-text-secondary transition hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("qcm.tabPacks")}
            </Link>
            <span
              aria-current="page"
              className="inline-flex min-h-touch-target items-center justify-center truncate rounded-pill bg-accent-qcm px-4 text-body font-semibold text-white shadow-glow-qcm"
            >
              {t("qcm.tabCustom")}
            </span>
          </nav>
          <DailyQuestionsBanner refreshKey={quotaKey} className="mt-section-gap" />
          <RewardedQcmAdCard
            refreshKey={quotaKey}
            onRewarded={() => setQuotaKey((key) => key + 1)}
            className="mt-3"
          />
          <div className="mt-section-gap flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleRepeatLast}
              disabled={repeatState === "loading"}
            >
              {repeatState === "loading" ? t("builder.repeatLoading") : t("builder.repeatLast")}
            </Button>
            {repeatState === "none" ? (
              <span className="text-meta text-text-tertiary">{t("builder.repeatNone")}</span>
            ) : null}
            {repeatState === "error" ? (
              <span className="text-meta text-danger">{t("qcmBuilder.startError")}</span>
            ) : null}
          </div>
          <SessionBuilder
            className="mt-section-gap"
            initialMode={initialMode}
            initialFacultyId={authed.facultyId ?? null}
            initialYearId={authed.yearId ?? null}
            entitlements={entitlements.data ?? null}
            prefill={prefill}
            onStart={handleStart}
            isStarting={isStarting}
            startError={startError}
          />
          <p className="mt-4 text-center text-meta text-text-tertiary">{t("qcmBuilder.footnote")}</p>
        </>
      )}
    </PageShell>
  );
}
