"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { EMAIL_NOT_VERIFIED_EVENT } from "@/lib/api";
import { EmailVerificationModal } from "@/components/auth/EmailVerificationModal";

/**
 * Global listener that opens EmailVerificationModal immediately whenever a
 * gated API call (AI Tutor or Pack Checkout) returns 403 EMAIL_NOT_VERIFIED,
 * so the student can verify their 6-digit code in place without losing their page.
 */
export function EmailVerificationGate() {
  const { user } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [targetEmail, setTargetEmail] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = (event: Event) => {
      const custom = event as CustomEvent<{ email?: string | null }>;
      const resolvedEmail = custom.detail?.email || user?.email || null;
      if (resolvedEmail) {
        setTargetEmail(resolvedEmail);
        setIsOpen(true);
      }
    };
    window.addEventListener(EMAIL_NOT_VERIFIED_EVENT, handler);
    return () => window.removeEventListener(EMAIL_NOT_VERIFIED_EVENT, handler);
  }, [user?.email]);

  const emailToVerify = targetEmail ?? user?.email ?? "";

  if (!isOpen || !emailToVerify || user?.emailVerifiedAt) {
    return null;
  }

  return (
    <EmailVerificationModal
      isOpen={isOpen}
      email={emailToVerify}
      onVerified={() => setIsOpen(false)}
      onClose={() => setIsOpen(false)}
    />
  );
}
