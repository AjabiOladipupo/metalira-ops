"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";

import { APP_HOME_PATH, BRANCH_HOME_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { getSession } from "@/server/identity/session";
import { errorSummary } from "@/lib/observability/scrub";
import { refusalText } from "@/lib/refusals";
import { formFields } from "@/server/identity/schemas";
import { toPublishResult } from "@/lib/roster-publish";
import { notifyPublishedRoster } from "@/server/workforce/roster-notify";
import { rejectedNotice, tellWorker } from "@/server/workforce/timesheet-approval";

import {
  assignBranchSchema,
  decideBranchHoursSchema,
  decideBranchLeaveSchema,
  publishBranchSchema,
  removeBranchSchema,
} from "./branch-schemas";
import { notifyLeaveDeciders, notifyWorkerOfLeave } from "./leave-notices";

/**
 * What a manager limited to branches can change (slice 4.3c). Each is one database function that
 * checks the person, the branch and the worker again, and writes the audit rows.
 */
export type BranchState = { ok: boolean; message: string } | null;

/** The verified session of a limited manager. The database checks again on every call. */
async function requireBranch() {
  const session = await getSession();
  if (!session) redirect(SIGN_IN_PATH);
  if (!session.branch) redirect(APP_HOME_PATH);
  return {
    organisationId: session.branch.organisationId,
    supabase: await createServerSupabase(),
  };
}

function failed(error: { code?: string; message: string }): BranchState {
  const plain = refusalText(error.code);
  if (plain) return { ok: false, message: plain };
  if (["P0002", "42501", "22023"].includes(error.code ?? ""))
    return { ok: false, message: error.message };
  console.error("branch.save_failed:", errorSummary(error));
  return { ok: false, message: "That was not saved. Try again in a minute." };
}

const invalid: BranchState = { ok: false, message: "Check the form and try again." };

export async function assignBranchShiftAction(
  _prev: BranchState,
  formData: FormData,
): Promise<BranchState> {
  const input = assignBranchSchema.safeParse(formFields(formData));
  if (!input.success) return { ok: false, message: "Choose a person." };
  const { organisationId, supabase } = await requireBranch();
  const { error } = await supabase.rpc("branch_assign_shift", {
    p_organisation_id: organisationId,
    p_post_id: input.data.postId,
    p_shift_date: input.data.date,
    p_worker_id: input.data.workerId,
  });
  if (error) return failed(error);
  revalidatePath(`${BRANCH_HOME_PATH}/rota`);
  return { ok: true, message: "Added. Publish the week to tell them." };
}

export async function removeBranchShiftAction(
  _prev: BranchState,
  formData: FormData,
): Promise<BranchState> {
  const input = removeBranchSchema.safeParse(formFields(formData));
  if (!input.success) return invalid;
  const { organisationId, supabase } = await requireBranch();
  const { error } = await supabase.rpc("branch_remove_shift", {
    p_organisation_id: organisationId,
    p_assignment_id: input.data.assignmentId,
  });
  if (error) return failed(error);
  revalidatePath(`${BRANCH_HOME_PATH}/rota`);
  return { ok: true, message: "Taken off." };
}

export async function publishBranchRotaAction(
  _prev: BranchState,
  formData: FormData,
): Promise<BranchState> {
  const input = publishBranchSchema.safeParse(formFields(formData));
  if (!input.success) return invalid;
  const { organisationId, supabase } = await requireBranch();
  const { data, error } = await supabase.rpc("branch_publish_rota", {
    p_organisation_id: organisationId,
    p_site_id: input.data.siteId,
    p_week_start: input.data.weekStart,
    p_dry_run: false,
  });
  if (error) return failed(error);
  const result = toPublishResult(data);
  after(async () => void (await notifyPublishedRoster(organisationId, result)));
  revalidatePath(`${BRANCH_HOME_PATH}/rota`);
  return { ok: true, message: `Published. ${result.affected.length} will be told.` };
}

export async function decideBranchHoursAction(
  _prev: BranchState,
  formData: FormData,
): Promise<BranchState> {
  const input = decideBranchHoursSchema.safeParse(formFields(formData));
  if (!input.success) return invalid;
  const { organisationId, supabase } = await requireBranch();
  const { data, error } = await supabase.rpc("branch_decide_hours", {
    p_organisation_id: organisationId,
    p_line_id: input.data.lineId,
    p_decision: input.data.decision,
    p_reason: input.data.reason,
  });
  if (error) return failed(error);
  // The worker is told of a rejection as from the Timesheets screen (rejectLineSpec).
  if (input.data.decision === "rejected") {
    const day = z.object({ worker_id: z.string(), work_date: z.string() }).safeParse(data);
    if (day.success) {
      await tellWorker(
        organisationId,
        day.data.worker_id,
        rejectedNotice(day.data.work_date, input.data.reason ?? ""),
      );
    }
  }
  revalidatePath(BRANCH_HOME_PATH, "layout");
  return { ok: true, message: input.data.decision === "approved" ? "Approved." : "Rejected." };
}

export async function decideBranchLeaveAction(
  _prev: BranchState,
  formData: FormData,
): Promise<BranchState> {
  const input = decideBranchLeaveSchema.safeParse(formFields(formData));
  if (!input.success) return invalid;
  const { organisationId, supabase } = await requireBranch();
  const { data, error } = await supabase.rpc("branch_decide_leave", {
    p_organisation_id: organisationId,
    p_request_id: input.data.requestId,
    p_decision: input.data.decision,
    p_note: input.data.note,
  });
  if (error) return failed(error);
  const status = z.object({ status: z.string() }).parse(data).status;
  const id = input.data.requestId;
  after(async () => {
    if (status === "pending_hr") {
      await notifyWorkerOfLeave(organisationId, id, "line_manager_approved");
      await notifyLeaveDeciders(organisationId, id, "hr");
    } else {
      await notifyWorkerOfLeave(organisationId, id, "line_manager_declined");
    }
  });
  revalidatePath(BRANCH_HOME_PATH, "layout");
  return {
    ok: true,
    message: status === "pending_hr" ? "Approved. HR decides next." : "Declined.",
  };
}
