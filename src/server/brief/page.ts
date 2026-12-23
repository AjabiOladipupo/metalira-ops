import "server-only";

import { cache } from "react";

import type { Brief, BriefState } from "@/lib/brief";
import { errorSummary } from "@/lib/observability/scrub";
import { createServerSupabase } from "@/lib/supabase/server";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import { lookupWorkerPageSession } from "@/server/identity/worker-session";
import { lookupWorkerAttendance } from "@/server/workforce/my-attendance";

import { loadManagerBrief } from "./manager";
import { loadBriefState } from "./state";
import { within } from "./within";
import { loadWorkerBrief } from "./worker";

/**
 * Render only (slice ML.1): the morning brief as a page draws it, for the person signed in. Each
 * asks for their state once a request, however many parts of the page want it. A failed read is
 * null: Home and the chat list then leave the brief out, and its own page says so.
 */
export interface PageBrief {
  userId: string;
  organisationId: string;
  name: string | null;
  state: BriefState;
}

async function stateFor(
  userId: string,
  organisationId: string,
  name: string | null,
): Promise<PageBrief | null> {
  try {
    const supabase = await createServerSupabase();
    const state = await within(() => loadBriefState(supabase, organisationId));
    return { userId, organisationId, name, state };
  } catch (error) {
    console.error("brief.state_failed:", errorSummary(error));
    return null;
  }
}

export const managerPageBrief = cache(async (): Promise<PageBrief | null> => {
  const session = await getPageSession();
  return session?.active
    ? stateFor(session.user.id, session.active.organisationId, session.user.fullName)
    : null;
});

export const workerPageBrief = cache(async (): Promise<PageBrief | null> => {
  const lookup = await lookupWorkerPageSession();
  return lookup.type === "worker"
    ? stateFor(lookup.session.userId, lookup.session.organisationId, lookup.session.firstName)
    : null;
});

/** The manager's brief, or null when it isn't ready or can't start. */
export async function managerPageBriefText(): Promise<Brief | null> {
  const [mine, session, company] = await Promise.all([
    managerPageBrief(),
    getPageSession(),
    getActiveCompany(),
  ]);
  const active = session?.active;
  if (mine?.state.state !== "on" || !mine.state.ready || !active || !company) return null;
  return loadManagerBrief({
    supabase: await createServerSupabase(),
    userId: session.user.id,
    active,
    company,
    state: mine.state,
    words: pageSay,
  });
}

/** The same for someone on the phone app. */
export async function workerPageBriefText(): Promise<Brief | null> {
  const [mine, lookup, attendance] = await Promise.all([
    workerPageBrief(),
    lookupWorkerPageSession(),
    lookupWorkerAttendance(),
  ]);
  if (mine?.state.state !== "on" || !mine.state.ready || lookup.type !== "worker") return null;
  return loadWorkerBrief({
    supabase: await createServerSupabase(),
    worker: lookup.session,
    attendance,
    state: mine.state,
  });
}
