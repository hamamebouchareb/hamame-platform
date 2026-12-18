"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { apiFetch, ApiError } from "@/lib/api";
import {
  emitNotesChanged,
  getNoteAccentMeta,
  onNotesChanged,
  parseNoteAccent,
  serializeNoteAccent,
  tagLabel,
  type NoteAccentId,
} from "@/lib/notes-sync";
import { Icon } from "@/components/Icon";
import { Button } from "@/components/Button";
import { MarkdownContent } from "@/components/MarkdownContent";
import { RichNoteEditor, type RichNoteQuickInsert } from "@/components/RichNoteEditor";
import { useToast } from "@/components/Toast";
import type { Note } from "@/lib/types";

export interface NoteComposerProps {
  questionId?: string;
  lessonId?: string;
  quickInsert?: RichNoteQuickInsert;
  className?: string;
}

interface ComposerDraft {
  targetKey: string;
  open: boolean;
  bodyText: string;
  tags: string[];
  accent: NoteAccentId;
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
    accent: "default",
    isFavorite: false,
    saved: false,
    error: null,
  };
}

/** Inline note composer & persisted per-item note list for questions, results, and lessons. */
export function NoteComposer({ questionId, lessonId, quickInsert, className }: NoteComposerProps) {
  const { t } = useLanguage();
  const toast = useToast();
  const targetKey = `${questionId ?? ""}:${lessonId ?? ""}`;

  const [draftState, setDraftState] = useState<ComposerDraft>(() => emptyDraft(targetKey));
  const [saving, setSaving] = useState(false);

  const [notes, setNotes] = useState<Note[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [editTags, setEditTags] = useState<string[]>([]);
  const [editAccent, setEditAccent] = useState<NoteAccentId>("default");
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  const draft = draftState.targetKey === targetKey ? draftState : emptyDraft(targetKey);

  useEffect(() => {
    if (!questionId && !lessonId) return;
    let cancelled = false;
    const params = new URLSearchParams({ page: "1", limit: "50" });
    if (questionId) params.set("questionId", questionId);
    if (lessonId) params.set("lessonId", lessonId);
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setLoadingNotes(true);
      setListError(null);
      setEditingId(null);
      try {
        const res = await apiFetch<{ notes: Note[] }>(`/notes?${params.toString()}`);
        if (!cancelled) setNotes(res.notes);
      } catch (err) {
        if (!cancelled) {
          setListError(err instanceof ApiError ? err.message : t("notes.loadError"));
        }
      } finally {
        if (!cancelled) setLoadingNotes(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [targetKey, questionId, lessonId, t]);

  useEffect(() => {
    return onNotesChanged((detail) => {
      if (detail.action === "create" && detail.note) {
        const matches =
          (questionId && detail.note.questionId === questionId) ||
          (lessonId && detail.note.lessonId === lessonId);
        if (matches) {
          setNotes((prev) => [detail.note!, ...prev.filter((n) => n.id !== detail.note!.id)]);
        }
      } else if (detail.action === "update" && detail.note) {
        setNotes((prev) => prev.map((n) => (n.id === detail.note!.id ? detail.note! : n)));
      } else if (detail.action === "delete" && detail.id) {
        setNotes((prev) => prev.filter((n) => n.id !== detail.id));
      }
    });
  }, [questionId, lessonId]);

  function updateDraft(patch: Partial<ComposerDraft>) {
    setDraftState((prev) => {
      const base = prev.targetKey === targetKey ? prev : emptyDraft(targetKey);
      return { ...base, ...patch };
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = draft.bodyText.trim();
    if (!trimmed || saving || (!questionId && !lessonId)) return;
    updateDraft({ error: null });
    setSaving(true);
    try {
      const { note } = await apiFetch<{ note: Note }>("/notes", {
        method: "POST",
        body: JSON.stringify({
          ...(questionId ? { questionId } : {}),
          ...(lessonId ? { lessonId } : {}),
          bodyText: serializeNoteAccent(trimmed, draft.accent),
          tags: draft.tags,
          isFavorite: draft.isFavorite,
        }),
      });
      setNotes((prev) => [note, ...prev.filter((n) => n.id !== note.id)]);
      emitNotesChanged({ action: "create", note });
      toast.success({ title: t("noteComposer.saved") });
      updateDraft({
        open: false,
        bodyText: "",
        tags: [],
        accent: "default",
        isFavorite: false,
        saved: true,
        error: null,
      });
    } catch (err) {
      updateDraft({
        error: err instanceof ApiError ? err.message : t("notes.saveError"),
      });
    } finally {
      setSaving(false);
    }
  }

  async function handlePatch(
    id: string,
    patch: { bodyText?: string; tags?: string[]; isFavorite?: boolean }
  ) {
    setMutatingId(id);
    setListError(null);
    try {
      const { note } = await apiFetch<{ note: Note }>(`/notes/${id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setNotes((prev) => prev.map((n) => (n.id === id ? note : n)));
      emitNotesChanged({ action: "update", note });
      if (patch.bodyText !== undefined) setEditingId(null);
    } catch (err) {
      setListError(err instanceof ApiError ? err.message : t("notes.saveError"));
    } finally {
      setMutatingId(null);
    }
  }

  async function handleDelete(id: string) {
    setMutatingId(id);
    setListError(null);
    try {
      await apiFetch(`/notes/${id}`, { method: "DELETE" });
      setNotes((prev) => prev.filter((n) => n.id !== id));
      emitNotesChanged({ action: "delete", id });
      toast.success({ title: t("notes.deleted") });
    } catch (err) {
      setListError(err instanceof ApiError ? err.message : t("notes.deleteError"));
    } finally {
      setMutatingId(null);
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
          {notes.length > 0 ? (
            <span className="rounded-pill bg-accent-primary/15 px-1.5 py-0.5 text-[11px] font-semibold text-accent-soft">
              {notes.length}
            </span>
          ) : null}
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
        <form onSubmit={handleSubmit} className="space-y-2">
          <RichNoteEditor
            id={`note-body-${targetKey}`}
            value={draft.bodyText}
            onChange={(next) => updateDraft({ bodyText: next })}
            tags={draft.tags}
            onTagsChange={(next) => updateDraft({ tags: next })}
            accent={draft.accent}
            onAccentChange={(next) => updateDraft({ accent: next })}
            isFavorite={draft.isFavorite}
            onFavoriteChange={(next) => updateDraft({ isFavorite: next })}
            quickInsert={quickInsert}
            disabled={saving}
            status={saving ? "saving" : draft.bodyText.trim() ? "dirty" : "idle"}
          />

          {draft.error ? (
            <p role="alert" className="text-caption text-danger">
              {draft.error}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => updateDraft({ open: false, error: null })}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={saving || !draft.bodyText.trim()}
            >
              {saving ? t("noteComposer.saving") : t("noteComposer.save")}
            </Button>
          </div>
        </form>
      ) : null}

      {listError ? (
        <p role="alert" className="text-caption text-danger">
          {listError}
        </p>
      ) : null}

      {loadingNotes && notes.length === 0 ? null : notes.length > 0 ? (
        <ul className="flex flex-col gap-2" aria-label={t("notes.title")}>
          {notes.map((note) => {
            const isEditing = editingId === note.id;
            const busy = mutatingId === note.id;
            const parsed = parseNoteAccent(note.bodyText);
            const accentMeta = getNoteAccentMeta(parsed.accent);
            return (
              <li
                key={note.id}
                className={cx(
                  "rounded-panel border border-border border-l-4 bg-surface-1 p-3 text-text-primary",
                  accentMeta.borderClass,
                  accentMeta.tintClass
                )}
              >
                {isEditing ? (
                  <div className="space-y-2">
                    <RichNoteEditor
                      value={editBody}
                      onChange={setEditBody}
                      tags={editTags}
                      onTagsChange={setEditTags}
                      accent={editAccent}
                      onAccentChange={setEditAccent}
                      quickInsert={quickInsert}
                      disabled={busy}
                      status={busy ? "saving" : "dirty"}
                    />
                    <div className="flex justify-end gap-2">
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
                        disabled={busy || !editBody.trim()}
                        onClick={() =>
                          void handlePatch(note.id, {
                            bodyText: serializeNoteAccent(editBody.trim(), editAccent),
                            tags: editTags,
                          })
                        }
                      >
                        {t("noteComposer.save")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <MarkdownContent text={note.bodyText} compact />
                )}

                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {note.tags.map((slug) => (
                    <span
                      key={slug}
                      className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-caption text-text-secondary"
                    >
                      {tagLabel(slug, t)}
                    </span>
                  ))}
                  <div className="ml-auto flex items-center gap-2.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePatch(note.id, { isFavorite: !note.isFavorite })}
                      aria-label={t(note.isFavorite ? "notes.favRemove" : "notes.favAdd")}
                      className={cx(
                        "text-meta transition disabled:opacity-50",
                        note.isFavorite ? "text-warning" : "text-text-tertiary hover:text-text-primary"
                      )}
                    >
                      {note.isFavorite ? "★" : "☆"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setEditingId(note.id);
                        setEditBody(parsed.content);
                        setEditAccent(parsed.accent);
                        setEditTags(note.tags);
                      }}
                      className="text-caption font-medium text-text-secondary hover:text-text-primary disabled:opacity-50"
                    >
                      {t("notes.edit")}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDelete(note.id)}
                      className="text-caption font-medium text-danger hover:underline disabled:opacity-50"
                    >
                      {t("notes.delete")}
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
