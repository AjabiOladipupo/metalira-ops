import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import type { PatrolScheduleVersion } from "@/lib/patrols/rounds";
import { refusalText } from "@/lib/refusals";
import type { ManagerRole } from "@/lib/roles";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { assertSiteArea } from "@/server/sites/sites";
import type { Database } from "@/types/db";

import {
  setPatrolScheduleSchema,
  stopPatrolScheduleSchema,
  type SetPatrolScheduleInput,
} from "./patrol-schedule-schemas";

/**
 * A site's patrol rounds (slice L2.11, docs/LIRA.md "L2.11 Patrol rounds and missed patrols"), as
 * `mutate()` specs. Each runs one SQL function as the signed-in person
 * (`public.set_patrol_schedule`, `public.stop_patrol_schedule`, both security invoker), so their
 * own row-level security applies, the versions change in one transaction, and the database's
 * guard keeps every started version as it was (a new version is added instead). The audit rows
 * (`patrol_schedule.added`, `.closed`, `.cancelled`) are written by the table's trigger.
 *
 * Owner, admin (super admins hold it) and ops_manager set rounds, as they set checkpoints. A
 * client's site is Clients and an office Settings (`assertSiteArea`). Shifts must be on.
 */

type Client = SupabaseClient<Database>;

/** Who sets rounds: the site editors. */
export const PATROL_SCHEDULE_WRITERS: readonly ManagerRole[] = [
  "owner",
  "super_admin",
  "admin",
  "ops_manager",
];

/**
 * Who sees rounds scored done, part done or missed: the roles that read every scan in the
 * company. A line manager reads only their reportees' scans, so a round would look missed when
 * someone else walked it (Claude default under the owner's delegation, 3 Dec 2026).
 */
export const PATROL_SCORERS: readonly ManagerRole[] = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "ops_manager",
];

export interface PatrolScheduleRow extends PatrolScheduleVersion {
  siteId: string;
  createdAt: string;
}

const COLUMNS =
  "id, site_id, effective_from, effective_to, days_of_week, start_time, end_time, every_minutes, grace_minutes, checkpoint_ids, created_at" as const;

type Row = Pick<
  Database["public"]["Tables"]["patrol_schedules"]["Row"],
  | "id"
  | "site_id"
  | "effective_from"
  | "effective_to"
  | "days_of_week"
  | "start_time"
  | "end_time"
  | "every_minutes"
  | "grace_minutes"
  | "checkpoint_ids"
  | "created_at"
>;

function toVersion(row: Row): PatrolScheduleRow {
  return {
    id: row.id,
    siteId: row.site_id,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    daysOfWeek: [...row.days_of_week].sort((a, b) => a - b),
    startTime: row.start_time.slice(0, 5),
    endTime: row.end_time.slice(0, 5),
    everyMinutes: row.every_minutes,
    graceMinutes: row.grace_minutes,
    checkpointIds: row.checkpoint_ids === null ? null : [...row.checkpoint_ids].sort(),
    createdAt: row.created_at,
  };
}

/** A site's rounds, every version, earliest first. Read under RLS. */
export async function loadPatrolSchedules(
  supabase: Client,
  organisationId: string,
  siteId: string,
): Promise<PatrolScheduleRow[]> {
  const { data, error } = await supabase
    .from("patrol_schedules")
    .select(COLUMNS)
    .eq("organisation_id", organisationId)
    .eq("site_id", siteId)
    .order("effective_from")
    .limit(500);
  if (error) throw new Error(`Could not read patrol rounds (${error.code})`);
  return (data ?? []).map(toVersion);
}

/** Every site's versions in force at some point between `from` and `to`, by site. */
export async function loadPatrolSchedulesBetween(
  supabase: Client,
  organisationId: string,
  from: string,
  to: string,
): Promise<Map<string, PatrolScheduleRow[]>> {
  const { data, error } = await supabase
    .from("patrol_schedules")
    .select(COLUMNS)
    .eq("organisation_id", organisationId)
    .lte("effective_from", to)
    .or(`effective_to.is.null,effective_to.gte.${from}`)
    .order("effective_from")
    .limit(2000);
  if (error) throw new Error(`Could not read patrol rounds (${error.code})`);
  const bySite = new Map<string, PatrolScheduleRow[]>();
  for (const row of data ?? []) {
    const list = bySite.get(row.site_id) ?? [];
    list.push(toVersion(row));
    bySite.set(row.site_id, list);
  }
  return bySite;
}

/** The version in force on `day` and the next one after it, if any. */
export function currentAndNext(
  versions: readonly PatrolScheduleRow[],
  day: string,
): { current: PatrolScheduleRow | null; next: PatrolScheduleRow | null } {
  const current =
    versions.find(
      (v) => v.effectiveFrom <= day && (v.effectiveTo === null || v.effectiveTo >= day),
    ) ?? null;
  const next = versions.find((v) => v.effectiveFrom > day) ?? null;
  return { current, next };
}

