/**
 * A page is called what the menu calls it (slice 13.3): its browser title and its heading are the
 * menu's name, and so are Lira's links to it. What a page says today ("3 timesheets to decide") comes
 * under the heading.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  BANK_STATEMENTS_NAV_ITEM,
  CHAT_NAV_ITEM,
  MY_HOURS_NAV_ITEM,
  MY_LEAVE_NAV_ITEM,
  MY_PAY_NAV_ITEM,
  MY_TIME_NAV_ITEM,
  NAV_ITEMS,
  REPORTS_NAV_ITEM,
  SALARY_PAYMENTS_NAV_ITEM,
} from "@/lib/nav";
import { plainSay } from "@/lib/words";
import { LIRA_LINKS } from "@/server/lira/links";

import { ROOT } from "../helpers/source-files";

const ITEMS = [
  ...NAV_ITEMS,
  REPORTS_NAV_ITEM,
  BANK_STATEMENTS_NAV_ITEM,
  CHAT_NAV_ITEM,
  SALARY_PAYMENTS_NAV_ITEM,
  MY_TIME_NAV_ITEM,
  MY_HOURS_NAV_ITEM,
  MY_LEAVE_NAV_ITEM,
  MY_PAY_NAV_ITEM,
];

/** Pages whose heading is something else, and why. */
const OTHER_HEADING: Record<string, string> = {
  "/app": "Home greets the person; its title is Home.",
};

const folder = (href: string) => path.join(ROOT, "src/app", href);

/** The page and its own components, not the pages below it. */
function sourceOf(href: string): string {
  const parts = [readFileSync(path.join(folder(href), "page.tsx"), "utf8")];
  const own = path.join(folder(href), "_components");
  if (existsSync(own))
    for (const name of readdirSync(own).filter((n) => n.endsWith(".tsx")))
      parts.push(readFileSync(path.join(own, name), "utf8"));
  return parts.join("\n");
}

const said = (re: RegExp, text: string) => [...text.matchAll(re)].map((m) => plainSay(m[1]!));

describe("page names", () => {
  it.each(ITEMS.map((i) => [i.href, i.label] as const))("%s is titled %s", (href, label) => {
    const page = readFileSync(path.join(folder(href), "page.tsx"), "utf8");
    const titles = [
      ...said(/export const metadata: Metadata = \{ title: "([^"]+)" \}/g, page),
      ...said(/titleInWords\("([^"]+)"\)/g, page),
      ...(page.match(/generateMetadata\(\)[\s\S]*?\n\}/)?.[0].match(/(?<=")[A-Z][^"]+(?=")/g) ??
        []),
    ];
    expect(titles).toContain(label);
    if (href in OTHER_HEADING) return;
    const source = sourceOf(href);
    const headings = [
      ...said(/<PageHeader\b[^>]*?\btitle="([^"]+)"/g, source),
      ...said(/<PageHeader\b[^>]*?\btitle=\{say\("([^"]+)"\)\}/g, source),
      ...said(/<h1[^>]*>\s*([^<{]+?)\s*<\/h1>/g, source),
    ];
    // A heading read from the menu itself can't differ from it.
    const fromMenu =
      /\btitle=\{(?:item|MY_[A-Z]+_NAV_ITEM|findNavItem\("[^"]+"\)|[a-z]+Item)\.label\}/.test(
        source,
      );
    if (!fromMenu) expect(headings).toContain(label);
    // Every other name it may show belongs to the page's other states, never an old name.
    expect(headings.join(" ")).not.toMatch(/roster|unbilled|collections/i);
  });

  it("are what Lira's links say", () => {
    const wrong = Object.entries(LIRA_LINKS).flatMap(([read, link]) => {
      const item = ITEMS.find((i) => i.href === link.href);
      // "Clients and contracts" says which part of Clients.
      return !item ||
        link.label.startsWith(item.label) ||
        item.href === SALARY_PAYMENTS_NAV_ITEM.href
        ? []
        : [`${read}: ${link.label}, but the menu says ${item.label}`];
    });
    expect(wrong).toEqual([]);
  });
});
