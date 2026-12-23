"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { addDays, formatDate, lagosToday } from "@/lib/dates";
import { errorSummary } from "@/lib/observability/scrub";
import { loadPlanVersions } from "@/server/billing/subscriptions";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";
import { createAdminSupabase } from "@/server/supabase/admin";

import { sendCancelNotice } from "./subscription-cancel";
import { runSubscriptionFor } from "./subscription-job";
import {
  buyLiraPackSpec,
  cancelPlanSpec,
  choosePlanSpec,
  extendTrialSpec,
  payInvoiceSpec,
  startPlanNowSpec,
  undoCancelSpec,
} from "./subscriptions";

/**
 * Settings > Your Metalira plan (slice 9.4). Each action goes through `mutate()` (roles, the Settings
 * area, audit) and the database checks again. Never through Lira: every capability is
 * `agent: false` and the database refuses the Lira channel (MLSU5). Logs error names only.
 */

const PATH = "/app/settings/subscription";

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
  values?: Record<string, string>,
): Promise<{ ok: true; result: R } | { ok: false; state: CompanyFormState }> {
  try {
    return { ok: true, result: await mutate(spec, input) };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") {
        return { ok: false, state: { ok: false, status: 403, formError: error.message, values } };
      }
      if (error.code === "invalid") {
        return {
          ok: false,
          state: {
            ok: false,
            status: 400,
            formError: error.message,
            fieldErrors: error.fieldErrors,
            values,
          },
        };
      }
    }
    const cause = error instanceof MutationError ? (error.cause ?? error) : error;
    console.error("subscription.action_failed:", errorSummary(cause));
    const message =
      error instanceof MutationError &&
      error.code === "failed" &&
      error.message !== "The change was not saved."
        ? error.message
        : "That wasn't saved. Try again in a minute.";
    return { ok: false, state: { ok: false, status: 500, formError: message, values } };
  }
}

/** After a choice that may start a period now (a trial already over), run the company's step. */
async function settleNow(): Promise<void> {
  try {
    const session = await getSession();
    const organisationId = session?.active?.organisationId;
    if (!organisationId) return;
    const admin = createAdminSupabase({ channel: "system" });
    await runSubscriptionFor(admin, await loadPlanVersions(admin), organisationId, lagosToday());
  } catch (error) {
    console.error("subscription.settle_failed:", errorSummary(error));
  }
}

export async function choosePlanAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  const outcome = await run(choosePlanSpec, values, values);
  if (!outcome.ok) return outcome.state;
  await settleNow();
  revalidatePath(PATH);
  revalidatePath("/app", "layout");
  return {
    ok: true,
    status: 200,
    message: "Plan saved. It applies from your next invoice.",
  };
}

export async function extendTrialAction(): Promise<CompanyFormState> {
  const outcome = await run(extendTrialSpec, {});
  if (!outcome.ok) return outcome.state;
  revalidatePath(PATH);
  return { ok: true, status: 200, message: "Trial extended by 15 days." };
}

export async function startPlanNowAction(): Promise<CompanyFormState> {
  const outcome = await run(startPlanNowSpec, {});
  if (!outcome.ok) return outcome.state;
  await settleNow();
  revalidatePath(PATH);
  revalidatePath("/app", "layout");
  return {
    ok: true,
    status: 200,
    message: "Your plan starts now. Its first invoice is below once it is made.",
  };
}

/** Slice 11.16: "Cancel my plan". Stops at the end of the paid period; nothing is deleted. */
export async function cancelPlanAction(): Promise<CompanyFormState> {
  const outcome = await run(cancelPlanSpec, {});
  if (!outcome.ok) return outcome.state;
  const session = await getSession();
  if (session?.active) {
    await sendCancelNotice(
      "cancel_requested",
      session.active.organisationId,
      outcome.result.effectiveOn,
    );
  }
  revalidatePath(PATH);
  revalidatePath("/app", "layout");
  return {
    ok: true,
    status: 200,
    message: `Your plan is cancelled. You keep everything until ${formatDate(addDays(outcome.result.effectiveOn, -1))}.`,
  };
}

/** Slice 11.16: takes the cancel back before it takes effect; renewal carries on. */
export async function undoCancelAction(): Promise<CompanyFormState> {
  const outcome = await run(undoCancelSpec, {});
  if (!outcome.ok) return outcome.state;
  const session = await getSession();
  if (session?.active) {
    await sendCancelNotice(
      "cancel_undone",
      session.active.organisationId,
      outcome.result.effectiveOn,
    );
  }
  revalidatePath(PATH);
  revalidatePath("/app", "layout");
  return { ok: true, status: 200, message: "The cancel is undone. Your plan carries on." };
}

export async function buyLiraPackAction(): Promise<CompanyFormState> {
  const outcome = await run(buyLiraPackSpec, {});
  if (!outcome.ok) return outcome.state;
  revalidatePath(PATH);
  return {
    ok: true,
    status: 200,
    message: `Invoice ${outcome.result.number} is ready. Pay it below to add 1,000 questions this month.`,
  };
}

export async function payInvoiceAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  const outcome = await run(payInvoiceSpec, { invoiceId: values.invoiceId ?? "" });
  if (!outcome.ok) return outcome.state;
  redirect(outcome.result.checkoutUrl);
}
