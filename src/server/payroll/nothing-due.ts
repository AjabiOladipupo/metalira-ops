import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { NothingDuePerson } from "@/lib/payroll/nothing-due";
import { idParts, readParts } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

/** The names of the people a run left off because they left and nothing is due (slice PS.2). */
export async function loadNothingDue(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  workerIds: readonly string[],
): Promise<NothingDuePerson[]> {
  const rows = await readParts(idParts(workerIds), async (some) => {
    const { data, error } = await supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id, end_date")
      .eq("organisation_id", organisationId)
      .in("id", some);
    if (error) throw new Error(`Could not read who left (${error.code})`);
    return data ?? [];
  });
  return rows
    .map((w) => ({
      workerId: w.id,
      name: `${w.first_name} ${w.last_name}`.trim(),
      staffId: w.staff_id,
      endDate: w.end_date,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.staffId.localeCompare(b.staffId));
}
