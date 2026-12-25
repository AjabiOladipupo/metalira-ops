"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH, WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  cancelExpenseSpec,
  costExpenseSpec,
  decideExpenseSpec,
  expenseSettingsSpec,
  paidOutsideExpenseSpec,
  undoPaidOutsideExpenseSpec,
  submitExpense,
  submitExpenseSchema,
  withdrawExpense,
  withdrawExpenseSchema,
} from "./expenses";
import { ownRecord } from "./own-record";

export type ExpenseActionState =
  { ok: true; message: string } | { ok: false; message: string } | null;

const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, signIn: string): ExpenseActionState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(signIn);
    if (error.code !== "failed") return { ok: false, message: error.message || FAILED };
  }
  console.error(
    "expenses.failed:",
    errorSummary(error instanceof MutationError ? error.cause : error),
  );
  return { ok: false, message: FAILED };
}

function refresh() {
  revalidatePath("/m/expenses");
  revalidatePath("/app/my-expenses");
  revalidatePath("/app/expenses");
  revalidatePath("/app/inbox");
}

function invalid(error: z.ZodError): ExpenseActionState {
  return { ok: false, message: error.issues[0]?.message ?? "Check the details." };
}

/** "Send claim", in the worker app and on a linked manager's My expenses. */
export async function sendExpenseAction(
  _prev: ExpenseActionState,
  formData: FormData,
): Promise<ExpenseActionState> {
  try {
    const me = await ownRecord();
    const photo = formData.get("photo");
    formData.delete("photo");
    const parsed = submitExpenseSchema.safeParse(formFields(formData));
    if (!parsed.success) return invalid(parsed.error);
    await submitExpense(me, parsed.data, photo instanceof Blob ? photo : null);
  } catch (error) {
    return refusal(error, WORKER_SIGN_IN_PATH);
  }
  refresh();
  return { ok: true, message: "Sent. Your line manager is asked to approve it." };
}

export async function withdrawExpenseAction(
  _prev: ExpenseActionState,
  formData: FormData,
): Promise<ExpenseActionState> {
  try {
    const me = await ownRecord();
    const parsed = withdrawExpenseSchema.safeParse(formFields(formData));
    if (!parsed.success) return invalid(parsed.error);
    await withdrawExpense(me, parsed.data);
  } catch (error) {
    return refusal(error, WORKER_SIGN_IN_PATH);
  }
  refresh();
  return { ok: true, message: "Taken back." };
}

async function change<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  formData: FormData,
  message: (result: R) => string,
): Promise<ExpenseActionState> {
  let result: R;
  try {
    result = await mutate(spec, formFields(formData));
  } catch (error) {
    return refusal(error, SIGN_IN_PATH);
  }
  refresh();
  return { ok: true, message: message(result) };
}

export async function decideExpenseAction(
  _prev: ExpenseActionState,
  formData: FormData,
): Promise<ExpenseActionState> {
  return change(decideExpenseSpec, formData, ({ status }) =>
    status === "rejected"
      ? "Not approved."
      : status === "waiting_finance"
        ? "Approved. It now waits for a second person in Finance."
        : "Approved. It is in Costs and will be paid with the next monthly pay run.",
  );
}

export async function cancelExpenseAction(
  _prev: ExpenseActionState,
  formData: FormData,
): Promise<ExpenseActionState> {
  return change(cancelExpenseSpec, formData, () => "Cancelled. Its cost is reversed.");
}

export async function paidOutsideExpenseAction(
  _prev: ExpenseActionState,
  formData: FormData,
): Promise<ExpenseActionState> {
  return change(paidOutsideExpenseSpec, formData, () => "Saved. No pay run will take it.");
}

export async function undoPaidOutsideExpenseAction(
  _prev: ExpenseActionState,
  formData: FormData,
): Promise<ExpenseActionState> {
  return change(
    undoPaidOutsideExpenseSpec,
    formData,
    () => "Undone. The next pay run will take it.",
  );
}

export async function costExpenseAction(
  _prev: ExpenseActionState,
  formData: FormData,
): Promise<ExpenseActionState> {
  return change(costExpenseSpec, formData, () => "Saved. The cost has moved.");
}

export async function expenseSettingsAction(
  _prev: ExpenseActionState,
  formData: FormData,
): Promise<ExpenseActionState> {
  const state = await change(expenseSettingsSpec, formData, () => "Saved.");
  if (state?.ok) {
    revalidatePath("/app", "layout");
    revalidatePath("/m", "layout");
  }
  return state;
}
