import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { LAGOS_TIME_ZONE } from "@/lib/dates";
import type { Database } from "@/types/db";

/** The company's time zone, as every day and time on Change history is told. */
export async function companyZone(
  db: SupabaseClient<Database>,
  organisationId: string,
): Promise<string> {
  const { data } = await db
    .from("organisations")
    .select("timezone")
    .eq("id", organisationId)
    .maybeSingle();
  return data?.timezone ?? LAGOS_TIME_ZONE;
}
