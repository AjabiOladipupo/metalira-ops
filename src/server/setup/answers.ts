import "server-only";

import { z } from "zod";

import { NIGERIAN_STATES } from "@/lib/company";
import { SETUP_INDUSTRY_IDS, STAFF_BAND_IDS, type SetupPlan } from "@/lib/setup/answers";
import { COMPANY_ROLES } from "@/server/identity/company-mutations";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { companyNameSchema } from "@/server/identity/names";

/**
 * The first-day screen (slice 11.5, docs/PHASE_11.md "11.5"), as `mutate()` specs. Owners, super
 * admins and admins, here and in the database (`save_setup_answers`,
 * `dismiss_setup_checklist`), which check the role, the Settings area and every answer again, and
 * write the audit rows. Never a Lira card (MLSQ0 in the database).
 */

const yesNo = (message: string) => z.enum(["yes", "no"], message).transform((v) => v === "yes");

export const setupAnswersSchema = z.object({
  companyName: companyNameSchema,
  headOfficeState: z.enum(NIGERIAN_STATES, "Choose the head office state"),
  industry: z.enum(SETUP_INDUSTRY_IDS, "Choose your industry"),
  staffBand: z.enum(STAFF_BAND_IDS, "Choose how many staff you have"),
  sendsInvoices: yesNo("Answer yes or no"),
  runsPayroll: yesNo("Answer yes or no"),
});

export interface SetupAnswersResult {
  /** What the answers turned on, as the database applied it. */
  plan: SetupPlan;
}

function forbidden(): never {
  throw new MutationError("forbidden", "Only an owner, a super admin or an admin can do this.");
}

export const saveSetupAnswersSpec = {
  area: "settings",
  schema: setupAnswersSchema,
  roles: COMPANY_ROLES,
  run: async ({ supabase, organisationId, data }): Promise<SetupAnswersResult> => {
    const { data: saved, error } = await supabase.rpc("save_setup_answers", {
      p_organisation_id: organisationId,
      p_company_name: data.companyName,
      p_head_office_state: data.headOfficeState,
      p_industry: data.industry,
      p_staff_band: data.staffBand,
      p_sends_invoices: data.sendsInvoices,
      p_runs_payroll: data.runsPayroll,
    });
    if (error) {
      if (error.code === "42501") forbidden();
      // MLSQ0 to MLSQ5, MLAR1 and MLMO3 are known refusals: mutate() finds the code down the
      // cause chain and gives it plain words.
      throw new Error(`Could not save the setup answers (${error.code})`, { cause: error });
    }
    const applied = (saved ?? {}) as Record<string, unknown>;
    return {
      plan: {
        businessType: applied.business_type === "services" ? "services" : "workforce",
        modules: {
          shifts: applied.shifts === true,
          people: applied.people === true,
          payroll: applied.payroll === true,
        },
      },
    };
  },
} satisfies MutationSpec<typeof setupAnswersSchema, SetupAnswersResult>;

const noInput = z.object({});

export const dismissSetupChecklistSpec = {
  area: "settings",
  schema: noInput,
  roles: COMPANY_ROLES,
  run: async ({ supabase, organisationId }): Promise<{ already: boolean }> => {
    const { data, error } = await supabase.rpc("dismiss_setup_checklist", {
      p_organisation_id: organisationId,
    });
    if (error) {
      if (error.code === "42501") forbidden();
      throw new Error(`Could not hide the checklist (${error.code})`, { cause: error });
    }
    return { already: (data as { already?: unknown } | null)?.already === true };
  },
} satisfies MutationSpec<typeof noInput, { already: boolean }>;
