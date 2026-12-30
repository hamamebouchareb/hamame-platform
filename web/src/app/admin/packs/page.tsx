"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  formatOrderDecisionNote,
  formatOrderDuration,
  formatOrderStatusLabel,
  formatPackDisplayName,
  formatPaymentMethodLabel,
} from "@/lib/order-labels";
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
type PackStatusFilter = "all" | PackAccessMode | "mixed";
type PackGroup = "annales" | "externat" | "residanat";
type AdminTab = "packs" | "settings" | "promos" | "orders";

interface ParentGroupSummary {
  state: PackAccessMode | "mixed";
  freeCount: number;
  premiumCount: number;
  hiddenCount: number;
  totalCount: number;
}

interface AdminPackRow {
  configKey: string;
  group: PackGroup;
  label: string;
  facultySlug: string | null;
  facultyName: string | null;
  yearNumber: number | null;
  isFacultyOverride: boolean;
  parentKey?: string | null;
  isParent?: boolean;
  groupSummary?: ParentGroupSummary | null;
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

function normalizeSearchText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function summarizeModes(modes: readonly PackAccessMode[]): ParentGroupSummary {
  let freeCount = 0;
  let premiumCount = 0;
  let hiddenCount = 0;
  for (const m of modes) {
    if (m === "free") freeCount += 1;
    else if (m === "hidden") hiddenCount += 1;
    else premiumCount += 1;
  }
  const totalCount = modes.length;
  let state: PackAccessMode | "mixed" = "mixed";
  if (totalCount === 0 || premiumCount === totalCount) state = "premium";
  else if (freeCount === totalCount) state = "free";
  else if (hiddenCount === totalCount) state = "hidden";
  return { state, freeCount, premiumCount, hiddenCount, totalCount };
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
  userPhone?: string | null;
  packSlug: string;
  facultyName: string | null;
  yearLabel: string | null;
  duration: string;
  paymentMethod: string;
  providerCheckoutId?: string | null;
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
  rejectedAt?: string | null;
}

type AdminOrderMethodFilter =
  | "all"
  | "slickpay"
  | "baridimob"
  | "ccp"
  | "edahabia_cib"
  | "activation_code"
  | "promo_100";

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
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
  const { lang, t } = useLanguage();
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
  const [statusFilter, setStatusFilter] = useState<PackStatusFilter>("all");
  const [facultyFilter, setFacultyFilter] = useState<string>("all");
  const [hideEmptyPacks, setHideEmptyPacks] = useState(false);
  const [expandedParents, setExpandedParents] = useState<Record<string, boolean>>({});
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

  // 4. Orders Approval & Traceability
  const [orderStatusFilter, setOrderStatusFilter] = useState<"pending" | "approved" | "rejected">("pending");
  const [orderMethodFilter, setOrderMethodFilter] = useState<AdminOrderMethodFilter>("all");
  const [orderSearchInput, setOrderSearchInput] = useState("");
  const [orderSearchQuery, setOrderSearchQuery] = useState("");
  const [copiedTxId, setCopiedTxId] = useState<string | null>(null);

