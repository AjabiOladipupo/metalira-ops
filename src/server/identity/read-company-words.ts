import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { DEFAULT_WORDS, isPeopleWord, isPlaceWord, type CompanyWords } from "@/lib/words";
import type { Database } from "@/types/db";

/**
 * Slice 12.5: the words a company chose for its premises and its people (docs/PHASE_12.md "12.5").
 * Read per request, for the company of the signed-in session, under row-level security, and never
 * kept between requests: a page always speaks in the words of the company it shows.
 *
 * Read on its own and never allowed to fail a page (as Simple mode is): a deploy that reaches
 * production before the migration, or a row that can't be read, shows the app's own words.
 */
export async function readCompanyWords(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<CompanyWords> {
  try {
    const { data, error } = await supabase
      .from("organisations")
      .select("billing_enabled, place_word, people_word")
      .eq("id", organisationId)
      .maybeSingle();
    if (error || !data) return DEFAULT_WORDS;
    return {
      place: isPlaceWord(data.place_word) ? data.place_word : null,
      people: isPeopleWord(data.people_word) ? data.people_word : null,
      clientSites: data.billing_enabled !== false,
    };
  } catch {
    return DEFAULT_WORDS;
  }
}
