"use server";

import type { CompanyFormState } from "@/server/identity/company-form-state";

/**
 * Slice L2.17: Lira's "log an incident" card (`incidents.log`, src/server/lira/incident-cards.ts)
 * runs the Incidents page's own spec (`logIncidentSpec`) through cards.ts, as the person, after
 * they have seen the card in full and only while the site and kind it pinned are unchanged.
 * Called directly this refuses and changes nothing; it exists so the capability registry names an
 * action, as `patrols.set_schedule` does. The Incidents page logs with its own form
 * (`incidents.log_screen`).
 */
export async function liraLogIncidentAction(): Promise<CompanyFormState> {
  return {
    ok: false,
    status: 403,
    formError: "Ask Lira to log the incident, or use Log an incident on the Incidents page.",
  };
}