  // Honor deep-links from /admin/users (?tab=orders&status=approved&q=...)
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get("tab");
    if (tabParam === "orders" || tabParam === "packs" || tabParam === "settings" || tabParam === "promos") {
      setTab(tabParam);
    }
    const statusParam = params.get("status");
    if (statusParam === "pending" || statusParam === "approved" || statusParam === "rejected") {
      setOrderStatusFilter(statusParam);
    }
    const qParam = params.get("q")?.trim();
    if (qParam) {
      setOrderSearchInput(qParam);
      setOrderSearchQuery(qParam);
    }
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    const timer = setTimeout(() => {
      setOrderSearchQuery(orderSearchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [orderSearchInput]);

  const ordersApiPath = useMemo(() => {
    if (!canFetch || !allowed) return null;
    const sp = new URLSearchParams();
    sp.set("status", orderStatusFilter);
    sp.set("limit", "100");
    if (orderMethodFilter !== "all") sp.set("method", orderMethodFilter);
    if (orderSearchQuery) sp.set("q", orderSearchQuery);
    return `/admin/orders?${sp.toString()}`;
  }, [canFetch, allowed, orderStatusFilter, orderMethodFilter, orderSearchQuery]);

  const ordersRes = useApiResource<{
    orders: AdminOrderRow[];
    summary?: { totalMatchingOrders: number; totalApprovedDzd: number };
    pagination?: { total: number };
  }>(ordersApiPath);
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
  const [receiptImgState, setReceiptImgState] = useState<"loading" | "loaded" | "error">("loading");
  const [loadingReceiptId, setLoadingReceiptId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<AdminOrderRow | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revokingOrder, setRevokingOrder] = useState(false);

  const refetchOrders = ordersRes.refetch;
  const refetchPendingOrders = pendingOrdersRes.refetch;

  useEffect(() => {
    if (!canFetch || !allowed || tab !== "orders") return;
    invalidateApiResourceCache("/admin/orders");
    refetchOrders();
    refetchPendingOrders();
  }, [canFetch, allowed, tab, orderStatusFilter, refetchOrders, refetchPendingOrders]);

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

  const childrenByParentKey = useMemo(() => {
    const map = new Map<string, AdminPackRow[]>();
    for (const row of data?.packs ?? []) {
      const pKey = row.parentKey ?? null;
      if (!pKey) continue;
      const list = map.get(pKey) ?? [];
      list.push(row);
      map.set(pKey, list);
    }
    return map;
  }, [data]);

  const liveGroupSummaryByParent = useMemo(() => {
    const map = new Map<string, ParentGroupSummary>();
    for (const [parentKey, children] of childrenByParentKey.entries()) {
      const modes = children.map((c) => drafts[c.configKey]?.accessMode ?? c.accessMode);
      map.set(parentKey, summarizeModes(modes));
    }
    return map;
  }, [childrenByParentKey, drafts]);

  const facultyOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of data?.packs ?? []) {
      if (row.facultySlug && row.facultyName && !map.has(row.facultySlug)) {
        const short = row.facultyName.replace(/^Facult[ée] de M[ée]decine\s*(—\s*|d'|de\s+)/i, "").trim();
        map.set(row.facultySlug, short || row.facultyName);
      }
    }
    return Array.from(map.entries())
      .map(([slug, name]) => ({ slug, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "fr"));
  }, [data]);

  const packKpis = useMemo(() => {
    let free = 0;
    let premium = 0;
    let hidden = 0;
    let mixed = 0;
    for (const row of data?.packs ?? []) {
      if (row.isParent || !row.parentKey) {
        const sum = liveGroupSummaryByParent.get(row.configKey);
        if (sum?.state === "mixed") mixed += 1;
        continue;
      }
      const mode = drafts[row.configKey]?.accessMode ?? row.accessMode;
      if (mode === "free") free += 1;
      else if (mode === "hidden") hidden += 1;
      else premium += 1;
    }
    return { free, premium, hidden, mixed };
  }, [data, drafts, liveGroupSummaryByParent]);

  function toggleParentExpanded(parentKey: string) {
    setExpandedParents((prev) => ({ ...prev, [parentKey]: !prev[parentKey] }));
  }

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
    const children = patch.accessMode ? childrenByParentKey.get(configKey) : undefined;
    setDrafts((prev) => {
      const current = prev[configKey] ?? {
        accessMode: "premium" as PackAccessMode,
        p1m: "",
        p3m: "",
        p1y: "",
      };
      const next: Record<string, DraftRow> = {
        ...prev,
        [configKey]: { ...current, ...patch },
      };
      // Master switch: changing accessMode on a Parent row cascades immediately to all its child drafts.
      if (children && patch.accessMode) {
        for (const child of children) {
          const childCur = next[child.configKey] ?? rowToDraft(child);
          next[child.configKey] = { ...childCur, accessMode: patch.accessMode };
        }
      }
      return next;
    });
    setSavedKeys((prev) => {
      const copy = { ...prev };
      let changed = false;
      if (copy[configKey]) {
        delete copy[configKey];
        changed = true;
      }
      if (children && patch.accessMode) {
        for (const child of children) {
          if (copy[child.configKey]) {
            delete copy[child.configKey];
            changed = true;
          }
        }
      }
      return changed ? copy : prev;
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

    const isParentRow = Boolean(row.isParent || !row.parentKey);
    const parentChildren = isParentRow ? (childrenByParentKey.get(row.configKey) ?? []) : [];
    const cascadeToChildren =
      isParentRow &&
      parentChildren.every(
        (c) => (drafts[c.configKey]?.accessMode ?? c.accessMode) === draft.accessMode
      );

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
          ...(cascadeToChildren ? { cascadeToChildren: true } : {}),
        }),
      });
      toast.success({ title: t("adminPacks.saved", { key: row.configKey }) });
      forceSyncKeysRef.current.add(row.configKey);
      if (cascadeToChildren) {
        for (const c of parentChildren) forceSyncKeysRef.current.add(c.configKey);
      }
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

  async function confirmRevokeOrder() {
    if (!revokeTarget) return;
    setRevokingOrder(true);
    try {
      await apiFetch(`/admin/orders/${revokeTarget.id}/revoke`, {
        method: "POST",
        body: JSON.stringify({ decisionNote: revokeReason.trim() || null }),
      });
      toast.success({ title: t("adminPacks.revokeSuccess") });
      setRevokeTarget(null);
      setRevokeReason("");
      invalidateApiResourceCache("/admin/orders");
      ordersRes.refetch();
      pendingOrdersRes.refetch();
    } catch (err) {
      toast.error({ title: err instanceof ApiError ? err.message : t("auth.genericError") });
    } finally {
      setRevokingOrder(false);
    }
  }

