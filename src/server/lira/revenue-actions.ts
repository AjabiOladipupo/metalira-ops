"use server";

import type { CompanyFormState } from "@/server/identity/company-form-state";

/**
 * Slice 7.6: Lira's stock issue card (`stock.issue`, src/server/lira/revenue-cards.ts) runs the
 * Stores page's own spec (`recordMovementSpec`, issues to a site only, never an override) through
 * cards.ts, as the person, after they have seen the card and only while what it pinned is
 * unchanged. Called directly this refuses and changes nothing; it exists so the capability
 * registry names an action, as `patrols.set_schedule` does. The Stores page records movements with
 * its own form (`stores.record_movement`).
 */
export async function liraIssueStockAction(): Promise<CompanyFormState> {
  return {
    ok: false,
    status: 403,
    formError: "Ask Lira to issue stock, or record the issue on the Stores page.",
  };
}
