import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import baseline from "./overload-baseline.json";

import {
  OVERLOADED_REFUSALS,
  PERMISSION_REFUSALS,
  REFUSALS,
  REFUSALS_NEVER_SHOWN,
  plainRefusal,
  refusalCodeOf,
  refusalMessage,
  refusalText,
} from "@/lib/refusals";

const MIGRATIONS = path.resolve(__dirname, "../../../supabase/migrations");

function migrationSql(): string {
  return readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(path.join(MIGRATIONS, file), "utf8"))
    .join("\n");
}

/** Codes the database raises: `using errcode = 'MLxxx'`, or a checklist's `'code', 'MLxxx'`. */
function raisedCodes(sql: string): string[] {
  const codes = new Set<string>();
  for (const match of sql.matchAll(/errcode\s*=\s*'(ML[A-Z0-9]{3})'/gi)) {
    codes.add(match[1]!.toUpperCase());
  }
  for (const match of sql.matchAll(/'code'\s*,\s*'(ML[A-Z0-9]{3})'/g)) codes.add(match[1]!);
  return [...codes].sort();
}

interface Raise {
  fn: string;
  words: Set<string>;
}

/**
 * Every place a code is raised: the function it sits in (nearest `create function` above it) and
 * the words of its message. Messages built from several strings are joined; a message made at
 * run time (`raise exception '%', ...`) has only its literal pieces, so it never looks different
 * from itself.
 */
