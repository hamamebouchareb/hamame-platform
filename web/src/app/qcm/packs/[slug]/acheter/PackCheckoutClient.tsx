"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type I18nKey, type UiLanguage } from "@/lib/i18n";
import { invalidateApiResourceCache, useApiResource } from "@/lib/useApiResource";
import { apiFetch, ApiError } from "@/lib/api";
import { trackPurchase } from "@/lib/analytics";
import { cx } from "@/lib/cx";
import {
  Button,
  ButtonLink,
  Card,
  ErrorState,
  Icon,
  Input,
  LoadingSkeleton,
  PageShell,
  Select,
} from "@/components";
import type {
  Entitlements,
  PackDetail,
  PackDuration,
  PackOrderSummary,
  PackPaymentMethods,
  PackQuote,
  PacksCatalogResponse,
  PricingSettings,
} from "@/lib/types";

interface PackDetailWithCheckoutResponse {
  pack: PackDetail;
  pricingSettings?: PricingSettings;
  paymentMethods?: PackPaymentMethods;
}

interface MyOrdersResponse {
  orders: PackOrderSummary[];
}

type CheckoutStep = 1 | 2 | 3;
type PaymentTab = "transfer" | "online" | "slickpay" | "code";
type TransferChannel = "baridimob" | "ccp";

const EXTERNAT_TITLE_KEYS: Record<number, I18nKey> = {
  1: "packs.externatYear1",
  2: "packs.externatYear2",
  3: "packs.externatYear3",
  4: "packs.externatYear4",
  5: "packs.externatYear5",
  6: "packs.externatYear6",
};

const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
const RECEIPT_TYPES = ["image/jpeg", "image/png", "image/webp"];
const RECEIPT_MAX_DIMENSION = 1600;
const RECEIPT_JPEG_QUALITY = 0.82;

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(",");
  const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Math.ceil((b64.length * 3) / 4);
}

function fmtFileSize(bytes: number, lang: UiLanguage): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} ${lang === "en" ? "MB" : "Mo"}`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} ${lang === "en" ? "KB" : "Ko"}`;
}

async function compressReceiptImage(file: File): Promise<{ dataUrl: string; bytes: number }> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    const dataUrl = await readAsDataUrl(file);
    return { dataUrl, bytes: file.size };
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = objectUrl;
    });
    const maxDim = Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const scale = maxDim > RECEIPT_MAX_DIMENSION ? RECEIPT_MAX_DIMENSION / maxDim : 1;
    const width = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable");
    ctx.drawImage(img, 0, 0, width, height);
    const compressed = canvas.toDataURL("image/jpeg", RECEIPT_JPEG_QUALITY);
    const compressedBytes = estimateDataUrlBytes(compressed);
    if (file.size <= RECEIPT_MAX_BYTES && scale === 1 && file.size <= compressedBytes) {
      const original = await readAsDataUrl(file);
      return { dataUrl: original, bytes: file.size };
    }
    return { dataUrl: compressed, bytes: compressedBytes };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function fmtDzd(value: number, lang: UiLanguage): string {
  return `${new Intl.NumberFormat(localeFor(lang)).format(value)} DA`;
}

