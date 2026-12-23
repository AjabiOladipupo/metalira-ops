"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate } from "@/server/identity/mutate";

import { setAlertHoursSpec, setCompanyChatSpec } from "./settings";

export type SetCompanyChatResult = { ok: true } | { ok: false; message: string };

/** A change of the chat settings through `mutate()`, with its refusal in words. */
async function change(what: string, work: () => Promise<unknown>): Promise<SetCompanyChatResult> {
  try {
    await work();
    return { ok: true };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") return { ok: false, message: error.message };
      if (error.code === "invalid") {
        return { ok: false, message: Object.values(error.fieldErrors)[0] ?? error.message };
      }
    }
    console.error(
      `company.${what}_failed:`,
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

/** Slice 14.0: the owner's team chat switch, through `mutate()`. The database checks again. */
export async function setCompanyChatAction(input: unknown): Promise<SetCompanyChatResult> {
  const result = await change("chat_switch", () => mutate(setCompanyChatSpec, input));
  if (result.ok) {
    revalidatePath("/app", "layout");
    revalidatePath("/m", "layout");
  }
  return result;
}

/** Slice 14.5: the owner's working hours for phone alerts. */
export async function setAlertHoursAction(input: unknown): Promise<SetCompanyChatResult> {
  const result = await change("alert_hours", () => mutate(setAlertHoursSpec, input));
  if (result.ok) revalidatePath("/app/settings/company");
  return result;
}
