"use client";

import { useMemo, useState } from "react";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingSkeleton,
  PageShell,
  PaginationControls,
} from "@/components";
import { Input, Select } from "@/components/Field";

interface ReportItem {
  id: string;
  targetType: string;
  targetId: string;
  reason: string;
  severity: string;
  status: string;
  createdAt: string;
  reporter: { fullName: string | null };
  snippet?: string;
}

interface QueueResponse {
  items: ReportItem[];
  pagination: { page: number; limit: number; total: number };
}

function canModerate(roles: string[] | undefined): boolean {
  if (!roles) return false;
  return roles.includes("moderator") || roles.includes("admin") || roles.includes("super_admin");
}

// Mirrors moderationQueueQuerySchema in src/routes/moderation.routes.ts.
const REPORT_STATUSES = ["open", "in_review", "resolved", "dismissed"] as const;
const REPORT_SEVERITIES = ["critical", "high", "normal", "low"] as const;
type ReportStatus = (typeof REPORT_STATUSES)[number];
type ReportSeverity = (typeof REPORT_SEVERITIES)[number];
const QUEUE_PAGE_SIZE = 20;

export default function AdminReportsPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const canFetch = isHydrated && !!user;
  const allowed = canModerate(user?.roles);

  const [statusFilter, setStatusFilter] = useState<ReportStatus>("open");
  const [severityFilter, setSeverityFilter] = useState<"" | ReportSeverity>("");
  const [page, setPage] = useState(1);
  const queueQuery = new URLSearchParams({
    status: statusFilter,
    page: String(page),
    limit: String(QUEUE_PAGE_SIZE),
  });
  if (severityFilter) queueQuery.set("severity", severityFilter);

  const { data, error, isLoading, refetch } = useApiResource<QueueResponse>(
    allowed && canFetch ? `/moderation/queue?${queueQuery.toString()}` : null
  );
  const items = useMemo(() => data?.items ?? [], [data]);
  const totalPages = data ? Math.max(1, Math.ceil(data.pagination.total / data.pagination.limit)) : 1;

  function statusLabel(status: string): string {
    if (status === "open") return t("admin.reportsStatusOpen");
    if (status === "in_review") return t("admin.reportsStatusInReview");
    if (status === "resolved") return t("admin.reportsResolved");
    if (status === "dismissed") return t("admin.reportsDismissed");
    return status;
  }

  function severityLabel(severity: string): string {
    if (severity === "critical") return t("admin.reportsSeverityCritical");
    if (severity === "high") return t("admin.reportsSeverityHigh");
    if (severity === "normal") return t("admin.reportsSeverityNormal");
    if (severity === "low") return t("admin.reportsSeverityLow");
    return severity;
  }

  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolution, setResolution] = useState<string>("resolved");
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [restrictId, setRestrictId] = useState("");
  const [restrictDays, setRestrictDays] = useState("1");
  const [restrictReason, setRestrictReason] = useState("");
  const [confirmRestrict, setConfirmRestrict] = useState(false);

  async function handleResolve() {
    if (!resolvingId) return;
    setActionError(null);
    setWorking(true);
    try {
      // No resolution-note column exists on Report (prisma/schema.prisma), so no
      // note is collected or sent — the UI must not imply one is stored.
      await apiFetch(`/moderation/reports/${resolvingId}/resolve`, {
        method: "POST",
        body: JSON.stringify({ resolution }),
      });
      setResolvingId(null);
      refetch();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setWorking(false);
    }
  }

  async function handleRestrict() {
    setActionError(null);
    setWorking(true);
    try {
      const days = Number(restrictDays);
      await apiFetch(`/moderation/users/${restrictId.trim()}/restrict`, {
        method: "POST",
        body: JSON.stringify({
          reason: restrictReason.trim(),
          ...(Number.isInteger(days) && days >= 1 ? { durationDays: days } : {}),
        }),
      });
      setConfirmRestrict(false);
      setRestrictId("");
      setRestrictReason("");
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setWorking(false);
    }
  }

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="narrow"
      title={t("admin.reports")}
      loadingLabel={t("common.loading")}
    >
      {!allowed ? (
        <EmptyState title={t("admin.denied")} description={t("admin.deniedDesc")} action={{ label: t("classement.backToDashboard"), href: "/dashboard" }} />
      ) : (
        <>
          <h2 className="mt-section-gap font-display text-h3 font-semibold text-text-primary">{t("admin.reportsQueue")}</h2>

          <div data-reports-filters className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              id="admin-reports-status"
              label={t("admin.reportsFilterStatus")}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as ReportStatus);
                setPage(1);
              }}
            >
              {REPORT_STATUSES.map((s) => (
                <option key={s} value={s}>{statusLabel(s)}</option>
              ))}
            </Select>
            <Select
              id="admin-reports-severity"
              label={t("admin.reportsFilterSeverity")}
              value={severityFilter}
              onChange={(e) => {
                setSeverityFilter(e.target.value as "" | ReportSeverity);
                setPage(1);
              }}
            >
              <option value="">{t("admin.reportsSeverityAll")}</option>
              {REPORT_SEVERITIES.map((s) => (
                <option key={s} value={s}>{severityLabel(s)}</option>
              ))}
            </Select>
          </div>

          {isLoading && <LoadingSkeleton className="mt-4 h-5 w-48" ariaLabel={t("common.loading")} />}
          {error && <ErrorState message={error} onRetry={refetch} className="mt-4" />}

          {!isLoading && !error && items.length === 0 && (
            <p className="mt-4 text-meta text-text-secondary">{t("admin.reportsEmpty")}</p>
          )}

          <ul className="mt-4 flex flex-col gap-card-gap">
            {items.map((item) => (
              <Card as="li" key={item.id}>
                <p className="text-body font-medium text-text-primary">{item.reason}</p>
                <p className="mt-1 text-meta text-text-secondary">
                  {severityLabel(item.severity)} · {statusLabel(item.status)} · {item.targetType}
                </p>
                {item.snippet ? (
                  <p className="mt-2 border-l-2 border-border pl-3 text-meta text-text-secondary">{item.snippet}</p>
                ) : null}
                {item.status === "open" && (
                  <Button variant="outline" width="full" onClick={() => { setResolvingId(item.id); setResolution("resolved"); setActionError(null); }} className="mt-3">
                    {t("admin.reportsResolve")}
                  </Button>
                )}
              </Card>
            ))}
          </ul>

          {data && totalPages > 1 ? (
            <div className="mt-4">
              <PaginationControls
                idPrefix="admin-reports"
                page={page}
                totalPages={totalPages}
                disabled={isLoading}
                onPageChange={setPage}
              />
            </div>
          ) : null}

          <Card className="mt-section-gap">
            <h2 className="font-display text-h3 font-semibold text-text-primary">{t("admin.reportsRestrict")}</h2>
            <p className="mt-1 text-meta text-text-tertiary">{t("admin.reportsRestrictNote")}</p>
            <div className="mt-4 flex flex-col gap-4">
              <Input
                id="admin-restrict-user"
                label={t("admin.rolesUuid")}
                value={restrictId}
                onChange={(e) => setRestrictId(e.target.value.trim())}
                placeholder="00000000-0000-0000-0000-000000000000"
              />
              <Input
                id="admin-restrict-days"
                label={t("admin.reportsDuration")}
                hint={t("admin.reportsDurationHint")}
                type="number"
                min={1}
                value={restrictDays}
                onChange={(e) => setRestrictDays(e.target.value)}
              />
              <Input
                id="admin-restrict-reason"
                label={t("admin.reportsReason")}
                value={restrictReason}
                onChange={(e) => setRestrictReason(e.target.value)}
              />
              <Button
                variant="outline"
                width="full"
                onClick={() => setConfirmRestrict(true)}
                disabled={working || !restrictId || !restrictReason.trim()}
              >
                {t("admin.reportsRestrictGo")}
              </Button>
            </div>
            {actionError && <ErrorState message={actionError} className="mt-4" />}
          </Card>

          <ConfirmDialog
            open={resolvingId !== null}
            title={t("admin.reportsResolve")}
            description={t("admin.reportsResolveConfirm")}
            confirmLabel={t("admin.reportsResolveGo")}
            cancelLabel={t("common.cancel")}
            isConfirming={working}
            confirmError={actionError}
            onConfirm={handleResolve}
            onCancel={() => { setResolvingId(null); setActionError(null); }}
          >
            <Select id="admin-resolve-resolution" label={t("admin.reportsResolution")} value={resolution} onChange={(e) => setResolution(e.target.value)}>
              <option value="resolved">{t("admin.reportsResolved")}</option>
              <option value="dismissed">{t("admin.reportsDismissed")}</option>
            </Select>
          </ConfirmDialog>

          <ConfirmDialog
            open={confirmRestrict}
            title={t("admin.reportsRestrict")}
            description={t("admin.reportsRestrictConfirm", { days: restrictDays || "∞" })}
            confirmLabel={t("admin.reportsRestrictGo")}
            cancelLabel={t("common.cancel")}
            tone="danger"
            isConfirming={working}
            confirmError={actionError}
            onConfirm={handleRestrict}
            onCancel={() => { setConfirmRestrict(false); setActionError(null); }}
          />
        </>
      )}
    </PageShell>
  );
}
