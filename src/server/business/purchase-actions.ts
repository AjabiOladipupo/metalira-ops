"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  buyingSwitchSpec,
  decidePurchaseSpec,
  firstApproverSpec,
  savePurchaseSpec,
  startQuoteSpec,
  withdrawPurchaseSpec,
} from "./purchases";

export type PurchaseActionState =
  { ok: true; message: string } | { ok: false; message: string } | null;

const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown): { ok: false; message: string } {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code !== "failed") {
      const field = Object.values(error.fieldErrors).find(Boolean);
      return { ok: false, message: field ?? (error.message || FAILED) };
    }
  }
  console.error(
    "purchases.failed:",
    errorSummary(error instanceof MutationError ? error.cause : error),
  );
  return { ok: false, message: FAILED };
}

async function change<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  formData: FormData,
  message: (result: R) => string,
): Promise<PurchaseActionState> {
  let result: R;
  try {
    result = await mutate(spec, formFields(formData));
  } catch (error) {
    return refusal(error);
  }
  revalidatePath("/app/purchases");
  revalidatePath("/app/inbox");
  return { ok: true, message: message(result) };
}

/** Where the browser puts a quote, before the request is sent. */
export async function startPurchaseQuoteAction(input: {
  fileName: string;
  size: number;
}): Promise<
  | { ok: true; quoteId: string; path: string; token: string; contentType: string }
  | { ok: false; message: string }
> {
  try {
    return { ok: true, ...(await mutate(startQuoteSpec, input)) };
  } catch (error) {
    return refusal(error);
  }
}

export async function savePurchaseAction(
  _prev: PurchaseActionState,
  formData: FormData,
): Promise<PurchaseActionState> {
  return change(savePurchaseSpec, formData, ({ status, noSecondApprover }) =>
    status === "approved"
      ? noSecondApprover
        ? "Saved as approved. There is no second approver."
        : "Saved as approved."
      : "Sent for approval.",
  );
}

export async function decidePurchaseAction(
  _prev: PurchaseActionState,
  formData: FormData,
): Promise<PurchaseActionState> {
  return change(decidePurchaseSpec, formData, ({ status }) =>
    status === "rejected"
      ? "Not approved."
      : status === "waiting"
        ? "Approved. It now waits for the owner."
        : "Approved.",
  );
}

export async function withdrawPurchaseAction(
  _prev: PurchaseActionState,
  formData: FormData,
): Promise<PurchaseActionState> {
  return change(withdrawPurchaseSpec, formData, () => "Taken back.");
}

export async function buyingSwitchAction(
  _prev: PurchaseActionState,
  formData: FormData,
): Promise<PurchaseActionState> {
  const state = await change(buyingSwitchSpec, formData, () => "Saved.");
  if (state?.ok) revalidatePath("/app", "layout");
  return state;
}

export async function firstApproverAction(
  _prev: PurchaseActionState,
  formData: FormData,
): Promise<PurchaseActionState> {
  const state = await change(firstApproverSpec, formData, () => "Saved.");
  if (state?.ok) revalidatePath("/app/settings/purchases");
  return state;
}
