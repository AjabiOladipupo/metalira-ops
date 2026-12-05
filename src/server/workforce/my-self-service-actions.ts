"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { workerMessages } from "@/lib/messages/worker";
import type { PayslipLink } from "@/server/payroll/payslip-documents";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { notifyLeaveDeciders } from "@/server/people/leave-notices";

import type { WorkerActionState } from "./action-state";
import {
  cancelMyLeaveSpec,
  disputeMyDaySpec,
  downloadMyOwnPayslipSpec,
  requestMyLeaveSpec,
  withdrawMyNoticeSpec,
} from "./my-self-service";
import { acceptMyNoticeSpec } from "./my-time";

/**
 * Server Actions behind a linked manager's own self-service (slice MC.2): My hours ("This is
 * wrong"), My leave (ask, cancel while waiting), the notices page (withdraw, agree again) and My
 * pay (download one's own payslip). Each goes through `mutate()` (manager session, Zod, the link
 * check), then the worker app's own server code. They answer as the worker app's forms do, so the
 * same forms serve both apps. Logs carry error names only, never text typed, pay or URLs.
 */

const FAILED = "That was not sent. Try again in a minute.";

function refusal(error: unknown, where: string, failed = FAILED): WorkerActionState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden" || error.code === "invalid") {
      const field = Object.values(error.fieldErrors).find(Boolean);
      return { ok: false, message: error.message || field || failed };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error(
    `workforce.${where}_failed:`,
    cause instanceof Error ? cause.name : "unknown error",
  );
  return { ok: false, message: failed };
}

/** "This is wrong" on one of the linked record's days (My hours). */
export async function disputeMyDayAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  try {
    await mutate(disputeMyDaySpec, formFields(formData));
  } catch (error) {
    return refusal(error, "my_dispute");
  }
  revalidatePath("/app/my-hours");
  return { ok: true, message: "Sent to your manager. You will see their decision here." };
}

/** "Send request" on My leave. The record's line manager (or an owner) is emailed afterwards. */
export async function requestMyLeaveAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  let result;
  try {
    result = await mutate(requestMyLeaveSpec, formFields(formData));
  } catch (error) {
    return refusal(error, "my_leave");
  }
  const { id, days, organisationId } = result;
  after(() => notifyLeaveDeciders(organisationId, id, "line_manager"));
  revalidatePath("/app/my-leave");
  return {
    ok: true,
    message: `Sent · ${days} ${days === 1 ? "day" : "days"}. You will get a message when it is decided.`,
  };
}

/** "Cancel request" on the linked record's own request still waiting for a decision. */
export async function cancelMyLeaveAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  try {
    await mutate(cancelMyLeaveSpec, formFields(formData));
  } catch (error) {
    return refusal(error, "my_leave_cancel");
  }
  revalidatePath("/app/my-leave");
  return { ok: true, message: "Cancelled" };
}

function refreshNotices(): void {
  revalidatePath("/app/my-time/notices");
  // My time shows the notices again before the next clock-in.
  revalidatePath("/app/my-time");
}

/** "Withdraw my reading" on a notice the linked record read. */
export async function withdrawMyNoticeAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  try {
    await mutate(withdrawMyNoticeSpec, formFields(formData));
  } catch (error) {
    return refusal(error, "my_notice_withdraw", workerMessages.consent.failed);
  }
  refreshNotices();
  return {
    ok: true,
    message: "Reading withdrawn. You can't clock in from My time until you read it again.",
  };
}

/** "I have read this" on a notice from the notices page (MC.1's spec, as on My time). */
export async function agreeMyNoticeAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  try {
    await mutate(acceptMyNoticeSpec, formFields(formData));
  } catch (error) {
    return refusal(error, "my_notice_agree", workerMessages.consent.failed);
  }
  refreshNotices();
  return { ok: true, message: "Saved. You have read this notice." };
}

export type MyPayslipLinkState = { ok: true; url: string } | { ok: false; message: string };

const LINK_MESSAGES: Record<Exclude<PayslipLink, { ok: true }>["reason"], string> = {
  not_found: "That payslip wasn't found. Reload the page.",
  not_ready: "The PDF isn't ready yet. Try again in a minute.",
  forbidden: "You can't open this payslip.",
};

/** "Download PDF" on My pay: the linked record's own released payslip, as a 60-second link. */
export async function downloadMyOwnPayslipAction(input: unknown): Promise<MyPayslipLinkState> {
  try {
    const link = await mutate(downloadMyOwnPayslipSpec, input);
    return link.ok ? link : { ok: false, message: LINK_MESSAGES[link.reason] };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "invalid") return { ok: false, message: LINK_MESSAGES.not_found };
      if (error.code === "forbidden") return { ok: false, message: LINK_MESSAGES.forbidden };
    }
    const cause = error instanceof MutationError ? error.cause : error;
    console.error(
      "payroll.my_own_payslip_download_failed:",
      cause instanceof Error ? cause.name : "unknown error",
    );
    return { ok: false, message: "The PDF didn't open. Try again in a minute." };
  }
}
