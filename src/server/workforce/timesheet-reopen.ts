import "server-only";

import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { reopenSkipCode, type ReopenSkipCode } from "@/lib/timesheets/reopen";
import {
  LIST_BULK_LIMIT,
  ListChanged,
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

import { TIMESHEET_REOPENERS, fromApprovalDbError, reopenLineSchema } from "./timesheet-approval";
import { loadPeriodDays } from "./timesheet-bulk";

/**
 * "Reopen selected" on /app/timesheets (slice TS.3, owner, 12 Dec 2026: "Yes, build and merge"):
 * the approved or rejected days ticked in one pay period (at most 500), one reason for all
 * (rejected days too: owner, 12 Dec 2026, as the single Reopen). Same shape as
 * bulk approve and bulk adjust (slice TS.1): a preview first, then a confirm of only the days the
 * preview showed, signed by the digest (src/server/identity/bulk-selection.ts).
 *
 * Roles exactly as the single Reopen (TIMESHEET_REOPENERS: owner, super admin, admin,
 * ops_manager); the database decides (public.bulk_reopen_timesheet_lines): each day goes through
 * the single reopen's own code (private.timesheet_reopen_apply), so the rules can't drift: never
 * one's own day, only days the person can decide, never a posted period (MLTA5) or a billed day
 * (MLINB); the decision `reopened` with the reason and actor, the Work Unit cancelled. Bulk also
 * names days not decided yet (pending, disputed) and skips days in a payroll run in review,
 * approved or released, or whose pay is released.
 *
 * The preview pins each day's latest decision. The pins travel with the confirm and are signed
 * by the digest, and the database skips a day whose latest decision is no longer its pin
 * (`changed`), so a day reopened and approved again since the preview is left alone.
 *
 * No notice: the single reopen tells nobody (the worker is told when the day is decided again).
 */

type Client = SupabaseClient<Database>;

const ACTION = "timesheets.bulk_reopen";

const reopenReason = reopenLineSchema.shape.reason;

export const previewBulkReopenSchema = z.object({
  /** Any day in the pay period the list shows. */
  period: z.iso.date("Choose a period"),
  lineIds: idsSchema(LIST_BULK_LIMIT, "days"),
  reason: reopenReason,
});

export const bulkReopenSchema = previewBulkReopenSchema.extend({
  /** The days the preview said it would reopen (signed by the digest). */
  actIds: actIdsSchema(LIST_BULK_LIMIT),
  expectedDigest: expectedDigestSchema,
  /** Each previewed day's latest decision, as the preview gave it (signed by the digest). */
  pins: z
    .record(z.uuid(), z.uuid(), "Preview the change first")
    .refine((r) => Object.keys(r).length <= LIST_BULK_LIMIT, "Preview the change first"),
});

export type BulkReopenInput = z.infer<typeof previewBulkReopenSchema>;

/** The pins sorted by day, lower-cased, so the digest doesn't depend on their order. */
function sortedPins(pins: Readonly<Record<string, string>>): [string, string][] {
  return Object.entries(pins)
    .map(([k, v]) => [k.toLowerCase(), v.toLowerCase()] as [string, string])
    .sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * The digest's scope: the action, the user and company, the reason and the pins, so a confirm
 * can't change the reason or claim another state of a day after the preview.
 */
export function reopenScope(
  userId: string,
  organisationId: string,
  reason: string,
  pins: Readonly<Record<string, string>>,
): PreviewScope {
  return {
    action: `${ACTION}:${JSON.stringify([reason, sortedPins(pins)])}`,
    userId,
    organisationId,
  };
}

export interface ReopenedDay {
  lineId: string;
  workerName: string | null;
  siteName: string | null;
  workDate: string;
  /** The day's status before the reopen. */
  was: "approved" | "rejected";
  /** The day's latest decision before the reopen. */
  pin: string;
  before: { workedMinutes: number; otMinutes: number };
  after: { workedMinutes: number; otMinutes: number; exceptions: string[] };
  /** The day had a Work Unit, which the reopen cancels. */
  workUnit: boolean;
  /** Its period's payroll run (or a run holding the day) is a draft: recalculate it after. */
  runInDraft: boolean;
}

export interface SkippedReopen {
  lineId: string;
  code: ReopenSkipCode;
  workerName: string | null;
  workDate: string | null;
}

export interface BulkReopenRun {
  dryRun: boolean;
  done: ReopenedDay[];
  skipped: SkippedReopen[];
}

export interface BulkReopenResult extends BulkReopenRun {
  /** Send `selection.act`, `selection.digest` and `pins` back with the confirm. */
  selection: PreviewedSet;
  pins: Record<string, string>;
  /** On a confirm: ticked days the preview skipped, left alone. */
  notInPreview: string[];
  /** On a confirm that stopped part way (a chunk failed): the days not sent or not saved. */
  notDone: string[];
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** The database's answer. */
export function parseBulkReopen(value: unknown): BulkReopenRun {
  const r = record(value);
  const list = (v: unknown) => (Array.isArray(v) ? v.map(record) : []);
  return {
    dryRun: r.dry_run === true,
    done: list(r.done).map((d) => {
      const before = record(d.before);
      const after = record(d.after);
      return {
        lineId: String(d.line_id ?? ""),
        workerName: str(d.worker_name),
        siteName: str(d.site_name),
        workDate: String(d.work_date ?? ""),
        was: d.was === "rejected" ? ("rejected" as const) : ("approved" as const),
        pin: String(d.pin ?? ""),
        before: {
          workedMinutes: Number(before.worked_minutes ?? 0),
          otMinutes: Number(before.ot_minutes ?? 0),
        },
        after: {
          workedMinutes: Number(after.worked_minutes ?? 0),
          otMinutes: Number(after.ot_minutes ?? 0),
          exceptions: Array.isArray(after.exceptions) ? after.exceptions.map(String) : [],
        },
        workUnit: d.work_unit === true,
        runInDraft: d.run_in_draft === true,
      };
    }),
    skipped: list(r.skipped).map((s) => ({
      lineId: String(s.line_id ?? ""),
      code: reopenSkipCode(s.code),
      workerName: str(s.worker_name),
      workDate: str(s.work_date),
    })),
  };
}

/** Days a call, each call its own transaction (as TS.1's bulk adjust). */
export const REOPEN_CHUNK = 100;

/** What the chunks came to together; `failure` is the error that stopped them, if any. */
export interface ReopenChunks {
  run: BulkReopenRun;
  notDone: string[];
  failure: unknown;
}

/**
 * Sends `ids` in order in chunks of `size` and joins the answers. A chunk that fails stops the
 * run: earlier chunks stay saved, and the failed chunk's days and all later ones come back as
 * `notDone` with the error. Trying again is safe: a reopened day is pending, so it is skipped.
 */
export async function reopenInChunks(
  ids: readonly string[],
  dryRun: boolean,
  send: (chunk: string[]) => Promise<BulkReopenRun>,
  size = REOPEN_CHUNK,
): Promise<ReopenChunks> {
  const joined: ReopenChunks = {
    run: { dryRun, done: [], skipped: [] },
    notDone: [],
    failure: null,
  };
  for (let start = 0; start < ids.length; start += size) {
    const chunk = ids.slice(start, start + size);
    try {
      const run = await send(chunk);
      joined.run.done.push(...run.done);
      joined.run.skipped.push(...run.skipped);
    } catch (error) {
      joined.notDone = ids.slice(start);
      joined.failure = error;
      break;
    }
  }
  return joined;
}

async function runBulkReopen(
  supabase: Client,
  organisationId: string,
  reason: string,
  lineIds: string[],
  dryRun: boolean,
  options: { runId?: string; pins?: Record<string, string> } = {},
): Promise<BulkReopenRun> {
  if (lineIds.length === 0) return { dryRun, done: [], skipped: [] };
  const { data, error } = await supabase.rpc("bulk_reopen_timesheet_lines", {
    p_organisation_id: organisationId,
    p_line_ids: lineIds,
    p_reason: reason,
    p_dry_run: dryRun,
    ...(options.runId ? { p_run_id: options.runId } : {}),
    ...(options.pins ? { p_pins: options.pins } : {}),
  });
  if (error) fromApprovalDbError(error);
  return parseBulkReopen(data);
}

export const previewBulkReopenSpec: MutationSpec<typeof previewBulkReopenSchema, BulkReopenResult> =
  {
    area: "timesheets",
    module: "shifts",
    schema: previewBulkReopenSchema,
    roles: TIMESHEET_REOPENERS,
    run: async ({ supabase, organisationId, userId, data }) => {
      const { days } = await loadPeriodDays(supabase, organisationId, data.period);
      const ids = resolveSelection(data.lineIds, idSet(days.map((d) => d.id)));
      // The preview in the same chunks as the confirm; any failure fails the preview.
      const { run, failure } = await reopenInChunks(ids, true, (chunk) =>
        runBulkReopen(supabase, organisationId, data.reason, chunk, true),
      );
      if (failure) throw failure;
      const pins = Object.fromEntries(run.done.map((d) => [d.lineId.toLowerCase(), d.pin]));
      return {
        ...run,
        pins,
        selection: previewedSet(
          reopenScope(userId, organisationId, data.reason, pins),
          ids,
          run.done.map((d) => d.lineId),
        ),
        notInPreview: [],
        notDone: [],
      };
    },
  };

export const bulkReopenSpec: MutationSpec<typeof bulkReopenSchema, BulkReopenResult> = {
  area: "timesheets",
  module: "shifts",
  schema: bulkReopenSchema,
  roles: TIMESHEET_REOPENERS,
  run: async ({ supabase, organisationId, userId, data }) => {
    const pins = Object.fromEntries(sortedPins(data.pins));
    const scope = reopenScope(userId, organisationId, data.reason, pins);
    const { days } = await loadPeriodDays(supabase, organisationId, data.period);
    const plan = confirmPlan(
      scope,
      data.lineIds,
      idSet(days.map((d) => d.id)),
      data.actIds,
      data.expectedDigest,
    );
    // The pins name exactly the days to reopen (the digest already signs both).
    const pinned = Object.keys(pins);
    if (pinned.length !== plan.act.length || plan.act.some((id) => !(id in pins))) {
      throw new ListChanged();
    }
    // Only the previewed days reach the database, in chunks that share one run id.
    const runId = randomUUID();
    const { run, notDone, failure } = await reopenInChunks(plan.act, false, (chunk) =>
      runBulkReopen(supabase, organisationId, data.reason, chunk, false, {
        runId,
        pins: Object.fromEntries(chunk.map((id) => [id, pins[id]!])),
      }),
    );
    if (failure && run.done.length === 0 && run.skipped.length === 0) throw failure;
    return {
      ...run,
      pins,
      selection: previewedSet(scope, plan.ids, plan.act),
      notInPreview: plan.rest,
      notDone,
    };
  },
  // Each chunk's call writes its decisions, cancelled Work Units and its audit row (with the
  // run id) in its own transaction; each row is audited by its trigger.
};
