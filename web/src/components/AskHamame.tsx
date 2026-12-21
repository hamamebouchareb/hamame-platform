"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api";
import { cx } from "@/lib/cx";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import type { I18nKey } from "@/lib/i18n";
import { loadLocalNotes, saveLocalNotes, serializeNoteAccent } from "@/lib/notes-sync";
import type { Note } from "@/lib/types";
import {
  dispatchAiCreditsSync,
  liveCreditsFromResponse,
  subscribeAiCreditsSync,
  type AiCreditFields,
  type LiveAiCredits,
} from "@/lib/ai-credits-ui";
import { AiCreditsPill } from "@/components/AiCreditsPill";
import { AiUpgradePrompt } from "@/components/AiUpgradePrompt";
import { MarkdownContent } from "@/components/MarkdownContent";
import { useToast } from "@/components/Toast";

export type { LiveAiCredits } from "@/lib/ai-credits-ui";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export type StudyModeId = "simple" | "mnemonic" | "traps" | "clinical";

export const STUDY_MODE_CHIPS: readonly {
  id: StudyModeId;
  emoji: string;
  labelKey: I18nKey;
  prefixKey: I18nKey;
}[] = [
  { id: "simple", emoji: "💡", labelKey: "aiChat.modeSimple", prefixKey: "aiChat.modeSimplePrefix" },
  { id: "mnemonic", emoji: "🧠", labelKey: "aiChat.modeMnemonic", prefixKey: "aiChat.modeMnemonicPrefix" },
  { id: "traps", emoji: "⚠️", labelKey: "aiChat.modeTraps", prefixKey: "aiChat.modeTrapsPrefix" },
  { id: "clinical", emoji: "🩺", labelKey: "aiChat.modeClinical", prefixKey: "aiChat.modeClinicalPrefix" },
];

export const FOLLOW_UP_KEYS = [
  "aiChat.followUpMnemonic",
  "aiChat.followUpQuickQcm",
  "aiChat.followUpSummary",
] as const;

export const SUGGESTION_KEYS = [
  "aiChat.suggestion1",
  "aiChat.suggestion2",
  "aiChat.suggestion3",
  "aiChat.suggestion4",
] as const;

const MAX_HISTORY = 10;
const CHAT_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const CHAT_STORAGE_PREFIX = "hamame_ai_chat_v1_";

