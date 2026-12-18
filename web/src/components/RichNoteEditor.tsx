"use client";

import { useMemo, useRef, useState } from "react";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import {
  NOTE_ACCENT_META,
  NOTE_TAG_META,
  getNoteAccentMeta,
  type NoteAccentId,
} from "@/lib/notes-sync";
import { MarkdownContent } from "@/components/MarkdownContent";

export type NoteSaveStatus = "idle" | "dirty" | "saving" | "saved";

export interface RichNoteQuickInsert {
  /** Question stem text for 1-click insert. */
  stem?: string;
  /** Question explanation text for 1-click insert. */
  explanation?: string;
}

export interface RichNoteEditorProps {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  tags: string[];
  onTagsChange: (next: string[]) => void;
  accent?: NoteAccentId;
  onAccentChange?: (next: NoteAccentId) => void;
  isFavorite?: boolean;
  onFavoriteChange?: (next: boolean) => void;
  quickInsert?: RichNoteQuickInsert;
  placeholder?: string;
  maxLength?: number;
  rows?: number;
  disabled?: boolean;
  status?: NoteSaveStatus;
  className?: string;
}

/**
 * Super Note Editor — zero-dependency Markdown editor with formatting toolbar,
 * Edit/Preview toggle, color-accent selector, tag chips, QCM quick-insert actions,
 * and live word/character + save status feedback.
 */
