"use client";

import type { ReactNode } from "react";
import { cx } from "@/lib/cx";
import { parseNoteAccent } from "@/lib/notes-sync";
import { QuestionMediaGallery } from "@/components/QuestionMediaGallery";

interface MarkdownContentProps {
  text: string;
  className?: string;
  /** Compact spacing for inline items (e.g., per-option explanations or chat bubbles). */
  compact?: boolean;
  /** Base text tone (defaults to secondary for explanations/notes; use primary for question stems). */
  tone?: "primary" | "secondary";
}

const INLINE_TOKEN_RE = /(\*\*(?:(?!\*\*).)+?\*\*|__(?:(?!__).)+?__|\*[^*\n]+?\*|_[^_\n]+?_|`[^`\n]+?`|~~[^~\n]+?~~)/g;

/** Safe inline Markdown parser returning React nodes (zero dangerouslySetInnerHTML). */
export function renderInlineMarkdown(text: string, inheritColor = false): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  INLINE_TOKEN_RE.lastIndex = 0;
  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if ((token.startsWith("**") && token.endsWith("**")) || (token.startsWith("__") && token.endsWith("__"))) {
      nodes.push(
        <strong key={key++} className={inheritColor ? "font-semibold" : "font-semibold text-text-primary"}>
          {token.slice(2, -2)}
        </strong>
      );
    } else if ((token.startsWith("*") && token.endsWith("*")) || (token.startsWith("_") && token.endsWith("_"))) {
      nodes.push(
        <em key={key++} className={inheritColor ? "italic" : "italic text-text-primary/95"}>
          {token.slice(1, -1)}
        </em>
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key++}
          className="rounded border border-border bg-surface-3/70 px-1.5 py-0.5 font-mono text-[0.85em] text-text-primary"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      nodes.push(
        <del key={key++} className="line-through text-text-tertiary">
          {token.slice(2, -2)}
        </del>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes.length > 0 ? nodes : [text];
}

type CalloutTone = "key" | "trap" | "quote";

function detectCalloutTone(raw: string): CalloutTone {
  const lower = raw.toLowerCase();
  if (
    lower.includes("piège") ||
    lower.includes("piege") ||
    lower.includes("attention") ||
    lower.includes("trap") ||
    lower.includes("pitfall") ||
    lower.includes("⚠️")
  ) {
    return "trap";
  }
  if (
    lower.includes("à retenir") ||
    lower.includes("a retenir") ||
    lower.includes("point clé") ||
    lower.includes("point cle") ||
    lower.includes("key point") ||
    lower.includes("takeaway") ||
    lower.includes("remember")
  ) {
    return "key";
  }
  return "quote";
}

const HEADING_RE = /^(#{1,4})\s+(.+)$/;
const BULLET_RE = /^[-*•]\s+(.+)$/;
const NUMBERED_RE = /^(\d+)[.)]\s+(.+)$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const STANDALONE_MD_IMAGE_RE = /^!\[([^\]]*)\]\((https:\/\/[^\s)]+|\/[^\s)]+)\)$/;
const INLINE_CALLOUT_RE = /^(?:⚠️\s*)?(\*\*)?(À retenir|A retenir|Point clé|Point cle|Key point|Takeaway|Piège(?: d'examen)?|Piege(?: d'examen)?|Exam trap|Trap|Attention)\s*:?(\*\*)?\s*:?\s*(.*)$/i;

/**
 * Clean, zero-dependency, XSS-safe Markdown renderer tailored for medical study notes
 * and AI explanations: headings, bold/italic/code, bullet & numbered lists, and
 * styled callout boxes for "À retenir / Point clé" and "Piège".
 */
export function MarkdownContent({ text, className, compact = false, tone = "secondary" }: MarkdownContentProps) {
  const cleaned = parseNoteAccent(text).content.trim();
  if (!cleaned) return null;

  const lines = cleaned.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i]!.trim();
    if (!line) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      blocks.push(<hr key={blockKey++} className="my-1 border-border" />);
      i++;
      continue;
    }

    // Heading (# .. ####)
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const content = headingMatch[2]!.trim();
      blocks.push(
        <p
          key={blockKey++}
          className={cx(
            "font-semibold text-text-primary",
            level <= 2 ? "text-[0.975rem] tracking-tight" : "text-[0.9rem]"
          )}
        >
          {renderInlineMarkdown(content)}
        </p>
      );
      i++;
      continue;
    }

    // Blockquote / callout (> ...)
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i]!.trim())) {
        const m = BLOCKQUOTE_RE.exec(lines[i]!.trim());
        if (m) quoteLines.push(m[1]!.trim());
        i++;
      }
      const joined = quoteLines.filter(Boolean).join("\n");
      const tone = detectCalloutTone(joined);
      blocks.push(
        <div
          key={blockKey++}
          className={cx(
            "rounded-input border-l-4 px-3 py-2 text-[0.9rem] leading-relaxed",
            tone === "trap"
              ? "border-warning bg-warning/10 text-text-primary"
              : tone === "key"
                ? "border-accent-primary bg-accent-primary/10 text-text-primary"
                : "border-border-strong bg-surface-2/80 text-text-secondary"
          )}
        >
          {quoteLines.filter(Boolean).map((qLine, idx) => (
            <p key={idx} className={idx > 0 ? "mt-1" : undefined}>
              {renderInlineMarkdown(qLine)}
            </p>
          ))}
        </div>
      );
      continue;
    }

    // Standalone callout line (e.g. "À retenir : ..." or "Piège : ...")
    const inlineCallout = INLINE_CALLOUT_RE.exec(line);
    if (inlineCallout) {
      const openedBold = Boolean(inlineCallout[1]);
      const label = inlineCallout[2]!.trim();
      const closedBold = Boolean(inlineCallout[3]);
      let rest = inlineCallout[4]!.trim();
      if (openedBold && !closedBold && rest.endsWith("**")) {
        rest = rest.slice(0, -2).trim();
      }
      const tone = detectCalloutTone(label);
      blocks.push(
        <div
          key={blockKey++}
          className={cx(
            "rounded-input border-l-4 px-3 py-2 text-[0.9rem] leading-relaxed",
            tone === "trap"
              ? "border-warning bg-warning/10 text-text-primary"
              : "border-accent-primary bg-accent-primary/10 text-text-primary"
          )}
        >
          <span
            className={cx(
              "mr-1.5 font-semibold",
              tone === "trap" ? "text-warning" : "text-accent-soft"
            )}
          >
            {tone === "trap" ? "⚠️ " : "💡 "}
            {label} :
          </span>
          {rest ? renderInlineMarkdown(rest) : null}
        </div>
      );
      i++;
      continue;
    }

    // Bullet list
    if (BULLET_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && BULLET_RE.test(lines[i]!.trim())) {
        const m = BULLET_RE.exec(lines[i]!.trim());
        if (m) items.push(m[1]!.trim());
        i++;
      }
      blocks.push(
        <ul key={blockKey++} className="flex flex-col gap-1 pl-1">
          {items.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2 leading-relaxed">
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-accent-primary" aria-hidden />
              <span className="min-w-0 flex-1">{renderInlineMarkdown(item)}</span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Numbered list
    if (NUMBERED_RE.test(line)) {
      const items: Array<{ num: string; text: string }> = [];
      while (i < lines.length && NUMBERED_RE.test(lines[i]!.trim())) {
        const m = NUMBERED_RE.exec(lines[i]!.trim());
        if (m) items.push({ num: m[1]!, text: m[2]!.trim() });
        i++;
      }
      blocks.push(
        <ol key={blockKey++} className="flex flex-col gap-1 pl-1">
          {items.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2 leading-relaxed">
              <span className="mt-0.5 shrink-0 font-semibold tabular-nums text-accent-soft">
                {item.num}.
              </span>
              <span className="min-w-0 flex-1">{renderInlineMarkdown(item.text)}</span>
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Standalone Markdown image block(s) — group consecutive image lines into one gallery
    if (STANDALONE_MD_IMAGE_RE.test(line)) {
      const imgs: string[] = [];
      const imgAlts: string[] = [];
      while (i < lines.length && STANDALONE_MD_IMAGE_RE.test(lines[i]!.trim())) {
        const m = STANDALONE_MD_IMAGE_RE.exec(lines[i]!.trim());
        if (m) {
          imgAlts.push(m[1]!.trim());
          imgs.push(m[2]!.trim());
        }
        i++;
      }
      if (imgs.length > 0) {
        blocks.push(<QuestionMediaGallery key={blockKey++} images={imgs} alts={imgAlts} className="my-1" />);
      }
      continue;
    }

    // Regular paragraph — merge consecutive plain lines
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !HEADING_RE.test(lines[i]!.trim()) &&
      !BULLET_RE.test(lines[i]!.trim()) &&
      !NUMBERED_RE.test(lines[i]!.trim()) &&
      !BLOCKQUOTE_RE.test(lines[i]!.trim()) &&
      !STANDALONE_MD_IMAGE_RE.test(lines[i]!.trim()) &&
      !INLINE_CALLOUT_RE.test(lines[i]!.trim()) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i]!.trim())
    ) {
      paraLines.push(lines[i]!.trim());
      i++;
    }
    blocks.push(
      <p key={blockKey++} className="leading-relaxed">
        {paraLines.map((pLine, idx) => (
          <span key={idx}>
            {idx > 0 ? <br /> : null}
            {renderInlineMarkdown(pLine)}
          </span>
        ))}
      </p>
    );
  }

  return (
    <div
      className={cx(
        "flex flex-col",
        tone === "primary" ? "text-text-primary" : "text-text-secondary",
        compact ? "gap-1.5 text-[0.9rem]" : "gap-2.5 text-[0.9375rem]",
        className
      )}
    >
      {blocks}
    </div>
  );
}
