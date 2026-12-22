import "server-only";

import { createServerSupabase } from "@/lib/supabase/server";
import { plainSay, sayWith, type Say } from "@/lib/words";

import { readCompanyWords } from "./read-company-words";
import { getSession } from "./session";

/**
 * `say` in the active company's words for the note a Server Action answers with once it has saved
 * (slice 12.5). Refusals keep the app's words. Called after the change is made, so it never fails
 * the action: a read that doesn't work gives the app's own words. The worker
 * app's crew screens pass the company of the crew session they already checked.
 */
export async function actionSay(forCompany?: string): Promise<Say> {
  try {
    const organisationId = forCompany ?? (await getSession())?.active?.organisationId;
    if (!organisationId) return plainSay;
    return sayWith(await readCompanyWords(await createServerSupabase(), organisationId));
  } catch {
    return plainSay;
  }
}

/**
 * One note in the company's words: `await noteInWords("Marked done. The {employee} sees it.")`.
 * Never write (await actionSay()) as a template tag: the build drops the brackets round `await`
 * there, and the action fails after it has saved (tests/unit/words/covered-screens.test.ts).
 */
export async function noteInWords(note: string, forCompany?: string): Promise<string> {
  const say = await actionSay(forCompany);
  return say(note);
}
