import "server-only";

import { createServerSupabase } from "@/lib/supabase/server";
import { MutationError } from "@/server/identity/mutate";
import { getSession } from "@/server/identity/session";
import { lookupWorkerSession } from "@/server/identity/worker-session";
import { requireLinked } from "@/server/workforce/my-time";

import type { OwnContext } from "./own-requests";

/**
 * The signed-in person and their own record, whichever app they use: a worker's login, or a manager's login
 * linked to their own employee record (MC.1). Always from the session, never from input. The database works
 * the record out again for itself.
 */
export type OwnRecord = Omit<OwnContext, "firstName" | "lastName"> & {
  /** The worker app's login; null for a linked manager. */
  staffId: string | null;
  email: string | null;
};

export async function ownRecord(): Promise<OwnRecord> {
  const lookup = await lookupWorkerSession();
  if (lookup.type === "worker") {
    return {
      supabase: await createServerSupabase({ channel: "worker_app" }),
      organisationId: lookup.session.organisationId,
      workerId: lookup.session.workerId,
      userId: lookup.session.userId,
      staffId: lookup.session.staffId,
      email: null,
    };
  }
  if (lookup.type !== "not_worker") {
    throw new MutationError(
      lookup.type === "signed_out" ? "unauthenticated" : "forbidden",
      "Sign in to your own login first.",
    );
  }
  const session = await getSession();
  if (!session?.active) throw new MutationError("unauthenticated", "Sign in first.");
  const supabase = await createServerSupabase();
  const { organisationId } = session.active;
  const workerId = await requireLinked({ supabase, organisationId, userId: session.user.id });
  return {
    supabase,
    organisationId,
    workerId,
    userId: session.user.id,
    staffId: null,
    email: session.user.email ?? null,
  };
}
