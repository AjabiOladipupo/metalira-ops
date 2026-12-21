"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { detailsLinkPath, isDetailsToken } from "@/lib/worker-details";
import { formFields } from "@/server/identity/schemas";

import { buildDetailsSubmission, lookupDetailsLink, submitDetails } from "./detail-links-public";
import { workerDetailsSchema } from "./detail-links-schemas";
import type { DetailLinkActionState } from "./detail-links-state";
import { onboardingAttemptAllowed } from "./self-onboarding-public";

/**
 * The Server Action behind the public page /onboard/details/[token] (slice 11.11). The token is the
 * only thing taken from the visitor that names a link; the company, the person and what is asked
 * come from the database. Each send is rate limited by token and network address (the same
 * counters self-onboarding uses), and the database cancels the link after five wrong answers.
 */

const NOT_OPEN = "This link can't be used. Ask whoever sent it for a new one.";
const TOO_MANY = "Too many tries. Wait an hour and try again.";
const FAILED = "Your details weren't sent. Try again in a minute.";

/** Personal numbers never go back to the browser in `values`; nor does the phone typed to check. */
const SECRET_FIELDS = new Set(["nin", "bankAccountNumber", "rsaPin", "check"]);

function echo(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fields).filter(([key]) => key !== "token" && !SECRET_FIELDS.has(key)),
  );
}

function issues(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "");
    if (key && !out[key]) out[key] = issue.message;
  }
  return out;
}

/** An employee sends the sections of their details that were asked for. */
export async function submitWorkerDetailsAction(
  _prev: DetailLinkActionState,
  formData: FormData,
): Promise<DetailLinkActionState> {
  const fields = formFields(formData);
  const token = fields.token ?? "";
  if (!isDetailsToken(token)) return { ok: false, formError: NOT_OPEN };
  if (!(await onboardingAttemptAllowed({ kind: "submit", token }, await headers()))) {
    return { ok: false, formError: TOO_MANY };
  }
  const link = await lookupDetailsLink(token);
  if (link.state !== "pending") return { ok: false, formError: NOT_OPEN };

  const parsed = workerDetailsSchema().safeParse(fields);
  if (!parsed.success) {
    return {
      ok: false,
      formError: "Check the highlighted fields.",
      fieldErrors: issues(parsed.error),
      values: echo(fields),
    };
  }
  const { check, ...details } = parsed.data;

  let outcome;
  try {
    outcome = await submitDetails(
      token,
      check,
      buildDetailsSubmission(link.organisationId, link.linkId, link.sections, details),
    );
  } catch (error) {
    console.error("details_link.submit_failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, formError: FAILED };
  }
  if (!outcome.ok) {
    if (outcome.kind === "wrong_check") {
      return {
        ok: false,
        fieldErrors: {
          check:
            link.checkKind === "phone"
              ? "That isn't the phone number your employer has for you. Check it and try again."
              : "That isn't your staff ID. Check it and try again.",
        },
      };
    }
    if (outcome.kind === "locked") {
      return {
        ok: false,
        formError:
          "Too many wrong answers, so this link has stopped working. Ask whoever sent it for a new one.",
      };
    }
    return { ok: false, formError: outcome.message };
  }
  redirect(detailsLinkPath(token));
}