function readStoredHistory(userId: string): ChatMessage[] {
  if (typeof window === "undefined" || !userId) return [];
  try {
    const raw = window.sessionStorage.getItem(`${CHAT_STORAGE_PREFIX}${userId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { savedAt?: number; messages?: ChatMessage[] };
    if (!parsed || typeof parsed.savedAt !== "number" || !Array.isArray(parsed.messages)) {
      window.sessionStorage.removeItem(`${CHAT_STORAGE_PREFIX}${userId}`);
      return [];
    }
    if (Date.now() - parsed.savedAt > CHAT_TTL_MS) {
      window.sessionStorage.removeItem(`${CHAT_STORAGE_PREFIX}${userId}`);
      return [];
    }
    return parsed.messages.filter(
      (m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim().length > 0
    );
  } catch {
    return [];
  }
}

function writeStoredHistory(userId: string, messages: ChatMessage[]): void {
  if (typeof window === "undefined" || !userId) return;
  try {
    const clean = messages.filter((m) => m.content.trim().length > 0);
    if (clean.length === 0) {
      window.sessionStorage.removeItem(`${CHAT_STORAGE_PREFIX}${userId}`);
      return;
    }
    window.sessionStorage.setItem(
      `${CHAT_STORAGE_PREFIX}${userId}`,
      JSON.stringify({ savedAt: Date.now(), messages: clean })
    );
  } catch {
    // Ignore storage quota errors
  }
}

function clearAllStoredChat(): void {
  if (typeof window === "undefined") return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const key = window.sessionStorage.key(i);
      if (key && key.startsWith(CHAT_STORAGE_PREFIX)) keys.push(key);
    }
    for (const key of keys) window.sessionStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

/** Routes where the assistant must never appear: session player hosts exam mode (BR-4). */
function isAssistantBlocked(pathname: string): boolean {
  return /^\/sessions\/[^/]+\/?$/.test(pathname);
}

function isCreditsExhausted(err: unknown): err is ApiError {
  return err instanceof ApiError && err.code === "AI_CREDITS_EXHAUSTED";
}

function sendFailKey(err: unknown): I18nKey {
  const code = err instanceof ApiError ? err.code : null;
  if (code === "AI_NOT_CONFIGURED") return "aiChat.unavailable";
  if (code === "AI_CREDITS_EXHAUSTED") return "aiChat.exhausted";
  if (code === "AI_QUOTA_EXHAUSTED" || code === "RATE_LIMITED") return "aiChat.quotaExhausted";
  if (code === "AI_GENERATION_FAILED") return "aiChat.failed";
  return "aiChat.generic";
}

export function saveAssistantReplyAsFiche(userId: string, content: string, titleFallback: string): void {
  const clean = content.trim();
  if (!userId || !clean) return;
  const firstLine = clean.split(/\r?\n/)[0]?.replace(/^[#>*-\s]+/, "").replace(/[*_`~]/g, "").trim() ?? "";
  const title = firstLine.length > 0 ? firstLine.slice(0, 72) : titleFallback;
  const hasHeading = /^#{1,4}\s+/.test(clean);
  const body = hasHeading ? clean : `### ${title}\n\n${clean}`;
  const note: Note = {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    questionId: null,
    lessonId: null,
    bodyText: serializeNoteAccent(body.slice(0, 1950), "violet"),
    tags: ["important"],
    isFavorite: false,
    createdAt: new Date().toISOString(),
    question: null,
    lesson: null,
  };
  const existing = loadLocalNotes(userId);
  saveLocalNotes(userId, [note, ...existing]);
}

interface AskHamameContextValue {
  history: ChatMessage[];
  sending: boolean;
  sendError: string | null;
  lastFailedPrompt: string | null;
  creditsExhausted: boolean;
  credits: LiveAiCredits | null;
  refreshCredits: () => Promise<void>;
  send: (text: string) => Promise<boolean>;
  retryLastFailed: () => Promise<boolean>;
  reset: () => void;
  isOpen: boolean;
  open: () => void;
  close: () => void;
  available: boolean;
}

const AskHamameContext = createContext<AskHamameContextValue | undefined>(undefined);

interface Conversation {
  ownerId: string | null;
  messages: ChatMessage[];
}

