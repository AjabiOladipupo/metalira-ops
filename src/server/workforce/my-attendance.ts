import "server-only";

import { cache } from "react";

import { createServerSupabase } from "@/lib/supabase/server";
import { lookupWorkerPageSession } from "@/server/identity/worker-session";
import { CLOCKS_IN, loadMyAttendance, type MyAttendance } from "@/server/people/attendance";

/**
 * Slice 12.9: what the signed-in worker's app shows of clocking in, shifts and hours. Read once a
 * request, for the nav, Home and the three pages. With the company's Shifts off those are hidden
 * already, so nothing is read.
 */
export const lookupWorkerAttendance = cache(async (): Promise<MyAttendance> => {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type !== "worker" || !lookup.session.shiftsEnabled) return CLOCKS_IN;
  return loadMyAttendance(await createServerSupabase(), lookup.session.organisationId);
});
