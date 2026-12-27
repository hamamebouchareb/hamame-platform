"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  LoadingSkeleton,
  PageShell,
  useToast,
} from "@/components";
import { Input } from "@/components/Field";

interface PlanFeatures {
  aiCredits?: { dailyAllowance: number; monthlyAllowance: number };
  [key: string]: unknown;
}

interface PlanRow {
  id: string;
  name: string;
  priceDzd: number | null;
  features: PlanFeatures | null;
  isActive: boolean;
}

interface FoundUser {
  id: string;
  fullName: string | null;
}

interface UserLimitsResponse {
  user: {
    id: string;
    email: string | null;
    fullName: string | null;
    dailyQuestionLimitOverride: number | null;
    unlimitedQuestionsOverride: boolean;
    aiDailyAllowanceOverride: number | null;
  };
  effective: {
    dailyQuestions: { limit: number; usedToday: number; remaining: number; isUnlimited: boolean };
    aiCredits: { dailyAllowance: number; monthlyAllowance: number };
  };
}

function canManageLimits(roles: string[] | undefined): boolean {
  if (!roles) return false;
  return roles.includes("admin") || roles.includes("super_admin");
}

function parseAiAllowance(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 0 || n > 5000) return null;
  return n;
}

const AI_CREDIT_PRESETS = [
  { id: "launch", labelKey: "admin.limPresetLaunch" as const, free: 15, paid: 50 },
  { id: "standard", labelKey: "admin.limPresetStandard" as const, free: 10, paid: 40 },
  { id: "eco", labelKey: "admin.limPresetEco" as const, free: 5, paid: 30 },
  { id: "exam", labelKey: "admin.limPresetExam" as const, free: 10, paid: 100 },
] as const;

function planDailyAi(plan: PlanRow): number | null {
  const daily = plan.features?.aiCredits?.dailyAllowance;
  return typeof daily === "number" ? daily : null;
}

