import "server-only";

import { redirect } from "next/navigation";

import { APP_HOME_PATH, BRANCH_HOME_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { redirectIfCodeOwed } from "@/server/identity/two-step";

/**
 * Staff records for a manager limited to branches (slice 4.3b). The database decides who is in
 * them (public.branch_staff); this only asks. Anyone who isn't limited goes to the app.
 */
export async function loadBranchStaff(workerId?: string) {
  const session = await getPageSession();
  if (!session) redirect(`${SIGN_IN_PATH}?next=${BRANCH_HOME_PATH}`);
  if (!session.active && !session.branch) await redirectIfCodeOwed(BRANCH_HOME_PATH);
  if (!session.branch) redirect(APP_HOME_PATH);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("branch_staff", {
    p_organisation_id: session.branch.organisationId,
    ...(workerId ? { p_worker_id: workerId } : {}),
  });
  if (error) throw new Error(`Could not load your staff: ${error.message}`);
  return { company: session.branch.organisationName, staff: data ?? [] };
}
