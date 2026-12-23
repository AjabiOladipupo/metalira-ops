"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CapabilityPreview } from "@/server/capabilities/types";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  apartHandSpec,
  checkCashSpec,
  CreditWaitingError,
  linkHandSpec,
  owesNow,
  previewApartHand,
  previewCheckCash,
  previewLinkHand,
  previewRecordHand,
  previewReplaceHand,
  previewReverseHand,
  previewUnlinkHand,
  recordHandSpec,
  replaceHandSpec,
  reverseHandSpec,
  unlinkHandSpec,
} from "./hand-payments";
import {
  allocatePaymentSpec,
  applyCreditSpec,
  confirmPaymentSpec,
  keepAsCreditSpec,
  previewAllocatePayment,
  previewApplyCredit,
  previewConfirmPayment,
  previewKeepAsCredit,
  previewReverseAllocation,
  reverseAllocationSpec,
} from "./payments";

/**
 * Server Actions for matching and payments (slice 6.5). Each runs from its form: a press with
 * `intent` other than "save" returns the preview (the invoice balances before and after) for the
 * confirm step; `intent=save` makes the change. Accept sends `intent=save` straight away: the
 * proposal's figures are on the row. Both go through `mutate()` (role, then Zod), and the SQL
 * functions check the role and every invariant again. Messages never carry a narration or an
 * account number; failures are logged by error code only. Registered in
 * src/server/capabilities/registry.ts.
 */

const FAILED = "That didn't work. Try again in a minute.";

export type PaymentFormState =
  (NonNullable<CompanyFormState> & { preview?: CapabilityPreview }) | null;

function refusal(error: unknown, values?: Record<string, string>): PaymentFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message, values };
    }
    if (error.code === "invalid") {
      return {
        ok: false,
        status: 400,
        formError: error.message,
        fieldErrors: error.fieldErrors,
        values,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  const code =
    cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
  console.error("payment_matching.save_failed:", code);
  return { ok: false, status: 500, formError: FAILED, values };
}

function previewSpec<S extends z.ZodType>(
  spec: MutationSpec<S, unknown>,
  preview: (
    ctx: Parameters<MutationSpec<S, unknown>["run"]>[0],
    data: z.output<S>,
  ) => Promise<CapabilityPreview>,
): MutationSpec<S, CapabilityPreview> {
  return {
    schema: spec.schema,
    roles: spec.roles,
    area: spec.area,
    run: (ctx) => preview(ctx, ctx.data),
  };
}

async function twoStep<S extends z.ZodType, R>(
  formData: FormData,
  spec: MutationSpec<S, R>,
  preview: (
    ctx: Parameters<MutationSpec<S, unknown>["run"]>[0],
    data: z.output<S>,
  ) => Promise<CapabilityPreview>,
): Promise<{ state: PaymentFormState; result?: R }> {
  const fields = formFields(formData);
  if (fields.intent !== "save") {
    try {
      const p = await mutate(previewSpec(spec as MutationSpec<S, unknown>, preview), fields);
      return { state: { ok: true, status: 200, preview: p, values: fields } };
    } catch (error) {
      return { state: refusal(error, fields) };
    }
  }
  try {
    const result = await mutate(spec, fields);
    return { state: { ok: true, status: 200 }, result };
  } catch (error) {
    return { state: refusal(error, fields) };
  }
}

function revalidate(clientId?: string) {
  revalidatePath("/app/collections");
  revalidatePath("/app/collections/statements");
  revalidatePath("/app/invoices");
  if (clientId && /^[0-9a-f-]{36}$/i.test(clientId)) revalidatePath(`/app/clients/${clientId}`);
}

/** Accept a suggested match, or Change it: this credit paid these invoices. */
export async function confirmPaymentAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(formData, confirmPaymentSpec, previewConfirmPayment);
  if (!result) return state;
  revalidate();
  return { ok: true, status: 200, message: "Payment recorded." };
}

/** Keep a credit as the client's credit. */
export async function keepAsCreditAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(formData, keepAsCreditSpec, previewKeepAsCredit);
  if (!result) return state;
  revalidate(String(formData.get("clientId") ?? ""));
  return { ok: true, status: 200, message: "Kept as the client's credit." };
}

