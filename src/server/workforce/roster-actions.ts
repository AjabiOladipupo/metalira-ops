"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { formatShortDay } from "@/lib/roster";
import { formatNotifyTally } from "@/lib/roster-publish";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  assignShiftSpec,
  copyLastWeekSpec,
  publishRosterSpec,
  removeAssignmentSpec,
  resendPublishNoticesSpec,
} from "./roster";
import { FILL_GAPS_ONLY_THE_CARD } from "./roster-fill-gaps";
import { notifyPublishedRoster } from "./roster-notify";

/**
 * Server Actions for the roster (slice 3.2): assign a worker to a post-day, take them off, and
 * copy last week's roster after its preview, and publish a week (slice 3.3). Each goes through `mutate()` (role, then Zod, then
 * one SQL function as the user, which checks the role again). Registered in
 * src/server/capabilities/registry.ts.
 */

const FORBIDDEN = "Your role can't change rosters.";
const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): CompanyFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") return { ok: false, status: 403, formError: FORBIDDEN, values };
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
  console.error(
    "roster.save_failed:",
    cause instanceof Error ? `${cause.name}: ${cause.message}` : "unknown error",
  );
  return { ok: false, status: 500, formError: FAILED, values };
}

function rosterPath(fields: Record<string, string>): string {
  const params = new URLSearchParams();
  const site = fields.siteId ?? "";
  const week = fields.weekStart ?? "";
  if (/^[0-9a-f-]{36}$/i.test(site)) params.set("site", site);
  if (/^\d{4}-\d{2}-\d{2}$/.test(week)) params.set("week", week);
  const query = params.toString();
  return query ? `/app/roster?${query}` : "/app/roster";
}

/** Assigns one worker to a post on a day ("Assign Musa"). */
export async function assignShiftAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(assignShiftSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/roster");
  const name = (fields.workerName ?? "").slice(0, 100);
  const parts = [name ? `${name} assigned` : "Assigned"];
  if (/^\d{4}-\d{2}-\d{2}$/.test(fields.date ?? "")) parts.push(formatShortDay(fields.date!));
  if (!result.mapped) parts.push("not mapped to this site");
  return { ok: true, status: 200, message: parts.join(" · ") };
}

/**
 * Fill a day's gaps (Lira decision 28): only Lira's card runs this change, after the person has
 * seen each shift and person and unticked any they don't want (src/server/workforce/
 * roster-fill-gaps.ts). Called directly it refuses and changes nothing. The action exists so the
 * capability registry names it.
 */
export async function fillGapsAction(_input: unknown): Promise<CompanyFormState> {
  return { ok: false, status: 403, formError: FILL_GAPS_ONLY_THE_CARD };
}

/** Takes a worker off a shift, with an optional reason. The row stays, marked removed. */
export async function removeAssignmentAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(removeAssignmentSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/roster");
  return { ok: true, status: 200, message: "Removed from the shift" };
}

/** Copies last week's assignments into this week, after the preview on /app/roster/copy. */
export async function copyLastWeekAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(copyLastWeekSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/roster");
  redirect(rosterPath(fields));
}

/**
 * Publishes a site's week after the confirm step on /app/roster/publish, then tells each affected
 * worker (in the app, and by email under the daily caps). On a republish only the workers whose
 * shifts changed are told. Stays on the page with "Published version 2 · 3 workers told in the
 * app, 2 by email".
 */
export async function publishRosterAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(publishRosterSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  const tally = await notifyPublishedRoster(result.organisationId, result);
  revalidatePath("/app/roster");
  return {
    ok: true,
    status: 200,
    message: `Published version ${result.version} · ${formatNotifyTally(tally)}.`,
    // The form offers "Send notices again" when someone wasn't told.
    values: { notSent: String(tally.failed) },
  };
}

/**
 * "Send notices again" for the latest version: tells only the workers it affected who have no
 * inbox item for it yet (a publish whose notices died part-way can't be republished while
 * nothing changed).
 */
export async function resendPublishNoticesAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(resendPublishNoticesSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  if (result.affected.length === 0) {
    return {
      ok: true,
      status: 200,
      message: `Everyone version ${result.version} affected has been told.`,
      values: { notSent: "0" },
    };
  }
  const tally = await notifyPublishedRoster(result.organisationId, result);
  return {
    ok: true,
    status: 200,
    message: `Sent again for version ${result.version} · ${formatNotifyTally(tally)}.`,
    values: { notSent: String(tally.failed) },
  };
}
