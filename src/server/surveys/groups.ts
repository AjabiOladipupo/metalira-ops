import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

/** The saved groups a survey can ask (slice 4.3a), read as the signed-in person. */
export async function loadGroupChoices(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<{ id: string; name: string }[]> {
  const { data, error } = await supabase
    .from("people_groups")
    .select("id, name")
    .eq("organisation_id", organisationId)
    .order("name");
  if (error) throw new Error(`Could not read groups (${error.code})`);
  return data;
}
