import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { listRuns } from "@/server/payroll/run-data";
import type { Database } from "@/types/db";

/**
 * The few counts Lira's composite reads need that no existing read gives (L2.3), each with the
 * person's own client under RLS. Counts and yes/no only: never a name, a number or an account.
 */

type Client = SupabaseClient<Database>;

/** Two-person requests a second person decides (docs/LIRA.md decision 8). */
export type PendingRequestKind = "bank_detail_change" | "company_bank" | "staff_id" | "owner_change";

export class LiraCountError extends Error {
  override name = "LiraCountError";
}

function count(result: { count: number | null; error: { code: string } | null }): number {
  if (result.error) throw new LiraCountError(`Could not count (${result.error.code})`);
  return result.count ?? 0;
}

/**
 * Requests of one kind still waiting for a second person that this person didn't raise (nobody
 * decides their own). RLS limits the rows to the roles that may see them.
 */
export async function countPendingRequests(
  supabase: Client,
  organisationId: string,
  userId: string,
  kind: PendingRequestKind,
): Promise<number> {
  const opts = { count: "exact" as const, head: true };
  switch (kind) {
    case "bank_detail_change":
      return count(
        await supabase
          .from("bank_detail_changes")
          .select("id", opts)
          .eq("organisation_id", organisationId)
          .eq("status", "pending")
          .neq("requested_by", userId),
      );
    case "company_bank":
      return count(
        await supabase
          .from("organisation_bank_accounts")
          .select("id", opts)
          .eq("organisation_id", organisationId)
          .eq("status", "pending")
          .neq("requested_by", userId),
      );
    case "staff_id":
      return count(
        await supabase
          .from("staff_id_corrections")
          .select("id", opts)
          .eq("organisation_id", organisationId)
          .eq("status", "pending")
          .neq("requested_by", userId),
      );
    case "owner_change":
      return count(
        await supabase
          .from("owner_changes")
          .select("id", opts)
          .eq("organisation_id", organisationId)
          .eq("status", "pending")
          .neq("requested_by", userId),
      );
  }
}

/**
 * Pay runs submitted for approval that this person may decide: not prepared, worked out or
 * submitted by them (the screen also refuses someone who changed the run in review).
 */
export async function countPayRunsWaiting(
  supabase: Client,
  organisationId: string,
  userId: string,
): Promise<number> {
  const runs = await listRuns(supabase, organisationId);
  return runs.filter(
    (r) =>
      r.status === "review" &&
      r.discardedAt === null &&
      r.preparedBy !== userId &&
      r.calculatedBy !== userId &&
      r.submittedBy !== userId,
  ).length;
}

/** Whether the company has a bank account in force for clients to pay into. Never its number. */
export async function hasCompanyBankInForce(
  supabase: Client,
  organisationId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc("org_bank_account_masked", {
    p_organisation_id: organisationId,
  });
  if (error) throw new LiraCountError(`Could not read the company bank account (${error.code})`);
  return (data ?? []).length > 0;
}
