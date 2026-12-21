import "server-only";

import { z } from "zod";

import type { CohortInput, CompanyActivationInput } from "@/lib/admin/activation";
import { createServerSupabase } from "@/lib/supabase/server";

/**
 * Slice 11.15: the admin portal's activation reads, as the signed-in admin (the database checks the
 * role, the aal2 session, Lira and the admin's own company; docs/PHASE_11.md "What 11.15 built").
 * Dates and counts only.
 */

const counts = {
  first_site: z.number().int().nonnegative(),
  first_roster: z.number().int().nonnegative(),
  first_clock_in: z.number().int().nonnegative(),
  first_invoice: z.number().int().nonnegative(),
  first_payroll: z.number().int().nonnegative(),
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const instant = z.string().min(10).max(40);

const funnelSchema = z.object({
  today: day,
  cohorts: z.array(
    z.object({
      month: day,
      signed_up: z.number().int().nonnegative(),
      ever: z.object(counts),
      windows: z.record(
        z.string(),
        z.object({ eligible: z.number().int().nonnegative(), ...counts }),
      ),
    }),
  ),
});

const companySchema = z.object({
  today: day,
  organisation_id: z.uuid(),
  signed_up_at: instant,
  first_site_at: instant.nullable(),
  first_roster_at: instant.nullable(),
  first_clock_in_at: instant.nullable(),
  first_invoice_at: instant.nullable(),
  first_payroll_at: instant.nullable(),
});

/** The overview's funnel: the last 12 sign-up months (the database caps a request at 24). */
export async function loadActivationFunnel(
  months = 12,
): Promise<{ today: string; cohorts: CohortInput[] }> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_activation", { p_months: months });
  if (error) throw new Error(`Could not load the activation funnel: ${error.code}`);
  return funnelSchema.parse(data);
}

/** One company's five dates. Null when the company can't be read (refused or unknown). */
export async function loadCompanyActivation(
  organisationId: string,
): Promise<CompanyActivationInput | null> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_activation", {
    p_company_id: organisationId,
  });
  if (error) {
    if (error.code === "MLPAC" || error.code === "MLPAI") return null;
    throw new Error(`Could not load the activation dates: ${error.code}`);
  }
  return companySchema.parse(data);
}
