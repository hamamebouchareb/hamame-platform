"use client";

import { useState, type FormEvent } from "react";
import { useLanguage } from "@/context/LanguageContext";
import {
  composeNoteWithTitle,
  extractNoteTitle,
  parseNoteAccent,
  serializeNoteAccent,
  type NoteAccentId,
} from "@/lib/notes-sync";
import { Button } from "@/components/Button";
import { Input, labelClasses } from "@/components/Field";
import { Modal } from "@/components/Modal";
import { RichNoteEditor } from "@/components/RichNoteEditor";
import type { Note } from "@/lib/types";

export interface NoteLinkOption {
  kind: "question" | "lesson";
  id: string;
  label: string;
}

export interface NoteEditorModalProps {
  open: boolean;
  /** Note being edited, or null when creating a new fiche. */
  note: Note | null;
  /** Optional existing QCM/lesson targets the student can attach a new fiche to. */
  linkOptions?: NoteLinkOption[];
  saving?: boolean;
  error?: string | null;
  onClose: () => void;
  onSave: (payload: {
    bodyText: string;
    tags: string[];
    isFavorite: boolean;
    questionId?: string;
    lessonId?: string;
  }) => Promise<void>;
}

/** Modal composer/editor for `/notes` wrapping RichNoteEditor with title + optional link selector. */
export function NoteEditorModal({
  open,
  note,
  linkOptions = [],
  saving = false,
  error,
  onClose,
  onSave,
}: NoteEditorModalProps) {
  const { t } = useLanguage();
  const scopeKey = note ? `edit:${note.id}` : `new:${open ? "open" : "closed"}`;

  const [state, setState] = useState<{
    scopeKey: string;
    title: string;
    body: string;
    tags: string[];
    accent: NoteAccentId;
    isFavorite: boolean;
    targetKey: string; // "" = standalone local fiche, "question:<id>" or "lesson:<id>"
  }>(() => buildInitial(scopeKey, note));

  const active = state.scopeKey === scopeKey ? state : buildInitial(scopeKey, note);

  function update(patch: Partial<Omit<typeof active, "scopeKey">>) {
    setState((prev) => {
      const base = prev.scopeKey === scopeKey ? prev : buildInitial(scopeKey, note);
      return { ...base, ...patch };
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const combined = composeNoteWithTitle(active.title, active.body).trim();
    if (!combined || saving) return;
    const serialized = serializeNoteAccent(combined, active.accent).slice(0, 2000);

    let questionId: string | undefined;
    let lessonId: string | undefined;
    if (!note && active.targetKey) {
      const [kind, id] = active.targetKey.split(":");
      if (kind === "question" && id) questionId = id;
      if (kind === "lesson" && id) lessonId = id;
    }

    await onSave({
      bodyText: serialized,
      tags: active.tags,
      isFavorite: active.isFavorite,
      questionId,
      lessonId,
    });
  }

  const canSubmit = !saving && (active.body.trim().length > 0 || active.title.trim().length > 0);

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!saving) onClose();
      }}
      title={note ? t("notesHub.editModalTitle") : t("notesHub.newModalTitle")}
      className="max-w-2xl"
      footer={
        <>
          <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            form="note-hub-editor-form"
            variant="primary"
            disabled={!canSubmit}
          >
            {saving ? t("noteComposer.saving") : t("noteComposer.save")}
          </Button>
        </>
      }
    >
      <form id="note-hub-editor-form" onSubmit={handleSubmit} className="flex flex-col gap-3">
        <div>
          <label htmlFor="note-modal-title" className={labelClasses}>
            {t("notesHub.titleLabel")}
          </label>
          <Input
            id="note-modal-title"
            type="text"
            maxLength={120}
            value={active.title}
            disabled={saving}
            onChange={(e) => update({ title: e.target.value })}
            placeholder={t("notesHub.titlePh")}
          />
        </div>

        {!note && linkOptions.length > 0 ? (
          <div>
            <label htmlFor="note-modal-link" className={labelClasses}>
              {t("notesHub.linkLabel")}
            </label>
            <select
              id="note-modal-link"
              value={active.targetKey}
              disabled={saving}
              onChange={(e) => update({ targetKey: e.target.value })}
              className="min-h-touch-target w-full rounded-input border border-border bg-surface-1 px-3 py-2 text-meta text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
            >
              <option value="">{t("notesHub.linkStandalone")}</option>
              {linkOptions.map((opt) => (
                <option key={`${opt.kind}:${opt.id}`} value={`${opt.kind}:${opt.id}`}>
                  {opt.kind === "question" ? "QCM — " : "Cours — "}
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <RichNoteEditor
          id="note-modal-body"
          value={active.body}
          onChange={(next) => update({ body: next })}
          tags={active.tags}
          onTagsChange={(next) => update({ tags: next })}
          accent={active.accent}
          onAccentChange={(next) => update({ accent: next })}
          isFavorite={active.isFavorite}
          onFavoriteChange={(next) => update({ isFavorite: next })}
          disabled={saving}
          status={saving ? "saving" : active.body.trim() ? "dirty" : "idle"}
          rows={6}
          maxLength={1800}
        />

        {error ? (
          <p role="alert" className="rounded-input border border-danger/40 bg-danger/10 px-3 py-2 text-caption text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function buildInitial(scopeKey: string, note: Note | null) {
  if (!note) {
    return {
      scopeKey,
      title: "",
      body: "",
      tags: [] as string[],
      accent: "default" as NoteAccentId,
      isFavorite: false,
      targetKey: "",
    };
  }
  const parsed = parseNoteAccent(note.bodyText);
  const extracted = extractNoteTitle(note);
  return {
    scopeKey,
    title: extracted.hasExplicitHeading ? extracted.title : "",
    body: extracted.hasExplicitHeading ? extracted.bodyWithoutHeading : parsed.content,
    tags: [...note.tags],
    accent: parsed.accent,
    isFavorite: note.isFavorite,
    targetKey: "",
  };
}