export function AskHamameProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { t } = useLanguage();
  const pathname = usePathname();
  const userId = user?.id ?? null;

  const [conversation, setConversation] = useState<Conversation>({ ownerId: null, messages: [] });
  const history = useMemo(
    () => (conversation.ownerId === userId ? conversation.messages : []),
    [conversation, userId]
  );
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [creditsExhausted, setCreditsExhausted] = useState(false);
  const [credits, setCredits] = useState<LiveAiCredits | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  const available = !!user && !isAssistantBlocked(pathname) && pathname !== "/ai-chat";

  // Hydrate persisted conversation for current user; clear storage on logout/switch.
  const prevUserIdRef = useRef<string | null>(null);
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (prevUserIdRef.current && prevUserIdRef.current !== userId) {
      clearAllStoredChat();
      setCredits(null);
      setSendError(null);
      setLastFailedPrompt(null);
      setCreditsExhausted(false);
    }
    prevUserIdRef.current = userId;
    if (!userId) {
      setConversation({ ownerId: null, messages: [] });
      return;
    }
    const restored = readStoredHistory(userId);
    setConversation({ ownerId: userId, messages: restored });
  }, [userId]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const refreshCredits = useCallback(async () => {
    if (!userId) return;
    try {
      const data = await apiFetch<{
        remainingToday: number;
        dailyAllowance: number;
        purchasedCredits?: number;
        isUnlimited?: boolean;
        resetAt?: string;
      }>("/ai/credits");
      setCredits({
        remainingToday: data.remainingToday,
        dailyAllowance: data.dailyAllowance,
        purchasedCredits: data.purchasedCredits ?? 0,
        isUnlimited: data.isUnlimited ?? false,
        resetAt: data.resetAt ?? null,
      });
    } catch {
      // Non-blocking
    }
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    return subscribeAiCreditsSync(setCredits);
  }, [userId]);

  useEffect(() => {
    if (!userId || (!isOpen && pathname !== "/ai-chat")) return;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (!cancelled) await refreshCredits();
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, isOpen, pathname, refreshCredits]);

  const send = useCallback(
    async (text: string): Promise<boolean> => {
      const content = text.trim();
      if (!content || sending || !userId) return false;
      setSending(true);
      setSendError(null);
      setLastFailedPrompt(null);
      setCreditsExhausted(false);
      const nextHistory = [...history, { role: "user" as const, content }];
      setConversation({ ownerId: userId, messages: [...nextHistory, { role: "assistant", content: "" }] });
      try {
        const rawStart = nextHistory.length - MAX_HISTORY;
        const windowStart =
          rawStart > 0 && nextHistory[rawStart]?.role === "assistant" ? rawStart + 1 : Math.max(0, rawStart);
        const data = await apiFetch<{ reply: string } & AiCreditFields>("/ai/study-chat", {
          method: "POST",
          body: JSON.stringify({ messages: nextHistory.slice(windowStart) }),
        });
        const finalMessages: ChatMessage[] = [...nextHistory, { role: "assistant", content: data.reply }];
        setConversation({ ownerId: userId, messages: finalMessages });
        writeStoredHistory(userId, finalMessages);
        dispatchAiCreditsSync(liveCreditsFromResponse(data));
        return true;
      } catch (err) {
        setSendError(t(sendFailKey(err)));
        setLastFailedPrompt(content);
        const exhausted = isCreditsExhausted(err);
        setCreditsExhausted(exhausted);
        if (exhausted) {
          const details = err.details ?? {};
          const resetAt = typeof details.resetAt === "string" ? details.resetAt : null;
          const dailyAllowance = typeof details.dailyAllowance === "number" ? details.dailyAllowance : null;
          setCredits((prev) => ({
            remainingToday: 0,
            dailyAllowance: dailyAllowance ?? prev?.dailyAllowance ?? 0,
            purchasedCredits: 0,
            isUnlimited: false,
            resetAt: resetAt ?? prev?.resetAt ?? null,
          }));
        }
        setConversation({ ownerId: userId, messages: history });
        return false;
      } finally {
        setSending(false);
      }
    },
    [history, sending, t, userId]
  );

  const retryLastFailed = useCallback(async (): Promise<boolean> => {
    if (!lastFailedPrompt) return false;
    return send(lastFailedPrompt);
  }, [lastFailedPrompt, send]);

  const reset = useCallback(() => {
    if (sending) return;
    setConversation({ ownerId: userId, messages: [] });
    if (userId) writeStoredHistory(userId, []);
    setSendError(null);
    setLastFailedPrompt(null);
    setCreditsExhausted(false);
  }, [sending, userId]);

  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);

  const value = useMemo(
    () => ({
      history,
      sending,
      sendError,
      lastFailedPrompt,
      creditsExhausted,
      credits,
      refreshCredits,
      send,
      retryLastFailed,
      reset,
      isOpen,
      open,
      close,
      available,
    }),
    [
      history,
      sending,
      sendError,
      lastFailedPrompt,
      creditsExhausted,
      credits,
      refreshCredits,
      send,
      retryLastFailed,
      reset,
      isOpen,
      open,
      close,
      available,
    ]
  );

  return (
    <AskHamameContext.Provider value={value}>
      {children}
      {available && isOpen ? <AskHamamePanel /> : null}
    </AskHamameContext.Provider>
  );
}

export function useAskHamame(): AskHamameContextValue {
  const ctx = useContext(AskHamameContext);
  if (!ctx) throw new Error("useAskHamame must be used within an AskHamameProvider");
  return ctx;
}

function SparkleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" />
    </svg>
  );
}

