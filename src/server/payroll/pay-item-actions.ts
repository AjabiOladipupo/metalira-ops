"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { addPayItemSpec, retirePayItemSpec } from "./pay-items";

export type PayItemActionState = { ok: boolean; message: string } | null;

const FAILED = "That was not saved. Try again in a minute.";

async function change<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  formData: FormData,
  done: string,
): Promise<PayItemActionState> {
  try {
    await mutate(spec, formFields(formData));
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      const field = Object.values(error.fieldErrors)[0];
      if (error.code !== "failed") return { ok: false, message: field ?? error.message ?? FAILED };
    }
    console.error(
      "pay_items.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
  revalidatePath("/app", "layout");
  return { ok: true, message: done };
}

export async function addPayItemAction(
  _prev: PayItemActionState,
  formData: FormData,
): Promise<PayItemActionState> {
  return change(addPayItemSpec, formData, "Added. Set each person's amount on their Pay tab.");
}

export async function retirePayItemAction(
  _prev: PayItemActionState,
  formData: FormData,
): Promise<PayItemActionState> {
  return change(retirePayItemSpec, formData, "Saved.");
}
