import { parseInline, type LiraInline } from "@/lib/lira-markdown";

/**
 * A small reader for the legal documents (slice 9.3): `#` to `###` headings, paragraphs (wrapped
 * lines joined with a space), `-` bullet lists, `1.` numbered lists, `- [ ]` tick lists and pipe
 * tables. Inline bold, code and links come from Lira's safe reader (src/lib/lira-markdown.ts):
 * no HTML is ever produced, images become their text, and a link is kept only when its target
 * is one of `allowedLinks` (the app's own pages); any other link shows as its label.
 *
 * The texts are our own (docs/legal/), so this is about drawing them, not about distrust; it
 * still never injects HTML.
 */

export type LegalBlock =
  | { type: "heading"; level: 1 | 2 | 3; content: LiraInline[] }
  | { type: "paragraph"; content: LiraInline[] }
  | { type: "bullets"; items: LiraInline[][] }
  | { type: "numbered"; start: number; items: LiraInline[][] }
  | { type: "table"; head: LiraInline[][]; rows: LiraInline[][][] };

const HEADING = /^(#{1,3})[ \t]+(.+?)[ \t]*$/;
const BULLET = /^[ \t]*[-*][ \t]+(?:\[[ xX]\][ \t]+)?(.*)$/;
const NUMBERED = /^[ \t]*(\d{1,3})[.)][ \t]+(.*)$/;
const RULE_CELL = /^:?-{3,}:?$/;

function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

const isTableRow = (line: string) => {
  const t = line.trim();
  return t.length >= 2 && t.startsWith("|") && t.endsWith("|");
};
const isTableRule = (line: string) =>
  isTableRow(line) && cells(line).every((c) => RULE_CELL.test(c));
const startsBlock = (line: string) =>
  HEADING.test(line) || BULLET.test(line) || NUMBERED.test(line) || isTableRow(line);

export function parseLegalMarkdown(
  source: string,
  allowedLinks: readonly string[] = [],
): LegalBlock[] {
  const allowed: ReadonlySet<string> = new Set(allowedLinks);
  const inline = (t: string) => parseInline(t.trim(), allowed);
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: LegalBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1]!.length as 1 | 2 | 3,
        content: inline(heading[2]!),
      });
      i += 1;
      continue;
    }
    if (isTableRow(line) && i + 1 < lines.length && isTableRule(lines[i + 1]!)) {
      const head = cells(line);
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
    if (BULLET.test(line) || NUMBERED.test(line)) {
      const numbered = !BULLET.test(line);
      const pattern = numbered ? NUMBERED : BULLET;
      const start = numbered ? Number(NUMBERED.exec(line)![1]) : 1;
      const items: string[] = [];
      while (i < lines.length && lines[i]!.trim() !== "") {
        const current = lines[i]!;
        const item = pattern.exec(current);
        if (item) items.push(numbered ? item[2]! : item[1]!);
        else if (startsBlock(current)) break;
        else if (items.length > 0) items[items.length - 1] += ` ${current.trim()}`;
        i += 1;
      }
      const parsed = items.map((item) => inline(item));
      blocks.push(
        numbered ? { type: "numbered", start, items: parsed } : { type: "bullets", items: parsed },
      );
      continue;
    }
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      (paragraph.length === 0 || !startsBlock(lines[i]!))
    ) {
      paragraph.push(lines[i]!.trim());
      i += 1;
    }
    blocks.push({ type: "paragraph", content: inline(paragraph.join(" ")) });
  }
  return blocks;
}