/** Header pill. Icon-only on phones, labelled from `sm` up. */
export function AskHamameButton() {
  const { t } = useLanguage();
  const { available, isOpen, open, close } = useAskHamame();
  if (!available) return null;
  return (
    <button
      type="button"
      onClick={isOpen ? close : open}
      aria-expanded={isOpen}
      aria-controls="ask-hamame-panel"
      aria-label={t("askHamame.cta")}
      title={t("askHamame.cta")}
      className="inline-flex min-h-touch-target min-w-touch-target items-center justify-center gap-2 rounded-pill border border-accent-primary/40 bg-accent-primary/10 px-3 text-meta font-semibold text-accent-soft transition hover:bg-accent-primary/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:px-4"
    >
      <SparkleIcon className="h-4 w-4" />
      <span className="hidden sm:inline">{t("askHamame.cta")}</span>
    </button>
  );
}

const iconButtonClasses =
  "inline-flex min-h-touch-target min-w-touch-target items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-2 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50";

/** Non-modal right-docked study assistant panel. */
function AskHamamePanel() {
  const { user } = useAuth();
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
    close,
  } = useAskHamame();
  const [draft, setDraft] = useState("");
  const [studyMode, setStudyMode] = useState<StudyModeId | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [history.length, sending]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [close]);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const raw = draft.trim();
    if (!raw || sending) return;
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
    saveAssistantReplyAsFiche(user.id, content, t("askHamame.cta"));
    toast.success({ title: t("aiChat.savedToNotes") });
  }

  const lastMessage = history.length > 0 ? history[history.length - 1] : null;
  const showFollowUps = !sending && lastMessage?.role === "assistant" && lastMessage.content.trim().length > 0;

  return (
    <aside
      id="ask-hamame-panel"
      aria-label={t("askHamame.cta")}
      className="hamame-dialog-enter fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-border bg-surface-1 shadow-card-lg sm:w-[27rem]"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-pill bg-accent-primary text-on-accent" aria-hidden>
          <SparkleIcon className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-body font-semibold text-text-primary">
            {t("askHamame.cta")}
          </h2>
          {credits ? <AiCreditsPill credits={credits} size="sm" /> : null}
        </div>
        <button type="button" onClick={reset} disabled={sending || history.length === 0} aria-label={t("askHamame.newChat")} title={t("askHamame.newChat")} className={iconButtonClasses}>
          <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M10 4v12M4 10h12" strokeLinecap="round" />
          </svg>
        </button>
        <Link href="/ai-chat" onClick={close} aria-label={t("askHamame.openFull")} title={t("askHamame.openFull")} className={iconButtonClasses}>
          <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M11 4h5v5M16 4l-6 6M9 5H5v10h10v-4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </Link>
        <button type="button" onClick={close} aria-label={t("askHamame.close")} title={t("askHamame.close")} className={iconButtonClasses}>
          <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M5 5l10 10M15 5L5 15" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" aria-live="polite">
        {history.length === 0 ? (
          <div>
            <p className="font-display text-h3 font-semibold text-text-primary">{t("aiChat.emptyTitle")}</p>
            <p className="mt-1 text-meta text-text-secondary">{t("aiChat.emptyDesc")}</p>
            <p className="mt-4 text-caption font-medium uppercase tracking-wide text-text-tertiary">
              {t("aiChat.suggestionsHeading")}
            </p>
            <div className="mt-2 flex flex-col gap-2">
              {SUGGESTION_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  disabled={sending}
                  onClick={() => void send(t(key))}
                  className="rounded-card border border-border bg-surface-2 px-3 py-2 text-left text-meta text-text-primary transition-colors hover:bg-surface-3 disabled:opacity-50"
                >
                  {t(key)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {history.map((message, index) =>
              message.role === "assistant" && message.content === "" ? null : (
                <div
                  key={`${index}-${message.role}`}
                  className={cx(
                    "max-w-[92%] rounded-card px-3 py-2 text-meta",
                    message.role === "user"
                      ? "self-end whitespace-pre-wrap bg-accent-primary text-on-accent"
                      : "self-start border border-border bg-surface-2 text-text-primary"
                  )}
                >
                  {message.role === "assistant" ? (
                    <>
                      <MarkdownContent text={message.content.replace(/\n+$/, "")} compact className="text-text-primary" />
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopy(index, message.content)}
                          className="rounded-pill border border-border bg-surface-1 px-2 py-0.5 text-[11px] font-medium text-text-secondary transition hover:text-text-primary"
                        >
                          {copiedIdx === index ? `✓ ${t("aiExplain.copied")}` : `⧉ ${t("aiExplain.copy")}`}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveFiche(message.content)}
                          className="rounded-pill border border-accent-primary/40 bg-accent-primary/10 px-2 py-0.5 text-[11px] font-medium text-accent-soft transition hover:bg-accent-primary/20"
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
                className="w-4/5 self-start space-y-2 rounded-card border border-accent-secondary/30 bg-surface-2 px-3 py-2.5"
              >
                <div className="hamame-shimmer h-3 w-5/6 rounded-input" />
                <div className="hamame-shimmer h-3 w-3/5 rounded-input" />
              </div>
            ) : null}
            {showFollowUps ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {FOLLOW_UP_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => void send(t(key))}
                    className="rounded-pill border border-border bg-surface-1 px-2.5 py-1 text-[11px] font-medium text-text-secondary transition hover:border-accent-primary/50 hover:text-text-primary"
                  >
                    {t(key)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        )}

        {sendError ? (
          <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-panel border border-danger/40 bg-danger/10 px-3 py-2 text-caption text-danger">
            <span>{sendError}</span>
            {lastFailedPrompt && !creditsExhausted ? (
              <button
                type="button"
                disabled={sending}
                onClick={() => void retryLastFailed()}
                className="rounded-pill border border-danger/50 bg-surface-1 px-2.5 py-0.5 font-semibold text-danger transition hover:bg-danger/10"
              >
                {t("common.retry")}
              </button>
            ) : null}
          </div>
        ) : null}
        {creditsExhausted ? <AiUpgradePrompt className="mt-3" resetAt={credits?.resetAt} /> : null}
        <div ref={bottomRef} />
      </div>

      {/* Study Mode Chips + Composer */}
      <form onSubmit={(e) => void submit(e)} className="border-t border-border px-4 py-2.5">
        <div className="mb-2 flex gap-1.5 overflow-x-auto pb-0.5" role="group" aria-label={t("aiChat.modesAria")}>
          {STUDY_MODE_CHIPS.map((chip) => {
            const active = studyMode === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={active}
                onClick={() => setStudyMode(active ? null : chip.id)}
                className={cx(
                  "inline-flex shrink-0 items-center gap-1 rounded-pill border px-2.5 py-0.5 text-[11px] font-medium transition",
                  active
                    ? "border-accent-primary bg-accent-primary/15 text-accent-soft"
                    : "border-border bg-surface-2 text-text-secondary hover:text-text-primary"
                )}
              >
                <span aria-hidden>{chip.emoji}</span>
                <span>{t(chip.labelKey)}</span>
              </button>
            );
          })}
        </div>

        <label htmlFor="ask-hamame-input" className="sr-only">
          {t("aiChat.inputLabel")}
        </label>
        <div className="flex items-end gap-2">
          <textarea
            id="ask-hamame-input"
            ref={inputRef}
            rows={2}
            maxLength={2000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) void submit(e);
            }}
            placeholder={t("aiChat.inputPlaceholder")}
            className="min-h-touch-target flex-1 resize-none rounded-input border border-border bg-surface-2 px-3 py-2 text-base text-text-primary placeholder:text-text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:text-meta"
          />
          <button
            type="submit"
            disabled={sending || draft.trim().length === 0}
            aria-label={t("aiChat.send")}
            title={t("aiChat.send")}
            className="inline-flex min-h-touch-target min-w-touch-target items-center justify-center rounded-pill bg-accent-primary text-on-accent transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50"
          >
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M4 10h11M11 5l5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
        <p className="mt-1.5 text-caption text-text-tertiary">{t("askHamame.creditNote")}</p>
      </form>
    </aside>
  );
}
