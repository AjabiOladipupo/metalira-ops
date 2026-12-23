import "server-only";

import { z } from "zod";

import { refusalText } from "@/lib/refusals";
import {
  PEOPLE_WORDS,
  PLACE_WORDS,
  WORD_SETTERS,
  isPeopleWord,
  isPlaceWord,
  type PeopleWord,
  type PlaceWord,
} from "@/lib/words";

import { MutationError, type MutationSpec } from "./mutate";

/**
 * Slice 12.5: what the company calls its premises and its people (docs/PHASE_12.md "12.5";
 * migration 20261231100000_place_words.sql). An owner, a super admin or an admin picks from fixed
 * lists in Settings, App and features; null is the app's own words, and
 * a word left out stays as it is (only what the person changed is saved). Audited as company.words_changed. It
 * changes how screens read and never a rule, a check or a permission. Never through Lira (MLWO0).
 */

export const setCompanyWordsSchema = z
  .strictObject({
    place: z.enum(PLACE_WORDS, "Choose a word from the list.").nullable().optional(),
    people: z.enum(PEOPLE_WORDS, "Choose a word from the list.").nullable().optional(),
  })
  .refine((d) => d.place !== undefined || d.people !== undefined, "Choose a word from the list.");

/** What the function takes: left out leaves the word as it is, "default" is the app's own. */
const change = (word: string | null | undefined) => (word === null ? "default" : word);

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
      p_place_word: change(data.place),
      p_people_word: change(data.people),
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
    const row = (saved ?? {}) as { place_word?: unknown; people_word?: unknown; changed?: boolean };
    return {
      place: isPlaceWord(row.place_word) ? row.place_word : null,
      people: isPeopleWord(row.people_word) ? row.people_word : null,
      changed: row.changed === true,
    };
  },
};
