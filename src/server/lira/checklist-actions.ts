"use server";

import type { CompanyFormState } from "@/server/identity/company-form-state";

/**
 * Slice 2.3: Lira's card for one task (`checklists.mark`, src/server/lira/checklist-cards.ts) runs the
 * screen's own spec through cards.ts, as the person, after they have seen the card. Called directly this
 * refuses and changes nothing; it exists so the capability registry names an action.
 */
export async function liraMarkChecklistTaskAction(): Promise<CompanyFormState> {
  return {
    ok: false,
    status: 403,
    formError: "Ask Lira to tick it, or tick it on the person's page.",
  };
}
