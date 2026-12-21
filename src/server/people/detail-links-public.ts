import "server-only";

import { connection } from "next/server";

import { bankByCode } from "@/lib/banks";
import { errorSummary } from "@/lib/observability/scrub";
import {
  isCheckKind,
  isDetailSection,
  isDetailsToken,
  type DetailCheckKind,
  type DetailSection,
} from "@/lib/worker-details";
import { bankAccountDigest } from "@/server/billing/bank-lookup";
import { encryptPiiForDb, type PiiContext } from "@/server/crypto/pii";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Json } from "@/types/db";

import type { WorkerDetails } from "./detail-links-schemas";

/**
 * Details links, the public side (slice 11.11): the page at /onboard/details/[token] and what it
 * sends. The visitor is signed out, so the lookup and the submission go through the secret-key
 * client and functions only the server may call. Holding the token (256 random bits, single use,
 * 7 days) entitles the visitor to see the company's name and what is asked; the person's name,
 * phone and staff ID stay in the database, which compares what the visitor types. Five wrong
 * answers cancel the link. Errors are logged by code only; nothing the visitor typed reaches a log.
 */

export type DetailsLinkView =
  | {
      state: "pending";
      linkId: string;
      organisationId: string;
      organisationName: string;
      sections: DetailSection[];
      checkKind: DetailCheckKind;
    }
  | {
      state: "submitted" | "applied" | "cancelled" | "expired";
      organisationName: string;
    }
  | { state: "invalid" | "unavailable" };

export async function lookupDetailsLink(token: string): Promise<DetailsLinkView> {
  await connection();
  if (!isDetailsToken(token)) return { state: "invalid" };
  try {
    const { data, error } = await createAdminSupabase()
      .rpc("worker_details_lookup", { p_token: token })
      .maybeSingle();
    if (error) throw new Error(`Details link lookup failed: ${error.code}`);
    if (!data) return { state: "invalid" };
    if (data.state === "pending") {
      if (!isCheckKind(data.check_kind)) return { state: "invalid" };
      return {
        state: "pending",
        linkId: data.link_id,
        organisationId: data.organisation_id,
        organisationName: data.organisation_name,
        sections: (data.sections ?? []).filter(isDetailSection),
        checkKind: data.check_kind,
      };
    }
    if (
      data.state === "submitted" ||
      data.state === "applied" ||
      data.state === "cancelled" ||
      data.state === "expired"
    ) {
      return { state: data.state, organisationName: data.organisation_name };
    }
    return { state: "invalid" };
  } catch (error) {
    console.error("details_link.lookup_failed:", errorSummary(error));
    return { state: "unavailable" };
  }
}

/**
 * What the database reads: only the fields of the sections that were asked for (the database drops
 * the rest again). Personal numbers are encrypted here for the link's row, with their last four
 * for the reviewer. No name, phone, email, role or pay, by construction.
 */
export function buildDetailsSubmission(
  organisationId: string,
  linkId: string,
  sections: readonly DetailSection[],
  details: WorkerDetails,
): Record<string, Json> {
  const ctx = (column: string): PiiContext => ({
    organisationId,
    table: "worker_detail_links",
    column,
    rowId: linkId,
  });
  const seal = (value: string | null, column: string) =>
    value === null ? null : encryptPiiForDb(value, ctx(column));
  const tail = (value: string | null) => (value === null ? null : value.slice(-4));
  const personal = sections.includes("personal");
  const tax = sections.includes("tax");
  const pension = sections.includes("pension");
  const bankAsked = sections.includes("bank");
  const bank = bankAsked && details.bankCode ? bankByCode(details.bankCode) : undefined;
  const hasBank = Boolean(bank && details.bankAccountNumber && details.accountName);
  return {
    date_of_birth: personal ? details.dateOfBirth : null,
    home_address: personal ? details.homeAddress : null,
    next_of_kin_name: personal ? details.nextOfKinName : null,
    next_of_kin_phone: personal ? details.nextOfKinPhone : null,
    nin_enc: tax ? seal(details.nin, "nin_enc") : null,
    nin_last4: tax ? tail(details.nin) : null,
    tax_state: tax ? details.taxState : null,
    nhf_opt_in: tax && details.nhfOptIn ? true : null,
    pfa_name: pension ? details.pfaName : null,
    rsa_pin_enc: pension ? seal(details.rsaPin, "rsa_pin_enc") : null,
    rsa_pin_last4: pension ? tail(details.rsaPin) : null,
    bank_code: hasBank && bank ? bank.code : null,
    bank_name: hasBank && bank ? bank.name : null,
    account_name: hasBank ? details.accountName : null,
    bank_account_enc: hasBank ? seal(details.bankAccountNumber, "bank_account_enc") : null,
    bank_account_last4: hasBank ? tail(details.bankAccountNumber) : null,
    // Applying proves the number it re-encrypts is this one.
    bank_account_digest:
      hasBank && bank && details.bankAccountNumber
        ? bankAccountDigest(organisationId, bank.code, details.bankAccountNumber)
        : null,
  };
}

export type DetailsSubmitOutcome =
  | { ok: true }
  | { ok: false; kind: "wrong_check" }
  | { ok: false; kind: "locked" }
  | { ok: false; kind: "refused"; message: string };

const NOT_USABLE = "This link can't be used. Ask whoever sent it for a new one.";

/** Sends the details with the typed phone number or staff ID. The database ends the token. */
export async function submitDetails(
  token: string,
  check: string,
  submission: Record<string, Json>,
): Promise<DetailsSubmitOutcome> {
  const { data, error } = await createAdminSupabase().rpc("submit_worker_details", {
    p_token: token,
    p_check: check,
    p_details: submission,
  });
  if (!error) {
    if (data === "ok") return { ok: true };
    if (data === "wrong_check") return { ok: false, kind: "wrong_check" };
    if (data === "locked") return { ok: false, kind: "locked" };
    return { ok: false, kind: "refused", message: NOT_USABLE };
  }
  // A paused company (suspended or read-only) is the same as a link that can't be used.
  if (error.code === "MLWD5" || error.code === "MLSU1") {
    return { ok: false, kind: "refused", message: NOT_USABLE };
  }
  // The database's own plain sentences for what was left out.
  if (error.code === "22023") return { ok: false, kind: "refused", message: error.message };
  console.error("details_link.submit_failed:", error.code);
  return {
    ok: false,
    kind: "refused",
    message:
      error.code === "23514"
        ? "Some details weren't accepted. Check each field and try again."
        : "Your details weren't sent. Try again in a minute.",
  };
}
