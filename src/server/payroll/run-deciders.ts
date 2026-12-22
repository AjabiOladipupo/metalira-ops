import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { MutationError, type MutationContext } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * Slice 13.2: who a run's next step can wait for, answered by the database from its own rules
 * (`payroll_run_deciders`): approving for a run in review, making the bank file, then releasing it
 * or confirming a supplementary file. The app keeps no second list of who changed a run. It only
 * explains and refuses early: every decision is still checked by its own function.
 */

type Client = SupabaseClient<Database>;

/** The members the next step can't be: they touched the run, or made the file. */
export async function loadBarred(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<Set<string>> {
  const { data, error } = await supabase.rpc("payroll_run_deciders", {
    p_organisation_id: organisationId,
    p_run_id: runId,
  });
  if (error) {
    const e = new Error(`Could not read who may decide the run (${error.code})`);
    throw Object.assign(e, { code: error.code });
  }
  return new Set(data.filter((m) => m.barred).map((m) => m.user_id));
}

/**
 * Refuses someone the database would refuse at a run's next decision (`payroll_run_deciders`), so
 * a preview says so before anything is worked out. The decision itself checks again.
 */
export async function refuseBarred(
  ctx: Pick<MutationContext, "supabase" | "organisationId" | "userId">,
  runId: string,
  message: string,
): Promise<void> {
  if ((await loadBarred(ctx.supabase, ctx.organisationId, runId)).has(ctx.userId)) {
    throw new MutationError("invalid", message);
  }
}
