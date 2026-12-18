"use client";

import { useState } from "react";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { saveOrAppendQuestionNote } from "@/lib/notes-sync";
import { MarkdownContent } from "@/components/MarkdownContent";
import { QuestionMediaGallery } from "@/components/QuestionMediaGallery";
import { useToast } from "@/components/Toast";

export interface ExplanationBodyProps {
  /** Raw explanation paragraphs (extractParagraphs output; may hold "\n" line breaks). */
  paragraphs: string[];
  /** Optional deduplicated https:// image URLs extracted from explanation_richtext. */
  images?: string[];
  /** Paper letter ("A"…) → letter shown on screen (options are shuffled per session). */
  letterMap?: Record<string, string>;
  /** On-screen letters of the correct options. */
  correctLetters?: string[];
  /** When supplied, renders compact Copy + "Ajouter aux notes" actions. */
  questionId?: string;
  className?: string;
}

const CHOICE_LINE = /^\s*([A-J])\s*[—–-]\s+(.+)$/;
const KEY_ONLY = /^\s*Réponses?\s*:\s*[A-J](\s*,\s*[A-J])*\s*\.?\s*$/i;
const SENTENCE_BREAK = /(?<=[.!?;])\s+(?=[A-ZÀ-ÖØ-Ý«(0-9])/;
const MARKDOWN_STRUCTURED_LINE = /^(#{1,4}\s+|[-*•]\s+|\d+[.)]\s+|>\s?)/;

/** Long plain blocks read as walls of text: regroup into ~2-sentence paragraphs. */
function chunkParagraph(text: string): string[] {
  if (text.length <= 320 || MARKDOWN_STRUCTURED_LINE.test(text)) return [text];
  const sentences = text.split(SENTENCE_BREAK);
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (current && current.length + sentence.length > 300) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Practice-mode explanation: formatted Markdown summary, per-option breakdown, and quick note actions. */
export function ExplanationBody({
  paragraphs,
  images = [],
  letterMap,
  correctLetters = [],
  questionId,
  className,
}: ExplanationBodyProps) {
  const { t } = useLanguage();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [addedToNotes, setAddedToNotes] = useState(false);

  const lines = paragraphs.flatMap((p) => p.split(/\r?\n/)).map((l) => l.trim()).filter(Boolean);

  const summary: string[] = [];
  const choices: { letter: string; text: string }[] = [];
  for (const line of lines) {
    const match = CHOICE_LINE.exec(line);
    if (match) {
      const paperLetter = match[1] as string;
      choices.push({ letter: letterMap?.[paperLetter] ?? paperLetter, text: match[2] as string });
    } else if (!KEY_ONLY.test(line)) {
      summary.push(...chunkParagraph(line));
    }
  }
  choices.sort((a, b) => a.letter.localeCompare(b.letter));
  const correct = new Set(correctLetters);

  if (summary.length === 0 && choices.length === 0 && images.length === 0) return null;

  function buildPlainMarkdown(): string {
    const parts: string[] = [];
    if (summary.length > 0) parts.push(summary.join("\n\n"));
    if (choices.length > 0) {
      parts.push(
        choices
          .map((c) => `- **${c.letter}**${correct.has(c.letter) ? " ✓" : ""} : ${c.text}`)
          .join("\n")
      );
    }
    return parts.join("\n\n");
  }

  async function handleCopy() {
    const text = buildPlainMarkdown();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  }

  async function handleAddToNotes() {
    if (!questionId || savingNote) return;
    const text = buildPlainMarkdown();
    if (!text) return;
    setSavingNote(true);
    try {
      const { mode } = await saveOrAppendQuestionNote(
        questionId,
        `### ${t("qcard.explanation")}\n${text}`,
        "blue"
      );
      setAddedToNotes(true);
      toast.success({
        title: mode === "appended" ? t("aiExplain.noteAppended") : t("aiExplain.noteSaved"),
      });
    } catch {
      toast.error({ title: t("notes.saveError") });
    } finally {
      setSavingNote(false);
    }
  }

  return (
    <div className={cx("flex flex-col gap-3.5", className)}>
      {questionId ? (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded-pill border border-border bg-surface-1 px-2.5 py-1 text-[11px] font-medium text-text-secondary transition hover:bg-surface-3 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
          >
            <span>{copied ? "✓" : "⧉"}</span>
            <span>{copied ? t("aiExplain.copied") : t("aiExplain.copy")}</span>
          </button>
          <button
            type="button"
            disabled={savingNote}
            onClick={() => void handleAddToNotes()}
            className={cx(
              "inline-flex items-center gap-1 rounded-pill border px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-50",
              addedToNotes
                ? "border-success/50 bg-success/10 text-success"
                : "border-accent-primary/40 bg-accent-primary/10 text-accent-soft hover:bg-accent-primary/20"
            )}
          >
            <span>{addedToNotes ? "✓" : "+"}</span>
            <span>
              {savingNote
                ? t("noteComposer.saving")
                : addedToNotes
                  ? t("aiExplain.addedToNotes")
                  : t("aiExplain.addToNotes")}
            </span>
          </button>
        </div>
      ) : null}

      {summary.length > 0 ? (
        <MarkdownContent text={summary.join("\n\n")} />
      ) : null}

      {choices.length > 0 ? (
        <div>
          <p className="mb-2 text-caption font-semibold uppercase tracking-wide text-text-tertiary">
            {t("qcard.perChoice")}
          </p>
          <ul className="flex flex-col gap-1.5">
            {choices.map((choice) => {
              const isCorrect = correct.has(choice.letter);
              return (
                <li
                  key={choice.letter}
                  className={cx(
                    "flex items-start gap-2.5 rounded-input border px-3 py-2 text-[0.9375rem] leading-relaxed",
                    isCorrect ? "border-success/50 bg-success/5" : "border-border bg-surface-1"
                  )}
                >
                  <span
                    className={cx(
                      "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-caption font-bold",
                      isCorrect ? "bg-success text-on-accent" : "bg-surface-3 text-text-secondary"
                    )}
                    aria-label={isCorrect ? t("qcard.choiceCorrect", { letter: choice.letter }) : choice.letter}
                  >
                    {choice.letter}
                  </span>
                  <div className="min-w-0 flex-1 text-text-primary">
                    <MarkdownContent text={choice.text} compact className="text-text-primary" />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {images.length > 0 ? <QuestionMediaGallery images={images} /> : null}
    </div>
  );
}
