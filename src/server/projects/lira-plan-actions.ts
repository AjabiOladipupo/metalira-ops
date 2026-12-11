"use server";

import type { CompanyFormState } from "@/server/identity/company-form-state";

/**
 * Slice 8.6: Lira's project plan card (`projects.plan`, src/server/lira/project-cards.ts) runs
 * `projectPlanSpec` through cards.ts, as the person, after they have seen the card and ticked the
 * items to keep, and only for rows whose pins still hold. Called directly this refuses and changes
 * nothing; it exists so the capability registry names an action, as `stock.issue` does. The
 * Projects pages add phases, tasks, KPIs, readings, risks and the scope with their own forms.
 */
export async function liraProjectPlanAction(): Promise<CompanyFormState> {
  return {
    ok: false,
    status: 403,
    formError: "Ask Lira for a project plan, or add the items on the project page.",
  };
}
