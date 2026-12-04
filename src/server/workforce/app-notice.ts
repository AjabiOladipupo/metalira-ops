import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { APP_NOTICE, APP_NOTICE_KIND, appNoticeReadingCurrent } from "@/lib/messages/consent";
import type { Database } from "@/types/db";

/**
 * The worker app notice's readings (security review M2, 4 Dec 2026; src/lib/messages/consent.ts
 * APP_NOTICE). A notice, not consent: reading it is recorded with its time and version through
 * public.record_app_notice_reading, with the worker's own session; the organisation and worker
 * come from the session and the database checks them again. Errors carry database codes only.
 */

type Client = SupabaseClient<Database>;

/** Whether the worker's latest recorded reading is of the current version (or later). */
export async function appNoticeReadingIsCurrent(
  supabase: Client,
  workerId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("worker_consents")
    .select("notice_version")
    .eq("worker_id", workerId)
    .eq("kind", APP_NOTICE_KIND)
    .is("withdrawn_at", null)
    .order("accepted_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`Could not read the notice reading (${error.code})`);
  return appNoticeReadingCurrent(data?.[0]?.notice_version ?? null);
}

/** Records that the signed-in worker read the current app notice. */
export async function recordAppNoticeReading(
  supabase: Client,
  organisationId: string,
): Promise<void> {
  const { error } = await supabase.rpc("record_app_notice_reading", {
    p_organisation_id: organisationId,
    p_notice_version: APP_NOTICE.version,
  });
  if (error) throw new Error(`The notice reading was not recorded (${error.code})`);
}
