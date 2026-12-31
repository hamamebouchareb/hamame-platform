import * as Sentry from "@sentry/nextjs";
import { REVOKED_DEVICE_SESSION_KEY } from "@/lib/device-id";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000/api";
const DEFAULT_TIMEOUT_MS = 20_000;
const SESSION_CREATE_TIMEOUT_MS = 30_000;
const AI_TIMEOUT_MS = 45_000;
const GET_TIMEOUT_RETRIES = 1;
const GET_TIMEOUT_RETRY_BACKOFF_MS = 300;
const SENTRY_ENABLED = Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN?.trim());

/**
 * In production browser sessions on hamame.app / www.hamame.app, route API
 * traffic through the same-origin Next.js `/api/*` rewrite (Vercel -> Railway)
 * so zero CORS preflights occur and Algerian 4G LTE users avoid third-party
 * proxy stalls. Local dev and Capacitor native shells keep NEXT_PUBLIC_API_URL.
 */
function resolveApiBaseUrl(): string {
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "hamame.app" || host === "www.hamame.app") {
      return "/api";
    }
  }
  return API_BASE_URL;
}

function sanitizeEndpointPath(path: string): string {
  const withoutQuery = path.split("?")[0] ?? path;
  return withoutQuery.slice(0, 200);
}

function reportApiFailureToSentry(
  error: ApiError,
  method: string,
  path: string
): void {
  if (!SENTRY_ENABLED) return;
  try {
    const endpoint = sanitizeEndpointPath(path);
    Sentry.captureException(error, {
      tags: {
        api_method: method.toUpperCase(),
        api_endpoint: endpoint,
        api_status: String(error.status),
        api_code: error.code,
      },
      extra: {
        endpoint,
        method: method.toUpperCase(),
        status: error.status,
        code: error.code,
      },
    });
  } catch {
    // Telemetry must never interfere with API error handling.
  }
}

function getUiLang(): "fr" | "en" {
  if (typeof window === "undefined") return "fr";
  try {
    return window.localStorage.getItem("hamame_lang") === "en" ? "en" : "fr";
  } catch {
    return "fr";
  }
}

function localizedNetworkMessage(): string {
  return getUiLang() === "en"
    ? "Unable to reach the server. Check your internet connection and try again."
    : "Impossible de joindre le serveur. Vérifiez votre connexion internet et réessayez.";
}

function localizedTimeoutMessage(): string {
  return getUiLang() === "en"
    ? "The request timed out. Please try again."
    : "La requête a expiré. Veuillez réessayer.";
}

function localizedQcmGuardMessage(code: string, retryAfter?: number): string | null {
  const isEn = getUiLang() === "en";
  if (code === "QCM_CONTENT_BLOCKED") {
    return isEn
      ? "Access to QCM questions is temporarily suspended on this account due to unusual activity. Please contact support@hamame.app."
      : "L'accès aux QCM est temporairement suspendu pour ce compte suite à une activité inhabituelle. Contactez support@hamame.app.";
  }
  if (code === "QCM_RATE_LIMIT") {
    if (typeof retryAfter === "number" && retryAfter > 0) {
      return isEn
        ? `Too many QCM requests in a short time. Please wait ${retryAfter}s before trying again.`
        : `Trop de requêtes QCM en peu de temps. Veuillez patienter ${retryAfter} s avant de réessayer.`;
    }
    return isEn
      ? "Too many QCM requests in a short time. Please wait a moment before trying again."
      : "Trop de requêtes QCM en peu de temps. Veuillez patienter avant de réessayer.";
  }
  return null;
}

export const EMAIL_NOT_VERIFIED_EVENT = "hamame:email-not-verified";

export type ApiErrorDetails = {
  suspendedUntil?: string | null;
  replacedByDevice?: string | null;
  deviceLabel?: string;
  lastActiveAt?: string;
  hasActiveStudySession?: boolean;
  switchesUsedToday?: number;
  maxSwitchesPerDay?: number;
  nextAllowedAt?: string;
  suggestedEmail?: string;
  remainingAttempts?: number;
  retryAfterSeconds?: number;
  email?: string | null;
} & Record<string, unknown>;

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: ApiErrorDetails;
  };
}

export class ApiError extends Error {
  code: string;
  status: number;
  details?: ApiErrorDetails;

