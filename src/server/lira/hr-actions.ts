"use server";

import type { CompanyFormState } from "@/server/identity/company-form-state";

/**
 * Role parity HR (security review L1 of PR #147): adding an employee with ordinary fields only is
 * Lira's card alone (`people.lira_add_worker`, src/server/lira/hr-cards.ts). The card runs the
 * spec through cards.ts after the person has seen it. Called directly this refuses and changes
 * nothing; it exists so the capability registry names an action, as `crew.lira_clock_in` does.
 * The People screen adds employees with its own form (`people.create_worker`).
 */
export async function liraAddWorkerAction(): Promise<CompanyFormState> {
  return {
    ok: false,
    status: 403,
    formError: "Ask Lira to add the employee, or use Add employee on the People screen.",
  };
}
