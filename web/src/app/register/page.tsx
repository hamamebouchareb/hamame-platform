"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { ApiError } from "@/lib/api";
import { BrandLockup, GoogleSignInButton, LanguageToggle } from "@/components";

export default function RegisterPage() {
  const router = useRouter();
  const { user, isHydrated, register } = useAuth();
  const { t } = useLanguage();
  const didRegisterRef = useRef(false);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (isHydrated && user && !didRegisterRef.current) {
      router.replace("/dashboard");
    }
  }, [isHydrated, user, router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    didRegisterRef.current = true;
    try {
      await register({ email, password, fullName });
      router.replace("/bienvenue");
    } catch (err) {
      didRegisterRef.current = false;
      if (err instanceof ApiError) {
        if (err.code === "ALREADY_REGISTERED") {
          setError(t("auth.errAlreadyRegistered"));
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

  return (
    <main className="relative flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <div className="absolute right-4 top-4">
        <LanguageToggle />
      </div>
      <div className="w-full max-w-sm">
        <BrandLockup href="/" size={40} className="mb-6 justify-center" />
        <h1 className="mb-6 text-center font-display text-h2 font-bold text-text-primary">
          {t("auth.registerTitle")}
        </h1>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="fullName" className="text-sm font-medium text-text-secondary">
              {t("settings.fullName")}
            </label>
            <input
              id="fullName"
              name="fullName"
              type="text"
              required
              autoComplete="name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full rounded-input border border-border bg-surface-2 px-4 py-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              placeholder="Mohamed Ahmed"
            />
          </div>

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
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-input border border-border bg-surface-2 px-4 py-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            />
            <p className="text-caption text-text-tertiary">{t("settings.minLength")}</p>
          </div>

          <label htmlFor="acceptLegal" className="flex min-h-touch-target cursor-pointer items-start gap-3 text-sm text-text-secondary">
            <input
              id="acceptLegal"
              name="acceptLegal"
              type="checkbox"
              required
              checked={acceptedLegal}
              onChange={(e) => setAcceptedLegal(e.target.checked)}
              className="mt-1 h-5 w-5 shrink-0 accent-accent-primary"
            />
            <span>
              {t("auth.acceptLegalStart")}{" "}
              <Link
                href="/terms"
                className="font-medium text-accent-soft underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("nav.terms")}
              </Link>{" "}
              {t("auth.acceptLegalAnd")}{" "}
              <Link
                href="/privacy"
                className="font-medium text-accent-soft underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t("nav.privacy")}
              </Link>
            </span>
          </label>

          {error && (
            <p role="alert" className="rounded-control border border-danger/40 bg-surface-2 px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={isSubmitting || !acceptedLegal}
            className="mt-2 w-full min-h-touch-target rounded-control bg-accent-primary px-4 py-3 text-body font-medium text-on-accent transition hover:brightness-110 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60"
          >
            {isSubmitting ? t("auth.creating") : t("auth.registerCta")}
          </button>
          <p className="text-center text-caption text-text-tertiary">
            {t("auth.registerNote")}
          </p>
        </form>

        <div className="mt-4">
          <GoogleSignInButton disabled={!acceptedLegal} onError={setError} />
          {!acceptedLegal ? (
            <p className="mt-1.5 text-center text-caption text-text-tertiary">
              {t("auth.googleNeedsLegal")}
            </p>
          ) : null}
        </div>

        <p className="mt-6 text-center text-sm text-text-secondary">
          {t("auth.hasAccount")}{" "}
          <Link
            href="/login"
            className="font-medium text-accent-soft underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t("auth.loginCta")}
          </Link>
        </p>
      </div>
    </main>
  );
}
