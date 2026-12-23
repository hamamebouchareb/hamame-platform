"use client";

import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { ApiError, apiFetch } from "@/lib/api";

const OTP_LENGTH = 6;

export interface EmailVerificationModalProps {
  isOpen: boolean;
  email: string;
  onVerified: () => void;
  onLater?: () => void;
  onClose?: () => void;
  initialCooldownSeconds?: number;
}

export function EmailVerificationModal({
  isOpen,
  email,
  onVerified,
  onLater,
  onClose,
  initialCooldownSeconds = 0,
}: EmailVerificationModalProps) {
  const { refreshProfile } = useAuth();
  const { t } = useLanguage();

  const [currentEmail, setCurrentEmail] = useState(email);
  const [digits, setDigits] = useState<string[]>(() => Array(OTP_LENGTH).fill(""));
  const [isVerifying, setIsVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(initialCooldownSeconds);
  const [isResending, setIsResending] = useState(false);

  const [editingEmail, setEditingEmail] = useState(false);
  const [newEmail, setNewEmail] = useState(email);
  const [emailUpdateError, setEmailUpdateError] = useState<string | null>(null);
  const [emailTypoSuggestion, setEmailTypoSuggestion] = useState<string | null>(null);
  const [isUpdatingEmail, setIsUpdatingEmail] = useState(false);

  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    setCurrentEmail(email);
    setNewEmail(email);
  }, [email]);

  useEffect(() => {
    if (!isOpen) return;
    setDigits(Array(OTP_LENGTH).fill(""));
    setError(null);
    setStatusMessage(null);
    setCooldown(initialCooldownSeconds);
    setEditingEmail(false);
    setEmailUpdateError(null);
    setEmailTypoSuggestion(null);
    const focusTimer = setTimeout(() => {
      inputRefs.current[0]?.focus();
    }, 50);
    return () => clearTimeout(focusTimer);
  }, [isOpen, initialCooldownSeconds]);

  useEffect(() => {
    if (!isOpen || cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [isOpen, cooldown]);

  if (!isOpen) return null;

  async function submitCode(rawCode: string) {
    const clean = rawCode.replace(/\D+/g, "");
    if (clean.length !== OTP_LENGTH || isVerifying) return;
    setError(null);
    setStatusMessage(null);
    setIsVerifying(true);
    try {
      await apiFetch("/auth/verify-code", {
        method: "POST",
        body: JSON.stringify({ code: clean }),
      });
      await refreshProfile();
      onVerified();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "OTP_INVALID") {
          const remaining =
            typeof err.details?.remainingAttempts === "number"
              ? err.details.remainingAttempts
              : undefined;
          setError(
            remaining !== undefined
              ? t("auth.otpInvalidAttempts", { n: String(remaining) })
              : t("auth.otpInvalid")
          );
        } else if (err.code === "OTP_TOO_MANY_ATTEMPTS") {
          setError(t("auth.otpTooManyAttempts"));
          setDigits(Array(OTP_LENGTH).fill(""));
          inputRefs.current[0]?.focus();
        } else if (err.code === "OTP_EXPIRED_OR_MISSING") {
          setError(t("auth.otpExpired"));
        } else if (err.code === "RATE_LIMITED") {
          setError(t("auth.errRateLimited"));
        } else {
          setError(err.message || t("auth.genericError"));
        }
      } else {
        setError(t("auth.genericError"));
      }
    } finally {
      setIsVerifying(false);
    }
  }

  function handleDigitChange(index: number, rawValue: string) {
    const onlyDigits = rawValue.replace(/\D+/g, "");
    setError(null);

    if (onlyDigits.length === 0) {
      const next = [...digits];
      next[index] = "";
      setDigits(next);
      return;
    }

    if (onlyDigits.length > 1) {
      // Handle autofill or multi-character input into a single box
      const next = [...digits];
      for (let i = 0; i < onlyDigits.length && index + i < OTP_LENGTH; i++) {
        next[index + i] = onlyDigits[i];
      }
      setDigits(next);
      const focusIdx = Math.min(OTP_LENGTH - 1, index + onlyDigits.length);
      inputRefs.current[focusIdx]?.focus();
      const joined = next.join("");
      if (joined.length === OTP_LENGTH) {
        void submitCode(joined);
      }
      return;
    }

    const next = [...digits];
    next[index] = onlyDigits;
    setDigits(next);

    if (index < OTP_LENGTH - 1) {
      inputRefs.current[index + 1]?.focus();
    } else {
      const joined = next.join("");
      if (joined.length === OTP_LENGTH) {
        void submitCode(joined);
      }
    }
  }

  function handleKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace") {
      if (digits[index]) {
        const next = [...digits];
        next[index] = "";
        setDigits(next);
      } else if (index > 0) {
        const next = [...digits];
        next[index - 1] = "";
        setDigits(next);
        inputRefs.current[index - 1]?.focus();
      }
    } else if (event.key === "ArrowLeft" && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowRight" && index < OTP_LENGTH - 1) {
      inputRefs.current[index + 1]?.focus();
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text").replace(/\D+/g, "").slice(0, OTP_LENGTH);
    if (!pasted) return;
    event.preventDefault();
    const next = Array(OTP_LENGTH).fill("");
    for (let i = 0; i < pasted.length; i++) {
      next[i] = pasted[i];
    }
    setDigits(next);
    setError(null);
    const focusIdx = Math.min(OTP_LENGTH - 1, pasted.length - 1);
    inputRefs.current[focusIdx]?.focus();
    if (pasted.length === OTP_LENGTH) {
      void submitCode(pasted);
    }
  }

  async function handleResend() {
    if (cooldown > 0 || isResending) return;
    setError(null);
    setStatusMessage(null);
    setIsResending(true);
    try {
      const res = await apiFetch<{ cooldownSeconds?: number }>("/auth/resend-verification", {
        method: "POST",
        body: JSON.stringify({}),
      });
      setCooldown(typeof res?.cooldownSeconds === "number" ? res.cooldownSeconds : 60);
      setStatusMessage(t("auth.otpResent"));
      setDigits(Array(OTP_LENGTH).fill(""));
      inputRefs.current[0]?.focus();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "OTP_COOLDOWN") {
          const retryAfter =
            typeof err.details?.retryAfterSeconds === "number"
              ? err.details.retryAfterSeconds
              : 60;
          setCooldown(retryAfter);
          setError(t("auth.otpCooldown", { s: String(retryAfter) }));
        } else if (err.code === "OTP_DAILY_LIMIT") {
          setError(t("auth.otpDailyLimit"));
        } else if (err.code === "RATE_LIMITED") {
          setError(t("auth.errRateLimited"));
        } else {
          setError(err.message || t("auth.genericError"));
        }
      } else {
        setError(t("auth.genericError"));
      }
    } finally {
      setIsResending(false);
    }
  }

  async function handleUpdateEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setEmailUpdateError(null);
    setEmailTypoSuggestion(null);
    setIsUpdatingEmail(true);
    try {
      const res = await apiFetch<{ user?: { email?: string | null }; cooldownSeconds?: number }>(
        "/auth/update-unverified-email",
        {
          method: "POST",
          body: JSON.stringify({ email: newEmail }),
        }
      );
      const updatedEmail = res?.user?.email || newEmail.trim().toLowerCase();
      setCurrentEmail(updatedEmail);
      setNewEmail(updatedEmail);
      setEditingEmail(false);
      setDigits(Array(OTP_LENGTH).fill(""));
      setCooldown(typeof res?.cooldownSeconds === "number" ? res.cooldownSeconds : 60);
      setError(null);
      setStatusMessage(t("auth.otpEmailUpdated", { email: updatedEmail }));
      await refreshProfile();
      inputRefs.current[0]?.focus();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "EMAIL_TYPO_SUGGESTION" && typeof err.details?.suggestedEmail === "string") {
          setEmailTypoSuggestion(err.details.suggestedEmail);
        } else if (err.code === "DISPOSABLE_EMAIL_NOT_ALLOWED") {
          setEmailUpdateError(t("auth.errDisposableEmail"));
        } else if (err.code === "INVALID_EMAIL_DOMAIN") {
          setEmailUpdateError(t("auth.errInvalidEmailDomain"));
        } else if (err.code === "EMAIL_TAKEN") {
          setEmailUpdateError(t("auth.errEmailTaken"));
        } else if (err.code === "OTP_DAILY_LIMIT") {
          setEmailUpdateError(t("auth.otpDailyLimit"));
        } else if (err.code === "RATE_LIMITED") {
          setEmailUpdateError(t("auth.errRateLimited"));
        } else {
          setEmailUpdateError(err.message || t("auth.genericError"));
        }
      } else {
        setEmailUpdateError(t("auth.genericError"));
      }
    } finally {
      setIsUpdatingEmail(false);
    }
  }

  const codeComplete = digits.join("").length === OTP_LENGTH;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="email-otp-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay px-4 py-6"
    >
      <div className="w-full max-w-md rounded-card-lg border border-border bg-surface-2 p-6 shadow-card-lg">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="email-otp-title"
              className="font-display text-h3 font-bold text-text-primary"
            >
              {t("auth.otpTitle")}
            </h2>
            <p className="mt-1.5 text-sm text-text-secondary">
              {t("auth.otpSubtitle", { email: currentEmail })}
            </p>
          </div>
          {onClose && !onLater && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t("banner.dismiss")}
              className="min-h-touch-target min-w-touch-target rounded-control px-2 text-sm text-text-tertiary transition hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              ✕
            </button>
          )}
        </div>

        <div className="mt-5 flex items-center justify-center gap-2" role="group" aria-label={t("auth.otpTitle")}>
          {digits.map((digit, index) => (
            <input
              key={index}
              ref={(el) => {
                inputRefs.current[index] = el;
              }}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={index === 0 ? OTP_LENGTH : 1}
              autoComplete={index === 0 ? "one-time-code" : "off"}
              aria-label={`Digit ${index + 1}`}
              value={digit}
              disabled={isVerifying}
              onChange={(e) => handleDigitChange(index, e.target.value)}
              onKeyDown={(e) => handleKeyDown(index, e)}
              onPaste={handlePaste}
              className="h-12 w-11 rounded-input border border-border bg-surface-1 text-center font-mono text-h3 font-bold text-text-primary transition focus:border-accent-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-60 sm:h-13 sm:w-12"
            />
          ))}
        </div>

        {statusMessage && (
          <p
            role="status"
            className="mt-4 rounded-panel border border-success/40 bg-surface-1 px-3 py-2 text-center text-sm text-success"
          >
            {statusMessage}
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="mt-4 rounded-panel border border-danger/40 bg-surface-1 px-3 py-2 text-center text-sm text-danger"
          >
            {error}
          </p>
        )}

        <button
          type="button"
          disabled={!codeComplete || isVerifying}
          onClick={() => void submitCode(digits.join(""))}
          className="mt-5 w-full min-h-touch-target rounded-control bg-accent-primary px-4 py-3 text-body font-medium text-on-accent transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
        >
          {isVerifying ? t("auth.verifyingMore") : t("auth.otpSubmit")}
        </button>

        <div className="mt-4 flex flex-col items-center gap-2 text-center">
          <button
            type="button"
            disabled={cooldown > 0 || isResending}
            onClick={handleResend}
            className="text-sm font-medium text-accent-soft underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:text-text-tertiary disabled:no-underline"
          >
            {isResending
              ? t("banner.sending")
              : cooldown > 0
                ? t("auth.otpResendCountdown", { s: String(cooldown) })
                : t("auth.otpResend")}
          </button>

          <button
            type="button"
            onClick={() => {
              setEditingEmail((prev) => !prev);
              setEmailUpdateError(null);
              setEmailTypoSuggestion(null);
            }}
            className="text-caption font-medium text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
          >
            {t("auth.otpWrongEmail")}
          </button>
        </div>

        {editingEmail && (
          <form
            onSubmit={handleUpdateEmail}
            className="mt-4 rounded-panel border border-border bg-surface-1 p-3.5"
          >
            <label htmlFor="otp-new-email" className="block text-caption font-medium text-text-secondary">
              {t("auth.otpNewEmailLabel")}
            </label>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <input
                id="otp-new-email"
                type="email"
                required
                value={newEmail}
                onChange={(e) => {
                  setNewEmail(e.target.value);
                  setEmailTypoSuggestion(null);
                  setEmailUpdateError(null);
                }}
                placeholder={t("auth.emailPlaceholder")}
                className="min-w-0 flex-1 rounded-input border border-border bg-surface-2 px-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary focus:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              />
              <button
                type="submit"
                disabled={isUpdatingEmail}
                className="min-h-touch-target shrink-0 rounded-control bg-accent-primary px-4 py-2 text-sm font-medium text-on-accent transition hover:brightness-110 disabled:opacity-60"
              >
                {isUpdatingEmail ? t("auth.sending") : t("auth.otpUpdateEmailCta")}
              </button>
            </div>

            {emailTypoSuggestion && (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-input border border-warning/40 bg-surface-2 px-3 py-2 text-caption text-text-primary">
                <span>{t("auth.emailTypoPrompt", { email: emailTypoSuggestion })}</span>
                <button
                  type="button"
                  onClick={() => {
                    setNewEmail(emailTypoSuggestion);
                    setEmailTypoSuggestion(null);
                    setEmailUpdateError(null);
                  }}
                  className="shrink-0 rounded-control bg-accent-primary px-2.5 py-1 text-caption font-medium text-on-accent hover:brightness-110"
                >
                  {t("auth.emailTypoFix", { email: emailTypoSuggestion })}
                </button>
              </div>
            )}

            {emailUpdateError && (
              <p role="alert" className="mt-2 text-caption text-danger">
                {emailUpdateError}
              </p>
            )}
          </form>
        )}

        <p className="mt-4 rounded-panel border border-border bg-surface-1 px-3 py-2 text-caption text-text-tertiary">
          {t("auth.otpSpamTip")}
        </p>

        {onLater && (
          <div className="mt-4 text-center">
            <button
              type="button"
              onClick={onLater}
              className="text-caption font-medium text-text-tertiary underline-offset-2 hover:text-text-secondary hover:underline"
            >
              {t("auth.otpLater")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
