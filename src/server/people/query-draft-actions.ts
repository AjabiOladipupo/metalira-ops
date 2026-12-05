"use server";

import { z } from "zod";

import { canSeeArea } from "@/lib/access";
import { lagosToday } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { getSession } from "@/server/identity/session";

import { MAX_DRAFT_PARAM, queryDraftLinkParams } from "./query-draft-link";
import { prefillFromDraftLink, type PrefillResult } from "./query-draft";

/**
 * Opens a query draft link from Lira on the employee's page (slice L2.15; moved out of the URL's
 * query string by L2.20, security review L3). The page reads the link's fragment in the browser
 * and posts it here in the request body, so the draft's wording is never in a URL the server or
 * the platform logs. The checks are the link's own (signed for this person, company and employee,
 * 15 minutes) and the role's (owner and HR, People and Timesheets shown); the placeholders are
 * filled from the attendance record read as the person. Nothing is saved, sent or logged: the
 * person edits the text and presses Send query.
 */

const openSchema = z.object({
  workerId: z.uuid(),
  fragment: z
    .string()
    .min(1)
    .max(MAX_DRAFT_PARAM + 80),
});

export async function openQueryDraftAction(input: unknown): Promise<PrefillResult> {
  const parsed = openSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  const session = await getSession();
  if (!session?.active) return { status: "refused" };
  const { organisationId, access } = session.active;
  // Slice CR.4: queries are People's and the draft's facts come from Timesheets.
  if (!canSeeArea(access, "people") || !canSeeArea(access, "timesheets")) {
    return { status: "refused" };
  }
  try {
    return await prefillFromDraftLink(
      {
        supabase: await createServerSupabase(),
        organisationId,
        userId: session.user.id,
        access,
      },
      parsed.data.workerId,
      queryDraftLinkParams(parsed.data.fragment),
      lagosToday(),
    );
  } catch {
    // Never log the error or the draft: either may carry the employee's details.
    return { status: "invalid" };
  }
}
