"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import {
  NOTE_ACCENT_META,
  NOTE_TAG_META,
  buildNotesMarkdownExport,
  emitNotesChanged,
  extractNoteTitle,
  getNoteAccentMeta,
  isLocalNoteId,
  loadLocalNotes,
  onNotesChanged,
  parseNoteAccent,
  saveLocalNotes,
  tagLabel,
  type NoteAccentId,
} from "@/lib/notes-sync";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  EnqueueReviewButton,
  ErrorState,
  Icon,
  Input,
  LoadingSkeleton,
  MarkdownContent,
  NoteEditorModal,
  NotesFlashcardModal,
  PageShell,
} from "@/components";
import type { NoteLinkOption } from "@/components/NoteEditorModal";
import { useToast } from "@/components/Toast";
import type { Note } from "@/lib/types";

const PAGE_LIMIT = 100;

interface NotesResponse {
  notes: Note[];
  pagination: { page: number; limit: number; total: number };
}

type SortMode = "newest" | "favorites" | "alpha";
type ViewMode = "grid" | "list";

function formatRelativeDate(
  iso: string,
  nowMs: number,
  lang: UiLanguage,
  t: (
    key: "notesHub.justNow" | "notesHub.minutesAgo" | "notesHub.hoursAgo" | "notesHub.daysAgo",
    vars?: Record<string, string | number | null | undefined>
  ) => string
): string {
  const time = new Date(iso).getTime();
  const diffSec = Math.max(0, Math.floor((nowMs - time) / 1000));
  if (diffSec < 60) return t("notesHub.justNow");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t("notesHub.minutesAgo", { n: diffMin });
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return t("notesHub.hoursAgo", { n: diffHours });
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays <= 7) return t("notesHub.daysAgo", { n: diffDays });
  return new Date(iso).toLocaleDateString(localeFor(lang), { dateStyle: "medium" });
}

