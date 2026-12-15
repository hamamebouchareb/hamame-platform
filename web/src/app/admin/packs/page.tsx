"use client";

import { useEffect, useMemo, useState } from "react";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingSkeleton,
  PageShell,
  useToast,
} from "@/components";

type PackAccessMode = "free" | "premium" | "hidden";
type PackGroup = "annales" | "externat" | "residanat";

interface AdminPackRow {
  configKey: string;
  group: PackGroup;
  label: string;
  facultySlug: string | null;
  facultyName: string | null;
  yearNumber: number | null;
  isFacultyOverride: boolean;
  defaultAccessMode: "free" | "premium";
  accessMode: PackAccessMode;
  priceMonthlyJetons: number | null;
  priceSemesterJetons: number | null;
  priceAnnualJetons: number | null;
  isCustomized: boolean;
  questionCount: number;
  updatedAt: string | null;
}

interface AdminPacksResponse {
  defaultPrices: {
    monthly: number | null;
    semester: number | null;
    annual: number | null;
    dzdPerJeton: number;
  };
  packs: AdminPackRow[];
}

interface DraftRow {
  accessMode: PackAccessMode;
  monthly: string;
  semester: string;
  annual: string;
}

function isAdminRole(roles: string[] | undefined): boolean {
  if (!roles) return false;
  return roles.includes("admin") || roles.includes("super_admin");
}

function parseOptionalInt(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 1 || n > 100_000) return "invalid";
  return n;
}

