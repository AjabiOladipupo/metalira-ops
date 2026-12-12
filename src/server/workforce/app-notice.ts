import "server-only";

import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  APP_NOTICE_KIND,
  appNoticeFor,
  appNoticeReadingCurrent,
  type AppNotice,
} from "@/lib/messages/consent";
import { WORKER_PRIVACY_NOTICE } from "@/lib/legal/documents";
import { legalDocumentApproved } from "@/server/legal/approved";
import type { Database } from "@/types/db";

/**
 * The worker app notice's readings (security review M2, 4 Dec 2026; src/lib/messages/consent.ts
 * APP_NOTICE). A notice, not consent: reading it is recorded with its time and version through
 * public.record_app_notice_reading, with the worker's own session; the organisation and worker
 * come from the session and the database checks them again. Errors carry database codes only.
 */

type Client = SupabaseClient<Database>;

/**
 * The worker app notice in force (slice 9.3): version 3.0, naming the full Worker Privacy Notice,
 * only once the lawyer's approval is switched on (LEGAL_DOCS_APPROVED) AND the notice is no longer
 * a 0.x draft (review M1); 2.1 until then.
 */
export function currentAppNotice(): AppNotice {
  return appNoticeFor(legalDocumentApproved(WORKER_PRIVACY_NOTICE));
}

/** A failed notice check, carrying the database's error code only. */
export class AppNoticeCheckError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`Could not read the notice reading (${code})`);
    this.name = "AppNoticeCheckError";
    this.code = code;
  }
}

/**
 * The gate shows the page when the check fails (a database hiccup never locks a worker out of
 * clock-in), so each failure goes to Sentry to be seen (security re-review L-3): the error's name
 * and code only, never the worker, the company or the message text.
 */
export function reportAppNoticeCheckFailure(error: unknown): void {
  const name = error instanceof Error ? error.name : "unknown";
  const code = error instanceof AppNoticeCheckError ? error.code : "none";
  console.error("workforce.app_notice_check_failed:", name, code);
  Sentry.captureMessage("workforce.app_notice_check_failed", {
    level: "warning",
    tags: { error_name: name, error_code: code },
  });
}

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
  if (error) throw new AppNoticeCheckError(error.code ?? "unknown");
  return appNoticeReadingCurrent(data?.[0]?.notice_version ?? null, currentAppNotice());
}

/** Records that the signed-in worker read the current app notice. */
export async function recordAppNoticeReading(
  supabase: Client,
  organisationId: string,
): Promise<void> {
  const { error } = await supabase.rpc("record_app_notice_reading", {
    p_organisation_id: organisationId,
    p_notice_version: currentAppNotice().version,
  });
  if (error) throw new Error(`The notice reading was not recorded (${error.code})`);
}
