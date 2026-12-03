import { isSafeLiraHref } from "./lira";

/**
 * A tiny, safe Markdown reader for Lira's answers (slice L2.R, owner decision A, 3 Dec 2026).
 *
 * It understands only what Lira's answers need: paragraphs with line breaks, `-` (or `*`)
 * bullet lists, `1.` numbered lists, `#` headings, `**bold**`, `` `code` `` and simple pipe
 * tables. Everything else stays text. The output is a plain tree of strings that the panel
 * turns into React elements (src/components/lira-markdown.tsx), so:
 *
 * - **No raw HTML.** Nothing is ever parsed as HTML or passed to `dangerouslySetInnerHTML`; a
 *   `<script>` in an answer is shown as the text `<script>`.
 * - **No images.** `![alt](src)` becomes its alt text; no `src` is ever kept.
 * - **Links only to the app's own screens.** `[label](/app/...)` becomes a link only when the
 *   path passes `isSafeLiraHref` (same-origin `/app/` paths). Any other target (`https:`,
 *   `javascript:`, `//host`, `data:`) becomes its label as plain text.
 *
 * Pure and isomorphic, so it is unit-tested without a browser (tests/unit/lira/markdown.test.ts).
 */

export type LiraInline =
  | { type: "text"; text: string }
  | { type: "strong"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; href: string; text: string };

export type LiraBlock =
  | { type: "paragraph"; lines: LiraInline[][] }
  | { type: "heading"; content: LiraInline[] }
  | { type: "bullets"; items: LiraInline[][] }
  | { type: "numbered"; start: number; items: LiraInline[][] }
  | { type: "table"; head: LiraInline[][]; rows: LiraInline[][][] };

/** Longer answers are cut here; the server's answer is far shorter. */
export const LIRA_MARKDOWN_MAX_CHARS = 12_000;
/** A table wider than this is shown as text, not squeezed onto a phone. */
const MAX_TABLE_COLUMNS = 6;

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,3})[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*(:?-{3,}:?\s*)?\|?\s*$/;

/** `**bold**`, `` `code` ``, `[label](target)` and `![alt](src)`, in one pass. */
const INLINE =
  /(!?)\[([^\]\n]{0,200})\]\(([^)\s]{0,500})(?:\s+"[^"\n]*")?\)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|`([^`\n]+)`/g;

export function parseInline(text: string): LiraInline[] {
  const out: LiraInline[] = [];
  const push = (node: LiraInline) => {
    const last = out.at(-1);
    if (node.type === "text" && last?.type === "text") last.text += node.text;
    else if (node.type !== "text" || node.text.length > 0) out.push(node);
  };
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    push({ type: "text", text: text.slice(at, m.index) });
    at = m.index + m[0].length;
    const [, bang, label, target, bold1, bold2, code] = m;
    if (label !== undefined) {
      // An image never loads anything: only its alt text is kept.
      if (bang) push({ type: "text", text: label });
      else if (target && isSafeLiraHref(target)) push({ type: "link", href: target, text: label });
      else push({ type: "text", text: label });
    } else if (bold1 ?? bold2) {
      push({ type: "strong", text: (bold1 ?? bold2)! });
    } else if (code !== undefined) {
      push({ type: "code", text: code });
    }
  }
  push({ type: "text", text: text.slice(at) });
  return out;
}

function cells(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

export function parseLiraMarkdown(source: string): LiraBlock[] {
  const text = source.slice(0, LIRA_MARKDOWN_MAX_CHARS).replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const blocks: LiraBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", content: parseInline(heading[1]!) });
      i += 1;
      continue;
    }

    // A table: a header row, a rule row, then body rows.
    if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]!)) {
      const head = cells(line);
      if (head.length <= MAX_TABLE_COLUMNS) {
        const rows: LiraInline[][][] = [];
        i += 2;
        while (i < lines.length && TABLE_ROW.test(lines[i]!)) {
          const row = cells(lines[i]!);
          rows.push(head.map((_, c) => parseInline(row[c] ?? "")));
          i += 1;
        }
        blocks.push({ type: "table", head: head.map((h) => parseInline(h)), rows });
        continue;
      }
    }

    if (BULLET.test(line) || NUMBERED.test(line)) {
      const numbered = !BULLET.test(line);
      const start = numbered ? Number(NUMBERED.exec(line)![1]) : 1;
      const items: string[] = [];
      while (i < lines.length && lines[i]!.trim() !== "") {
        const current = lines[i]!;
        const item = numbered ? NUMBERED.exec(current) : BULLET.exec(current);
        if (item) {
          items.push(numbered ? item[2]! : item[1]!);
        } else if (
          (numbered ? BULLET.test(current) : NUMBERED.test(current)) ||
          HEADING.test(current) ||
          TABLE_ROW.test(current)
        ) {
          break;
        } else if (items.length > 0) {
          // A wrapped line belongs to the item above it.
          items[items.length - 1] += ` ${current.trim()}`;
        }
        i += 1;
      }
      const parsed = items.map((item) => parseInline(item.trim()));
      blocks.push(
        numbered ? { type: "numbered", start, items: parsed } : { type: "bullets", items: parsed },
      );
      continue;
    }

    // A paragraph: lines up to a blank line or the start of another block.
    const paragraph: string[] = [];
    while (i < lines.length) {
      const current = lines[i]!;
      if (
        current.trim() === "" ||
        (paragraph.length > 0 &&
          (BULLET.test(current) ||
            NUMBERED.test(current) ||
            HEADING.test(current) ||
            TABLE_ROW.test(current)))
      ) {
        break;
      }
      paragraph.push(current.trim());
      i += 1;
    }
    blocks.push({ type: "paragraph", lines: paragraph.map((p) => parseInline(p)) });
  }
  return blocks;
}
