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
      <body className="flex min-h-dvh items-center justify-center bg-[#0b1120] px-6 text-[#f8fafc] antialiased">
        <main className="w-full max-w-md rounded-2xl border border-white/10 bg-[#111827] p-6 text-center shadow-lg">
          <h1 className="text-xl font-semibold">Une erreur inattendue est survenue</h1>
          <p className="mt-2 text-sm text-slate-300">
            L&apos;équipe a été notifiée. Veuillez réessayer ou recharger la page.
          </p>
          <button
            type="button"
            onClick={reset}
            className="mt-5 inline-flex min-h-11 items-center justify-center rounded-full bg-[#2563eb] px-5 text-sm font-semibold text-white transition hover:bg-[#1d4ed8]"
          >
            Réessayer
          </button>
        </main>
      </body>
    </html>
  );
}
