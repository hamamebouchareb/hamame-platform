"use client";

import { sendGAEvent } from "@next/third-parties/google";

type EventParamValue = string | number | undefined;

function emitGAEvent(eventName: string, params: Record<string, EventParamValue>): void {
  if (typeof window === "undefined") return;
  if (!process.env.NEXT_PUBLIC_GA_ID?.trim()) return;

  const payload: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (typeof value === "string" && value.trim() === "") continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    payload[key] = value;
  }

  try {
    sendGAEvent("event", eventName, payload);
  } catch {
    // Analytics must never interrupt or break user flows.
  }
}

export function trackSignUp(method: "email" | "google"): void {
  emitGAEvent("sign_up", { method });
}

export function trackOnboardingComplete(params: {
  track?: string;
  wilaya?: string;
  studyLevel?: string;
}): void {
  emitGAEvent("onboarding_complete", {
    track: params.track,
    wilaya: params.wilaya,
    study_level: params.studyLevel,
  });
}

export function trackBeginCheckout(params: {
  packId?: string;
  packName?: string;
  value?: number;
  currency?: string;
  paymentMethod?: string;
}): void {
  emitGAEvent("begin_checkout", {
    pack_id: params.packId,
    pack_name: params.packName,
    value: params.value,
    currency: params.currency ?? "DZD",
    payment_method: params.paymentMethod,
  });
}

export function trackPurchase(params: {
  transactionId?: string;
  packId?: string;
  packName?: string;
  value?: number;
  currency?: string;
  paymentMethod?: string;
}): void {
  emitGAEvent("purchase", {
    transaction_id: params.transactionId,
    pack_id: params.packId,
    pack_name: params.packName,
    value: params.value,
    currency: params.currency ?? "DZD",
    payment_method: params.paymentMethod,
  });
}
