import { apiFetch } from "@/lib/api";
import type { I18nKey } from "@/lib/i18n";
import type { Note } from "@/lib/types";

export type NoteAccentId = "default" | "blue" | "violet" | "emerald" | "amber" | "rose";

export const NOTE_ACCENT_META: Array<{
  id: NoteAccentId;
  labelKey: I18nKey;
  dotClass: string;
  borderClass: string;
  tintClass: string;
}> = [
  {
    id: "default",
    labelKey: "noteEditor.accentDefault",
    dotClass: "bg-surface-3 border-border-strong",
    borderClass: "border-l-border-strong",
    tintClass: "",
  },
  {
    id: "blue",
    labelKey: "noteEditor.accentBlue",
    dotClass: "bg-accent-primary border-accent-primary",
    borderClass: "border-l-accent-primary",
    tintClass: "bg-accent-primary/[0.04]",
  },
  {
    id: "violet",
    labelKey: "noteEditor.accentViolet",
    dotClass: "bg-accent-secondary border-accent-secondary",
    borderClass: "border-l-accent-secondary",
    tintClass: "bg-accent-secondary/[0.04]",
  },
  {
    id: "emerald",
    labelKey: "noteEditor.accentEmerald",
    dotClass: "bg-success border-success",
    borderClass: "border-l-success",
    tintClass: "bg-success/[0.04]",
  },
  {
    id: "amber",
    labelKey: "noteEditor.accentAmber",
    dotClass: "bg-warning border-warning",
    borderClass: "border-l-warning",
    tintClass: "bg-warning/[0.05]",
  },
  {
    id: "rose",
    labelKey: "noteEditor.accentRose",
    dotClass: "bg-danger border-danger",
    borderClass: "border-l-danger",
    tintClass: "bg-danger/[0.04]",
  },
];

const ACCENT_HEADER_RE = /^<!--\s*accent:(blue|violet|emerald|amber|rose)\s*-->\r?\n?/;

export function parseNoteAccent(raw: string): { accent: NoteAccentId; content: string } {
  const match = ACCENT_HEADER_RE.exec(raw);
  if (!match) return { accent: "default", content: raw };
  return {
    accent: match[1] as NoteAccentId,
    content: raw.slice(match[0].length),
  };
}

export function serializeNoteAccent(content: string, accent: NoteAccentId): string {
  const clean = parseNoteAccent(content).content;
  if (accent === "default") return clean;
  return `<!-- accent:${accent} -->\n${clean}`;
}

export function getNoteAccentMeta(accent: NoteAccentId) {
  return NOTE_ACCENT_META.find((entry) => entry.id === accent) ?? NOTE_ACCENT_META[0]!;
}

export const NOTE_TAG_META: Array<{ slug: string; emoji: string; labelKey: I18nKey }> = [
  { slug: "difficile", emoji: "🔴", labelKey: "notes.tagDifficult" },
  { slug: "facile", emoji: "🟢", labelKey: "notes.tagEasy" },
  { slug: "important", emoji: "⚡", labelKey: "notes.tagImportant" },
  { slug: "a_reviser", emoji: "📚", labelKey: "notes.tagToReview" },
  { slug: "compris", emoji: "✅", labelKey: "notes.tagUnderstood" },
  { slug: "piege", emoji: "⚠️", labelKey: "notes.tagTricky" },
];

export function tagLabel(slug: string, t: (key: I18nKey) => string): string {
  const meta = NOTE_TAG_META.find((entry) => entry.slug === slug);
  return meta ? `${meta.emoji} ${t(meta.labelKey)}` : slug;
}

export const NOTES_UPDATED_EVENT = "hamame:notes-updated";

export interface NotesSyncDetail {
  action: "create" | "update" | "delete";
  note?: Note;
  id?: string;
}

export function emitNotesChanged(detail: NotesSyncDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<NotesSyncDetail>(NOTES_UPDATED_EVENT, { detail }));
}

export function onNotesChanged(handler: (detail: NotesSyncDetail) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (event: Event) => {
    const custom = event as CustomEvent<NotesSyncDetail>;
    if (custom.detail) handler(custom.detail);
  };
  window.addEventListener(NOTES_UPDATED_EVENT, listener);
  return () => window.removeEventListener(NOTES_UPDATED_EVENT, listener);
}

const MAX_NOTE_LENGTH = 2000;

/**
 * Save or append formatted study text into the student's note for a question.
 * Uses existing GET /notes + PATCH /notes/:id or POST /notes contracts.
 */
export async function saveOrAppendQuestionNote(
  questionId: string,
  snippet: string,
  defaultAccent: NoteAccentId = "blue"
): Promise<{ note: Note; mode: "created" | "appended" }> {
  const cleanSnippet = snippet.trim();
  const params = new URLSearchParams({ questionId, page: "1", limit: "1" });
  const existingRes = await apiFetch<{ notes: Note[] }>(`/notes?${params.toString()}`);
  const existing = existingRes.notes[0];

  if (existing) {
    const parsed = parseNoteAccent(existing.bodyText);
    const mergedContent = `${parsed.content.trimEnd()}\n\n${cleanSnippet}`;
    const serialized = serializeNoteAccent(mergedContent, parsed.accent).slice(0, MAX_NOTE_LENGTH);
    const { note } = await apiFetch<{ note: Note }>(`/notes/${existing.id}`, {
      method: "PATCH",
      body: JSON.stringify({ bodyText: serialized }),
    });
    emitNotesChanged({ action: "update", note });
    return { note, mode: "appended" };
  }

  const serialized = serializeNoteAccent(cleanSnippet, defaultAccent).slice(0, MAX_NOTE_LENGTH);
  const { note } = await apiFetch<{ note: Note }>("/notes", {
    method: "POST",
    body: JSON.stringify({
      questionId,
      bodyText: serialized,
      tags: ["important"],
    }),
  });
  emitNotesChanged({ action: "create", note });
  return { note, mode: "created" };
}
