// Canonical Algerian phone form ("0555123456"), used at validation, lookup and
// storage time so "+213 555 12 34 56" and "0555123456" are the same number.
export function normalizePhone(raw: string): string {
  const cleaned = raw.trim().replace(/[\s\-().]+/g, "");
  if (cleaned.startsWith("+213")) {
    const rest = cleaned.slice(4);
    return rest.startsWith("0") ? rest : `0${rest}`;
  }
  if (cleaned.startsWith("00213")) {
    const rest = cleaned.slice(5);
    return rest.startsWith("0") ? rest : `0${rest}`;
  }
  return cleaned;
}

/** Every form the number may be stored under, including rows older than normalization. */
export function phoneLookupCandidates(normalized: string, rawTrimmed?: string): string[] {
  const candidates = new Set<string>();
  if (normalized) candidates.add(normalized);
  if (rawTrimmed) candidates.add(rawTrimmed);
  if (normalized.startsWith("0") && normalized.length >= 9) {
    candidates.add(`+213${normalized.slice(1)}`);
    candidates.add(`00213${normalized.slice(1)}`);
  }
  return [...candidates];
}
