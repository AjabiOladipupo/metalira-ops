"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";

import { areaHiddenMessage, canSeeArea, hasAnyPack } from "@/lib/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { createServerSupabase } from "@/lib/supabase/server";
import { detailsLinkPath, sectionsPhrase } from "@/lib/worker-details";
import { LOOKUP_MESSAGES, type BankLookupView } from "@/server/billing/bank-lookup";
import { sendWorkerDetailsEmail } from "@/server/email/worker-details";
import { getCompany } from "@/server/identity/company-data";
import { MutationError, mutate } from "@/server/identity/mutate";
import { appOrigin } from "@/server/identity/origin";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";

import { notifyApproversOfNewWorkerBankDetails } from "./bank-change-notices";
import {
  DETAIL_LINK_STAFF,
  applyDetailsSpec,
  cancelDetailLinkSpec,
  createDetailLinkSpec,
  lookupDetailsBank,
  type AppliedDetails,
  type IssuedDetailLink,
} from "./detail-links";
import type { DetailLinkActionState } from "./detail-links-state";
import { claimOnboardingEmail } from "./self-onboarding";

/**
 * Server Actions for asking employees for their details (slice 11.11). Each goes through
 * mutate() (owner, super admin or HR of the active company, with People shown); the database
 * checks the role and the link's state again and audits. The link is emailed under the shared
 * daily caps, or shown once to the person who asked so they can pass it on themselves. A
 * token, a link or a value the person typed never reaches a log.
 */

const DETAILS_PATH = "/app/people/details";
const FAILED = "That was not saved. Try again in a minute.";

function logFailure(event: string, error: unknown): void {
  const cause = error instanceof MutationError && error.cause ? error.cause : error;
  console.error(`${event}:`, errorSummary(cause));
}

function refusal(error: unknown): DetailLinkActionState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden" || error.code === "invalid") {
      const hasFields = Object.keys(error.fieldErrors).length > 0;
      return {
        ok: false,
        formError: hasFields ? undefined : error.message,
        fieldErrors: hasFields ? error.fieldErrors : undefined,
      };
    }
  }
  logFailure("details_link.failed", error);
  return { ok: false, formError: FAILED };
}

function lagosDate(at: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Lagos",
  }).format(at);
}

function refresh(workerId: string): void {
  revalidatePath(DETAILS_PATH);
  revalidatePath("/app/people");
  revalidatePath(`/app/people/${workerId}`);
}

type EmailOutcome = "sent" | "skipped" | "capped" | "failed";

/**
 * Emails the link to the address the company holds, under the shared daily caps (kind
 * `worker_details`). Past a cap nothing is sent; without a Resend key (development, previews)
 * nothing is claimed or sent ("skipped"). Never throws; failures are logged by name.
 */
async function emailDetailLink(
  link: IssuedDetailLink,
  organisationId: string,
  askedBy: string | null,
  url: string,
): Promise<EmailOutcome> {
  try {
    const supabase = await createServerSupabase();
    const { data: worker, error } = await supabase
      .from("workers")
      .select("first_name, email")
      .eq("organisation_id", organisationId)
      .eq("id", link.workerId)
      .maybeSingle();
    if (error || !worker?.email) return "failed";
    const company = await getCompany(organisationId);
    if (!company) return "failed";
    if (!(await claimOnboardingEmail(organisationId, "worker_details", randomUUID()))) {
      return "capped";
    }
    const result = await sendWorkerDetailsEmail({
      to: worker.email,
      linkId: link.linkId,
      organisationName: company.name,
      askedBy,
      firstName: worker.first_name,
      sections: sectionsPhrase(link.sections),
      checkKind: link.checkKind,
      url,
      expiresAt: link.expiresAt,
    });
    return result.status === "sent" ? "sent" : "skipped";
  } catch (error) {
    console.error("details_link.email_failed:", errorSummary(error));
    return "failed";
  }
}

/**
 * Asks one employee for some sections of their details. Emailed to the address on file when the
 * person chose "Email the link"; otherwise (or where email is off) shown once to the person who
 * asked, to copy. A new request replaces the old link for that employee.
 */
