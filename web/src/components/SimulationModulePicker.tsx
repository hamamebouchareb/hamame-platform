"use client";

import { useMemo, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { cx } from "@/lib/cx";

export interface SelectableModuleItem {
  id: string;
  name: string;
  subtitle?: string;
}

export function SimulationModulePicker({
  modules,
  selectedIds,
  onChange,
  isLoading = false,
  label,
}: {
  modules: SelectableModuleItem[];
  selectedIds: string[];
  onChange: (nextIds: string[]) => void;
  isLoading?: boolean;
  label?: string;
}) {
  const { t } = useLanguage();
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return modules;
    return modules.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.subtitle && m.subtitle.toLowerCase().includes(q))
    );
  }, [modules, search]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  function toggleModule(id: string) {
    if (selectedSet.has(id)) {
      onChange(selectedIds.filter((item) => item !== id));
    } else if (selectedIds.length < 30) {
      onChange([...selectedIds, id]);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-meta font-medium text-text-secondary">
          {label ?? t("sims.builder.modulesLabel")}
          {selectedIds.length > 0 ? ` (${selectedIds.length})` : ""}
        </span>
        {selectedIds.length > 0 ? (
          <button
            type="button"
            onClick={() => onChange([])}
            className="text-caption font-semibold text-accent-soft transition hover:underline"
          >
            {t("sims.builder.clearModules")}
          </button>
        ) : null}
      </div>

      {modules.length > 8 ? (
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("sims.builder.searchModulesPh")}
          className="min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-3 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent-primary focus:outline-none"
        />
      ) : null}

      {isLoading ? (
        <p className="text-caption text-text-tertiary">{t("common.loading")}</p>
      ) : (
        <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto py-0.5">
          <button
            type="button"
            onClick={() => onChange([])}
            className={cx(
              "rounded-pill border px-3 py-1.5 text-caption font-semibold transition duration-150",
              selectedIds.length === 0
                ? "border-accent-primary bg-accent-primary text-on-accent"
                : "border-border bg-surface-1 text-text-secondary hover:border-border-strong hover:text-text-primary"
            )}
          >
            {t("sims.builder.allModules")}
          </button>

          {filtered.map((mod) => {
            const active = selectedSet.has(mod.id);
            return (
              <button
                key={mod.id}
                type="button"
                onClick={() => toggleModule(mod.id)}
                className={cx(
                  "rounded-pill border px-3 py-1.5 text-caption font-medium transition duration-150",
                  active
                    ? "border-accent-secondary bg-accent-secondary text-on-accent"
                    : "border-border bg-surface-1 text-text-secondary hover:border-border-strong hover:text-text-primary"
                )}
              >
                {mod.name}
                {mod.subtitle ? (
                  <span className="ml-1 opacity-75">· {mod.subtitle}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
