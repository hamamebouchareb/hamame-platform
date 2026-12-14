"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { ApiError } from "@/lib/api";
import { BrandLockup, GoogleSignInButton, LanguageToggle } from "@/components";

function suspensionText(
  t: (key: "auth.suspended" | "auth.suspendedUntil", vars?: Record<string, string>) => string,
  lang: UiLanguage,
  until: string | null
): string {
  if (!until) return t("auth.suspended");
  const date = new Date(until).toLocaleDateString(localeFor(lang), { dateStyle: "medium" });
  return `${t("auth.suspended")} ${t("auth.suspendedUntil", { date })}`;
}

export default function LoginPage() {
  const router = useRouter();
  const { user, isHydrated, login } = useAuth();
  const { lang, t } = useLanguage();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [forwardingOAuth, setForwardingOAuth] = useState(false);

  // Redirect already-authenticated visitors away from /login.
  useEffect(() => {
    if (isHydrated && user && !forwardingOAuth) {
      router.replace("/dashboard");
    }
  }, [isHydrated, user, forwardingOAuth, router]);

  // Legacy/error query handoff:
  // - #google_token=<jwt> (back-compat fallback): immediately forward to /auth/callback
  //   without rendering the login form or calling router.replace("/login").
  // - ?google_error=<code>, ?suspended=1, ?reason=expired: show localized notice and
  //   strip URL params with history.replaceState (no double router navigation).
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const suspended = params.get("suspended");
    if (suspended) {
      setError(suspensionText(t, lang, params.get("until")));
      window.history.replaceState(null, "", "/login");
      return;
    }
    if (params.get("reason") === "expired" || params.get("session") === "expired") {
      setInfo(t("auth.sessionExpired"));
      window.history.replaceState(null, "", "/login");
      return;
    }
    const googleToken = hashParams.get("google_token") ?? params.get("google_token");
    if (googleToken) {
      setForwardingOAuth(true);
      router.replace(`/auth/callback#google_token=${encodeURIComponent(googleToken)}`);
      return;
    }
    const googleError = params.get("google_error");
    if (googleError) {
      window.history.replaceState(null, "", "/login");
      if (googleError === "account_suspended") {
        setError(t("auth.suspended"));
      } else if (googleError === "unverified_email") {
        setError(t("auth.errUnverifiedEmail"));
      } else {
        setError(t("auth.googleFailed"));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      await login({ email, password });
      router.push("/dashboard");
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "ACCOUNT_SUSPENDED") {
          setError(suspensionText(t, lang, err.details?.suspendedUntil ?? null));
        } else if (err.code === "INVALID_CREDENTIALS") {
          setError(t("auth.errInvalidCredentials"));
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

  if (forwardingOAuth) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
        <div className="flex flex-col items-center gap-4 text-center" role="status" aria-live="polite">
          <span
            aria-hidden="true"
            className="h-9 w-9 animate-spin rounded-full border-2 border-border border-t-accent-primary"
          />
          <p className="text-body font-medium text-text-secondary">{t("auth.signingIn")}</p>
        </div>
      </main>
    );
  }

  return (
    <main className="relative flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <div className="absolute right-4 top-4">
        <LanguageToggle />
      </div>
      <div className="w-full max-w-sm">
        <BrandLockup href="/" size={40} className="mb-6 justify-center" />
        <h1 className="mb-6 text-center font-display text-h2 font-bold text-text-primary">
          {t("auth.loginTitle")}
        </h1>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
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
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-input border border-border bg-surface-2 px-4 py-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              placeholder={t("auth.emailPlaceholder")}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="password" className="text-sm font-medium text-text-secondary">
              {t("auth.password")}
            </label>
            <input
              id="password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-input border border-border bg-surface-2 px-4 py-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            />
          </div>

          <div className="text-right">
            <Link
              href="/forgot-password"
              className="text-sm font-medium text-accent-soft underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t("auth.forgotLink")}
            </Link>
          </div>

          {info && (
            <p
              role="status"
              data-testid="session-expired-banner"
              className="rounded-control border border-accent-primary/40 bg-surface-2 px-3 py-2 text-sm text-text-primary"
            >
              {info}
            </p>
          )}

          {error && (
            <p role="alert" className="rounded-control border border-danger/40 bg-surface-2 px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="mt-2 w-full min-h-touch-target rounded-control bg-accent-primary px-4 py-3 text-body font-medium text-on-accent transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
          >
            {isSubmitting ? t("auth.signingIn") : t("auth.loginCta")}
          </button>
        </form>

        <div className="mt-4">
          <GoogleSignInButton onError={setError} />
        </div>

        <p className="mt-6 text-center text-sm text-text-secondary">
          {t("auth.noAccount")}{" "}
          <Link
            href="/register"
            className="font-medium text-accent-soft underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("auth.signupLink")}
          </Link>
        </p>
      </div>
    </main>
  );
}
