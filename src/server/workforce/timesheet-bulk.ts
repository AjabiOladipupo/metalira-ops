import "server-only";

import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { periodFor } from "@/lib/timesheets/minutes";
import {
  LIST_BULK_LIMIT,
  actIdsSchema,
  confirmPlan,
  expectedDigestSchema,
  idSet,
  idsSchema,
  previewedSet,
  resolveSelection,
  type PreviewedSet,
} from "@/server/identity/bulk-selection";
import type { MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import {
  TIMESHEET_DECIDERS,
  fromApprovalDbError,
  approveCleanInParts,
  runApproveClean,
  type CleanResult,
} from "./timesheet-approval";
import {
  loadOfficeSiteIds,
  loadReviewRows,
  toReviewDay,
  type ReviewDay,
} from "./timesheet-review-data";
import { loadTimesheetSettings } from "./timesheets-data";

/**
 * "Approve selected" on the timesheet list (slice U.2): the days ticked in one pay period, through
 * 4.3's public.approve_clean_timesheet_lines. That function checks each day exactly as a single
 * approval does (the caller's scope: the worker's line manager, ops_manager, admin or owner;
 * never their own day; posted periods per 5.3's lock, pending days there are paid as arrears) and
 * approves only the clean ones: a flagged day, one that needs its time checked, a disputed or
 * running one, or one already decided is SKIPPED with its reason, not failed. At most 500 days.
 *
 * The preview is the same function's dry run, and its digest signs the days it would approve
 * (src/server/identity/bulk-selection.ts). The confirm passes only those days to the database:
 * a day the preview skipped is never approved, even if it became clean since; it is reported as
 * skipped in the preview. A confirm whose ticked days now resolve differently, or whose digest
 * isn't this user's preview, is refused (MLLB3). A day the caller can't read
 * (another company's, outside their scope, or gone) refuses the request (MLLB2). Each approval
 * writes its insert-only decision and Work Unit (audited by the row triggers); the run adds one
 * `timesheet.clean_approved` row with the counts.
 */

type Client = SupabaseClient<Database>;

const selection = {
  /** Any day in the pay period the list shows. */
  period: z.iso.date("Choose a period"),
  lineIds: idsSchema(LIST_BULK_LIMIT, "days"),
};

export const previewBulkTimesheetSchema = z.object(selection);
export const bulkApproveTimesheetSchema = z.object({
  ...selection,
  /** The days the preview said it would approve (signed by the digest). */
  actIds: actIdsSchema(LIST_BULK_LIMIT),
  expectedDigest: expectedDigestSchema,
});

const ACTION = "timesheets.bulk_approve";

/** The period's days the caller can read (public.timesheet_review_days decides who sees which). */
export async function loadPeriodDays(
  supabase: Client,
  organisationId: string,
  date: string,
): Promise<{
  timeZone: string;
  period: { start: string; end: string };
  days: ReviewDay[];
}> {
  const settings = await loadTimesheetSettings(supabase, organisationId);
  const period = periodFor(date, settings.payCycleStartDay);
  // Every day the list shows, past the 1,000 rows one answer holds (slice 13.10).
  const [rows, offices] = await Promise.all([
    loadReviewRows(supabase, organisationId, period, fromApprovalDbError),
    loadOfficeSiteIds(supabase, organisationId),
  ]);
  return {
    timeZone: settings.timeZone,
    period,
    days: rows.map((row) => toReviewDay(row, offices)),
  };
}

export interface BulkTimesheetResult extends CleanResult {
  /** Send `selection.act` and `selection.digest` back with the confirm. */
  selection: PreviewedSet;
  /** On a confirm: ticked days the preview skipped, left alone. */
  notInPreview: string[];
  /** On a confirm that stopped part way: the previewed days not sent or not saved. */
  notDone: string[];
}

export const previewBulkTimesheetSpec: MutationSpec<
  typeof previewBulkTimesheetSchema,
  BulkTimesheetResult
> = {
  area: "timesheets",
  module: "shifts",
  schema: previewBulkTimesheetSchema,
  roles: TIMESHEET_DECIDERS,
  run: async ({ supabase, organisationId, userId, data }) => {
    const { days } = await loadPeriodDays(supabase, organisationId, data.period);
    const ids = resolveSelection(data.lineIds, idSet(days.map((d) => d.id)));
    // The preview in the same parts as the confirm; any failure fails the preview.
    const { result, failure } = await approveCleanInParts(ids, true, (part) =>
      runApproveClean(supabase, organisationId, part, true),
    );
    if (failure) throw failure;
    const act = result.approved.map((a) => a.lineId);
    return {
      ...result,
      selection: previewedSet({ action: ACTION, userId, organisationId }, ids, act),
      notInPreview: [],
      notDone: [],
    };
  },
};

export const bulkApproveTimesheetSpec: MutationSpec<
  typeof bulkApproveTimesheetSchema,
  BulkTimesheetResult
> = {
  area: "timesheets",
  module: "shifts",
  schema: bulkApproveTimesheetSchema,
  roles: TIMESHEET_DECIDERS,
  run: async ({ supabase, organisationId, userId, data }) => {
    const scope = { action: ACTION, userId, organisationId };
    const { days } = await loadPeriodDays(supabase, organisationId, data.period);
    const plan = confirmPlan(
      scope,
      data.lineIds,
      idSet(days.map((d) => d.id)),
      data.actIds,
      data.expectedDigest,
    );
    // Only the days the preview said it would approve reach the database.
    // They go in parts that share one run id (each part's log row carries it).
    const runId = randomUUID();
    const { result, notDone, failure } = await approveCleanInParts(plan.act, false, (part) =>
      runApproveClean(supabase, organisationId, part, false, runId),
    );
    // Nothing saved: the plain refusal, as before.
    if (failure && result.approved.length + result.refused.length === 0) throw failure;
    return {
      ...result,
      selection: previewedSet(scope, plan.ids, plan.act),
      notInPreview: plan.rest,
      notDone,
    };
  },
  // Each part's call writes its decisions, Work Units and log row in its own transaction.
};
