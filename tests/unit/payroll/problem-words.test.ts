/** Slice 13.2: the database's refusals about problems, in the screens' words. */
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { problemWords } from "@/lib/payroll/problem-words";

describe("problemWords", () => {
  it("keeps the counts", () => {
    expect(problemWords("1 blocking anomaly must be fixed before submitting.")).toBe(
      "Fix 1 under Must fix before submitting.",
    );
    expect(problemWords("Acknowledge 12 more anomalies before submitting.")).toBe(
      "Check 12 more under Please check before submitting.",
    );
  });

  it("leaves every other refusal as it is", () => {
    expect(problemWords("Only a draft is submitted.")).toBe("Only a draft is submitted.");
  });

  it("covers every payroll refusal in the migrations that says anomaly", () => {
    const dir = "supabase/migrations";
    const said = new Set<string>();
    for (const file of readdirSync(dir)) {
      const sql = readFileSync(`${dir}/${file}`, "utf8");
      for (const m of sql.matchAll(/raise exception '((?:[^']|'')*nomal(?:[^']|'')*)'/gi)) {
        said.add(m[1]!.replace(/''/g, "'"));
      }
    }
    // The engine's own guards ("An anomaly names no worker.") never answer something a person did.
    for (const text of said) if (text.startsWith("An anomaly ")) said.delete(text);
    expect(said.size).toBeGreaterThan(2);
    for (const text of said) expect(problemWords(text), text).not.toMatch(/anomal|acknowledg/i);
  });
});
