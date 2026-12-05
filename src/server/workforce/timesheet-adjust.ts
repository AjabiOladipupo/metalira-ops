import "server-only";

import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import {
  TIME_OF_DAY,
  adjustApproveCode,
  adjustSkipCode,
  hoursAndMinutes,
  type AdjustApproveCode,
  type AdjustSkipCode,
} from "@/lib/timesheets/adjust";
import { formatMinutes } from "@/lib/timesheets/minutes";
import {
  LIST_BULK_LIMIT,
  actIdsSchema,
  confirmPlan,
  expectedDigestSchema,
  idSet,
  idsSchema,
  previewedSet,
  resolveSelection,
  type PreviewScope,
  type PreviewedSet,
} from "@/server/identity/bulk-selection";
import type { MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { adjustedNotice, fromApprovalDbError, tellWorker } from "./timesheet-approval";
import { loadPeriodDays } from "./timesheet-bulk";
import { TIMESHEET_CORRECTORS, correctionReasonField } from "./timesheets";

/**
 * "Adjust hours" for many days on /app/timesheets (slice TS.1, owner's plan of 5 Dec 2026): the
 * days ticked in one pay period (at most 500, as bulk approve), one reason for all, and either
 * clock-in and clock-out as 24-hour times of day (on each day's own work date in the company's
 * zone; a clock-out earlier than the clock-in is the next day) or hours worked and overtime
 * (together at most 24 hours). "Also approve these days" is offered, off by default.
 *
 * Roles exactly as the single Adjust hours (TIMESHEET_CORRECTORS): owner, super admin, admin and
 * ops_manager any day; hr, finance and line managers their reportees' only; never one's own day.
 * The database decides (public.bulk_adjust_timesheet_lines): each day goes through the single
 * correction's own checks, and a day that fails one is SKIPPED with its reason (owner decision:
 * skip and list why, like bulk approve); corrections are insert-only rows with the reason and
 * actor, the punches never change. A corrected day that can't be approved stays corrected and
 * says why.
 *
 * The preview is the same function's dry run. Its digest (src/server/identity/bulk-selection.ts)
 * signs the ticked days, the days it would adjust AND what the adjustment is (mode, times or
 * minutes, the reason, approve or not), so a confirm with other values, or other days, is
 * refused as changed (MLLB3). Only the previewed days reach the database at confirm.
 *
 * The worker is told as the single adjustment does (the inbox, and email inside the caps): one
 * notice per worker per run, the single notice's own words for one day, a list for several, so a
 * 500-day run doesn't spend the company's email cap on one person.
 */

type Client = SupabaseClient<Database>;

const ACTION = "timesheets.bulk_adjust";

const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

const wholeNumber = (label: string, max: number) =>
  z.preprocess(
    blank,
    z.coerce
      .number(`Give the ${label} as a number`)
      .int(`Whole ${label} only`)
      .min(0, "0 or more")
      .max(max, `${max} at most`)
      .optional(),
  );

const timeField = (message: string) =>
  z.preprocess(blank, z.string().regex(TIME_OF_DAY, message).optional());

const adjustment = {
  /** Any day in the pay period the list shows. */
  period: z.iso.date("Choose a period"),
  lineIds: idsSchema(LIST_BULK_LIMIT, "days"),
  mode: z.enum(["times", "minutes"], "Choose what to set"),
  clockIn: timeField("Give the clock-in as a 24-hour time, such as 07:00"),
  clockOut: timeField("Give the clock-out as a 24-hour time, such as 19:00"),
  workedHours: wholeNumber("hours", 24),
  workedMins: wholeNumber("minutes", 59),
  otHours: wholeNumber("hours", 24),
  otMins: wholeNumber("minutes", 59),
  reason: correctionReasonField,
  approve: z.preprocess((v) => v === true || v === "1" || v === "on", z.boolean()).default(false),
};

export interface BulkAdjustment {
  period: string;
  lineIds: string[];
  mode: "times" | "minutes";
  clockIn: string | null;
  clockOut: string | null;
  minutes: number | null;
  otMinutes: number | null;
  reason: string;
  approve: boolean;
}

function checked<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape).superRefine((v, ctx) => {
    const value = v as unknown as Record<string, unknown>;
    if (value.mode === "times") {
      if (value.clockIn === undefined) {
        ctx.addIssue({ code: "custom", path: ["clockIn"], message: "Give the clock-in" });
      }
      if (value.clockOut === undefined) {
        ctx.addIssue({ code: "custom", path: ["clockOut"], message: "Give the clock-out" });
      }
      if (value.clockIn !== undefined && value.clockIn === value.clockOut) {
        ctx.addIssue({
          code: "custom",
          path: ["clockOut"],
          message: "The clock-out must be after the clock-in",
        });
      }
      return;
    }
    if (value.workedHours === undefined && value.workedMins === undefined) {
      ctx.addIssue({ code: "custom", path: ["workedHours"], message: "Give the hours worked" });
      return;
    }
    const worked = hoursAndMinutes(Number(value.workedHours ?? 0), Number(value.workedMins ?? 0));
    const ot = hoursAndMinutes(Number(value.otHours ?? 0), Number(value.otMins ?? 0));
    if (worked === null) {
      ctx.addIssue({ code: "custom", path: ["workedHours"], message: "24 hours at most" });
    } else if (ot === null || worked + ot > 1440) {
      ctx.addIssue({
        code: "custom",
        path: ["otHours"],
        message: "Hours worked and overtime together can't pass 24 hours",
      });
    }
  });
}

