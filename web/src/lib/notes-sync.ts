import type { I18nKey } from "@/lib/i18n";
import type { Note } from "@/lib/types";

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
