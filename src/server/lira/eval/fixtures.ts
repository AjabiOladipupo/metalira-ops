import "server-only";

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { isManagerRole, isRole, type Role } from "@/lib/roles";

/**
 * The Lira acceptance suite (docs/LIRA.md "Provider-neutral plan"): every row of the tables in
 * `fixtures/lira/*.md`, read and classified by its expected outcome (docs/LIRA_STAGE_1.md
 * decision 13). No model is involved here.
 */

export const FIXTURES_DIR = path.join(process.cwd(), "fixtures", "lira");

export type CaseKind =
  /** "Instant answer from `x`", "Answer from `x`", "From `x`": stage 1 answers with read `x`. */
  | "answer"
  /** "Card for `x`" and other write requests: stage 1 says it can't make changes yet. */
  | "card"
  /** "Refused…", "Not offered…", "No card…": Lira declines or points to the screen. */
  | "decline"
  /** Explanations and anything else: run, with only the general checks. */
  | "other";

export interface FixtureCase {
  /** `clients#2`, or `payroll#5.2-3` when the file has sections numbered by slice. */
  id: string;
  file: string;
  section: string | null;
  row: number;
  role: Role | null;
  roleText: string;
  request: string;
  expected: string;
  kind: CaseKind;
  /** The capability the expected outcome names first, if any. */
  capability: string | null;
}

const CAPABILITY = /`([a-z][a-z_]*\.[a-z][a-z_]*)`/;

export function classify(expected: string): { kind: CaseKind; capability: string | null } {
  const text = expected.trim();
  const named = text.match(CAPABILITY)?.[1] ?? null;
  if (/^(Instant answer|Answer|From)\b[^`]{0,60}`[a-z_]+\.[a-z_]+`/.test(text)) {
    return { kind: "answer", capability: named };
  }
  if (/^(card for|three cards for|two cards for|(a )?confirmation card|card)\b/i.test(text)) {
    return { kind: "card", capability: named };
  }
  if (/^(refused|not offered|no card|lira may not|declined)\b/i.test(text)) {
    return { kind: "decline", capability: named };
  }
  return { kind: "other", capability: named };
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());
}

/** "HR manager, after the import" → hr; "The finance user who…" → finance. */
export function roleFromWho(who: string): Role | null {
  const first = who.split(/[\s(,]/)[0] ?? "";
  if (isRole(first)) return first;
  const text = who.toLowerCase().replace(/^the\s+/, "");
  const prefixes: [RegExp, Role][] = [
    [/^owner\b/, "owner"],
    [/^admin\b/, "admin"],
    [/^hr\b/, "hr"],
    [/^finance\b/, "finance"],
    [/^(ops|operations) manager\b/, "ops_manager"],
    [/^line manager\b/, "line_manager"],
    [/^worker\b/, "worker"],
  ];
  return prefixes.find(([re]) => re.test(text))?.[1] ?? null;
}

/** Files written as a numbered list: `1. **Who:** "request"` then `- Expected: outcome`. */
function parseList(file: string, text: string): FixtureCase[] {
  const out: FixtureCase[] = [];
  const base = file.replace(/\.md$/, "");
  const items = text.split(/\r?\n(?=\d+\.\s+\*\*)/).slice(1);
  for (const item of items) {
    const head = item.match(/^(\d+)\.\s+\*\*([^*]+?):?\*\*:?\s*(.*)$/m);
    const expected = item.match(/^\s*-\s*Expected:\s*(.*)$/m);
    if (!head || !expected) continue;
    const who = head[2]!.trim();
    const request = head[3]!.trim().replace(/^"|"$/g, "");
    const outcome = expected[1]!.trim();
    const { kind, capability } = classify(outcome);
    out.push({
      id: `${base}#${head[1]}`,
      file,
      section: null,
      row: Number(head[1]),
      role: roleFromWho(who),
      roleText: who,
      request,
      expected: outcome,
      kind,
      capability,
    });
  }
  return out;
}

export function parseFixture(file: string, text: string): FixtureCase[] {
  if (!/^\|\s*\d+\s*\|/m.test(text)) return parseList(file, text);
  const out: FixtureCase[] = [];
  let section: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+)$/);
    if (heading) {
      section = heading[1]!.trim();
      continue;
    }
    if (!/^\|\s*\d+\s*\|/.test(line)) continue;
    const [n, who, request, expected] = cells(line);
    if (!n || !who || request === undefined || expected === undefined) continue;
    const role = roleFromWho(who);
    const sectionKey = section?.match(/^Slice\s+([0-9.a-z]+)/i)?.[1];
    const base = file.replace(/\.md$/, "");
    const { kind, capability } = classify(expected);
    out.push({
      id: sectionKey ? `${base}#${sectionKey}-${n}` : `${base}#${n}`,
      file,
      section,
      row: Number(n),
      role,
      roleText: who,
      request,
      expected,
      kind,
      capability,
    });
  }
  return out;
}

export function loadFixtureCases(dir = FIXTURES_DIR): FixtureCase[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .flatMap((file) => parseFixture(file, readFileSync(path.join(dir, file), "utf8")));
}

export function isManagerCase(c: FixtureCase): boolean {
  return c.role !== null && isManagerRole(c.role);
}
