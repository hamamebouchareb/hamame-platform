"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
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
  Input,
  LoadingSkeleton,
  Modal,
  PageShell,
  Select,
  useToast,
} from "@/components";
import type { PackQuoteMember, PricingSettings } from "@/lib/types";

type PackAccessMode = "free" | "premium" | "hidden";
type PackGroup = "annales" | "externat" | "residanat";
type AdminTab = "packs" | "settings" | "promos" | "orders";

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
  inheritedFrom?: string | null;
  price1MonthDzd: number | null;
  price3MonthsDzd: number | null;
  price1YearDzd: number | null;
  defaultPrice1MonthDzd: number;
  defaultPrice3MonthsDzd: number;
  defaultPrice1YearDzd: number;
  isCustomized: boolean;
  questionCount: number;
  updatedAt: string | null;
}

interface AdminPacksResponse {
  defaultPrices: {
    externat: { "1m": number; "3m": number; "1y": number };
    residanat: { "1m": number; "3m": number; "1y": number };
    annales: { "1m": number; "3m": number; "1y": number };
  };
  pricingSettings: PricingSettings;
  packs: AdminPackRow[];
}

interface AdminPromoRow {
  id: string;
  code: string;
  type: "percent" | "fixed_dzd";
  value: number;
  isActive: boolean;
  expiresAt: string | null;
  maxUses: number | null;
  usedCount: number;
  onePerUser: boolean;
  allowedPackSlugs: string[] | null;
  allowedDurations: string[] | null;
  createdAt: string;
}

interface AdminOrderRow {
  id: string;
  orderRef: string;
  userId: string;
  userName: string | null;
  userEmail: string | null;
  packSlug: string;
  facultyName: string | null;
  yearLabel: string | null;
  duration: string;
  paymentMethod: string;
  originalPriceDzd: number;
  discountDzd: number;
  finalPriceDzd: number;
  discountReason: string | null;
  promoCode: string | null;
  referralCode: string | null;
  referrerName: string | null;
  groupMemberEmails: PackQuoteMember[] | null;
  hasReceipt: boolean;
  status: "pending" | "approved" | "rejected";
  decisionNote: string | null;
  decidedBy: string | null;
  createdAt: string;
  approvedAt: string | null;
}

interface DraftRow {
  accessMode: PackAccessMode;
  p1m: string;
  p3m: string;
  p1y: string;
}

function isAdminRole(roles: string[] | undefined): boolean {
  if (!roles) return false;
  return roles.includes("admin") || roles.includes("super_admin");
}

const DEFAULT_PRICING_SETTINGS: PricingSettings = {
  groupEnabled: true,
  groupMinSize: 4,
  groupDiscountPercent: 20,
  referralEnabled: true,
  referralDiscountPercent: 10,
  referralRewardDays: 15,
  referralRewardAiCredits: 20,
};

const NUMERIC_SETTING_KEYS = [
  "groupMinSize",
  "groupDiscountPercent",
  "referralDiscountPercent",
  "referralRewardDays",
  "referralRewardAiCredits",
] as const;
type NumericSettingKey = (typeof NUMERIC_SETTING_KEYS)[number];

// Mirrors updatePricingSettingsSchema in src/routes/admin.routes.ts.
const NUMERIC_SETTING_BOUNDS: Record<NumericSettingKey, { min: number; max: number }> = {
  groupMinSize: { min: 2, max: 50 },
  groupDiscountPercent: { min: 1, max: 90 },
  referralDiscountPercent: { min: 1, max: 90 },
  referralRewardDays: { min: 0, max: 365 },
  referralRewardAiCredits: { min: 0, max: 1000 },
};

const NUMERIC_SETTING_INPUT_IDS: Record<NumericSettingKey, string> = {
  groupMinSize: "settings-group-min",
  groupDiscountPercent: "settings-group-pct",
  referralDiscountPercent: "settings-ref-pct",
  referralRewardDays: "settings-ref-days",
  referralRewardAiCredits: "settings-ref-ai",
};

function settingsToNumDraft(s: PricingSettings): Record<NumericSettingKey, string> {
  return {
    groupMinSize: String(s.groupMinSize),
    groupDiscountPercent: String(s.groupDiscountPercent),
    referralDiscountPercent: String(s.referralDiscountPercent),
    referralRewardDays: String(s.referralRewardDays),
    referralRewardAiCredits: String(s.referralRewardAiCredits),
  };
}

function parseOptionalDzd(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 0 || n > 500_000) return "invalid";
  return n;
}

function rowToDraft(row: AdminPackRow): DraftRow {
  return {
    accessMode: row.accessMode,
    p1m: row.price1MonthDzd !== null ? String(row.price1MonthDzd) : "",
    p3m: row.price3MonthsDzd !== null ? String(row.price3MonthsDzd) : "",
    p1y: row.price1YearDzd !== null ? String(row.price1YearDzd) : "",
  };
}

function isRowDirty(row: AdminPackRow, draft: DraftRow | undefined): boolean {
  if (!draft) return false;
  const base = rowToDraft(row);
  return (
    draft.accessMode !== base.accessMode ||
    draft.p1m.trim() !== base.p1m ||
    draft.p3m.trim() !== base.p3m ||
    draft.p1y.trim() !== base.p1y
  );
}

