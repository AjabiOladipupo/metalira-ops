import "server-only";

import { createServerSupabase } from "@/lib/supabase/server";

import { supportProblemsSchema, type SupportProblems } from "./support-schemas";

/**
 * Slice AP.5: the company problems panel, read as the signed-in admin (owner and support admins;
 * the database checks the role, the aal2 session and the own-company refusal). Counts and status
 * only: no amounts, names or addresses.
 */
export async function loadSupportProblems(
  organisationId: string,
): Promise<{ ok: true; problems: SupportProblems } | { ok: false; code: string }> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_support_problems", {
    p_organisation_id: organisationId,
  });
  if (error) return { ok: false, code: error.code ?? "unknown" };
  const parsed = supportProblemsSchema.safeParse(data);
  if (!parsed.success) return { ok: false, code: "unknown" };
  return { ok: true, problems: parsed.data };
}

/** The companies whose name matches, for the support desk's company picker (at most 20). */
export async function searchSupportCompanies(
  search: string,
): Promise<{ id: string; name: string; mine: boolean }[]> {
  const term = search.trim().slice(0, 80);
  if (term.length < 2) return [];
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_customers", {
    p_search: term,
    p_limit: 20,
  });
  if (error || !data) return [];
  return data.map((row) => ({
    id: row.organisation_id,
    name: row.name,
    mine: row.is_mine === true,
  }));
}