function toAdjustment(v: Record<string, unknown>): BulkAdjustment {
  const times = v.mode === "times";
  return {
    period: String(v.period),
    lineIds: v.lineIds as string[],
    mode: times ? "times" : "minutes",
    clockIn: times ? String(v.clockIn) : null,
    clockOut: times ? String(v.clockOut) : null,
    minutes: times ? null : Number(v.workedHours ?? 0) * 60 + Number(v.workedMins ?? 0),
    otMinutes: times ? null : Number(v.otHours ?? 0) * 60 + Number(v.otMins ?? 0),
    reason: String(v.reason),
    approve: v.approve === true,
  };
}

export const previewBulkAdjustSchema = checked(adjustment).transform((v) =>
  toAdjustment(v as unknown as Record<string, unknown>),
);

export const bulkAdjustSchema = checked({
  ...adjustment,
  /** The days the preview said it would adjust (signed by the digest). */
  actIds: actIdsSchema(LIST_BULK_LIMIT),
  expectedDigest: expectedDigestSchema,
}).transform((v) => ({
  ...toAdjustment(v as unknown as Record<string, unknown>),
  actIds: v.actIds,
  expectedDigest: v.expectedDigest,
}));

/**
 * The digest's scope: the action, the user and company, and what the adjustment is, so a confirm
 * can't change the times, minutes, reason or approval after the preview.
 */
export function adjustScope(
  userId: string,
  organisationId: string,
  a: Omit<BulkAdjustment, "period" | "lineIds">,
): PreviewScope {
  const what = JSON.stringify([
    a.mode,
    a.clockIn,
    a.clockOut,
    a.minutes,
    a.otMinutes,
    a.reason,
    a.approve,
  ]);
  return { action: `${ACTION}:${what}`, userId, organisationId };
}

export interface AdjustedDay {
  lineId: string;
  workerName: string | null;
  workDate: string;
  before: { workedMinutes: number; otMinutes: number };
  after: { workedMinutes: number; otMinutes: number; exceptions: string[] };
  approved: boolean;
  /** Why "Also approve" didn't approve it; null when approved or not asked. */
  approveCode: AdjustApproveCode | null;
  /** The day's period has a regular payroll run in review: the run needs recalculating. */
  runInReview: boolean;
}

export interface SkippedDay {
  lineId: string;
  code: AdjustSkipCode;
  workerName: string | null;
  workDate: string | null;
}

export interface BulkAdjustRun {
  dryRun: boolean;
  done: AdjustedDay[];
  skipped: SkippedDay[];
}

