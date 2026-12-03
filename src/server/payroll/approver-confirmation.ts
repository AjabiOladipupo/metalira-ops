import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

/**
 * True when the signed-in member holds Finance that a super admin gave and no owner has confirmed
 * yet (owner decision, 3 Dec 2026): the database refuses their payroll approve, return, reverse,
 * release and bank-file confirmation (MLCR6), so the screens say why instead of offering them.
 * Owners and super admins never wait. Reads the member's own row under RLS.
 */
export async function payrollConfirmationPending(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  userId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("memberships")
    .select("packs, payroll_approver_confirmed_at")
    .eq("organisation_id", organisationId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Could not read your membership: ${error.code}`);
  if (!data) return false;
  const packs = new Set<string>(data.packs);
  if (packs.has("owner") || packs.has("super_admin")) return false;
  return packs.has("finance") && data.payroll_approver_confirmed_at === null;
}
