import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { toWorkRuleVersion, type WorkRuleVersion } from "@/lib/work-rules";
import type { Database } from "@/types/db";

/**
 * Slice 3.5: the company's dated working time rules, oldest first (none: today's behaviour). Read
 * through the definer, which every member may use: a part a role hides must never change pay.
 */
export async function workRuleVersions(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<WorkRuleVersion[]> {
  const { data, error } = await supabase.rpc("work_rule_versions", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the working time rules (${error.code})`);
  return (data ?? []).map(toWorkRuleVersion);
}