export default function AdminLimitsPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const toast = useToast();
  const canFetch = isHydrated && !!user;
  const allowed = canManageLimits(user?.roles);

  const { data: plansData, error: plansError, isLoading: plansLoading, refetch: refetchPlans } =
    useApiResource<{ plans: PlanRow[] }>(canFetch && allowed ? "/admin/plans" : null);

  const activePlans = useMemo(() => (plansData?.plans ?? []).filter((p) => p.isActive), [plansData]);
  const freePlan = useMemo(
    () => activePlans.find((p) => p.name === "free") ?? activePlans.find((p) => (p.priceDzd ?? 0) === 0) ?? null,
    [activePlans]
  );
  const paidPlans = useMemo(() => activePlans.filter((p) => (p.priceDzd ?? 0) > 0), [activePlans]);

  const [freeAiInput, setFreeAiInput] = useState("5");
  const [premAiInput, setPremAiInput] = useState("30");
  const [savingGlobal, setSavingGlobal] = useState(false);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const freeDaily = freePlan ? planDailyAi(freePlan) : null;
    if (freeDaily !== null) setFreeAiInput(String(freeDaily));
    const paidDailies = paidPlans.map(planDailyAi).filter((n): n is number => n !== null);
    if (paidDailies.length > 0) setPremAiInput(String(Math.max(...paidDailies)));
  }, [freePlan, paidPlans]);
  /* eslint-enable react-hooks/set-state-in-effect */

  async function handleSaveGlobalNumbers() {
    if (!freePlan && paidPlans.length === 0) {
      toast.error({ title: t("admin.limMissingPlans") });
      return;
    }

    const freeAi = freePlan ? parseAiAllowance(freeAiInput) : null;
    if (freePlan && freeAi === null) {
      toast.error({ title: t("admin.limInvalidAi") });
      return;
    }

    const premAi = paidPlans.length > 0 ? parseAiAllowance(premAiInput) : null;
    if (paidPlans.length > 0 && premAi === null) {
      toast.error({ title: t("admin.limInvalidAi") });
      return;
    }

    setSavingGlobal(true);
    try {
      if (freePlan && freeAi !== null) {
        await apiFetch(`/admin/plans/${freePlan.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            features: {
              aiCredits: { dailyAllowance: freeAi, monthlyAllowance: freeAi * 30 },
            },
          }),
        });
      }
      if (premAi !== null) {
        for (const plan of paidPlans) {
          await apiFetch(`/admin/plans/${plan.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              features: {
                aiCredits: { dailyAllowance: premAi, monthlyAllowance: premAi * 30 },
              },
            }),
          });
        }
      }
      toast.success({ title: t("admin.limSaved") });
      invalidateApiResourceCache("/admin/plans");
      invalidateApiResourceCache("/plans");
      refetchPlans();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setSavingGlobal(false);
    }
  }

  // Per-student search + overrides
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState(false);
  const searchPath =
    allowed && canFetch && searched && query.trim().length >= 3
      ? `/users/search?q=${encodeURIComponent(query.trim())}`
      : null;
  const { data: searchData, error: searchError, isLoading: searchLoading } = useApiResource<{
    users: FoundUser[];
  }>(searchPath);
  const found = useMemo(() => searchData?.users ?? [], [searchData]);

  const [selectedUserId, setSelectedUserId] = useState("");
  const [pickedName, setPickedName] = useState<string | null>(null);
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    selectedUserId.trim()
  );
  const {
    data: userLimitsData,
    error: userLimitsError,
    isLoading: userLimitsLoading,
    refetch: refetchUserLimits,
  } = useApiResource<UserLimitsResponse>(
    allowed && canFetch && isUuid ? `/admin/users/${selectedUserId.trim()}/limits` : null
  );

  const [userAiInput, setUserAiInput] = useState("");
  const [savingUser, setSavingUser] = useState(false);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!userLimitsData) return;
    setUserAiInput(
      userLimitsData.user.aiDailyAllowanceOverride !== null
        ? String(userLimitsData.user.aiDailyAllowanceOverride)
        : ""
    );
  }, [userLimitsData]);
  /* eslint-enable react-hooks/set-state-in-effect */

  async function patchUserLimits(payload: { aiDailyAllowanceOverride?: number | null }) {
    if (!isUuid) return;
    setSavingUser(true);
    try {
      await apiFetch(`/admin/users/${selectedUserId.trim()}/limits`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      toast.success({ title: t("admin.limSaved") });
      invalidateApiResourceCache(`/admin/users/${selectedUserId.trim()}/limits`);
      refetchUserLimits();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setSavingUser(false);
    }
  }

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      back={{ href: "/dashboard", label: t("auth.back") }}
      title={t("admin.limits")}
      loadingLabel={t("common.loading")}
    >
      {!allowed ? (
        <EmptyState
          title={t("admin.denied")}
          description={t("admin.deniedDesc")}
          action={{ label: t("classement.backToDashboard"), href: "/dashboard" }}
        />
      ) : (
        <>
          <Card className="mt-section-gap border-accent-qcm/30 bg-accent-qcm/5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 flex-1 text-meta text-text-secondary">
                {t("admin.limPacksSyncNote")}
              </p>
              <Link
                href="/admin/packs"
                className="inline-flex min-h-touch-target shrink-0 items-center justify-center rounded-pill border border-border bg-surface-1 px-4 text-meta font-semibold text-accent-soft transition hover:bg-surface-2"
              >
                {t("admin.limManagePacksCta")} →
              </Link>
            </div>
          </Card>

          <Card className="mt-4">
            <h2 className="font-display text-h3 font-semibold text-text-primary">
              {t("admin.limGlobalTitle")}
            </h2>
            <p className="mt-1 text-meta text-text-secondary">{t("admin.limGlobalDesc")}</p>

            {plansLoading ? (
              <LoadingSkeleton className="mt-4 h-20 w-full" ariaLabel={t("common.loading")} />
            ) : null}
            {plansError ? (
              <ErrorState message={plansError} onRetry={refetchPlans} className="mt-4" />
            ) : null}

            {!plansLoading && !plansError ? (
              <div className="mt-4 flex flex-col gap-4">
                <div className="flex flex-col gap-2" data-ai-credit-presets>
                  <span className="text-caption font-semibold uppercase tracking-wide text-text-secondary">
                    {t("admin.limPresetsLabel")}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {AI_CREDIT_PRESETS.map((preset) => {
                      const active =
                        freeAiInput.trim() === String(preset.free) &&
                        premAiInput.trim() === String(preset.paid);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          data-ai-preset={preset.id}
                          aria-pressed={active}
                          onClick={() => {
                            setFreeAiInput(String(preset.free));
                            setPremAiInput(String(preset.paid));
                          }}
                          className={cx(
                            "min-h-touch-target rounded-pill border px-3.5 text-meta font-semibold transition",
                            active
                              ? "border-accent-primary bg-accent-primary text-on-accent"
                              : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                          )}
                        >
                          {t(preset.labelKey)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Input
                    id="lim-free-ai"
                    label={t("admin.limFreeDailyAi")}
                    type="number"
                    min={0}
                    max={5000}
                    disabled={!freePlan}
                    value={freeAiInput}
                    onChange={(e) => setFreeAiInput(e.target.value)}
                  />
                  <div className="flex min-w-0 flex-col gap-2">
                    <Input
                      id="lim-prem-ai"
                      label={t("admin.limPremiumDailyAi")}
                      type="number"
                      min={0}
                      max={5000}
                      disabled={paidPlans.length === 0}
                      value={premAiInput}
                      onChange={(e) => setPremAiInput(e.target.value)}
                    />
                    <div data-affected-paid-plans>
                      <p className="text-caption font-semibold text-text-secondary">
                        {paidPlans.length > 0
                          ? t("admin.limAffectedPlans", { n: paidPlans.length })
                          : t("admin.limNoPaidPlans")}
                      </p>
                      {paidPlans.length > 0 ? (
                        <ul className="mt-1.5 flex flex-wrap gap-1.5">
                          {paidPlans.map((plan) => {
                            const daily = planDailyAi(plan);
                            return (
                              <li
                                key={plan.id}
                                className="inline-flex max-w-full items-center gap-1.5 rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption text-text-primary"
                              >
                                <span className="truncate font-medium">{plan.name}</span>
                                <span className="shrink-0 tabular-nums text-text-tertiary">
                                  {daily !== null ? t("admin.limPlanDaily", { n: daily }) : "—"}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                    </div>
                  </div>
                </div>

                <Button
                  type="button"
                  width="full"
                  disabled={savingGlobal}
                  onClick={handleSaveGlobalNumbers}
                >
                  {savingGlobal ? t("adminPacks.saving") : t("admin.limSaveGlobal")}
                </Button>
              </div>
            ) : null}
          </Card>

          <Card className="mt-section-gap">
            <h2 className="font-display text-h3 font-semibold text-text-primary">
              {t("admin.limStudentTitle")}
            </h2>
            <p className="mt-1 text-meta text-text-secondary">{t("admin.limStudentDesc")}</p>

            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
              <Input
                id="admin-limits-search"
                label={t("admin.limSearchLabel")}
                placeholder={t("admin.limSearchPh")}
                value={query}
                fieldClassName="flex-1"
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSearched(false);
                }}
              />
              <Button
                type="button"
                variant="outline"
                disabled={query.trim().length < 3 || searchLoading}
                onClick={() => setSearched(true)}
              >
                {t("admin.limSearchBtn")}
              </Button>
            </div>

            {searchError ? <ErrorState message={searchError} className="mt-3" /> : null}
            {searched && !searchLoading && found.length > 0 ? (
              <ul className="mt-3 flex flex-col gap-2">
                {found.map((u) => (
                  <li key={u.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedUserId(u.id);
                        setPickedName(u.fullName);
                      }}
                      className="flex w-full items-center justify-between rounded-control border border-border bg-surface-2 px-3 py-2 text-left text-body text-text-primary transition hover:bg-surface-3"
                    >
                      <span className="truncate font-medium">{u.fullName ?? u.id}</span>
                      <span className="ml-2 shrink-0 font-mono text-caption text-text-tertiary">
                        {u.id.slice(0, 8)}…
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}

            <Input
              id="admin-limits-userid"
              label={t("admin.limUserIdLabel")}
              value={selectedUserId}
              fieldClassName="mt-4"
              onChange={(e) => {
                setSelectedUserId(e.target.value);
                setPickedName(null);
              }}
            />

            {userLimitsLoading ? (
              <LoadingSkeleton className="mt-4 h-16 w-full" ariaLabel={t("common.loading")} />
            ) : null}
            {userLimitsError ? (
              <ErrorState message={userLimitsError} onRetry={refetchUserLimits} className="mt-4" />
            ) : null}

            {userLimitsData ? (
              <div className="mt-4 flex flex-col gap-4 border-t border-border pt-4">
                <p className="text-body font-semibold text-text-primary">
                  {pickedName ?? userLimitsData.user.fullName ?? userLimitsData.user.email ?? userLimitsData.user.id}
                </p>
                <p className="text-meta text-text-secondary">
                  {t("admin.limEffectiveAi", {
                    daily: String(userLimitsData.effective.aiCredits.dailyAllowance),
                    monthly: String(userLimitsData.effective.aiCredits.monthlyAllowance),
                  })}
                </p>

                <div className="max-w-sm">
                  <Input
                    id="lim-user-ai"
                    label={t("admin.limUserAi")}
                    type="number"
                    min={0}
                    max={5000}
                    placeholder="5"
                    value={userAiInput}
                    onChange={(e) => setUserAiInput(e.target.value)}
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    disabled={savingUser}
                    onClick={() => {
                      const trimmed = userAiInput.trim();
                      const aiVal = trimmed === "" ? null : parseAiAllowance(trimmed);
                      if (trimmed !== "" && aiVal === null) {
                        toast.error({ title: t("admin.limInvalidAi") });
                        return;
                      }
                      patchUserLimits({
                        aiDailyAllowanceOverride: aiVal,
                      });
                    }}
                  >
                    {t("admin.limSaveUser")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={savingUser}
                    onClick={() =>
                      patchUserLimits({
                        aiDailyAllowanceOverride: null,
                      })
                    }
                  >
                    {t("admin.limResetUser")}
                  </Button>
                </div>
              </div>
            ) : null}
          </Card>
        </>
      )}
    </PageShell>
  );
}
