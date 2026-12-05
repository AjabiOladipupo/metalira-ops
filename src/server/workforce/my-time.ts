import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays } from "@/lib/dates";
import type { RecordPunchResult, UploadSelfieResult } from "@/lib/punches/codes";
import { MANAGER_ROLES } from "@/lib/roles";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { appNoticeReadingIsCurrent, recordAppNoticeReading } from "./app-notice";
import { loadClockContext, type ClockContext } from "./clock-data";
import { consentKindSchema, loadMyConsents, runAcceptConsent, type MyConsent } from "./consents";
import { recordPunchSchema, runRecordPunch, runUploadSelfie, uploadSelfieSchema } from "./punches";
import { loadCompanyClock, loadMyPublishedShifts, type MyShift } from "./roster-publish-data";

/**
 * My time (slice MC.1): a manager login linked to their own employee record sees their shifts and
 * clocks in and out from the manager app, online only.
 *
 * The clock reuses the worker app's server code and the database's checks unchanged:
 * public.record_punch (geofence, accuracy, shift matching, idempotency, device time, office
 * rules, notices, rate limits), the selfie upload and public.accept_worker_consent for the
 * location and selfie notices. The database takes the worker record from the caller's own
 * membership (any role with `worker_id` set); the record here is read from that membership too,
 * never from input, and is only compared with what the page sent (`wrong_session`).
 *
 * No area: a custom role that hides parts of the app never hides a person's own clock-in (owner
 * decision 3). Shifts must be on (the database refuses a punch with it off, too).
 */

type Client = SupabaseClient<Database>;

/** No fields: the notice's version comes from the server. */
const emptySchema = z.object({});

/** Re-review L-E: the clock-in waits for the worker app notice's current version. */
export const APP_NOTICE_FIRST_MESSAGE = "Read the notice on My time first, then clock in.";

/** How far ahead My time lists published shifts (owner decision 2). */
export const MY_TIME_DAYS_AHEAD = 14;