  constructor(status: number, code: string, message: string, details?: ApiErrorDetails) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Reads the current access token from wherever AuthContext persisted it.
 * Kept as a plain function (not a hook) so apiFetch can be called from
 * anywhere, including outside of React components.
 */
function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem("hamame_auth");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { token?: string | null };
    return parsed.token ?? null;
  } catch {
    return null;
  }
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  // API_BASE_URL already ends in /api — a path starting with /api/ would
  // produce /api/api/... and 404. Fail fast outside production so the bad
  // call site is found at click time, not as a mystery 404 in the logs.
  if (process.env.NODE_ENV !== "production" && path.startsWith("/api/")) {
    throw new Error(
      `apiFetch path must not start with "/api/" (got "${path}"): API_BASE_URL already includes /api.`
    );
  }
  const token = getStoredToken();

  const headers = new Headers(options.headers);
  if (
    options.body != null &&
    !(typeof FormData !== "undefined" && options.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const method = (options.method ?? "GET").toUpperCase();

  const endpointPath = sanitizeEndpointPath(path);
  const timeoutMs =
    endpointPath === "/ai" || endpointPath.startsWith("/ai/")
      ? AI_TIMEOUT_MS
      : method === "POST" && endpointPath === "/sessions"
        ? SESSION_CREATE_TIMEOUT_MS
        : DEFAULT_TIMEOUT_MS;
  const externalSignal = options.signal;
  // Only idempotent GETs may be retried: replaying a POST/PUT/PATCH/DELETE
  // after a client-side timeout could duplicate writes, orders, or credits.
  const maxAttempts = method === "GET" ? 1 + GET_TIMEOUT_RETRIES : 1;

  let response: Response;
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    let timedOut = false;

    const onExternalAbort = () => {
      controller.abort(externalSignal?.reason);
    };

    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      response = await fetch(`${resolveApiBaseUrl()}${path}`, {
        ...options,
        headers,
        signal: controller.signal,
      });
      break;
    } catch (err) {
      if (externalSignal?.aborted) {
        throw err;
      }
      if (timedOut) {
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, GET_TIMEOUT_RETRY_BACKOFF_MS));
          if (externalSignal?.aborted) throw externalSignal.reason;
          continue;
        }
        const timeoutError = new ApiError(408, "REQUEST_TIMEOUT", localizedTimeoutMessage());
        reportApiFailureToSentry(timeoutError, method, path);
        throw timeoutError;
      }
      throw new ApiError(0, "NETWORK_ERROR", localizedNetworkMessage());
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const body = data as (ApiErrorBody & { error?: { retryAfter?: number } }) | null;
    const code = body?.error?.code ?? "UNKNOWN_ERROR";
    const retryAfter =
      typeof body?.error?.retryAfter === "number" ? body.error.retryAfter : undefined;
    const friendlyGuardMessage = localizedQcmGuardMessage(code, retryAfter);
    const message =
      friendlyGuardMessage ?? body?.error?.message ?? "Something went wrong. Please try again.";
    const details = body?.error?.details;
    if (response.status === 401 && token) {
      // Any authenticated request returning 401 (expired, invalid, or revoked
      // JWT): drop stored auth and bounce to login with an expiry or
      // session-replaced notice — but ONLY if storage still holds the token
      // this request sent. A newer token swapped in meanwhile must survive;
      // clearing blindly would sign out a fresh session. Skipped on /login,
      // /register, and /auth/callback.
      const isRevoked = code === "TOKEN_REVOKED";
      try {
        const raw = window.localStorage.getItem("hamame_auth");
        const stored = raw ? ((JSON.parse(raw) as { token?: string | null }).token ?? null) : null;
        if (stored === null || stored === token) {
          window.localStorage.removeItem("hamame_auth");
        }
        if (isRevoked) {
          const replacedBy =
            typeof details?.replacedByDevice === "string" && details.replacedByDevice.trim()
              ? details.replacedByDevice.trim()
              : null;
          if (replacedBy) {
            window.sessionStorage.setItem(REVOKED_DEVICE_SESSION_KEY, replacedBy);
          } else {
            window.sessionStorage.removeItem(REVOKED_DEVICE_SESSION_KEY);
          }
        }
      } catch {
        // Storage unavailable or unparseable — the redirect below still signs them out.
      }
      if (
        typeof window !== "undefined" &&
        window.location.pathname !== "/login" &&
        window.location.pathname !== "/register" &&
        window.location.pathname !== "/auth/callback"
      ) {
        window.location.assign(isRevoked ? "/login?reason=session_replaced" : "/login?reason=expired");
      }
    }
    if (response.status === 403 && code === "EMAIL_NOT_VERIFIED") {
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent(EMAIL_NOT_VERIFIED_EVENT, {
            detail: { email: typeof details?.email === "string" ? details.email : null },
          })
        );
      }
    }
    if (response.status === 403 && code === "ACCOUNT_SUSPENDED") {
      // Suspended mid-session: drop the now-useless token and bounce to
      // login with the message encoded in the query (end date when given).
      // Skipped on /login itself, where the page shows the message inline.
      try {
        window.localStorage.removeItem("hamame_auth");
      } catch {
        // Storage unavailable — the redirect below still signs them out.
      }
      if (typeof window !== "undefined" && window.location.pathname !== "/login") {
        const until = details?.suspendedUntil ?? null;
        const query = until ? `?suspended=1&until=${encodeURIComponent(until)}` : "?suspended=1";
        window.location.assign(`/login${query}`);
      }
    }
    const apiError = new ApiError(response.status, code, message, details);
    if (response.status >= 500) {
      reportApiFailureToSentry(apiError, method, path);
    }
    throw apiError;
  }

  return data as T;
}
