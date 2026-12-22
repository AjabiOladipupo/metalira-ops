import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

/**
 * Slice 12.0: whether the company has Clients and billing on, for the lists that offer sites. While
 * it is off, only branches (offices) are offered; a client's site keeps its name on past shifts and
 * days, and comes back to the lists when the part is switched on again.
 */
export async function clientSitesOffered(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("organisations")
    .select("billing_enabled")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the company's parts (${error.code})`);
  return data?.billing_enabled ?? true;
}
