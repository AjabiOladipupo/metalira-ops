"use server";

import { revalidatePath } from "next/cache";

import { runWithLiraCard } from "@/lib/lira-card-scope";
import {
  confirmSupervisorCardSchema,
  LIRA_COPY,
  LIRA_DEVICE_CLOCK_MESSAGE,
  liraDeviceTimeCurrent,
  type AskLiraResult,
  type ConfirmLiraCardResult,
} from "@/lib/lira";
import { createServerSupabase } from "@/lib/supabase/server";
import { assertModuleOn, MutationError, runMutation } from "@/server/identity/mutate";
import { supervisorCardStore } from "@/server/supabase/lira-cards";
import { lookupCrewSession, type CrewSession } from "@/server/workforce/crew-session";

import { confirmWith } from "../cards";
import { liraSupervisorsOn } from "../config";
import { liraTestDeps } from "../test-model";
import { supervisorCardTable } from "./cards";
import { makeAskSupervisorLiraSpec, SUPERVISOR_ONLY } from "./specs";

/**
 * Lira for crew supervisors in the worker app (slice L2.21). Both actions take the crew session
 * verified with the Auth server (lookupCrewSession) and accept a worker login only: a
 * line_manager login uses the manager app's Lira. Each runs through `runMutation()` with role
 * `worker`, on the supervisor's own client with the `worker_app` audit channel; the database
 * decides whom they supervise. The deploy flag must not be LIRA_SUPERVISORS=0. Nothing of a
 * question, an answer, a card's input or the phone's location is logged.
 */

async function supervisorSession(): Promise<CrewSession | null> {
  const lookup = await lookupCrewSession();
  if (lookup.type !== "crew" || lookup.session.kind !== "worker") return null;
  return lookup.session;
}

/** The supervisor's Ask Lira sheet: one question, with the conversation so far. */
export async function askSupervisorLiraAction(input: unknown): Promise<AskLiraResult> {
  if (!liraSupervisorsOn()) return { ok: false, code: "forbidden", message: SUPERVISOR_ONLY };
  const session = await supervisorSession().catch(() => null);
  if (!session) return { ok: false, code: "forbidden", message: SUPERVISOR_ONLY };
  try {
    const supabase = await createServerSupabase({ channel: "worker_app" });
    const test = await liraTestDeps();
    return await runMutation(
      {
        supabase,
        userId: session.userId,
        organisationId: session.organisationId,
        role: "worker",
      },
      makeAskSupervisorLiraSpec(
        test ? { config: test.config, model: test.model, flag: liraSupervisorsOn } : undefined,
      ),
      input,
    );
  } catch (error) {
    if (error instanceof MutationError && error.code === "invalid") {
      return { ok: false, code: "invalid", message: "Type a question of up to 2,000 characters." };
    }
    return { ok: false, code: "failed", message: LIRA_COPY.failed };
  }
}

/**
 * The Confirm button on a supervisor's card: the only way its change runs. The card is taken
 * once, for this supervisor and company, and its stored input runs through the worker app's own
 * spec as them, with the card's arm token so the audit rows say `lira`. A card that needs the
 * phone's location gets it here, checked before the card is taken and bound only after the pin
 * check; it is never stored or logged.
 */
export async function confirmSupervisorCardAction(input: unknown): Promise<ConfirmLiraCardResult> {
  const parsed = confirmSupervisorCardSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues.find((i) => i.path[0] === "context");
    return {
      ok: false,
      message: issue?.message ?? "That card can't be confirmed. Ask Lira again.",
    };
  }
  if (!liraSupervisorsOn()) return { ok: false, message: SUPERVISOR_ONLY };
  // The phone's clock must be within 5 minutes of the server's (security review L3).
  if (parsed.data.context && !liraDeviceTimeCurrent(parsed.data.context, Date.now())) {
    return { ok: false, message: LIRA_DEVICE_CLOCK_MESSAGE };
  }
  const session = await supervisorSession().catch(() => null);
  if (!session) return { ok: false, message: SUPERVISOR_ONLY };
  try {
    const outcome = await confirmWith(
      supervisorCardTable(supervisorCardStore),
      { userId: session.userId, organisationId: session.organisationId, role: "worker" },
      parsed.data.token,
      {
        run: (spec, cardInput, armToken) =>
          runWithLiraCard(armToken, async () => {
            // Made inside the card's scope, so every request carries the arm token.
            const supabase = await createServerSupabase({ channel: "worker_app" });
            if (spec.module) await assertModuleOn(supabase, session.organisationId, spec.module);
            return runMutation(
              {
                supabase,
                userId: session.userId,
                organisationId: session.organisationId,
                role: "worker",
              },
              spec,
              cardInput,
            );
          }),
      },
      parsed.data.context,
    );
    if (!outcome.ok) return outcome;
    for (const page of outcome.revalidate) revalidatePath(page.path, page.type);
    return { ok: true, message: outcome.message, link: outcome.link };
  } catch {
    // Never log the error: it may carry the card's input.
    return { ok: false, message: "That wasn't saved. Try again in a minute." };
  }
}

/**
 * `crew.lira_clock_in` called directly: refused. Lira's card is the only way, so the person
 * sees everyone first and Confirm takes the phone's location (owner decision 1, 3 Dec 2026).
 */
export async function liraClockInAction(): Promise<ConfirmLiraCardResult> {
  return {
    ok: false,
    message:
      "Ask Lira to clock in your crew: the card shows everyone, and Confirm takes your location.",
  };
}

/** `crew_team.approve_days` called directly: refused. Lira's card shows every day first. */
export async function approveCrewDaysAction(): Promise<ConfirmLiraCardResult> {
  return {
    ok: false,
    message: "Ask Lira to approve your crew's days: it shows every day before you confirm.",
  };
}
