"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { weeklyPaySwitchSpec, weeklyPersonSpec, weeklyRunSpec } from "./weekly";

export type WeeklyState = { ok: boolean; message: string } | null;

async function save<T>(
  spec: MutationSpec<z.ZodType, T>,
  form: FormData,
  done: string,
): Promise<{ state: WeeklyState; result?: T }> {
  try {
    const result = await mutate(spec, formFields(form));
    revalidatePath("/app/payroll");
    return { state: { ok: true, message: done }, result };
  } catch (error) {
    if (error instanceof MutationError) {
      // A week's run may have been made before the refusal.
      revalidatePath("/app/payroll");
      return { state: { ok: false, message: error.message } };
    }
    throw error;
  }
}

export async function weeklyPaySwitchAction(_prev: WeeklyState, form: FormData) {
  return (await save(weeklyPaySwitchSpec, form, "Saved.")).state;
}

export async function weeklyPersonAction(_prev: WeeklyState, form: FormData) {
  return (await save(weeklyPersonSpec, form, "Saved. It takes effect from that pay cycle.")).state;
}

export async function weeklyRunAction(_prev: WeeklyState, form: FormData) {
  const { state, result } = await save(weeklyRunSpec, form, "Prepared.");
  if (result) redirect(`/app/payroll/${result.runId}`);
  return state;
}
