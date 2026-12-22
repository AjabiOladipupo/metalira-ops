"use server";

import { WRONG_COMPANY } from "@/lib/company-check";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CapabilityPreview } from "@/server/capabilities/types";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  downloadReceiptPdfSpec,
  previewSendReceipt,
  receiptSchema,
  sendReceiptSpec,
  type ReceiptLink,
} from "./receipts";

/**
 * Server Actions for receipts (slice 6.6): "Send again" (preview the recipients, then send) and
 * "Download PDF" (a 60-second link). Owner or Finance, through `mutate()` (role, then Zod); the
 * SQL functions check the role again. Messages never carry an address or an account number;
 * failures are logged by error code only. Registered in src/server/capabilities/registry.ts.
 */

const FAILED = "That didn't work. Try again in a minute.";

export type ReceiptFormState =
  (NonNullable<CompanyFormState> & { preview?: CapabilityPreview }) | null;

function refusal(error: unknown, values?: Record<string, string>): ReceiptFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message, values };
    }
    if (error.code === "invalid" || error.code === "failed") {
      return { ok: false, status: 400, formError: error.message, values };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  const code =
    cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
  console.error("receipt.save_failed:", code);
  return { ok: false, status: 500, formError: FAILED, values };
}

/** "Send again" on a receipt: the first press previews, `intent=save` sends. */
export async function sendReceiptAction(
  _prev: ReceiptFormState,
  formData: FormData,
): Promise<ReceiptFormState> {
  const fields = formFields(formData);
  if (fields.intent !== "save") {
    try {
      const preview = await mutate(
        {
          schema: receiptSchema,
          roles: sendReceiptSpec.roles,
          area: "collections",
          run: (ctx) => previewSendReceipt(ctx, ctx.data),
        },
        fields,
      );
      return { ok: true, status: 200, preview, values: fields };
    } catch (error) {
      return refusal(error, fields);
    }
  }
  try {
    const result = await mutate(sendReceiptSpec, fields);
    revalidatePath("/app/collections");
    revalidatePath("/app/invoices", "layout");
    return {
      ok: true,
      status: 200,
      message:
        result.status === "sent"
          ? "Receipt sent."
          : "Email isn't set up here, so nothing went out. The attempt is listed.",
    };
  } catch (error) {
    return refusal(error, fields);
  }
}

export type ReceiptLinkState = { ok: true; url: string } | { ok: false; message: string };

const LINK_MESSAGES: Record<Exclude<ReceiptLink, { ok: true }>["reason"], string> = {
  not_found: "That receipt wasn't found. Reload the page.",
  not_ready: "The PDF isn't ready yet. Try again in a minute.",
  forbidden: "Your role can't download receipt PDFs.",
};

/** "Download PDF" on a receipt (owner, Finance): a 60-second link. */
export async function downloadReceiptPdfAction(input: unknown): Promise<ReceiptLinkState> {
  try {
    const link = await mutate(downloadReceiptPdfSpec, input);
    return link.ok ? link : { ok: false, message: LINK_MESSAGES[link.reason] };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") return { ok: false, message: LINK_MESSAGES.forbidden };
      if (error.message === WRONG_COMPANY) return { ok: false, message: WRONG_COMPANY };
      if (error.code === "invalid") return { ok: false, message: LINK_MESSAGES.not_found };
    }
    console.error(
      "receipt.pdf_download_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return { ok: false, message: "The PDF didn't open. Try again in a minute." };
  }
}
