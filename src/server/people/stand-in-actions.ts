"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { sendStandInNotices, type StandInDecided } from "./stand-in-notices";
import { decideStandInSpec, endStandInSpec, setStandInSpec } from "./stand-ins";

export type StandInActionState = { ok: boolean; message: string } | null;

function refusal(error: unknown): StandInActionState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code !== "failed") return { ok: false, message: error.message };
  }
  console.error(
    "stand_ins.failed:",
    errorSummary(error instanceof MutationError ? error.cause : error),
  );
  return { ok: false, message: "That was not saved. Try again in a minute." };
}

function refresh() {
  for (const path of [
    "/app/stand-ins",
    "/app/inbox",
    "/app/leave",
    "/app/expenses",
    "/app/team",
    "/m/team",
    "/app/timesheets",
    "/app/roster",
  ]) {
    revalidatePath(path);
  }
}

export async function setStandInAction(
  _prev: StandInActionState,
  formData: FormData,
): Promise<StandInActionState> {
  try {
    await mutate(setStandInSpec, formFields(formData));
  } catch (error) {
    return refusal(error);
  }
  refresh();
  return { ok: true, message: "Saved." };
}

export async function endStandInAction(
  _prev: StandInActionState,
  formData: FormData,
): Promise<StandInActionState> {
  try {
    await mutate(endStandInSpec, formFields(formData));
  } catch (error) {
    return refusal(error);
  }
  refresh();
  return { ok: true, message: "Ended." };
}

export async function decideStandInAction(
  _prev: StandInActionState,
  formData: FormData,
): Promise<StandInActionState> {
  let decided: StandInDecided;
  try {
    decided = await mutate(decideStandInSpec, formFields(formData));
  } catch (error) {
    return refusal(error);
  }
  after(() => sendStandInNotices(decided));
  refresh();
  return { ok: true, message: decided.approve ? "Approved." : "Not approved." };
}