const DB_REFUSALS: Record<string, { message: string; field?: string }> = {
  MLPT1: { message: "Rounds that have started are never changed. Set new rounds from a date." },
  MLPT2: { message: "Rounds change from tomorrow at the earliest.", field: "effectiveFrom" },
  MLPT3: { message: "Rounds are set on an active site. Restore the site first." },
  MLPT4: {
    message: "Choose the site's own active checkpoints. A site needs checkpoints before rounds.",
    field: "checkpointIds",
  },
  MLPT5: { message: "Check the rounds: the window, the time between rounds and the grace." },
  MLPT6: { message: "This site has no rounds to stop after that day.", field: "lastDay" },
  MLPT7: {
    message: "These rounds already changed today. Change them from tomorrow.",
    field: "effectiveFrom",
  },
  MLNS2: { message: "There's no fixed site here, so it takes no patrol rounds." },
  MLAR1: { message: "This part of the app is hidden for your role." },
};

/** Stopping rounds: the last night is today at the earliest (security review L1). */
const STOP_REFUSALS: Record<string, { message: string; field?: string }> = {
  MLPT2: { message: "Rounds stop from today at the earliest.", field: "lastDay" },
};

/** Database refusals in plain English, under the field they belong to. */
export function fromPatrolDbError(
  error: PostgrestError,
  overrides: Readonly<Record<string, { message: string; field?: string }>> = {},
): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't change patrol rounds.");
  }
  const known = overrides[error.code] ?? DB_REFUSALS[error.code];
  if (known) {
    throw new MutationError(
      "invalid",
      known.message,
      known.field ? { [known.field]: known.message } : {},
    );
  }
  if (error.code === "23514" || error.code === "23P01") {
    throw new MutationError(
      "invalid",
      "Check the rounds: the window, the time between rounds and the grace.",
    );
  }
  if (error.code === "23503") throw new MutationError("invalid", "That site wasn't found.");
  // Slice 11.0: any other refusal of ours says why in the central map (src/lib/refusals.ts).
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain);
  throw new Error(`Database refused the change (${error.code})`);
}

/** Sets a site's rounds from a date. The rounds in force end the day before. */
export const setPatrolScheduleSpec: MutationSpec<
  typeof setPatrolScheduleSchema,
  { id: string; siteId: string }
> = {
  schema: setPatrolScheduleSchema,
  roles: PATROL_SCHEDULE_WRITERS,
  module: "shifts",
  // A client's site is Clients, an office is Settings (assertSiteArea in run, as for checkpoints).
  area: null,
  run: async ({ supabase, organisationId, data, access, role }) => {
    await assertSiteArea({ supabase, organisationId, who: access ?? role }, data);
    const { data: id, error } = await supabase.rpc("set_patrol_schedule", {
      p_organisation_id: organisationId,
      p_site_id: data.siteId,
      p_effective_from: data.effectiveFrom,
      p_days_of_week: data.days,
      p_start_time: data.startTime,
      p_end_time: data.endTime,
      p_every_minutes: data.everyMinutes,
      p_grace_minutes: data.graceMinutes,
      // The generated type has no null; the function takes null for "every checkpoint".
      p_checkpoint_ids: data.checkpointIds as string[],
    });
    if (error) fromPatrolDbError(error);
    if (typeof id !== "string") throw new MutationError("failed", "The rounds were not saved.");
    return { id, siteId: data.siteId };
  },
};

export function setPatrolSchedule(input: unknown) {
  return mutate(setPatrolScheduleSpec, input);
}

/** Stops a site's rounds after a last day. */
export const stopPatrolScheduleSpec: MutationSpec<
  typeof stopPatrolScheduleSchema,
  { changed: number; siteId: string }
> = {
  schema: stopPatrolScheduleSchema,
  roles: PATROL_SCHEDULE_WRITERS,
  module: "shifts",
  area: null,
  run: async ({ supabase, organisationId, data, access, role }) => {
    await assertSiteArea({ supabase, organisationId, who: access ?? role }, data);
    const { data: changed, error } = await supabase.rpc("stop_patrol_schedule", {
      p_organisation_id: organisationId,
      p_site_id: data.siteId,
      p_last_day: data.lastDay,
    });
    if (error) fromPatrolDbError(error, STOP_REFUSALS);
    return { changed: changed ?? 0, siteId: data.siteId };
  },
};

export function stopPatrolSchedule(input: unknown) {
  return mutate(stopPatrolScheduleSpec, input);
}

export type { SetPatrolScheduleInput };
