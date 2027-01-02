import path from "node:path";
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

const nextConfig: NextConfig = {
  // The backend's package-lock.json lives one level up (sibling prisma/src project),
  // which makes Next.js unsure which directory is the workspace root. Pinning it here
  // avoids the "multiple lockfiles" warning and keeps builds deterministic.
  turbopack: {
    root: path.join(__dirname),
  },
  // Playwright (and anyone reaching the dev server through 127.0.0.1) triggers
  // Next 16's dev-resource origin block: the HMR socket never connects, so
  // pages serve SSR HTML but never hydrate — client effects (like the /messages
  // auth redirect) never run. Allow the loopback host used by the e2e harness.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  async headers() {
    const isDev = process.env.NODE_ENV !== "production";
    const apiOrigin = (() => {
      const raw = process.env.NEXT_PUBLIC_API_URL?.trim();
      if (!raw) return null;
      try {
        return new URL(raw).origin;
      } catch {
        return null;
      }
    })();

    const scriptSrc = [
      "'self'",
      "'unsafe-inline'",
      ...(isDev ? ["'unsafe-eval'"] : []),
      "https://www.googletagmanager.com",
    ];
    const connectSrc = Array.from(
      new Set([
        "'self'",
        ...(isDev ? ["http://localhost:3000", "ws://localhost:3001", "ws://127.0.0.1:3001"] : []),
        ...(apiOrigin ? [apiOrigin] : []),
        "https://*.up.railway.app",
        "https://*.sentry.io",
        "https://*.supabase.co",
        "https://*.r2.cloudflarestorage.com",
        "https://*.google-analytics.com",
        "https://*.analytics.google.com",
        "https://www.googletagmanager.com",
      ])
    );
    const imgSrc = [
      "'self'",
      "data:",
      "blob:",
      "https://*.supabase.co",
      "https://*.r2.cloudflarestorage.com",
      "https://*.google-analytics.com",
      "https://www.googletagmanager.com",
      "https:",
    ];

    const csp = [
      `script-src ${scriptSrc.join(" ")}`,
      `connect-src ${connectSrc.join(" ")}`,
      `img-src ${imgSrc.join(" ")}`,
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
    ].join("; ");

    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: csp,
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
  async rewrites() {
    const upstream = (
      process.env.API_UPSTREAM_URL?.trim() ||
      "https://hamame-platform-production.up.railway.app"
    ).replace(/\/+$/, "");
    return [
      {
        source: "/api/:path*",
        destination: `${upstream}/api/:path*`,
      },
    ];
  },
};

const hasSentryAuth = Boolean(process.env.SENTRY_AUTH_TOKEN?.trim());

export default withSentryConfig(nextConfig, {
  silent: !process.env.CI,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  sourcemaps: {
    disable: !hasSentryAuth,
  },
  release: {
    create: hasSentryAuth,
  },
  telemetry: false,
});
