import * as Sentry from "@sentry/node";

let initialized = false;

/**
 * Initializes Sentry for the Express API only when `SENTRY_DSN` is configured.
 * Stays a 100% no-op when `SENTRY_DSN` is unset (local dev & tests).
 */
export function initSentry(): boolean {
  if (initialized) return true;
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) return false;

  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV || "production",
    tracesSampleRate: 0.1,
  });

  initialized = true;
  return true;
}

export function isSentryEnabled(): boolean {
  return initialized;
}

// Run immediately on import (after `dotenv/config` in `src/server.ts`) so
// Sentry's OpenTelemetry/Express hooks register before routes are mounted.
initSentry();

export { Sentry };
