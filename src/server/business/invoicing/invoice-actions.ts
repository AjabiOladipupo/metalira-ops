"use server";

import { WRONG_COMPANY } from "@/lib/company-check";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CapabilityPreview } from "@/server/capabilities/types";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import type { z } from "zod";

import {
  addDeductionSpec,
  createDepositSpec,
  depositFromCreditSpec,
  previewAddDeduction,
  previewCreateDeposit,
  previewDepositFromCredit,
  previewRemoveDeduction,
  removeDeductionSpec,
} from "./deposits";
import { makeInvoiceDocumentQuietly, type InvoiceLink } from "./invoice-documents";
import {
  downloadInvoicePdfSpec,
  makeInvoicePdfSpec,
  postAndSendSpec,
  previewPostAndSend,
  previewSendInvoice,
  sendInvoiceSpec,
} from "./invoice-sends";

import {
  addManualLineSpec,
  createDraftsSpec,
  discardDraftSpec,
  postInvoiceSpec,
  previewAddManualLine,
  previewCreateDrafts,
  previewDiscardDraft,
  previewPostInvoice,
  previewRefreshDraft,
  previewRemoveManualLine,
  refreshDraftSpec,
  removeManualLineSpec,
} from "./invoices";

/**
 * Server Actions for invoice drafts and posting (slice 6.2). Each runs twice from its form: the
 * first press (`intent` other than "save") returns the preview for the confirm step; the second
 * (`intent=save`) makes the change. Both go through `mutate()` (role, then Zod), and the preview
 * reads with the user's own client only. Registered in src/server/capabilities/registry.ts.
 */

const FAILED = "That was not saved. Try again in a minute.";

export type InvoiceFormState =
  (NonNullable<CompanyFormState> & { preview?: CapabilityPreview }) | null;

function refusal(error: unknown, values?: Record<string, string>): InvoiceFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden")
      return { ok: false, status: 403, formError: error.message, values };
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
  // Codes only: never the input (rule 9).
  const code =
    cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
  console.error("invoice.save_failed:", code);
  return { ok: false, status: 500, formError: FAILED, values };
}

/** A spec whose run is the preview: validated and role-checked by `mutate()`, writes nothing. */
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
): Promise<{ state: InvoiceFormState; result?: R }> {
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

/** "Draft N invoices" on the unbilled queue: preview, then draft and open the invoice list. */
export async function createDraftsAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, createDraftsSpec, previewCreateDrafts);
  if (!result) return state;
  revalidatePath("/app/unbilled");
  revalidatePath("/app/invoices");
  const n = result.invoiceIds.length;
  redirect(`/app/invoices?drafted=${n}`);
}

/** "Refresh draft": preview the difference, then re-price. */
export async function refreshDraftAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, refreshDraftSpec, previewRefreshDraft);
  if (!result) return state;
  revalidatePath(`/app/invoices/${result.invoiceId}`);
  return { ok: true, status: 200, message: "Draft refreshed" };
}

/** "Add a line" to a draft. */
export async function addManualLineAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, addManualLineSpec, previewAddManualLine);
  if (!result) return state;
  revalidatePath(`/app/invoices/${result.invoiceId}`);
  return { ok: true, status: 200, message: "Line added" };
}

/** Removes a manual line from a draft. */
export async function removeManualLineAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, removeManualLineSpec, previewRemoveManualLine);
  if (!result) return state;
  revalidatePath(`/app/invoices/${result.invoiceId}`);
  return { ok: true, status: 200, message: "Line removed" };
}

/** "Discard" a draft, with a reason. */
export async function discardDraftAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, discardDraftSpec, previewDiscardDraft);
  if (!result) return state;
  revalidatePath("/app/invoices");
  revalidatePath("/app/unbilled");
  redirect(`/app/invoices/${result.invoiceId}`);
}

/** "Post invoice": preview the number, dates and total, then post. */
export async function postInvoiceAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, postInvoiceSpec, previewPostInvoice);
  if (!result) return state;
  // The PDF is made once the posting has committed (slice 6.3); "Make the PDF" if it fails.
  after(() => makeInvoiceDocumentQuietly(result.organisationId, result.invoiceId, result.actorId));
  revalidatePath("/app/invoices");
  revalidatePath("/app/unbilled");
  redirect(`/app/invoices/${result.invoiceId}?posted=${encodeURIComponent(result.number)}`);
}

