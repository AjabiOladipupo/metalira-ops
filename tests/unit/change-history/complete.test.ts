/**
 * Slice 2.6b: every event the app's own code writes to the log has plain words. The events database
 * functions write, and the audited tables, are checked in tests/rls/change-history.test.ts.
 */
import { describe, expect, it } from "vitest";

import { EVENTS, HISTORY_FIELDS, PARTS, WRITTEN_BY_APP } from "@/lib/change-history/words";
import { plainSay } from "@/lib/words";

import { sourceFiles } from "../helpers/source-files";

describe("change history words", () => {
  it("cover every event written in src/server", () => {
    const missing: string[] = [];
    let found = 0;
    for (const { file, text } of sourceFiles()) {
      if (!file.startsWith("src/server/")) continue;
      // `action: "people.exported", entity: "workers"`, in any order of lines between.
      for (const [, action] of text.matchAll(
        /\baction:\s*"([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+)",\s*entity\s*[:,]/g,
      )) {
        found += 1;
        if (!(action! in EVENTS && action! in WRITTEN_BY_APP)) missing.push(`${file}: ${action}`);
      }
    }
    expect(found).toBeGreaterThan(40);
    expect(
      missing,
      "Add it to EVENTS and WRITTEN_BY_APP in src/lib/change-history/words.ts",
    ).toEqual([]);
  });

  it("read as sentences, with the company's words filled in", () => {
    for (const [action, { did }] of Object.entries(EVENTS)) {
      expect(plainSay(did), action).toMatch(/^[a-z][^{}_]+[^.\s]$/);
    }
    for (const [name, words] of Object.entries(PARTS)) {
      for (const text of [words.thing, words.added, words.changed, words.removed]) {
        if (text) expect(plainSay(text), name).toMatch(/^[a-z][^{}]+[^.\s]$/);
      }
    }
  });

  it("never list a private field, so its value is never shown", () => {
    const PRIVATE =
      /^(phone|email|address|billing_address|landmark|next_of_kin_.*|tin|tax_state|pfa_name|account_.*|bank_code|body|notes?|details|description|subject|resolution_note|decision_note|annual_rent_declared_kobo|.*_path|file_name|invoice_email|rc_number|account_last4|number_last4)$/;
    for (const [name, words] of Object.entries(PARTS)) {
      expect(
        words.fields?.split(" ").filter((f) => PRIVATE.test(f)),
        name,
      ).toEqual([]);
    }
    for (const [name, words] of Object.entries(EVENTS)) {
      expect(
        (words.fields ?? "").split(" ").filter((f) => PRIVATE.test(f)),
        name,
      ).toEqual([]);
    }
    // They do have a label, so the change itself is still told.
    for (const field of ["phone", "email", "address", "tin", "billing_address", "notes"]) {
      expect(field in HISTORY_FIELDS, field).toBe(true);
    }
  });
});
