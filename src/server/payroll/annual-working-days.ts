import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { DEFAULT_ANNUAL_WORKING_DAYS } from "@/lib/payroll/final-pay";
import type { CapabilityPreview } from "@/server/capabilities/types";
import type { MutationContext, MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { TAX_RECORD_WRITERS, fromTaxRecordsDbError } from "./tax-records";

/**
 * The company's annual working days (slice LW.1; the employment lawyer's answer 7 of 4 Dec 2026):
 * pay in lieu of untaken leave = unused days ÷ annual working days × annual basic. A dated payroll
 * setting (`payroll_annual_working_days`), 260 when none is set, set by the owner or HR on
 * Settings > Payroll rules from today or later; insert-only and audited. A final-pay item uses the
 * days in force on the worker's last day and keeps them. Module: payroll.
 */

type Client = SupabaseClient<Database>;
type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

export const annualWorkingDaysSchema = z.object({
  days: z.coerce
    .number("Enter the annual working days")
    .int("Enter whole days")
    .min(200, "Enter 200 to 366 days")
    .max(366, "Enter 200 to 366 days"),
  effectiveFrom: z.iso.date("Choose the date it applies from"),
});

export interface AnnualWorkingDaysState {
  days: number;
  /** The row in force, or null for the default. */
  effectiveFrom: string | null;
}

/** The days in force on a date: the latest dated row from that date or before, else 260. */
export async function annualWorkingDaysOn(
  supabase: Client,
  organisationId: string,
  on: string,
): Promise<AnnualWorkingDaysState> {
  const { data, error } = await supabase
    .from("payroll_annual_working_days")
    .select("days, effective_from")
    .eq("organisation_id", organisationId)
    .lte("effective_from", on)
    .order("effective_from", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`Could not read the annual working days (${error.code})`);
  const row = data?.[0];
  return row
    ? { days: row.days, effectiveFrom: row.effective_from }
    : { days: DEFAULT_ANNUAL_WORKING_DAYS, effectiveFrom: null };
}

export async function previewAnnualWorkingDays(
  ctx: Ctx,
  data: z.output<typeof annualWorkingDaysSchema>,
): Promise<CapabilityPreview> {
  const before = await annualWorkingDaysOn(ctx.supabase, ctx.organisationId, data.effectiveFrom);
  return {
    summary: `Sets ${data.days} annual working days from ${formatDate(data.effectiveFrom)}. Pay in lieu of untaken leave for anyone whose last day is from then is unused days ÷ ${data.days} × annual basic. Final-pay items already added keep the days they were worked out on.`,
    changes: [
      { label: "Annual working days", before: String(before.days), after: String(data.days) },
    ],
  };
}

export const annualWorkingDaysSpec: MutationSpec<typeof annualWorkingDaysSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: annualWorkingDaysSchema,
  roles: TAX_RECORD_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_annual_working_days", {
      p_organisation_id: organisationId,
      p_days: data.days,
      p_effective_from: data.effectiveFrom,
    });
    if (error) fromTaxRecordsDbError(error);
    return null;
  },
};
