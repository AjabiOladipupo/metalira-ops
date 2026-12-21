import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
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

  it("joins the parts into one sentence list", () => {
    expect(plainRefusal("MLBF8")).toEqual({
      why: "You prepared or changed this run, so you can't release it.",
      who: "An owner, a super admin or someone in Finance who didn't prepare it.",
      next: "Ask them to release it.",
    });
    expect(refusalText("MLBF8")).toBe(
      "You prepared or changed this run, so you can't release it. An owner, a super admin or someone in Finance who didn't prepare it. Ask them to release it.",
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