export function RichNoteEditor({
  id,
  value,
  onChange,
  tags,
  onTagsChange,
  accent = "default",
  onAccentChange,
  isFavorite,
  onFavoriteChange,
  quickInsert,
  placeholder,
  maxLength = 1950,
  rows = 4,
  disabled = false,
  status = "idle",
  className,
}: RichNoteEditorProps) {
  const { t } = useLanguage();
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const stats = useMemo(() => {
    const trimmed = value.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    return { words, chars: value.length };
  }, [value]);

  const accentMeta = getNoteAccentMeta(accent);

  function applyTransform(
    transform: (
      text: string,
      start: number,
      end: number
    ) => { next: string; selStart: number; selEnd: number }
  ) {
    if (disabled) return;
    const el = textareaRef.current;
    const start = el ? el.selectionStart : value.length;
    const end = el ? el.selectionEnd : value.length;
    const { next, selStart, selEnd } = transform(value, start, end);
    const bounded = next.slice(0, maxLength);
    onChange(bounded);
    setMode("edit");
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(Math.min(selStart, bounded.length), Math.min(selEnd, bounded.length));
    });
  }

  function wrapInline(prefix: string, suffix: string, fallback: string) {
    applyTransform((text, start, end) => {
      const selected = text.slice(start, end) || fallback;
      const inserted = `${prefix}${selected}${suffix}`;
      const next = text.slice(0, start) + inserted + text.slice(end);
      return {
        next,
        selStart: start + prefix.length,
        selEnd: start + prefix.length + selected.length,
      };
    });
  }

  function prefixLines(prefixBuilder: (index: number) => string, fallback: string) {
    applyTransform((text, start, end) => {
      const selected = text.slice(start, end);
      const needsLeadingNewline = start > 0 && text[start - 1] !== "\n";
      const lead = needsLeadingNewline ? "\n" : "";
      const rawLines = (selected || fallback).split("\n");
      const formatted = rawLines.map((line, idx) => `${prefixBuilder(idx)}${line}`).join("\n");
      const next = text.slice(0, start) + lead + formatted + text.slice(end);
      const offset = start + lead.length;
      return {
        next,
        selStart: offset,
        selEnd: offset + formatted.length,
      };
    });
  }

  function insertBlock(blockText: string) {
    const clean = blockText.trim();
    if (!clean || disabled) return;
    const sep = value.trim().length > 0 ? "\n\n" : "";
    const next = `${value.trimEnd()}${sep}${clean}`.slice(0, maxLength);
    onChange(next);
    setMode("edit");
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(next.length, next.length);
    });
  }

  function toggleTag(slug: string) {
    if (disabled) return;
    const next = tags.includes(slug) ? tags.filter((s) => s !== slug) : [...tags, slug];
    onTagsChange(next);
  }

  const toolbarBtn =
    "inline-flex h-8 min-w-[2rem] items-center justify-center rounded-input px-2 text-caption font-semibold text-text-secondary transition hover:bg-surface-3 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-40";

  const hasQuickInsert = Boolean(quickInsert?.stem?.trim() || quickInsert?.explanation?.trim());

  return (
    <div
      className={cx(
        "rounded-panel border border-border border-l-4 bg-surface-1 transition-colors",
        accentMeta.borderClass,
        accentMeta.tintClass,
        className
      )}
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1.5">
        <button
          type="button"
          disabled={disabled}
          onClick={() => wrapInline("**", "**", t("noteEditor.sampleBold"))}
          title={t("noteEditor.bold")}
          aria-label={t("noteEditor.bold")}
          className={toolbarBtn}
        >
          <span className="font-bold">B</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => wrapInline("*", "*", t("noteEditor.sampleItalic"))}
          title={t("noteEditor.italic")}
          aria-label={t("noteEditor.italic")}
          className={toolbarBtn}
        >
          <span className="italic">I</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => prefixLines(() => "- ", t("noteEditor.sampleItem"))}
          title={t("noteEditor.bulletList")}
          aria-label={t("noteEditor.bulletList")}
          className={toolbarBtn}
        >
          • ≡
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => prefixLines((i) => `${i + 1}. `, t("noteEditor.sampleItem"))}
          title={t("noteEditor.numberedList")}
          aria-label={t("noteEditor.numberedList")}
          className={toolbarBtn}
        >
          1.
        </button>

        <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />

        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            prefixLines(() => `> **${t("noteEditor.keyPointPrefix")}** `, t("noteEditor.sampleKeyPoint"))
          }
          title={t("noteEditor.keyPoint")}
          className="inline-flex h-8 items-center gap-1 rounded-input border border-accent-primary/30 bg-accent-primary/10 px-2 text-[11px] font-semibold text-accent-soft transition hover:bg-accent-primary/20 disabled:opacity-40"
        >
          <span aria-hidden>💡</span>
          <span className="hidden xs:inline sm:inline">{t("noteEditor.keyPointShort")}</span>
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            prefixLines(() => `> ⚠️ **${t("noteEditor.trapPrefix")}** `, t("noteEditor.sampleTrap"))
          }
          title={t("noteEditor.trap")}
          className="inline-flex h-8 items-center gap-1 rounded-input border border-warning/35 bg-warning/10 px-2 text-[11px] font-semibold text-warning transition hover:bg-warning/20 disabled:opacity-40"
        >
          <span aria-hidden>⚠️</span>
          <span className="hidden xs:inline sm:inline">{t("noteEditor.trapShort")}</span>
        </button>

        {/* Edit / Preview toggle */}
        <div
          role="group"
          aria-label={t("noteEditor.modeAria")}
          className="ml-auto inline-flex rounded-pill border border-border bg-surface-2 p-0.5"
        >
          <button
            type="button"
            onClick={() => setMode("edit")}
            aria-pressed={mode === "edit"}
            className={cx(
              "rounded-pill px-2.5 py-0.5 text-[11px] font-semibold transition",
              mode === "edit"
                ? "bg-accent-primary text-on-accent"
                : "text-text-secondary hover:text-text-primary"
            )}
          >
            {t("noteEditor.editMode")}
          </button>
          <button
            type="button"
            onClick={() => setMode("preview")}
            aria-pressed={mode === "preview"}
            className={cx(
              "rounded-pill px-2.5 py-0.5 text-[11px] font-semibold transition",
              mode === "preview"
                ? "bg-accent-primary text-on-accent"
                : "text-text-secondary hover:text-text-primary"
            )}
          >
            {t("noteEditor.previewMode")}
          </button>
        </div>
      </div>

      {/* Quick-insert bar when inside a QCM session */}
      {hasQuickInsert ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-surface-2/50 px-2.5 py-1.5">
          <span className="text-[11px] font-medium text-text-tertiary">{t("noteEditor.quickInsert")}</span>
          {quickInsert?.stem?.trim() ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                insertBlock(`### ${t("noteEditor.stemHeading")}\n${quickInsert.stem!.trim()}`)
              }
              className="inline-flex items-center gap-1 rounded-pill border border-border bg-surface-1 px-2.5 py-0.5 text-[11px] font-medium text-text-primary transition hover:border-accent-primary/60 hover:bg-accent-primary/10 disabled:opacity-40"
            >
              <span aria-hidden>+</span>
              {t("noteEditor.insertStem")}
            </button>
          ) : null}
          {quickInsert?.explanation?.trim() ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                insertBlock(
                  `> **${t("noteEditor.keyPointPrefix")}** ${quickInsert.explanation!.trim()}`
                )
              }
              className="inline-flex items-center gap-1 rounded-pill border border-border bg-surface-1 px-2.5 py-0.5 text-[11px] font-medium text-text-primary transition hover:border-accent-secondary/60 hover:bg-accent-secondary/10 disabled:opacity-40"
            >
              <span aria-hidden>+</span>
              {t("noteEditor.insertExplanation")}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Editor or Preview area */}
      <div className="p-2.5">
        {mode === "edit" ? (
          <textarea
            id={id}
            ref={textareaRef}
            rows={rows}
            maxLength={maxLength}
            value={value}
            disabled={disabled}
            placeholder={placeholder ?? t("noteComposer.placeholder")}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
            onKeyUp={(e) => e.stopPropagation()}
            className="w-full resize-y rounded-input border border-border bg-surface-2/60 px-3 py-2 text-body leading-relaxed text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-50"
          />
        ) : (
          <div className="min-h-[6rem] rounded-input border border-border bg-surface-2/40 px-3 py-2.5">
            {value.trim() ? (
              <MarkdownContent text={value} compact />
            ) : (
              <p className="text-meta italic text-text-tertiary">{t("noteEditor.previewEmpty")}</p>
            )}
          </div>
        )}

        {/* Color-accent selector + Tag chips */}
        <div className="mt-2.5 flex flex-col gap-2">
          {onAccentChange ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-medium text-text-tertiary">
                {t("noteEditor.accentLabel")}
              </span>
              <div className="flex items-center gap-1.5" role="radiogroup" aria-label={t("noteEditor.accentLabel")}>
                {NOTE_ACCENT_META.map((item) => {
                  const active = accent === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={disabled}
                      onClick={() => onAccentChange(item.id)}
                      title={t(item.labelKey)}
                      aria-label={t(item.labelKey)}
                      className={cx(
                        "h-5 w-5 rounded-full border-2 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                        item.dotClass,
                        active ? "scale-110 ring-2 ring-focus-ring ring-offset-1 ring-offset-surface-1" : "opacity-75 hover:opacity-100"
                      )}
                    />
                  );
                })}
              </div>

              {onFavoriteChange ? (
                <button
                  type="button"
                  aria-pressed={Boolean(isFavorite)}
                  disabled={disabled}
                  onClick={() => onFavoriteChange(!isFavorite)}
                  className={cx(
                    "ml-auto inline-flex items-center gap-1 rounded-pill border px-2.5 py-0.5 text-[11px] font-medium transition",
                    isFavorite
                      ? "border-warning/60 bg-warning/15 text-warning"
                      : "border-border bg-surface-2 text-text-secondary hover:bg-surface-3"
                  )}
                >
                  <span aria-hidden>{isFavorite ? "★" : "☆"}</span>
                  <span>{t("noteComposer.favorite")}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5">
            {NOTE_TAG_META.map((tag) => {
              const selected = tags.includes(tag.slug);
              return (
                <button
                  key={tag.slug}
                  type="button"
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => toggleTag(tag.slug)}
                  className={cx(
                    "inline-flex items-center gap-1 rounded-pill border px-2 py-0.5 text-[11px] font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring",
                    selected
                      ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                      : "border-border bg-surface-2 text-text-secondary hover:bg-surface-3"
                  )}
                >
                  <span aria-hidden>{tag.emoji}</span>
                  <span>{t(tag.labelKey)}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Footer: word/char counter + save status */}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-1.5 text-[11px] text-text-tertiary">
          <span className="tabular-nums">
            {t(stats.words === 1 ? "noteEditor.wordOne" : "noteEditor.wordMany", {
              words: stats.words,
            })}{" "}
            · {stats.chars}/{maxLength}
          </span>
          {status !== "idle" ? (
            <span
              role="status"
              className={cx(
                "inline-flex items-center gap-1 font-medium",
                status === "saved"
                  ? "text-success"
                  : status === "saving"
                    ? "text-accent-soft"
                    : "text-text-tertiary"
              )}
            >
              {status === "saving"
                ? t("noteEditor.statusSaving")
                : status === "saved"
                  ? `✓ ${t("noteEditor.statusSaved")}`
                  : t("noteEditor.statusDirty")}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