  async function viewOrderReceipt(order: AdminOrderRow) {
    setLoadingReceiptId(order.id);
    try {
      const res = await apiFetch<{ url: string | null; note?: string }>(`/admin/orders/${order.id}/receipt`);
      if (res.url) {
        setReceiptImgState("loading");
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

  const grouped = useMemo(() => {
    const list = data?.packs ?? [];
    const needle = normalizeSearchText(search.trim());
    const hasChildTargetingFilter =
      Boolean(needle) ||
      statusFilter !== "all" ||
      (facultyFilter !== "all" && facultyFilter !== "national");

    const matchesSearch = (row: AdminPackRow) => {
      if (!needle) return true;
      return (
        normalizeSearchText(row.configKey).includes(needle) ||
        normalizeSearchText(row.label).includes(needle) ||
        normalizeSearchText(row.facultyName ?? "").includes(needle)
      );
    };

    const matchesChild = (child: AdminPackRow) => {
      if (hideEmptyPacks && child.questionCount === 0) return false;
      if (facultyFilter === "national") return false;
      if (facultyFilter !== "all" && child.facultySlug !== facultyFilter) return false;
      const mode = drafts[child.configKey]?.accessMode ?? child.accessMode;
      if (statusFilter === "mixed") return false;
      if (statusFilter !== "all" && mode !== statusFilter) return false;
      return matchesSearch(child);
    };

    const groups: {
      key: PackGroup;
      title: string;
      rows: Array<{ row: AdminPackRow; isChild: boolean; childCount: number; expanded: boolean }>;
    }[] = [
      { key: "annales", title: t("adminPacks.groupAnnales"), rows: [] },
      { key: "externat", title: t("adminPacks.groupExternat"), rows: [] },
      { key: "residanat", title: t("adminPacks.groupResidanat"), rows: [] },
    ];

    const parentRows = list.filter((r) => r.isParent || !r.parentKey);
    for (const parent of parentRows) {
      if (groupFilter !== "all" && parent.group !== groupFilter) continue;
      const allChildren = childrenByParentKey.get(parent.configKey) ?? [];
      const matchingChildren = allChildren.filter(matchesChild);
      const summary = liveGroupSummaryByParent.get(parent.configKey);
      const parentMode = summary?.state ?? (drafts[parent.configKey]?.accessMode ?? parent.accessMode);

      const parentMatchesDirectly =
        (!hideEmptyPacks || parent.questionCount > 0) &&
        (facultyFilter === "all" || facultyFilter === "national") &&
        (statusFilter === "all" || parentMode === statusFilter) &&
        matchesSearch(parent);

      if (!parentMatchesDirectly && matchingChildren.length === 0) continue;

      const autoExpand = hasChildTargetingFilter && matchingChildren.length > 0;
      const isExpanded =
        facultyFilter === "national"
          ? false
          : expandedParents[parent.configKey] !== undefined
            ? expandedParents[parent.configKey]
            : autoExpand;

      const target = groups.find((g) => g.key === parent.group);
      if (!target) continue;

      target.rows.push({
        row: parent,
        isChild: false,
        childCount: allChildren.length,
        expanded: isExpanded,
      });

      if (isExpanded) {
        const childrenToShow =
          hasChildTargetingFilter && matchingChildren.length > 0
            ? matchingChildren
            : allChildren.filter((c) => !hideEmptyPacks || c.questionCount > 0);
        for (const child of childrenToShow) {
          target.rows.push({
            row: child,
            isChild: true,
            childCount: 0,
            expanded: false,
          });
        }
      }
    }

    return groups.filter((g) => g.rows.length > 0);
  }, [
    data,
    search,
    groupFilter,
    statusFilter,
    facultyFilter,
    hideEmptyPacks,
    expandedParents,
    childrenByParentKey,
    liveGroupSummaryByParent,
    drafts,
    t,
  ]);

  const defaults = data?.defaultPrices;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      back={{ href: "/dashboard", label: t("auth.back") }}
      title={allowed ? t("adminPacks.title") : undefined}
      description={allowed ? t("adminPacks.subtitle") : undefined}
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
        <div className="mt-section-gap flex flex-col gap-section-gap overflow-x-clip pb-24" data-admin-packs>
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
              {/* Live 5-Stat Clickable KPI Strip */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" data-admin-packs-kpis>
                {(
                  [
                    { key: "free", label: t("adminPacks.kpiFree"), value: packKpis.free, tone: "text-success", activeBorder: "border-success/60 bg-success/5" },
                    { key: "premium", label: t("adminPacks.kpiPremium"), value: packKpis.premium, tone: "text-accent-primary", activeBorder: "border-accent-primary/60 bg-accent-primary/5" },
                    { key: "hidden", label: t("adminPacks.kpiHidden"), value: packKpis.hidden, tone: "text-danger", activeBorder: "border-danger/60 bg-danger/5" },
                    { key: "mixed", label: t("adminPacks.kpiMixed"), value: packKpis.mixed, tone: "text-warning", activeBorder: "border-warning/60 bg-warning/5" },
                  ] as const
                ).map((kpi) => {
                  const active = statusFilter === kpi.key;
                  return (
                    <button
                      key={kpi.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setStatusFilter((prev) => (prev === kpi.key ? "all" : kpi.key))}
                      className="text-left transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                    >
                      <Card className={cx("flex h-full flex-col gap-1 p-3.5", active ? kpi.activeBorder : "")}>
                        <span className="text-caption font-medium text-text-secondary">{kpi.label}</span>
                        <span className={cx("font-display text-h2 font-bold tabular-nums", kpi.tone)}>
                          {kpi.value}
                        </span>
                      </Card>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setOrderStatusFilter("pending");
                    setTab("orders");
                  }}
                  className="col-span-2 text-left transition hover:opacity-90 sm:col-span-1"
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
                  <Select
                    id="admin-packs-faculty-filter"
                    label={t("adminPacks.facultyFilterLabel")}
                    value={facultyFilter}
                    onChange={(e) => setFacultyFilter(e.target.value)}
                  >
                    <option value="all">{t("adminPacks.facultyFilterAll")}</option>
                    <option value="national">{t("adminPacks.facultyFilterNational")}</option>
                    {facultyOptions.map((f) => (
                      <option key={f.slug} value={f.slug}>
                        {f.name}
                      </option>
                    ))}
                  </Select>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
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
                                ? "border-accent-primary bg-accent-primary text-on-accent"
                                : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                            )}
                          >
                            {t(labelKey)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <span className="text-meta font-medium text-text-secondary">
                      {t("adminPacks.statusLabel")}
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {(["all", "free", "premium", "hidden", "mixed"] as const).map((st) => {
                        const active = statusFilter === st;
                        const labelKey =
                          st === "all"
                            ? "adminPacks.filterAll"
                            : st === "free"
                              ? "adminPacks.modeFree"
                              : st === "premium"
                                ? "adminPacks.modePremium"
                                : st === "hidden"
                                  ? "adminPacks.modeHidden"
                                  : "adminPacks.statusMixed";
                        return (
                          <button
                            key={st}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setStatusFilter(st)}
                            className={cx(
                              "min-h-touch-target rounded-pill border px-3.5 text-meta font-semibold transition",
                              active
                                ? st === "free"
                                  ? "border-success bg-success text-on-accent"
                                  : st === "hidden"
                                    ? "border-danger bg-danger text-on-accent"
                                    : st === "mixed"
                                      ? "border-warning bg-warning text-on-accent"
                                      : "border-accent-primary bg-accent-primary text-on-accent"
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
                  <label className="inline-flex min-h-touch-target cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={hideEmptyPacks}
                      onChange={(e) => setHideEmptyPacks(e.target.checked)}
                      className="size-4 accent-accent-primary"
                    />
                    <span>{t("adminPacks.hideEmptyPacks")}</span>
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
                        {group.rows.map(({ row, isChild, childCount, expanded }) => {
                          const draft = drafts[row.configKey] ?? rowToDraft(row);
                          const dirty = isRowDirty(row, draft);
                          const isBusy = savingAll || savingKey === row.configKey;
                          const isSaved = Boolean(savedKeys[row.configKey]) && !dirty;
                          const preview1m = Number(draft.p1m) || row.defaultPrice1MonthDzd;
                          const parentSummary = !isChild ? liveGroupSummaryByParent.get(row.configKey) : undefined;
                          const isMixedParent = parentSummary?.state === "mixed";
                          const effectiveSelectedMode: PackAccessMode | null =
                            parentSummary === undefined
                              ? draft.accessMode
                              : parentSummary.state === "mixed"
                                ? null
                                : parentSummary.state;

                          return (
                            <tr
                              key={row.configKey}
                              data-pack-row={row.configKey}
                              className={cx(
                                "align-middle transition-colors",
                                isChild ? "bg-surface-2/30" : "",
                                dirty ? "bg-accent-primary/5" : ""
                              )}
                            >
                              <td className={cx("py-3 pr-4", isChild ? "pl-10" : "pl-4")}>
                                <div className="flex flex-col gap-0.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className={cx("text-text-primary", isChild ? "font-medium" : "font-semibold")}>
                                      {row.label}
                                    </span>
                                    {!isChild && childCount > 0 ? (
                                      <button
                                        type="button"
                                        aria-expanded={expanded}
                                        onClick={() => toggleParentExpanded(row.configKey)}
                                        className="inline-flex min-h-[2rem] items-center gap-1 rounded-pill border border-border bg-surface-2 px-2.5 text-caption font-semibold text-text-secondary transition hover:bg-surface-3 hover:text-text-primary"
                                      >
                                        <span>{t("adminPacks.facultiesToggle", { count: childCount })}</span>
                                        <span aria-hidden>{expanded ? "▲" : "▼"}</span>
                                      </button>
                                    ) : null}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2 text-caption text-text-tertiary">
                                    <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-text-secondary">
                                      {row.configKey}
                                    </code>
                                    <span className="tabular-nums">{row.questionCount.toLocaleString()} QCM</span>
                                    {isMixedParent && parentSummary ? (
                                      <span className="rounded-pill border border-warning/40 bg-warning/15 px-2 py-0.5 font-semibold text-warning">
                                        {parentSummary.hiddenCount > 0
                                          ? t("adminPacks.mixedSummaryWithHidden", {
                                              free: parentSummary.freeCount,
                                              premium: parentSummary.premiumCount,
                                              hidden: parentSummary.hiddenCount,
                                            })
                                          : t("adminPacks.mixedSummary", {
                                              free: parentSummary.freeCount,
                                              premium: parentSummary.premiumCount,
                                            })}
                                      </span>
                                    ) : null}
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
                                  {effectiveSelectedMode === "free" ? (
                                    <span className="mt-1 text-caption font-medium text-success">
                                      {t("adminPacks.freePreviewLabel", { price: preview1m })}
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td className="px-4 py-3">
                                <div className="inline-flex rounded-pill border border-border bg-surface-2 p-0.5">
                                  {(["free", "premium", "hidden"] as const).map((mode) => {
                                    const selected = effectiveSelectedMode === mode;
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
                                              ? "bg-success text-on-accent"
                                              : mode === "hidden"
                                                ? "bg-danger text-on-accent"
                                                : "bg-accent-primary text-on-accent"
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
                    {group.rows.map(({ row, isChild, childCount, expanded }) => {
                      const draft = drafts[row.configKey] ?? rowToDraft(row);
                      const dirty = isRowDirty(row, draft);
                      const isBusy = savingAll || savingKey === row.configKey;
                      const isSaved = Boolean(savedKeys[row.configKey]) && !dirty;
                      const preview1m = Number(draft.p1m) || row.defaultPrice1MonthDzd;
                      const parentSummary = !isChild ? liveGroupSummaryByParent.get(row.configKey) : undefined;
                      const isMixedParent = parentSummary?.state === "mixed";
                      const effectiveSelectedMode: PackAccessMode | null =
                        parentSummary === undefined
                          ? draft.accessMode
                          : parentSummary.state === "mixed"
                            ? null
                            : parentSummary.state;

                      return (
                        <Card
                          key={row.configKey}
                          data-pack-card={row.configKey}
                          className={cx(
                            "flex flex-col gap-3.5 p-4",
                            isChild ? "ml-3 border-l-2 border-l-border-strong bg-surface-2/30" : "",
                            dirty ? "border-accent-primary/60 bg-accent-primary/5" : ""
                          )}
                        >
                          <div className="flex flex-col gap-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className={cx("text-text-primary", isChild ? "font-medium" : "font-semibold")}>
                                {row.label}
                              </span>
                              {!isChild && childCount > 0 ? (
                                <button
                                  type="button"
                                  aria-expanded={expanded}
                                  onClick={() => toggleParentExpanded(row.configKey)}
                                  className="inline-flex min-h-touch-target items-center gap-1 rounded-pill border border-border bg-surface-2 px-3 text-caption font-semibold text-text-secondary transition hover:bg-surface-3 hover:text-text-primary"
                                >
                                  <span>{t("adminPacks.facultiesToggle", { count: childCount })}</span>
                                  <span aria-hidden>{expanded ? "▲" : "▼"}</span>
                                </button>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-caption text-text-tertiary">
                              <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-text-secondary">
                                {row.configKey}
                              </code>
                              <span className="tabular-nums">{row.questionCount.toLocaleString()} QCM</span>
                              {isMixedParent && parentSummary ? (
                                <span className="rounded-pill border border-warning/40 bg-warning/15 px-2 py-0.5 font-semibold text-warning">
                                  {parentSummary.hiddenCount > 0
                                    ? t("adminPacks.mixedSummaryWithHidden", {
                                        free: parentSummary.freeCount,
                                        premium: parentSummary.premiumCount,
                                        hidden: parentSummary.hiddenCount,
                                      })
                                    : t("adminPacks.mixedSummary", {
                                        free: parentSummary.freeCount,
                                        premium: parentSummary.premiumCount,
                                      })}
                                </span>
                              ) : null}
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
                            {effectiveSelectedMode === "free" ? (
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
                                const selected = effectiveSelectedMode === mode;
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
                                          ? "bg-success text-on-accent"
                                          : mode === "hidden"
                                            ? "bg-danger text-on-accent"
                                            : "bg-accent-primary text-on-accent"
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

          {/* TAB 4: PAYMENT ORDERS APPROVAL & TRACEABILITY */}
          {tab === "orders" ? (
            <div className="flex flex-col gap-card-gap" data-admin-orders>
              <div className="flex flex-wrap items-center justify-between gap-2">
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
                {ordersRes.data ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      data-admin-orders-summary
                      className="rounded-pill border border-border bg-surface-2 px-3 py-1 text-caption font-semibold tabular-nums text-text-primary"
                    >
                      {(ordersRes.data.summary?.totalMatchingOrders ?? ordersRes.data.orders.length).toLocaleString("fr-FR")}{" "}
                      commande(s) ·{" "}
                      {(
                        orderStatusFilter === "approved"
                          ? ordersRes.data.summary?.totalApprovedDzd ?? 0
                          : ordersRes.data.orders.reduce((acc, o) => acc + o.finalPriceDzd, 0)
                      ).toLocaleString("fr-FR")}{" "}
                      DA
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-export-orders-csv
                      disabled={(ordersRes.data.orders ?? []).length === 0}
                      onClick={() => {
                        const visible = (ordersRes.data?.orders ?? []).filter(
                          (o) => o.status === orderStatusFilter
                        );
                        const headers = [
                          "Date",
                          "Référence",
                          "Statut",
                          "Étudiant",
                          "Email",
                          "Pack",
                          "Faculté",
                          "Durée",
                          "Montant DA",
                          "Méthode",
                          "ID Slick-Pay",
                          "Validé par",
                          "Note",
                        ];
                        const lines = [
                          headers.map(escapeCsvCell).join(","),
                          ...visible.map((o) => {
                            const validatedBy = o.decidedBy
                              ? o.decidedBy
                              : o.status === "approved" && o.paymentMethod === "slickpay"
                                ? "Automatique (Slick-Pay)"
                                : o.status === "approved" && o.paymentMethod === "edahabia_cib"
                                  ? "Automatique (Chargily)"
                                  : "";
                            return [
                              new Date(o.createdAt).toISOString(),
                              o.orderRef,
                              formatOrderStatusLabel(o.status, lang),
                              o.userName ?? "",
                              o.userEmail ?? "",
                              formatPackDisplayName({
                                packSlug: o.packSlug,
                                facultyName: o.facultyName,
                                yearLabel: o.yearLabel,
                                lang,
                              }),
                              o.facultyName ?? "",
                              formatOrderDuration(o.duration, lang),
                              o.finalPriceDzd,
                              formatPaymentMethodLabel(
                                o.paymentMethod,
                                o.finalPriceDzd,
                                o.discountReason,
                                lang
                              ),
                              o.providerCheckoutId ?? "",
                              validatedBy,
                              formatOrderDecisionNote(o.decisionNote, lang),
                            ]
                              .map(escapeCsvCell)
                              .join(",");
                          }),
                        ];
                        const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
                          type: "text/csv;charset=utf-8;",
                        });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `hamame-commandes-${orderStatusFilter}-${new Date().toISOString().slice(0, 10)}.csv`;
                        document.body.appendChild(a);
                        a.click();
                        document.body.removeChild(a);
                        URL.revokeObjectURL(url);
                      }}
                    >
                      Exporter CSV
                    </Button>
                  </div>
                ) : null}
              </div>

              {/* Traceability Search & Payment Method Filter */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <div className="sm:col-span-7">
                  <label htmlFor="admin-orders-search" className="sr-only">
                    Rechercher une commande
                  </label>
                  <input
                    id="admin-orders-search"
                    type="search"
                    data-admin-orders-search
                    value={orderSearchInput}
                    onChange={(e) => setOrderSearchInput(e.target.value)}
                    placeholder="Rechercher : étudiant, e-mail, référence ou ID Slick-Pay…"
                    className="min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-3.5 py-2 text-base text-text-primary placeholder:text-text-tertiary focus:border-accent-primary focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label htmlFor="admin-orders-method" className="sr-only">
                    Filtrer par méthode de paiement
                  </label>
                  <select
                    id="admin-orders-method"
                    data-admin-orders-method
                    value={orderMethodFilter}
                    onChange={(e) => setOrderMethodFilter(e.target.value as AdminOrderMethodFilter)}
                    className="min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-3 py-2 text-base text-text-primary focus:border-accent-primary focus:outline-none"
                  >
                    <option value="all">Toutes les méthodes</option>
                    <option value="slickpay">Carte CIB / Edahabia (Slick-Pay)</option>
                    <option value="baridimob">BaridiMob</option>
                    <option value="ccp">CCP</option>
                    <option value="edahabia_cib">Edahabia / CIB (Chargily)</option>
                    <option value="activation_code">Code d&apos;activation</option>
                    <option value="promo_100">Offre gratuite (0 DA)</option>
                  </select>
                </div>
              </div>

              {ordersRes.isLoading ? (
                <div className="flex flex-col gap-3" aria-busy="true">
                  <LoadingSkeleton className="h-32 w-full" ariaLabel={t("common.loading")} />
                  <LoadingSkeleton className="h-32 w-full" ariaLabel={t("common.loading")} />
                </div>
              ) : ordersRes.error ? (
                <ErrorState message={ordersRes.error} onRetry={ordersRes.refetch} />
              ) : (ordersRes.data?.orders ?? []).filter((o) => o.status === orderStatusFilter).length === 0 ? (
                <Card>
                  <p className="text-meta text-text-secondary">Aucune commande dans cette catégorie.</p>
                </Card>
              ) : (
                <ul className="flex flex-col gap-3">
                  {(ordersRes.data?.orders ?? [])
                    .filter((o) => o.status === orderStatusFilter)
                    .map((order) => {
                      const orderStatusBadge =
                        order.status === "approved"
                          ? {
                              label: t("sub.statusApproved"),
                              cls: "border-success/40 bg-success/15 text-success",
                            }
                          : order.status === "rejected"
                            ? {
                                label: t("sub.statusRejected"),
                                cls: "border-danger/40 bg-danger/15 text-danger",
                              }
                            : {
                                label: t("sub.statusPending"),
                                cls: "border-warning/40 bg-warning/15 text-warning",
                              };
                      const createdFormatted = new Date(order.createdAt).toLocaleString(
                        lang === "en" ? "en-GB" : "fr-FR",
                        { dateStyle: "medium", timeStyle: "short" }
                      );
                      return (
                    <Card as="li" key={order.id} data-admin-order={order.orderRef} className="flex flex-col gap-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="rounded bg-surface-2 px-2 py-0.5 font-mono text-caption font-bold text-text-primary">
                            {order.orderRef}
                          </code>
                          <span
                            data-order-status-badge={order.status}
                            className={cx(
                              "inline-flex items-center rounded-pill border px-2.5 py-0.5 text-caption font-semibold",
                              orderStatusBadge.cls
                            )}
                          >
                            {orderStatusBadge.label}
                          </span>
                          <span className="font-semibold text-text-primary">
                            {order.userName ?? order.userEmail ?? order.userId}
                          </span>
                          <span className="text-caption text-text-tertiary">({order.userEmail})</span>
                        </div>
                        <span className="font-display text-h3 font-bold text-accent-primary tabular-nums">
                          {order.finalPriceDzd.toLocaleString()} DA
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-text-tertiary tabular-nums">
                        <span data-order-created-at>
                          {t("adminPacks.createdAtLabel", { date: createdFormatted })}
                        </span>
                        {order.approvedAt ? (
                          <span>
                            {t("sub.statusApproved")} :{" "}
                            {new Date(order.approvedAt).toLocaleString(
                              lang === "en" ? "en-GB" : "fr-FR",
                              { dateStyle: "medium", timeStyle: "short" }
                            )}
                          </span>
                        ) : null}
                        {order.rejectedAt ? (
                          <span>
                            {t("sub.statusRejected")} :{" "}
                            {new Date(order.rejectedAt).toLocaleString(
                              lang === "en" ? "en-GB" : "fr-FR",
                              { dateStyle: "medium", timeStyle: "short" }
                            )}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-text-secondary">
                        <span>
                          Pack :{" "}
                          <strong className="text-text-primary">
                            {formatPackDisplayName({
                              packSlug: order.packSlug,
                              facultyName: order.facultyName,
                              yearLabel: order.yearLabel,
                              lang,
                            })}
                          </strong>
                        </span>
                        <span>Durée : {formatOrderDuration(order.duration, lang)}</span>
                        <span>
                          Méthode :{" "}
                          {formatPaymentMethodLabel(
                            order.paymentMethod,
                            order.finalPriceDzd,
                            order.discountReason,
                            lang
                          )}
                        </span>
                        {order.providerCheckoutId ? (
                          <span className="inline-flex items-center gap-1.5" data-order-provider-id>
                            <span className="rounded bg-surface-2 px-2 py-0.5 font-mono text-caption text-text-primary">
                              {order.paymentMethod === "slickpay" ? "ID Slick-Pay" : "ID Transaction"} :{" "}
                              {order.providerCheckoutId}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                                  void navigator.clipboard.writeText(order.providerCheckoutId!);
                                  setCopiedTxId(order.id);
                                  setTimeout(
                                    () => setCopiedTxId((prev) => (prev === order.id ? null : prev)),
                                    2000
                                  );
                                }
                              }}
                              className="rounded-pill border border-border bg-surface-1 px-2 py-0.5 text-[11px] font-medium text-text-secondary hover:border-border-strong hover:text-text-primary"
                            >
                              {copiedTxId === order.id ? "Copié ✓" : "Copier"}
                            </button>
                          </span>
                        ) : null}
                        {order.status === "approved" ? (
                          <span className="text-caption text-text-tertiary" data-order-validated-by>
                            {order.decidedBy
                              ? `Validé par : ${order.decidedBy}`
                              : order.paymentMethod === "slickpay"
                                ? "Validé automatiquement (Slick-Pay)"
                                : order.paymentMethod === "edahabia_cib"
                                  ? "Validé automatiquement (Chargily)"
                                  : null}
                          </span>
                        ) : null}
                        {order.discountDzd > 0 ? (
                          <span className="text-success">
                            Remise : -{order.discountDzd} DA ({order.discountReason}
                            {order.promoCode ? ` · ${order.promoCode}` : ""}
                            {order.referralCode ? ` · ${order.referralCode}` : ""})
                          </span>
                        ) : null}
                      </div>

                      {order.groupMemberEmails && order.groupMemberEmails.length > 0 ? (
                        <div className="rounded-panel border border-border bg-surface-2/60 p-2.5 text-caption">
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
                          {t("adminPacks.decisionNoteShown", {
                            note: formatOrderDecisionNote(order.decisionNote, lang),
                          })}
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
                        {order.status === "approved" ? (
                          <button
                            type="button"
                            data-revoke-order-btn={order.orderRef}
                            disabled={revokingOrder}
                            onClick={() => {
                              setRevokeReason("");
                              setRevokeTarget(order);
                            }}
                            className="inline-flex min-h-[36px] items-center justify-center rounded-pill border border-danger/45 bg-danger/10 px-3.5 text-caption font-semibold text-danger transition hover:bg-danger/20 disabled:opacity-50"
                          >
                            {t("adminPacks.revokeAccess")}
                          </button>
                        ) : null}
                      </div>
                    </Card>
                      );
                    })}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      )}

      <Modal
        open={revokeTarget !== null}
        onClose={() => {
          if (!revokingOrder) {
            setRevokeTarget(null);
            setRevokeReason("");
          }
        }}
        title={
          revokeTarget
            ? t("adminPacks.revokeModalTitle", { ref: revokeTarget.orderRef })
            : t("adminPacks.revokeAccess")
        }
        footer={
          revokeTarget ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={revokingOrder}
                onClick={() => {
                  setRevokeTarget(null);
                  setRevokeReason("");
                }}
              >
                {t("common.cancel")}
              </Button>
              <button
                type="button"
                disabled={revokingOrder}
                onClick={() => void confirmRevokeOrder()}
                className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-danger px-5 text-meta font-semibold text-on-accent transition hover:brightness-110 disabled:opacity-50"
              >
                {revokingOrder ? t("common.loading") : t("adminPacks.revokeConfirm")}
              </button>
            </>
          ) : null
        }
      >
        {revokeTarget ? (
          <div className="flex flex-col gap-4">
            <p className="text-meta text-text-secondary">
              {t("adminPacks.revokeModalDesc", { ref: revokeTarget.orderRef })}
            </p>
            <Input
              id="revoke-order-reason"
              label={t("adminPacks.revokeReasonLabel")}
              maxLength={500}
              value={revokeReason}
              onChange={(e) => setRevokeReason(e.target.value)}
            />
          </div>
        ) : null}
      </Modal>

      <Modal
        open={receiptModal !== null}
        onClose={() => setReceiptModal(null)}
        title={
          receiptModal
            ? t("adminPacks.receiptModalTitle", { ref: receiptModal.orderRef })
            : t("wal.adminViewReceipt")
        }
        className="max-w-4xl"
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
          <div
            data-receipt-modal-body
            className="relative flex min-h-[240px] w-full items-center justify-center overflow-hidden rounded-panel border border-border bg-surface-2/60 p-2"
          >
            {receiptImgState === "loading" ? (
              <div
                aria-live="polite"
                className="flex flex-col items-center justify-center gap-2 py-8 text-center text-meta text-text-secondary"
              >
                <span
                  aria-hidden
                  className="h-6 w-6 animate-spin rounded-pill border-2 border-border-strong border-t-accent-qcm"
                />
                <span>{t("common.loading")}…</span>
              </div>
            ) : null}

            {receiptImgState === "error" ? (
              <div
                role="alert"
                className="flex flex-col items-center justify-center gap-3 px-4 py-8 text-center"
              >
                <p className="text-meta font-semibold text-text-primary">
                  {lang === "en"
                    ? "Unable to preview the receipt image here."
                    : "Impossible d'afficher l'aperçu du reçu ici."}
                </p>
                <p className="max-w-md text-caption text-text-secondary">
                  {lang === "en"
                    ? "The image could not be loaded inside the modal. Open it directly in a new tab to inspect the receipt."
                    : "L'image n'a pas pu être chargée dans la fenêtre. Ouvrez-la directement dans un nouvel onglet pour consulter le reçu."}
                </p>
                <a
                  href={receiptModal.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-touch-target items-center justify-center rounded-pill bg-accent-qcm px-5 text-meta font-semibold text-on-accent transition hover:brightness-110"
                >
                  {t("adminPacks.openNewTab")}
                </a>
              </div>
            ) : (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                key={receiptModal.url}
                src={receiptModal.url}
                alt={t("adminPacks.receiptModalTitle", { ref: receiptModal.orderRef })}
                referrerPolicy="no-referrer"
                onLoad={() => setReceiptImgState("loaded")}
                onError={() => setReceiptImgState("error")}
                className={cx(
                  "max-h-[75vh] w-full rounded-panel object-contain transition-opacity duration-200",
                  receiptImgState === "loaded" ? "opacity-100" : "pointer-events-none absolute h-0 w-0 opacity-0"
                )}
              />
            )}
          </div>
        ) : null}
      </Modal>
    </PageShell>
  );
}
