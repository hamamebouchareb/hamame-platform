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
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value:
              "img-src 'self' data: blob: https://*.supabase.co https://*.r2.cloudflarestorage.com https:",
          },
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
