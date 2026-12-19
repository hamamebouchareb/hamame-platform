"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/context/LanguageContext";
import { LoadingSkeleton } from "@/components";

/**
 * Legacy /points route — hidden from student navigation and redirected cleanly
 * to /dashboard so existing bookmarks and shared links never 404.
 */
export default function PointsRedirectPage() {
  const router = useRouter();
  const { t } = useLanguage();

  useEffect(() => {
    router.replace("/dashboard");
  }, [router]);

  return (
    <main className="flex min-h-dvh items-center justify-center px-card-padding">
      <LoadingSkeleton className="h-8 w-48" ariaLabel={t("common.loading")} />
    </main>
  );
}
