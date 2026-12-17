"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { DEFAULT_DOCUMENT_STYLE, DOCUMENT_STYLE_LABELS } from "@/lib/pdf-theme";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { setDocumentStyleSpec } from "./document-style-specs";

/**
 * Server Actions for Settings > Documents and PDFs (slice PDF.1): save the style and colours, or
 * reset them to Metalira's defaults. Each runs `setDocumentStyleSpec` as the person (owner or
 * super admin); the database checks the roles and the colours again.
 */

const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): CompanyFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message, values };
    }
    if (error.code === "invalid") {
      return {
        ok: false,
        status: 400,
        formError: "Check the colours marked below.",
        fieldErrors: error.fieldErrors,
        values,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("settings.document_style_failed:", cause instanceof Error ? cause.name : "unknown");
  return { ok: false, status: 500, formError: FAILED, values };
}

export async function setDocumentStyleAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  const reset = fields.intent === "reset";
  const input = reset
    ? { ...DEFAULT_DOCUMENT_STYLE }
    : {
        style: fields.style ?? "",
        main: fields.main ?? "",
        accent: fields.accent ?? "",
        soft: fields.soft ?? "",
      };
  try {
    const saved = await mutate(setDocumentStyleSpec, input);
    revalidatePath("/app/settings/documents");
    const what = `${DOCUMENT_STYLE_LABELS[saved.style]} with ${saved.main}, ${saved.accent} and ${saved.soft}`;
    return {
      ok: true,
      status: 200,
      message: saved.unchanged
        ? `No change: PDFs already use ${what}.`
        : reset
          ? `Reset. New PDFs use Metalira's defaults: ${what}.`
          : `Saved. New PDFs use ${what}. PDFs already made keep their look.`,
    };
  } catch (error) {
    return refusal(error, input);
  }
}
