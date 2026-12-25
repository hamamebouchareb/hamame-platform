"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { trackSignUp } from "@/lib/analytics";

export default function AuthCallbackPage() {
  const router = useRouter();
  const { loginWithToken } = useAuth();
  const { t } = useLanguage();
  const handledRef = useRef(false);

  useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;

    const searchParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const googleToken = hashParams.get("google_token") ?? searchParams.get("google_token");
    const googleError = searchParams.get("google_error");

    // Strip token/error from the URL immediately without triggering a Next.js
    // navigation or rendering the login form.
    window.history.replaceState(null, "", "/auth/callback");

    if (googleError) {
      router.replace(`/login?google_error=${encodeURIComponent(googleError)}`);
      return;
    }

    if (!googleToken) {
      router.replace("/login?google_error=missing_token");
      return;
    }

    loginWithToken(googleToken)
      .then((profile) => {
        const createdMs = Date.parse(profile.createdAt);
        const isNewGoogleAccount =
          Number.isFinite(createdMs) &&
          Date.now() - createdMs < 2 * 60 * 1000 &&
          !profile.facultyId &&
          !profile.yearId;
        if (isNewGoogleAccount) {
          trackSignUp("google");
        }
        router.replace(profile.facultyId && profile.yearId ? "/dashboard" : "/bienvenue");
      })
      .catch(() => {
        router.replace("/login?google_error=token_rejected");
      });
  }, [loginWithToken, router]);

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
