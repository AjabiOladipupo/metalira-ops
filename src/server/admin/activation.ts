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

/**
 * The overview's funnel: the last 12 sign-up months (the database caps a request at 24). Fails soft:
 * null when the read fails or the answer is not the expected shape (for example the function is not
 * in the database yet), so the rest of the page still shows. Only the error code is logged.
 */
export async function loadActivationFunnel(
  months = 12,
): Promise<{ today: string; cohorts: CohortInput[] } | null> {
  try {
    const supabase = await createServerSupabase();
    const { data, error } = await supabase.rpc("platform_admin_activation", { p_months: months });
    if (error) {
      console.error("admin activation funnel unavailable", error.code ?? "unknown");
      return null;
    }
    const parsed = funnelSchema.safeParse(data);
    if (!parsed.success) {
      console.error("admin activation funnel unavailable", "shape");
      return null;
    }
    return parsed.data;
  } catch {
    console.error("admin activation funnel unavailable", "exception");
    return null;
  }
}

/**
 * One company's five dates. Null when the company can't be read (refused, unknown, not in the
 * database yet or an unexpected answer); never throws. Only the error code is logged.
 */
export async function loadCompanyActivation(
  organisationId: string,
): Promise<CompanyActivationInput | null> {
  try {
    const supabase = await createServerSupabase();
    const { data, error } = await supabase.rpc("platform_admin_activation", {
      p_company_id: organisationId,
    });
    if (error) {
      if (error.code !== "MLPAC" && error.code !== "MLPAI") {
        console.error("admin company activation unavailable", error.code ?? "unknown");
      }
      return null;
    }
    const parsed = companySchema.safeParse(data);
    if (!parsed.success) {
      console.error("admin company activation unavailable", "shape");
      return null;
    }
    return parsed.data;
  } catch {
    console.error("admin company activation unavailable", "exception");
    return null;
  }
}
