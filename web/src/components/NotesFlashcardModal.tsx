"use client";

import { useCallback, useEffect, useState } from "react";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import {
  extractNoteTitle,
  getNoteAccentMeta,
  parseNoteAccent,
  tagLabel,
} from "@/lib/notes-sync";
import { Button } from "@/components/Button";
import { MarkdownContent } from "@/components/MarkdownContent";
import { Modal } from "@/components/Modal";
import { ProgressBar } from "@/components/ProgressBar";
import type { Note } from "@/lib/types";

export interface NotesFlashcardModalProps {
  open: boolean;
  notes: Note[];
  onClose: () => void;
}

/**
 * Creative "Mode Fiches" (Flashcard Study Mode) inside `/notes`.
 * Turns the currently filtered notes into an interactive flip-card study deck
 * with keyboard shortcuts (Space to flip, ←/1 = À revoir, →/2 = Maîtrisé, Esc = close).
 */
export function NotesFlashcardModal({ open, notes, onClose }: NotesFlashcardModalProps) {
  const { t } = useLanguage();
  const [deck, setDeck] = useState<Note[]>(() => notes);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [masteredIds, setMasteredIds] = useState<string[]>([]);
  const [reviewIds, setReviewIds] = useState<string[]>([]);

  const isDone = open && deck.length > 0 && index >= deck.length;
  const current = !isDone && deck.length > 0 ? deck[index] : null;

  const rate = useCallback(
    (mastered: boolean) => {
      if (!current || !revealed) return;
      if (mastered) {
        setMasteredIds((prev) => [...prev, current.id]);
      } else {
        setReviewIds((prev) => [...prev, current.id]);
      }
      setRevealed(false);
      setIndex((prev) => prev + 1);
    },
    [current, revealed]
  );

  // Keyboard shortcuts: Space flips, Left/1 = To review, Right/2 = Mastered
  useEffect(() => {
    if (!open || isDone || !current) return;
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (event.code === "Space") {
        event.preventDefault();
        setRevealed((v) => !v);
      } else if (revealed && (event.key === "ArrowLeft" || event.key === "1")) {
        event.preventDefault();
        rate(false);
      } else if (revealed && (event.key === "ArrowRight" || event.key === "2")) {
        event.preventDefault();
        rate(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isDone, current, revealed, rate]);

  function restartWith(nextDeck: Note[]) {
    setDeck(nextDeck);
    setIndex(0);
    setRevealed(false);
    setMasteredIds([]);
    setReviewIds([]);
  }

  if (!open) return null;

  const total = deck.length;
  const completed = Math.min(index, total);
  const masteryPct = total > 0 ? Math.round((masteredIds.length / total) * 100) : 0;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("notesHub.flashcardTitle")}
      className="max-w-2xl"
    >
      {total === 0 ? (
        <p className="py-6 text-center text-meta text-text-secondary">{t("notes.empty")}</p>
      ) : isDone ? (
        /* End-of-deck celebration summary */
        <div className="flex flex-col items-center gap-4 py-4 text-center">
          <div className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-accent-secondary/15 text-3xl">
            {masteryPct >= 80 ? "🏆" : "🎯"}
          </div>
          <div>
            <h3 className="font-display text-h2 font-bold text-text-primary">
              {t("notesHub.deckDoneTitle")}
            </h3>
            <p className="mt-1 text-meta text-text-secondary">
              {masteryPct >= 80 ? t("notesHub.deckDoneGreat") : t("notesHub.deckDoneKeepGoing")}
            </p>
          </div>

          <div className="grid w-full grid-cols-3 gap-2.5">
            <div className="rounded-panel border border-border bg-surface-1 px-3 py-3">
              <p className="font-display text-h2 font-bold tabular-nums text-text-primary">{total}</p>
              <p className="text-caption text-text-secondary">{t("notesHub.deckTotal")}</p>
            </div>
            <div className="rounded-panel border border-success/40 bg-success/10 px-3 py-3">
              <p className="font-display text-h2 font-bold tabular-nums text-success">
                {masteredIds.length}
              </p>
              <p className="text-caption text-text-secondary">{t("notesHub.deckMastered")}</p>
            </div>
            <div className="rounded-panel border border-warning/40 bg-warning/10 px-3 py-3">
              <p className="font-display text-h2 font-bold tabular-nums text-warning">
                {reviewIds.length}
              </p>
              <p className="text-caption text-text-secondary">{t("notesHub.deckToReview")}</p>
            </div>
          </div>

          <ProgressBar
            className="w-full"
            value={masteryPct}
            label={t("notesHub.deckMasteryRate")}
            valueLabel={`${masteryPct}%`}
            tone={masteryPct >= 80 ? "success" : "primary"}
          />

          <div className="mt-2 flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
            {reviewIds.length > 0 ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  const missed = deck.filter((n) => reviewIds.includes(n.id));
                  restartWith(missed);
                }}
              >
                {t("notesHub.deckRetryMissed", { count: reviewIds.length })}
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={() => restartWith(notes)}>
              {t("notesHub.deckRestart")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={onClose}
            >
              {t("notesHub.deckClose")}
            </Button>
          </div>
        </div>
      ) : current ? (
        (() => {
          const parsed = parseNoteAccent(current.bodyText);
          const accentMeta = getNoteAccentMeta(parsed.accent);
          const { title, bodyWithoutHeading } = extractNoteTitle(current);
          const answerBody = bodyWithoutHeading.trim() || parsed.content;

          return (
            <div className="flex flex-col gap-4">
              {/* Live progress bar & counters */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-caption">
                  <span className="font-semibold tabular-nums text-text-primary">
                    {index + 1} / {total}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="rounded-pill border border-success/40 bg-success/10 px-2 py-0.5 font-semibold text-success">
                      ✓ {masteredIds.length}
                    </span>
                    <span className="rounded-pill border border-warning/40 bg-warning/10 px-2 py-0.5 font-semibold text-warning">
                      ↺ {reviewIds.length}
                    </span>
                  </div>
                </div>
                <ProgressBar
                  value={completed}
                  max={total}
                  label={t("notesHub.flashcardProgress")}
                  tone="primary"
                />
              </div>

              {/* Flashcard surface */}
              <div
                className={cx(
                  "rounded-card border border-border border-l-4 bg-surface-1 p-5 shadow-card transition-colors",
                  accentMeta.borderClass,
                  accentMeta.tintClass
                )}
              >
                {/* Front header: accent badge, QCM link pill, tags */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1.5 rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-[11px] font-semibold text-text-secondary">
                    <span className={cx("h-2 w-2 rounded-full border", accentMeta.dotClass)} aria-hidden />
                    {t(accentMeta.labelKey)}
                  </span>
                  {current.questionId ? (
                    <span className="rounded-pill border border-accent-qcm/40 bg-accent-qcm/10 px-2.5 py-0.5 text-[11px] font-semibold text-accent-soft">
                      {t("notesHub.linkedQcm")}
                    </span>
                  ) : current.lessonId ? (
                    <span className="rounded-pill border border-accent-library/40 bg-accent-library/10 px-2.5 py-0.5 text-[11px] font-semibold text-accent-soft">
                      {t("notesHub.linkedLesson")}
                    </span>
                  ) : null}
                  {current.isFavorite ? (
                    <span className="text-meta text-warning" aria-label={t("notes.favorites")}>
                      ★
                    </span>
                  ) : null}
                </div>

                <h3 className="mt-3 font-display text-h3 font-bold leading-snug text-text-primary">
                  {title}
                </h3>

                {current.tags.length > 0 ? (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {current.tags.map((slug) => (
                      <span
                        key={slug}
                        className="rounded-pill border border-border bg-surface-2 px-2 py-0.5 text-[11px] text-text-secondary"
                      >
                        {tagLabel(slug, t)}
                      </span>
                    ))}
                  </div>
                ) : null}

                {/* Back content (revealed) or Reveal button */}
                {revealed ? (
                  <div className="mt-4 border-t border-border pt-4">
                    <MarkdownContent text={answerBody} />
                  </div>
                ) : (
                  <div className="mt-6">
                    <Button
                      type="button"
                      variant="primary"
                      width="full"
                      onClick={() => setRevealed(true)}
                    >
                      {t("notesHub.clickToReveal")}
                    </Button>
                  </div>
                )}
              </div>

              {/* Rating controls */}
              {revealed ? (
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => rate(false)}
                    className="inline-flex min-h-touch-target items-center justify-center gap-2 rounded-control border border-warning/60 bg-warning/10 px-4 py-2.5 text-body font-semibold text-warning transition hover:bg-warning/20 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
                  >
                    <span>↺</span>
                    <span>{t("notesHub.rateReview")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => rate(true)}
                    className="inline-flex min-h-touch-target items-center justify-center gap-2 rounded-control border border-success/60 bg-success/15 px-4 py-2.5 text-body font-semibold text-success transition hover:bg-success/25 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
                  >
                    <span>✓</span>
                    <span>{t("notesHub.rateMastered")}</span>
                  </button>
                </div>
              ) : null}

              <p className="hidden text-center text-caption text-text-tertiary sm:block">
                {t("notesHub.flashcardShortcuts")}
              </p>
            </div>
          );
        })()
      ) : null}
    </Modal>
  );
}
