import "server-only";

import type { Metadata } from "next";
import { cache } from "react";

import { workerMessagesIn, type WorkerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { DEFAULT_WORDS, sayWith, type CompanyWords, type Say } from "@/lib/words";

import { readCompanyWords } from "./read-company-words";
import { getPageSession } from "./session";
import { lookupWorkerPageSession } from "./worker-session";

/**
 * The company's own words for a page (slice 12.5). Render only: it reads the page session, so
 * Server Actions and Route Handlers use read-company-words.ts instead
 * (tests/unit/identity/page-session-boundary.test.ts).
 */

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
