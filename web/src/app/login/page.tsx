"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { localeFor, type UiLanguage } from "@/lib/i18n";
import { ApiError } from "@/lib/api";
import { getOrCreateDeviceId, REVOKED_DEVICE_SESSION_KEY } from "@/lib/device-id";
import { sanitizeNextPath } from "@/lib/safe-next";
import { BrandLockup, GoogleSignInButton, LanguageToggle } from "@/components";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface DeviceConflictState {
  mode: "password" | "google";
  deviceLabel: string;
  lastActiveAt: string;
  hasActiveStudySession: boolean;
  switchesUsedToday: number;
  maxSwitchesPerDay: number;
  takeoverToken?: string;
}

function formatRelativeActiveTime(
  lastActiveAt: string,
  t: (
    key: "auth.deviceActiveJustNow" | "auth.deviceActiveMinutesAgo",
    vars?: Record<string, string>
  ) => string
): string {
  const ts = Date.parse(lastActiveAt);
  if (Number.isNaN(ts)) return t("auth.deviceActiveJustNow");
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (diffMin < 1) return t("auth.deviceActiveJustNow");
  return t("auth.deviceActiveMinutesAgo", { n: String(diffMin) });
}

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
  const { user, isHydrated, login, confirmGoogleTakeover } = useAuth();
  const { lang, t } = useLanguage();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [emailFieldError, setEmailFieldError] = useState<string | null>(null);
  const [passwordFieldError, setPasswordFieldError] = useState<string | null>(null);
  const [nextPath, setNextPath] = useState<string>("/dashboard");
  const [hasExplicitNext, setHasExplicitNext] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [forwardingOAuth, setForwardingOAuth] = useState(false);
  const [conflict, setConflict] = useState<DeviceConflictState | null>(null);
  const [isConfirmingTakeover, setIsConfirmingTakeover] = useState(false);

  // Redirect already-authenticated visitors away from /login.
  useEffect(() => {
    if (isHydrated && user && !forwardingOAuth) {
      router.replace(nextPath);
    }
  }, [isHydrated, user, forwardingOAuth, nextPath, router]);

  // Legacy/error query handoff:
  // - #google_token=<jwt> (back-compat fallback): immediately forward to /auth/callback
  //   without rendering the login form or calling router.replace("/login").
  // - ?google_error=<code>, ?suspended=1, ?reason=expired: show localized notice and
  //   strip URL params with history.replaceState (no double router navigation).
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const safeNext = sanitizeNextPath(params.get("next"), "");
    const cleanLoginUrl = safeNext ? `/login?next=${encodeURIComponent(safeNext)}` : "/login";
    if (safeNext) {
      setNextPath(safeNext);
      setHasExplicitNext(true);
    }
    const suspended = params.get("suspended");
    if (suspended) {
      setError(suspensionText(t, lang, params.get("until")));
      window.history.replaceState(null, "", cleanLoginUrl);
      return;
    }
    if (params.get("reason") === "session_replaced") {
      let replacedDevice: string | null = null;
      try {
        replacedDevice = window.sessionStorage.getItem(REVOKED_DEVICE_SESSION_KEY);
        window.sessionStorage.removeItem(REVOKED_DEVICE_SESSION_KEY);
      } catch {
        // Ignore sessionStorage failures.
      }
      setInfo(
        replacedDevice
          ? t("auth.sessionReplacedBy", { device: replacedDevice })
          : t("auth.sessionReplaced")
      );
      window.history.replaceState(null, "", cleanLoginUrl);
      return;
    }
    if (params.get("reason") === "expired" || params.get("session") === "expired") {
      setInfo(t("auth.sessionExpired"));
      window.history.replaceState(null, "", cleanLoginUrl);
      return;
    }
    const googleTakeover = params.get("googleTakeover");
    if (googleTakeover) {
      const device = params.get("device") || "Appareil inconnu";
      const lastActive = params.get("lastActive") || new Date().toISOString();
      const activeStudy = params.get("activeStudy") === "1";
      const switchesUsed = Number.parseInt(params.get("switchesUsed") ?? "0", 10);
      setConflict({
        mode: "google",
        deviceLabel: device,
        lastActiveAt: lastActive,
        hasActiveStudySession: activeStudy,
        switchesUsedToday: Number.isFinite(switchesUsed) && switchesUsed >= 0 ? switchesUsed : 0,
        maxSwitchesPerDay: 5,
        takeoverToken: googleTakeover,
      });
      window.history.replaceState(null, "", cleanLoginUrl);
      return;
    }
    try {
      const lingeringReplacedDevice = window.sessionStorage.getItem(REVOKED_DEVICE_SESSION_KEY);
      if (lingeringReplacedDevice) {
        window.sessionStorage.removeItem(REVOKED_DEVICE_SESSION_KEY);
        setInfo(t("auth.sessionReplacedBy", { device: lingeringReplacedDevice }));
      }
    } catch {
      // Ignore sessionStorage failures.
    }
    const googleToken = hashParams.get("google_token") ?? params.get("google_token");
    if (googleToken) {
      setForwardingOAuth(true);
      router.replace(`/auth/callback#google_token=${encodeURIComponent(googleToken)}`);
      return;
    }
    const googleError = params.get("google_error");
    if (googleError) {
      window.history.replaceState(null, "", cleanLoginUrl);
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
    setEmailFieldError(null);
    setPasswordFieldError(null);

    const trimmedEmail = email.trim();
    let hasClientError = false;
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
    }
    if (hasClientError) return;

    setIsSubmitting(true);
    try {
      await login({ email: trimmedEmail, password, deviceId: getOrCreateDeviceId() });
      router.push(nextPath);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "ACTIVE_SESSION_EXISTS") {
          setConflict({
            mode: "password",
            deviceLabel:
              typeof err.details?.deviceLabel === "string"
                ? err.details.deviceLabel
                : "Appareil inconnu",
            lastActiveAt:
              typeof err.details?.lastActiveAt === "string"
                ? err.details.lastActiveAt
                : new Date().toISOString(),
            hasActiveStudySession: Boolean(err.details?.hasActiveStudySession),
            switchesUsedToday:
              typeof err.details?.switchesUsedToday === "number"
                ? err.details.switchesUsedToday
                : 0,
            maxSwitchesPerDay:
              typeof err.details?.maxSwitchesPerDay === "number"
                ? err.details.maxSwitchesPerDay
                : 5,
          });
        } else if (err.code === "TOO_MANY_DEVICE_SWITCHES") {
          const max =
            typeof err.details?.maxSwitchesPerDay === "number"
              ? err.details.maxSwitchesPerDay
              : 5;
          setError(t("auth.errTooManyDeviceSwitches", { max: String(max) }));
        } else if (err.code === "ACCOUNT_SUSPENDED") {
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

  async function handleConfirmTakeover() {
    if (!conflict) return;
    setError(null);
    setIsConfirmingTakeover(true);
    try {
      const deviceId = getOrCreateDeviceId();
      if (conflict.mode === "google" && conflict.takeoverToken) {
        await confirmGoogleTakeover({
          takeoverToken: conflict.takeoverToken,
          deviceId,
        });
      } else {
        await login({
          email,
          password,
          forceTakeover: true,
          deviceId,
        });
      }
      setConflict(null);
      router.push(nextPath);
    } catch (err) {
      setConflict(null);
      if (err instanceof ApiError) {
        if (err.code === "TOO_MANY_DEVICE_SWITCHES") {
          const max =
            typeof err.details?.maxSwitchesPerDay === "number"
              ? err.details.maxSwitchesPerDay
              : 5;
          setError(t("auth.errTooManyDeviceSwitches", { max: String(max) }));
        } else if (err.code === "INVALID_OR_EXPIRED_TOKEN") {
          setError(t("auth.errTakeoverExpired"));
        } else if (err.code === "ACCOUNT_SUSPENDED") {
          setError(suspensionText(t, lang, err.details?.suspendedUntil ?? null));
        } else if (err.code === "NETWORK_ERROR" || err.code === "REQUEST_TIMEOUT") {
          setError(err.message);
        } else {
          setError(t("auth.genericError"));
        }
      } else {
        setError(t("auth.genericError"));
      }
    } finally {
      setIsConfirmingTakeover(false);
    }
  }

  if (forwardingOAuth) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-10">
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
          {t("auth.loginTitle")}
        </h1>

        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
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
                if (emailFieldError) setEmailFieldError(null);
              }}
              className="w-full rounded-input border border-border bg-surface-2 px-4 py-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              placeholder={t("auth.emailPlaceholder")}
            />
            {emailFieldError ? (
              <p role="alert" className="text-caption text-danger">
                {emailFieldError}
              </p>
            ) : null}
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
                autoComplete="current-password"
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
            ) : null}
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

        <GoogleSignInButton wrapperClassName="mt-4" onError={setError} />

        <p className="mt-6 text-center text-sm text-text-secondary">
          {t("auth.noAccount")}{" "}
          <Link
            href={hasExplicitNext ? `/register?next=${encodeURIComponent(nextPath)}` : "/register"}
            className="font-medium text-accent-soft underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("auth.signupLink")}
          </Link>
        </p>
      </div>

      {conflict && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="device-conflict-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-overlay px-4 py-6"
        >
          <div className="w-full max-w-md rounded-card-lg border border-border bg-surface-2 p-6 shadow-card-lg">
            <h2
              id="device-conflict-title"
              className="font-display text-h3 font-bold text-text-primary"
            >
              {t("auth.deviceConflictTitle")}
            </h2>
            <p className="mt-2 text-sm text-text-secondary">
              {t("auth.deviceConflictDesc")}
            </p>

            <div className="mt-4 rounded-panel border border-border bg-surface-1 px-4 py-3">
              <p className="text-body font-semibold text-text-primary">
                {conflict.deviceLabel}
              </p>
              <p className="mt-0.5 text-caption text-text-tertiary">
                {formatRelativeActiveTime(conflict.lastActiveAt, t)}
              </p>
            </div>

            {conflict.hasActiveStudySession && (
              <div className="mt-3 rounded-panel border border-warning/40 bg-surface-1 px-3.5 py-2.5 text-sm text-warning">
                ⚠️ {t("auth.deviceActiveStudyWarning")}
              </div>
            )}

            {conflict.switchesUsedToday >= 3 && (
              <p className="mt-3 text-caption text-text-tertiary">
                {t("auth.deviceSwitchesCounter", {
                  used: String(conflict.switchesUsedToday),
                  max: String(conflict.maxSwitchesPerDay),
                })}
              </p>
            )}

            <div className="mt-5 flex flex-col gap-2.5">
              <button
                type="button"
                disabled={isConfirmingTakeover}
                onClick={handleConfirmTakeover}
                className="w-full min-h-touch-target rounded-control bg-accent-primary px-4 py-3 text-sm font-medium text-on-accent transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
              >
                {isConfirmingTakeover ? t("auth.signingIn") : t("auth.deviceTakeoverConfirm")}
              </button>
              <button
                type="button"
                disabled={isConfirmingTakeover}
                onClick={() => setConflict(null)}
                className="w-full min-h-touch-target rounded-control border border-border bg-surface-1 px-4 py-2.5 text-sm font-medium text-text-primary transition hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
              >
                {t("auth.deviceTakeoverCancel")}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