/** Allocate money a reversal put back. */
export async function allocatePaymentAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(formData, allocatePaymentSpec, previewAllocatePayment);
  if (!result) return state;
  revalidate();
  return { ok: true, status: 200, message: "Allocated." };
}

/** Reverse one allocation, with a reason. */
export async function reverseAllocationAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(
    formData,
    reverseAllocationSpec,
    previewReverseAllocation,
  );
  if (!result) return state;
  revalidate();
  return { ok: true, status: 200, message: "Allocation reversed." };
}

/** Apply a client's credit to one of its open invoices. */
export async function applyCreditAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(formData, applyCreditSpec, previewApplyCredit);
  if (!result) return state;
  revalidate(String(formData.get("clientId") ?? ""));
  return { ok: true, status: 200, message: "Credit applied." };
}

// ---------------------------------------------------------------------------
// Payments entered by hand (slice 13.8)
// ---------------------------------------------------------------------------

/**
 * "Mark as paid": the preview also fixes what each invoice owes now (`owes`), so confirming holds to
 * what the person read, and names the waiting bank credits of the same amount (`alike`) for the tick.
 */
export async function recordHandPaymentAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const fields = formFields(formData);
  if (fields.intent !== "save") {
    try {
      const { preview, owes } = await mutate(
        {
          schema: recordHandSpec.schema,
          roles: recordHandSpec.roles,
          area: recordHandSpec.area,
          run: async (ctx) => {
            // The balances first: one that changes while the preview is made refuses the confirm step.
            const owes = await owesNow(
              ctx,
              ctx.data.allocations.map((a) => a.invoiceId),
            );
            return { preview: await previewRecordHand(ctx, ctx.data), owes };
          },
        },
        fields,
      );
      return { ok: true, status: 200, preview, values: { ...fields, owes } };
    } catch (error) {
      const alike = error instanceof CreditWaitingError ? error.lineIds.join(",") : undefined;
      return refusal(error, alike ? { ...fields, alike } : fields);
    }
  }
  try {
    const { cash } = await mutate(recordHandSpec, fields);
    revalidateInvoices();
    return {
      ok: true,
      status: 200,
      message: cash
        ? "Recorded. The receipt is on Money in, under Entered by hand."
        : "Recorded. Upload your bank statement when it shows the money, and link the two on Money in.",
    };
  } catch (error) {
    return refusal(error, fields);
  }
}

function revalidateInvoices() {
  revalidate();
  revalidatePath("/app/invoices/[invoiceId]", "page");
  revalidatePath("/app");
}

/** Reverse an entry made by hand, with a reason. */
export async function reverseHandPaymentAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(formData, reverseHandSpec, previewReverseHand);
  if (!result) return state;
  revalidateInvoices();
  return { ok: true, status: 200, message: "Reversed. The invoice owes it again." };
}

/** Say the cash someone entered was checked. */
export async function checkHandCashAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(formData, checkCashSpec, previewCheckCash);
  if (!result) return state;
  revalidateInvoices();
  return { ok: true, status: 200, message: "Checked." };
}

/** The bank credit is the payment entered by hand. */
export async function linkHandPaymentsAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(formData, linkHandSpec, previewLinkHand);
  if (!result) return state;
  revalidateInvoices();
  return { ok: true, status: 200, message: "Linked. The money is counted once." };
}

/** Take the link away again, with a reason. */
export async function unlinkHandPaymentsAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(formData, unlinkHandSpec, previewUnlinkHand);
  if (!result) return state;
  revalidateInvoices();
  return { ok: true, status: 200, message: "Unlinked. The credit waits to be matched." };
}

/** Use the bank's figures instead of what was entered. */
export async function replaceHandPaymentsAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(formData, replaceHandSpec, previewReplaceHand);
  if (!result) return state;
  revalidateInvoices();
  return { ok: true, status: 200, message: "Recorded as the bank shows it." };
}

/** The bank credit is a different payment from the one entered by hand. */
export async function tellHandPaymentsApartAction(
  _prev: PaymentFormState,
  formData: FormData,
): Promise<PaymentFormState> {
  const { state, result } = await twoStep(formData, apartHandSpec, previewApartHand);
  if (!result) return state;
  revalidateInvoices();
  return { ok: true, status: 200, message: "Kept apart. Match the credit as usual." };
}
