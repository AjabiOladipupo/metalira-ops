"use server";

import type { CompanyFormState } from "@/server/identity/company-form-state";

/**
 * Slice 2.2a: Lira's reminder card (`letters.remind`, src/server/lira/letter-cards.ts) runs the Letters
 * list's own spec through cards.ts, as the person, after they have seen the card. Called directly this
 * refuses and changes nothing; it exists so the capability registry names an action.
 */
export async function liraRemindLettersAction(): Promise<CompanyFormState> {
  return {
    ok: false,
    status: 403,
    formError: "Ask Lira to remind them, or use Remind on People > Letters.",
  };
}
