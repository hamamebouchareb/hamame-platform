"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { apiFetch } from "@/lib/api";

/**
 * "Continue with Google" button. Renders nothing unless the backend reports
 * Google as configured (GET /api/auth/providers) — unconfigured servers show
 * no dead button or empty vertical gap. Clicking fetches a fresh authorization
 * URL (with CSRF state) and hands off to Google with a full redirect.
 */
export function GoogleSignInButton({
  className,
  wrapperClassName,
  helperText,
  disabled = false,
  onError,
}: {
  className?: string;
  wrapperClassName?: string;
  helperText?: ReactNode;
  disabled?: boolean;
  onError?: (message: string) => void;
}) {
  const { t } = useLanguage();
  const [status, setStatus] = useState<"loading" | "enabled" | "disabled">("loading");
  const [starting, setStarting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const loadProviders = (allowRetry: boolean) => {
      apiFetch<{ providers: { google: boolean } }>("/auth/providers")
        .then((data) => {
          if (!cancelled) setStatus(data.providers.google === true ? "enabled" : "disabled");
        })
        .catch(() => {
          if (cancelled) return;
          if (allowRetry) {
            retryTimer = setTimeout(() => {
              if (!cancelled) loadProviders(false);
            }, 1500);
          } else {
            // Unreachable API — button stays hidden rather than dead.
            setStatus("disabled");
          }
        });
    };

    loadProviders(true);

    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, []);

  if (status !== "enabled") return null;

  async function start() {
    if (disabled || starting) return;
    setStarting(true);
    setLocalError(null);
    try {
      const data = await apiFetch<{ url: string }>("/auth/google/url");
      window.location.href = data.url;
    } catch {
      setStarting(false);
      const msg = t("auth.googleFailed");
      if (onError) {
        onError(msg);
      } else {
        setLocalError(msg);
      }
    }
  }

  return (
    <div className={"w-full " + (wrapperClassName ?? "")}>
      <button
        type="button"
        onClick={() => void start()}
        disabled={starting || disabled}
        className={
          "inline-flex min-h-touch-target w-full items-center justify-center gap-2 rounded-control border border-border bg-surface-1 px-4 py-3 text-body font-medium text-text-primary transition hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60 " +
          (className ?? "")
        }
      >
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden>
          <path
            fill="#4285F4"
            d="M23.5 12.3c0-.9-.1-1.5-.3-2.3H12v4.3h6.5c-.1 1.1-.8 2.7-2.4 3.8l-.1.1 3.5 2.7.2.1c2.2-2 3.8-5.1 3.8-8.7z"
          />
          <path
            fill="#34A853"
            d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.8-2.9c-1 .7-2.4 1.2-4.1 1.2-3.1 0-5.8-2.1-6.8-5l-.1.1-3.6 2.8v.1C3.5 21.4 7.4 24 12 24z"
          />
          <path
            fill="#FBBC05"
            d="M5.2 14.4c-.2-.7-.4-1.5-.4-2.4s.1-1.7.4-2.4l-.1-.1-3.6-2.8-.1.1C.5 8.6 0 10.2 0 12s.5 3.4 1.4 4.9l3.8-2.5z"
          />
          <path
            fill="#EA4335"
            d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.4 0 3.5 2.6 1.4 6.7l3.8 2.9c1-2.8 3.6-4.9 6.8-4.9z"
          />
        </svg>
        {starting ? t("settings.pushLoading") : t("auth.googleCta")}
      </button>
      {helperText}
      {localError ? (
        <p role="alert" className="mt-2 rounded-control border border-danger/40 bg-surface-2 px-3 py-2 text-sm text-danger">
          {localError}
        </p>
      ) : null}
    </div>
  );
}
