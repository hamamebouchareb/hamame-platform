"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
      Sentry.captureException(error);
    }
  }, [error]);

  return (
    <html lang="fr">
      <body className="flex min-h-dvh items-center justify-center bg-background px-6 text-text-primary antialiased">
        <main className="w-full max-w-md rounded-2xl border border-border bg-surface-1 p-6 text-center shadow-lg">
          <h1 className="text-xl font-semibold">Une erreur inattendue est survenue</h1>
          <p className="mt-2 text-sm text-text-secondary">
            L&apos;équipe a été notifiée. Veuillez réessayer ou recharger la page.
          </p>
          <button
            type="button"
            onClick={reset}
            className="mt-5 inline-flex min-h-11 items-center justify-center rounded-full bg-accent-primary px-5 text-sm font-semibold text-on-accent transition hover:brightness-110"
          >
            Réessayer
          </button>
        </main>
      </body>
    </html>
  );
}
