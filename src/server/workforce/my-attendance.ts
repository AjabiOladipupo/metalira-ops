import "server-only";

import { cache } from "react";

import { addDays } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { lookupWorkerPageSession } from "@/server/identity/worker-session";
import { CLOCKS_IN, loadMyAttendance, type MyAttendance } from "@/server/people/attendance";
import { loadCompanyClock, loadMyPublishedShifts } from "@/server/workforce/roster-publish-data";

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

/**
 * The signed-in worker's published shifts from yesterday to today, with the company's clock, or null
 * for anyone else. Read once a request: Home's shift card and the morning brief's card (ML.1) share it.
 */
export const myShiftsToday = cache(async () => {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type !== "worker" || !lookup.session.shiftsEnabled) return null;
  const supabase = await createServerSupabase();
  const clock = await loadCompanyClock(supabase, lookup.session.organisationId);
  const shifts = await loadMyPublishedShifts(supabase, addDays(clock.today, -1), clock.today);
  return { ...clock, shifts };
});
