import "server-only";

import { z } from "zod";

import { NIGERIAN_STATES } from "@/lib/company";
import { PAY_EDITORS } from "@/lib/pay-access";
import type { ManagerRole } from "@/lib/roles";
import {
  CLIENT_ANSWER_IDS,
  SETUP_INDUSTRY_IDS,
  STAFF_BAND_IDS,
  clientFacts,
  type SetupPlan,
} from "@/lib/setup/answers";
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
  industry: z.enum(SETUP_INDUSTRY_IDS, "Choose what kind of organisation you are"),
  staffBand: z.enum(STAFF_BAND_IDS, "Choose how many staff you have"),
  /** Slice 12.1: one question, stored as has_clients and sends_invoices. */
  clients: z.enum(CLIENT_ANSWER_IDS, "Choose one of the three answers"),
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
    const clients = clientFacts(data.clients);
    const { data: saved, error } = await supabase.rpc("save_setup_answers", {
      p_organisation_id: organisationId,
      p_company_name: data.companyName,
      p_head_office_state: data.headOfficeState,
      p_industry: data.industry,
      p_staff_band: data.staffBand,
      p_sends_invoices: clients.sendsInvoices,
      p_runs_payroll: data.runsPayroll,
      p_has_clients: clients.hasClients,
    });
    if (error) {
      if (error.code === "42501") forbidden();
      // Slice 12.1: "No" goes through 12.0's own rules. A company that already has a running
      // contract, an unpaid invoice (MLSW1, whose sentence counts them) or anything still waiting
      // (MLSW2, listed only in Settings) keeps billing on, and nothing of this save is kept.
      if (error.code === "MLSW1" || error.code === "MLSW2") {
        const why =
          error.code === "MLSW1"
            ? error.message
            : "Your company already has work or money waiting in Clients and billing.";
        throw new MutationError(
          "invalid",
          `${why} Choose one of the first two answers for now. You can switch it off later in Settings, App and features, under Modules.`,
          { clients: "Choose one of the first two answers for now." },
        );
      }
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
        sections: { billing: applied.billing === true, projects: applied.projects === true },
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

const BILL_ROLES = [
  "owner",
  "super_admin",
  "admin",
  "finance",
] as const satisfies readonly ManagerRole[];

/**
 * Home's "Get ready to bill" (slice 11.7): hidden for this person for good, by the people who set
 * billing up (owner, super admin, admin, Finance; Invoices shown), here and in the database.
 */
export const dismissBillChecklistSpec = {
  area: "invoices",
  schema: noInput,
  roles: BILL_ROLES,
  run: async ({ supabase, organisationId }): Promise<{ already: boolean }> => {
    const { data, error } = await supabase.rpc("dismiss_company_checklist", {
      p_organisation_id: organisationId,
      p_checklist_key: "bill",
    });
    if (error) {
      if (error.code === "42501") forbidden();
      throw new Error(`Could not hide the checklist (${error.code})`, { cause: error });
    }
    return { already: (data as { already?: unknown } | null)?.already === true };
  },
} satisfies MutationSpec<typeof noInput, { already: boolean }>;

/**
 * Home's "Get ready for payroll" (slice 11.7): hidden for this person for good, by the people who
 * prepare payroll (owner, super admin, HR; Payroll shown).
 */
export const dismissPayrollChecklistSpec = {
  area: "payroll",
  schema: noInput,
  roles: PAY_EDITORS,
  run: async ({ supabase, organisationId }): Promise<{ already: boolean }> => {
    const { data, error } = await supabase.rpc("dismiss_company_checklist", {
      p_organisation_id: organisationId,
      p_checklist_key: "payroll",
    });
    if (error) {
      if (error.code === "42501") forbidden();
      throw new Error(`Could not hide the checklist (${error.code})`, { cause: error });
    }
    return { already: (data as { already?: unknown } | null)?.already === true };
  },
} satisfies MutationSpec<typeof noInput, { already: boolean }>;
