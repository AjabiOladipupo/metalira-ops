import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { MutationError } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * The per-person download limit (slice L2.12, security review L2): at most 5 report builds a
 * minute and 30 an hour, counted in the database (`report_download_allowed`, migration
 * 20261205210000) as the person, so every server instance shares the count.
 */
export const REPORT_DOWNLOADS_PER_MINUTE = 5;
export const REPORT_DOWNLOADS_PER_HOUR = 30;

export const REPORT_LIMIT_MESSAGE = `You've made a lot of downloads just now (at most ${REPORT_DOWNLOADS_PER_MINUTE} a minute and ${REPORT_DOWNLOADS_PER_HOUR} an hour). Wait a minute and try again.`;

/** Refused by the download limit: the route answers 429. */
export class ReportLimitError extends MutationError {
  constructor() {
    super("forbidden", REPORT_LIMIT_MESSAGE);
  }
}

/** Records one build for the signed-in person, or throws `ReportLimitError` over the limit. */
export async function takeReportDownload(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<void> {
  const { data, error } = await supabase.rpc("report_download_allowed", {
    p_organisation_id: organisationId,
  });
  if (error) {
    if (error.code === "42501") {
      throw new MutationError("forbidden", "You're not a member of this company.");
    }
    throw new Error(`Could not check the download limit (${error.code})`);
  }
  if (data !== true) throw new ReportLimitError();
}
