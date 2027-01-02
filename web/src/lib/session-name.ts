/** Mirrors the API cap on POST /api/sessions `name`. */
export const SESSION_NAME_MAX_LENGTH = 120;

/** Shortens a generated name ("… — suite — suite") so the API never rejects it. */
export function clampSessionName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= SESSION_NAME_MAX_LENGTH) return trimmed;
  return `${trimmed.slice(0, SESSION_NAME_MAX_LENGTH - 1).trimEnd()}…`;
}
