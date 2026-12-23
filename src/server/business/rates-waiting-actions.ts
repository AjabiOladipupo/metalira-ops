"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { mondayOf } from "@/lib/roster";
import { errorSummary } from "@/lib/observability/scrub";
import { createServerSupabase } from "@/lib/supabase/server";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";

import { loadWelcomePayload, sendContractWelcome } from "./activation";
import {
  agreeRatesSpec,
  changePayWaySpec,
  previewAgreeSpec,
  startRotaSpec,
  startWithoutRatesSpec,
  takeBackRatesSpec,
  undoWriteOffSpec,
  writeOffDaysSpec,
  type AgreeView,
} from "./rates-waiting";

/**
 * Server Actions for slice 13.7: starting a rota before rates are agreed, agreeing them, how the
 * client pays meanwhile, and days that won't be billed. Each goes through `mutate()` (role, area,
 * then Zod) and one SQL function that checks everything again. Registered in
 * src/server/capabilities/registry.ts, none for Lira.
 */

const FAILED = "That was not saved. Try again in a minute.";

export type AgreeFormState = (NonNullable<CompanyFormState> & { preview?: AgreeView }) | null;

function refusal(error: unknown, values?: Record<string, string>): NonNullable<CompanyFormState> {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message, values };
    }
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
  console.error("rates_waiting.save_failed:", errorSummary(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

const UUID = /^[0-9a-f-]{36}$/i;

function contractPath(fields: Record<string, string>): string | null {
  const { clientId = "", contractId = "" } = fields;
  return UUID.test(clientId) && UUID.test(contractId)
    ? `/app/clients/${clientId}/contracts/${contractId}`
    : null;
}

function refresh(): void {
  revalidatePath("/app/clients", "layout");
  revalidatePath("/app/unbilled");
  revalidatePath("/app/roster");
  revalidatePath("/app");
}

/** "Start without rates" on a draft contract's Activate page. */
export async function startWithoutRatesAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(startWithoutRatesSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  if (result.sendWelcome) {
    const organisationId = (await getSession())?.active?.organisationId;
    if (organisationId) {
      const supabase = await createServerSupabase();
      const payload = await loadWelcomePayload(supabase, organisationId, result.contractId);
      if (payload) after(() => sendContractWelcome(supabase, payload));
    }
  }
  refresh();
  const path = contractPath(fields);
  redirect(path ? `${path}?tab=posts` : "/app/roster");
}

/** The one form on the rota: the site, the shifts and how many people. Opens the week to fill. */
export async function startRotaAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(startRotaSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  redirect(`/app/roster?site=${result.siteId}&week=${mondayOf(result.startDate)}`);
}

/** "Agree rates": the first press shows what the days come to, the second records the prices. */
export async function agreeRatesAction(
  _prev: AgreeFormState,
  formData: FormData,
): Promise<AgreeFormState> {
  const fields = formFields(formData);
  if (fields.intent !== "save") {
    try {
      const preview = await mutate(previewAgreeSpec, fields);
      return { ok: true, status: 200, preview, values: fields };
    } catch (error) {
      return refusal(error, fields);
    }
  }
  try {
    await mutate(agreeRatesSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  const path = contractPath(fields);
  redirect(path ? `${path}?tab=rates` : "/app/unbilled");
}

/** How the client pays, while no price is agreed. */
export async function changePayWayAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(changePayWaySpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  return { ok: true, status: 200, message: "Saved. Enter the price that way now." };
}

/** "Take back these rates". */
export async function takeBackRatesAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(takeBackRatesSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  return { ok: true, status: 200, message: "Taken back. The days wait for a price again." };
}

/** "Won't be billed". */
export async function writeOffDaysAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(writeOffDaysSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  return { ok: true, status: 200, message: "Saved. Those days won't be billed." };
}

/** Puts days marked "Won't be billed" back. */
export async function undoWriteOffAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(undoWriteOffSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  return { ok: true, status: 200, message: "Put back." };
}
