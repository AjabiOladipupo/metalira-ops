import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { liraPerson, NAME_LIST_CAP, type PersonRef } from "@/lib/payroll/checks";
import { listRuns } from "@/server/payroll/run-data";
import type { Database } from "@/types/db";

/**
 * The few counts Lira's composite reads need that no existing read gives (L2.3), each with the
 * person's own client under RLS. Counts and yes/no, and (slice L2.R, owner decision B) the names
 * and staff IDs of the workers a waiting request is about: never a number or an account.
 */

type Client = SupabaseClient<Database>;

/** Two-person requests a second person decides (docs/LIRA.md decision 8). */
export type PendingRequestKind =
  "bank_detail_change" | "company_bank" | "staff_id" | "owner_change";

export class LiraCountError extends Error {
  override name = "LiraCountError";
}

function count(result: { count: number | null; error: { code: string } | null }): number {
  if (result.error) throw new LiraCountError(`Could not count (${result.error.code})`);
  return result.count ?? 0;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A PostgREST `in` list of ids, or null when there are none to leave out. */
export function notInFilter(ids: readonly string[]): string | null {
  const safe = ids.filter((id) => UUID.test(id));
  return safe.length > 0 ? `(${safe.join(",")})` : null;
}

/** The person's own worker records here, read as bank-changes.ts loadBankChangeViewer does. */
export async function ownWorkerIds(
  supabase: Client,
  organisationId: string,
  userId: string,
): Promise<string[]> {
  const { data, error } = await supabase
    .from("memberships")
    .select("worker_id")
    .eq("organisation_id", organisationId)
    .eq("user_id", userId);
  if (error) throw new LiraCountError(`Could not read your own records (${error.code})`);
  return (data ?? []).flatMap((m) => (m.worker_id ? [m.worker_id] : []));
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
    case "bank_detail_change": {
      // Nobody decides a change to their own bank details either (bank-changes.ts
      // loadBankChangeViewer), so leave out the person's own worker records.
      const own = await ownWorkerIds(supabase, organisationId, userId);
      const query = supabase
        .from("bank_detail_changes")
        .select("id", opts)
        .eq("organisation_id", organisationId)
        .eq("status", "pending")
        .neq("requested_by", userId);
      const filter = notInFilter(own);
      return count(await (filter ? query.not("worker_id", "in", filter) : query));
    }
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
  return (await listPayRunsWaiting(supabase, organisationId, userId)).length;
}

/** The runs `countPayRunsWaiting` counts (the inbox names them). */
export async function listPayRunsWaiting(supabase: Client, organisationId: string, userId: string) {
  const runs = await listRuns(supabase, organisationId);
  return runs.filter(
    (r) =>
      r.status === "review" &&
      r.discardedAt === null &&
      r.preparedBy !== userId &&
      r.calculatedBy !== userId &&
      r.submittedBy !== userId,
  );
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

/** Requests about one worker each, whose worker Lira may name (slice L2.R). */
export type NamedRequestKind = Extract<PendingRequestKind, "bank_detail_change" | "staff_id">;

/**
 * The workers named by the first `NAME_LIST_CAP` requests of one kind still waiting for a second
 * person that this person didn't raise, oldest first, read as `countPendingRequests` counts them.
 * Name and staff ID only: never the new account, its last digits, the new staff ID or a reason.
 */
export async function namePendingRequests(
  supabase: Client,
  organisationId: string,
  userId: string,
  kind: NamedRequestKind,
): Promise<PersonRef[]> {
  const table = kind === "bank_detail_change" ? "bank_detail_changes" : "staff_id_corrections";
  let query = supabase
    .from(table)
    .select("worker_id")
    .eq("organisation_id", organisationId)
    .eq("status", "pending")
    .neq("requested_by", userId);
  if (kind === "bank_detail_change") {
    const filter = notInFilter(await ownWorkerIds(supabase, organisationId, userId));
    if (filter) query = query.not("worker_id", "in", filter);
  }
  const { data, error } = await query.order("created_at").limit(NAME_LIST_CAP);
  if (error) throw new LiraCountError(`Could not read requests (${error.code})`);
  const ids = (data ?? []).map((r) => r.worker_id);
  if (ids.length === 0) return [];
  const { data: workers, error: wError } = await supabase
    .from("workers")
    .select("id, first_name, last_name, staff_id")
    .eq("organisation_id", organisationId)
    .in("id", [...new Set(ids)]);
  if (wError) throw new LiraCountError(`Could not read workers (${wError.code})`);
  const byId = new Map(
    (workers ?? []).map((w) => [
      w.id,
      liraPerson({ firstName: w.first_name, lastName: w.last_name, staffId: w.staff_id }),
    ]),
  );
  return ids.map((id) => byId.get(id) ?? { name: "A worker not visible to you", staffId: "" });
}