/** The signed-in manager's linked employee record in the company, read under RLS, or null. */
export async function linkedWorkerId(
  supabase: Client,
  organisationId: string,
  userId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("memberships")
    .select("worker_id, role")
    .eq("organisation_id", organisationId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Could not read your login (${error.code})`);
  // A worker's own login clocks in from the worker app.
  if (!data || data.role === "worker" || !data.worker_id) return null;
  // Security review L2: only a record from an accepted clock-in link (as the database checks).
  const link = await supabase
    .from("manager_clock_links")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("manager_user_id", userId)
    .eq("worker_id", data.worker_id)
    .eq("status", "accepted")
    .maybeSingle();
  if (link.error) throw new Error(`Could not read your clock-in link (${link.error.code})`);
  return link.data ? data.worker_id : null;
}

export async function requireLinked(ctx: {
  supabase: Client;
  organisationId: string;
  userId: string;
}): Promise<string> {
  const workerId = await linkedWorkerId(ctx.supabase, ctx.organisationId, ctx.userId);
  if (!workerId) {
    throw new MutationError("forbidden", "Your login isn't linked to an employee record.");
  }
  return workerId;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface MyTimeView {
  workerId: string;
  timeZone: string;
  today: string;
  /** The moment read (ms), for the shift a punch now would belong to. */
  nowMs: number;
  clock: ClockContext;
  consents: MyConsent[];
  /**
   * Security review L5: whether the worker app notice's current version is read (recorded as the
   * worker app records it). Shown on My time before the first clock-in when not.
   */
  appNoticeCurrent: boolean;
  /** Published shifts from today to 14 days ahead, earliest first, in this company only. */
  upcoming: MyShift[];
  /** Today's clock-ins and clock-outs, earliest first. */
  todayPunches: { kind: "in" | "out"; recordedAt: string; geofence: string | null }[];
}

/** Everything My time shows, read with the manager's own session, or null when not linked. */
export async function loadMyTime(
  supabase: Client,
  organisationId: string,
  userId: string,
): Promise<MyTimeView | null> {
  const workerId = await linkedWorkerId(supabase, organisationId, userId);
  if (!workerId) return null;
  const { timeZone, today, nowMs } = await loadCompanyClock(supabase, organisationId);
  const [clock, consents, appNoticeCurrent, shifts, punches] = await Promise.all([
    loadClockContext(supabase, organisationId, new Date(nowMs)),
    loadMyConsents({ supabase, workerId }),
    appNoticeReadingIsCurrent(supabase, workerId),
    loadMyPublishedShifts(supabase, today, addDays(today, MY_TIME_DAYS_AHEAD)),
    supabase
      .from("punches")
      .select("kind, recorded_at, geofence_result")
      .eq("organisation_id", organisationId)
      .eq("worker_id", workerId)
      .gte("recorded_at", new Date(nowMs - 24 * 3_600_000).toISOString())
      .order("recorded_at", { ascending: true })
      .limit(20),
  ]);
  if (punches.error) throw new Error(`Could not read your punches (${punches.error.code})`);
  const dayOf = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return {
    workerId,
    timeZone,
    today,
    nowMs,
    clock,
    consents,
    appNoticeCurrent,
    // my_published_shifts covers every company the person works in: this one only.
    upcoming: shifts.filter((s) => s.organisationId === organisationId),
    todayPunches: (punches.data ?? [])
      .filter((p) => dayOf.format(new Date(p.recorded_at)) === today)
      .map((p) => ({
        kind: p.kind === "out" ? "out" : "in",
        recordedAt: p.recorded_at,
        geofence: p.geofence_result,
      })),
  };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/** Clock in or out from My time: the worker app's punch, online, for the linked record. */
export const recordMyPunchSpec: MutationSpec<typeof recordPunchSchema, RecordPunchResult> = {
  schema: recordPunchSchema,
  roles: MANAGER_ROLES,
  module: "shifts",
  area: null,
  run: async ({ supabase, organisationId, userId, data }) => {
    const workerId = await requireLinked({ supabase, organisationId, userId });
    // Re-review L-E: the current worker app notice is read first (the database checks a reading).
    if (!(await appNoticeReadingIsCurrent(supabase, workerId))) {
      throw new MutationError("invalid", APP_NOTICE_FIRST_MESSAGE);
    }
    return runRecordPunch({ supabase, organisationId, workerId, userId }, data);
  },
};

/** The selfie of a clock-in just recorded from My time (`photo` is the form's file). */
export function uploadMySelfieSpec(
  photo: Blob | null,
): MutationSpec<typeof uploadSelfieSchema, UploadSelfieResult> {
  return {
    schema: uploadSelfieSchema,
    roles: MANAGER_ROLES,
    module: "shifts",
    area: null,
    run: async ({ supabase, organisationId, userId, data }) => {
      const workerId = await requireLinked({ supabase, organisationId, userId });
      return runUploadSelfie({ supabase, organisationId, workerId, userId }, data, photo);
    },
  };
}

/**
 * "I have read this" on the location or selfie notice, recorded exactly as the worker app does
 * (public.accept_worker_consent with the notice's current version).
 */
export const acceptMyNoticeSpec: MutationSpec<typeof consentKindSchema, void> = {
  schema: consentKindSchema,
  roles: MANAGER_ROLES,
  area: null,
  run: async ({ supabase, organisationId, userId, data }) => {
    await requireLinked({ supabase, organisationId, userId });
    await runAcceptConsent({ supabase, organisationId }, data);
  },
};

/**
 * "I acknowledge" on the worker app notice (security review L5), recorded exactly as the worker app
 * records it (public.record_app_notice_reading with the current version), for the linked record.
 */
export const readMyAppNoticeSpec: MutationSpec<typeof emptySchema, void> = {
  schema: emptySchema,
  roles: MANAGER_ROLES,
  area: null,
  run: async ({ supabase, organisationId, userId }) => {
    await requireLinked({ supabase, organisationId, userId });
    await recordAppNoticeReading(supabase, organisationId);
  },
};

export type RecordMyPunchInput = z.input<typeof recordPunchSchema>;
