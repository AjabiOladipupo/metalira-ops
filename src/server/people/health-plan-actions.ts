"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import {
  enrolmentSpec,
  healthPlanSpec,
  healthSwitchSpec,
  removeEnrolmentSpec,
} from "./health-plans";

export type HealthActionState = { ok: boolean; message: string } | null;

const FAILED = "That was not saved. Try again in a minute.";

async function save<S extends z.ZodType>(
  spec: MutationSpec<S, null>,
  input: unknown,
  done: string,
): Promise<HealthActionState> {
  try {
    await mutate(spec, input);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") {
        return { ok: false, message: Object.values(error.fieldErrors)[0] ?? error.message };
      }
    }
    console.error(
      "health_plans.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
  revalidatePath("/app/people/health-plans");
  revalidatePath("/app/settings/health-plans");
  return { ok: true, message: done };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

export async function healthSwitchAction(
  _prev: HealthActionState,
  form: FormData,
): Promise<HealthActionState> {
  const enabled = text(form, "enabled") === "on";
  return save(healthSwitchSpec, { enabled }, enabled ? "Switched on." : "Switched off.");
}

export async function healthPlanAction(
  _prev: HealthActionState,
  form: FormData,
): Promise<HealthActionState> {
  return save(
    healthPlanSpec,
    {
      planId: text(form, "planId"),
      providerName: text(form, "providerName"),
      planName: text(form, "planName"),
      retired: form.get("retired") === "on",
    },
    "Saved.",
  );
}

export async function enrolmentAction(
  _prev: HealthActionState,
  form: FormData,
): Promise<HealthActionState> {
  return save(
    enrolmentSpec,
    {
      enrolmentId: text(form, "enrolmentId"),
      workerId: text(form, "workerId"),
      planId: text(form, "planId"),
      memberNumber: text(form, "memberNumber"),
      startsOn: text(form, "startsOn"),
      endsOn: text(form, "endsOn"),
    },
    "Saved.",
  );
}

export async function removeEnrolmentAction(
  _prev: HealthActionState,
  form: FormData,
): Promise<HealthActionState> {
  return save(removeEnrolmentSpec, { enrolmentId: text(form, "enrolmentId") }, "Removed.");
}
