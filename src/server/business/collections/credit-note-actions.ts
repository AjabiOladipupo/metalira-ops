"use server";

import { WRONG_COMPANY } from "@/lib/company-check";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CapabilityPreview } from "@/server/capabilities/types";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  downloadCreditNotePdfSpec,
  makeCreditNoteDocumentQuietly,
  planCreditNoteSend,
  previewSendCreditNote,
  sendCreditNoteNow,
  sendCreditNoteSpec,
  type CreditNoteLink,
} from "./credit-note-documents";
import {
  WHT_SCAN_MAX_BYTES,
  matchRefundSpec,
  openWhtScanSpec,
  postCreditNoteSpec,
  previewMatchRefund,
  previewPostCreditNote,
  previewRecordRefund,
  previewRecordWhtCreditNote,
  previewVoidWhtCreditNote,
  recordRefundSpec,
  recordWhtCreditNoteSpec,
  previewSpreadWhtCreditNote,
  scanType,
  spreadWhtCreditNoteSpec,
  voidWhtCreditNoteSpec,
  type WhtScan,
} from "./credit-notes";
import {
  openVatProofScanSpec,
  previewRecordVatProof,
  previewVoidVatProof,
  recordVatProofSpec,
  voidVatProofSpec,
} from "./vat-proofs";

/**
 * Server Actions for credit notes, client credit refunds and WHT credit notes (slice 6.7). Each
 * form runs twice: the first press returns the preview; the second (`intent=save`) makes the
 * change. All go through `mutate()` (role, then Zod), and the SQL functions check the role and
 * every figure again. Owner or Finance only. Messages carry no account number; failures are
 * logged by error code only. Registered in src/server/capabilities/registry.ts (agent: false).
 */

const FAILED = "That didn't work. Try again in a minute.";

export type CreditFormState =
  (NonNullable<CompanyFormState> & { preview?: CapabilityPreview }) | null;

function refusal(error: unknown, values?: Record<string, string>): CreditFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden")
      return { ok: false, status: 403, formError: error.message, values };
    if (error.code === "invalid" || error.code === "failed") {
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
  console.error("credit_notes.save_failed:", code);
  return { ok: false, status: 500, formError: FAILED, values };
}

type Preview<S extends z.ZodType> = (
  ctx: Parameters<MutationSpec<S, unknown>["run"]>[0],
  data: z.output<S>,
) => Promise<CapabilityPreview & { expectedTotal?: string; expectedOutstanding?: string }>;

async function twoStep<S extends z.ZodType, R>(
  fields: Record<string, string>,
  spec: MutationSpec<S, R>,
  preview: Preview<S>,
): Promise<{ state: CreditFormState; result?: R }> {
  if (fields.intent !== "save") {
    try {
      const p = await mutate(
        {
          schema: spec.schema,
          roles: spec.roles,
          area: spec.area,
          run: (ctx) => preview(ctx, ctx.data),
        },
        fields,
      );
      const { expectedTotal, expectedOutstanding, ...shown } = p;
      return {
        state: {
          ok: true,
          status: 200,
          preview: shown,
          values: {
            ...fields,
            ...(expectedTotal ? { expectedTotal } : {}),
            ...(expectedOutstanding ? { expectedOutstanding } : {}),
          },
        },
      };
    } catch (error) {
      return { state: refusal(error, fields) };
    }
  }
  try {
    return { state: { ok: true, status: 200 }, result: await mutate(spec, fields) };
  } catch (error) {
    return { state: refusal(error, fields) };
  }
}

function revalidate(invoiceId?: string, clientId?: string) {
  revalidatePath("/app/invoices");
  revalidatePath("/app/unbilled");
  revalidatePath("/app/collections");
  revalidatePath("/app/collections/wht");
  if (invoiceId && /^[0-9a-f-]{36}$/i.test(invoiceId)) revalidatePath(`/app/invoices/${invoiceId}`);
  if (clientId && /^[0-9a-f-]{36}$/i.test(clientId)) revalidatePath(`/app/clients/${clientId}`);
}

