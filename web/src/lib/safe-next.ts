/**
 * Validates a post-authentication `next` redirect target so only safe,
 * relative same-origin paths are honored (rejecting open external redirects,
 * protocol-relative URLs, control characters, and auth redirect loops).
 */
export function sanitizeNextPath(
  raw: string | null | undefined,
  fallback = "/dashboard"
): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return fallback;
  }
  if (/[\r\n\t]/.test(trimmed)) {
    return fallback;
  }
  if (
    trimmed === "/login" ||
    trimmed.startsWith("/login?") ||
    trimmed === "/register" ||
    trimmed.startsWith("/register?")
  ) {
    return fallback;
  }
  return trimmed;
}

/**
 * Returns a `/login?next=...` URL for a protected target path, or plain `/login`
 * when the target is empty or already an auth route.
 */
export function buildLoginRedirectUrl(targetPath: string | null | undefined): string {
  const safe = sanitizeNextPath(targetPath, "");
  if (!safe || safe === "/") return "/login";
  return `/login?next=${encodeURIComponent(safe)}`;
}
