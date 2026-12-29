"use client";

import { useEffect, useMemo, useState } from "react";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingSkeleton,
  PageShell,
  PaginationControls,
  useToast,
} from "@/components";
import { Input, Select } from "@/components/Field";
import type { Faculty, Year } from "@/lib/types";

type EffectiveStatus = "active" | "redeemed" | "expired" | "revoked";

interface ActivationCodeRow {
  id: string;
  code: string;
  status: EffectiveStatus;
  rawStatus?: string;
  durationDays: number;
  amountDzd: number;
  note: string | null;
  batchLabel: string | null;
  faculty: string;
  facultyId: string;
  year: string;
  yearId: string;
  issuedBy: string | null;
  issuedAt: string;
  expiresAt: string | null;
  redeemedBy: string | null;
  redeemedByEmail: string | null;
  redeemedAt: string | null;
}

interface GeneratedCodeRow {
  id: string;
  code: string;
  status: string;
  effectiveStatus: string;
  durationDays: number;
  amountDzd: number;
  note: string | null;
  batchLabel: string | null;
  expiresAt: string | null;
  faculty: string;
  year: string;
  issuedAt: string;
}

interface CodesSummary {
  total: number;
  active: number;
  redeemed: number;
  expired: number;
  revoked: number;
  totalRedeemedDzd: number;
  batches: string[];
}

interface CodesResponse {
  activationCodes: ActivationCodeRow[];
  summary?: CodesSummary;
  pagination: { page: number; limit: number; total: number };
}

type CodeFaculty = Pick<Faculty, "id" | "name" | "slug" | "rolloutStatus">;

const CODES_PAGE_SIZE = 25;

const DURATION_PRESETS = [
  { days: 7, labelFr: "7j", labelEn: "7d" },
  { days: 30, labelFr: "30j (1 mois)", labelEn: "30d (1 mo)" },
  { days: 90, labelFr: "90j (3 mois)", labelEn: "90d (3 mo)" },
  { days: 180, labelFr: "180j (6 mois)", labelEn: "180d (6 mo)" },
  { days: 365, labelFr: "365j (1 an)", labelEn: "365d (1 yr)" },
] as const;

const QUANTITY_PRESETS = [1, 5, 10, 25] as const;
const EXPIRY_PRESETS = [0, 7, 30, 90] as const;

function canSeeCodes(roles: string[] | undefined): boolean {
  if (!roles) return false;
  return roles.includes("support_agent") || roles.includes("admin") || roles.includes("super_admin");
}

function isValidPremiumYearLabel(label: string): boolean {
  const trimmed = label.trim();
  if (!trimmed) return false;
  return (
    /^r[ée]sidanat$/i.test(trimmed) ||
    /^year\s*[1-6]$/i.test(trimmed) ||
    /^[1-6]\s*(?:ère|ere|ème|eme|e)?\s*ann[ée]e$/i.test(trimmed)
  );
}

function toDatetimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function csvEscape(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const lines = [headers.map(csvEscape).join(","), ...rows.map((r) => r.map(csvEscape).join(","))];
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function AdminCodesPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t, lang } = useLanguage();
  const toast = useToast();
  const locale = lang === "en" ? "en-GB" : "fr-FR";

  const canFetch = isHydrated && !!user;
  const allowed = canSeeCodes(user?.roles);
  const isAdmin = !!user?.roles?.some((r) => r === "admin" || r === "super_admin");

  // Filter state
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [facultyFilter, setFacultyFilter] = useState<string>("");
  const [batchFilter, setBatchFilter] = useState<string>("");
  const [searchInput, setSearchInput] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const listPath = canFetch
    ? `/admin/activation-codes?${new URLSearchParams({
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(facultyFilter ? { facultyId: facultyFilter } : {}),
        ...(batchFilter ? { batchLabel: batchFilter } : {}),
        ...(debouncedSearch ? { search: debouncedSearch } : {}),
        page: String(page),
        limit: String(CODES_PAGE_SIZE),
      }).toString()}`
    : null;

  const { data, error, isLoading, refetch } = useApiResource<CodesResponse>(allowed ? listPath : null);
  useEffect(() => {
    if (!canFetch || !allowed) return;
    invalidateApiResourceCache("/admin/activation-codes");
    refetch();
  }, [canFetch, allowed, statusFilter, facultyFilter, batchFilter, debouncedSearch, page, refetch]);
  const { data: facultiesData } = useApiResource<{ faculties: CodeFaculty[] }>(
    canFetch && allowed ? (isAdmin ? "/admin/faculties" : "/faculties") : null
  );

  const totalPages = data ? Math.max(1, Math.ceil(data.pagination.total / data.pagination.limit)) : 1;

  // Issue form state
  const [facultyId, setFacultyId] = useState("");
  const [yearId, setYearId] = useState("");
  const [durationDays, setDurationDays] = useState<number>(30);
  const [quantity, setQuantity] = useState<number>(1);
  const [amountDzd, setAmountDzd] = useState<string>("0");
  const [batchLabel, setBatchLabel] = useState("");
  const [note, setNote] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [confirmingIssue, setConfirmingIssue] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [generatedCodes, setGeneratedCodes] = useState<GeneratedCodeRow[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Revoke state
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [confirmingRevokeBatch, setConfirmingRevokeBatch] = useState(false);
  const [revokingBatch, setRevokingBatch] = useState(false);
  const [revokeBatchError, setRevokeBatchError] = useState<string | null>(null);

  const yearsPath = facultyId
    ? isAdmin
      ? `/admin/faculties/${facultyId}/years`
      : `/faculties/${facultyId}/years`
    : null;
  const { data: yearsData } = useApiResource<{ years: Year[] }>(canFetch && facultyId ? yearsPath : null);

  const faculties = useMemo(
    () => (facultiesData?.faculties ?? []).filter((f) => f.slug !== "medicine"),
    [facultiesData]
  );
  const years = useMemo(
    () => (yearsData?.years ?? []).filter((y) => isValidPremiumYearLabel(y.label)),
    [yearsData]
  );
  const rows = useMemo(() => data?.activationCodes ?? [], [data]);
  const visibleRows = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    if (!q) return rows;
    const compactQ = q.replace(/\s+/g, "");
    return rows.filter((row) => {
      const haystack = [
        row.code,
        row.redeemedByEmail ?? "",
        row.redeemedBy ?? "",
        row.note ?? "",
        row.batchLabel ?? "",
        row.faculty,
        row.year,
        row.issuedBy ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q) || row.code.toLowerCase().replace(/\s+/g, "").includes(compactQ);
    });
  }, [rows, searchInput]);
  const summary = data?.summary;
  const batches = summary?.batches ?? [];

  const selectedFacultyObj = useMemo(() => faculties.find((f) => f.id === facultyId) ?? null, [faculties, facultyId]);
  const selectedYearObj = useMemo(() => years.find((y) => y.id === yearId) ?? null, [years, yearId]);

  const parsedAmount = useMemo(() => {
    const n = Number(amountDzd);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }, [amountDzd]);

  const minDatetimeLocal = useMemo(() => toDatetimeLocalValue(new Date()), []);

  const hasActiveInSelectedBatch = useMemo(
    () => isAdmin && Boolean(batchFilter) && rows.some((r) => r.status === "active"),
    [isAdmin, batchFilter, rows]
  );

  function formatDate(iso: string | null): string {
    if (!iso) return "—";
    return new Date(iso).toLocaleDateString(locale, {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  }

  function formatAmount(amount: number): string {
    if (!amount || amount <= 0) return t("admin.codesFreeGift");
    return `${amount.toLocaleString(locale)} DA`;
  }

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      toast.error({ title: t("auth.genericError") });
    }
  }

  function applyExpiryPreset(days: number) {
    if (days === 0) {
      setExpiresAt("");
      return;
    }
    const d = new Date();
    d.setDate(d.getDate() + days);
    setExpiresAt(toDatetimeLocalValue(d));
  }

  function handleDownloadGeneratedCsv() {
    if (generatedCodes.length === 0) return;
    downloadCsv(
      `hamame-activation-codes-${new Date().toISOString().slice(0, 10)}.csv`,
      ["code", "pack", "duration_days", "amount_dzd", "batch", "note", "expires_at"],
      generatedCodes.map((c) => [
        c.code,
        `${c.faculty} — ${c.year}`,
        c.durationDays,
        c.amountDzd,
        c.batchLabel ?? "",
        c.note ?? "",
        c.expiresAt ?? "",
      ])
    );
  }

  function handleExportFilteredCsv() {
    if (rows.length === 0) return;
    downloadCsv(
      `hamame-codes-export-${new Date().toISOString().slice(0, 10)}.csv`,
      ["code", "status", "pack", "duration_days", "amount_dzd", "batch", "note", "expires_at", "redeemed_by", "redeemed_email", "redeemed_at"],
      rows.map((r) => [
        r.code,
        r.status,
        `${r.faculty} — ${r.year}`,
        r.durationDays,
        r.amountDzd,
        r.batchLabel ?? "",
        r.note ?? "",
        r.expiresAt ?? "",
        r.redeemedBy ?? "",
        r.redeemedByEmail ?? "",
        r.redeemedAt ?? "",
      ])
    );
  }

  async function handleIssue() {
    setIssueError(null);
    setIssuing(true);
    try {
      const clampedDuration = Math.min(730, Math.max(1, Math.floor(durationDays || 30)));
      const clampedQty = Math.min(100, Math.max(1, Math.floor(quantity || 1)));
      const res = await apiFetch<{
        activationCode: GeneratedCodeRow;
        activationCodes?: GeneratedCodeRow[];
      }>("/admin/activation-codes", {
        method: "POST",
        body: JSON.stringify({
          facultyId,
          yearId,
          durationDays: clampedDuration,
          quantity: clampedQty,
          amountDzd: parsedAmount,
          ...(batchLabel.trim() ? { batchLabel: batchLabel.trim() } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
        }),
      });
      const list = res.activationCodes && res.activationCodes.length > 0 ? res.activationCodes : [res.activationCode];
      setGeneratedCodes(list);
      setConfirmingIssue(false);
      setPage(1);
      invalidateApiResourceCache("/admin/activation-codes");
      refetch();
      toast.success({ title: t("admin.codesIssuedOnce") });
    } catch (err) {
      setIssueError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setIssuing(false);
    }
  }

  async function handleRevoke(id: string) {
    setRevokeError(null);
    try {
      await apiFetch(`/admin/activation-codes/${id}/revoke`, { method: "POST" });
      setRevokingId(null);
      invalidateApiResourceCache("/admin/activation-codes");
      refetch();
    } catch (err) {
      setRevokeError(err instanceof ApiError ? err.message : t("auth.genericError"));
    }
  }

  async function handleRevokeBatch() {
    if (!batchFilter) return;
    setRevokeBatchError(null);
    setRevokingBatch(true);
    try {
      const res = await apiFetch<{ batchLabel: string; revokedCount: number }>(
        "/admin/activation-codes/revoke-batch",
        {
          method: "POST",
          body: JSON.stringify({ batchLabel: batchFilter }),
        }
      );
      setConfirmingRevokeBatch(false);
      invalidateApiResourceCache("/admin/activation-codes");
      refetch();
      toast.success({
        title: t("admin.codesRevokeBatchSuccess", {
          count: String(res.revokedCount),
          batch: res.batchLabel,
        }),
      });
    } catch (err) {
      setRevokeBatchError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setRevokingBatch(false);
    }
  }

  function statusBadgeClasses(status: EffectiveStatus): string {
    switch (status) {
      case "active":
        return "border-success/30 bg-success/10 text-success";
      case "redeemed":
        return "border-accent-primary/30 bg-accent-primary/10 text-accent-soft";
      case "expired":
        return "border-warning/30 bg-warning/10 text-warning";
      case "revoked":
        return "border-danger/30 bg-danger/10 text-danger";
    }
  }

  function statusLabel(status: EffectiveStatus): string {
    switch (status) {
      case "active":
        return t("admin.codesStatusActive");
      case "redeemed":
        return t("admin.codesStatusRedeemed");
      case "expired":
        return t("admin.codesStatusExpired");
      case "revoked":
        return t("admin.codesStatusRevoked");
    }
  }

  const issueConfirmDescription = t("admin.codesIssueSummaryDetailed", {
    pack: `${selectedFacultyObj?.name ?? "—"} — ${selectedYearObj?.label ?? "—"}`,
    qty: String(Math.min(100, Math.max(1, Math.floor(quantity || 1)))),
    days: String(Math.min(730, Math.max(1, Math.floor(durationDays || 30)))),
    amount: formatAmount(parsedAmount),
    batch: batchLabel.trim() || t("admin.codesNone"),
    expiry: expiresAt ? formatDate(new Date(expiresAt).toISOString()) : t("admin.codesNoExpiry"),
  });

  const kpiItems: Array<{
    key: string;
    label: string;
    value: number;
    accentClass: string;
  }> = [
    { key: "", label: t("admin.codesKpiTotal"), value: summary?.total ?? 0, accentClass: "text-text-primary" },
    { key: "active", label: t("admin.codesKpiActive"), value: summary?.active ?? 0, accentClass: "text-success" },
    { key: "redeemed", label: t("admin.codesKpiRedeemed"), value: summary?.redeemed ?? 0, accentClass: "text-accent-soft" },
    { key: "expired", label: t("admin.codesKpiExpired"), value: summary?.expired ?? 0, accentClass: "text-warning" },
    { key: "revoked", label: t("admin.codesKpiRevoked"), value: summary?.revoked ?? 0, accentClass: "text-danger" },
  ];

  const statusPills: Array<{ key: string; label: string }> = [
    { key: "", label: t("admin.codesAll") },
    { key: "active", label: t("admin.codesStatusActive") },
    { key: "redeemed", label: t("admin.codesStatusRedeemed") },
    { key: "expired", label: t("admin.codesStatusExpired") },
    { key: "revoked", label: t("admin.codesStatusRevoked") },
  ];

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      back={{ href: "/dashboard", label: t("auth.back") }}
      title={t("admin.codes")}
      loadingLabel={t("common.loading")}
    >
      {!allowed ? (
        <EmptyState
          title={t("admin.denied")}
          description={t("admin.deniedDesc")}
          action={{ label: t("classement.backToDashboard"), href: "/dashboard" }}
        />
      ) : (
        <div className="mt-section-gap flex flex-col gap-section-gap overflow-x-clip pb-24">
          {/* KPI Strip + Revenue Pill */}
          <section aria-label={t("admin.codes")} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-meta text-text-secondary">{t("admin.codesScopeNote")}</p>
              <div className="inline-flex min-h-touch-target items-center gap-2 rounded-pill border border-border bg-surface-2 px-4 py-1.5 text-meta font-semibold text-text-primary">
                <span className="text-text-tertiary">{t("admin.codesRevenueLabel")} :</span>
                <span className="text-success">
                  {(summary?.totalRedeemedDzd ?? 0).toLocaleString(locale)} DA
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {kpiItems.map((item) => {
                const selected = statusFilter === item.key;
                return (
                  <button
                    key={item.key || "all"}
                    type="button"
                    onClick={() => {
                      setStatusFilter(item.key);
                      setPage(1);
                    }}
                    className={cx(
                      "flex min-h-touch-target flex-col items-start justify-between rounded-card border bg-surface-1 p-4 text-left transition duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                      selected
                        ? "border-accent-primary bg-surface-2 shadow-glow-primary"
                        : "border-border hover:border-border-strong hover:bg-surface-2"
                    )}
                  >
                    <span className="text-meta font-medium text-text-secondary">{item.label}</span>
                    <span className={cx("mt-1 font-display text-kpi font-bold", item.accentClass)}>
                      {item.value.toLocaleString(locale)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Generate Codes Card */}
          <Card>
            <h2 className="font-display text-h3 font-semibold text-text-primary">{t("admin.codesIssue")}</h2>

            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <Select
                id="admin-code-faculty"
                label={t("admin.codesFaculty")}
                value={facultyId}
                onChange={(e) => {
                  setFacultyId(e.target.value);
                  setYearId("");
                }}
              >
                <option value="">{t("admin.codesChoose")}</option>
                {faculties.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                    {f.rolloutStatus === "planned" ? ` — ${t("admin.hiddenFacultyTag")}` : ""}
                  </option>
                ))}
              </Select>

              <Select
                id="admin-code-year"
                label={t("admin.codesYear")}
                value={yearId}
                onChange={(e) => setYearId(e.target.value)}
                disabled={!facultyId}
              >
                <option value="">{t("admin.codesChoose")}</option>
                {years.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label}
                  </option>
                ))}
              </Select>
            </div>

            {/* Duration Presets + Custom */}
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="md:col-span-2">
                <span className="block text-meta font-medium text-text-secondary">{t("admin.codesDuration")}</span>
                <div className="mt-2 flex flex-wrap gap-2">
                  {DURATION_PRESETS.map((preset) => {
                    const active = durationDays === preset.days;
                    return (
                      <button
                        key={preset.days}
                        type="button"
                        onClick={() => setDurationDays(preset.days)}
                        className={cx(
                          "inline-flex min-h-touch-target items-center rounded-pill border px-3.5 py-1.5 text-meta font-medium transition duration-150",
                          active
                            ? "border-accent-primary bg-accent-primary text-on-accent"
                            : "border-border bg-surface-2 text-text-primary hover:border-border-strong hover:bg-surface-3"
                        )}
                      >
                        {lang === "en" ? preset.labelEn : preset.labelFr}
                      </button>
                    );
                  })}
                </div>
              </div>
              <Input
                id="admin-code-duration"
                label={t("admin.codesDuration")}
                type="number"
                min={1}
                max={730}
                value={String(durationDays)}
                onChange={(e) => setDurationDays(Number(e.target.value) || 0)}
              />
            </div>

            {/* Quantity + Amount */}
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <Input
                  id="admin-code-quantity"
                  label={t("admin.codesQuantity")}
                  type="number"
                  min={1}
                  max={100}
                  value={String(quantity)}
                  onChange={(e) => setQuantity(Number(e.target.value) || 0)}
                />
                <div className="mt-2 flex flex-wrap gap-2">
                  {QUANTITY_PRESETS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setQuantity(q)}
                      className={cx(
                        "inline-flex min-h-touch-target items-center rounded-pill border px-3.5 py-1 text-meta font-medium transition duration-150",
                        quantity === q
                          ? "border-accent-primary bg-accent-primary text-on-accent"
                          : "border-border bg-surface-2 text-text-primary hover:border-border-strong hover:bg-surface-3"
                      )}
                    >
                      ×{q}
                    </button>
                  ))}
                </div>
              </div>

              <Input
                id="admin-code-amount"
                label={t("admin.codesAmount")}
                type="number"
                min={0}
                max={500000}
                placeholder="1500"
                value={amountDzd}
                onChange={(e) => setAmountDzd(e.target.value)}
              />
            </div>

            {/* Batch Label + Note */}
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <Input
                id="admin-code-batch"
                label={t("admin.codesBatchLabel")}
                type="text"
                maxLength={80}
                placeholder={t("admin.codesBatchPlaceholder")}
                value={batchLabel}
                onChange={(e) => setBatchLabel(e.target.value)}
              />
              <Input
                id="admin-code-note"
                label={t("admin.codesNote")}
                type="text"
                maxLength={200}
                placeholder={t("admin.codesNotePlaceholder")}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>

            {/* Expiry + Presets */}
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 md:items-end">
              <Input
                id="admin-code-expiry"
                label={t("admin.codesExpiry")}
                type="datetime-local"
                min={minDatetimeLocal}
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                {EXPIRY_PRESETS.map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => applyExpiryPreset(days)}
                    className={cx(
                      "inline-flex min-h-touch-target items-center rounded-pill border px-3.5 py-1 text-meta font-medium transition duration-150",
                      days === 0 && !expiresAt
                        ? "border-accent-primary bg-accent-primary text-on-accent"
                        : "border-border bg-surface-2 text-text-primary hover:border-border-strong hover:bg-surface-3"
                    )}
                  >
                    {days === 0 ? t("admin.codesNoExpiry") : `+${days}${lang === "en" ? "d" : "j"}`}
                  </button>
                ))}
              </div>
            </div>

            {issueError && <ErrorState message={issueError} className="mt-4" />}

            <div className="mt-5 flex justify-end">
              <Button
                onClick={() => {
                  setIssueError(null);
                  setConfirmingIssue(true);
                }}
                disabled={!facultyId || !yearId || issuing || durationDays < 1 || quantity < 1}
                className="w-full sm:w-auto"
              >
                {t("admin.codesIssueConfirm")}
              </Button>
            </div>
          </Card>

          {/* Newly Generated Codes Success Panel */}
          {generatedCodes.length > 0 && (
            <Card className="border-success/50">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-body font-semibold text-success">{t("admin.codesIssuedOnce")}</p>
                  <p className="mt-0.5 text-meta text-text-secondary">
                    {generatedCodes[0]?.faculty} — {generatedCodes[0]?.year} ·{" "}
                    {t("admin.codesDurationDays", { days: String(generatedCodes[0]?.durationDays ?? 30) })} ·{" "}
                    {formatAmount(generatedCodes[0]?.amountDzd ?? 0)}
                    {generatedCodes[0]?.batchLabel ? ` · ${generatedCodes[0].batchLabel}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    onClick={() =>
                      void copyText(
                        generatedCodes.map((c) => c.code).join("\n"),
                        "copy-all"
                      )
                    }
                  >
                    {copiedKey === "copy-all" ? t("admin.codesCopied") : t("admin.codesCopyAll")}
                  </Button>
                  <Button onClick={handleDownloadGeneratedCsv}>{t("admin.codesDownloadCsv")}</Button>
                </div>
              </div>

              <ul className="mt-4 flex max-h-72 flex-col gap-2 overflow-y-auto pr-1">
                {generatedCodes.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-panel border border-border bg-surface-2 px-3 py-2"
                  >
                    <span className="break-all font-mono text-body text-text-primary">{item.code}</span>
                    <button
                      type="button"
                      onClick={() => void copyText(item.code, `gen-${item.id}`)}
                      className="inline-flex min-h-touch-target items-center rounded-pill border border-border bg-surface-1 px-3.5 text-meta font-medium text-text-primary transition hover:border-border-strong hover:bg-surface-3"
                    >
                      {copiedKey === `gen-${item.id}` ? t("admin.codesCopied") : t("admin.codesCopy")}
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {/* Filter Bar & List */}
          <section className="flex flex-col gap-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="font-display text-h3 font-semibold text-text-primary">{t("admin.codesList")}</h2>
              <div className="flex flex-wrap gap-2">
                {hasActiveInSelectedBatch && (
                  <button
                    type="button"
                    onClick={() => {
                      setRevokeBatchError(null);
                      setConfirmingRevokeBatch(true);
                    }}
                    className="inline-flex min-h-touch-target items-center justify-center rounded-control border border-danger/50 bg-danger/10 px-4 text-meta font-semibold text-danger transition hover:bg-danger/20"
                  >
                    {t("admin.codesRevokeBatch")}
                  </button>
                )}
                <Button variant="outline" onClick={handleExportFilteredCsv} disabled={rows.length === 0}>
                  {t("admin.codesExportCsv")}
                </Button>
              </div>
            </div>

            {/* Status Pills */}
            <div className="flex flex-wrap gap-2">
              {statusPills.map((pill) => {
                const active = statusFilter === pill.key;
                return (
                  <button
                    key={pill.key || "all"}
                    type="button"
                    onClick={() => {
                      setStatusFilter(pill.key);
                      setPage(1);
                    }}
                    className={cx(
                      "inline-flex min-h-touch-target items-center rounded-pill border px-4 py-1.5 text-meta font-medium transition duration-150",
                      active
                        ? "border-accent-primary bg-accent-primary text-on-accent"
                        : "border-border bg-surface-1 text-text-secondary hover:border-border-strong hover:bg-surface-2 hover:text-text-primary"
                    )}
                  >
                    {pill.label}
                  </button>
                );
              })}
            </div>

            {/* Search + Faculty + Batch Dropdowns */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <Input
                id="admin-codes-search"
                label={t("admin.codesSearchPlaceholder")}
                type="search"
                placeholder={t("admin.codesSearchPlaceholder")}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />

              <Select
                id="admin-code-filter-faculty"
                label={t("admin.codesFaculty")}
                value={facultyFilter}
                onChange={(e) => {
                  setFacultyFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">{t("admin.codesAll")}</option>
                {faculties.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Select>

              <Select
                id="admin-code-filter-batch"
                label={t("admin.codesBatchFilter")}
                value={batchFilter}
                onChange={(e) => {
                  setBatchFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">{t("admin.codesAllBatches")}</option>
                {batches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </Select>
            </div>

            {isLoading && <LoadingSkeleton className="h-24 w-full" ariaLabel={t("common.loading")} />}
            {error && <ErrorState message={error} onRetry={refetch} />}

            {!isLoading && !error && visibleRows.length === 0 && (
              <Card>
                <p className="text-meta text-text-secondary">{t("admin.codesEmpty")}</p>
              </Card>
            )}

            {!isLoading && !error && visibleRows.length > 0 && (
              <ul className="flex flex-col gap-3">
                {visibleRows.map((row) => (
                <Card as="li" key={row.id} className="flex flex-col gap-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="break-all font-mono text-body font-semibold text-text-primary">
                          {row.code}
                        </span>
                        <button
                          type="button"
                          onClick={() => void copyText(row.code, `row-${row.id}`)}
                          className="inline-flex min-h-touch-target items-center rounded-pill border border-border bg-surface-2 px-3 text-meta font-medium text-text-primary transition hover:border-border-strong hover:bg-surface-3"
                        >
                          {copiedKey === `row-${row.id}` ? t("admin.codesCopied") : t("admin.codesCopy")}
                        </button>
                        <span
                          className={cx(
                            "inline-flex items-center rounded-pill border px-2.5 py-0.5 text-caption font-semibold",
                            statusBadgeClasses(row.status)
                          )}
                        >
                          {statusLabel(row.status)}
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-text-secondary">
                        <span className="font-medium text-text-primary">
                          {row.faculty} — {row.year}
                        </span>
                        <span>·</span>
                        <span>{t("admin.codesDurationDays", { days: String(row.durationDays) })}</span>
                        <span>·</span>
                        <span className={row.amountDzd > 0 ? "font-semibold text-success" : "text-text-tertiary"}>
                          {formatAmount(row.amountDzd)}
                        </span>
                        {row.batchLabel && (
                          <span className="inline-flex items-center rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption font-medium text-text-primary">
                            {row.batchLabel}
                          </span>
                        )}
                      </div>

                      {row.note && (
                        <p className="mt-1.5 text-meta text-text-secondary">{row.note}</p>
                      )}

                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-text-tertiary">
                        <span>
                          {t("admin.codesIssuedBy", { name: row.issuedBy ?? "—" })} · {formatDate(row.issuedAt)}
                        </span>
                        {row.expiresAt && (
                          <span>{t("admin.codesExpiresOn", { date: formatDate(row.expiresAt) })}</span>
                        )}
                        {row.redeemedBy && (
                          <span className="text-accent-soft">
                            {t("admin.codesRedeemedBy", { name: row.redeemedBy })}
                            {row.redeemedByEmail ? ` (${row.redeemedByEmail})` : ""} · {formatDate(row.redeemedAt)}
                          </span>
                        )}
                      </div>
                    </div>

                    {row.status === "active" && (
                      <div className="shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setRevokeError(null);
                            setRevokingId(row.id);
                          }}
                          className="inline-flex min-h-touch-target w-full items-center justify-center rounded-control border border-danger/40 bg-danger/10 px-4 text-meta font-semibold text-danger transition hover:bg-danger/20 sm:w-auto"
                        >
                          {t("admin.codesRevoke")}
                        </button>
                      </div>
                    )}
                  </div>
                </Card>
              ))}
              </ul>
            )}

            {data && totalPages > 1 ? (
              <div className="mt-2">
                <PaginationControls
                  idPrefix="admin-codes"
                  page={page}
                  totalPages={totalPages}
                  disabled={isLoading}
                  onPageChange={setPage}
                />
              </div>
            ) : null}
          </section>

          {/* Confirm Dialogs */}
          <ConfirmDialog
            open={confirmingIssue}
            title={t("admin.codesIssue")}
            description={issueConfirmDescription}
            confirmLabel={t("admin.codesIssueConfirm")}
            cancelLabel={t("common.cancel")}
            isConfirming={issuing}
            confirmError={issueError}
            onConfirm={handleIssue}
            onCancel={() => setConfirmingIssue(false)}
          />

          <ConfirmDialog
            open={revokingId !== null}
            title={t("admin.codesRevoke")}
            description={t("admin.codesRevokeConfirm")}
            confirmLabel={t("admin.codesRevoke")}
            cancelLabel={t("common.cancel")}
            tone="danger"
            confirmError={revokeError}
            onConfirm={() => revokingId && handleRevoke(revokingId)}
            onCancel={() => {
              setRevokingId(null);
              setRevokeError(null);
            }}
          />

          <ConfirmDialog
            open={confirmingRevokeBatch}
            title={t("admin.codesRevokeBatchTitle", { batch: batchFilter })}
            description={t("admin.codesRevokeBatchConfirm", { batch: batchFilter })}
            confirmLabel={t("admin.codesRevoke")}
            cancelLabel={t("common.cancel")}
            tone="danger"
            isConfirming={revokingBatch}
            confirmError={revokeBatchError}
            onConfirm={handleRevokeBatch}
            onCancel={() => {
              setConfirmingRevokeBatch(false);
              setRevokeBatchError(null);
            }}
          />
        </div>
      )}
    </PageShell>
  );
}