function raisesByCode(): Map<string, Raise[]> {
  const out = new Map<string, Raise[]>();
  for (const file of readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(path.join(MIGRATIONS, file), "utf8");
    const fns = [...sql.matchAll(/create\s+(?:or\s+replace\s+)?function\s+([a-z_."]+)\s*\(/gi)].map(
      (m) => ({
        at: m.index ?? 0,
        name: m[1]!.replace(/"/g, "").replace(/^(public|private)\./, ""),
      }),
    );
    const raise =
      /raise\s+exception\s+((?:'(?:[^']|'')*'\s*(?:\|\|\s*)?)+)(?:,[^;]*?)?\s*using\s+(?:[^;]*?)errcode\s*=\s*'(ML[A-Z0-9]{3})'/gis;
    for (const m of sql.matchAll(raise)) {
      let fn = `(outside a function: ${file})`;
      for (const f of fns) {
        if (f.at < (m.index ?? 0)) fn = f.name;
        else break;
      }
      const words = new Set(
        [...m[1]!.matchAll(/'((?:[^']|'')*)'/g)]
          .map((x) => x[1]!)
          .join("")
          .toLowerCase()
          .replace(/[^a-z ]+/g, " ")
          .split(/\s+/)
          .filter((w) => w.length > 3),
      );
      const list = out.get(m[2]!) ?? [];
      list.push({ fn, words });
      out.set(m[2]!, list);
    }
  }
  return out;
}

function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared += 1;
  return shared / (a.size + b.size - shared || 1);
}

/**
 * Codes raised from two different functions whose messages share almost no words: the ones that
 * may mean different things in different features. A mechanical guess, not a proof.
 */
function overloadCandidates(): string[] {
  const out: string[] = [];
  for (const [code, raises] of raisesByCode()) {
    let least = 1;
    for (let i = 0; i < raises.length; i += 1) {
      for (let j = i + 1; j < raises.length; j += 1) {
        if (raises[i]!.fn !== raises[j]!.fn)
          least = Math.min(least, overlap(raises[i]!.words, raises[j]!.words));
      }
    }
    if (least < 0.3) out.push(code);
  }
  return out.sort();
}

describe("plain refusals (slice 11.0)", () => {
  const sql = migrationSql();
  const raised = raisedCodes(sql);

  it("finds the refusals the database raises", () => {
    expect(raised.length).toBeGreaterThan(700);
  });

  it("has an entry for every ML code raised in supabase/migrations", () => {
    const missing = raised.filter((code) => !REFUSALS[code] && !REFUSALS_NEVER_SHOWN[code]);
    expect(missing, `Add plain words for: ${missing.join(", ")} in src/lib/refusal-text`).toEqual(
      [],
    );
  });

  it("explains every code left out of the map", () => {
    for (const [code, reason] of Object.entries(REFUSALS_NEVER_SHOWN)) {
      expect(reason.length, code).toBeGreaterThan(10);
      expect(REFUSALS[code], `${code} is both listed and written`).toBeUndefined();
    }
  });

  it("has no entry for a code nothing raises", () => {
    // A server-raised or checklist code may be named only in code or comments.
    const src = readdirSync(path.resolve(__dirname, "../../../src"), { recursive: true })
      .map(String)
      .filter((file) => /\.(ts|tsx)$/.test(file) && !file.startsWith("lib/refusal-text"))
      .map((file) => readFileSync(path.resolve(__dirname, "../../../src", file), "utf8"))
      .join("\n");
    const stale = Object.keys(REFUSALS).filter(
      (code) => !sql.includes(code) && !src.includes(code),
    );
    expect(stale).toEqual([]);
  });

  it("gives every entry a why and a next step, in plain words", () => {
    for (const [code, [why, who, next]] of Object.entries(REFUSALS)) {
      expect(code, code).toMatch(/^ML[A-Z0-9]{3}$/);
      expect(why.trim().length, `${code} why`).toBeGreaterThan(8);
      expect(next.trim().length, `${code} next`).toBeGreaterThan(3);
      for (const text of [why, who, next]) {
        expect(text, `${code} has a placeholder`).not.toMatch(/%[sdiL]|\{|\}|\$\d/);
        expect(text, `${code} has an emoji`).not.toMatch(/\p{Extended_Pictographic}/u);
        expect(text, `${code} is not sentence case`).not.toMatch(/^[a-z]/);
        // Never a UUID or a long number: the words must not carry a record.
        expect(text, `${code} carries an id`).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
      }
    }
  });

  it("marks every code written for several meanings, and the marker is true", () => {
    const places = raisesByCode();
    const markers = Object.entries(OVERLOADED_REFUSALS);
    expect(markers.length).toBeGreaterThan(5);
    for (const [code, causes] of markers) {
      expect(REFUSALS[code], `${code} has no entry`).toBeDefined();
      expect(causes.length, `${code} names no causes`).toBeGreaterThan(10);
      const here = places.get(code) ?? [];
      expect(here.length, `${code} is raised in only one place`).toBeGreaterThan(1);
    }
  });

  it("keeps a code that means different things in different functions on a decision", () => {
    // A code raised from different functions with different messages either is marked
    // overloaded (neutral words, above) or sits on the baseline of codes nobody has judged yet.
    // The baseline only shrinks: a new such code must be reviewed and marked; a fixed one leaves.
    const candidates = new Set(overloadCandidates());
    const undecided = [...candidates].filter(
      (code) => !(code in OVERLOADED_REFUSALS) && !baseline.unreviewed.includes(code),
    );
    expect(
      undecided,
      `Raised for different meanings: write neutral words and add to OVERLOADED_REFUSALS: ${undecided.join(", ")}`,
    ).toEqual([]);
    const gone = baseline.unreviewed.filter((code) => !candidates.has(code));
    expect(
      gone,
      `No longer a candidate, remove from overload-baseline.json: ${gone.join(", ")}`,
    ).toEqual([]);
  });

  it("lists permission refusals that exist", () => {
    for (const code of PERMISSION_REFUSALS) {
      expect(REFUSALS[code], `${code} has no entry`).toBeDefined();
    }
  });

  it("joins the parts into one sentence list", () => {
    expect(plainRefusal("MLBF8")).toEqual({
      why: "You prepared or changed this run, so you can't release it.",
      who: "An owner, a super admin or someone in Finance who didn't prepare it, or enter its workers' rent or tax records.",
      next: "Ask them to release it.",
    });
    expect(refusalText("MLBF8")).toBe(
      "You prepared or changed this run, so you can't release it. An owner, a super admin or someone in Finance who didn't prepare it, or enter its workers' rent or tax records. Ask them to release it.",
    );
    // No "who": two parts only, each ending in a full stop.
    expect(refusalText("MLBF9")).toBe(
      "The bank file wasn't stored. Try again. If it keeps failing, contact support.",
    );
  });

  it("keeps the generic sentence for an unknown code", () => {
    expect(plainRefusal("MLZZZ")).toBeNull();
    expect(refusalText(undefined)).toBeNull();
    expect(refusalMessage("MLZZZ")).toBe("The change was not saved.");
    expect(refusalMessage("MLZZZ", "Something else.")).toBe("Something else.");
  });

  it("keeps deliberately generic refusals generic", () => {
    // A link that can't be used, and a company that isn't there, say nothing about a record.
    expect(refusalText("MLMSE")).toBe("This link can't be used. Ask the sender for a new link.");
    expect(refusalText("MLPAI")).toBe(
      "There is no company with that link. Go back to the customer list.",
    );
  });

  it("finds the code on an error or down its cause chain", () => {
    expect(refusalCodeOf({ code: "MLPRE" })).toBe("MLPRE");
    expect(refusalCodeOf(new Error("x", { cause: { code: "MLBF8" } }))).toBe("MLBF8");
    expect(refusalCodeOf({ code: "42501" })).toBeNull();
    expect(refusalCodeOf(null)).toBeNull();
  });
});
