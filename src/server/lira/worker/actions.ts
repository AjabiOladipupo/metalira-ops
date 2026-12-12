"use server";

import { revalidatePath } from "next/cache";

import { runWithLiraCard } from "@/lib/lira-card-scope";
import {
  confirmLiraCardSchema,
  LIRA_COPY,
  type AskLiraResult,
  type ConfirmLiraCardResult,
} from "@/lib/lira";
import { createServerSupabase } from "@/lib/supabase/server";
import { lookupWorkerSession, type WorkerSession } from "@/server/identity/worker-session";
import { assertModuleOn, MutationError, runMutation } from "@/server/identity/mutate";
import { workerCardStore } from "@/server/supabase/lira-cards";

import { confirmWith } from "../cards";
import { workerCardTable } from "./cards";
import { workerLiraGateIsOpen } from "./config";
import { makeAskWorkerLiraSpec, WORKER_NOT_AVAILABLE, WORKER_ONLY } from "./specs";

/**
 * Worker Lira in the worker app (slice 9.7). Both actions take the worker's own session (a worker
 * login with its own record) and run through `runMutation()` with role `worker`, on the worker's
 * own client with the `worker_app` audit channel; the database decides the rest. The shipping gate
 * is checked first. Nothing of a question, an answer or a card's input is logged.
 */

async function workerSession(): Promise<WorkerSession | null> {
  const lookup = await lookupWorkerSession();
  return lookup.type === "worker" ? lookup.session : null;
}

/** The Ask box on /m/help: one question, with the conversation so far. */
export async function askWorkerLiraAction(input: unknown): Promise<AskLiraResult> {
  if (!workerLiraGateIsOpen()) return { ok: false, code: "off", message: WORKER_NOT_AVAILABLE };
  const session = await workerSession().catch(() => null);
  if (!session) return { ok: false, code: "forbidden", message: WORKER_ONLY };
  try {
    const supabase = await createServerSupabase({ channel: "worker_app" });
    const spec = makeAskWorkerLiraSpec({ workerId: session.workerId });
    return await runMutation(
      {
        supabase,
        userId: session.userId,
        organisationId: session.organisationId,
        role: "worker",
      },
      spec,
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
 * The Confirm button on a worker's card: the only way its request is sent. The card is taken once,
 * for this worker and company, while worker Lira is still allowed for them, and its stored input runs
 * through the worker app's own code as them, with the card's arm token so the audit rows say `lira`.
 */
export async function confirmWorkerCardAction(input: unknown): Promise<ConfirmLiraCardResult> {
  const parsed = confirmLiraCardSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, message: "That card can't be confirmed. Ask Lira again." };
  if (!workerLiraGateIsOpen()) return { ok: false, message: WORKER_NOT_AVAILABLE };
  const session = await workerSession().catch(() => null);
  if (!session) return { ok: false, message: WORKER_ONLY };
  try {
    const outcome = await confirmWith(
      workerCardTable(workerCardStore),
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
    );
    if (!outcome.ok) return outcome;
    for (const page of outcome.revalidate) revalidatePath(page.path, page.type);
    return { ok: true, message: outcome.message, link: outcome.link };
  } catch {
    // Never log the error: it may carry the card's input.
    return { ok: false, message: "That wasn't sent. Try again in a minute." };
  }
}
