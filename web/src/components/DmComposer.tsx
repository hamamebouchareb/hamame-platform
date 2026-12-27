"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "@/lib/cx";
import { useLanguage } from "@/context/LanguageContext";
import { apiFetch, ApiError } from "@/lib/api";
import { Icon } from "@/components/Icon";
import type { DirectMessageItem } from "@/lib/dm-types";

const MAX_LENGTH = 2000;
const COUNTER_THRESHOLD = 1600;

/**
 * Shared text-focused message composer used by BOTH the docked chat windows
 * (MessengerDock) and the full /messages page. Auto-growing multi-line
 * textarea (Enter sends, Shift+Enter inserts a newline) with live character
 * counter near the 2000-character limit.
 */
export function DmComposer({
  conversationId,
  className,
  initialDraft,
  onDraftChange,
  leadingSlot,
  onSent,
}: {
  conversationId: string;
  className?: string;
  initialDraft?: string;
  onDraftChange?: (draft: string) => void;
  leadingSlot?: ReactNode;
  onSent?: (message: DirectMessageItem) => void;
}) {
  const { t } = useLanguage();
  const [text, setText] = useState(initialDraft ?? "");
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [text]);

  async function send() {
    if (sending) return;
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    setSending(true);
    setSendError(null);
    try {
      const data = await apiFetch<{ message: DirectMessageItem }>(
        `/dms/conversations/${conversationId}/messages`,
        { method: "POST", body: JSON.stringify({ body: trimmed }) }
      );
      setText("");
      onDraftChange?.("");
      onSent?.(data.message);
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : t("dms.sendFailed"));
    } finally {
      setSending(false);
    }
  }

  const canSend = !sending && text.trim().length > 0;
  const showCounter = text.length >= COUNTER_THRESHOLD;

  return (
    <div className={cx("flex flex-col gap-1.5 border-t border-border p-2", className)} data-dm-composer="">
      {sendError ? (
        <p role="alert" className="px-1 text-caption text-danger">
          {sendError}
        </p>
      ) : null}

      <form
        className="flex items-end gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {leadingSlot}
        <textarea
          ref={textareaRef}
          rows={1}
          value={text}
          onChange={(event) => {
            const next = event.target.value;
            setText(next);
            onDraftChange?.(next);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder={t("dms.placeholder")}
          aria-label={t("dms.placeholder")}
          maxLength={MAX_LENGTH}
          className="max-h-32 min-h-10 min-w-0 flex-1 resize-none overflow-y-auto rounded-2xl border border-border bg-surface-2 px-3.5 py-2 text-[16px] leading-5 text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:text-meta"
        />
        <button
          type="submit"
          disabled={!canSend}
          aria-label={t("dms.send")}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-pill bg-accent-primary text-on-accent transition hover:brightness-110 disabled:opacity-40 motion-reduce:transition-none"
        >
          <Icon name="send" size={16} />
        </button>
      </form>

      {showCounter ? (
        <p
          className={cx(
            "px-1 text-right text-[11px] tabular-nums",
            text.length >= MAX_LENGTH ? "font-semibold text-danger" : "text-text-tertiary"
          )}
        >
          {text.length}/{MAX_LENGTH}
        </p>
      ) : null}
    </div>
  );
}
