"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import type { I18nKey } from "@/lib/i18n";
import { apiFetch, ApiError } from "@/lib/api";
import { Icon } from "@/components/Icon";
import { Button } from "@/components/Button";
import { useToast } from "@/components/Toast";

const NOTE_TAGS: Array<{ slug: string; emoji: string; labelKey: I18nKey }> = [
  { slug: "difficile", emoji: "🔴", labelKey: "notes.tagDifficult" },
  { slug: "facile", emoji: "🟢", labelKey: "notes.tagEasy" },
  { slug: "important", emoji: "⚡", labelKey: "notes.tagImportant" },
  { slug: "a_reviser", emoji: "📚", labelKey: "notes.tagToReview" },
  { slug: "compris", emoji: "✅", labelKey: "notes.tagUnderstood" },
  { slug: "piege", emoji: "⚠️", labelKey: "notes.tagTricky" },
];

export interface NoteComposerProps {
  questionId?: string;
  lessonId?: string;
  className?: string;
}

interface ComposerDraft {
  targetKey: string;
  open: boolean;
  bodyText: string;
  tags: string[];
  isFavorite: boolean;
  saved: boolean;
  error: string | null;
}

function emptyDraft(targetKey: string): ComposerDraft {
  return {
    targetKey,
    open: false,
    bodyText: "",
    tags: [],
    isFavorite: false,
    saved: false,
    error: null,
  };
}

/** Inline note composer for questions, results, and lessons. */
export function NoteComposer({ questionId, lessonId, className }: NoteComposerProps) {
  const { t } = useLanguage();
  const toast = useToast();
  const targetKey = `${questionId ?? ""}:${lessonId ?? ""}`;

  const [draftState, setDraftState] = useState<ComposerDraft>(() => emptyDraft(targetKey));
  const [saving, setSaving] = useState(false);

  const draft = draftState.targetKey === targetKey ? draftState : emptyDraft(targetKey);

  function updateDraft(patch: Partial<ComposerDraft>) {
    setDraftState((prev) => {
      const base = prev.targetKey === targetKey ? prev : emptyDraft(targetKey);
      return { ...base, ...patch };
    });
  }

  function toggleTag(slug: string) {
    const next = draft.tags.includes(slug)
      ? draft.tags.filter((tag) => tag !== slug)
      : [...draft.tags, slug];
    updateDraft({ tags: next });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = draft.bodyText.trim();
    if (!trimmed || saving || (!questionId && !lessonId)) return;
    updateDraft({ error: null });
    setSaving(true);
    try {
      await apiFetch("/notes", {
        method: "POST",
        body: JSON.stringify({
          ...(questionId ? { questionId } : {}),
          ...(lessonId ? { lessonId } : {}),
          bodyText: trimmed,
          tags: draft.tags,
          isFavorite: draft.isFavorite,
        }),
      });
      toast.success({ title: t("noteComposer.saved") });
      updateDraft({
        open: false,
        bodyText: "",
        tags: [],
        isFavorite: false,
        saved: true,
        error: null,
      });
    } catch (err) {
      updateDraft({
        error: err instanceof ApiError ? err.message : t("auth.genericError"),
      });
    } finally {
      setSaving(false);
    }
  }

  if (!questionId && !lessonId) return null;

  return (
    <div className={cx("flex flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => updateDraft({ open: !draft.open, error: null })}
          aria-expanded={draft.open}
          className="inline-flex min-h-touch-target items-center gap-2 rounded-control border border-border bg-surface-1 px-3.5 text-meta font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          <Icon name="notes" size={16} />
          <span>{t("noteComposer.add")}</span>
        </button>

        {draft.saved ? (
          <span className="inline-flex items-center gap-1.5 text-caption text-success">
            <span>✓ {t("noteComposer.saved")}</span>
            <Link
              href="/notes"
              className="font-medium text-accent-soft underline underline-offset-2 hover:text-text-primary"
            >
              {t("noteComposer.viewAll")}
            </Link>
          </span>
        ) : null}
      </div>

      {draft.open ? (
        <form
          onSubmit={handleSubmit}
          className="rounded-panel border border-border bg-surface-2 p-3 text-text-primary"
        >
          <label htmlFor={`note-body-${targetKey}`} className="sr-only">
            {t("noteComposer.placeholder")}
          </label>
          <textarea
            id={`note-body-${targetKey}`}
            rows={3}
            maxLength={2000}
            required
            value={draft.bodyText}
            placeholder={t("noteComposer.placeholder")}
            onChange={(e) => updateDraft({ bodyText: e.target.value })}
            onKeyDown={(e) => e.stopPropagation()}
            onKeyUp={(e) => e.stopPropagation()}
            disabled={saving}
            className="w-full rounded-input border border-border bg-surface-1 px-3 py-2 text-body text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50"
          />

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {NOTE_TAGS.map((tag) => {
              const selected = draft.tags.includes(tag.slug);
              return (
                <button
                  key={tag.slug}
                  type="button"
                  aria-pressed={selected}
                  disabled={saving}
                  onClick={() => toggleTag(tag.slug)}
                  className={cx(
                    "inline-flex items-center gap-1 rounded-pill border px-2.5 py-1 text-caption font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                    selected
                      ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                      : "border-border bg-surface-1 text-text-secondary hover:bg-surface-3"
                  )}
                >
                  <span aria-hidden>{tag.emoji}</span>
                  <span>{t(tag.labelKey)}</span>
                </button>
              );
            })}

            <button
              type="button"
              aria-pressed={draft.isFavorite}
              disabled={saving}
              onClick={() => updateDraft({ isFavorite: !draft.isFavorite })}
              className={cx(
                "ml-auto inline-flex items-center gap-1 rounded-pill border px-2.5 py-1 text-caption font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                draft.isFavorite
                  ? "border-warning/60 bg-warning/15 text-warning"
                  : "border-border bg-surface-1 text-text-secondary hover:bg-surface-3"
              )}
            >
              <span aria-hidden>{draft.isFavorite ? "★" : "☆"}</span>
              <span>{t("noteComposer.favorite")}</span>
            </button>
          </div>

          {draft.error ? (
            <p role="alert" className="mt-2 text-caption text-danger">
              {draft.error}
            </p>
          ) : null}

          <div className="mt-3 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => updateDraft({ open: false, error: null })}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={saving || draft.bodyText.trim().length === 0}
            >
              {saving ? t("noteComposer.saving") : t("noteComposer.save")}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
