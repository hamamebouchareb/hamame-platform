interface RichTextBlock {
  type?: string;
  text?: string;
  url?: string;
  src?: string;
}

interface RichTextDoc {
  blocks?: RichTextBlock[];
  text?: string;
  images?: unknown;
}

export interface RichContent {
  paragraphs: string[];
  images: string[];
}

const IMAGE_TOKEN_RE = /\[Image:\s*([^\]]+)\]/gi;
const IMAGE_TOKEN_STRIP_RE = /\[Image:[^\]]*\]/gi;
const MD_IMAGE_RE = /!\[[^\]]*\]\(\s*([^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;
const HTML_IMG_TAG_RE = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*\/?>/gi;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i;
const IMAGE_PATH_HINT_RE = /\/(qcm|qimages|rehosted|images)\//i;

/**
 * Validates that a candidate string is a well-formed `https://` image URL.
 * Rejects malformed hosts (e.g. `https://.com/...`) and non-image webpage links.
 */
function normalizeValidImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/&quot;.*$/i, "").replace(/[.,;]+$/, "");
  if (!cleaned.toLowerCase().startsWith("https://")) return null;

  const hostMatch = cleaned.match(/^https:\/\/([^/?#]+)/i);
  if (!hostMatch) return null;
  const rawHost = hostMatch[1].split(":")[0];
  if (
    !rawHost ||
    rawHost.startsWith(".") ||
    rawHost.endsWith(".") ||
    rawHost.includes("..") ||
    !rawHost.includes(".")
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname.startsWith(".") ||
    hostname.endsWith(".") ||
    hostname.includes("..") ||
    !hostname.includes(".")
  ) {
    return null;
  }

  const pathname = parsed.pathname;
  const looksLikeImage =
    IMAGE_EXT_RE.test(pathname) ||
    hostname === "media.hamame.app" ||
    IMAGE_PATH_HINT_RE.test(pathname);

  if (!looksLikeImage) return null;

  return cleaned;
}

function processTextChunk(rawText: string, imageSet: Set<string>): string {
  IMAGE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IMAGE_TOKEN_RE.exec(rawText)) !== null) {
    const valid = normalizeValidImageUrl(match[1]);
    if (valid) imageSet.add(valid);
  }

  MD_IMAGE_RE.lastIndex = 0;
  while ((match = MD_IMAGE_RE.exec(rawText)) !== null) {
    const valid = normalizeValidImageUrl(match[1]);
    if (valid) imageSet.add(valid);
  }

  HTML_IMG_TAG_RE.lastIndex = 0;
  while ((match = HTML_IMG_TAG_RE.exec(rawText)) !== null) {
    const valid = normalizeValidImageUrl(match[1]);
    if (valid) imageSet.add(valid);
  }

  return rawText
    .replace(IMAGE_TOKEN_STRIP_RE, "")
    .replace(MD_IMAGE_RE, "")
    .replace(HTML_IMG_TAG_RE, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extracts clean plain-text paragraphs (with legacy `[Image: ...]` tokens stripped)
 * alongside deduplicated valid `https://` image URLs from both structured `doc.images`
 * and legacy `[Image: https://...]` markers inside `doc.text` or `doc.blocks[].text`.
 */
export function extractRichContent(doc: unknown): RichContent {
  if (!doc || typeof doc !== "object") return { paragraphs: [], images: [] };
  const record = doc as RichTextDoc;

  const imageSet = new Set<string>();
  const paragraphs: string[] = [];

  if (Array.isArray(record.images)) {
    for (const candidate of record.images) {
      const valid = normalizeValidImageUrl(candidate);
      if (valid) imageSet.add(valid);
    }
  }

  if (Array.isArray(record.blocks)) {
    for (const block of record.blocks) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "image") {
        const valid = normalizeValidImageUrl(block.url ?? block.src);
        if (valid) imageSet.add(valid);
      }
      if (typeof block.text === "string" && block.text.length > 0) {
        const cleaned = processTextChunk(block.text, imageSet);
        if (cleaned.length > 0) paragraphs.push(cleaned);
      }
    }
  } else if (typeof record.text === "string" && record.text.length > 0) {
    const cleaned = processTextChunk(record.text, imageSet);
    if (cleaned.length > 0) paragraphs.push(cleaned);
  }

  return {
    paragraphs,
    images: Array.from(imageSet),
  };
}

/**
 * Backward-compatible plain-text extractor. Strips `[Image: ...]` tokens so raw
 * image URLs never appear as literal text in snippets, previews, or legacy callers.
 */
export function extractParagraphs(doc: unknown): string[] {
  return extractRichContent(doc).paragraphs;
}
