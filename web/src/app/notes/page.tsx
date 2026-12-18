"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  NOTE_TAG_META,
  emitNotesChanged,
  getNoteAccentMeta,
  onNotesChanged,
  parseNoteAccent,
  serializeNoteAccent,
  tagLabel,
  type NoteAccentId,
} from "@/lib/notes-sync";
import { Button, Card, EmptyState, ErrorState, Input, LoadingSkeleton, MarkdownContent, PageShell } from "@/components";
import { useToast } from "@/components/Toast";
import type { Note } from "@/lib/types";

const PAGE_LIMIT = 20;

interface NotesResponse {
  notes: Note[];
  pagination: { page: number; limit: number; total: number };
}

interface NoteFilters {
  q: string;
  tag: string;
  favoritesOnly: boolean;
}

const EMPTY_FILTERS: NoteFilters = { q: "", tag: "", favoritesOnly: false };

function formatDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleString(localeFor(lang), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function filtersQuery(filters: NoteFilters): string {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.append("q", filters.q.trim());
  if (filters.tag) params.append("tag", filters.tag);
  if (filters.favoritesOnly) params.append("favoritesOnly", "true");
  const query = params.toString();
  return query ? `&${query}` : "";
}

export default function NotesPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();
  const toast = useToast();

  const [notes, setNotes] = useState<Note[]>([]);
  const [page, setPage] = useState(0); // 0 = nothing loaded yet
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [filters, setFilters] = useState<NoteFilters>(EMPTY_FILTERS);
  const [searchInput, setSearchInput] = useState("");
  const [editingTagsId, setEditingTagsId] = useState<string | null>(null);
  const [editingBodyId, setEditingBodyId] = useState<string | null>(null);
  const [editBodyText, setEditBodyText] = useState("");
  const [editBodyAccent, setEditBodyAccent] = useState<NoteAccentId>("default");
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadPage = useCallback(async (pageToLoad: number, activeFilters: NoteFilters) => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await apiFetch<NotesResponse>(
        `/notes?page=${pageToLoad}&limit=${PAGE_LIMIT}${filtersQuery(activeFilters)}`
      );
      setNotes((prev) => (pageToLoad === 1 ? response.notes : [...prev, ...response.notes]));
      setPage(response.pagination.page);
      setTotal(response.pagination.total);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("notes.loadError"));
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  // Initial fetch once auth hydrates.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (isHydrated && user && page === 0) {
      loadPage(1, EMPTY_FILTERS);
    }
  }, [isHydrated, user, page, loadPage]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Debounced live search (500ms); tag/favorite changes apply immediately.
  useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    },
    []
  );

  function applyFilters(next: NoteFilters) {
    // NOTE: page is deliberately NOT reset to 0 here — the initial-load effect
    // above fires on page===0, and resetting would refire it with EMPTY_FILTERS,
    // racing this filtered load. loadPage(1, …) replaces the list directly.
    setFilters(next);
    setNotes([]);
    loadPage(1, next);
  }

  function handleSearchChange(value: string) {
    setSearchInput(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      applyFilters({ ...filtersRef.current, q: value });
    }, 500);
  }

  // Mutable ref so the debounced timer always sees current non-search filters.
  // Written in an effect (never during render) — same convention as useApiList.
  const filtersRef = useRef(filters);
  useEffect(() => {
    filtersRef.current = filters;
  });

  useEffect(() => {
    return onNotesChanged((detail) => {
      if (detail.action === "create" && detail.note) {
        setNotes((prev) => [detail.note!, ...prev.filter((n) => n.id !== detail.note!.id)]);
        setTotal((prev) => prev + 1);
      } else if (detail.action === "update" && detail.note) {
        setNotes((prev) => prev.map((n) => (n.id === detail.note!.id ? { ...n, ...detail.note! } : n)));
      } else if (detail.action === "delete" && detail.id) {
        setNotes((prev) => prev.filter((n) => n.id !== detail.id));
        setTotal((prev) => Math.max(0, prev - 1));
      }
    });
  }, []);

  useEffect(() => {
    if (!isHydrated || !user) return;
    const onFocus = () => {
      void loadPage(1, filtersRef.current);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void loadPage(1, filtersRef.current);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isHydrated, user, loadPage]);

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
      setNotes((prev) => prev.map((entry) => (entry.id === id ? { ...entry, ...note } : entry)));
      emitNotesChanged({ action: "update", note });
      if (patch.tags !== undefined) setEditingTagsId(null);
      if (patch.bodyText !== undefined) setEditingBodyId(null);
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
      setNotes((prev) => prev.filter((entry) => entry.id !== id));
      setTotal((prev) => Math.max(0, prev - 1));
      emitNotesChanged({ action: "delete", id });
      toast.success({ title: t("notes.deleted") });
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notes.deleteError"));
    } finally {
      setMutatingId(null);
    }
  }

  function toggleTagFilter(slug: string) {
    applyFilters({ ...filters, tag: filters.tag === slug ? "" : slug });
  }

  function clearFilters() {
    setSearchInput("");
    applyFilters(EMPTY_FILTERS);
  }

  const hasMore = page > 0 && notes.length < total;
  const isEmpty = page > 0 && notes.length === 0 && !isLoading && !error;
  const hasActiveFilters = filters.q.trim() !== "" || filters.tag !== "" || filters.favoritesOnly;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="narrow"
      back={{ href: "/dashboard", label: t("classement.backToDashboard") }}
      title={t("notes.title")}
      description={t("notes.subtitle")}
      loadingLabel={t("common.loading")}
    >
        <div className="mt-4 flex flex-col gap-3">
          <label htmlFor="notes-search" className="block">
            <span className="sr-only">{t("notes.searchSr")}</span>
            <Input
              id="notes-search"
              type="search"
              value={searchInput}
              onChange={(event) => handleSearchChange(event.target.value)}
              placeholder={t("notes.searchPh")}
            />
          </label>

          <div className="flex flex-wrap gap-2" role="group" aria-label={t("notes.filterTags")}>
            {NOTE_TAG_META.map((meta) => {
              const active = filters.tag === meta.slug;
              return (
                <button
                  key={meta.slug}
                  type="button"
                  onClick={() => toggleTagFilter(meta.slug)}
                  aria-pressed={active}
                  className={cx(
                    "inline-flex min-h-touch-target items-center gap-1 rounded-pill border px-3 text-meta font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                    active
                      ? "border-accent-qcm bg-accent-qcm/15 text-text-primary"
                      : "border-border text-text-secondary hover:bg-surface-2"
                  )}
                >
                  {meta.emoji} {t(meta.labelKey)}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => applyFilters({ ...filters, favoritesOnly: !filters.favoritesOnly })}
              aria-pressed={filters.favoritesOnly}
              className={cx(
                "inline-flex min-h-touch-target items-center gap-1 rounded-pill border px-3 text-meta font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                filters.favoritesOnly
                  ? "border-accent-secondary bg-accent-secondary/15 text-text-primary"
                  : "border-border text-text-secondary hover:bg-surface-2"
              )}
            >
              ★ {t("notes.favorites")}
            </button>
          </div>

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="self-start text-meta font-medium text-accent-soft underline underline-offset-2 hover:text-accent-soft/80"
            >
              {t("notes.clearFilters")}
            </button>
          ) : null}
        </div>

        {actionError ? (
          <p role="alert" className="mt-4 rounded-panel border border-danger/30 bg-danger/10 px-3 py-2 text-meta text-danger">
            {actionError}
          </p>
        ) : null}

        {error ? (
          <ErrorState
            className="mt-4"
            message={error}
            onRetry={() => loadPage(page === 0 ? 1 : page, filters)}
          />
        ) : null}

        {isEmpty ? (
          <div className="mt-section-gap">
            <EmptyState
              title={t(hasActiveFilters ? "notes.emptyFiltered" : "notes.empty")}
              description={t(hasActiveFilters ? "notes.emptyFilteredDesc" : "notes.emptyDesc")}
              action={
                hasActiveFilters
                  ? { label: t("notes.clearFilters"), onClick: clearFilters }
                  : { label: t("dashboard.createQcm"), href: "/qcm" }
              }
            />
          </div>
        ) : null}

        {isLoading && notes.length === 0 && !error ? (
          <div className="mt-4 flex flex-col gap-3" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <LoadingSkeleton key={i} className="h-24 w-full rounded-card" />
            ))}
          </div>
        ) : null}

        {notes.length > 0 ? (
          <ul className="mt-4 flex flex-col gap-3">
            {notes.map((note) => {
              const parsed = parseNoteAccent(note.bodyText);
              const accentMeta = getNoteAccentMeta(parsed.accent);
              return (
              <Card
                as="li"
                key={note.id}
                className={cx("border-l-4", accentMeta.borderClass, accentMeta.tintClass)}
              >
                {note.question ? (
                  <p className="text-caption font-medium uppercase tracking-wide text-text-tertiary">
                    {t("notes.questionPrefix")} {note.question.label}
                  </p>
                ) : null}
                {note.lesson ? (
                  <p className="text-caption font-medium uppercase tracking-wide text-text-tertiary">
                    {t("notes.lessonPrefix")} {note.lesson.title}
                  </p>
                ) : null}
                {editingBodyId === note.id ? (
                  <div className="mt-2 space-y-2">
                    <textarea
                      rows={3}
                      maxLength={2000}
                      value={editBodyText}
                      onChange={(e) => setEditBodyText(e.target.value)}
                      disabled={mutatingId === note.id}
                      className="w-full rounded-input border border-border bg-surface-2 px-3 py-2 text-body text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={mutatingId === note.id}
                        onClick={() => setEditingBodyId(null)}
                      >
                        {t("common.cancel")}
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={mutatingId === note.id || !editBodyText.trim()}
                        onClick={() =>
                          void patchNote(note.id, {
                            bodyText: serializeNoteAccent(editBodyText.trim(), editBodyAccent),
                          })
                        }
                      >
                        {t("noteComposer.save")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-1.5">
                    <MarkdownContent text={note.bodyText} />
                  </div>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {note.tags.map((slug) => (
                    <span
                      key={slug}
                      className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-meta text-text-secondary"
                    >
                      {tagLabel(slug, t)}
                    </span>
                  ))}
                  <button
                    type="button"
                    onClick={() => patchNote(note.id, { isFavorite: !note.isFavorite })}
                    disabled={mutatingId === note.id}
                    aria-pressed={note.isFavorite}
                    aria-label={t(note.isFavorite ? "notes.favRemove" : "notes.favAdd")}
                    className={cx(
                      "inline-flex min-h-touch-target items-center rounded-pill border px-2 py-0.5 text-meta transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
                      note.isFavorite
                        ? "border-accent-secondary/60 text-accent-soft"
                        : "border-border text-text-tertiary hover:text-text-primary"
                    )}
                  >
                    ★
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingTagsId(editingTagsId === note.id ? null : note.id)}
                    aria-expanded={editingTagsId === note.id}
                    className="text-meta font-medium text-accent-soft underline underline-offset-2 hover:text-accent-soft/80"
                  >
                    Tags
                  </button>
                  <button
                    type="button"
                    disabled={mutatingId === note.id}
                      onClick={() => {
                        setEditingBodyId(note.id);
                        setEditBodyText(parsed.content);
                        setEditBodyAccent(parsed.accent);
                      }}
                    className="text-meta font-medium text-text-secondary hover:text-text-primary disabled:opacity-50"
                  >
                    {t("notes.edit")}
                  </button>
                  <button
                    type="button"
                    disabled={mutatingId === note.id}
                    onClick={() => void deleteNote(note.id)}
                    className="ml-auto text-meta font-medium text-danger hover:underline disabled:opacity-50"
                  >
                    {t("notes.delete")}
                  </button>
                </div>
                {editingTagsId === note.id ? (
                  <div className="mt-2 flex flex-wrap gap-2 border-t border-border pt-2" role="group" aria-label={t("notes.editTags")}>
                    {NOTE_TAG_META.map((meta) => {
                      const checked = note.tags.includes(meta.slug);
                      return (
                        <button
                          key={meta.slug}
                          type="button"
                          disabled={mutatingId === note.id}
                          onClick={() => {
                            const next = checked
                              ? note.tags.filter((tag) => tag !== meta.slug)
                              : [...note.tags, meta.slug];
                            patchNote(note.id, { tags: next });
                          }}
                          aria-pressed={checked}
                          className={cx(
                            "inline-flex min-h-touch-target items-center gap-1 rounded-pill border px-3 text-meta font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50",
                            checked
                              ? "border-accent-qcm bg-accent-qcm/15 text-text-primary"
                              : "border-border text-text-secondary hover:bg-surface-2"
                          )}
                        >
                          {meta.emoji} {t(meta.labelKey)}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                <p className="mt-1 text-meta text-text-tertiary">{formatDate(note.createdAt, lang)}</p>
              </Card>
              );
            })}
          </ul>
        ) : null}

        {hasMore ? (
          <Button
            variant="outline"
            width="full-mobile"
            onClick={() => loadPage(page + 1, filters)}
            disabled={isLoading}
            className="mt-4"
          >
            {isLoading ? t("common.loadingMore") : t("history.loadMore")}
          </Button>
        ) : null}
    </PageShell>
  );
}
