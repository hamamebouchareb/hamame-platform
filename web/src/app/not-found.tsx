"use client";

import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { BackLink, EmptyState, Footer } from "@/components";

/**
 * Branded 404 (App Router convention — no route changes needed). Renders
 * inside the root providers, so language and auth state work: logged-out
 * visitors get a direct CTA back to "/" instead of "/dashboard".
 */
export default function NotFound() {
  const { user, isHydrated } = useAuth();
  const { t } = useLanguage();
  const isAuthed = isHydrated && Boolean(user);

  return (
    <>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-card-padding py-section-gap">
        <BackLink href="/">{t("errors.backHome")}</BackLink>
        <div className="mt-4">
          <EmptyState
            title={t("errors.notFound")}
            description={t("errors.notFoundDesc")}
            action={
              isAuthed
                ? { label: t("classement.backToDashboard"), href: "/dashboard" }
                : { label: t("auth.backToHome"), href: "/" }
            }
          />
        </div>
      </main>
      <Footer />
    </>
  );
}
