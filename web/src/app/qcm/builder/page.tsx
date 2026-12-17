import { redirect } from "next/navigation";

// Standalone /qcm/builder is retired: custom sessions now live inside each
// unlocked Pack workspace (/qcm/packs/[slug]) so pack entitlements are never
// bypassed at the navigation layer (and are still enforced server-side).
export default function QcmBuilderRedirectPage() {
  redirect("/qcm");
}