/** "Credit this invoice": preview the invoice before and after, then post the credit note. */
export async function postCreditNoteAction(
  _prev: CreditFormState,
  formData: FormData,
): Promise<CreditFormState> {
  const fields = formFields(formData);
  const { state, result } = await twoStep(fields, postCreditNoteSpec, previewPostCreditNote);
  if (!result) return state;
  let message = "Credit note posted.";
  if (result.send) {
    try {
      const sent = await mutate(
        {
          schema: sendCreditNoteSpec.schema,
          roles: sendCreditNoteSpec.roles,
          area: "collections",
          run: async (ctx) =>
            sendCreditNoteNow(ctx, await planCreditNoteSend(ctx, result.creditNoteId)),
        },
        { creditNoteId: result.creditNoteId },
      );
      message =
        sent.status === "sent"
          ? "Credit note posted and emailed to the client."
          : "Credit note posted. Email isn't set up here, so nothing went out.";
    } catch (error) {
      message = `Credit note posted, but it wasn't emailed: ${
        error instanceof MutationError ? error.message : "try Send below."
      }`;
    }
  } else {
    // The PDF is made once the credit note has committed; a download makes it if this fails.
    after(() =>
      makeCreditNoteDocumentQuietly(result.organisationId, result.creditNoteId, result.actorId),
    );
  }
  revalidate(result.invoiceId);
  return { ok: true, status: 200, message };
}

/** "Send" a credit note to the client's billing contacts. */
export async function sendCreditNoteAction(
  _prev: CreditFormState,
  formData: FormData,
): Promise<CreditFormState> {
  const { state, result } = await twoStep(
    formFields(formData),
    sendCreditNoteSpec,
    previewSendCreditNote,
  );
  if (!result) return state;
  revalidate(result.invoiceId);
  return {
    ok: true,
    status: 200,
    message:
      result.status === "sent"
        ? `Sent to ${result.recipients} ${result.recipients === 1 ? "address" : "addresses"}.`
        : "Email isn't set up here, so nothing went out.",
  };
}

export type CreditLinkState = { ok: true; url: string } | { ok: false; message: string };

const LINK_MESSAGES: Record<Exclude<CreditNoteLink, { ok: true }>["reason"], string> = {
  not_found: "That credit note wasn't found. Reload the page.",
  not_ready: "The PDF isn't ready yet. Try again in a minute.",
  forbidden: "The owner or Finance downloads credit notes.",
};

/** "Download PDF" on a credit note: a 60-second link. Makes the PDF first if it isn't made. */
export async function downloadCreditNotePdfAction(input: unknown): Promise<CreditLinkState> {
  try {
    let link = await mutate(downloadCreditNotePdfSpec, input);
    if (!link.ok && link.reason === "not_ready") {
      await mutate(
        {
          schema: downloadCreditNotePdfSpec.schema,
          roles: downloadCreditNotePdfSpec.roles,
          area: "collections",
          run: async (ctx) =>
            makeCreditNoteDocumentQuietly(ctx.organisationId, ctx.data.creditNoteId, ctx.userId),
        },
        input,
      );
      link = await mutate(downloadCreditNotePdfSpec, input);
    }
    return link.ok ? link : { ok: false, message: LINK_MESSAGES[link.reason] };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") return { ok: false, message: LINK_MESSAGES.forbidden };
      if (error.message === WRONG_COMPANY) return { ok: false, message: WRONG_COMPANY };
      if (error.code === "invalid") return { ok: false, message: LINK_MESSAGES.not_found };
    }
    console.error(
      "credit_note.pdf_download_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return { ok: false, message: "The PDF didn't open. Try again in a minute." };
  }
}

/** "Refund": record the company's own transfer of a client's credit back to it. */
export async function recordRefundAction(
  _prev: CreditFormState,
  formData: FormData,
): Promise<CreditFormState> {
  const fields = formFields(formData);
  const { state, result } = await twoStep(fields, recordRefundSpec, previewRecordRefund);
  if (!result) return state;
  revalidate(undefined, fields.clientId);
  return { ok: true, status: 200, message: "Refund recorded." };
}

/** Match a refund to the statement debit that paid it. */
export async function matchRefundAction(
  _prev: CreditFormState,
  formData: FormData,
): Promise<CreditFormState> {
  const fields = formFields(formData);
  const { state, result } = await twoStep(fields, matchRefundSpec, previewMatchRefund);
  if (!result) return state;
  revalidate(undefined, fields.clientId);
  revalidatePath("/app/collections/statements");
  return { ok: true, status: 200, message: "Matched to the statement." };
}

