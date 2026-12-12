import "server-only";

import {
  PAYMENTS_PROVIDER_TOKEN,
  legalTextApproved,
  type LegalDocument,
} from "@/lib/legal/documents";
import { PAYMENTS_PROVIDER_LEGAL_NAME } from "@/server/billing/legal-provider";

/**
 * The lawyer's approval switch for the legal texts (slice 9.3): the server-only setting
 * LEGAL_DOCS_APPROVED, off unless it is exactly "true". While it is off:
 * - the Worker Privacy Notice and the DPA pages show a "Draft" badge;
 * - the worker app notice keeps version 2.1 (a link to the draft notice, shown again to nobody);
 * - no DPA acceptance is recorded: owners read "The DPA is being finalised; you'll be asked to
 *   accept it", and nothing blocks.
 * Turned on (in Vercel, then a redeploy), the worker app notice becomes version 3.0, shown once to
 * every worker and its reading recorded, and owners are asked once to accept the DPA's version.
 * Turn it on only after the owner's lawyer approves both texts (docs/legal/README.md).
 */
export function legalDocsApproved(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LEGAL_DOCS_APPROVED?.trim() === "true";
}

/**
 * Whether this document counts as approved (review M1): the switch on AND not a 0.x draft. Every
 * caller that records an acceptance or shows an approved notice uses this, never the switch alone.
 */
export function legalDocumentApproved(
  doc: Pick<LegalDocument, "version">,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return legalTextApproved(doc, legalDocsApproved(env));
}

/** A document's text with the provider's name filled in, for the public pages. */
export function legalDocumentText(doc: Pick<LegalDocument, "text">): string {
  return doc.text.split(PAYMENTS_PROVIDER_TOKEN).join(PAYMENTS_PROVIDER_LEGAL_NAME);
}