/**
 * "Send to Coastline (2 billing contacts)": preview the recipients and amount, then send the
 * email with the PDF attached. Owner or Finance. Over a cap: "Daily email limit reached".
 */
export async function sendInvoiceAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, sendInvoiceSpec, previewSendInvoice);
  if (!result) return state;
  revalidatePath(`/app/invoices/${result.invoiceId}`);
  return {
    ok: true,
    status: 200,
    message:
      result.status === "sent"
        ? `Sent to ${result.recipients} ${result.recipients === 1 ? "address" : "addresses"}.`
        : "Email isn't set up here, so nothing went out. The attempt is listed below.",
  };
}

/** "Post and send": one preview, then post, make the PDF and send it. Owner or Finance. */
export async function postAndSendAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, postAndSendSpec, previewPostAndSend);
  if (!result) return state;
  // The send makes the PDF; if the send never got that far, make it after the response.
  after(() => makeInvoiceDocumentQuietly(result.organisationId, result.invoiceId, result.actorId));
  revalidatePath("/app/invoices");
  revalidatePath("/app/unbilled");
  const sent =
    result.send.status === "sent" ? "sent" : result.send.status === "refused" ? "refused" : "off";
  redirect(
    `/app/invoices/${result.invoiceId}?posted=${encodeURIComponent(result.number)}&sent=${sent}`,
  );
}

/** "Make the PDF", when making it after posting failed. Owner or Finance. */
export async function makeInvoicePdfAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  try {
    const result = await mutate(makeInvoicePdfSpec, formFields(formData));
    revalidatePath(`/app/invoices/${result.invoiceId}`);
    return { ok: true, status: 200, message: result.made ? "PDF made" : "The PDF is ready" };
  } catch (error) {
    return refusal(error);
  }
}

export type InvoiceLinkState = { ok: true; url: string } | { ok: false; message: string };

const LINK_MESSAGES: Record<Exclude<InvoiceLink, { ok: true }>["reason"], string> = {
  not_found: "That invoice wasn't found. Reload the page.",
  not_ready: "The PDF isn't ready yet. Try again in a minute.",
  forbidden: "Your role can't download invoice PDFs.",
};

/** "Download PDF" on a posted invoice (owner, Finance, operations manager): a 60-second link. */
export async function downloadInvoicePdfAction(input: unknown): Promise<InvoiceLinkState> {
  try {
    const link = await mutate(downloadInvoicePdfSpec, input);
    return link.ok ? link : { ok: false, message: LINK_MESSAGES[link.reason] };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") return { ok: false, message: LINK_MESSAGES.forbidden };
      if (error.message === WRONG_COMPANY) return { ok: false, message: WRONG_COMPANY };
      if (error.code === "invalid") return { ok: false, message: LINK_MESSAGES.not_found };
    }
    console.error(
      "invoice.pdf_download_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return { ok: false, message: "The PDF didn't open. Try again in a minute." };
  }
}

// ---------------------------------------------------------------------------
// FP.5: deposits
// ---------------------------------------------------------------------------

/** "New deposit invoice" (services companies): preview, then draft it and open it. */
export async function createDepositAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, createDepositSpec, previewCreateDeposit);
  if (!result) return state;
  revalidatePath("/app/invoices");
  redirect(`/app/invoices/${result.invoiceId}`);
}

/** "Deposit for this payment" on an unmatched statement credit (answer 7). Owner or Finance. */
export async function depositFromCreditAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(
    formData,
    depositFromCreditSpec,
    previewDepositFromCredit,
  );
  if (!result) return state;
  revalidatePath("/app/invoices");
  revalidatePath("/app/collections/statements");
  redirect(`/app/invoices/${result.invoiceId}`);
}

/** "Deduct a deposit" on a regular draft. */
export async function addDeductionAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, addDeductionSpec, previewAddDeduction);
  if (!result) return state;
  revalidatePath(`/app/invoices/${result.invoiceId}`);
  return { ok: true, status: 200, message: "Deposit deducted" };
}

/** Removes a deposit deduction from a draft. */
export async function removeDeductionAction(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const { state, result } = await twoStep(formData, removeDeductionSpec, previewRemoveDeduction);
  if (!result) return state;
  revalidatePath(`/app/invoices/${result.invoiceId}`);
  return { ok: true, status: 200, message: "Deduction removed" };
}