export default function AdminPacksPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const toast = useToast();
  const canFetch = isHydrated && !!user;
  const allowed = isAdminRole(user?.roles);

  const { data, error, isLoading, refetch } = useApiResource<AdminPacksResponse>(
    canFetch && allowed ? "/admin/packs" : null
  );

  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState<"all" | PackGroup>("all");
  const [showExternatFaculties, setShowExternatFaculties] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, DraftRow>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [savedKeys, setSavedKeys] = useState<Record<string, boolean>>({});

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!data?.packs) return;
    const next: Record<string, DraftRow> = {};
    for (const p of data.packs) {
      next[p.configKey] = {
        accessMode: p.accessMode,
        monthly: p.priceMonthlyJetons !== null ? String(p.priceMonthlyJetons) : "",
        semester: p.priceSemesterJetons !== null ? String(p.priceSemesterJetons) : "",
        annual: p.priceAnnualJetons !== null ? String(p.priceAnnualJetons) : "",
      };
    }
    setDrafts(next);
  }, [data]);
  /* eslint-enable react-hooks/set-state-in-effect */

  function updateDraft(configKey: string, patch: Partial<DraftRow>) {
    setDrafts((prev) => {
      const current = prev[configKey] ?? {
        accessMode: "premium" as PackAccessMode,
        monthly: "",
        semester: "",
        annual: "",
      };
      return { ...prev, [configKey]: { ...current, ...patch } };
    });
    setSavedKeys((prev) => {
      if (!prev[configKey]) return prev;
      const copy = { ...prev };
      delete copy[configKey];
      return copy;
    });
  }

  async function saveRow(row: AdminPackRow) {
    const draft = drafts[row.configKey];
    if (!draft) return;
    const monthly = parseOptionalInt(draft.monthly);
    const semester = parseOptionalInt(draft.semester);
    const annual = parseOptionalInt(draft.annual);
    if (monthly === "invalid" || semester === "invalid" || annual === "invalid") {
      toast.error({ title: t("adminPacks.invalidPrice") });
      return;
    }

    setSavingKey(row.configKey);
    try {
      await apiFetch(`/admin/packs/${encodeURIComponent(row.configKey)}`, {
        method: "PUT",
        body: JSON.stringify({
          accessMode: draft.accessMode,
          priceMonthlyJetons: monthly,
          priceSemesterJetons: semester,
          priceAnnualJetons: annual,
        }),
      });
      toast.success({ title: t("adminPacks.saved", { key: row.configKey }) });
      setSavedKeys((prev) => ({ ...prev, [row.configKey]: true }));
      refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setSavingKey(null);
    }
  }

  async function resetRow(row: AdminPackRow) {
    setSavingKey(row.configKey);
    try {
      await apiFetch(`/admin/packs/${encodeURIComponent(row.configKey)}`, {
        method: "DELETE",
      });
      toast.success({ title: t("adminPacks.resetDone", { key: row.configKey }) });
      refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setSavingKey(null);
    }
  }

  const filteredPacks = useMemo(() => {
    const list = data?.packs ?? [];
    const needle = search.trim().toLowerCase();
    return list.filter((row) => {
      if (groupFilter !== "all" && row.group !== groupFilter) return false;
      if (
        row.group === "externat" &&
        row.isFacultyOverride &&
        !showExternatFaculties &&
        !row.isCustomized &&
        !needle
      ) {
        return false;
      }
      if (!needle) return true;
      return (
        row.configKey.toLowerCase().includes(needle) ||
        row.label.toLowerCase().includes(needle) ||
        (row.facultyName ?? "").toLowerCase().includes(needle)
      );
    });
  }, [data, search, groupFilter, showExternatFaculties]);

  const grouped = useMemo(() => {
    const groups: { key: PackGroup; title: string; rows: AdminPackRow[] }[] = [
      { key: "annales", title: t("adminPacks.groupAnnales"), rows: [] },
      { key: "externat", title: t("adminPacks.groupExternat"), rows: [] },
      { key: "residanat", title: t("adminPacks.groupResidanat"), rows: [] },
    ];
    for (const row of filteredPacks) {
      const target = groups.find((g) => g.key === row.group);
      if (target) target.rows.push(row);
    }
    return groups.filter((g) => g.rows.length > 0);
  }, [filteredPacks, t]);

  const defaults = data?.defaultPrices;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      title={t("adminPacks.title")}
      description={t("adminPacks.subtitle")}
      loadingLabel={t("common.loading")}
    >
      {!allowed ? (
        <EmptyState
          className="mt-section-gap"
          title={t("admin.denied")}
          description={t("admin.deniedDesc")}
          action={{ label: t("classement.backToDashboard"), href: "/dashboard" }}
        />
      ) : (
        <div className="mt-section-gap flex flex-col gap-section-gap" data-admin-packs>
          {/* Search & Group Filter Toolbar */}
          <Card className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Input
                id="admin-packs-search"
                label={t("adminPacks.searchLabel")}
                placeholder={t("adminPacks.searchPh")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <div className="flex flex-col justify-end gap-2">
                <span className="text-meta font-medium text-text-secondary">
                  {t("adminPacks.groupLabel")}
                </span>
                <div className="flex flex-wrap gap-2">
                  {(["all", "annales", "externat", "residanat"] as const).map((g) => {
                    const active = groupFilter === g;
                    const labelKey =
                      g === "all"
                        ? "adminPacks.filterAll"
                        : g === "annales"
                          ? "adminPacks.groupAnnales"
                          : g === "externat"
                            ? "adminPacks.groupExternat"
                            : "adminPacks.groupResidanat";
                    return (
                      <button
                        key={g}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setGroupFilter(g)}
                        className={cx(
                          "min-h-touch-target rounded-pill border px-3.5 text-meta font-semibold transition",
                          active
                            ? "border-accent-primary bg-accent-primary text-white"
                            : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                        )}
                      >
                        {t(labelKey)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-meta text-text-secondary">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={showExternatFaculties}
                  onChange={(e) => setShowExternatFaculties(e.target.checked)}
                  className="size-4 accent-accent-primary"
                />
                <span>{t("adminPacks.showExternatFaculties")}</span>
              </label>
              {defaults ? (
                <span className="text-caption tabular-nums text-text-tertiary">
                  {t("adminPacks.globalDefaultsSummary", {
                    m: defaults.monthly ?? "—",
                    s: defaults.semester ?? "—",
                    a: defaults.annual ?? "—",
                  })}
                </span>
              ) : null}
            </div>
          </Card>

          {isLoading && !data ? (
            <div className="flex flex-col gap-3" aria-busy="true">
              <LoadingSkeleton className="h-32 w-full rounded-card" />
              <LoadingSkeleton className="h-32 w-full rounded-card" />
            </div>
          ) : null}

          {error ? <ErrorState message={error} onRetry={refetch} /> : null}

          {data && grouped.length === 0 ? (
            <EmptyState
              title={t("adminPacks.empty")}
              description={t("adminPacks.emptyDesc")}
              action={{
                label: t("adminPacks.reset"),
                onClick: () => {
                  setSearch("");
                  setGroupFilter("all");
                },
              }}
            />
          ) : null}

          {grouped.map((group) => (
            <section key={group.key} className="flex flex-col gap-3">
              <h2 className="font-display text-h3 font-semibold text-text-primary">
                {group.title} ({group.rows.length})
              </h2>
              <Card className="overflow-x-auto p-0">
                <table className="w-full min-w-[54rem] text-left text-meta">
                  <thead>
                    <tr className="border-b border-border bg-surface-2/60 text-caption font-semibold uppercase tracking-wide text-text-secondary">
                      <th scope="col" className="px-4 py-3">{t("adminPacks.colPack")}</th>
                      <th scope="col" className="px-4 py-3">{t("adminPacks.colAccess")}</th>
                      <th scope="col" className="px-4 py-3">{t("adminPacks.colMonthly")}</th>
                      <th scope="col" className="px-4 py-3">{t("adminPacks.colSemester")}</th>
                      <th scope="col" className="px-4 py-3">{t("adminPacks.colAnnual")}</th>
                      <th scope="col" className="px-4 py-3 text-right">{t("adminPacks.colActions")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {group.rows.map((row) => {
                      const draft = drafts[row.configKey] ?? {
                        accessMode: row.accessMode,
                        monthly: row.priceMonthlyJetons !== null ? String(row.priceMonthlyJetons) : "",
                        semester: row.priceSemesterJetons !== null ? String(row.priceSemesterJetons) : "",
                        annual: row.priceAnnualJetons !== null ? String(row.priceAnnualJetons) : "",
                      };
                      const isBusy = savingKey === row.configKey;
                      const isSaved = Boolean(savedKeys[row.configKey]);

                      return (
                        <tr key={row.configKey} data-pack-row={row.configKey} className="align-middle">
                          <td className="px-4 py-3">
                            <div className="flex flex-col gap-0.5">
                              <span className="font-semibold text-text-primary">{row.label}</span>
                              <div className="flex flex-wrap items-center gap-2 text-caption text-text-tertiary">
                                <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-text-secondary">
                                  {row.configKey}
                                </code>
                                <span className="tabular-nums">
                                  {row.questionCount.toLocaleString()} QCM
                                </span>
                                {row.isCustomized ? (
                                  <span className="rounded-pill border border-accent-primary/40 bg-accent-primary/10 px-2 py-0.5 font-semibold text-accent-soft">
                                    {t("adminPacks.customizedBadge")}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="inline-flex rounded-pill border border-border bg-surface-2 p-0.5">
                              {(["free", "premium", "hidden"] as const).map((mode) => {
                                const selected = draft.accessMode === mode;
                                const modeLabel =
                                  mode === "free"
                                    ? t("adminPacks.modeFree")
                                    : mode === "premium"
                                      ? t("adminPacks.modePremium")
                                      : t("adminPacks.modeHidden");
                                return (
                                  <button
                                    key={mode}
                                    type="button"
                                    aria-pressed={selected}
                                    disabled={isBusy}
                                    onClick={() => updateDraft(row.configKey, { accessMode: mode })}
                                    className={cx(
                                      "rounded-pill px-2.5 py-1 text-caption font-semibold transition",
                                      selected
                                        ? mode === "free"
                                          ? "bg-success text-white"
                                          : mode === "hidden"
                                            ? "bg-danger text-white"
                                            : "bg-accent-primary text-white"
                                        : "text-text-secondary hover:text-text-primary"
                                    )}
                                  >
                                    {modeLabel}
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              min={1}
                              max={100000}
                              aria-label={`${row.configKey} ${t("adminPacks.colMonthly")}`}
                              placeholder={
                                defaults?.monthly != null
                                  ? t("adminPacks.defaultPh", { n: defaults.monthly })
                                  : "—"
                              }
                              value={draft.monthly}
                              disabled={isBusy}
                              onChange={(e) => updateDraft(row.configKey, { monthly: e.target.value })}
                              className="w-28 rounded-input border border-border bg-surface-1 px-2.5 py-1.5 text-meta tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              min={1}
                              max={100000}
                              aria-label={`${row.configKey} ${t("adminPacks.colSemester")}`}
                              placeholder={
                                defaults?.semester != null
                                  ? t("adminPacks.defaultPh", { n: defaults.semester })
                                  : "—"
                              }
                              value={draft.semester}
                              disabled={isBusy}
                              onChange={(e) => updateDraft(row.configKey, { semester: e.target.value })}
                              className="w-28 rounded-input border border-border bg-surface-1 px-2.5 py-1.5 text-meta tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              min={1}
                              max={100000}
                              aria-label={`${row.configKey} ${t("adminPacks.colAnnual")}`}
                              placeholder={
                                defaults?.annual != null
                                  ? t("adminPacks.defaultPh", { n: defaults.annual })
                                  : "—"
                              }
                              value={draft.annual}
                              disabled={isBusy}
                              onChange={(e) => updateDraft(row.configKey, { annual: e.target.value })}
                              className="w-28 rounded-input border border-border bg-surface-1 px-2.5 py-1.5 text-meta tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
                            />
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center justify-end gap-2">
                              <Button
                                type="button"
                                size="sm"
                                disabled={isBusy}
                                onClick={() => void saveRow(row)}
                              >
                                {isBusy
                                  ? t("adminPacks.saving")
                                  : isSaved
                                    ? t("adminPacks.savedShort")
                                    : t("adminPacks.save")}
                              </Button>
                              {row.isCustomized ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={isBusy}
                                  onClick={() => void resetRow(row)}
                                >
                                  {t("adminPacks.reset")}
                                </Button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Card>
            </section>
          ))}
        </div>
      )}
    </PageShell>
  );
}