export async function askForDetailsAction(
  _prev: DetailLinkActionState,
  formData: FormData,
): Promise<DetailLinkActionState> {
  const fields = formFields(formData);
  let link: IssuedDetailLink;
  try {
    link = await mutate(createDetailLinkSpec, {
      workerId: fields.workerId,
      sections: formData.getAll("sections").map(String),
      delivery: fields.delivery,
    });
  } catch (error) {
    return refusal(error);
  }
  const session = await getSession();
  const organisationId = session?.active?.organisationId;
  // Links in emails and in the copy box use the configured app address, never the request.
  const url = `${(await appOrigin()).replace(/\/+$/, "")}${detailsLinkPath(link.token)}`;
  const asked = sectionsPhrase(link.sections);
  const expires = lagosDate(link.expiresAt);
  refresh(link.workerId);

  if (link.delivery === "copy") {
    return {
      ok: true,
      message: `Link made for ${asked}. It works once, until ${expires}. Copy it now: it can't be shown again.`,
      link: url,
      linkExpires: expires,
    };
  }
  const outcome = organisationId
    ? await emailDetailLink(link, organisationId, session?.user.fullName ?? null, url)
    : "failed";
  switch (outcome) {
    case "sent":
      return {
        ok: true,
        message: `Link emailed for ${asked}. It works once, until ${expires}.`,
      };
    case "skipped":
      // Only where email is deliberately off (no Resend key): the person who asked passes it on.
      return {
        ok: true,
        message: `Email is not set up here. Copy the link and send it to them yourself. It works once, until ${expires}.`,
        link: url,
        linkExpires: expires,
      };
    case "capped":
      return {
        ok: false,
        formError:
          "Today's email limit is reached, so the link wasn't emailed. Choose Copy the link instead, or try again tomorrow.",
      };
    case "failed":
      return {
        ok: false,
        formError:
          "The email couldn't be sent. Choose Copy the link instead, or try again in a minute.",
      };
  }
}

/** Cancels a link: it stops working and anything sent is cleared. */
export async function cancelDetailLinkAction(
  _prev: DetailLinkActionState,
  formData: FormData,
): Promise<DetailLinkActionState> {
  const fields = formFields(formData);
  try {
    await mutate(cancelDetailLinkSpec, fields);
  } catch (error) {
    return refusal(error);
  }
  revalidatePath(DETAILS_PATH);
  revalidatePath("/app/people");
  if (fields.workerId) revalidatePath(`/app/people/${fields.workerId}`);
  return { ok: true, message: "Link cancelled. It no longer works." };
}

/**
 * "Check the account name" before applying a bank account (review M2): the server looks the
 * account up with the bank as the person reviewing, and answers with the bank's name and how it
 * compares with the employee's name, never the number. Owner, super admin or HR with People shown.
 */
export async function checkDetailsBankAction(linkId: string): Promise<BankLookupView> {
  const fail = (message: string): BankLookupView => ({ ok: false, message });
  const parsed = z.uuid().safeParse(linkId);
  if (!parsed.success) return fail("That link wasn't found. Refresh and try again.");
  const session = await getSession();
  if (!session?.active) return fail("Sign in again to check bank details.");
  const access = session.active.access;
  if (!hasAnyPack(access, DETAIL_LINK_STAFF)) {
    return fail("Only the owner, a super admin or HR can check a bank account here.");
  }
  if (!canSeeArea(access, "people")) return fail(areaHiddenMessage("people"));
  try {
    const supabase = await createServerSupabase();
    return await lookupDetailsBank(supabase, {
      organisationId: session.active.organisationId,
      userId: session.user.id,
      linkId: parsed.data,
    });
  } catch (error) {
    logFailure("details_link.bank_check_failed", error);
    return fail(LOOKUP_MESSAGES.failed);
  }
}

/** Applies what the employee sent to their record. Bank details wait for a second person. */
export async function applyDetailsAction(
  _prev: DetailLinkActionState,
  formData: FormData,
): Promise<DetailLinkActionState> {
  let applied: AppliedDetails;
  try {
    applied = await mutate(applyDetailsSpec, formFields(formData));
  } catch (error) {
    return refusal(error);
  }
  const organisationId = (await getSession())?.active?.organisationId;
  if (applied.bankPending && organisationId) {
    after(() => notifyApproversOfNewWorkerBankDetails(organisationId, applied.workerId));
  }
  refresh(applied.workerId);
  return {
    ok: true,
    message: applied.bankPending
      ? "Details applied. The bank account waits for a second person, not you and not the person who asked for the details, to approve it in People, Approvals."
      : applied.bankLeftOut
        ? "Details applied, without the bank account. The bank details they entered were discarded, so ask them to type them again, or add the bank account in People, Change bank details."
        : "Details applied.",
  };
}
