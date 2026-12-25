import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { COST_SPLIT_KINDS, type CostSplitVersion } from "@/lib/revenue/cost-split";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

/** Slice 3.11: every cost split version of the company, read as the signed-in payroll reader. */

const versions = z.array(
  z.object({
    workerId: z.uuid(),
    version: z.number().int().positive(),
    effectiveFrom: z.iso.date(),
    parts: z.array(
      z.object({
        kind: z.enum(COST_SPLIT_KINDS),
        id: z.uuid().nullable(),
        bps: z.number().int().min(1).max(10_000),
        bucket: z.enum(["site", "office", "unallocated"]),
        siteId: z.uuid().nullable(),
        contractId: z.uuid().nullable(),
      }),
    ),
  }),
);

export async function loadCostSplits(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<CostSplitVersion[]> {
  // One JSON document, so the API's 1,000-row cap never cuts it.
  const { data, error } = await supabase.rpc("worker_cost_split_view", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read cost splits (${error.code})`);
  return versions.parse(data);
}

/** Names of grants, projects and sites by id, read under the person's own access. */
export async function loadCostTagNames(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const table of ["cost_grants", "projects", "sites"] as const) {
    const { data, error } = await readAllPages(
      (after, limit) => {
        let q = supabase.from(table).select("id, name").eq("organisation_id", organisationId);
        if (after !== null) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (r) => r.id,
    );
    // Names are only labels: a part of the app switched off or hidden gives none.
    if (error) continue;
    for (const row of data) out.set(row.id, row.name);
  }
  return out;
}
