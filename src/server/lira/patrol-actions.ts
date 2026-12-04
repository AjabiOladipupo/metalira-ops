"use server";

import type { CompanyFormState } from "@/server/identity/company-form-state";

/**
 * Slice L2.11: Lira's patrol rounds card (`patrols.set_schedule`, src/server/lira/patrol-cards.ts)
 * runs the site page's own spec (`setPatrolScheduleSpec`) through cards.ts, as the person, after
 * they have seen the card and only while the rounds it pinned are unchanged. Called directly this
 * refuses and changes nothing; it exists so the capability registry names an action, as
 * `people.lira_add_worker` does. The site page sets rounds with its own form
 * (`patrols.save_schedule`).
 */
export async function liraSetPatrolScheduleAction(): Promise<CompanyFormState> {
  return {
    ok: false,
    status: 403,
    formError: "Ask Lira to set the rounds, or use Patrol rounds on the site page.",
  };
}
