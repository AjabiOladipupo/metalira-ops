import "server-only";

import { z } from "zod";

import { refusalText } from "@/lib/refusals";
import {
  PEOPLE_WORDS,
  PLACE_WORDS,
  WORD_SETTERS,
  type PeopleWord,
  type PlaceWord,
} from "@/lib/words";

import { MutationError, type MutationSpec } from "./mutate";

/**
 * Slice 12.5: what the company calls its premises and its people (docs/PHASE_12.md "12.5";
 * migration 20261231100000_place_words.sql). An owner, a super admin or an admin picks from fixed
 * lists in Settings, Company; null is the app's own words. Audited as company.words_changed. It
 * changes how screens read and never a rule, a check or a permission. Never through Lira (MLWO0).
 */

export const setCompanyWordsSchema = z.object({
  place: z.enum(PLACE_WORDS, "Choose a word from the list.").nullable(),
  people: z.enum(PEOPLE_WORDS, "Choose a word from the list.").nullable(),
});

export const setCompanyWordsSpec: MutationSpec<
  typeof setCompanyWordsSchema,
  { place: PlaceWord | null; people: PeopleWord | null; changed: boolean }
> = {
  area: "settings",
  schema: setCompanyWordsSchema,
  roles: WORD_SETTERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_company_words", {
      p_organisation_id: organisationId,
      // Left out is null: the app's own words.
      p_place_word: data.place ?? undefined,
      p_people_word: data.people ?? undefined,
    });
    if (error) {
      if (error.code === "42501") {
        throw new MutationError("forbidden", "Only an owner or an admin changes this.");
      }
      if (error.code === "MLAR1" || error.code === "MLWO0") {
        throw new MutationError("forbidden", refusalText(error.code) ?? error.message);
      }
      if (error.code === "22023") throw new MutationError("invalid", error.message);
      const plain = refusalText(error.code);
      if (plain) throw new MutationError("invalid", plain);
      throw new Error(`Could not save the company's words (${error.code})`);
    }
    const row = (saved ?? {}) as { changed?: boolean };
    return { ...data, changed: row.changed === true };
  },
};