export interface BulkAdjustResult extends BulkAdjustRun {
  /** Send `selection.act` and `selection.digest` back with the confirm. */
  selection: PreviewedSet;
  /** On a confirm: ticked days the preview skipped, left alone. */
  notInPreview: string[];
  /**
   * On a confirm that stopped part way (a chunk failed): the previewed days not sent or not
   * saved. Empty when every chunk was saved.
   */
  notDone: string[];
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** The database's answer, with the worker ids kept apart for the notices only. */
export function parseBulkAdjust(value: unknown): {
  run: BulkAdjustRun;
  workers: Map<string, string>;
} {
  const r = record(value);
  const list = (v: unknown) => (Array.isArray(v) ? v.map(record) : []);
  const workers = new Map<string, string>();
  const done = list(r.done).map((d) => {
    const lineId = String(d.line_id ?? "");
    const workerId = str(d.worker_id);
    if (workerId) workers.set(lineId, workerId);
    const before = record(d.before);
    const after = record(d.after);
    return {
      lineId,
      workerName: str(d.worker_name),
      workDate: String(d.work_date ?? ""),
      before: {
        workedMinutes: Number(before.worked_minutes ?? 0),
        otMinutes: Number(before.ot_minutes ?? 0),
      },
      after: {
        workedMinutes: Number(after.worked_minutes ?? 0),
        otMinutes: Number(after.ot_minutes ?? 0),
        exceptions: Array.isArray(after.exceptions) ? after.exceptions.map(String) : [],
      },
      approved: d.approved === true,
      approveCode: d.approved === true ? null : adjustApproveCode(d.approve_code),
      runInReview: d.run_in_review === true,
    };
  });
  const skipped = list(r.skipped).map((s) => ({
    lineId: String(s.line_id ?? ""),
    code: adjustSkipCode(s.code),
    workerName: str(s.worker_name),
    workDate: str(s.work_date),
  }));
  return { run: { dryRun: r.dry_run === true, done, skipped }, workers };
}

/**
 * The server sends a run's days in chunks of at most this many, each its own call and so its own
 * transaction, inside the database's 8-second limit (Claude default under the owner's
 * delegation, 5 Dec 2026). The database still takes up to 500 days in one direct call.
 */
export const ADJUST_CHUNK = 100;

/** One chunk's answer: its run and the worker of each adjusted day (for the notices only). */
export interface ChunkAnswer {
  run: BulkAdjustRun;
  workers: Map<string, string>;
}

/** What the chunks came to together; `failure` is the error that stopped them, if any. */
export interface ChunkedAnswer extends ChunkAnswer {
  /** The days of chunks that were not saved (the failed chunk and every one after it). */
  notDone: string[];
  failure: unknown;
}

/**
 * Sends `ids` in order in chunks of `size`, one after another, and joins the answers. A chunk
 * that fails stops the run: the days of earlier chunks stay saved and are returned, and the
 * failed chunk's days and all later ones come back as `notDone` with the error. Retrying them is
 * safe: a day already saved comes back `unchanged`, or `decided` once approved.
 */
export async function adjustInChunks(
  ids: readonly string[],
  dryRun: boolean,
  send: (chunk: string[]) => Promise<ChunkAnswer>,
  size = ADJUST_CHUNK,
): Promise<ChunkedAnswer> {
  const joined: ChunkedAnswer = {
    run: { dryRun, done: [], skipped: [] },
    workers: new Map(),
    notDone: [],
    failure: null,
  };
  for (let start = 0; start < ids.length; start += size) {
    const chunk = ids.slice(start, start + size);
    try {
      const { run, workers } = await send(chunk);
      joined.run.done.push(...run.done);
      joined.run.skipped.push(...run.skipped);
      for (const [lineId, workerId] of workers) joined.workers.set(lineId, workerId);
    } catch (error) {
      joined.notDone = ids.slice(start);
      joined.failure = error;
      break;
    }
  }
  return joined;
}

async function runBulkAdjust(
  supabase: Client,
  organisationId: string,
  a: BulkAdjustment,
  lineIds: string[],
  dryRun: boolean,
  runId: string | null = null,
): Promise<ChunkAnswer> {
  // Nothing left to adjust (none of the days is on the screen now, or the preview adjusted none):
  // nothing to ask the database, which refuses an empty list.
  if (lineIds.length === 0) {
    return { run: { dryRun, done: [], skipped: [] }, workers: new Map<string, string>() };
  }
  const { data, error } = await supabase.rpc("bulk_adjust_timesheet_lines", {
    p_organisation_id: organisationId,
    p_line_ids: lineIds,
    p_mode: a.mode,
    p_reason: a.reason,
    ...(a.mode === "times"
      ? { p_clock_in: a.clockIn ?? undefined, p_clock_out: a.clockOut ?? undefined }
      : { p_minutes: a.minutes ?? 0, p_ot_minutes: a.otMinutes ?? 0 }),
    p_approve: a.approve,
    p_dry_run: dryRun,
    ...(runId ? { p_run_id: runId } : {}),
  });
  if (error) fromApprovalDbError(error);
  return parseBulkAdjust(data);
}

/** "8 h worked", "8 h worked, 1 h overtime". */
function hoursText(worked: number, ot: number): string {
  return ot > 0
    ? `${formatMinutes(worked)} worked, ${formatMinutes(ot)} overtime`
    : `${formatMinutes(worked)} worked`;
}

/** At most this many days are listed in one worker's notice; the rest are counted. */
const NOTICE_DAYS = 10;
/** The inbox body's limit (src/lib/inbox.ts) and the share the reason may take of it. */
const NOTICE_BODY_MAX = 1000;
const NOTICE_REASON = 300;

/** One worker's notice for several corrected days: each date with its new hours, and the reason. */
export function bulkAdjustedNotice(
  days: readonly { workDate: string; workedMinutes: number; otMinutes: number }[],
  reason: string,
) {
  const sorted = [...days].sort((a, b) => a.workDate.localeCompare(b.workDate));
  // The inbox takes at most 1,000 characters (security review L2): the reason is cut to
  // NOTICE_REASON characters and the days listed only while they fit, the rest counted.
  const tail = `Reason: ${clip(reason, NOTICE_REASON)}\nOpen My hours to see the days. If one is wrong, tap "This is wrong" and say why.`;
  const moreLine = (n: number) => `and ${n} more ${n === 1 ? "day" : "days"}`;
  const reserve = moreLine(sorted.length).length + 1;
  const lines: string[] = [];
  let used = tail.length;
  for (const d of sorted.slice(0, NOTICE_DAYS)) {
    const line = `${formatDate(d.workDate)}: ${hoursText(d.workedMinutes, d.otMinutes)}`;
    if (used + line.length + 1 + reserve > NOTICE_BODY_MAX) break;
    lines.push(line);
    used += line.length + 1;
  }
  const more = sorted.length - lines.length;
  if (more > 0) lines.push(moreLine(more));
  return {
    kind: "timesheet_adjusted",
    title: `Your hours on ${sorted.length} days were corrected`,
    body: `${lines.join("\n")}\n${tail}`,
    link: "/m/hours",
  };
}

/** The text cut to `max` characters, ending with an ellipsis when cut. */
function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/** Tells each worker once, a few at a time; a failed notice never undoes the adjustment. */
async function tellWorkers(
  organisationId: string,
  run: BulkAdjustRun,
  workers: ReadonlyMap<string, string>,
  reason: string,
): Promise<void> {
  const byWorker = new Map<string, AdjustedDay[]>();
  for (const day of run.done) {
    const workerId = workers.get(day.lineId);
    if (!workerId) continue;
    byWorker.set(workerId, [...(byWorker.get(workerId) ?? []), day]);
  }
  const queue = [...byWorker];
  const next = async (): Promise<void> => {
    const item = queue.shift();
    if (!item) return;
    const [workerId, days] = item;
    const notice =
      days.length === 1
        ? adjustedNotice(
            days[0]!.workDate,
            days[0]!.after.workedMinutes,
            days[0]!.after.otMinutes,
            reason,
          )
        : bulkAdjustedNotice(
            days.map((d) => ({
              workDate: d.workDate,
              workedMinutes: d.after.workedMinutes,
              otMinutes: d.after.otMinutes,
            })),
            reason,
          );
    await tellWorker(organisationId, workerId, notice);
    return next();
  };
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, next));
}

