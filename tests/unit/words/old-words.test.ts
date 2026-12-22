/**
 * One set of words (slice 13.3): no screen, refusal, email, PDF, help page, marketing page or answer
 * of Lira's uses a word the app has dropped. Database names, codes, web addresses, tool names, stored
 * keys and file columns keep theirs and are not read here. A failure names the word to use instead.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { textsIn } from "../helpers/shown-text";
import { ROOT, sourceFiles } from "../helpers/source-files";

/** The old word, and what to write instead. */
const OLD: readonly (readonly [RegExp, string])[] = [
  [/\brosters?\b/i, `"rota"`],
  [/\b(un)?rostered\b/i, `"on the rota" (or "rota hours", "rota days")`],
  [/\brostering\b/i, `"planning the rota"`],
  [/\bpunch(es|ed|ing)?\b/i, `"clock-in" or "clock-out"`],
  [/\bwork units?\b/i, `"approved work" or "approved days"`],
  [/\bunbilled\b/i, `"Ready to bill" (the page) or "work not yet billed"`],
  [/\bcollections\b/i, `"Money in" (the page) or "payments"`],
  [/\bmapping incomplete\b/i, `"Not mapped yet"`],
  [/\bcoming soon\b/i, `nothing: leave it out until it works`],
  [/\bphase \d+\b/i, `what the app does, not our build plan`],
];
const ANY = new RegExp(OLD.map(([re]) => re.source).join("|"), "i");

/** Text that keeps an old word, by its exact words, with the reason. Keep this short. */
const KEPT: Record<string, string> = {
  "Our contracts or handbook state that unapproved days off on a rotation are deducted at monthly gross × days ÷ rostered working days":
    "The statement a company confirms, checked by the employment lawyer; stored with each answer.",
  "Last punch": "A column of the attendance CSV: people's own sheets read it by name.",
  "- data/punch-locations.csv: where each clock-in and clock-out was made.":
    "The name of a file in the company export.",
  "Payments (payments.csv, collections-by-month-and-client.csv) and the VAT report: your role doesn't read payments.":
    "The name of a file in the accountant pack.",
  '- Say the app\'s words: "rota" (not roster), "clock-in" and "clock-out" (not punch), "approved work" (not work unit), "Ready to bill" (not unbilled work) and "Money in" (not collections). People and tool results may still use the old words: take them as the same thing.':
    "Tells Lira which words not to say.",
  '- Say "rota" (not roster) and "clock-in" or "clock-out" (not punch). People and tool results may still use the old words: take them as the same thing.':
    "Tells the worker app's Lira which words not to say.",
  "work units": "Names a table in the server's log when a read fails.",
};

const advice = (text: string) =>
  OLD.filter(([re]) => re.test(text))
    .map(([re, use]) => `"${text.match(re)![0]}": write ${use}`)
    .join("; ");

function sentence(where: string, text: string) {
  return `${where} "${text.slice(0, 120)}" -> ${advice(text)}`;
}

describe("the old words", () => {
  it("are in nothing a person reads", { timeout: 60_000 }, () => {
    const kept = new Set<string>();
    const wrong: string[] = [];
    for (const { file, text } of sourceFiles()) {
      // Generated help is read from its pages below; database types are never shown.
      if (!/^src\/.*\.tsx?$/.test(file) || /\.generated\.ts$|\.test\.ts$/.test(file)) continue;
      if (file.startsWith("src/types/")) continue;
      // The one old name a page once printed in two halves: `Work ${n === 1 ? "Unit" : "Units"}`.
      if (/"Units?"\s*:\s*"Units?"/.test(text)) wrong.push(sentence(file, "Work Units"));
      if (!ANY.test(text)) continue;
      for (const found of textsIn(file, text, ANY)) {
        if (!ANY.test(found.text)) continue;
        if (found.text in KEPT) kept.add(found.text);
        else wrong.push(sentence(`${found.file}:${found.line}`, found.text));
      }
    }
    expect(wrong).toEqual([]);
    // A kept text that is gone leaves the list too.
    expect(Object.keys(KEPT).filter((k) => !kept.has(k))).toEqual([]);
  });

  it("are in no help page (old addresses keep working)", () => {
    const wrong: string[] = [];
    const dir = path.join(ROOT, "content/help");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".md"))) {
      readFileSync(path.join(dir, name), "utf8")
        .split("\n")
        .forEach((line, i) => {
          // Web addresses: a link's target, and the page's own list of screens.
          const shown = /^screens:/.test(line) ? "" : line.replace(/\]\([^)]*\)/g, "]");
          if (ANY.test(shown)) wrong.push(sentence(`content/help/${name}:${i + 1}`, shown));
        });
    }
    expect(wrong).toEqual([]);
  });

  it("are caught, with the word to use instead", () => {
    const page = `export const X = () => <p title="Publish roster">3 punches · {n} Work Units</p>;`;
    const texts = textsIn("x.tsx", page, ANY).map((f) => advice(f.text));
    expect(texts.join("; ")).toContain(`"roster": write "rota"`);
    expect(texts.join("; ")).toContain(`"punches": write "clock-in" or "clock-out"`);
    expect(texts.join("; ")).toContain(`"Work Units": write "approved work"`);
    // Codes, addresses and columns are not text.
    const code = `const a = ["roster.week", "roster_publications", "/app/unbilled"]; q.select("id, work_units(id)");`;
    expect(textsIn("x.ts", code, ANY).filter((f) => ANY.test(f.text))).toEqual([]);
  });
});
