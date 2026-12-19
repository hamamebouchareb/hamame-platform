"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/context/LanguageContext";
import { LoadingSkeleton } from "@/components";

/**
 * Legacy /resources route — redirects cleanly to /faculties (Bibliothèque) so
 * existing bookmarks and shared links land gracefully without 404ing.
 */
export default function ResourcesRedirectPage() {
  const router = useRouter();
  const { t } = useLanguage();

  useEffect(() => {
    router.replace("/faculties");
  }, [router]);

  return (
    <main className="flex min-h-dvh items-center justify-center px-card-padding">
      <LoadingSkeleton className="h-8 w-48" ariaLabel={t("common.loading")} />
    </main>
  );
}
