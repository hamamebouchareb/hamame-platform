"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { ApiError } from "@/lib/api";
import { trackSignUp } from "@/lib/analytics";
import { sanitizeNextPath } from "@/lib/safe-next";
import { BrandLockup, GoogleSignInButton, LanguageToggle } from "@/components";
import { EmailVerificationModal } from "@/components/auth/EmailVerificationModal";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function RegisterPage() {
  const router = useRouter();
  const { user, isHydrated, register } = useAuth();
  const { t } = useLanguage();
  const didRegisterRef = useRef(false);

  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fullName, setFullName] = useState("");
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [explicitNext, setExplicitNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fullNameFieldError, setFullNameFieldError] = useState<string | null>(null);
  const [emailFieldError, setEmailFieldError] = useState<string | null>(null);
  const [passwordFieldError, setPasswordFieldError] = useState<string | null>(null);
  const [legalFieldError, setLegalFieldError] = useState<string | null>(null);
  const [emailTypoSuggestion, setEmailTypoSuggestion] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState<string | null>(null);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const safeNext = sanitizeNextPath(params.get("next"), "");
    if (safeNext) {
      setExplicitNext(safeNext);
    }
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (isHydrated && user && !didRegisterRef.current) {
      router.replace(explicitNext ?? "/dashboard");
    }
  }, [isHydrated, user, explicitNext, router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFullNameFieldError(null);
    setEmailFieldError(null);
    setPasswordFieldError(null);
    setLegalFieldError(null);
    setEmailTypoSuggestion(null);

    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    let hasClientError = false;

    if (!trimmedName) {
      setFullNameFieldError(t("auth.errFullNameRequired"));
      hasClientError = true;
    }
    if (!trimmedEmail) {
      setEmailFieldError(t("auth.errEmailRequired"));
      hasClientError = true;
    } else if (!EMAIL_RE.test(trimmedEmail)) {
      setEmailFieldError(t("auth.errEmailInvalid"));
      hasClientError = true;
    }
    if (!password) {
      setPasswordFieldError(t("auth.errPasswordRequired"));
      hasClientError = true;
    } else if (password.length < 8) {
      setPasswordFieldError(t("auth.errPasswordMinLength"));
      hasClientError = true;
    }
    if (!acceptedLegal) {
      setLegalFieldError(t("auth.errLegalRequired"));
      hasClientError = true;
    }
    if (hasClientError) return;

    setIsSubmitting(true);
    didRegisterRef.current = true;
    try {
      const trimmedPhone = phone.trim();
      await register({
        email: trimmedEmail,
        ...(trimmedPhone ? { phone: trimmedPhone } : {}),
        password,
        fullName: trimmedName,
      });
      trackSignUp("email");
      setPendingVerifyEmail(trimmedEmail.toLowerCase());
    } catch (err) {
      didRegisterRef.current = false;
      if (err instanceof ApiError) {
        if (err.code === "EMAIL_TYPO_SUGGESTION" && typeof err.details?.suggestedEmail === "string") {
          setEmailTypoSuggestion(err.details.suggestedEmail);
        } else if (err.code === "DISPOSABLE_EMAIL_NOT_ALLOWED") {
          setEmailFieldError(t("auth.errDisposableEmail"));
        } else if (err.code === "INVALID_EMAIL_DOMAIN") {
          setEmailFieldError(t("auth.errInvalidEmailDomain"));
        } else if (err.code === "ALREADY_REGISTERED") {
          setError(t("auth.errAlreadyRegistered"));
        } else if (err.code === "RATE_LIMITED") {
          setError(t("auth.errRateLimited"));
        } else if (err.code === "VALIDATION_ERROR") {
          setError(t("auth.errValidation"));
        } else if (err.code === "NETWORK_ERROR" || err.code === "REQUEST_TIMEOUT") {
          setError(err.message);
        } else {
          setError(t("auth.genericError"));
        }
      } else {
        setError(t("auth.genericError"));
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center bg-background px-4 pb-10 pt-20">
      <div className="absolute inset-x-4 top-4 flex items-center justify-between gap-2">
        <Link
          href="/"
          className="inline-flex min-h-touch-target items-center gap-1.5 text-meta font-medium text-text-secondary transition hover:text-accent-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          <span aria-hidden>←</span> {t("auth.backToHome")}
        </Link>
        <LanguageToggle />
      </div>
      <div className="w-full max-w-sm">
        <div className="mb-6 flex justify-center">
          <BrandLockup href="/" size={40} ariaLabel={`Hamame — ${t("auth.backToHome")}`} />
        </div>
        <h1 className="mb-6 text-center font-display text-h2 font-bold text-text-primary">
          {t("auth.registerTitle")}
        </h1>

        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="fullName" className="text-sm font-medium text-text-secondary">
              {t("settings.fullName")}
            </label>
            <input
              id="fullName"
              name="fullName"
              type="text"
              required
              autoComplete="name"
              maxLength={80}
              aria-invalid={Boolean(fullNameFieldError)}
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                if (fullNameFieldError) setFullNameFieldError(null);
              }}
              className="w-full rounded-input border border-border bg-surface-2 px-4 py-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              placeholder="Mohamed Ahmed"
            />
            {fullNameFieldError ? (
              <p role="alert" className="text-caption text-danger">
                {fullNameFieldError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="email" className="text-sm font-medium text-text-secondary">
              {t("settings.email")}
            </label>
            <input
              id="email"
              name="email"
              type="email"
              required
              autoComplete="email"
              aria-invalid={Boolean(emailFieldError)}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setEmailFieldError(null);
                setEmailTypoSuggestion(null);
              }}
              className="w-full rounded-input border border-border bg-surface-2 px-4 py-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              placeholder={t("auth.emailPlaceholder")}
            />
            {emailTypoSuggestion && (
              <div
                role="status"
                className="mt-1 flex items-center justify-between gap-2 rounded-panel border border-warning/40 bg-surface-2 px-3 py-2 text-caption text-text-primary"
              >
                <span>{t("auth.emailTypoPrompt", { email: emailTypoSuggestion })}</span>
                <button
                  type="button"
                  onClick={() => {
                    setEmail(emailTypoSuggestion);
                    setEmailTypoSuggestion(null);
                    setEmailFieldError(null);
                  }}
                  className="shrink-0 rounded-control bg-accent-primary px-3 py-1 text-caption font-medium text-on-accent transition hover:brightness-110"
                >
                  {t("auth.emailTypoFix", { email: emailTypoSuggestion })}
                </button>
              </div>
            )}
            {emailFieldError && (
              <p role="alert" className="text-caption text-danger">
                {emailFieldError}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="phone" className="text-sm font-medium text-text-secondary">
              {t("auth.phoneOptionalLabel")}
            </label>
            <input
              id="phone"
              name="phone"
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full rounded-input border border-border bg-surface-2 px-4 py-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              placeholder="0555 12 34 56"
            />
            <p className="text-caption text-text-tertiary">{t("auth.phoneOptionalHint")}</p>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="password" className="text-sm font-medium text-text-secondary">
              {t("auth.password")}
            </label>
            <div className="relative">
              <input
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                required
                minLength={8}
                autoComplete="new-password"
                aria-invalid={Boolean(passwordFieldError)}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (passwordFieldError) setPasswordFieldError(null);
                }}
                className="w-full rounded-input border border-border bg-surface-2 py-3 pl-4 pr-12 text-body text-text-primary placeholder:text-text-tertiary focus:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? t("settings.hidePassword") : t("settings.showPassword")}
                aria-pressed={showPassword}
                className="absolute inset-y-0 right-1 inline-flex min-w-touch-target items-center justify-center rounded-input text-text-secondary transition hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {showPassword ? (
                  <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>
            {passwordFieldError ? (
              <p role="alert" className="text-caption text-danger">
                {passwordFieldError}
              </p>
            ) : (
              <p className="text-caption text-text-tertiary">{t("settings.minLength")}</p>
            )}
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="acceptLegal" className="flex min-h-touch-target cursor-pointer items-start gap-3 text-sm text-text-secondary">
              <input
                id="acceptLegal"
                name="acceptLegal"
                type="checkbox"
                required
                aria-invalid={Boolean(legalFieldError)}
                checked={acceptedLegal}
                onChange={(e) => {
                  setAcceptedLegal(e.target.checked);
                  if (legalFieldError) setLegalFieldError(null);
                }}
                className="mt-1 h-5 w-5 shrink-0 accent-accent-primary"
              />
              <span>
                {t("auth.acceptLegalStart")}{" "}
                <Link
                  href="/terms"
                  className="font-medium text-accent-soft underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("nav.terms")}
                </Link>{" "}
                {t("auth.acceptLegalAnd")}{" "}
                <Link
                  href="/privacy"
                  className="font-medium text-accent-soft underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("nav.privacy")}
                </Link>
              </span>
            </label>
            {legalFieldError ? (
              <p role="alert" className="text-caption text-danger">
                {legalFieldError}
              </p>
            ) : null}
          </div>

          {error && (
            <p role="alert" className="rounded-control border border-danger/40 bg-surface-2 px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={isSubmitting || !acceptedLegal}
            className="mt-2 w-full min-h-touch-target rounded-control bg-accent-primary px-4 py-3 text-body font-medium text-on-accent transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
          >
            {isSubmitting ? t("auth.creating") : t("auth.registerCta")}
          </button>
          <p className="text-center text-caption text-text-tertiary">
            {t("auth.registerNote")}
          </p>
        </form>

        <GoogleSignInButton
          wrapperClassName="mt-4"
          disabled={!acceptedLegal}
          onError={setError}
          helperText={
            !acceptedLegal ? (
              <p className="mt-1.5 text-center text-caption text-text-tertiary">
                {t("auth.googleNeedsLegal")}
              </p>
            ) : null
          }
        />

        <p className="mt-6 text-center text-sm text-text-secondary">
          {t("auth.hasAccount")}{" "}
          <Link
            href={explicitNext ? `/login?next=${encodeURIComponent(explicitNext)}` : "/login"}
            className="font-medium text-accent-soft underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("auth.loginCta")}
          </Link>
        </p>
      </div>

      <EmailVerificationModal
        isOpen={Boolean(pendingVerifyEmail)}
        email={pendingVerifyEmail ?? ""}
        initialCooldownSeconds={60}
        onVerified={() => {
          setPendingVerifyEmail(null);
          router.replace(explicitNext ?? "/bienvenue");
        }}
        onLater={() => {
          setPendingVerifyEmail(null);
          router.replace(explicitNext ?? "/bienvenue");
        }}
      />
    </main>
  );
}
