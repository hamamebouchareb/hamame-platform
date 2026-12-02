"use client";

import { useState, type FormEvent } from "react";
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
  Select,
  useToast,
} from "@/components";

interface ShopItem {
  id: string;
  name: string;
  description: string | null;
  kind: "plan_days" | "badge";
  costPoints: number;
  amount: number;
  planId: string | null;
  badgeId: string | null;
  isActive: boolean;
  planName: string | null;
  badgeName: string | null;
}

interface PlanRow {
  id: string;
  name: string;
  isActive: boolean;
}

interface BadgeRow {
  id: string;
  name: string;
  description?: string | null;
}

export default function AdminPointsPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const toast = useToast();

  const isAdmin = Boolean(
    user?.roles?.some((r) => r === "admin" || r === "super_admin")
  );

  const itemsRes = useApiResource<{ items: ShopItem[] }>(
    isAdmin ? "/points/admin/shop-items" : null
  );
  const plansRes = useApiResource<{ plans: PlanRow[] }>(
    isAdmin ? "/plans" : null
  );
  const badgesRes = useApiResource<{ badges: BadgeRow[] }>(
    isAdmin ? "/badges" : null
  );

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<"plan_days" | "badge">("plan_days");
  const [costPoints, setCostPoints] = useState("300");
  const [amount, setAmount] = useState("3");
  const [planId, setPlanId] = useState("");
  const [badgeId, setBadgeId] = useState("");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editCost, setEditCost] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const activePlans = (plansRes.data?.plans ?? []).filter((p) => p.isActive !== false);
  const badges = badgesRes.data?.badges ?? [];

  const effectivePlanId =
    planId || (activePlans.find((p) => p.name === "premium") ?? activePlans[0])?.id || "";
  const effectiveBadgeId = badgeId || badges[0]?.id || "";

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    setFormError(null);
    try {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        description: description.trim() ? description.trim() : null,
        kind,
        costPoints: Number.parseInt(costPoints, 10),
        isActive: true,
      };
      if (kind === "plan_days") {
        payload.planId = effectivePlanId;
        payload.amount = Number.parseInt(amount, 10) || 1;
      } else {
        payload.badgeId = effectiveBadgeId;
      }
      await apiFetch("/points/admin/shop-items", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      toast.success({ title: t("adminPoints.created") });
      setName("");
      setDescription("");
      await itemsRes.refetch();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleActive(item: ShopItem) {
    setBusyId(item.id);
    setActionError(null);
    try {
      await apiFetch(`/points/admin/shop-items/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !item.isActive }),
      });
      toast.success({ title: t("adminPoints.updated") });
      await itemsRes.refetch();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveEdit(item: ShopItem) {
    setBusyId(item.id);
    setActionError(null);
    try {
      const payload: Record<string, unknown> = {
        name: editName.trim(),
        description: editDesc.trim() ? editDesc.trim() : null,
        costPoints: Number.parseInt(editCost, 10),
      };
      if (item.kind === "plan_days") {
        payload.amount = Number.parseInt(editAmount, 10) || 1;
      }
      await apiFetch(`/points/admin/shop-items/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      toast.success({ title: t("adminPoints.updated") });
      setEditingId(null);
      await itemsRes.refetch();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(item: ShopItem) {
    setBusyId(item.id);
    setActionError(null);
    try {
      await apiFetch(`/points/admin/shop-items/${item.id}`, { method: "DELETE" });
      toast.success({ title: t("adminPoints.deleted") });
      await itemsRes.refetch();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      title={t("adminPoints.title")}
      description={t("adminPoints.subtitle")}
      loadingLabel={t("common.loading")}
    >
      {!isAdmin ? (
        <div className="mt-section-gap">
          <EmptyState
            title={t("admin.denied")}
            description={t("admin.deniedDesc")}
            action={{ href: "/dashboard", label: t("classement.backToDashboard") }}
          />
        </div>
      ) : (
        <div className="mt-section-gap space-y-section-gap">
          <Card as="section" aria-label={t("adminPoints.createTitle")}>
            <h2 className="font-display text-h3 font-semibold text-text-primary">
              {t("adminPoints.createTitle")}
            </h2>
            <form onSubmit={handleCreate} className="mt-4 grid gap-4 sm:grid-cols-2">
              <Input
                id="shop-name"
                label={t("adminPoints.name")}
                placeholder={t("adminPoints.namePh")}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
              <Input
                id="shop-cost"
                label={t("adminPoints.costPoints")}
                type="number"
                min={1}
                max={1000000}
                value={costPoints}
                onChange={(e) => setCostPoints(e.target.value)}
                required
              />
              <Select
                id="shop-kind"
                label={t("adminPoints.kind")}
                value={kind}
                onChange={(e) => setKind(e.target.value as "plan_days" | "badge")}
              >
                <option value="plan_days">{t("adminPoints.kindPlanDays")}</option>
                <option value="badge">{t("adminPoints.kindBadge")}</option>
              </Select>

              {kind === "plan_days" ? (
                <div className="grid grid-cols-2 gap-3">
                  <Select
                    id="shop-plan"
                    label={t("adminPoints.plan")}
                    value={effectivePlanId}
                    onChange={(e) => setPlanId(e.target.value)}
                    required
                  >
                    {activePlans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                  <Input
                    id="shop-days"
                    label={t("adminPoints.amount")}
                    type="number"
                    min={1}
                    max={365}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    required
                  />
                </div>
              ) : (
                <Select
                  id="shop-badge"
                  label={t("adminPoints.badge")}
                  value={effectiveBadgeId}
                  onChange={(e) => setBadgeId(e.target.value)}
                  required
                >
                  {badges.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              )}

              <div className="sm:col-span-2">
                <Input
                  id="shop-desc"
                  label={t("adminPoints.description")}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>

              {formError ? (
                <p role="alert" className="sm:col-span-2 text-meta text-danger">
                  {formError}
                </p>
              ) : null}

              <div className="sm:col-span-2 flex justify-end">
                <Button type="submit" variant="primary" disabled={creating || !name.trim()}>
                  {creating ? "…" : t("adminPoints.createBtn")}
                </Button>
              </div>
            </form>
          </Card>

          <section aria-label={t("adminPoints.listTitle")} className="space-y-3">
            <h2 className="font-display text-h3 font-semibold text-text-primary">
              {t("adminPoints.listTitle")}
            </h2>

            {actionError ? (
              <p role="alert" className="rounded-panel border border-danger/30 bg-danger/10 px-3 py-2 text-meta text-danger">
                {actionError}
              </p>
            ) : null}

            {itemsRes.isLoading ? (
              <LoadingSkeleton className="h-48 w-full rounded-card" />
            ) : itemsRes.error ? (
              <ErrorState message={itemsRes.error} onRetry={() => void itemsRes.refetch()} />
            ) : (itemsRes.data?.items ?? []).length === 0 ? (
              <Card>
                <p className="text-meta text-text-secondary">{t("adminPoints.empty")}</p>
              </Card>
            ) : (
              <ul className="space-y-3">
                {(itemsRes.data?.items ?? []).map((item) => {
                  const isEditing = editingId === item.id;
                  const busy = busyId === item.id;
                  return (
                    <Card as="li" key={item.id} className="space-y-3">
                      {isEditing ? (
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Input
                            id={`edit-name-${item.id}`}
                            label={t("adminPoints.name")}
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                          />
                          <Input
                            id={`edit-cost-${item.id}`}
                            label={t("adminPoints.costPoints")}
                            type="number"
                            min={1}
                            value={editCost}
                            onChange={(e) => setEditCost(e.target.value)}
                          />
                          {item.kind === "plan_days" ? (
                            <Input
                              id={`edit-days-${item.id}`}
                              label={t("adminPoints.amount")}
                              type="number"
                              min={1}
                              max={365}
                              value={editAmount}
                              onChange={(e) => setEditAmount(e.target.value)}
                            />
                          ) : null}
                          <div className="sm:col-span-2">
                            <Input
                              id={`edit-desc-${item.id}`}
                              label={t("adminPoints.description")}
                              value={editDesc}
                              onChange={(e) => setEditDesc(e.target.value)}
                            />
                          </div>
                          <div className="sm:col-span-2 flex justify-end gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() => setEditingId(null)}
                            >
                              {t("common.cancel")}
                            </Button>
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              disabled={busy || !editName.trim()}
                              onClick={() => void handleSaveEdit(item)}
                            >
                              {t("adminPoints.save")}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-display text-body font-semibold text-text-primary">
                                {item.name}
                              </span>
                              <span
                                className={cx(
                                  "rounded-pill border px-2 py-0.5 text-caption font-medium",
                                  item.isActive
                                    ? "border-success/40 bg-success/10 text-success"
                                    : "border-border bg-surface-2 text-text-tertiary"
                                )}
                              >
                                {item.isActive ? t("adminPoints.active") : t("adminPoints.inactive")}
                              </span>
                              <span className="rounded-pill bg-accent-primary/15 px-2 py-0.5 text-caption font-semibold text-accent-soft">
                                {item.costPoints} {t("pts.unit")}
                              </span>
                            </div>
                            {item.description ? (
                              <p className="text-meta text-text-secondary">{item.description}</p>
                            ) : null}
                            <p className="text-caption text-text-tertiary">
                              {item.kind === "plan_days"
                                ? `${item.planName ?? "Plan"} · ${item.amount} ${t("pts.daysSuffix")}`
                                : `Badge · ${item.badgeName ?? "—"}`}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleToggleActive(item)}
                            >
                              {item.isActive ? t("adminPoints.toggleInactive") : t("adminPoints.toggleActive")}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() => {
                                setEditingId(item.id);
                                setEditName(item.name);
                                setEditDesc(item.description ?? "");
                                setEditCost(String(item.costPoints));
                                setEditAmount(String(item.amount));
                              }}
                            >
                              {t("adminPoints.edit")}
                            </Button>
                            <Button
                              type="button"
                              variant="danger"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleDelete(item)}
                            >
                              {t("adminPoints.delete")}
                            </Button>
                          </div>
                        </div>
                      )}
                    </Card>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </PageShell>
  );
}