function fmtDate(iso: string, lang: UiLanguage): string {
  return new Date(iso).toLocaleDateString(localeFor(lang), { dateStyle: "medium" });
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function parseEmailLines(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
}

export default function PackCheckoutClient({
  packSlug,
  initialFacultySlug,
  returnOrderId,
  returnProvider,
}: {
  packSlug: string;
  initialFacultySlug: string | null;
  returnOrderId: string | null;
  returnProvider?: string | null;
}) {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { refreshProfile } = useAuth();
  const { lang, t } = useLanguage();
  const canFetch = isHydrated && !!user;

  const invalidatePostApprovalCaches = useCallback(() => {
    invalidateApiResourceCache("/packs");
    invalidateApiResourceCache("/packs/orders/me");
    invalidateApiResourceCache("/packs/my-orders");
    invalidateApiResourceCache("/subscriptions");
    invalidateApiResourceCache("/progress");
    invalidateApiResourceCache("/auth/me");
    invalidateApiResourceCache("/users/me");
    void refreshProfile();
  }, [refreshProfile]);

  const [step, setStep] = useState<CheckoutStep>(1);
  const [selectedFacultySlug, setSelectedFacultySlug] = useState<string>(initialFacultySlug ?? "");
  const [duration, setDuration] = useState<PackDuration>("1m");

  const detailFetchSlug =
    packSlug.startsWith("residanat-") && selectedFacultySlug
      ? `residanat-${selectedFacultySlug}`
      : packSlug;
  const detailFetchQuery =
    selectedFacultySlug && !detailFetchSlug.startsWith("residanat-")
      ? `?faculty=${encodeURIComponent(selectedFacultySlug)}`
      : "";

  const packRes = useApiResource<PackDetailWithCheckoutResponse>(
    canFetch ? `/packs/${encodeURIComponent(detailFetchSlug)}${detailFetchQuery}` : null
  );
  const catalogRes = useApiResource<PacksCatalogResponse>(canFetch ? "/packs" : null);
  const entitlementsRes = useApiResource<Entitlements>(
    canFetch ? "/subscriptions/me/entitlements" : null
  );
  const myOrdersRes = useApiResource<MyOrdersResponse>(
    canFetch ? "/packs/orders/me" : null
  );

  // Promo / Referral state
  const [promoInput, setPromoInput] = useState("");
  const [appliedPromoCode, setAppliedPromoCode] = useState<string | null>(null);

  // Group offer state
  const [groupEnabledUI, setGroupEnabledUI] = useState(false);
  const [groupEmailsText, setGroupEmailsText] = useState("");
  const [validatedGroupEmails, setValidatedGroupEmails] = useState<string[] | null>(null);

  // Server quote state
  const [quote, setQuote] = useState<PackQuote | null>(null);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  // Step 2 payment state (null = auto-select Slick-Pay when configured, else transfer)
  const [paymentTab, setPaymentTab] = useState<PaymentTab | null>(null);
  const [transferChannel, setTransferChannel] = useState<TransferChannel>("baridimob");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [receiptName, setReceiptName] = useState<string | null>(null);
  const [receiptBase64, setReceiptBase64] = useState<string | null>(null);
  const [receiptSizeBytes, setReceiptSizeBytes] = useState<number | null>(null);
  const [receiptCompressing, setReceiptCompressing] = useState(false);
  const [receiptDragActive, setReceiptDragActive] = useState(false);
  const [activationCode, setActivationCode] = useState("");
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Step 3 confirmation state
  const [confirmedOrder, setConfirmedOrder] = useState<PackOrderSummary | null>(null);

  // Chargily / Slick-Pay return (?orderId=...) verification state
  const [returnCheck, setReturnCheck] = useState<
    | { state: "idle" | "checking" | "failed" }
    | { state: "pending"; order: PackOrderSummary }
    | { state: "error"; message: string | null }
  >(returnOrderId ? { state: "checking" } : { state: "idle" });
  const [returnCheckAttempt, setReturnCheckAttempt] = useState(0);

  const pack = packRes.data?.pack ?? null;
  const settings = packRes.data?.pricingSettings ?? catalogRes.data?.pricingSettings;
  const paymentMethods = packRes.data?.paymentMethods;
  const showSlickPayTab = Boolean(paymentMethods?.slickpay?.isConfigured);
  // Prevent duplicate CIB/Edahabia tabs and zero flicker while paymentMethods loads.
  const showOnlineTab = Boolean(paymentMethods && paymentMethods.online && !showSlickPayTab);
  const defaultPaymentTab: PaymentTab = showSlickPayTab ? "slickpay" : "transfer";
  const resolvedTab: PaymentTab = paymentTab ?? defaultPaymentTab;
  const activePaymentTab: PaymentTab =
    (resolvedTab === "online" && !showOnlineTab) ||
    (resolvedTab === "slickpay" && !showSlickPayTab)
      ? defaultPaymentTab
      : resolvedTab;
  const visiblePaymentTabsCount =
    2 + (showOnlineTab ? 1 : 0) + (showSlickPayTab ? 1 : 0);
  const baridimobRip = paymentMethods?.baridimob.isConfigured ? paymentMethods.baridimob.rip : null;
  const ccpAccount = paymentMethods?.ccp.isConfigured ? paymentMethods.ccp.account : null;
  const ccpKey = paymentMethods?.ccp.key ?? null;
  const channelReady: Record<TransferChannel, boolean> = {
    baridimob: Boolean(baridimobRip),
    ccp: Boolean(ccpAccount),
  };
  // Never submit through an unconfigured channel: fall back to the other one when only it is ready.
  const activeTransferChannel: TransferChannel | null = channelReady[transferChannel]
    ? transferChannel
    : channelReady[transferChannel === "baridimob" ? "ccp" : "baridimob"]
      ? transferChannel === "baridimob"
        ? "ccp"
        : "baridimob"
      : null;
  const faculties = useMemo(() => catalogRes.data?.faculties ?? [], [catalogRes.data]);

  const needsFacultySelection = Boolean(
    pack &&
      (pack.kind === "externat" ||
        pack.kind === "residanat" ||
        packSlug === "annales-national")
  );

  // Default faculty to pack's faculty (for Résidanat) or user's profile faculty when not specified in URL
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!needsFacultySelection || selectedFacultySlug) return;
    if (pack?.kind === "residanat" && pack.facultySlug) {
      setSelectedFacultySlug(pack.facultySlug);
      return;
    }
    if (!user?.facultyId || faculties.length === 0) return;
    const match = faculties.find((f) => f.facultyId === user.facultyId);
    if (match) setSelectedFacultySlug(match.slug);
  }, [needsFacultySelection, selectedFacultySlug, pack?.kind, pack?.facultySlug, user?.facultyId, faculties]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Scroll to top cleanly on every step transition or return verification state change.
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [step, returnCheck.state]);

  // Handle return from Chargily or Slick-Pay hosted checkout (?orderId=...)
  // For Slick-Pay, auto-poll up to 4 retries (every 2s) if the first check returns "pending"
  // so brief SATIM settlement delays resolve smoothly into Step 3 Success.
  useEffect(() => {
    if (!canFetch || !returnOrderId) return;
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const isSlickPayReturn = returnProvider === "slickpay";
    const MAX_SLICKPAY_POLL_ATTEMPTS = 5; // initial call + 4 automatic retries

    async function runVerification(attempt: number) {
      if (cancelled) return;
      try {
        const res = isSlickPayReturn
          ? await apiFetch<{ status: string; order: PackOrderSummary }>(
              `/payments/slickpay/verify/${encodeURIComponent(returnOrderId!)}`
            )
          : await apiFetch<{ order: PackOrderSummary }>(
              `/packs/orders/${encodeURIComponent(returnOrderId!)}/confirm`,
              { method: "POST" }
            );

        if (cancelled) return;
        if (res.order.status === "rejected") {
          setDuration(res.order.duration);
          setReturnCheck({ state: "failed" });
          return;
        }
        if (isSlickPayReturn && res.order.status === "pending") {
          if (attempt < MAX_SLICKPAY_POLL_ATTEMPTS) {
            timerId = setTimeout(() => {
              void runVerification(attempt + 1);
            }, 2000);
            return;
          }
          setReturnCheck({ state: "pending", order: res.order });
          return;
        }
        if (res.order.status === "approved") {
          invalidatePostApprovalCaches();
        }
        trackPurchase({
          transactionId: res.order.orderRef,
          packId: res.order.packSlug,
          packName: res.order.facultyName
            ? `${res.order.packSlug} · ${res.order.facultyName}`
            : res.order.packSlug,
          value: res.order.finalPriceDzd,
          currency: "DZD",
          paymentMethod: res.order.paymentMethod,
        });
        setReturnCheck({ state: "idle" });
        setConfirmedOrder(res.order);
        setStep(3);
      } catch (err: unknown) {
        if (cancelled) return;
        setReturnCheck({
          state: "error",
          message: err instanceof ApiError ? err.message : null,
        });
      }
    }

    void runVerification(1);

    return () => {
      cancelled = true;
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [canFetch, returnOrderId, returnProvider, returnCheckAttempt, invalidatePostApprovalCaches]);

  function retryReturnCheck() {
    setReturnCheck({ state: "checking" });
    setReturnCheckAttempt((n) => n + 1);
  }

  function retryAfterFailedOnline(tab: PaymentTab) {
    setReturnCheck({ state: "idle" });
    setPaymentTab(tab);
    proceedToStep2();
  }

  const effectiveFacultySlug = needsFacultySelection
    ? selectedFacultySlug || null
    : pack?.facultySlug ?? null;

  const effectivePackSlug =
    pack?.kind === "residanat" && effectiveFacultySlug
      ? `residanat-${effectiveFacultySlug}`
      : packSlug;

  const facultyHintText =
    pack?.kind === "residanat"
      ? t("checkout.selectFacultyHintResidanat")
      : pack?.kind === "annales"
        ? t("checkout.selectFacultyHintAnnales")
        : t("checkout.selectFacultyHint");

  const isGloballyFreePack = Boolean(
    pack &&
      !pack.isPartialFree &&
      !needsFacultySelection &&
      (pack.isFree || pack.accessMode === "free" || pack.access === "free")
  );

  // Automatically re-fetch live server quote whenever faculty or duration changes so
  // per-faculty prices and Free-mode overrides update immediately.
  useEffect(() => {
    if (!canFetch || !pack || isGloballyFreePack || step === 3) return;
    if (needsFacultySelection && !effectiveFacultySlug) return;
    let cancelled = false;
    const payload: Record<string, unknown> = { duration };
    if (effectiveFacultySlug) payload.facultySlug = effectiveFacultySlug;
    if (appliedPromoCode) payload.promoCode = appliedPromoCode;
    if (validatedGroupEmails && validatedGroupEmails.length > 0) {
      payload.groupMemberEmails = validatedGroupEmails;
    }
    void (async () => {
      setQuoteBusy(true);
      setQuoteError(null);
      try {
        const res = await apiFetch<{ quote: PackQuote }>(
          `/packs/${encodeURIComponent(effectivePackSlug)}/quote`,
          {
            method: "POST",
            body: JSON.stringify(payload),
          }
        );
        if (!cancelled) setQuote(res.quote);
      } catch (err: unknown) {
        if (!cancelled) {
          setQuote(null);
          setQuoteError(err instanceof ApiError ? err.message : t("auth.genericError"));
        }
      } finally {
        if (!cancelled) setQuoteBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    canFetch,
    pack,
    effectivePackSlug,
    isGloballyFreePack,
    step,
    needsFacultySelection,
    effectiveFacultySlug,
    duration,
    appliedPromoCode,
    validatedGroupEmails,
    t,
  ]);

  async function fetchQuote(opts?: {
    nextDuration?: PackDuration;
    nextPromo?: string | null;
    nextGroupEmails?: string[] | null;
  }) {
    const dur = opts?.nextDuration ?? duration;
    const promo = opts?.nextPromo !== undefined ? opts.nextPromo : appliedPromoCode;
    const grp = opts?.nextGroupEmails !== undefined ? opts.nextGroupEmails : validatedGroupEmails;

    setQuoteBusy(true);
    setQuoteError(null);
    try {
      const payload: Record<string, unknown> = { duration: dur };
      if (effectiveFacultySlug) payload.facultySlug = effectiveFacultySlug;
      if (promo) payload.promoCode = promo;
      if (grp && grp.length > 0) payload.groupMemberEmails = grp;

      const res = await apiFetch<{ quote: PackQuote }>(
        `/packs/${encodeURIComponent(effectivePackSlug)}/quote`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        }
      );
      setQuote(res.quote);
      return res.quote;
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t("auth.genericError");
      setQuoteError(msg);
      return null;
    } finally {
      setQuoteBusy(false);
    }
  }

  function handleSelectDuration(nextDur: PackDuration) {
    setDuration(nextDur);
  }

  async function handleApplyPromo() {
    const code = promoInput.trim().toUpperCase();
    if (!code) return;
    setGroupEnabledUI(false);
    setValidatedGroupEmails(null);
    const q = await fetchQuote({ nextPromo: code, nextGroupEmails: null });
    if (q) {
      setAppliedPromoCode(code);
    }
  }

  function handleClearPromo() {
    setPromoInput("");
    setAppliedPromoCode(null);
    setQuote(null);
    setQuoteError(null);
  }

  async function handleValidateGroup() {
    const emails = parseEmailLines(groupEmailsText);
    if (emails.length === 0) {
      setQuoteError(
        t("checkout.groupDesc", {
          others: Math.max(1, (settings?.groupMinSize ?? 4) - 1),
          pct: settings?.groupDiscountPercent ?? 20,
        })
      );
      return;
    }
    setAppliedPromoCode(null);
    const q = await fetchQuote({ nextGroupEmails: emails, nextPromo: null });
    if (q) {
      setValidatedGroupEmails(emails);
    }
  }

  function handleToggleGroup(checked: boolean) {
    setGroupEnabledUI(checked);
    setQuoteError(null);
    if (!checked) {
      setValidatedGroupEmails(null);
      setQuote(null);
    } else {
      setAppliedPromoCode(null);
      setPromoInput("");
    }
  }

  async function copyValue(key: string, value: string) {
    let copied = false;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(value);
        copied = true;
      } catch {
        // Fallback below for mobile in-app browsers (Instagram/Facebook/TikTok)
      }
    }
    if (!copied && typeof document !== "undefined") {
      try {
        const textarea = document.createElement("textarea");
        textarea.value = value;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        textarea.style.pointerEvents = "none";
        textarea.style.top = "0";
        textarea.style.left = "0";
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        textarea.setSelectionRange(0, value.length);
        copied = document.execCommand("copy");
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }
    if (copied) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    }
  }

  async function handleReceiptChange(file: File | null) {
    setSubmitError(null);
    if (!file) {
      setReceiptName(null);
      setReceiptBase64(null);
      setReceiptSizeBytes(null);
      return;
    }
    if (!RECEIPT_TYPES.includes(file.type)) {
      setSubmitError(t("wal.receiptBadType"));
      return;
    }
    setReceiptCompressing(true);
    try {
      let result: { dataUrl: string; bytes: number };
      try {
        result = await compressReceiptImage(file);
      } catch {
        if (file.size > RECEIPT_MAX_BYTES) {
          setSubmitError(t("wal.receiptTooBig"));
          return;
        }
        const rawDataUrl = await readAsDataUrl(file);
        result = { dataUrl: rawDataUrl, bytes: file.size };
      }
      if (result.bytes > RECEIPT_MAX_BYTES) {
        setSubmitError(t("wal.receiptTooBig"));
        return;
      }
      setReceiptName(file.name);
      setReceiptBase64(result.dataUrl);
      setReceiptSizeBytes(result.bytes);
    } finally {
      setReceiptCompressing(false);
    }
  }

  function proceedToStep2() {
    setSubmitError(null);
    if (needsFacultySelection && !effectiveFacultySlug) {
      setQuoteError(facultyHintText);
      return;
    }
    if (groupEnabledUI && !validatedGroupEmails) {
      setQuoteError(
        t("checkout.groupDesc", {
          others: Math.max(1, (settings?.groupMinSize ?? 4) - 1),
          pct: settings?.groupDiscountPercent ?? 20,
        })
      );
      return;
    }
    setStep(2);
  }

  async function submitOrder(
    method: "baridimob" | "ccp" | "edahabia_cib" | "slickpay" | "activation_code" | "promo_100"
  ) {
    if (method === "promo_100" && needsFacultySelection && !effectiveFacultySlug) {
      setQuoteError(facultyHintText);
      return;
    }
    setSubmitBusy(true);
    setSubmitError(null);
    try {
      const payload: Record<string, unknown> = {
        duration,
        paymentMethod: method,
      };
      if (effectiveFacultySlug) payload.facultySlug = effectiveFacultySlug;
      if (appliedPromoCode) payload.promoCode = appliedPromoCode;
      if (validatedGroupEmails && validatedGroupEmails.length > 0) {
        payload.groupMemberEmails = validatedGroupEmails;
      }
      if ((method === "baridimob" || method === "ccp") && receiptBase64) {
        payload.receiptBase64 = receiptBase64;
      }
      if (method === "activation_code") {
        if (!activationCode.trim()) {
          setSubmitError(t("wal.codeLabel"));
          setSubmitBusy(false);
          return;
        }
        payload.activationCode = activationCode.trim();
      }

      const res = await apiFetch<{
        order: PackOrderSummary;
        checkoutUrl?: string | null;
        paymentUrl?: string | null;
      }>(
        `/packs/${encodeURIComponent(effectivePackSlug)}/orders`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        }
      );

      const redirectUrl = res.checkoutUrl ?? res.paymentUrl ?? null;
      if ((method === "edahabia_cib" || method === "slickpay") && redirectUrl) {
        window.location.assign(redirectUrl);
        return;
      }

      if (res.order.status === "approved") {
        invalidatePostApprovalCaches();
      }
      trackPurchase({
        transactionId: res.order.orderRef,
        packId: res.order.packSlug,
        packName: packTitle,
        value: res.order.finalPriceDzd,
        currency: "DZD",
        paymentMethod: method,
      });
      setConfirmedOrder(res.order);
      setStep(3);
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.message : t("auth.genericError"));
    } finally {
      setSubmitBusy(false);
    }
  }

  const pricing = pack?.pricing;
  const selectedDurPricing = pricing?.durations[duration];
  const displayOriginalDzd = quote?.originalPriceDzd ?? selectedDurPricing?.originalDzd ?? 0;
  const displayFinalDzd = quote?.finalPriceDzd ?? selectedDurPricing?.finalDzd ?? 0;
  const displayDiscountDzd = quote?.discountDzd ?? Math.max(0, displayOriginalDzd - displayFinalDzd);

  const selectedFacultyShortName = effectiveFacultySlug
    ? faculties.find((f) => f.slug === effectiveFacultySlug)?.shortName ?? null
    : null;

  const packTitle = !pack
    ? packSlug
    : pack.kind === "residanat"
      ? selectedFacultyShortName || pack.shortFacultyName || pack.facultyName
        ? t("packs.residanatFaculty", {
            faculty: selectedFacultyShortName ?? pack.shortFacultyName ?? pack.facultyName ?? "",
          })
        : t("packs.residanatNational")
      : pack.kind === "annales"
        ? selectedFacultyShortName || pack.shortFacultyName || pack.facultyName
          ? t("packs.annalesFaculty", {
              faculty: selectedFacultyShortName ?? pack.shortFacultyName ?? pack.facultyName ?? "",
            })
          : t("packs.annalesNational")
        : (() => {
            const baseExternat =
              pack.yearNumber && EXTERNAT_TITLE_KEYS[pack.yearNumber]
                ? t(EXTERNAT_TITLE_KEYS[pack.yearNumber])
                : pack.yearLabel;
            return effectiveFacultySlug
              ? `${baseExternat} · ${selectedFacultyShortName ?? effectiveFacultySlug}`
              : baseExternat;
          })();

  const detailHref =
    pack?.kind === "externat" && effectiveFacultySlug
      ? `/qcm/packs/${encodeURIComponent(packSlug)}?faculty=${encodeURIComponent(effectiveFacultySlug)}`
      : `/qcm/packs/${encodeURIComponent(effectivePackSlug)}`;

  const directStudyHref = `/qcm?pack=${encodeURIComponent(
    packSlug === "annales-national" && effectiveFacultySlug
      ? `annales-${effectiveFacultySlug}`
      : effectivePackSlug
  )}${pack?.kind === "externat" && effectiveFacultySlug ? `&faculty=${encodeURIComponent(effectiveFacultySlug)}` : ""}`;

  const ownedPackAccesses = useMemo(() => {
    const prem = entitlementsRes.data?.premium;
    if (!prem) return [];
    if (prem.packAccesses && prem.packAccesses.length > 0) return prem.packAccesses;
    return prem.packAccess ? [prem.packAccess] : [];
  }, [entitlementsRes.data?.premium]);

  const alreadyOwnsSelectedPack = useMemo(() => {
    if (!pack || ownedPackAccesses.length === 0) return false;
    if (pack.kind === "externat") {
      if (!effectiveFacultySlug) return false;
      return ownedPackAccesses.some(
        (pa) =>
          pa.kind === "externat" &&
          pa.yearNumber === pack.yearNumber &&
          pa.facultySlug === effectiveFacultySlug
      );
    }
    if (entitlementsRes.data?.premium?.allResidanatFaculties) return true;
    const targetFacSlug = effectiveFacultySlug ?? pack.facultySlug;
    if (!targetFacSlug) return false;
    return ownedPackAccesses.some(
      (pa) => pa.kind === "residanat" && pa.facultySlug === targetFacSlug
    );
  }, [pack, ownedPackAccesses, effectiveFacultySlug, entitlementsRes.data?.premium?.allResidanatFaculties]);

  const isSelectedFacultyFree = Boolean(
    quote?.isFree || (quote && quote.finalPriceDzd === 0 && !appliedPromoCode)
  );
  const isPromo100Free = Boolean(
    quote && quote.finalPriceDzd === 0 && !quote.isFree && appliedPromoCode
  );
  const receiptRequired = Boolean(paymentMethods?.receiptUpload);

  const matchingPendingOrder = useMemo(() => {
    const orders = myOrdersRes.data?.orders ?? [];
    return (
      orders.find((o) => {
        if (o.status !== "pending") return false;
        // Only show the pending-admin-validation warning for manual transfer orders.
        if (o.paymentMethod !== "baridimob" && o.paymentMethod !== "ccp") return false;
        const slugMatches = o.packSlug === effectivePackSlug || o.packSlug === packSlug;
        if (!slugMatches) return false;
        if (effectiveFacultySlug && o.facultySlug && o.facultySlug !== effectiveFacultySlug) {
          return false;
        }
        return true;
      }) ?? null
    );
  }, [myOrdersRes.data?.orders, effectivePackSlug, packSlug, effectiveFacultySlug]);

  const isFocusedReturnView = Boolean(
    returnOrderId && step !== 3 && returnCheck.state !== "idle"
  );

  function formatConfirmedPackTitle(order: PackOrderSummary): string {
    if (order.packSlug.startsWith("residanat-")) {
      return order.facultyName
        ? t("packs.residanatFaculty", { faculty: order.facultyName })
        : packTitle;
    }
    if (order.packSlug.startsWith("externat-y")) {
      const yrNum = Number(order.packSlug.replace("externat-y", ""));
      const base =
        Number.isFinite(yrNum) && EXTERNAT_TITLE_KEYS[yrNum]
          ? t(EXTERNAT_TITLE_KEYS[yrNum])
          : order.yearLabel || packTitle;
      return order.facultyName ? `${base} · ${order.facultyName}` : base;
    }
    if (order.facultyName && order.yearLabel) {
      return `${order.yearLabel} · ${order.facultyName}`;
    }
    return order.facultyName ? `${packTitle} · ${order.facultyName}` : packTitle;
  }

  function formatConfirmedPaymentMethod(order: PackOrderSummary): string {
    if (
      order.finalPriceDzd === 0 ||
      order.paymentMethod === "promo_100" ||
      order.discountReason === "free"
    ) {
      return t("sub.paymentFreeOffer");
    }
    if (order.paymentMethod === "slickpay" || order.paymentMethod === "edahabia_cib") {
      return t("checkout.methodCard");
    }
    if (order.paymentMethod === "baridimob") return "BaridiMob";
    if (order.paymentMethod === "ccp") return "CCP";
    if (order.paymentMethod === "activation_code") return t("sub.paymentActivationCode");
    return order.paymentMethod;
  }

  const confirmedStudyHref = useMemo(() => {
    if (!confirmedOrder) return directStudyHref;
    const slug = confirmedOrder.packSlug || effectivePackSlug;
    const fac = confirmedOrder.facultySlug ?? effectiveFacultySlug;
    if (slug.startsWith("externat-") && fac) {
      return `/qcm/packs/${encodeURIComponent(slug)}?faculty=${encodeURIComponent(fac)}`;
    }
    return `/qcm/packs/${encodeURIComponent(slug)}`;
  }, [confirmedOrder, directStudyHref, effectivePackSlug, effectiveFacultySlug]);

  if (isGloballyFreePack && step !== 3) {
    return (
      <PageShell
        user={user}
        isHydrated={isHydrated}
        onLogout={handleLogout}
        width="content"
        back={{ href: detailHref || "/offres", label: t("auth.back") }}
        title={packTitle}
        loadingLabel={t("common.loading")}
      >
        <Card className="mt-section-gap flex flex-col gap-4 border-success/45 bg-success/[0.08]">
          <span className="w-fit rounded-pill border border-success/40 bg-success/15 px-3 py-1 text-caption font-bold text-success">
            {t("freeMode.badge")}
          </span>
          <h2 className="font-display text-h2 font-bold text-text-primary">
            {t("checkout.packFreeNoticeTitle")}
          </h2>
          <p className="text-body text-text-secondary">{t("checkout.packFreeNoticeDesc")}</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <ButtonLink href={directStudyHref} variant="primary" className="w-full sm:w-auto">
              {t("checkout.activateFreeZeroDzd")}
            </ButtonLink>
            <ButtonLink href="/offres" variant="outline" className="w-full sm:w-auto">
              {t("offers.tabCatalog")}
            </ButtonLink>
          </div>
        </Card>
      </PageShell>
    );
  }

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      back={{ href: detailHref || "/offres", label: t("auth.back") }}
      title={t("checkout.title")}
      description={packTitle}
      loadingLabel={t("common.loading")}
    >
      {/* 3-Step Stepper Header */}
      <nav aria-label="Checkout steps" className="mt-section-gap" data-checkout-stepper>
        <ol className="grid grid-cols-3 gap-1 rounded-card border border-border bg-surface-1 p-1.5 sm:gap-2 sm:p-2">
          {([1, 2, 3] as const).map((s) => {
            const active = step === s;
            const done = step > s;
            const label =
              s === 1 ? t("checkout.step1") : s === 2 ? t("checkout.step2") : t("checkout.step3");
            return (
              <li
                key={s}
                data-step-indicator={s}
                aria-current={active ? "step" : undefined}
                className={cx(
                  "flex min-h-touch-target items-center justify-center rounded-pill px-1.5 text-center text-caption font-semibold leading-tight transition sm:px-3 sm:text-meta",
                  active
                    ? "bg-accent-primary text-on-accent shadow-sm"
                    : done
                      ? "bg-success/15 text-success"
                      : "text-text-tertiary"
                )}
              >
                {label}
              </li>
            );
          })}
        </ol>
      </nav>

      {matchingPendingOrder && step !== 3 && returnCheck.state === "idle" ? (
        <div role="status" className="mt-section-gap">
          <Card
            data-checkout-pending-order-banner
            className="flex flex-col gap-3 border-warning/60 bg-warning/10 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center rounded-pill border border-warning/50 bg-warning/20 px-2.5 py-0.5 text-caption font-bold text-warning">
                  {t("sub.statusPending")}
                </span>
                <code className="rounded bg-surface-1 px-2 py-0.5 font-mono text-caption font-bold text-text-primary">
                  {matchingPendingOrder.orderRef}
                </code>
              </div>
              <p className="mt-1.5 font-display text-body font-bold text-text-primary">
                {t("checkout.pendingOrderBannerTitle")}
              </p>
              <p className="mt-0.5 text-meta text-text-secondary">
                {t("checkout.pendingOrderBannerDesc", {
                  ref: matchingPendingOrder.orderRef,
                  pack: matchingPendingOrder.facultyName
                    ? `${matchingPendingOrder.packSlug} · ${matchingPendingOrder.facultyName}`
                    : matchingPendingOrder.packSlug,
                })}
              </p>
            </div>
            <ButtonLink
              href="/offres?tab=mine#offers-my-orders"
              size="sm"
              variant="outline"
              className="w-full shrink-0 sm:w-auto"
            >
              {t("checkout.pendingOrderBannerCta")} →
            </ButtonLink>
          </Card>
        </div>
      ) : null}

      {returnCheck.state === "checking" ? (
        <div role="status" className="mx-auto mt-section-gap max-w-lg" data-online-return-checking>
          <Card className="flex flex-col items-center gap-3 py-8 text-center">
            <span
              aria-hidden
              className="inline-flex h-12 w-12 items-center justify-center rounded-full border-2 border-accent-primary/30 border-t-accent-primary animate-spin"
            />
            <h2 className="font-display text-h3 font-bold text-text-primary">
              {t("checkout.onlineChecking")}
            </h2>
            <p className="text-meta text-text-secondary">
              {t("checkout.onlineCheckingHint")}
            </p>
          </Card>
        </div>
      ) : null}
      {returnCheck.state === "pending" ? (
        <div role="status" className="mx-auto mt-section-gap max-w-lg">
          <Card className="border-warning/60 bg-warning/10" data-online-return-pending>
            <h2 className="font-display text-h3 font-bold text-text-primary">
              {t("checkout.slickPayPendingTitle")}
            </h2>
            <p className="mt-1 text-meta text-text-secondary">
              {t("checkout.slickPayPendingDesc")}
            </p>
            <p className="mt-2 font-mono text-caption text-text-secondary">
              {t("checkout.orderRefLabel")} : {returnCheck.order.orderRef}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={retryReturnCheck}>
                {t("checkout.retryCheck")}
              </Button>
              {showSlickPayTab ? (
                <Button type="button" size="sm" variant="outline" onClick={() => retryAfterFailedOnline("slickpay")}>
                  {t("checkout.retryOnline")}
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="outline" onClick={() => retryAfterFailedOnline("transfer")}>
                {t("checkout.switchToTransfer")}
              </Button>
            </div>
          </Card>
        </div>
      ) : null}
      {returnCheck.state === "failed" ? (
        <div role="alert" className="mx-auto mt-section-gap max-w-lg">
          <Card className="border-danger/50 bg-danger/10" data-online-return-failed>
            <h2 className="font-display text-h3 font-bold text-text-primary">{t("checkout.onlineFailedTitle")}</h2>
            <p className="mt-1 text-meta text-text-secondary">{t("checkout.onlineFailedDesc")}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {returnProvider === "slickpay" && showSlickPayTab ? (
                <Button type="button" size="sm" onClick={() => retryAfterFailedOnline("slickpay")}>
                  {t("checkout.retryOnline")}
                </Button>
              ) : showOnlineTab ? (
                <Button type="button" size="sm" onClick={() => retryAfterFailedOnline("online")}>
                  {t("checkout.retryOnline")}
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="outline" onClick={() => retryAfterFailedOnline("transfer")}>
                {t("checkout.switchToTransfer")}
              </Button>
            </div>
          </Card>
        </div>
      ) : null}
      {returnCheck.state === "error" ? (
        <div role="alert" className="mx-auto mt-section-gap max-w-lg">
          <Card className="border-danger/50 bg-danger/10" data-online-return-error>
            <h2 className="font-display text-h3 font-bold text-text-primary">{t("checkout.onlineCheckErrorTitle")}</h2>
            <p className="mt-1 text-meta text-text-secondary">{returnCheck.message ?? t("auth.genericError")}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={retryReturnCheck}>
                {t("checkout.retryCheck")}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => retryAfterFailedOnline("transfer")}>
                {t("checkout.switchToTransfer")}
              </Button>
            </div>
          </Card>
        </div>
      ) : null}

      {!isFocusedReturnView && packRes.isLoading && !pack ? (
        <LoadingSkeleton className="mt-section-gap h-64 w-full rounded-card" />
      ) : null}
      {!isFocusedReturnView && packRes.error ? (
        <ErrorState message={packRes.error} onRetry={packRes.refetch} className="mt-section-gap" />
      ) : null}

      {/* STEP 1: DÉTAILS */}
      {!isFocusedReturnView && pack && step === 1 ? (
        <div className="mt-section-gap flex flex-col gap-section-gap overflow-x-clip pb-24" data-checkout-step="1">
          {/* Pack Summary Card */}
          <Card className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-h3 font-bold text-text-primary">{packTitle}</h2>
                <p className="mt-1 text-meta text-text-secondary">
                  {pack.totalQuestions.toLocaleString()} QCM · {pack.modules.length}{" "}
                  {pack.kind === "residanat" ? "spécialités" : "modules"}
                </p>
              </div>
              <Link href={detailHref} className="text-meta font-semibold text-accent-primary hover:underline">
                {t("packs.viewDetails")} →
              </Link>
            </div>

            {needsFacultySelection ? (
              <div className="border-t border-border pt-3">
                <Select
                  id="checkout-faculty"
                  label={t("checkout.selectFaculty")}
                  value={selectedFacultySlug}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSelectedFacultySlug(next);
                    if (!next) setQuote(null);
                  }}
                >
                  <option value="">—</option>
                  {faculties.map((f) => (
                    <option key={f.slug} value={f.slug}>
                      {f.name}
                    </option>
                  ))}
                </Select>
                <p className="mt-1 text-caption text-text-tertiary">{facultyHintText}</p>
              </div>
            ) : null}

            {alreadyOwnsSelectedPack && !isSelectedFacultyFree ? (
              <div
                role="status"
                className="rounded-input border border-accent-primary/40 bg-surface-2 px-3.5 py-2.5 text-meta font-medium text-text-primary"
              >
                {t("checkout.alreadyOwnedBanner")}
              </div>
            ) : null}
          </Card>

          {isSelectedFacultyFree ? (
            <Card className="flex flex-col gap-4 border-success/45 bg-success/[0.08]" data-checkout-faculty-free>
              <span className="w-fit rounded-pill border border-success/40 bg-success/15 px-3 py-1 text-caption font-bold text-success">
                {t("freeMode.badge")}
              </span>
              <h2 className="font-display text-h3 font-bold text-text-primary">
                {t("checkout.packFreeForFacultyTitle")}
              </h2>
              <p className="text-body text-text-secondary">{t("checkout.packFreeNoticeDesc")}</p>
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <ButtonLink href={directStudyHref} variant="primary" className="w-full sm:w-auto">
                  {t("checkout.activateFreeZeroDzd")}
                </ButtonLink>
              </div>
            </Card>
          ) : null}

          {/* Duration Selector Cards (1 an / 3 mois / 1 mois) */}
          {pricing && !isSelectedFacultyFree ? (
            <section aria-labelledby="duration-heading">
              <h2 id="duration-heading" className="font-display text-h3 font-bold text-text-primary">
                {t("checkout.chooseDuration")}
              </h2>
              <div className="mt-4 grid grid-cols-1 gap-card-gap sm:grid-cols-3">
                {(["1y", "3m", "1m"] as const).map((dur) => {
                  const info = pricing.durations[dur];
                  const selected = duration === dur;
                  const isBest = dur === "1y";
                  const durLabel =
                    dur === "1y"
                      ? t("checkout.dur1y")
                      : dur === "3m"
                        ? t("checkout.dur3m")
                        : t("checkout.dur1m");

                  return (
                    <button
                      key={dur}
                      type="button"
                      data-duration-card={dur}
                      aria-pressed={selected}
                      onClick={() => handleSelectDuration(dur)}
                      className={cx(
                        "relative flex flex-col items-start gap-1.5 rounded-card-lg border p-card-padding text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                        selected
                          ? "border-accent-primary bg-accent-primary/10 ring-2 ring-accent-primary/30"
                          : "border-border bg-surface-1 hover:border-border-strong hover:bg-surface-2"
                      )}
                    >
                      {isBest ? (
                        <span className="rounded-pill bg-accent-primary px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-on-accent">
                          {t("checkout.bestValue")}
                        </span>
                      ) : null}
                      <span className="font-display text-h3 font-bold text-text-primary">{durLabel}</span>
                      <span className="font-display text-h2 font-bold text-accent-primary tabular-nums">
                        {fmtDzd(info.originalDzd, lang)}
                      </span>
                      {dur !== "1m" ? (
                        <span className="text-meta font-medium text-text-secondary tabular-nums">
                          {t("checkout.perMonthDzd", {
                            price: new Intl.NumberFormat(localeFor(lang)).format(info.perMonthDzd),
                          })}
                        </span>
                      ) : null}
                      <span className="mt-1 text-caption text-text-tertiary">
                        {t("checkout.validUntil", { date: fmtDate(info.endDate, lang) })}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}

          {!isSelectedFacultyFree ? (
            <>
              {/* Promo or Referral Code Box */}
              <Card className="flex flex-col gap-3">
            <h3 className="font-display text-body font-semibold text-text-primary">
              {t("checkout.promoTitle")}
            </h3>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1">
                <Input
                  id="checkout-promo-input"
                  label=""
                  placeholder={t("checkout.promoPh")}
                  value={promoInput}
                  onChange={(e) => setPromoInput(e.target.value)}
                  disabled={quoteBusy || groupEnabledUI}
                />
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  data-promo-apply-btn
                  disabled={quoteBusy || !promoInput.trim() || groupEnabledUI}
                  onClick={() => void handleApplyPromo()}
                >
                  {quoteBusy ? t("checkout.promoApplying") : t("checkout.promoApply")}
                </Button>
                {appliedPromoCode ? (
                  <Button type="button" variant="outline" onClick={handleClearPromo}>
                    {t("checkout.promoClear")}
                  </Button>
                ) : null}
              </div>
            </div>
          </Card>

          {/* Group Offer Toggle (4+ students) */}
          {settings?.groupEnabled !== false ? (
            <Card className="flex flex-col gap-3">
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <div>
                  <span className="font-display text-body font-semibold text-text-primary">
                    {t("checkout.groupTitle", {
                      min: settings?.groupMinSize ?? 4,
                      pct: settings?.groupDiscountPercent ?? 20,
                    })}
                  </span>
                  <p className="mt-0.5 text-meta text-text-secondary">
                    {t("checkout.groupDesc", {
                      others: Math.max(1, (settings?.groupMinSize ?? 4) - 1),
                      pct: settings?.groupDiscountPercent ?? 20,
                    })}
                  </p>
                </div>
                <input
                  type="checkbox"
                  data-group-toggle
                  checked={groupEnabledUI}
                  onChange={(e) => handleToggleGroup(e.target.checked)}
                  className="size-5 shrink-0 accent-accent-primary"
                />
              </label>

              {groupEnabledUI ? (
                <div className="flex flex-col gap-3 border-t border-border pt-3">
                  <label htmlFor="group-emails-textarea" className="text-meta font-medium text-text-secondary">
                    {t("checkout.groupEmailsLabel")}
                  </label>
                  <textarea
                    id="group-emails-textarea"
                    data-group-emails-input
                    rows={4}
                    placeholder={t("checkout.groupEmailsPh")}
                    value={groupEmailsText}
                    onChange={(e) => {
                      setGroupEmailsText(e.target.value);
                      setValidatedGroupEmails(null);
                    }}
                    className="w-full rounded-input border border-border bg-surface-1 px-3 py-2 text-body text-text-primary focus:border-accent-primary focus:outline-none"
                  />
                  <div>
                    <Button
                      type="button"
                      data-group-validate-btn
                      variant="outline"
                      disabled={quoteBusy}
                      onClick={() => void handleValidateGroup()}
                    >
                      {quoteBusy ? t("checkout.promoApplying") : t("checkout.groupValidate")}
                    </Button>
                  </div>
                  {quote?.group ? (
                    <div
                      data-group-quote-summary
                      className="rounded-control border border-success/40 bg-success/10 p-3 text-meta"
                    >
                      <p className="font-semibold text-success">
                        {t("checkout.groupTotal", {
                          count: quote.group.memberCount,
                          total: new Intl.NumberFormat(localeFor(lang)).format(quote.group.totalFinalDzd),
                        })}
                      </p>
                      <p className="text-text-secondary">
                        {t("checkout.groupPerStudent", {
                          price: new Intl.NumberFormat(localeFor(lang)).format(quote.group.perStudentDzd),
                        })}
                      </p>
                      <ul className="mt-2 flex flex-wrap gap-1.5">
                        {quote.group.members.map((m) => (
                          <li
                            key={m.userId}
                            className="rounded-pill border border-border bg-surface-1 px-2.5 py-0.5 text-caption text-text-primary"
                          >
                            {m.fullName ? `${m.fullName} (${m.email})` : m.email}
                            {m.isLeader ? " ★" : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </Card>
          ) : null}

          {quoteError ? (
            <div
              role="alert"
              data-quote-error
              className="rounded-control border border-danger bg-danger/10 px-4 py-3 text-meta font-medium text-danger"
            >
              {quoteError}
            </div>
          ) : null}

          {quote?.stackingNotice ? (
            <p className="text-caption text-text-secondary">{quote.stackingNotice}</p>
          ) : null}

          {/* Final Price Summary & Primary CTA */}
          <Card className="flex flex-col gap-4 border-accent-primary/40 bg-surface-1" data-checkout-summary>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                {quote?.appliedLabel ? (
                  <span
                    data-applied-discount-badge
                    className="inline-block rounded-pill bg-success/15 px-2.5 py-0.5 text-caption font-semibold text-success"
                  >
                    {quote.appliedLabel}
                  </span>
                ) : null}
                <div className="mt-1 flex flex-wrap items-baseline gap-2.5">
                  {displayDiscountDzd > 0 ? (
                    <span
                      data-crossed-price
                      className="text-body text-text-tertiary line-through tabular-nums"
                    >
                      {fmtDzd(displayOriginalDzd, lang)}
                    </span>
                  ) : null}
                  <span
                    data-final-price
                    className="font-display text-h1 font-bold text-text-primary tabular-nums"
                  >
                    {fmtDzd(displayFinalDzd, lang)}
                  </span>
                </div>
              </div>
              {isPromo100Free ? (
                <Button
                  type="button"
                  size="lg"
                  data-promo100-activate-btn
                  onClick={() => void submitOrder("promo_100")}
                  disabled={quoteBusy || submitBusy}
                  className="w-full sm:w-auto"
                >
                  {submitBusy ? t("common.loading") : t("checkout.activateWithPromo100")}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="lg"
                  data-proceed-step2-btn
                  onClick={proceedToStep2}
                  disabled={quoteBusy}
                  className="w-full sm:w-auto"
                >
                  {t("checkout.ctaBuy")}
                </Button>
              )}
            </div>
            {submitError && isPromo100Free ? (
              <div
                role="alert"
                className="rounded-control border border-danger bg-danger/10 px-4 py-3 text-meta font-medium text-danger"
              >
                {submitError}
              </div>
            ) : null}
          </Card>
            </>
          ) : null}
        </div>
      ) : null}

      {/* STEP 2: PAIEMENT */}
      {!isFocusedReturnView && pack && step === 2 && (isSelectedFacultyFree || (displayFinalDzd === 0 && !isPromo100Free)) ? (
        <Card className="mt-section-gap flex flex-col gap-4 border-success/45 bg-success/[0.08]" data-checkout-step="2">
          <span className="w-fit rounded-pill border border-success/40 bg-success/15 px-3 py-1 text-caption font-bold text-success">
            {t("freeMode.badge")}
          </span>
          <h2 className="font-display text-h3 font-bold text-text-primary">
            {t("checkout.packFreeNoticeTitle")}
          </h2>
          <p className="text-body text-text-secondary">{t("checkout.packFreeNoticeDesc")}</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <ButtonLink href={directStudyHref} variant="primary" className="w-full sm:w-auto">
              {t("checkout.activateFreeZeroDzd")}
            </ButtonLink>
          </div>
        </Card>
      ) : !isFocusedReturnView && pack && step === 2 ? (
        <div className="mt-section-gap flex flex-col gap-section-gap overflow-x-clip pb-24" data-checkout-step="2">
          <Card className="border-accent-primary/40 bg-accent-primary/5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-caption font-semibold uppercase tracking-wide text-text-secondary">
                  {t("checkout.step2Amount")}
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-2.5">
                  <p className="font-display text-h1 font-bold text-text-primary tabular-nums">
                    {fmtDzd(displayFinalDzd, lang)}
                  </p>
                  {activePaymentTab === "transfer" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-copy-amount-btn
                      onClick={() => void copyValue("amount", String(displayFinalDzd))}
                    >
                      {copiedKey === "amount" ? t("wal.copied") : t("checkout.copyAmount")}
                    </Button>
                  ) : null}
                </div>
                {quote?.appliedLabel ? (
                  <p className="text-meta font-medium text-success">{quote.appliedLabel}</p>
                ) : null}
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setStep(1)}>
                {t("checkout.backToStep1")}
              </Button>
            </div>
            {activePaymentTab === "transfer" ? (
              <p className="mt-3 rounded-control border border-border bg-surface-1 px-3 py-2 text-meta text-text-secondary">
                {t("checkout.step2DelayNotice")}
              </p>
            ) : activePaymentTab === "slickpay" || activePaymentTab === "online" ? (
              <p
                data-instant-activation-notice
                className="mt-3 flex items-center gap-2 rounded-control border border-success/40 bg-success/10 px-3 py-2 text-meta font-medium text-success"
              >
                <Icon name="check" size={16} className="shrink-0" />
                <span>{t("checkout.step2InstantNotice")}</span>
              </p>
            ) : null}
          </Card>

          {/* Payment Method Tabs (Slick-Pay first when configured; hides duplicate Chargily tab) */}
          <div
            role="tablist"
            className={cx(
              "grid grid-cols-1 gap-2",
              visiblePaymentTabsCount >= 4
                ? "sm:grid-cols-4"
                : visiblePaymentTabsCount === 3
                  ? "sm:grid-cols-3"
                  : "sm:grid-cols-2"
            )}
          >
            {(
              [
                ...(showSlickPayTab ? [{ id: "slickpay", label: t("checkout.tabSlickPay") }] : []),
                { id: "transfer", label: t("checkout.tabTransfer") },
                ...(showOnlineTab ? [{ id: "online", label: t("checkout.tabOnline") }] : []),
                { id: "code", label: t("checkout.tabCode") },
              ] as Array<{ id: PaymentTab; label: string }>
            ).map((tab) => {
              const active = activePaymentTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  data-payment-tab={tab.id}
                  aria-selected={active}
                  onClick={() => {
                    setPaymentTab(tab.id);
                    setSubmitError(null);
                  }}
                  className={cx(
                    "min-h-touch-target rounded-pill border px-4 text-meta font-semibold transition",
                    active
                      ? "border-accent-primary bg-accent-primary text-on-accent"
                      : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {submitError ? (
            <div role="alert" className="rounded-control border border-danger bg-danger/10 px-4 py-3 text-meta text-danger">
              {submitError}
            </div>
          ) : null}

          {/* Tab 1: BaridiMob & CCP */}
          {activePaymentTab === "transfer" ? (
            <div className="flex flex-col gap-card-gap">
              {/* Compact 3-step visual mini-guide */}
              <ol className="grid grid-cols-1 gap-2 rounded-card border border-border bg-surface-1 p-3 sm:grid-cols-3">
                {(
                  [
                    { num: "1", label: t("checkout.guideStep1") },
                    { num: "2", label: t("checkout.guideStep2") },
                    { num: "3", label: t("checkout.guideStep3") },
                  ] as const
                ).map((item) => (
                  <li key={item.num} className="flex items-center gap-2.5 text-caption font-medium text-text-primary">
                    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-pill bg-accent-primary/15 font-bold tabular-nums text-accent-soft">
                      {item.num}
                    </span>
                    <span className="min-w-0">{item.label}</span>
                  </li>
                ))}
              </ol>
              <div className="grid grid-cols-1 gap-card-gap sm:grid-cols-2">
                {/* BaridiMob Card */}
                <div
                  role="button"
                  tabIndex={channelReady.baridimob ? 0 : -1}
                  aria-disabled={!channelReady.baridimob}
                  data-channel-card="baridimob"
                  data-channel-configured={channelReady.baridimob}
                  onClick={() => {
                    if (channelReady.baridimob) setTransferChannel("baridimob");
                  }}
                  onKeyDown={(e) => {
                    if (channelReady.baridimob && (e.key === "Enter" || e.key === " ")) {
                      setTransferChannel("baridimob");
                    }
                  }}
                  className={cx(
                    "flex flex-col gap-2 rounded-card-lg border p-card-padding transition",
                    !channelReady.baridimob
                      ? "cursor-not-allowed border-border bg-surface-2/60 opacity-80"
                      : activeTransferChannel === "baridimob"
                        ? "cursor-pointer border-accent-primary bg-accent-primary/10"
                        : "cursor-pointer border-border bg-surface-1 hover:border-border-strong"
                  )}
                >
                  <p className="font-display text-body font-bold text-text-primary">
                    {t("checkout.baridimobTitle")}
                  </p>
                  {baridimobRip ? (
                    <>
                      <p className="font-mono text-meta text-text-primary">{baridimobRip}</p>
                      <p className="text-caption text-text-secondary">
                        {t("wal.beneficiary", { name: paymentMethods?.baridimob.beneficiary ?? "Hamame Education" })}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-copy-rip-btn
                        onClick={(e) => {
                          e.stopPropagation();
                          copyValue("rip", baridimobRip);
                        }}
                      >
                        {copiedKey === "rip" ? t("wal.copied") : t("wal.copy")}
                      </Button>
                    </>
                  ) : (
                    <p data-channel-not-configured="baridimob" className="text-meta text-text-secondary">
                      {t("checkout.transferNotConfigured")}
                    </p>
                  )}
                </div>

                {/* CCP Card */}
                <div
                  role="button"
                  tabIndex={channelReady.ccp ? 0 : -1}
                  aria-disabled={!channelReady.ccp}
                  data-channel-card="ccp"
                  data-channel-configured={channelReady.ccp}
                  onClick={() => {
                    if (channelReady.ccp) setTransferChannel("ccp");
                  }}
                  onKeyDown={(e) => {
                    if (channelReady.ccp && (e.key === "Enter" || e.key === " ")) setTransferChannel("ccp");
                  }}
                  className={cx(
                    "flex flex-col gap-2 rounded-card-lg border p-card-padding transition",
                    !channelReady.ccp
                      ? "cursor-not-allowed border-border bg-surface-2/60 opacity-80"
                      : activeTransferChannel === "ccp"
                        ? "cursor-pointer border-accent-primary bg-accent-primary/10"
                        : "cursor-pointer border-border bg-surface-1 hover:border-border-strong"
                  )}
                >
                  <p className="font-display text-body font-bold text-text-primary">
                    {t("checkout.ccpTitle")}
                  </p>
                  {ccpAccount ? (
                    <>
                      <p className="font-mono text-meta text-text-primary">
                        {ccpAccount}
                        {ccpKey ? (
                          <>
                            {" "}· {t("wal.ccpKey", { key: ccpKey })}
                          </>
                        ) : null}
                      </p>
                      <p className="text-caption text-text-secondary">
                        {t("wal.beneficiary", { name: paymentMethods?.ccp.beneficiary ?? "Hamame Education" })}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-copy-ccp-btn
                        onClick={(e) => {
                          e.stopPropagation();
                          copyValue("ccp", ccpKey ? `${ccpAccount} ${ccpKey}` : ccpAccount);
                        }}
                      >
                        {copiedKey === "ccp" ? t("wal.copied") : t("wal.copy")}
                      </Button>
                    </>
                  ) : (
                    <p data-channel-not-configured="ccp" className="text-meta text-text-secondary">
                      {t("checkout.transferNotConfigured")}
                    </p>
                  )}
                </div>
              </div>

              {!activeTransferChannel ? (
                <p
                  role="status"
                  data-no-transfer-configured
                  className="rounded-control border border-warning/50 bg-warning/10 px-4 py-3 text-meta font-medium text-text-primary"
                >
                  {t("checkout.noTransferConfigured")}
                </p>
              ) : null}

              {/* Receipt Screenshot Upload */}
              <Card className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="checkout-receipt-file" className="text-meta font-semibold text-text-primary">
                    {t("checkout.receiptUploadLabel")}
                  </label>
                  {receiptRequired ? (
                    <span className="rounded-pill border border-warning/50 bg-warning/15 px-2 py-0.5 text-caption font-semibold text-warning">
                      {t("checkout.receiptRequiredBadge")}
                    </span>
                  ) : null}
                </div>
                {paymentMethods && !paymentMethods.receiptUpload ? (
                  // Server has no receipt storage configured (POST would 503) —
                  // same gate as /wallet. The order can still be placed without a
                  // receipt and verified manually by an admin.
                  <p data-receipt-unavailable className="text-meta text-text-secondary">
                    {t("checkout.receiptUploadDisabled")}
                  </p>
                ) : (
                  <>
                    <label
                      htmlFor="checkout-receipt-file"
                      onDragOver={(e) => {
                        e.preventDefault();
                        setReceiptDragActive(true);
                      }}
                      onDragLeave={() => setReceiptDragActive(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setReceiptDragActive(false);
                        const dropped = e.dataTransfer.files?.[0] ?? null;
                        if (dropped) void handleReceiptChange(dropped);
                      }}
                      className={cx(
                        "flex min-h-[112px] cursor-pointer flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed px-4 py-5 text-center transition",
                        receiptDragActive
                          ? "border-accent-primary bg-accent-primary/10"
                          : "border-border bg-surface-2/50 hover:border-border-strong hover:bg-surface-2"
                      )}
                    >
                      <span className="flex h-10 w-10 items-center justify-center rounded-pill bg-surface-1 text-accent-soft shadow-card">
                        <Icon name="camera" size={20} />
                      </span>
                      <span className="text-meta font-semibold text-text-primary">
                        {receiptCompressing ? t("checkout.compressingReceipt") : t("checkout.dropzoneTitle")}
                      </span>
                      <span className="text-caption text-text-tertiary">
                        {t("checkout.dropzoneSub")}
                      </span>
                      <input
                        id="checkout-receipt-file"
                        data-receipt-input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        required={receiptRequired}
                        disabled={submitBusy || receiptCompressing}
                        onChange={(e) => void handleReceiptChange(e.target.files?.[0] ?? null)}
                        className="sr-only"
                      />
                    </label>
                    {receiptName && receiptBase64 ? (
                      <div
                        data-receipt-preview
                        className="flex items-center gap-3 rounded-control border border-border bg-surface-2/60 p-2.5"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={receiptBase64}
                          alt={receiptName}
                          className="h-16 w-16 shrink-0 rounded-control border border-border object-cover"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate text-caption font-medium text-success">✓ {receiptName}</p>
                            {receiptSizeBytes !== null ? (
                              <span className="shrink-0 rounded-pill border border-border bg-surface-1 px-2 py-0.5 text-[11px] font-medium tabular-nums text-text-secondary">
                                {fmtFileSize(receiptSizeBytes, lang)}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 text-caption text-text-tertiary">
                            {t("checkout.receiptPreviewReady")}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={submitBusy}
                          onClick={() => {
                            setReceiptName(null);
                            setReceiptBase64(null);
                            setReceiptSizeBytes(null);
                          }}
                        >
                          {t("checkout.removeReceipt")}
                        </Button>
                      </div>
                    ) : receiptRequired ? (
                      <p data-receipt-required-hint className="text-caption font-medium text-warning">
                        {t("checkout.receiptRequiredHint")}
                      </p>
                    ) : (
                      <p className="text-caption text-text-tertiary">{t("checkout.receiptOptionalHint")}</p>
                    )}
                  </>
                )}
                <div className="pt-2">
                  <Button
                    type="button"
                    size="lg"
                    data-confirm-transfer-btn
                    disabled={submitBusy || !activeTransferChannel || (receiptRequired && !receiptBase64)}
                    onClick={() => {
                      if (activeTransferChannel) void submitOrder(activeTransferChannel);
                    }}
                  >
                    {submitBusy ? t("wal.submitting") : t("checkout.confirmTransfer")}
                  </Button>
                </div>
              </Card>
            </div>
          ) : null}

          {/* Tab 2b: Slick-Pay (SATIM CIB / Edahabia) */}
          {activePaymentTab === "slickpay" && showSlickPayTab ? (
            <Card className="flex flex-col gap-3" data-slickpay-panel>
              <h3 className="font-display text-body font-semibold text-text-primary">
                {t("checkout.tabSlickPay")}
              </h3>
              <p className="text-meta text-text-secondary">{t("checkout.slickPayNote")}</p>
              <div>
                <Button
                  type="button"
                  size="lg"
                  data-pay-slickpay-btn
                  disabled={submitBusy}
                  onClick={() => void submitOrder("slickpay")}
                >
                  {submitBusy ? t("wal.paying") : t("checkout.paySlickPay")}
                </Button>
              </div>
            </Card>
          ) : null}

          {/* Tab 2: Edahabia / CIB (Chargily Pay) */}
          {activePaymentTab === "online" && showOnlineTab ? (
            <Card className="flex flex-col gap-3">
              <h3 className="font-display text-body font-semibold text-text-primary">
                {t("checkout.tabOnline")}
              </h3>
              {paymentMethods?.online ? (
                <>
                  <p className="text-meta text-text-secondary">{t("wal.onlineNote")}</p>
                  <div>
                    <Button
                      type="button"
                      size="lg"
                      disabled={submitBusy}
                      onClick={() => void submitOrder("edahabia_cib")}
                    >
                      {submitBusy ? t("wal.paying") : t("checkout.payOnline")}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p data-online-unavailable className="text-meta text-text-secondary">
                    {t("checkout.onlineUnavailable")}
                  </p>
                  <div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setPaymentTab("transfer")}
                    >
                      {t("checkout.switchToTransfer")}
                    </Button>
                  </div>
                </>
              )}
            </Card>
          ) : null}

          {/* Tab 3: Activation Code */}
          {activePaymentTab === "code" ? (
            <Card className="flex flex-col gap-3">
              <Input
                id="checkout-activation-code"
                label={t("wal.codeLabel")}
                placeholder="AC-XXXXXXXXXXXXXXXXXXXX"
                value={activationCode}
                onChange={(e) => setActivationCode(e.target.value)}
                disabled={submitBusy}
              />
              <div>
                <Button
                  type="button"
                  size="lg"
                  data-redeem-activation-btn
                  disabled={submitBusy || !activationCode.trim()}
                  onClick={() => void submitOrder("activation_code")}
                >
                  {submitBusy ? t("prem.buying") : t("checkout.redeemCodeCta")}
                </Button>
              </div>
            </Card>
          ) : null}
        </div>
      ) : null}

      {/* STEP 3: CONFIRMATION */}
      {step === 3 && confirmedOrder ? (
        <Card className="mt-section-gap flex flex-col gap-5 border-success/50" data-checkout-step="3">
          {confirmedOrder.status === "approved" ? (
            <div className="flex flex-col items-center gap-3 text-center pt-2" data-checkout-success-header>
              <span
                aria-hidden
                className="hamame-success-pop inline-flex h-16 w-16 items-center justify-center rounded-full border-2 border-success/40 bg-success/15 text-success"
              >
                <Icon name="check" size={32} />
              </span>
              <span
                data-order-status-badge
                className="rounded-pill bg-success/15 px-3 py-1 text-caption font-semibold text-success"
              >
                {t("checkout.confirmApprovedBadge")}
              </span>
              <h2 className="font-display text-h2 font-bold text-text-primary">
                {t("checkout.successTitle")}
              </h2>
              <p className="max-w-lg text-body text-text-secondary">
                {t("checkout.successSubtitle")}
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-h2 font-bold text-text-primary">
                {t("checkout.confirmPendingTitle")}
              </h2>
              <span
                data-order-status-badge
                className="rounded-pill bg-accent-primary/15 px-3 py-1 text-caption font-semibold text-accent-primary"
              >
                {t("checkout.confirmPendingBadge")}
              </span>
            </div>
          )}

          <dl className="grid grid-cols-1 gap-3 rounded-control border border-border bg-surface-2/60 p-4 text-meta sm:grid-cols-2">
            <div>
              <dt className="text-caption text-text-tertiary">Pack</dt>
              <dd className="font-semibold text-text-primary" data-confirmed-pack-title>
                {formatConfirmedPackTitle(confirmedOrder)}
              </dd>
            </div>
            <div>
              <dt className="text-caption text-text-tertiary">Durée</dt>
              <dd className="font-semibold text-text-primary">
                {confirmedOrder.duration === "1y"
                  ? t("checkout.dur1y")
                  : confirmedOrder.duration === "3m"
                    ? t("checkout.dur3m")
                    : t("checkout.dur1m")}
                {confirmedOrder.currentPeriodEnd ?? confirmedOrder.subscriptionEndDate ? (
                  <span className="ml-1.5 text-caption font-normal text-text-secondary">
                    ({t("checkout.accessUntilLabel", {
                      date: fmtDate(
                        (confirmedOrder.currentPeriodEnd ?? confirmedOrder.subscriptionEndDate)!,
                        lang
                      ),
                    })})
                  </span>
                ) : null}
              </dd>
            </div>
            <div>
              <dt className="text-caption text-text-tertiary">{t("checkout.paidAmountLabel")}</dt>
              <dd className="font-bold text-text-primary tabular-nums">
                {fmtDzd(confirmedOrder.finalPriceDzd, lang)}
              </dd>
            </div>
            <div>
              <dt className="text-caption text-text-tertiary">{t("checkout.paymentMethodLabel")}</dt>
              <dd className="font-semibold text-text-primary" data-confirmed-payment-method>
                {formatConfirmedPaymentMethod(confirmedOrder)}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-caption text-text-tertiary">{t("checkout.orderRefLabel")}</dt>
              <dd className="mt-0.5 flex flex-wrap items-center gap-2">
                <span className="font-mono font-bold text-text-primary" data-order-ref>
                  {confirmedOrder.orderRef}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-copy-order-ref-btn
                  onClick={() => void copyValue("orderRef", confirmedOrder.orderRef)}
                >
                  {copiedKey === "orderRef" ? t("wal.copied") : t("wal.copy")}
                </Button>
              </dd>
            </div>
          </dl>

          {confirmedOrder.groupMemberEmails && confirmedOrder.groupMemberEmails.length > 0 ? (
            <div>
              <p className="text-caption font-semibold uppercase tracking-wide text-text-secondary">
                Membres du groupe ({confirmedOrder.groupMemberEmails.length})
              </p>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {confirmedOrder.groupMemberEmails.map((m) => (
                  <li
                    key={m.userId}
                    className="rounded-pill border border-border bg-surface-2 px-2.5 py-0.5 text-caption text-text-primary"
                  >
                    {m.fullName ? `${m.fullName} (${m.email})` : m.email}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {confirmedOrder.status !== "approved" ? (
            <ol
              data-order-status-timeline
              className="grid grid-cols-1 gap-2 rounded-card border border-border bg-surface-1 p-3.5 sm:grid-cols-3"
            >
              <li className="flex items-center gap-2.5 text-caption font-semibold text-success">
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-pill border border-success/40 bg-success/15 text-success">
                  ✓
                </span>
                <span>1. {t("checkout.timelineStep1")}</span>
              </li>
              <li className="flex items-center gap-2.5 text-caption font-semibold text-accent-soft">
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-pill border border-accent-primary/40 bg-accent-primary/15 text-accent-soft">
                  2
                </span>
                <span>2. {t("checkout.timelineStep2")}</span>
              </li>
              <li className="flex items-center gap-2.5 text-caption font-medium text-text-tertiary">
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-pill border border-border bg-surface-2 text-text-tertiary">
                  3
                </span>
                <span>3. {t("checkout.timelineStep3")}</span>
              </li>
            </ol>
          ) : null}

          <div className="flex flex-col gap-2.5 pt-2 sm:flex-row sm:flex-wrap sm:items-center">
            {confirmedOrder.status === "approved" ? (
              <>
                <ButtonLink href={confirmedStudyHref} size="lg" className="w-full sm:w-auto">
                  {t("checkout.openPackStart")}
                </ButtonLink>
                <ButtonLink href="/offres?tab=mine" variant="outline" className="w-full sm:w-auto">
                  {t("checkout.viewMyPacksAndSubs")}
                </ButtonLink>
                <ButtonLink href="/dashboard" variant="ghost" className="w-full sm:w-auto">
                  {t("checkout.goToDashboardShort")}
                </ButtonLink>
              </>
            ) : (
              <>
                <ButtonLink href={detailHref}>{t("checkout.goToPack")}</ButtonLink>
                <ButtonLink href="/qcm" variant="outline">
                  {t("checkout.tryFreeAnnalesWhileWaiting")}
                </ButtonLink>
                <ButtonLink href="/offres?tab=mine" variant="outline">
                  {t("checkout.viewMyPacksAndSubs")}
                </ButtonLink>
              </>
            )}
          </div>
        </Card>
      ) : null}
    </PageShell>
  );
}
