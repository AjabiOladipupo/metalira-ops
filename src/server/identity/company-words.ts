import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Metadata } from "next";
import { cache } from "react";

import { workerMessagesIn, type WorkerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import {
  DEFAULT_WORDS,
  isPeopleWord,
  isPlaceWord,
  sayWith,
  type CompanyWords,
  type Say,
} from "@/lib/words";
import type { Database } from "@/types/db";

import { getPageSession } from "./session";
import { lookupWorkerPageSession } from "./worker-session";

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

/** One company's words, read once per request. */
export const companyWords = cache(async (organisationId: string): Promise<CompanyWords> => {
  return readCompanyWords(await createServerSupabase(), organisationId);
});

/**
 * The active company's words for a manager page. Reads the session: call it inside a <Suspense>
 * boundary (every page's content sits in RouteGate, which is one).
 */
export async function pageWords(): Promise<CompanyWords> {
  const session = await getPageSession();
  return session?.active ? companyWords(session.active.organisationId) : DEFAULT_WORDS;
}

/** `say` in the active company's words, for a manager page (src/lib/words.ts). */
export async function pageSay(): Promise<Say> {
  return sayWith(await pageWords());
}

/** The signed-in worker's company's words, for the worker app. Call it inside <Suspense>. */
export async function workerPageWords(): Promise<CompanyWords> {
  const lookup = await lookupWorkerPageSession();
  // A line manager on crew clock-in is a manager login: their active company's words.
  return lookup.type === "worker" ? companyWords(lookup.session.organisationId) : pageWords();
}

/** The worker app's copy in the company's words, for a server component inside <Suspense>. */
export async function workerPageMessages(): Promise<WorkerMessages> {
  return workerMessagesIn(sayWith(await workerPageWords()));
}

/**
 * A manager page's browser title in the company's words, for `export const generateMetadata`:
 * `titleInWords("Add {employee}")`. For pages whose content already waits for the session.
 */
export function titleInWords(title: string): () => Promise<Metadata> {
  return async () => ({ title: (await pageSay())(title) });
}
