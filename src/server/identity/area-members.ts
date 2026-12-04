import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { AppArea } from "@/lib/access";
import type { Database } from "@/types/db";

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
  // Plain filters only, then narrowed here: a company has a few dozen members and 20 roles.
  const { data: rows, error } = await supabase
    .from("memberships")
    .select("user_id, custom_role_id")
    .eq("organisation_id", organisationId);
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