export const previewBulkAdjustSpec: MutationSpec<typeof previewBulkAdjustSchema, BulkAdjustResult> =
  {
    area: "timesheets",
    module: "shifts",
    schema: previewBulkAdjustSchema,
    roles: TIMESHEET_CORRECTORS,
    run: async ({ supabase, organisationId, userId, data }) => {
      const { days } = await loadPeriodDays(supabase, organisationId, data.period);
      const ids = resolveSelection(data.lineIds, idSet(days.map((d) => d.id)));
      // The preview in the same chunks as the confirm; any failure fails the preview.
      const { run, failure } = await adjustInChunks(ids, true, (chunk) =>
        runBulkAdjust(supabase, organisationId, data, chunk, true),
      );
      if (failure) throw failure;
      return {
        ...run,
        selection: previewedSet(
          adjustScope(userId, organisationId, data),
          ids,
          run.done.map((d) => d.lineId),
        ),
        notInPreview: [],
        notDone: [],
      };
    },
  };

export const bulkAdjustSpec: MutationSpec<typeof bulkAdjustSchema, BulkAdjustResult> = {
  area: "timesheets",
  module: "shifts",
  schema: bulkAdjustSchema,
  roles: TIMESHEET_CORRECTORS,
  run: async ({ supabase, organisationId, userId, data }) => {
    const scope = adjustScope(userId, organisationId, data);
    const { days } = await loadPeriodDays(supabase, organisationId, data.period);
    const plan = confirmPlan(
      scope,
      data.lineIds,
      idSet(days.map((d) => d.id)),
      data.actIds,
      data.expectedDigest,
    );
    // Only the days the preview said it would adjust reach the database, in chunks that share
    // one run id (each chunk's audit row carries it).
    const runId = randomUUID();
    const { run, workers, notDone, failure } = await adjustInChunks(plan.act, false, (chunk) =>
      runBulkAdjust(supabase, organisationId, data, chunk, false, runId),
    );
    // Nothing saved: the plain refusal, as before.
    if (failure && run.done.length === 0 && run.skipped.length === 0) throw failure;
    // One notice a worker for the whole run, after the last chunk.
    await tellWorkers(organisationId, run, workers, data.reason);
    return {
      ...run,
      selection: previewedSet(scope, plan.ids, plan.act),
      notInPreview: plan.rest,
      notDone,
    };
  },
  // Each chunk's call writes its corrections, any decisions and Work Units and its audit row
  // (with the run id) in its own transaction; each row is audited by its trigger.
};
