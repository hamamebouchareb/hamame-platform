"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { apiFetch, ApiError } from "@/lib/api";
import {
  NOTE_TAG_META,
  emitNotesChanged,
  onNotesChanged,
  tagLabel,
} from "@/lib/notes-sync";
import { Icon } from "@/components/Icon";
import { Button } from "@/components/Button";
import { Input } from "@/components/Field";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { useToast } from "@/components/Toast";
import type { Note } from "@/lib/types";

export function NotesDrawerButton({ className }: { className?: string }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        data-testid="notes-drawer-button"
        onClick={() => setOpen(true)}
        aria-label={t("notes.openDrawer")}
        title={t("notes.openDrawer")}
        className={cx(
          "inline-flex min-h-touch-target min-w-touch-target shrink-0 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
          className
        )}
      >
        <Icon name="notes" size={18} />
      </button>
      <NotesDrawer open={open} onClose={() => setOpen(false)} />
    </>
  );
}

export function NotesDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const toast = useToast();
  const isClient = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );

  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  const fetchNotes = useCallback(
    async (qText: string, favOnly: boolean) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ page: "1", limit: "30" });
        if (qText.trim()) params.set("q", qText.trim());
        if (favOnly) params.set("favoritesOnly", "true");
        const res = await apiFetch<{ notes: Note[] }>(`/notes?${params.toString()}`);
        setNotes(res.notes);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : t("notes.loadError"));
      } finally {
        setLoading(false);
      }
    },
    [t]
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (!cancelled) await fetchNotes(query, favoritesOnly);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, query, favoritesOnly, fetchNotes]);

  useEffect(() => {
    return onNotesChanged((detail) => {
      if (detail.action === "create" && detail.note) {
        setNotes((prev) => [detail.note!, ...prev.filter((n) => n.id !== detail.note!.id)]);
      } else if (detail.action === "update" && detail.note) {
        setNotes((prev) => prev.map((n) => (n.id === detail.note!.id ? detail.note! : n)));
      } else if (detail.action === "delete" && detail.id) {
        setNotes((prev) => prev.filter((n) => n.id !== detail.id));
      }
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  async function patchNote(
    id: string,
    patch: { bodyText?: string; tags?: string[]; isFavorite?: boolean }
  ) {
    setMutatingId(id);
    setActionError(null);
    try {
      const { note } = await apiFetch<{ note: Note }>(`/notes/${id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setNotes((prev) => prev.map((n) => (n.id === id ? note : n)));
      emitNotesChanged({ action: "update", note });
      if (patch.bodyText !== undefined) setEditingId(null);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notes.saveError"));
    } finally {
      setMutatingId(null);
    }
  }

  async function deleteNote(id: string) {
    setMutatingId(id);
    setActionError(null);
    try {
      await apiFetch(`/notes/${id}`, { method: "DELETE" });
      setNotes((prev) => prev.filter((n) => n.id !== id));
      emitNotesChanged({ action: "delete", id });
      toast.success({ title: t("notes.deleted") });
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notes.deleteError"));
    } finally {
      setMutatingId(null);
    }
  }

  if (!open || !isClient) return null;

  return createPortal(
    <div
      data-testid="notes-drawer-backdrop"
      className="fixed inset-0 z-50 flex justify-end bg-[color:var(--color-overlay)]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        data-testid="notes-drawer"
        aria-label={t("notes.drawerTitle")}
        className="flex h-dvh w-full max-w-md flex-col border-l border-border bg-surface-1 text-text-primary shadow-card-lg"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <Icon name="notes" size={18} />
            <h2 className="font-display text-h3 font-semibold text-text-primary">
              {t("notes.drawerTitle")}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/notes"
              onClick={onClose}
              className="text-caption font-semibold text-text-primary underline underline-offset-2 hover:opacity-80"
            >
              {t("noteComposer.viewAll")}
            </Link>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("notes.closeDrawer")}
              className="inline-flex h-9 w-9 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary"
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <Input
            id="notes-drawer-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("notes.searchPh")}
            aria-label={t("notes.searchSr")}
            className="flex-1"
          />
          <button
            type="button"
            onClick={() => setFavoritesOnly((v) => !v)}
            aria-pressed={favoritesOnly}
            className={cx(
              "inline-flex min-h-touch-target shrink-0 items-center gap-1 rounded-pill border px-3 text-caption font-medium transition",
              favoritesOnly
                ? "border-warning/60 bg-warning/15 text-warning"
                : "border-border text-text-secondary hover:bg-surface-2"
            )}
          >
            ★ {t("notes.favorites")}
          </button>
        </div>

        {actionError ? (
          <p role="alert" className="border-b border-danger/30 bg-danger/10 px-4 py-2 text-caption text-danger">
            {actionError}
          </p>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading && notes.length === 0 ? (
            <div className="flex flex-col gap-2.5" aria-busy="true">
              {[0, 1, 2].map((i) => (
                <LoadingSkeleton key={i} className="h-20 w-full rounded-card" />
              ))}
            </div>
          ) : error ? (
            <div className="rounded-panel border border-danger/30 bg-danger/10 p-3 text-meta text-danger">
              <p>{error}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void fetchNotes(query, favoritesOnly)}
                className="mt-2"
              >
                {t("common.retry")}
              </Button>
            </div>
          ) : notes.length === 0 ? (
            <p className="py-8 text-center text-meta text-text-secondary">
              {t("notes.empty")}
            </p>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {notes.map((note) => {
                const isEditing = editingId === note.id;
                const busy = mutatingId === note.id;
                return (
                  <li
                    key={note.id}
                    className="rounded-card border border-border bg-surface-2 p-3"
                  >
                    {note.question ? (
                      <p className="text-caption font-medium text-text-tertiary line-clamp-1">
                        {t("notes.questionPrefix")} {note.question.label}
                      </p>
                    ) : note.lesson ? (
                      <p className="text-caption font-medium text-text-tertiary line-clamp-1">
                        {t("notes.lessonPrefix")} {note.lesson.title}
                      </p>
                    ) : null}

                    {isEditing ? (
                      <div className="mt-1.5 space-y-2">
                        <textarea
                          rows={3}
                          maxLength={2000}
                          value={editBody}
                          onChange={(e) => setEditBody(e.target.value)}
                          onKeyDown={(e) => e.stopPropagation()}
                          onKeyUp={(e) => e.stopPropagation()}
                          disabled={busy}
                          className="w-full rounded-input border border-border bg-surface-1 px-2.5 py-1.5 text-body text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
                        />
                        <div className="flex flex-wrap gap-1">
                          {NOTE_TAG_META.map((meta) => {
                            const active = note.tags.includes(meta.slug);
                            return (
                              <button
                                key={meta.slug}
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  const next = active
                                    ? note.tags.filter((s) => s !== meta.slug)
                                    : [...note.tags, meta.slug];
                                  void patchNote(note.id, { tags: next });
                                }}
                                className={cx(
                                  "rounded-pill border px-2 py-0.5 text-[11px] font-medium",
                                  active
                                    ? "border-accent-primary bg-accent-primary text-on-accent"
                                    : "border-border bg-surface-1 text-text-secondary"
                                )}
                              >
                                {meta.emoji} {t(meta.labelKey)}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setEditingId(null)}
                            disabled={busy}
                          >
                            {t("common.cancel")}
                          </Button>
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            disabled={busy || !editBody.trim()}
                            onClick={() => void patchNote(note.id, { bodyText: editBody.trim() })}
                          >
                            {t("noteComposer.save")}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-1 whitespace-pre-wrap text-body text-text-primary">
                        {note.bodyText}
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {note.tags.map((slug) => (
                        <span
                          key={slug}
                          className="rounded-pill border border-border bg-surface-1 px-2 py-0.5 text-[11px] text-text-secondary"
                        >
                          {tagLabel(slug, t)}
                        </span>
                      ))}
                      <div className="ml-auto flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void patchNote(note.id, { isFavorite: !note.isFavorite })}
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
                            setEditBody(note.bodyText);
                          }}
                          className="text-caption font-medium text-text-secondary hover:text-text-primary disabled:opacity-50"
                        >
                          {t("notes.edit")}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void deleteNote(note.id)}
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
          )}
        </div>
      </aside>
    </div>,
    document.body
  );
}
