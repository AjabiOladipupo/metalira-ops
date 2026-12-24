import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { AppArea } from "@/lib/access";
import type { ApproverCandidate, WaitingBankApproval } from "@/lib/area-approvers";
import type { Database } from "@/types/db";
import { readAllById } from "@/server/supabase/read-all";

/**
 * The Team page's inputs to `approvalsLeftWithoutApprover` (money review M1): the bank changes
 * waiting for a second person, and the managers who might approve them, read under the owner's
 * own RLS.
 */
export async function loadAreaApprovalInputs(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<{ waiting: WaitingBankApproval[]; members: ApproverCandidate[] }> {
  const [changes, company, members, roles] = await Promise.all([
    supabase
      .from("bank_detail_changes")
      .select("requested_by, worker_id")
      .eq("organisation_id", organisationId)
      .eq("status", "pending"),
    supabase
      .from("organisation_bank_accounts")
      .select("requested_by")
      .eq("organisation_id", organisationId)
      .eq("status", "pending"),
    // Every login, the workers' too: more than one page past 1,000 people (slice 14.1).
    readAllById(() =>
      supabase
        .from("memberships")
        .select("id, user_id, custom_role_id, packs, payroll_approver_confirmed_at, worker_id")
        .eq("organisation_id", organisationId),
    ),
    supabase.from("custom_roles").select("id, areas").eq("organisation_id", organisationId),
  ]);
  for (const r of [changes, company, members, roles]) {
    if (r.error) throw new Error(`Could not read the approvers (${r.error.code})`);
  }
  const areasOf = new Map((roles.data ?? []).map((r) => [r.id, r.areas]));
  const userOfWorker = new Map(
    (members.data ?? []).flatMap((m) => (m.worker_id ? [[m.worker_id, m.user_id] as const] : [])),
  );
  return {
    waiting: [
      ...(changes.data ?? []).map((c): WaitingBankApproval => ({
        area: "people",
        requestedBy: c.requested_by,
        workerUserId: userOfWorker.get(c.worker_id) ?? null,
      })),
      ...(company.data ?? []).map((c): WaitingBankApproval => ({
        area: "settings",
        requestedBy: c.requested_by,
      })),
    ],
    members: (members.data ?? []).map((m) => ({
      userId: m.user_id,
      customRoleId: m.custom_role_id,
      packs: m.packs ?? [],
      confirmed: m.payroll_approver_confirmed_at !== null,
      areas: m.custom_role_id ? (areasOf.get(m.custom_role_id) ?? []) : null,
    })),
  };
}

/**
 * Slice CR.4: the members of a company whose custom role hides `area`, so a notice about that
 * part of the app (a payroll run waiting for approval) never goes to someone who can't open it.
 * Built-in roles, owners and super admins hide nothing. Called by the server's notice senders
 * with their own client; the result is user ids only.
 */
export async function membersHidingArea(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  area: AppArea,
): Promise<Set<string>> {
  const { data: rows, error } = await supabase
    .from("memberships")
    .select("user_id, custom_role_id")
    .eq("organisation_id", organisationId)
    .not("custom_role_id", "is", null);
  if (error) throw new Error(`Could not read members (${error.code})`);
  const members = (rows ?? []).filter((m) => m.custom_role_id);
  if (members.length === 0) return new Set();
  const { data: roles, error: rolesError } = await supabase
    .from("custom_roles")
    .select("id, areas")
    .eq("organisation_id", organisationId);
  if (rolesError) throw new Error(`Could not read roles (${rolesError.code})`);
  const hiding = new Set(
    (roles ?? []).filter((r) => !(r.areas ?? []).includes(area)).map((r) => r.id),
  );
  return new Set(
    members.flatMap((m) => (m.custom_role_id && hiding.has(m.custom_role_id) ? [m.user_id] : [])),
  );
}

/**
 * The shared recipients filter (CR.4, money review L2): `userIds` without the members whose
 * custom role hides `area`, in the same order. Every notice about a part of the app goes through
 * it: payroll run emails (Payroll), worker bank-change emails (People) and the company bank
 * account's emails (Settings).
 */
export async function recipientsSeeingArea(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  area: AppArea,
  userIds: readonly string[],
): Promise<string[]> {
  if (userIds.length === 0) return [];
  const hiding = await membersHidingArea(supabase, organisationId, area);
  return userIds.filter((id) => !hiding.has(id));
}
