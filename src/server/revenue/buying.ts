import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

/**
 * TEMPORARY until slice 6.2 is merged: 6.2 brings the "buying" switch and its own check. Replace
 * this with it (the database's `private.buying_on` likewise). Every bills screen asks here.
 */
export async function loadBuyingOn(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("organisations")
    .select("buying_enabled")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the company (${error.code})`);
  return data?.buying_enabled ?? false;
}
