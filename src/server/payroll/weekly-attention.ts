import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database } from "@/types/db";

/**
 * Slice 3.9: what weekly pay would otherwise leave unnoticed (`public.weekly_attention`). Empty for
 * a company with nobody ever paid by the week; null when it can't be read, so no page breaks.
 */
const schema = z.object({
  unpaid: z.array(z.object({ name: z.string(), week_start: z.iso.date(), days: z.number().int() })),
  leavers: z.array(z.string()),
  claims: z.array(z.string()),
});

export type WeeklyAttention = z.output<typeof schema>;

export async function loadWeeklyAttention(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<WeeklyAttention | null> {
  const { data, error } = await supabase.rpc("weekly_attention", {
    p_organisation_id: organisationId,
  });
  const parsed = schema.safeParse(data);
  return error || !parsed.success ? null : parsed.data;
}
