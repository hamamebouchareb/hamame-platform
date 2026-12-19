"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { cx } from "@/lib/cx";
import {
  AiUpgradePrompt,
  Button,
  Card,
  MarkdownContent,
  PageShell,
  useAskHamame,
  useToast,
} from "@/components";
import {
  FOLLOW_UP_KEYS,
  STUDY_MODE_CHIPS,
  SUGGESTION_KEYS,
  saveAssistantReplyAsFiche,
  type StudyModeId,
} from "@/components/AskHamame";

/** Full-page AI Study Chat sharing session state, live credits, study modes, and follow-ups with AskHamame. */
export default function AiChatPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { t } = useLanguage();
  const toast = useToast();

  const {
    history,
    sending,
    sendError,
    lastFailedPrompt,
    creditsExhausted,
    credits,
    send,
    retryLastFailed,
    reset,
  } = useAskHamame();

  const outOfCredits =
    creditsExhausted || (credits !== null && credits.remainingToday === 0 && credits.purchasedCredits === 0);

  const [draft, setDraft] = useState("");
  const [studyMode, setStudyMode] = useState<StudyModeId | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [history.length, sending]);

  // Auto-grow textarea cleanly up to 160px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  async function handleSubmit(e?: FormEvent) {
    e?.preventDefault();
    const raw = draft.trim();
    if (!raw || sending || outOfCredits) return;
    const modeChip = studyMode ? STUDY_MODE_CHIPS.find((c) => c.id === studyMode) : null;
    const prompt = modeChip ? `${t(modeChip.prefixKey)} ${raw}` : raw;
    const ok = await send(prompt);
    if (ok) setDraft("");
  }

  async function handleCopy(index: number, content: string) {
    try {
      await navigator.clipboard.writeText(content.trim());
      setCopiedIdx(index);
      setTimeout(() => setCopiedIdx((prev) => (prev === index ? null : prev)), 2000);
    } catch {
      // Ignore
    }
  }

  function handleSaveFiche(content: string) {
    if (!user?.id) return;
    saveAssistantReplyAsFiche(user.id, content, t("aiChat.title"));
    toast.success({ title: t("aiChat.savedToNotes") });
  }

  const lastMessage = history.length > 0 ? history[history.length - 1] : null;
  const showFollowUps =
    !sending && lastMessage?.role === "assistant" && lastMessage.content.trim().length > 0;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="narrow"
      title={t("aiChat.title")}
      loadingLabel={t("common.loading")}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {credits ? (
            <span className="inline-flex items-center gap-1.5 rounded-pill border border-border bg-surface-1 px-3 py-1.5 text-caption font-semibold tabular-nums text-text-primary">
              <span>
                ✦ {credits.remainingToday} / {credits.dailyAllowance}
              </span>
              {credits.purchasedCredits > 0 ? (
                <span className="rounded-pill bg-success/15 px-1.5 text-success">
                  +{credits.purchasedCredits}
                </span>
              ) : null}
            </span>
          ) : null}
          {history.length > 0 ? (
            <Button type="button" variant="outline" size="sm" disabled={sending} onClick={reset}>
              {t("askHamame.newChat")}
            </Button>
          ) : null}
        </div>
      }
    >
      <p className="mt-1 text-caption text-text-tertiary">{t("aiChat.desc")}</p>

      <Card className="mt-4">
        {history.length === 0 ? (
          <div className="py-4">
            <h3 className="font-display text-h3 font-semibold text-text-primary">
              {t("aiChat.emptyTitle")}
            </h3>
            <p className="mt-1 text-meta text-text-secondary">{t("aiChat.emptyDesc")}</p>
            <p className="mt-4 text-caption font-medium uppercase tracking-wide text-text-tertiary">
              {t("aiChat.suggestionsHeading")}
            </p>
            <div className="mt-2 flex flex-col gap-2">
              {SUGGESTION_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  disabled={sending || outOfCredits}
                  onClick={() => void send(t(key))}
                  className="rounded-card border border-border bg-surface-2 px-4 py-3 text-left text-body text-text-primary transition-colors hover:bg-surface-3 disabled:opacity-50"
                >
                  {t(key)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3 py-2">
            {history.map((message, index) =>
              message.role === "assistant" && message.content === "" ? null : (
                <div
                  key={`${index}-${message.role}`}
                  className={cx(
                    "max-w-[90%] rounded-card px-4 py-2.5 text-body",
                    message.role === "user"
                      ? "self-end whitespace-pre-wrap bg-accent-primary text-on-accent"
                      : "self-start border border-border bg-surface-2 text-text-primary"
                  )}
                >
                  {message.role === "assistant" ? (
                    <>
                      <MarkdownContent
                        text={message.content.replace(/\n+$/, "")}
                        compact
                        className="text-text-primary"
                      />
                      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2">
                        <button
                          type="button"
                          onClick={() => void handleCopy(index, message.content)}
                          className="rounded-pill border border-border bg-surface-1 px-2.5 py-0.5 text-caption font-medium text-text-secondary transition hover:text-text-primary"
                        >
                          {copiedIdx === index ? `✓ ${t("aiExplain.copied")}` : `⧉ ${t("aiExplain.copy")}`}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveFiche(message.content)}
                          className="rounded-pill border border-accent-primary/40 bg-accent-primary/10 px-2.5 py-0.5 text-caption font-medium text-accent-soft transition hover:bg-accent-primary/20"
                        >
                          + {t("aiChat.saveAsNote")}
                        </button>
                      </div>
                    </>
                  ) : (
                    message.content.replace(/\n+$/, "")
                  )}
                </div>
              )
            )}
            {sending ? (
              <div
                aria-busy="true"
                aria-label={t("aiChat.thinking")}
                className="w-3/4 self-start space-y-2 rounded-card border border-accent-secondary/30 bg-surface-2 px-4 py-3"
              >
                <div className="hamame-shimmer h-3.5 w-5/6 rounded-input" />
                <div className="hamame-shimmer h-3.5 w-2/3 rounded-input" />
              </div>
            ) : null}
            {showFollowUps ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {FOLLOW_UP_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    disabled={outOfCredits}
                    onClick={() => void send(t(key))}
                    className="rounded-pill border border-border bg-surface-1 px-3 py-1 text-caption font-medium text-text-secondary transition hover:border-accent-primary/50 hover:text-text-primary disabled:opacity-50"
                  >
                    {t(key)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        )}
        <div ref={bottomRef} />
      </Card>

      {sendError ? (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-panel border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-meta text-danger"
        >
          <span>{sendError}</span>
          {lastFailedPrompt && !outOfCredits ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={sending}
              onClick={() => void retryLastFailed()}
            >
              {t("common.retry")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {outOfCredits ? <AiUpgradePrompt className="mt-3" /> : null}

      {/* Study Mode Chips + Auto-growing multi-line textarea */}
      <form className="mt-4 flex flex-col gap-2" onSubmit={(e) => void handleSubmit(e)}>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("aiChat.modesAria")}>
          {STUDY_MODE_CHIPS.map((chip) => {
            const active = studyMode === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={active}
                onClick={() => setStudyMode(active ? null : chip.id)}
                className={cx(
                  "inline-flex items-center gap-1 rounded-pill border px-3 py-1 text-caption font-medium transition",
                  active
                    ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                    : "border-border bg-surface-1 text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                )}
              >
                <span aria-hidden>{chip.emoji}</span>
                <span>{t(chip.labelKey)}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-end gap-2">
          <label htmlFor="ai-chat-input" className="sr-only">
            {t("aiChat.inputLabel")}
          </label>
          <textarea
            id="ai-chat-input"
            ref={textareaRef}
            rows={2}
            maxLength={2000}
            value={draft}
            disabled={sending || outOfCredits}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) void handleSubmit(e);
            }}
            placeholder={t("aiChat.inputPlaceholder")}
            className="min-h-touch-target flex-1 resize-none rounded-input border border-border bg-surface-1 px-3.5 py-2.5 text-base leading-relaxed text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50"
          />
          <Button
            type="submit"
            disabled={sending || outOfCredits || draft.trim().length === 0}
          >
            {sending ? t("aiChat.thinking") : t("aiChat.send")}
          </Button>
        </div>
        <p className="text-caption text-text-tertiary">{t("aiChat.enterHint")}</p>
      </form>
    </PageShell>
  );
}