/** Read and check the optional scan: 1.5 MB at most, a PDF, PNG or JPEG by its first bytes. */
async function scanOf(formData: FormData): Promise<WhtScan | null | string> {
  const file = formData.get("scan");
  if (!(file instanceof File) || file.size === 0) return null;
  if (file.size > WHT_SCAN_MAX_BYTES) return "The scan is over 1.5 MB. Save a smaller copy.";
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = scanType(bytes);
  if (!type) return "The scan must be a PDF, PNG or JPEG.";
  return { bytes, type };
}

/** "Record WHT credit note" for a client's payments with WHT, with an optional scan. */
export async function recordWhtCreditNoteAction(
  _prev: CreditFormState,
  formData: FormData,
): Promise<CreditFormState> {
  const fields = formFields(formData);
  const scan = await scanOf(formData);
  if (typeof scan === "string") return { ok: false, status: 400, formError: scan, values: fields };
  const { state, result } = await twoStep(fields, recordWhtCreditNoteSpec(scan), (ctx, data) =>
    previewRecordWhtCreditNote(ctx, data, scan !== null),
  );
  if (!result) return state;
  revalidate(undefined, fields.clientId);
  return { ok: true, status: 200, message: "WHT credit note recorded." };
}

/** Void a WHT credit note recorded by mistake, with a reason. */
export async function voidWhtCreditNoteAction(
  _prev: CreditFormState,
  formData: FormData,
): Promise<CreditFormState> {
  const { state, result } = await twoStep(
    formFields(formData),
    voidWhtCreditNoteSpec,
    previewVoidWhtCreditNote,
  );
  if (!result) return state;
  revalidate();
  return { ok: true, status: 200, message: "WHT credit note voided." };
}

/** Give an invoice-wide WHT credit note's waiting share to the invoice's new payments (AC.1). */
export async function spreadWhtCreditNoteAction(
  _prev: CreditFormState,
  formData: FormData,
): Promise<CreditFormState> {
  const { state, result } = await twoStep(
    formFields(formData),
    spreadWhtCreditNoteSpec,
    previewSpreadWhtCreditNote,
  );
  if (!result) return state;
  revalidate();
  return { ok: true, status: 200, message: "WHT credit note spread over the new payments." };
}

/** "Record proof of VAT withheld" for a client's payments with VAT withheld (AC.1). */
export async function recordVatProofAction(
  _prev: CreditFormState,
  formData: FormData,
): Promise<CreditFormState> {
  const fields = formFields(formData);
  const scan = await scanOf(formData);
  if (typeof scan === "string") return { ok: false, status: 400, formError: scan, values: fields };
  const { state, result } = await twoStep(fields, recordVatProofSpec(scan), (ctx, data) =>
    previewRecordVatProof(ctx, data, scan !== null),
  );
  if (!result) return state;
  revalidate(undefined, fields.clientId);
  return { ok: true, status: 200, message: "Proof of VAT withheld recorded." };
}

/** Void a proof of VAT withheld recorded by mistake, with a reason (AC.1). */
export async function voidVatProofAction(
  _prev: CreditFormState,
  formData: FormData,
): Promise<CreditFormState> {
  const { state, result } = await twoStep(
    formFields(formData),
    voidVatProofSpec,
    previewVoidVatProof,
  );
  if (!result) return state;
  revalidate();
  return { ok: true, status: 200, message: "Proof voided." };
}

/** Open a proof of VAT withheld's scan: a 60-second link (owner, Finance). */
export async function openVatProofScanAction(input: unknown): Promise<CreditLinkState> {
  try {
    return await mutate(openVatProofScanSpec, input);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      return { ok: false, message: error.message };
    }
    console.error("vat_proof_scan.open_failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, message: "The scan didn't open. Try again in a minute." };
  }
}

/** Open a WHT credit note's scan: a 60-second link (owner, Finance). */
export async function openWhtScanAction(input: unknown): Promise<CreditLinkState> {
  try {
    return await mutate(openWhtScanSpec, input);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      return { ok: false, message: error.message };
    }
    console.error("wht_scan.open_failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, message: "The scan didn't open. Try again in a minute." };
  }
}
