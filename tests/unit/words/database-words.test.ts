/**
 * The database's own refusals (slice 13.3's words): old-words.test.ts reads the app's files, not the
 * migrations, so a refusal shown as the database wrote it could still say "roster". Every sentence a
 * migration raises must come out of `inAppWords` without an old word, and each way one reaches a
 * person goes through it.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { PostgrestError } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { inAppWords } from "@/lib/db-words";
import { MutationError } from "@/server/identity/mutate";
import { fromRosterDbError } from "@/server/workforce/roster";

import { ROOT } from "../helpers/source-files";
import { OLD_WORDS } from "./old-words";

const dir = path.join(ROOT, "supabase/migrations");
const raised = new Set(
  readdirSync(dir).flatMap((name) =>
    [
      ...readFileSync(path.join(dir, name), "utf8").matchAll(/raise exception\s+'((?:[^']|'')*)'/g),
    ].map((m) => m[1]!.replaceAll("''", "'")),
  ),
);
const old = [...raised].filter((text) => OLD_WORDS.test(text));

const said = (code: string, message: string): string => {
  try {
    fromRosterDbError({ code, message, details: "", hint: "", name: "" } as PostgrestError);
  } catch (error) {
    return (error as Error).message;
  }
};

describe("the database's own refusals", () => {
  it("hold old words, and none after inAppWords", () => {
    expect(old.length).toBeGreaterThan(20);
    expect(old.map(inAppWords).filter((text) => OLD_WORDS.test(text))).toEqual([]);
  });

  it("are left as they are when they have no old word", () => {
    expect([...raised].filter((t) => !OLD_WORDS.test(t) && inAppWords(t) !== t)).toEqual([]);
  });

  it("reach a person in the app's words", () => {
    expect(said("MLRS6", "This day has passed and its roster can't change.")).toBe(
      "This day has passed and its rota can't change.",
    );
    // Whose rota it is must not be lost to the general line.
    expect(said("42501", "You can change only your team's office rosters. Ask HR.")).toBe(
      "You can change only your team's office rotas. Ask HR.",
    );
    expect(said("42501", "something else")).toBe("Your role can't change rotas.");
    const field = "This punch is incomplete.";
    expect(new MutationError("invalid", field, { at: field }).fieldErrors).toEqual({
      at: "This clock-in is incomplete.",
    });
  });
});