export default function NotesPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { lang, t } = useLanguage();
  const toast = useToast();
  const [nowMs] = useState(() => Date.now());

  // Server notes + standalone local fiches merged cleanly
  const [serverNotes, setServerNotes] = useState<Note[]>([]);
  const [localNotes, setLocalNotes] = useState<Note[]>([]);
  const [page, setPage] = useState(0);
  const [serverTotal, setServerTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  // Instant filters, search, sort & view controls
  const [searchQuery, setSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [selectedAccent, setSelectedAccent] = useState<NoteAccentId | "all">("all");
  const [selectedTag, setSelectedTag] = useState<string>("");
  const [sortMode, setSortMode] = useState<SortMode>("newest");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");

  // Modals & transient feedback
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<Note | null>(null);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [deletingNote, setDeletingNote] = useState<Note | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [flashcardOpen, setFlashcardOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const userId = user?.id ?? "";

  const loadPage = useCallback(
    async (pageToLoad: number) => {
      setIsLoading(true);
      setError(null);
      try {
        const response = await apiFetch<NotesResponse>(
          `/notes?page=${pageToLoad}&limit=${PAGE_LIMIT}`
        );
        setServerNotes((prev) =>
          pageToLoad === 1 ? response.notes : [...prev, ...response.notes]
        );
        setPage(response.pagination.page);
        setServerTotal(response.pagination.total);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : t("notes.loadError"));
      } finally {
        setIsLoading(false);
      }
    },
    [t]
  );

  // Hydrate local fiches & fetch server notes once auth is ready
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!isHydrated || !userId) return;
    setLocalNotes(loadLocalNotes(userId));
    if (page === 0) {
      void loadPage(1);
    }
  }, [isHydrated, userId, page, loadPage]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Stay in sync with notes created/edited/deleted from NotesDrawer or NoteComposer
  useEffect(() => {
    return onNotesChanged((detail) => {
      if (detail.action === "create" && detail.note && !isLocalNoteId(detail.note.id)) {
        setServerNotes((prev) => [detail.note!, ...prev.filter((n) => n.id !== detail.note!.id)]);
        setServerTotal((prev) => prev + 1);
      } else if (detail.action === "update" && detail.note && !isLocalNoteId(detail.note.id)) {
        setServerNotes((prev) =>
          prev.map((n) => (n.id === detail.note!.id ? { ...n, ...detail.note! } : n))
        );
      } else if (detail.action === "delete" && detail.id && !isLocalNoteId(detail.id)) {
        setServerNotes((prev) => prev.filter((n) => n.id !== detail.id));
        setServerTotal((prev) => Math.max(0, prev - 1));
      }
    });
  }, []);

  const allNotes = useMemo(() => [...localNotes, ...serverNotes], [localNotes, serverNotes]);

  // Unique link targets from existing notes so students can attach a new fiche to a QCM or lesson
  const linkOptions = useMemo<NoteLinkOption[]>(() => {
    const seen = new Set<string>();
    const options: NoteLinkOption[] = [];
    for (const note of serverNotes) {
      if (note.question && !seen.has(`question:${note.question.id}`)) {
        seen.add(`question:${note.question.id}`);
        options.push({ kind: "question", id: note.question.id, label: note.question.label });
      }
      if (note.lesson && !seen.has(`lesson:${note.lesson.id}`)) {
        seen.add(`lesson:${note.lesson.id}`);
        options.push({ kind: "lesson", id: note.lesson.id, label: note.lesson.title });
      }
    }
    return options;
  }, [serverNotes]);

  // Summary strip stats
  const stats = useMemo(() => {
    const favoritesCount = allNotes.filter((n) => n.isFavorite).length;
    const tagSet = new Set<string>();
    for (const n of allNotes) {
      for (const slug of n.tags) tagSet.add(slug);
    }
    return {
      total: Math.max(allNotes.length, serverTotal + localNotes.length),
      favorites: favoritesCount,
      uniqueTags: tagSet.size,
    };
  }, [allNotes, serverTotal, localNotes.length]);

  // Real-time search + filters + sorting
  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = allNotes.filter((note) => {
      if (favoritesOnly && !note.isFavorite) return false;
      if (selectedTag && !note.tags.includes(selectedTag)) return false;
      const parsed = parseNoteAccent(note.bodyText);
      if (selectedAccent !== "all" && parsed.accent !== selectedAccent) return false;
      if (q) {
        const { title } = extractNoteTitle(note);
        const tagText = note.tags.map((slug) => tagLabel(slug, t)).join(" ");
        const haystack = [
          title,
          parsed.content,
          note.question?.label ?? "",
          note.lesson?.title ?? "",
          tagText,
          note.tags.join(" "),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortMode === "favorites") {
        if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
      if (sortMode === "alpha") {
        return extractNoteTitle(a).title.localeCompare(extractNoteTitle(b).title, localeFor(lang));
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [allNotes, favoritesOnly, selectedTag, selectedAccent, searchQuery, sortMode, lang, t]);

  const hasActiveFilters =
    searchQuery.trim() !== "" ||
    favoritesOnly ||
    selectedAccent !== "all" ||
    selectedTag !== "";

  function clearFilters() {
    setSearchQuery("");
    setFavoritesOnly(false);
    setSelectedAccent("all");
    setSelectedTag("");
  }

  function updateLocalList(updater: (prev: Note[]) => Note[]) {
    setLocalNotes((prev) => {
      const next = updater(prev);
      if (userId) saveLocalNotes(userId, next);
      return next;
    });
  }

  async function handleToggleFavorite(note: Note) {
    if (isLocalNoteId(note.id)) {
      updateLocalList((prev) =>
        prev.map((n) => (n.id === note.id ? { ...n, isFavorite: !n.isFavorite } : n))
      );
      return;
    }
    setMutatingId(note.id);
    setActionError(null);
    try {
      const { note: updated } = await apiFetch<{ note: Note }>(`/notes/${note.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isFavorite: !note.isFavorite }),
      });
      setServerNotes((prev) => prev.map((n) => (n.id === note.id ? { ...n, ...updated } : n)));
      emitNotesChanged({ action: "update", note: updated });
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notes.saveError"));
    } finally {
      setMutatingId(null);
    }
  }

  async function handleSaveModal(payload: {
    bodyText: string;
    tags: string[];
    isFavorite: boolean;
    questionId?: string;
    lessonId?: string;
  }) {
    setEditorSaving(true);
    setEditorError(null);
    try {
      if (editingNote) {
        if (isLocalNoteId(editingNote.id)) {
          updateLocalList((prev) =>
            prev.map((n) =>
              n.id === editingNote.id
                ? {
                    ...n,
                    bodyText: payload.bodyText,
                    tags: payload.tags,
                    isFavorite: payload.isFavorite,
                  }
                : n
            )
          );
          toast.success({ title: t("noteComposer.saved") });
        } else {
          const { note: updated } = await apiFetch<{ note: Note }>(`/notes/${editingNote.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              bodyText: payload.bodyText,
              tags: payload.tags,
              isFavorite: payload.isFavorite,
            }),
          });
          setServerNotes((prev) =>
            prev.map((n) => (n.id === editingNote.id ? { ...n, ...updated } : n))
          );
          emitNotesChanged({ action: "update", note: updated });
          toast.success({ title: t("noteComposer.saved") });
        }
      } else if (payload.questionId || payload.lessonId) {
        const { note: created } = await apiFetch<{ note: Note }>("/notes", {
          method: "POST",
          body: JSON.stringify({
            ...(payload.questionId ? { questionId: payload.questionId } : {}),
            ...(payload.lessonId ? { lessonId: payload.lessonId } : {}),
            bodyText: payload.bodyText,
            tags: payload.tags,
            isFavorite: payload.isFavorite,
          }),
        });
        setServerNotes((prev) => [created, ...prev.filter((n) => n.id !== created.id)]);
        setServerTotal((prev) => prev + 1);
        emitNotesChanged({ action: "create", note: created });
        toast.success({ title: t("noteComposer.saved") });
      } else {
        const localNote: Note = {
          id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          questionId: null,
          lessonId: null,
          bodyText: payload.bodyText,
          tags: payload.tags,
          isFavorite: payload.isFavorite,
          createdAt: new Date().toISOString(),
          question: null,
          lesson: null,
        };
        updateLocalList((prev) => [localNote, ...prev]);
        toast.success({ title: t("noteComposer.saved") });
      }
      setEditorOpen(false);
      setEditingNote(null);
    } catch (err) {
      setEditorError(err instanceof ApiError ? err.message : t("notes.saveError"));
    } finally {
      setEditorSaving(false);
    }
  }

  async function handleDuplicate(note: Note) {
    setMutatingId(note.id);
    setActionError(null);
    try {
      if (isLocalNoteId(note.id) || (!note.questionId && !note.lessonId)) {
        const clone: Note = {
          ...note,
          id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          createdAt: new Date().toISOString(),
        };
        updateLocalList((prev) => [clone, ...prev]);
        toast.success({ title: t("notesHub.duplicated") });
      } else {
        const { note: created } = await apiFetch<{ note: Note }>("/notes", {
          method: "POST",
          body: JSON.stringify({
            ...(note.questionId ? { questionId: note.questionId } : {}),
            ...(note.lessonId ? { lessonId: note.lessonId } : {}),
            bodyText: note.bodyText,
            tags: note.tags,
            isFavorite: note.isFavorite,
          }),
        });
        setServerNotes((prev) => [created, ...prev.filter((n) => n.id !== created.id)]);
        setServerTotal((prev) => prev + 1);
        emitNotesChanged({ action: "create", note: created });
        toast.success({ title: t("notesHub.duplicated") });
      }
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t("notes.saveError"));
    } finally {
      setMutatingId(null);
    }
  }

  async function handleCopyNote(note: Note) {
    const clean = parseNoteAccent(note.bodyText).content.trim();
    try {
      await navigator.clipboard.writeText(clean);
      setCopiedId(note.id);
      setTimeout(() => setCopiedId((prev) => (prev === note.id ? null : prev)), 2000);
    } catch {
      // Clipboard unavailable
    }
  }

  async function handleConfirmDelete() {
    if (!deletingNote) return;
    const target = deletingNote;
    setMutatingId(target.id);
    setDeleteError(null);
    try {
      if (isLocalNoteId(target.id)) {
        updateLocalList((prev) => prev.filter((n) => n.id !== target.id));
      } else {
        await apiFetch(`/notes/${target.id}`, { method: "DELETE" });
        setServerNotes((prev) => prev.filter((n) => n.id !== target.id));
        setServerTotal((prev) => Math.max(0, prev - 1));
        emitNotesChanged({ action: "delete", id: target.id });
      }
      setDeletingNote(null);
      toast.success({ title: t("notes.deleted") });
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : t("notes.deleteError"));
    } finally {
      setMutatingId(null);
    }
  }

  function handleExportMarkdown() {
    if (filteredNotes.length === 0) return;
    const dateStamp = new Date().toISOString().slice(0, 10);
    const md = buildNotesMarkdownExport(filteredNotes, {
      heading: t("notes.title"),
      exportedAtLabel: t("notesHub.exportedSubtitle", {
        count: filteredNotes.length,
        date: new Date().toLocaleDateString(localeFor(lang), { dateStyle: "long" }),
      }),
      t,
    });
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hamame-fiches-${dateStamp}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success({ title: t("notesHub.exportSuccess") });
  }

  function handlePrint() {
    if (filteredNotes.length === 0) return;
    window.print();
  }

  const hasMoreServer = page > 0 && serverNotes.length < serverTotal;
  const isEmpty = page > 0 && filteredNotes.length === 0 && !isLoading && !error;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="wide"
      back={{ href: "/dashboard", label: t("classement.backToDashboard") }}
      title={t("notes.title")}
      description={t("notes.subtitle")}
      loadingLabel={t("common.loading")}
    >
      {/* Print-only clean header */}
      <div className="hidden print:mb-4 print:block print:border-b print:border-border print:pb-3">
        <h1 className="font-display text-h2 font-bold text-text-primary">{t("notes.title")}</h1>
        <p className="text-meta text-text-secondary">
          {t("notesHub.exportedSubtitle", {
            count: filteredNotes.length,
            date: new Date().toLocaleDateString(localeFor(lang), { dateStyle: "long" }),
          })}
        </p>
      </div>

      {/* 1. Dynamic Top Summary & Action Bar */}
      <section
        aria-label={t("notesHub.summaryAria")}
        className="mt-4 flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-4 shadow-card lg:flex-row lg:items-center lg:justify-between print:hidden"
      >
        <div className="grid grid-cols-3 gap-2 sm:flex sm:items-center sm:gap-5">
          <div className="rounded-panel border border-border bg-surface-2/60 px-3 py-2 text-center sm:border-0 sm:bg-transparent sm:p-0 sm:text-left">
            <p className="font-display text-h3 font-bold tabular-nums text-text-primary">
              {stats.total}
            </p>
            <p className="text-caption text-text-secondary">{t("notesHub.statTotal")}</p>
          </div>
          <span className="hidden h-8 w-px bg-border sm:inline-block" aria-hidden />
          <div className="rounded-panel border border-border bg-surface-2/60 px-3 py-2 text-center sm:border-0 sm:bg-transparent sm:p-0 sm:text-left">
            <p className="font-display text-h3 font-bold tabular-nums text-warning">
              ★ {stats.favorites}
            </p>
            <p className="text-caption text-text-secondary">{t("notesHub.statFavorites")}</p>
          </div>
          <span className="hidden h-8 w-px bg-border sm:inline-block" aria-hidden />
          <div className="rounded-panel border border-border bg-surface-2/60 px-3 py-2 text-center sm:border-0 sm:bg-transparent sm:p-0 sm:text-left">
            <p className="font-display text-h3 font-bold tabular-nums text-accent-soft">
              {stats.uniqueTags}
            </p>
            <p className="text-caption text-text-secondary">{t("notesHub.statTopics")}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => {
              setEditingNote(null);
              setEditorError(null);
              setEditorOpen(true);
            }}
          >
            <Icon name="plus" size={16} />
            <span>{t("notesHub.newNote")}</span>
          </Button>

          <Button
            type="button"
            variant="primary"
            accent="revision"
            size="sm"
            disabled={filteredNotes.length === 0}
            onClick={() => setFlashcardOpen(true)}
            title={filteredNotes.length === 0 ? t("notesHub.flashcardEmptyHint") : undefined}
          >
            <Icon name="revision" size={16} />
            <span>
              {t("notesHub.studyCards")}
              {filteredNotes.length > 0 ? ` (${filteredNotes.length})` : ""}
            </span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={filteredNotes.length === 0}
            onClick={handleExportMarkdown}
          >
            <span>↓</span>
            <span>{t("notesHub.exportMd")}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={filteredNotes.length === 0}
            onClick={handlePrint}
          >
            <span>⎙</span>
            <span>{t("notesHub.printPdf")}</span>
          </Button>
        </div>
      </section>

      {/* 2. Instant Dynamic Filters, Search, Sort & View Controls */}
      <section
        aria-label={t("notesHub.filtersAria")}
        className="mt-4 flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-4 print:hidden"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <label htmlFor="notes-search" className="min-w-0 flex-1">
            <span className="sr-only">{t("notes.searchSr")}</span>
            <Input
              id="notes-search"
              type="search"
              className="text-base"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t("notesHub.searchPh")}
            />
          </label>

          <div className="flex min-w-0 items-center gap-2">
            <label htmlFor="notes-sort" className="sr-only">
              {t("notesHub.sortLabel")}
            </label>
            <select
              id="notes-sort"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              className="min-h-touch-target min-w-0 flex-1 rounded-input border border-border bg-surface-2 px-3 py-2 text-base font-medium text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
            >
              <option value="newest">{t("notesHub.sortNewest")}</option>
              <option value="favorites">{t("notesHub.sortFavorites")}</option>
              <option value="alpha">{t("notesHub.sortAlpha")}</option>
            </select>

            {/* Grid / List toggle */}
            <div
              role="group"
              aria-label={t("notesHub.viewModeAria")}
              className="inline-flex shrink-0 rounded-pill border border-border bg-surface-2 p-0.5"
            >
              <button
                type="button"
                aria-pressed={viewMode === "grid"}
                aria-label={t("notesHub.viewGrid")}
                title={t("notesHub.viewGrid")}
                onClick={() => setViewMode("grid")}
                className={cx(
                  "inline-flex min-h-touch-target w-11 items-center justify-center rounded-pill transition",
                  viewMode === "grid"
                    ? "bg-accent-primary text-on-accent"
                    : "text-text-secondary hover:text-text-primary"
                )}
              >
                <Icon name="grid" size={16} />
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "list"}
                aria-label={t("notesHub.viewList")}
                title={t("notesHub.viewList")}
                onClick={() => setViewMode("list")}
                className={cx(
                  "inline-flex min-h-touch-target w-11 items-center justify-center rounded-pill transition",
                  viewMode === "list"
                    ? "bg-accent-primary text-on-accent"
                    : "text-text-secondary hover:text-text-primary"
                )}
              >
                <Icon name="notes" size={16} />
              </button>
            </div>
          </div>
        </div>

        {/* All / Favorites + Color Accents row */}
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label={t("notesHub.scopeAria")} className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFavoritesOnly(false)}
              aria-pressed={!favoritesOnly}
              className={cx(
                "inline-flex min-h-touch-target items-center rounded-pill border px-3 text-caption font-semibold transition",
                !favoritesOnly
                  ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                  : "border-border bg-surface-2 text-text-secondary hover:text-text-primary"
              )}
            >
              {t("notesHub.filterAll")}
            </button>
            <button
              type="button"
              onClick={() => setFavoritesOnly(true)}
              aria-pressed={favoritesOnly}
              className={cx(
                "inline-flex min-h-touch-target items-center gap-1 rounded-pill border px-3 text-caption font-semibold transition",
                favoritesOnly
                  ? "border-warning/60 bg-warning/15 text-warning"
                  : "border-border bg-surface-2 text-text-secondary hover:text-text-primary"
              )}
            >
              <span>★</span>
              <span>{t("notes.favorites")}</span>
            </button>
          </div>

          <span className="hidden h-4 w-px bg-border sm:inline-block" aria-hidden />

          {/* Color accent filter pills */}
          <div
            role="group"
            aria-label={t("notesHub.filterAccentAria")}
            className="flex flex-wrap items-center gap-1.5"
          >
            <button
              type="button"
              onClick={() => setSelectedAccent("all")}
              aria-pressed={selectedAccent === "all"}
              className={cx(
                  "inline-flex min-h-touch-target items-center rounded-pill border px-2.5 text-caption font-medium transition",
                selectedAccent === "all"
                  ? "border-border-strong bg-surface-3 text-text-primary"
                  : "border-border bg-surface-2 text-text-secondary hover:text-text-primary"
              )}
            >
              {t("notesHub.allColors")}
            </button>
            {NOTE_ACCENT_META.map((accent) => {
              const active = selectedAccent === accent.id;
              return (
                <button
                  key={accent.id}
                  type="button"
                  onClick={() => setSelectedAccent(active ? "all" : accent.id)}
                  aria-pressed={active}
                  title={t(accent.labelKey)}
                  className={cx(
                    "inline-flex min-h-touch-target min-w-touch-target items-center justify-center gap-1.5 rounded-pill border px-2.5 text-caption font-medium transition",
                    active
                      ? "border-accent-primary bg-accent-primary/12 text-text-primary ring-1 ring-accent-primary/40"
                      : "border-border bg-surface-2 text-text-secondary hover:bg-surface-3"
                  )}
                >
                  <span className={cx("h-2.5 w-2.5 rounded-full border", accent.dotClass)} aria-hidden />
                  <span className="hidden sm:inline">{t(accent.labelKey)}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Tag chips row */}
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("notes.filterTags")}>
          {NOTE_TAG_META.map((meta) => {
            const active = selectedTag === meta.slug;
            return (
              <button
                key={meta.slug}
                type="button"
                onClick={() => setSelectedTag(active ? "" : meta.slug)}
                aria-pressed={active}
                className={cx(
                  "inline-flex min-h-touch-target items-center gap-1 rounded-pill border px-3 text-caption font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring",
                  active
                    ? "border-accent-qcm bg-accent-qcm/15 text-text-primary"
                    : "border-border bg-surface-2 text-text-secondary hover:bg-surface-3"
                )}
              >
                <span>{meta.emoji}</span>
                <span>{t(meta.labelKey)}</span>
              </button>
            );
          })}

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="ml-auto min-h-touch-target text-caption font-semibold text-accent-soft underline underline-offset-2 hover:opacity-80"
            >
              {t("notes.clearFilters")}
            </button>
          ) : null}
        </div>
      </section>

      {actionError ? (
        <p role="alert" className="mt-4 rounded-panel border border-danger/30 bg-danger/10 px-3 py-2 text-meta text-danger print:hidden">
          {actionError}
        </p>
      ) : null}

      {error ? (
        <ErrorState
          className="mt-4 print:hidden"
          message={error}
          onRetry={() => loadPage(page === 0 ? 1 : page)}
        />
      ) : null}

      {isEmpty ? (
        <div className="mt-section-gap print:hidden">
          <EmptyState
            title={t(hasActiveFilters ? "notes.emptyFiltered" : "notes.empty")}
            description={t(hasActiveFilters ? "notes.emptyFilteredDesc" : "notes.emptyDesc")}
            action={
              hasActiveFilters
                ? { label: t("notes.clearFilters"), onClick: clearFilters }
                : {
                    label: t("notesHub.newNote"),
                    onClick: () => {
                      setEditingNote(null);
                      setEditorError(null);
                      setEditorOpen(true);
                    },
                  }
            }
          />
        </div>
      ) : null}

      {isLoading && allNotes.length === 0 && !error ? (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 print:hidden" aria-busy="true">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <LoadingSkeleton key={i} className="h-44 w-full rounded-card" />
          ))}
        </div>
      ) : null}

      {/* 3. Creative Color-Coded Note Cards */}
      {filteredNotes.length > 0 ? (
        <ul
          className={cx(
            "mt-4 grid gap-3.5 print:block print:space-y-4",
            viewMode === "grid" ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3" : "grid-cols-1"
          )}
        >
          {filteredNotes.map((note) => {
            const parsed = parseNoteAccent(note.bodyText);
            const accentMeta = getNoteAccentMeta(parsed.accent);
            const { title, bodyWithoutHeading } = extractNoteTitle(note);
            const previewBody = bodyWithoutHeading.trim() || parsed.content;
            const questionId = note.questionId ?? note.question?.id;
            const lessonId = note.lessonId ?? note.lesson?.id;
            const reviewTarget = questionId ? { questionId } : lessonId ? { lessonId } : null;
            const busy = mutatingId === note.id;
            const isExpanded = Boolean(expandedIds[note.id]);
            const isLong = previewBody.length > 260 || previewBody.split("\n").length > 6;

            return (
              <li
                key={note.id}
                className={cx(
                  "hamame-print-card flex flex-col overflow-hidden rounded-card border border-border border-l-4 bg-surface-1 shadow-card transition hover:border-border-strong",
                  accentMeta.borderClass,
                  accentMeta.tintClass
                )}
              >
                {/* Card header with subtle tint, title, link badge, and favorite */}
                <div className="flex items-start justify-between gap-2 border-b border-border/60 bg-surface-2/40 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex flex-wrap items-center gap-1.5">
                      {questionId ? (
                        <span className="rounded-pill border border-accent-qcm/40 bg-accent-qcm/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent-soft">
                          {t("notesHub.linkedQcm")}
                        </span>
                      ) : lessonId ? (
                        <span className="rounded-pill border border-accent-library/40 bg-accent-library/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent-soft">
                          {t("notesHub.linkedLesson")}
                        </span>
                      ) : (
                        <span className="rounded-pill border border-border bg-surface-1 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">
                          {t("notesHub.standaloneBadge")}
                        </span>
                      )}
                      <span className="text-[11px] text-text-tertiary">
                        {formatRelativeDate(note.createdAt, nowMs, lang, t)}
                      </span>
                    </div>
                    <h2 className="line-clamp-2 font-display text-body font-bold leading-snug text-text-primary">
                      {title}
                    </h2>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleFavorite(note)}
                    aria-pressed={note.isFavorite}
                    aria-label={t(note.isFavorite ? "notes.favRemove" : "notes.favAdd")}
                    className={cx(
                      "inline-flex min-h-touch-target w-11 shrink-0 items-center justify-center rounded-pill border text-body transition disabled:opacity-50 print:hidden",
                      note.isFavorite
                        ? "border-warning/60 bg-warning/15 text-warning"
                        : "border-border bg-surface-1 text-text-tertiary hover:text-text-primary"
                    )}
                  >
                    {note.isFavorite ? "★" : "☆"}
                  </button>
                </div>

                {/* Card Markdown body preview */}
                <div className="relative flex-1 px-4 py-3">
                  <div
                    className={cx(
                      !isExpanded && isLong && "max-h-44 overflow-hidden print:max-h-none"
                    )}
                  >
                    <MarkdownContent text={previewBody} compact />
                  </div>
                  {!isExpanded && isLong ? (
                    <div className="mt-1.5 print:hidden">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedIds((prev) => ({ ...prev, [note.id]: true }))
                        }
                        className="min-h-touch-target text-caption font-semibold text-accent-soft hover:underline"
                      >
                        {t("notesHub.readMore")}
                      </button>
                    </div>
                  ) : isExpanded && isLong ? (
                    <div className="mt-1.5 print:hidden">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedIds((prev) => ({ ...prev, [note.id]: false }))
                        }
                        className="min-h-touch-target text-caption font-semibold text-text-tertiary hover:text-text-primary"
                      >
                        {t("notesHub.readLess")}
                      </button>
                    </div>
                  ) : null}
                </div>

                {/* Tags + 1-click actions footer */}
                <div className="mt-auto border-t border-border/60 px-4 py-2.5">
                  {note.tags.length > 0 ? (
                    <div className="mb-2 flex flex-wrap gap-1">
                      {note.tags.map((slug) => (
                        <span
                          key={slug}
                          className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-[11px] text-text-secondary"
                        >
                          {tagLabel(slug, t)}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  {reviewTarget ? (
                    <div className="mb-1 print:hidden">
                      <EnqueueReviewButton variant="linked" {...reviewTarget} />
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-x-2 text-caption print:hidden">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setEditingNote(note);
                        setEditorError(null);
                        setEditorOpen(true);
                      }}
                      className="min-h-touch-target min-w-touch-target font-semibold text-accent-soft transition hover:underline disabled:opacity-50"
                    >
                      {t("notes.edit")}
                    </button>
                    <span className="text-border" aria-hidden>·</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCopyNote(note)}
                      className="min-h-touch-target min-w-touch-target font-medium text-text-secondary transition hover:text-text-primary disabled:opacity-50"
                    >
                      {copiedId === note.id ? `✓ ${t("aiExplain.copied")}` : t("aiExplain.copy")}
                    </button>
                    <span className="text-border" aria-hidden>·</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDuplicate(note)}
                      className="min-h-touch-target min-w-touch-target font-medium text-text-secondary transition hover:text-text-primary disabled:opacity-50"
                    >
                      {t("notesHub.duplicate")}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setDeleteError(null);
                        setDeletingNote(note);
                      }}
                      className="ml-auto min-h-touch-target min-w-touch-target font-medium text-danger transition hover:underline disabled:opacity-50"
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

      {hasMoreServer ? (
        <div className="mt-4 flex justify-center print:hidden">
          <Button
            type="button"
            variant="outline"
            width="full-mobile"
            disabled={isLoading}
            onClick={() => loadPage(page + 1)}
          >
            {isLoading ? t("common.loadingMore") : t("history.loadMore")}
          </Button>
        </div>
      ) : null}

      {/* Create / Edit modal */}
      <NoteEditorModal
        open={editorOpen}
        note={editingNote}
        linkOptions={linkOptions}
        saving={editorSaving}
        error={editorError}
        onClose={() => {
          setEditorOpen(false);
          setEditingNote(null);
        }}
        onSave={handleSaveModal}
      />

      {/* Mode Fiches (Flashcard Study Mode) */}
      {flashcardOpen ? (
        <NotesFlashcardModal
          open={flashcardOpen}
          notes={filteredNotes}
          onClose={() => setFlashcardOpen(false)}
        />
      ) : null}

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={Boolean(deletingNote)}
        title={t("notesHub.deleteConfirmTitle")}
        description={t("notesHub.deleteConfirmDesc")}
        confirmLabel={t("notes.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        isConfirming={Boolean(deletingNote && mutatingId === deletingNote.id)}
        confirmError={deleteError}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => {
          if (!mutatingId) setDeletingNote(null);
        }}
      />
    </PageShell>
  );
}
