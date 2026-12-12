import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { WORKER_LIRA_NOTICE } from "@/lib/messages/worker-lira";
import {
  parseWorkerLiraState,
  workerLiraChoiceSchema,
  type WorkerLiraState,
} from "@/lib/worker-lira";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * A worker's own worker Lira choices (slice 9.6): reading the Lira notice (a record that they read
 * it, never consent) and switching Lira off or on for themselves, at once. With the worker's own
 * session (channel worker_app); the database takes the worker from the session
 * (public.record_worker_lira_choice) and refuses anyone else, and Lira itself (MLWL0).
 */

type Client = SupabaseClient<Database>;

export const recordWorkerLiraChoiceSpec: MutationSpec<
  typeof workerLiraChoiceSchema,
  { kind: string }
> = {
  schema: workerLiraChoiceSchema,
  roles: ["worker"],
  channel: "worker_app",
  area: null,
  run: async ({ supabase, organisationId, data }) => {
    if (data.kind === "notice_read" && data.version !== WORKER_LIRA_NOTICE.version) {
      throw new MutationError("invalid", "That notice has changed. Reload the page.");
    }
    const { error } = await supabase.rpc("record_worker_lira_choice", {
      p_organisation_id: organisationId,
      p_kind: data.kind,
      p_notice_version: (data.kind === "notice_read" ? data.version : null) as string,
    });
    if (error) {
      if (error.code === "MLWLB" || error.code === "42501") {
        throw new MutationError("forbidden", "Sign in to the worker app to change this.");
      }
      if (error.code === "MLWLC") throw new MutationError("invalid", error.message);
      throw new Error(`Could not save the Lira choice (${error.code})`);
    }
    return { kind: data.kind };
  },
};

/** The signed-in worker's own Lira state, or null when the database says it isn't theirs. */
export async function loadWorkerLiraState(
  supabase: Client,
  organisationId: string,
): Promise<WorkerLiraState | null> {
  const { data, error } = await supabase.rpc("worker_lira_state", {
    p_organisation_id: organisationId,
  });
  if (error) return null;
  return parseWorkerLiraState(data);
}
