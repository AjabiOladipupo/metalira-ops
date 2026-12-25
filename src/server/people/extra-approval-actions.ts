"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { sendApprovalStepNotices } from "@/server/identity/owner-notices";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { decideExtraSpec, extraStepSpec } from "./extra-approvals";
import { notifyWorkerOfLeave } from "./leave-notices";

export type ExtraActionState = { ok: boolean; message: string } | null;

function refusal(error: unknown): ExtraActionState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code !== "failed") return { ok: false, message: error.message };
  }
  console.error(
    "extra_approvals.failed:",
    errorSummary(error instanceof MutationError ? error.cause : error),
  );
  return { ok: false, message: "That was not saved. Try again in a minute." };
}

export async function saveExtraStepAction(
  _prev: ExtraActionState,
  formData: FormData,
): Promise<ExtraActionState> {
  let changed: boolean;
  try {
    ({ changed } = await mutate(extraStepSpec, formFields(formData)));
  } catch (error) {
    return refusal(error);
  }
  // Every owner hears about a change (the owner's answer 13). The daily job retries.
  if (changed) after(async () => void (await sendApprovalStepNotices()));
  revalidatePath("/app/settings/approvals");
  return { ok: true, message: changed ? "Saved. Every owner is emailed." : "Nothing changed." };
}

export async function decideExtraAction(
  _prev: ExtraActionState,
  formData: FormData,
): Promise<ExtraActionState> {
  let result;
  let organisationId: string | null = null;
  try {
    result = await mutate(
      {
        ...decideExtraSpec,
        run: async (context) => {
          organisationId = context.organisationId;
          return decideExtraSpec.run(context);
        },
      },
      formFields(formData),
    );
  } catch (error) {
    return refusal(error);
  }
  const org = organisationId as string | null;
  if (org && result.kind === "leave") {
    const { id, status } = result;
    // HR was emailed when the line manager approved; a request is emailed once a step (L4).
    if (status === "declined") {
      after(async () => await notifyWorkerOfLeave(org, id, "extra_declined"));
    }
  }
  revalidatePath("/app/inbox");
  revalidatePath("/app/leave");
  revalidatePath("/app/expenses");
  return {
    ok: true,
    message:
      result.status === "declined" || result.status === "rejected" ? "Not approved." : "Approved.",
  };
}
