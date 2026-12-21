"use client";

import { useEffect, useState } from "react";

/** Live AI credit state shared by every credit badge (header pill, chat, upgrade prompt). */
export interface LiveAiCredits {
  remainingToday: number;
  dailyAllowance: number;
  purchasedCredits: number;
  isUnlimited: boolean;
  resetAt: string | null;
}

/** Credit fields returned on every successful AI response (study-chat, explain-answer, hints). */
export interface AiCreditFields {
  creditsRemainingToday: number;
  dailyAllowance: number;
  purchasedCredits?: number;
  isUnlimited?: boolean;
  resetAt?: string;
}

export function liveCreditsFromResponse(data: AiCreditFields): LiveAiCredits {
  return {
    remainingToday: data.creditsRemainingToday,
    dailyAllowance: data.dailyAllowance,
    purchasedCredits: data.purchasedCredits ?? 0,
    isUnlimited: data.isUnlimited ?? false,
    resetAt: data.resetAt ?? null,
  };
}

/** "4h 12m" / "4 h 12 min", "< 1 min" under a minute; null when unknown or already passed. */
export function formatResetCountdown(
  resetAtIso: string | null | undefined,
  locale: "fr" | "en",
  nowMs: number = Date.now()
): string | null {
  if (!resetAtIso) return null;
  const target = Date.parse(resetAtIso);
  if (Number.isNaN(target)) return null;
  const diffMs = target - nowMs;
  if (diffMs <= 0) return null;
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) return "< 1 min";
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const minuteUnit = locale === "fr" ? " min" : "m";
  const hourUnit = locale === "fr" ? " h" : "h";
  if (hours === 0) return `${minutes}${minuteUnit}`;
  return `${hours}${hourUnit} ${minutes}${minuteUnit}`;
}

/** Re-renders every 60s so a mounted countdown keeps ticking. */
export function useResetCountdown(resetAtIso: string | null | undefined, locale: "fr" | "en"): string | null {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!resetAtIso) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [resetAtIso]);
  return formatResetCountdown(resetAtIso, locale, nowMs);
}

const AI_CREDITS_SYNC_EVENT = "hamame:ai-credits-sync";

export function dispatchAiCreditsSync(credits: LiveAiCredits): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<LiveAiCredits>(AI_CREDITS_SYNC_EVENT, { detail: credits }));
}

export function subscribeAiCreditsSync(listener: (credits: LiveAiCredits) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<LiveAiCredits>).detail;
    if (detail) listener(detail);
  };
  window.addEventListener(AI_CREDITS_SYNC_EVENT, handler);
  return () => window.removeEventListener(AI_CREDITS_SYNC_EVENT, handler);
}
