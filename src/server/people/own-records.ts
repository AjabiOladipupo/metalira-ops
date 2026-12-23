import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

/**
 * Someone's own employee records in this company: held by their login now, or ever linked by a
 * clock-in link (private.identity_worker_ids_for). Read as the person. A failed read of the links
 * only shows a button the database still refuses.
 */
export async function loadOwnWorkerIds(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  userId: string,
): Promise<string[]> {
  const [{ data, error }, { data: links }] = await Promise.all([
    supabase
      .from("memberships")
      .select("worker_id")
      .eq("organisation_id", organisationId)
      .eq("user_id", userId),
    supabase
      .from("manager_clock_links")
      .select("worker_id")
      .eq("organisation_id", organisationId)
      .eq("manager_user_id", userId)
      .in("status", ["accepted", "unlinked"]),
  ]);
  if (error) throw new Error(`Could not read your own records (${error.code})`);
  const own = new Set((data ?? []).flatMap((m) => (m.worker_id ? [m.worker_id] : [])));
  for (const l of links ?? []) own.add(l.worker_id);
  return [...own];
}
