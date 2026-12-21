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
 * - **Links only to screens the server named.** `[label](/app/...)` becomes a link only when the
 *   path is exactly one of the links the server sent with that answer (`allowedLinks`, the
 *   screens behind the tools Lira used), has no query string and passes `isSafeLiraHref`. Any
 *   other target (`https:`, `javascript:`, `//host`, `data:`, an app path the server didn't send)
 *   becomes its label as plain text (security review L1).
 * - **Linear time.** Each line is cut to `MAX_LINE_CHARS` before any pattern runs, and no pattern
 *   has two adjacent quantifiers over the same characters (security review M1: a heading pattern
 *   with `(.*?)\s*#*\s*$` was cubic on long runs of spaces). Trailing `#` and spaces of a heading
 *   are stripped in code; table rows and rules are recognised in code.
 *
 * Pure and isomorphic, so it is unit-tested without a browser (tests/unit/lira/markdown.test.tsx).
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
/** Each line is cut here before any pattern runs, so every match stays small. */
export const MAX_LINE_CHARS = 500;

const BULLET = /^[ \t]*[-*•][ \t]+(.*)$/;
const NUMBERED = /^[ \t]*(\d{1,3})[.)][ \t]+(.*)$/;
const HEADING = /^ {0,3}#{1,6}[ \t]+(.*)$/;
const RULE_CELL = /^:?-{3,}:?$/;

/** A heading's text without the optional closing `#`s and spaces, stripped without a pattern. */
function headingText(line: string): string | null {
  const m = HEADING.exec(line);
  if (!m) return null;
  let end = m[1]!.length;
  const text = m[1]!;
  while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) end -= 1;
  let hashes = end;
  while (hashes > 0 && text[hashes - 1] === "#") hashes -= 1;
  // Closing hashes count only after a space (or when the whole text is hashes).
  if (hashes < end && (hashes === 0 || text[hashes - 1] === " " || text[hashes - 1] === "\t")) {
    end = hashes;
    while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) end -= 1;
  }
  return text.slice(0, end);
}

function isTableRow(line: string): boolean {
  const t = line.trim();
  return t.length >= 2 && t.startsWith("|") && t.endsWith("|");
}

function isTableRule(line: string): boolean {
  const t = line.trim();
  if (!t.includes("-") || !t.includes("|")) return false;
  const parts = cells(t);
  return parts.length > 0 && parts.every((c) => RULE_CELL.test(c));
}

const NO_LINKS: ReadonlySet<string> = new Set();

/** A check that a link target is one of the app's own paths (Lira's: `/app/` only). */
export type SafeHref = (href: string) => boolean;

/** Only a path the server sent with this answer, exactly, with no query string. */
function isAllowedLink(target: string, allowed: ReadonlySet<string>, isSafe: SafeHref): boolean {
  return allowed.has(target) && !target.includes("?") && isSafe(target);
}

/** `**bold**`, `` `code` ``, `[label](target)` and `![alt](src)`, in one pass. */
const INLINE =
  /(!?)\[([^\]\n]{0,200})\]\(([^)\s]{0,500})(?:\s+"[^"\n]*")?\)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|`([^`\n]+)`/g;

export function parseInline(
  text: string,
  allowedLinks: ReadonlySet<string> = NO_LINKS,
  /** Slice 11.4: the help pages also link the worker app's own `/m/` paths. */
  isSafeHref: SafeHref = isSafeLiraHref,
): LiraInline[] {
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
      else if (target && isAllowedLink(target, allowedLinks, isSafeHref)) {
        push({ type: "link", href: target, text: label });
      } else push({ type: "text", text: label });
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

export function parseLiraMarkdown(
  source: string,
  allowedLinks: readonly string[] = [],
  isSafeHref: SafeHref = isSafeLiraHref,
): LiraBlock[] {
  const allowed: ReadonlySet<string> = new Set(allowedLinks);
  const inline = (t: string) => parseInline(t, allowed, isSafeHref);
  const text = source.slice(0, LIRA_MARKDOWN_MAX_CHARS).replace(/\r\n?/g, "\n");
  const lines = text.split("\n").map((l) => l.slice(0, MAX_LINE_CHARS));
  const blocks: LiraBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    const heading = headingText(line);
    if (heading !== null) {
      blocks.push({ type: "heading", content: inline(heading) });
      i += 1;
      continue;
    }

    // A table: a header row, a rule row, then body rows.
    if (isTableRow(line) && i + 1 < lines.length && isTableRule(lines[i + 1]!)) {
      const head = cells(line);
      if (head.length <= MAX_TABLE_COLUMNS) {
        const rows: LiraInline[][][] = [];
        i += 2;
        while (i < lines.length && isTableRow(lines[i]!)) {
          const row = cells(lines[i]!);
          rows.push(head.map((_, c) => inline(row[c] ?? "")));
          i += 1;
        }
        blocks.push({ type: "table", head: head.map((h) => inline(h)), rows });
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
          isTableRow(current)
        ) {
          break;
        } else if (items.length > 0) {
          // A wrapped line belongs to the item above it.
          items[items.length - 1] += ` ${current.trim()}`;
        }
        i += 1;
      }
      const parsed = items.map((item) => inline(item.trim()));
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
            isTableRow(current)))
      ) {
        break;
      }
      paragraph.push(current.trim());
      i += 1;
    }
    blocks.push({ type: "paragraph", lines: paragraph.map((p) => inline(p)) });
  }
  return blocks;
}