export default function AdminPacksPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const toast = useToast();
  const canFetch = isHydrated && !!user;
  const allowed = isAdminRole(user?.roles);

  const [tab, setTab] = useState<AdminTab>("packs");

  // 1. Packs & DA Prices
  const { data, error, isLoading, refetch } = useApiResource<AdminPacksResponse>(
    canFetch && allowed ? "/admin/packs" : null
  );
  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState<"all" | PackGroup>("all");
  const [showExternatFaculties, setShowExternatFaculties] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, DraftRow>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [savedKeys, setSavedKeys] = useState<Record<string, boolean>>({});
  const prevServerPacksRef = useRef<Map<string, AdminPackRow>>(new Map());
  const forceSyncKeysRef = useRef<Set<string>>(new Set());

  // 2. Group & Referral Settings
  const [settingsDraft, setSettingsDraft] = useState<PricingSettings>(DEFAULT_PRICING_SETTINGS);
  // Numeric settings are edited as raw strings so clearing an input never
  // silently submits 0 (or snaps back to a default) — validated on save
  // against the same bounds as updatePricingSettingsSchema (admin.routes.ts).
  const [settingsNumDraft, setSettingsNumDraft] = useState<Record<NumericSettingKey, string>>(
    () => settingsToNumDraft(DEFAULT_PRICING_SETTINGS)
  );
  const [savingSettings, setSavingSettings] = useState(false);

  // 3. Promos CRUD
  const promosRes = useApiResource<{ promos: AdminPromoRow[] }>(
    canFetch && allowed ? "/admin/promos" : null
  );
  const [newCode, setNewCode] = useState("");
  const [newType, setNewType] = useState<"percent" | "fixed_dzd">("percent");
  const [newValue, setNewValue] = useState("15");
  const [newMaxUses, setNewMaxUses] = useState("");
  const [newOnePerUser, setNewOnePerUser] = useState(true);
  const [promoBusy, setPromoBusy] = useState(false);

  // 4. Orders Approval
  const [orderStatusFilter, setOrderStatusFilter] = useState<"pending" | "approved" | "rejected">("pending");
  const ordersRes = useApiResource<{ orders: AdminOrderRow[]; pagination?: { total: number } }>(
    canFetch && allowed ? `/admin/orders?status=${orderStatusFilter}` : null
  );
  const pendingOrdersRes = useApiResource<{ orders: AdminOrderRow[]; pagination?: { total: number } }>(
    canFetch && allowed ? "/admin/orders?status=pending&limit=1" : null
  );
  const pendingOrdersCount =
    pendingOrdersRes.data?.pagination?.total ??
    (orderStatusFilter === "pending"
      ? (ordersRes.data?.pagination?.total ?? ordersRes.data?.orders.length ?? 0)
      : 0);
  const [decidingOrderId, setDecidingOrderId] = useState<string | null>(null);
  // Optional decision note per pending order (sent as { decisionNote } and
  // included in the student's rejection notification).
  const [orderNotes, setOrderNotes] = useState<Record<string, string>>({});
  const [receiptModal, setReceiptModal] = useState<{ orderRef: string; url: string } | null>(null);
  const [loadingReceiptId, setLoadingReceiptId] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setDrafts((prev) => {
      const next: Record<string, DraftRow> = {};
      for (const p of data.packs) {
        const existingDraft = prev[p.configKey];
        const prevServerRow = prevServerPacksRef.current.get(p.configKey);
        const shouldForceSync = forceSyncKeysRef.current.has(p.configKey);
        const wasDirty =
          !shouldForceSync &&
          existingDraft !== undefined &&
          prevServerRow !== undefined &&
          isRowDirty(prevServerRow, existingDraft);
        next[p.configKey] = wasDirty ? existingDraft : rowToDraft(p);
      }
      return next;
    });
    prevServerPacksRef.current = new Map(data.packs.map((p) => [p.configKey, p]));
    forceSyncKeysRef.current.clear();
    if (data.pricingSettings) {
      setSettingsDraft(data.pricingSettings);
      setSettingsNumDraft(settingsToNumDraft(data.pricingSettings));
    }
  }, [data]);

  const dirtyRows = useMemo(
    () => (data?.packs ?? []).filter((row) => isRowDirty(row, drafts[row.configKey])),
    [data, drafts]
  );

  const packKpis = useMemo(() => {
    let free = 0;
    let premium = 0;
    let hidden = 0;
    for (const row of data?.packs ?? []) {
      const mode = drafts[row.configKey]?.accessMode ?? row.accessMode;
      if (mode === "free") free += 1;
      else if (mode === "hidden") hidden += 1;
      else premium += 1;
    }
    return { free, premium, hidden };
  }, [data, drafts]);

  function discardAllDrafts() {
    if (!data) return;
    const reset: Record<string, DraftRow> = {};
    for (const p of data.packs) {
      reset[p.configKey] = rowToDraft(p);
    }
    setDrafts(reset);
    setSavedKeys({});
  }

  function updateDraft(configKey: string, patch: Partial<DraftRow>) {
    setDrafts((prev) => {
      const current = prev[configKey] ?? {
        accessMode: "premium" as PackAccessMode,
        p1m: "",
        p3m: "",
        p1y: "",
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
    const draft = drafts[row.configKey] ?? rowToDraft(row);
    const p1m = parseOptionalDzd(draft.p1m);
    const p3m = parseOptionalDzd(draft.p3m);
    const p1y = parseOptionalDzd(draft.p1y);
    if (p1m === "invalid" || p3m === "invalid" || p1y === "invalid") {
      toast.error({ title: t("adminPacks.invalidPrice") });
      return;
    }

    setSavingKey(row.configKey);
    try {
      await apiFetch("/admin/packs", {
        method: "PUT",
        body: JSON.stringify({
          configKey: row.configKey,
          accessMode: draft.accessMode,
          price1MonthDzd: p1m,
          price3MonthsDzd: p3m,
          price1YearDzd: p1y,
        }),
      });
      toast.success({ title: t("adminPacks.saved", { key: row.configKey }) });
      forceSyncKeysRef.current.add(row.configKey);
      setSavedKeys((prev) => ({ ...prev, [row.configKey]: true }));
      invalidateApiResourceCache("/admin/packs");
      invalidateApiResourceCache("/packs");
      invalidateApiResourceCache("/subscriptions/me/entitlements");
      refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setSavingKey(null);
    }
  }

  async function saveAllDirty() {
    if (dirtyRows.length === 0) return;
    const items: Array<{
      configKey: string;
      accessMode: PackAccessMode;
      price1MonthDzd: number | null;
      price3MonthsDzd: number | null;
      price1YearDzd: number | null;
    }> = [];
    for (const row of dirtyRows) {
      const draft = drafts[row.configKey] ?? rowToDraft(row);
      const p1m = parseOptionalDzd(draft.p1m);
      const p3m = parseOptionalDzd(draft.p3m);
      const p1y = parseOptionalDzd(draft.p1y);
      if (p1m === "invalid" || p3m === "invalid" || p1y === "invalid") {
        toast.error({ title: t("adminPacks.invalidPrice") });
        return;
      }
      items.push({
        configKey: row.configKey,
        accessMode: draft.accessMode,
        price1MonthDzd: p1m,
        price3MonthsDzd: p3m,
        price1YearDzd: p1y,
      });
    }

    setSavingAll(true);
    try {
      await apiFetch("/admin/packs/bulk", {
        method: "PUT",
        body: JSON.stringify({ items }),
      });
      const nextSaved: Record<string, boolean> = {};
      for (const item of items) {
        forceSyncKeysRef.current.add(item.configKey);
        nextSaved[item.configKey] = true;
      }
      setSavedKeys((prev) => ({ ...prev, ...nextSaved }));
      toast.success({ title: t("adminPacks.bulkSaved", { count: items.length }) });
      invalidateApiResourceCache("/admin/packs");
      invalidateApiResourceCache("/packs");
      invalidateApiResourceCache("/subscriptions/me/entitlements");
      refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setSavingAll(false);
    }
  }

  async function resetRow(row: AdminPackRow) {
    setSavingKey(row.configKey);
    try {
      await apiFetch("/admin/packs", {
        method: "DELETE",
        body: JSON.stringify({ configKey: row.configKey }),
      });
      toast.success({ title: t("adminPacks.resetDone", { key: row.configKey }) });
      forceSyncKeysRef.current.add(row.configKey);
      invalidateApiResourceCache("/admin/packs");
      invalidateApiResourceCache("/packs");
      invalidateApiResourceCache("/subscriptions/me/entitlements");
      refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setSavingKey(null);
    }
  }

  async function savePricingSettings(e: FormEvent) {
    e.preventDefault();
    const parsed: Partial<Record<NumericSettingKey, number>> = {};
    for (const key of NUMERIC_SETTING_KEYS) {
      const raw = settingsNumDraft[key].trim();
      const n = Number(raw);
      const { min, max } = NUMERIC_SETTING_BOUNDS[key];
      if (!raw || !Number.isInteger(n) || n < min || n > max) {
        toast.error({ title: t("adminPacks.invalidSetting", { min: String(min), max: String(max) }) });
        document.getElementById(NUMERIC_SETTING_INPUT_IDS[key])?.focus();
        return;
      }
      parsed[key] = n;
    }
    setSavingSettings(true);
    try {
      await apiFetch("/admin/pricing-settings", {
        method: "PUT",
        body: JSON.stringify({
          groupEnabled: settingsDraft.groupEnabled,
          referralEnabled: settingsDraft.referralEnabled,
          ...parsed,
        }),
      });
      toast.success({ title: t("wal.adminSaved") });
      invalidateApiResourceCache("/admin/packs");
      invalidateApiResourceCache("/packs");
      invalidateApiResourceCache("/subscriptions/me/entitlements");
      refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setSavingSettings(false);
    }
  }

  async function createPromo(e: FormEvent) {
    e.preventDefault();
    if (!newCode.trim()) return;
    setPromoBusy(true);
    try {
      await apiFetch("/admin/promos", {
        method: "POST",
        body: JSON.stringify({
          code: newCode.trim().toUpperCase(),
          type: newType,
          value: Number(newValue),
          maxUses: newMaxUses.trim() ? Number(newMaxUses) : null,
          onePerUser: newOnePerUser,
          isActive: true,
        }),
      });
      setNewCode("");
      setNewMaxUses("");
      toast.success({ title: t("wal.adminSaved") });
      invalidateApiResourceCache("/admin/promos");
      promosRes.refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setPromoBusy(false);
    }
  }

  async function togglePromoActive(promo: AdminPromoRow) {
    setPromoBusy(true);
    try {
      await apiFetch(`/admin/promos/${promo.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !promo.isActive }),
      });
      invalidateApiResourceCache("/admin/promos");
      promosRes.refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setPromoBusy(false);
    }
  }

  async function deletePromo(promo: AdminPromoRow) {
    setPromoBusy(true);
    try {
      await apiFetch(`/admin/promos/${promo.id}`, { method: "DELETE" });
      toast.success({ title: t("wal.adminDone") });
      invalidateApiResourceCache("/admin/promos");
      promosRes.refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setPromoBusy(false);
    }
  }

  async function decideOrder(order: AdminOrderRow, action: "approve" | "reject") {
    setDecidingOrderId(order.id);
    const decisionNote = (orderNotes[order.id] ?? "").trim();
    try {
      await apiFetch(`/admin/orders/${order.id}/${action}`, {
        method: "POST",
        body: JSON.stringify({ decisionNote: decisionNote || null }),
      });
      setOrderNotes((prev) => {
        const copy = { ...prev };
        delete copy[order.id];
        return copy;
      });
      toast.success({ title: t("wal.adminDone") });
      invalidateApiResourceCache("/admin/orders");
      ordersRes.refetch();
      pendingOrdersRes.refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setDecidingOrderId(null);
    }
  }

  async function viewOrderReceipt(order: AdminOrderRow) {
    setLoadingReceiptId(order.id);
    try {
      const res = await apiFetch<{ url: string | null; note?: string }>(`/admin/orders/${order.id}/receipt`);
      if (res.url) {
        setReceiptModal({ orderRef: order.orderRef, url: res.url });
      } else {
        toast.info({ title: res.note ?? t("adminPacks.receiptLocalOnly") });
      }
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setLoadingReceiptId(null);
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
          {/* Top 4-Tab Bar */}
          <div role="tablist" className="flex flex-wrap gap-2">
            {(
              [
                { id: "packs", label: t("adminPacks.tabPacks") },
                { id: "settings", label: t("adminPacks.tabGroupReferral") },
                { id: "promos", label: t("adminPacks.tabPromos") },
                { id: "orders", label: t("adminPacks.tabOrders") },
              ] as const
            ).map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  data-admin-tab={item.id}
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={cx(
                    "inline-flex min-h-touch-target items-center gap-2 rounded-pill border px-4 text-meta font-semibold transition",
                    active
                      ? "border-accent-primary bg-accent-primary text-on-accent"
                      : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                  )}
                >
                  <span>{item.label}</span>
                  {item.id === "orders" && pendingOrdersCount > 0 ? (
                    <span
                      data-pending-orders-badge
                      className={cx(
                        "inline-flex min-w-5 items-center justify-center rounded-pill px-1.5 py-0.5 text-caption font-bold tabular-nums",
                        active ? "bg-white/20 text-on-accent" : "bg-danger text-white"
                      )}
                    >
                      {pendingOrdersCount}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* TAB 1: PACKS & TARIFS (DA) */}
          {tab === "packs" ? (
            <>
              {/* Live 4-Stat Summary KPI Strip */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-admin-packs-kpis>
                <Card className="flex flex-col gap-1 p-3.5">
                  <span className="text-caption font-medium text-text-secondary">
                    {t("adminPacks.kpiFree")}
                  </span>
                  <span className="font-display text-h2 font-bold tabular-nums text-success">
                    {packKpis.free}
                  </span>
                </Card>
                <Card className="flex flex-col gap-1 p-3.5">
                  <span className="text-caption font-medium text-text-secondary">
                    {t("adminPacks.kpiPremium")}
                  </span>
                  <span className="font-display text-h2 font-bold tabular-nums text-accent-primary">
                    {packKpis.premium}
                  </span>
                </Card>
                <Card className="flex flex-col gap-1 p-3.5">
                  <span className="text-caption font-medium text-text-secondary">
                    {t("adminPacks.kpiHidden")}
                  </span>
                  <span className="font-display text-h2 font-bold tabular-nums text-danger">
                    {packKpis.hidden}
                  </span>
                </Card>
                <button
                  type="button"
                  onClick={() => {
                    setOrderStatusFilter("pending");
                    setTab("orders");
                  }}
                  className="text-left transition hover:opacity-90"
                >
                  <Card
                    className={cx(
                      "flex h-full flex-col gap-1 p-3.5",
                      pendingOrdersCount > 0 ? "border-warning/50 bg-warning/5" : ""
                    )}
                  >
                    <span className="text-caption font-medium text-text-secondary">
                      {t("adminPacks.kpiPendingOrders")}
                    </span>
                    <span
                      className={cx(
                        "font-display text-h2 font-bold tabular-nums",
                        pendingOrdersCount > 0 ? "text-warning" : "text-text-primary"
                      )}
                    >
                      {pendingOrdersCount}
                    </span>
                  </Card>
                </button>
              </div>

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
                        em: defaults.externat["1m"],
                        e3: defaults.externat["3m"],
                        ey: defaults.externat["1y"],
                        rm: defaults.residanat["1m"],
                        r3: defaults.residanat["3m"],
                        ry: defaults.residanat["1y"],
                      })}
                    </span>
                  ) : null}
                </div>
              </Card>

              {isLoading && !data ? (
                <LoadingSkeleton className="h-40 w-full rounded-card" />
              ) : null}
              {error ? <ErrorState message={error} onRetry={refetch} /> : null}

              {grouped.map((group) => (
                <section key={group.key} className="flex flex-col gap-3">
                  <div>
                    <h2 className="font-display text-h3 font-semibold text-text-primary">
                      {group.title} ({group.rows.length})
                    </h2>
                    {group.key === "annales" ? (
                      <p className="mt-1 text-meta text-text-secondary">
                        {t("adminPacks.annalesExclusionNote")}
                      </p>
                    ) : null}
                  </div>

                  {/* Desktop Table (lg+) */}
                  <Card className="hidden overflow-x-auto p-0 lg:block">
                    <table className="w-full min-w-[58rem] text-left text-meta">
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
                          const draft = drafts[row.configKey] ?? rowToDraft(row);
                          const dirty = isRowDirty(row, draft);
                          const isBusy = savingAll || savingKey === row.configKey;
                          const isSaved = Boolean(savedKeys[row.configKey]) && !dirty;
                          const preview1m = Number(draft.p1m) || row.defaultPrice1MonthDzd;

                          return (
                            <tr
                              key={row.configKey}
                              data-pack-row={row.configKey}
                              className={cx("align-middle transition-colors", dirty ? "bg-accent-primary/5" : "")}
                            >
                              <td className="px-4 py-3">
                                <div className="flex flex-col gap-0.5">
                                  <span className="font-semibold text-text-primary">{row.label}</span>
                                  <div className="flex flex-wrap items-center gap-2 text-caption text-text-tertiary">
                                    <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-text-secondary">
                                      {row.configKey}
                                    </code>
                                    <span className="tabular-nums">{row.questionCount.toLocaleString()} QCM</span>
                                    {row.isCustomized ? (
                                      <span className="rounded-pill border border-accent-primary/40 bg-accent-primary/10 px-2 py-0.5 font-semibold text-accent-soft">
                                        {t("adminPacks.customizedBadge")}
                                      </span>
                                    ) : row.inheritedFrom ? (
                                      <span className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 font-medium text-text-secondary">
                                        {t("adminPacks.inheritedBadge")}
                                      </span>
                                    ) : null}
                                    {dirty ? (
                                      <span className="rounded-pill border border-warning/40 bg-warning/10 px-2 py-0.5 font-semibold text-warning">
                                        {t("adminPacks.unsavedBadge")}
                                      </span>
                                    ) : null}
                                  </div>
                                  {draft.accessMode === "free" ? (
                                    <span className="mt-1 text-caption font-medium text-success">
                                      {t("adminPacks.freePreviewLabel", { price: preview1m })}
                                    </span>
                                  ) : null}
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
                                  min={0}
                                  max={500000}
                                  aria-label={`${row.configKey} 1m`}
                                  placeholder={t("adminPacks.defaultPh", { n: row.defaultPrice1MonthDzd })}
                                  value={draft.p1m}
                                  disabled={isBusy}
                                  onChange={(e) => updateDraft(row.configKey, { p1m: e.target.value })}
                                  className="w-28 rounded-input border border-border bg-surface-1 px-2.5 py-1.5 text-meta tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
                                />
                              </td>
                              <td className="px-4 py-3">
                                <input
                                  type="number"
                                  min={0}
                                  max={500000}
                                  aria-label={`${row.configKey} 3m`}
                                  placeholder={t("adminPacks.defaultPh", { n: row.defaultPrice3MonthsDzd })}
                                  value={draft.p3m}
                                  disabled={isBusy}
                                  onChange={(e) => updateDraft(row.configKey, { p3m: e.target.value })}
                                  className="w-28 rounded-input border border-border bg-surface-1 px-2.5 py-1.5 text-meta tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
                                />
                              </td>
                              <td className="px-4 py-3">
                                <input
                                  type="number"
                                  min={0}
                                  max={500000}
                                  aria-label={`${row.configKey} 1y`}
                                  placeholder={t("adminPacks.defaultPh", { n: row.defaultPrice1YearDzd })}
                                  value={draft.p1y}
                                  disabled={isBusy}
                                  onChange={(e) => updateDraft(row.configKey, { p1y: e.target.value })}
                                  className="w-28 rounded-input border border-border bg-surface-1 px-2.5 py-1.5 text-meta tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
                                />
                              </td>
                              <td className="px-4 py-3 text-right">
                                <div className="inline-flex items-center justify-end gap-2">
                                  <Button
                                    type="button"
                                    size="sm"
                                    data-save-pack-btn={row.configKey}
                                    disabled={isBusy}
                                    onClick={() => void saveRow(row)}
                                  >
                                    {savingKey === row.configKey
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

                  {/* Mobile / Tablet Stacked Cards (< lg) */}
                  <div className="flex flex-col gap-3 lg:hidden">
                    {group.rows.map((row) => {
                      const draft = drafts[row.configKey] ?? rowToDraft(row);
                      const dirty = isRowDirty(row, draft);
                      const isBusy = savingAll || savingKey === row.configKey;
                      const isSaved = Boolean(savedKeys[row.configKey]) && !dirty;
                      const preview1m = Number(draft.p1m) || row.defaultPrice1MonthDzd;

                      return (
                        <Card
                          key={row.configKey}
                          data-pack-card={row.configKey}
                          className={cx(
                            "flex flex-col gap-3.5 p-4",
                            dirty ? "border-accent-primary/60 bg-accent-primary/5" : ""
                          )}
                        >
                          <div className="flex flex-col gap-1">
                            <span className="font-semibold text-text-primary">{row.label}</span>
                            <div className="flex flex-wrap items-center gap-2 text-caption text-text-tertiary">
                              <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-text-secondary">
                                {row.configKey}
                              </code>
                              <span className="tabular-nums">{row.questionCount.toLocaleString()} QCM</span>
                              {row.isCustomized ? (
                                <span className="rounded-pill border border-accent-primary/40 bg-accent-primary/10 px-2 py-0.5 font-semibold text-accent-soft">
                                  {t("adminPacks.customizedBadge")}
                                </span>
                              ) : row.inheritedFrom ? (
                                <span className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 font-medium text-text-secondary">
                                  {t("adminPacks.inheritedBadge")}
                                </span>
                              ) : null}
                              {dirty ? (
                                <span className="rounded-pill border border-warning/40 bg-warning/10 px-2 py-0.5 font-semibold text-warning">
                                  {t("adminPacks.unsavedBadge")}
                                </span>
                              ) : null}
                            </div>
                            {draft.accessMode === "free" ? (
                              <span className="mt-0.5 text-caption font-medium text-success">
                                {t("adminPacks.freePreviewLabel", { price: preview1m })}
                              </span>
                            ) : null}
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <span className="text-caption font-semibold uppercase tracking-wide text-text-secondary">
                              {t("adminPacks.colAccess")}
                            </span>
                            <div className="grid grid-cols-3 gap-1 rounded-pill border border-border bg-surface-2 p-1">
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
                                      "min-h-touch-target rounded-pill px-2 py-1.5 text-meta font-semibold transition",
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
                          </div>

                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                            <label className="flex flex-col gap-1">
                              <span className="text-caption font-medium text-text-secondary">
                                {t("adminPacks.colMonthly")}
                              </span>
                              <input
                                type="number"
                                min={0}
                                max={500000}
                                inputMode="numeric"
                                aria-label={`${row.configKey} 1m`}
                                placeholder={t("adminPacks.defaultPh", { n: row.defaultPrice1MonthDzd })}
                                value={draft.p1m}
                                disabled={isBusy}
                                onChange={(e) => updateDraft(row.configKey, { p1m: e.target.value })}
                                className="min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-3 py-2 text-[16px] tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
                              />
                            </label>
                            <label className="flex flex-col gap-1">
                              <span className="text-caption font-medium text-text-secondary">
                                {t("adminPacks.colSemester")}
                              </span>
                              <input
                                type="number"
                                min={0}
                                max={500000}
                                inputMode="numeric"
                                aria-label={`${row.configKey} 3m`}
                                placeholder={t("adminPacks.defaultPh", { n: row.defaultPrice3MonthsDzd })}
                                value={draft.p3m}
                                disabled={isBusy}
                                onChange={(e) => updateDraft(row.configKey, { p3m: e.target.value })}
                                className="min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-3 py-2 text-[16px] tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
                              />
                            </label>
                            <label className="flex flex-col gap-1">
                              <span className="text-caption font-medium text-text-secondary">
                                {t("adminPacks.colAnnual")}
                              </span>
                              <input
                                type="number"
                                min={0}
                                max={500000}
                                inputMode="numeric"
                                aria-label={`${row.configKey} 1y`}
                                placeholder={t("adminPacks.defaultPh", { n: row.defaultPrice1YearDzd })}
                                value={draft.p1y}
                                disabled={isBusy}
                                onChange={(e) => updateDraft(row.configKey, { p1y: e.target.value })}
                                className="min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-3 py-2 text-[16px] tabular-nums text-text-primary focus:border-accent-primary focus:outline-none"
                              />
                            </label>
                          </div>

                          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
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
                            <Button
                              type="button"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => void saveRow(row)}
                            >
                              {savingKey === row.configKey
                                ? t("adminPacks.saving")
                                : isSaved
                                  ? t("adminPacks.savedShort")
                                  : t("adminPacks.save")}
                            </Button>
                          </div>
                        </Card>
                      );
                    })}
                  </div>
                </section>
              ))}

              {/* Sticky Bulk Save Bar */}
              {dirtyRows.length > 0 ? (
                <div
                  data-admin-packs-dirty-bar
                  className="sticky bottom-4 z-30 flex flex-wrap items-center justify-between gap-3 rounded-card border border-accent-primary/40 bg-surface-1/95 px-4 py-3 shadow-lg backdrop-blur"
                >
                  <span className="text-meta font-semibold text-text-primary">
                    {dirtyRows.length === 1
                      ? t("adminPacks.unsavedOne")
                      : t("adminPacks.unsavedMany", { count: dirtyRows.length })}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={savingAll || savingKey !== null}
                      onClick={discardAllDrafts}
                    >
                      {t("adminPacks.discardAll")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      data-save-all-packs-btn
                      disabled={savingAll || savingKey !== null}
                      onClick={() => void saveAllDirty()}
                    >
                      {savingAll
                        ? t("adminPacks.saving")
                        : t("adminPacks.saveAll", { count: dirtyRows.length })}
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}

          {/* TAB 2: GROUPE & PARRAINAGE SETTINGS */}
          {tab === "settings" ? (
            <Card data-admin-pricing-settings>
              <form onSubmit={(e) => void savePricingSettings(e)} className="flex flex-col gap-6">
                <div className="flex flex-col gap-3">
                  <h2 className="font-display text-h3 font-bold text-text-primary">Offre Groupe</h2>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-meta font-medium text-text-primary">
                    <input
                      type="checkbox"
                      checked={settingsDraft.groupEnabled}
                      onChange={(e) =>
                        setSettingsDraft((s) => ({ ...s, groupEnabled: e.target.checked }))
                      }
                      className="size-4 accent-accent-primary"
                    />
                    <span>Activer la remise groupe</span>
                  </label>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Input
                      id="settings-group-min"
                      type="number"
                      min={2}
                      max={50}
                      label="Nombre minimum d'étudiants"
                      required
                      value={settingsNumDraft.groupMinSize}
                      onChange={(e) =>
                        setSettingsNumDraft((s) => ({ ...s, groupMinSize: e.target.value }))
                      }
                    />
                    <Input
                      id="settings-group-pct"
                      type="number"
                      min={1}
                      max={90}
                      label="Remise groupe (%)"
                      required
                      value={settingsNumDraft.groupDiscountPercent}
                      onChange={(e) =>
                        setSettingsNumDraft((s) => ({ ...s, groupDiscountPercent: e.target.value }))
                      }
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-3 border-t border-border pt-4">
                  <h2 className="font-display text-h3 font-bold text-text-primary">Parrainage étudiant</h2>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-meta font-medium text-text-primary">
                    <input
                      type="checkbox"
                      checked={settingsDraft.referralEnabled}
                      onChange={(e) =>
                        setSettingsDraft((s) => ({ ...s, referralEnabled: e.target.checked }))
                      }
                      className="size-4 accent-accent-primary"
                    />
                    <span>Activer le programme de parrainage</span>
                  </label>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <Input
                      id="settings-ref-pct"
                      type="number"
                      min={1}
                      max={90}
                      label="Remise filleul (%)"
                      required
                      value={settingsNumDraft.referralDiscountPercent}
                      onChange={(e) =>
                        setSettingsNumDraft((s) => ({ ...s, referralDiscountPercent: e.target.value }))
                      }
                    />
                    <Input
                      id="settings-ref-days"
                      type="number"
                      min={0}
                      max={365}
                      label="Bonus parrain (jours)"
                      required
                      value={settingsNumDraft.referralRewardDays}
                      onChange={(e) =>
                        setSettingsNumDraft((s) => ({ ...s, referralRewardDays: e.target.value }))
                      }
                    />
                    <Input
                      id="settings-ref-ai"
                      type="number"
                      min={0}
                      max={1000}
                      label="Bonus parrain (Crédits IA)"
                      required
                      value={settingsNumDraft.referralRewardAiCredits}
                      onChange={(e) =>
                        setSettingsNumDraft((s) => ({ ...s, referralRewardAiCredits: e.target.value }))
                      }
                    />
                  </div>
                </div>

                <div>
                  <Button type="submit" data-save-settings-btn disabled={savingSettings}>
                    {savingSettings ? t("adminPacks.saving") : t("adminPacks.save")}
                  </Button>
                </div>
              </form>
            </Card>
          ) : null}

          {/* TAB 3: PROMO CODES CRUD */}
          {tab === "promos" ? (
            <div className="flex flex-col gap-card-gap" data-admin-promos>
              <Card>
                <h2 className="font-display text-h3 font-bold text-text-primary">Nouveau code promo</h2>
                <form
                  onSubmit={(e) => void createPromo(e)}
                  className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-5 sm:items-end"
                >
                  <Input
                    id="new-promo-code"
                    label="Code"
                    placeholder="RAMADAN20"
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                    required
                  />
                  <Select
                    id="new-promo-type"
                    label="Type"
                    value={newType}
                    onChange={(e) => setNewType(e.target.value as "percent" | "fixed_dzd")}
                  >
                    <option value="percent">Pourcentage (%)</option>
                    <option value="fixed_dzd">Montant fixe (DA)</option>
                  </Select>
                  <Input
                    id="new-promo-value"
                    type="number"
                    min={1}
                    max={500000}
                    label={newType === "percent" ? "Valeur (%)" : "Valeur (DA)"}
                    value={newValue}
                    onChange={(e) => setNewValue(e.target.value)}
                    required
                  />
                  <Input
                    id="new-promo-max"
                    type="number"
                    min={1}
                    label="Max utilisations"
                    placeholder="Illimité"
                    value={newMaxUses}
                    onChange={(e) => setNewMaxUses(e.target.value)}
                  />
                  <Button type="submit" data-create-promo-btn disabled={promoBusy}>
                    Créer
                  </Button>
                </form>
                <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-caption text-text-secondary">
                  <input
                    type="checkbox"
                    checked={newOnePerUser}
                    onChange={(e) => setNewOnePerUser(e.target.checked)}
                    className="size-4 accent-accent-primary"
                  />
                  <span>1 utilisation max par étudiant</span>
                </label>
              </Card>

              <Card className="overflow-x-auto p-0">
                <table className="w-full min-w-[44rem] text-left text-meta">
                  <thead>
                    <tr className="border-b border-border bg-surface-2/60 text-caption font-semibold uppercase tracking-wide text-text-secondary">
                      <th className="px-4 py-3">Code</th>
                      <th className="px-4 py-3">Remise</th>
                      <th className="px-4 py-3">Utilisations</th>
                      <th className="px-4 py-3">Statut</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {(promosRes.data?.promos ?? []).map((promo) => (
                      <tr key={promo.id} data-promo-row={promo.code}>
                        <td className="px-4 py-3 font-mono font-bold text-text-primary">{promo.code}</td>
                        <td className="px-4 py-3 font-semibold text-text-primary">
                          {promo.type === "percent" ? `-${promo.value}%` : `-${promo.value} DA`}
                        </td>
                        <td className="px-4 py-3 tabular-nums text-text-secondary">
                          {promo.usedCount} / {promo.maxUses ?? "∞"}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={cx(
                              "rounded-pill px-2.5 py-0.5 text-caption font-semibold",
                              promo.isActive
                                ? "bg-success/15 text-success"
                                : "bg-surface-3 text-text-tertiary"
                            )}
                          >
                            {promo.isActive ? "Actif" : "Inactif"}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={promoBusy}
                              onClick={() => void togglePromoActive(promo)}
                            >
                              {promo.isActive ? "Désactiver" : "Activer"}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={promoBusy}
                              onClick={() => void deletePromo(promo)}
                            >
                              Supprimer
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            </div>
          ) : null}

          {/* TAB 4: PAYMENT ORDERS APPROVAL */}
          {tab === "orders" ? (
            <div className="flex flex-col gap-card-gap" data-admin-orders>
              <div className="flex flex-wrap gap-2">
                {(["pending", "approved", "rejected"] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={orderStatusFilter === st}
                    onClick={() => setOrderStatusFilter(st)}
                    className={cx(
                      "min-h-touch-target rounded-pill border px-4 text-meta font-semibold transition",
                      orderStatusFilter === st
                        ? "border-accent-primary bg-accent-primary text-on-accent"
                        : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                    )}
                  >
                    {st === "pending"
                      ? t("sub.statusPending")
                      : st === "approved"
                        ? t("sub.statusApproved")
                        : t("sub.statusRejected")}
                  </button>
                ))}
              </div>

              {(ordersRes.data?.orders ?? []).length === 0 ? (
                <Card>
                  <p className="text-meta text-text-secondary">Aucune commande dans cette catégorie.</p>
                </Card>
              ) : (
                <ul className="flex flex-col gap-3">
                  {(ordersRes.data?.orders ?? []).map((order) => (
                    <Card as="li" key={order.id} data-admin-order={order.orderRef} className="flex flex-col gap-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="rounded bg-surface-2 px-2 py-0.5 font-mono text-caption font-bold text-text-primary">
                            {order.orderRef}
                          </code>
                          <span className="font-semibold text-text-primary">
                            {order.userName ?? order.userEmail ?? order.userId}
                          </span>
                          <span className="text-caption text-text-tertiary">({order.userEmail})</span>
                        </div>
                        <span className="font-display text-h3 font-bold text-accent-primary tabular-nums">
                          {order.finalPriceDzd.toLocaleString()} DA
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-text-secondary">
                        <span>
                          Pack : <strong className="text-text-primary">{order.packSlug}</strong>
                          {order.facultyName ? ` · ${order.facultyName}` : ""}
                          {order.yearLabel ? ` (${order.yearLabel})` : ""}
                        </span>
                        <span>Durée : {order.duration}</span>
                        <span>Méthode : {order.paymentMethod}</span>
                        {order.discountDzd > 0 ? (
                          <span className="text-success">
                            Remise : -{order.discountDzd} DA ({order.discountReason}
                            {order.promoCode ? ` · ${order.promoCode}` : ""}
                            {order.referralCode ? ` · ${order.referralCode}` : ""})
                          </span>
                        ) : null}
                      </div>

                      {order.groupMemberEmails && order.groupMemberEmails.length > 0 ? (
                        <div className="rounded-control border border-border bg-surface-2/60 p-2.5 text-caption">
                          <p className="font-semibold text-text-primary">
                            Commande Groupe ({order.groupMemberEmails.length} étudiants) :
                          </p>
                          <p className="mt-0.5 text-text-secondary">
                            {order.groupMemberEmails.map((m) => m.email).join(", ")}
                          </p>
                        </div>
                      ) : null}

                      {order.status !== "pending" && order.decisionNote ? (
                        <p data-order-decision-note className="text-meta text-text-secondary">
                          {t("adminPacks.decisionNoteShown", { note: order.decisionNote })}
                        </p>
                      ) : null}

                      {order.status === "pending" ? (
                        <Input
                          id={`order-note-${order.id}`}
                          data-order-note-input={order.orderRef}
                          label={t("adminPacks.decisionNoteLabel")}
                          maxLength={500}
                          value={orderNotes[order.id] ?? ""}
                          onChange={(e) =>
                            setOrderNotes((prev) => ({ ...prev, [order.id]: e.target.value }))
                          }
                        />
                      ) : null}

                      <div className="flex flex-wrap items-center gap-2">
                        {order.hasReceipt ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={loadingReceiptId === order.id}
                            onClick={() => void viewOrderReceipt(order)}
                          >
                            {loadingReceiptId === order.id ? t("common.loading") : t("wal.adminViewReceipt")}
                          </Button>
                        ) : null}
                        {order.status === "pending" ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              data-approve-order-btn={order.orderRef}
                              disabled={decidingOrderId !== null}
                              onClick={() => void decideOrder(order, "approve")}
                            >
                              {t("wal.adminApprove")}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-reject-order-btn={order.orderRef}
                              disabled={decidingOrderId !== null}
                              onClick={() => void decideOrder(order, "reject")}
                            >
                              {t("wal.adminReject")}
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </Card>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      )}

      <Modal
        open={receiptModal !== null}
        onClose={() => setReceiptModal(null)}
        title={
          receiptModal
            ? t("adminPacks.receiptModalTitle", { ref: receiptModal.orderRef })
            : t("wal.adminViewReceipt")
        }
        className="max-w-2xl"
        footer={
          receiptModal ? (
            <>
              <a
                href={receiptModal.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-touch-target items-center justify-center rounded-pill border border-border bg-surface-2 px-4 text-meta font-semibold text-text-primary transition hover:bg-surface-3"
              >
                {t("adminPacks.openNewTab")}
              </a>
              <Button type="button" onClick={() => setReceiptModal(null)}>
                {t("common.close")}
              </Button>
            </>
          ) : null
        }
      >
        {receiptModal ? (
          <div data-receipt-modal-body className="flex justify-center overflow-hidden rounded-control border border-border bg-surface-2/60 p-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={receiptModal.url}
              alt={t("adminPacks.receiptModalTitle", { ref: receiptModal.orderRef })}
              className="max-h-[70vh] w-auto max-w-full rounded-control object-contain"
            />
          </div>
        ) : null}
      </Modal>
    </PageShell>
  );
}
