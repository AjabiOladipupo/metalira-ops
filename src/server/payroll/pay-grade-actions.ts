"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { assignPayGradeSpec } from "@/server/people/pay-grade-assign";
import { allowanceInput } from "@/server/people/schemas";

import {
  addPayGradeSpec,
  addPayGradeStepSpec,
  decidePayGradeChangeSpec,
  proposePayGradeChangeSpec,
  setPayGradesSpec,
} from "./pay-grades";

export type PayGradeActionState = { ok: boolean; message: string } | null;

const FAILED = "That was not saved. Try again in a minute.";

async function change<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
  done: string,
): Promise<PayGradeActionState> {
  try {
    await mutate(spec, input);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      const field = Object.values(error.fieldErrors)[0];
      if (error.code !== "failed") return { ok: false, message: field ?? error.message ?? FAILED };
    }
    console.error(
      "pay_grades.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
  revalidatePath("/app", "layout");
  return { ok: true, message: done };
}

/** Blank boxes are left out; `allowance.<id>` boxes become the allowances. */
function amountFields(formData: FormData) {
  const fields = formFields(formData);
  const filled = Object.fromEntries(
    Object.entries(fields).filter(([key, v]) => !key.startsWith("allowance.") && v.trim() !== ""),
  );
  return { ...filled, allowances: allowanceInput(fields) };
}

export async function setPayGradesAction(_prev: PayGradeActionState, formData: FormData) {
  return change(setPayGradesSpec, formFields(formData), "Saved.");
}

export async function addPayGradeAction(_prev: PayGradeActionState, formData: FormData) {
  return change(addPayGradeSpec, formFields(formData), "Grade added. Add its first step.");
}

export async function addPayGradeStepAction(_prev: PayGradeActionState, formData: FormData) {
  return change(addPayGradeStepSpec, amountFields(formData), "Step added.");
}

export async function proposePayGradeChangeAction(_prev: PayGradeActionState, formData: FormData) {
  return change(
    proposePayGradeChangeSpec,
    amountFields(formData),
    "Sent for approval. Nobody's pay changes until a second person approves.",
  );
}

export async function decidePayGradeChangeAction(_prev: PayGradeActionState, formData: FormData) {
  return change(decidePayGradeChangeSpec, formFields(formData), "Saved.");
}

export async function assignPayGradeAction(_prev: PayGradeActionState, formData: FormData) {
  return change(assignPayGradeSpec, formFields(formData), "Pay saved from the grade table.");
}
