"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { LoadingSkeleton } from "@/components";
import { useLanguage } from "@/context/LanguageContext";

/**
 * Legacy /subscription route: cleanly redirects to /offres?tab=mine so existing
 * bookmarks, emails, and notification links never 404.
 */
export default function SubscriptionRedirectPage() {
  const router = useRouter();
  const { t } = useLanguage();

  useEffect(() => {
    router.replace("/offres?tab=mine");
  }, [router]);

  return (
    <main className="flex min-h-dvh items-center justify-center px-card-padding">
      <LoadingSkeleton className="h-8 w-48" ariaLabel={t("common.loading")} />
    </main>
  );
}
