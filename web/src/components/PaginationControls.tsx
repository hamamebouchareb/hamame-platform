"use client";

import { Button } from "@/components/Button";
import { useLanguage } from "@/context/LanguageContext";

interface PaginationControlsProps {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  disabled?: boolean;
  /** Optional id prefix so e2e selectors can target a specific list. */
  idPrefix?: string;
}

/** Previous / Next pager for offset-paginated admin lists (?page=&limit=). */
export function PaginationControls({
  page,
  totalPages,
  onPageChange,
  disabled = false,
  idPrefix = "pager",
}: PaginationControlsProps) {
  const { t } = useLanguage();
  const safeTotal = Math.max(1, totalPages);
  return (
    <nav
      aria-label={t("common.pagination")}
      data-pagination={idPrefix}
      className="flex flex-wrap items-center justify-between gap-3"
    >
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-pager-prev={idPrefix}
        disabled={disabled || page <= 1}
        onClick={() => onPageChange(page - 1)}
      >
        {t("common.prevPage")}
      </Button>
      <span className="text-caption text-text-secondary tabular-nums">
        {t("common.pageOf", { page: String(page), total: String(safeTotal) })}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-pager-next={idPrefix}
        disabled={disabled || page >= safeTotal}
        onClick={() => onPageChange(page + 1)}
      >
        {t("common.nextPage")}
      </Button>
    </nav>
  );
}
