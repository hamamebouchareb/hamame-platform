"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { apiFetch, ApiError } from "@/lib/api";
import { useAllPaidPacksFree } from "@/lib/pack-free-mode";
import { cx } from "@/lib/cx";
import { Button, LoadingSkeleton, Modal } from "@/components";

export interface SimulationAiDebriefData {
  diagnosis: string;
  priorityModules: Array<{
    moduleName: string;
    accuracyPercent: number;
    advice: string;
  }>;
  actionPlan: Array<{
    day: string;
    focus: string;
    goal: string;
  }>;
  metrics: {
    scorePercent: number;
    scoreOutOf20: number;
    timeUsedSeconds: number;
    timeLimitSeconds: number | null;
    totalQuestions: number;
    correctCount: number;
    incorrectCount: number;
    unansweredCount: number;
    ungradedCount?: number;
  };
}

interface DebriefApiResponse {
  debrief: SimulationAiDebriefData;
  cached: boolean;
  creditsRemainingToday?: number;
  dailyAllowance?: number;
  isUnlimited?: boolean;
}

export function SimulationAiDebriefPanel({
  sessionId,
  autoLoad = false,
  className,
}: {
  sessionId: string;
  autoLoad?: boolean;
  className?: string;
}) {
  const { lang, t } = useLanguage();
  const { user } = useAuth();
  const isAdmin = Boolean(user?.roles?.some((r) => r === "admin" || r === "super_admin"));
  const allPaidPacksFree = useAllPaidPacksFree() && !isAdmin;
  const [loading, setLoading] = useState(autoLoad);
  const [debrief, setDebrief] = useState<SimulationAiDebriefData | null>(null);
  const [cached, setCached] = useState(false);
  const [errorState, setErrorState] = useState<{ code: string; message: string } | null>(null);

  async function fetchDebrief() {
    if (loading) return;
    setLoading(true);
    setErrorState(null);
    try {
      const res = await apiFetch<DebriefApiResponse>(
        `/simulations/sessions/${sessionId}/ai-debrief`,
        {
          method: "POST",
          body: JSON.stringify({ lang }),
        }
      );
      setDebrief(res.debrief);
      setCached(Boolean(res.cached));
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorState({ code: err.code, message: err.message });
      } else {
        setErrorState({ code: "UNKNOWN", message: t("sims.debrief.errorGeneric") });
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!autoLoad) return;
    let cancelled = false;
    apiFetch<DebriefApiResponse>(`/simulations/sessions/${sessionId}/ai-debrief`, {
      method: "POST",
      body: JSON.stringify({ lang }),
    })
      .then((res) => {
        if (cancelled) return;
        setDebrief(res.debrief);
        setCached(Boolean(res.cached));
        setErrorState(null);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError) {
          setErrorState({ code: err.code, message: err.message });
        } else {
          setErrorState({ code: "UNKNOWN", message: t("sims.debrief.errorGeneric") });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [autoLoad, sessionId, lang, t]);

  const isEmailUnverified = errorState?.code === "EMAIL_NOT_VERIFIED";
  const isQuotaExhausted = errorState?.code === "AI_CREDITS_EXHAUSTED";

  return (
    <div
      className={cx(
        "rounded-card border border-accent-secondary/40 bg-surface-1 p-card-padding",
        className
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-h3 font-semibold text-text-primary">
            {t("sims.debrief.title")}
          </h3>
          <p className="mt-0.5 text-meta text-text-secondary">
            {t("sims.debrief.subtitle")}
          </p>
        </div>
        {cached ? (
          <span className="rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-tertiary">
            {t("sims.debrief.cachedBadge")}
          </span>
        ) : null}
      </div>

      {!debrief && !loading && !errorState ? (
        <div className="mt-4">
          <Button
            type="button"
            accent="revision"
            onClick={() => void fetchDebrief()}
          >
            {t("sims.debrief.generateBtn")}
          </Button>
        </div>
      ) : null}

      {loading ? (
        <div className="mt-4 flex flex-col gap-3" aria-busy="true">
          <p className="text-meta text-text-secondary">{t("sims.debrief.loading")}</p>
          <LoadingSkeleton className="h-16 w-full rounded-card" />
          <LoadingSkeleton className="h-24 w-full rounded-card" />
          <LoadingSkeleton className="h-24 w-full rounded-card" />
        </div>
      ) : null}

      {errorState ? (
        <div className="mt-4 rounded-panel border border-warning/40 bg-warning/10 p-4">
          <p className="text-sm font-medium text-text-primary">
            {isEmailUnverified
              ? t("sims.debrief.verifyEmailTitle")
              : isQuotaExhausted
                ? t("sims.debrief.quotaTitle")
                : errorState.message}
          </p>
          <p className="mt-1 text-meta text-text-secondary">
            {isEmailUnverified
              ? t("sims.debrief.verifyEmailDesc")
              : isQuotaExhausted
                ? allPaidPacksFree
                  ? t("sims.debrief.quotaDescFreeMode")
                  : t("sims.debrief.quotaDesc")
                : t("sims.debrief.retryHint")}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {isEmailUnverified ? (
              <Link
                href="/profile"
                className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-primary px-4 text-sm font-semibold text-on-accent transition hover:brightness-110"
              >
                {t("sims.debrief.verifyEmailCta")}
              </Link>
            ) : isQuotaExhausted ? (
              <Link
                href="/offres"
                className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-secondary px-4 text-sm font-semibold text-on-accent transition hover:brightness-110"
              >
                {allPaidPacksFree ? t("freeMode.claimFreePackCta") : t("sims.debrief.upgradeCta")}
              </Link>
            ) : (
              <Button type="button" variant="outline" onClick={() => void fetchDebrief()}>
                {t("common.retry")}
              </Button>
            )}
          </div>
        </div>
      ) : null}

      {debrief ? (
        <div className="mt-4 flex flex-col gap-4">
          {/* Metrics summary */}
          <div className="flex flex-wrap gap-2 text-caption tabular-nums">
            <span className="rounded-pill border border-border bg-surface-2 px-3 py-1 font-semibold text-text-primary">
              {debrief.metrics.scoreOutOf20.toFixed(2)}/20 ({Math.round(debrief.metrics.scorePercent)}%)
            </span>
            <span className="rounded-pill border border-success/40 bg-success/10 px-3 py-1 font-medium text-success">
              {debrief.metrics.correctCount} {t("sims.debrief.correctShort")}
            </span>
            <span className="rounded-pill border border-danger/40 bg-danger/10 px-3 py-1 font-medium text-danger">
              {debrief.metrics.incorrectCount} {t("sims.debrief.incorrectShort")}
            </span>
            {debrief.metrics.unansweredCount > 0 ? (
              <span className="rounded-pill border border-border bg-surface-2 px-3 py-1 font-medium text-text-tertiary">
                {debrief.metrics.unansweredCount} {t("sims.debrief.unansweredShort")}
              </span>
            ) : null}
            {(debrief.metrics.ungradedCount ?? 0) > 0 ? (
              <span className="rounded-pill border border-accent-secondary/40 bg-accent-secondary/10 px-3 py-1 font-medium text-accent-soft">
                {debrief.metrics.ungradedCount}{" "}
                {lang === "en"
                  ? (debrief.metrics.ungradedCount === 1 ? "ungraded QROC" : "ungraded QROCs")
                  : (debrief.metrics.ungradedCount === 1 ? "QROC non noté" : "QROC non notés")}
              </span>
            ) : null}
          </div>

          {/* 1. Main diagnosis */}
          <div className="rounded-card border border-border bg-surface-2 p-3.5">
            <h4 className="text-meta font-semibold uppercase tracking-wide text-accent-soft">
              {t("sims.debrief.diagnosisHeading")}
            </h4>
            <p className="mt-1.5 text-sm leading-relaxed text-text-primary">
              {debrief.diagnosis}
            </p>
          </div>

          {/* 2. Top 3 priority modules */}
          {debrief.priorityModules.length > 0 ? (
            <div>
              <h4 className="text-meta font-semibold uppercase tracking-wide text-text-tertiary">
                {t("sims.debrief.priorityHeading")}
              </h4>
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                {debrief.priorityModules.map((mod) => (
                  <div
                    key={mod.moduleName}
                    className="rounded-card border border-border bg-surface-2 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-sm font-semibold text-text-primary">
                        {mod.moduleName}
                      </p>
                      <span
                        className={cx(
                          "shrink-0 rounded-pill px-2 py-0.5 text-caption font-semibold tabular-nums",
                          mod.accuracyPercent < 50
                            ? "bg-danger/15 text-danger"
                            : mod.accuracyPercent < 70
                              ? "bg-warning/15 text-warning"
                              : "bg-success/15 text-success"
                        )}
                      >
                        {Math.round(mod.accuracyPercent)}%
                      </span>
                    </div>
                    <p className="mt-1.5 text-caption leading-relaxed text-text-secondary">
                      {mod.advice}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* 3. 3-day action plan */}
          {debrief.actionPlan.length > 0 ? (
            <div>
              <h4 className="text-meta font-semibold uppercase tracking-wide text-text-tertiary">
                {t("sims.debrief.planHeading")}
              </h4>
              <ol className="mt-2 flex flex-col gap-2">
                {debrief.actionPlan.map((step, idx) => (
                  <li
                    key={`${step.day}-${idx}`}
                    className="flex items-start gap-3 rounded-card border border-border bg-surface-2 p-3"
                  >
                    <span className="shrink-0 rounded-pill border border-accent-secondary/40 bg-accent-secondary/15 px-2.5 py-0.5 text-caption font-semibold text-text-primary">
                      {step.day}
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-text-primary">{step.focus}</p>
                      <p className="mt-0.5 text-caption text-text-secondary">{step.goal}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function SimulationAiDebriefModal({
  open,
  sessionId,
  title,
  onClose,
}: {
  open: boolean;
  sessionId: string | null;
  title?: string;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title ?? t("sims.debrief.title")}
      className="max-w-2xl"
    >
      {sessionId ? (
        <SimulationAiDebriefPanel
          key={sessionId}
          sessionId={sessionId}
          autoLoad
          className="border-0 bg-transparent p-0"
        />
      ) : null}
    </Modal>
  );
}
