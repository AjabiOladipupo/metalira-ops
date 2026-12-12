import "server-only";

import { WORKER_LIRA_NOTICE } from "@/lib/messages/worker-lira";
import { workerLiraEntry, type WorkerLiraEntry, type WorkerLiraState } from "@/lib/worker-lira";
import { createServerSupabase } from "@/lib/supabase/server";
import { lookupWorkerPageSession } from "@/server/identity/worker-session";

import { liraTestModelActive } from "../test-model";
import { loadWorkerLiraState } from "./choices";
import { workerLiraConnected, workerLiraGateIsOpen } from "./config";

/**
 * Whether a worker screen shows worker Lira (slice 9.6), and which entry: nothing while the
 * shipping gate is closed, the company's switch is off, the plan doesn't include it or the database
 * doesn't count this login as an employed worker. For rendering only: the actions and the database
 * check everything again.
 */
export interface WorkerLiraStatus {
  entry: WorkerLiraEntry;
  state: WorkerLiraState;
  /** A model is connected (or the test model is on): the Ask box can answer. */
  connected: boolean;
}

export async function loadWorkerLiraStatus(): Promise<WorkerLiraStatus | null> {
  if (!workerLiraGateIsOpen()) return null;
  const lookup = await lookupWorkerPageSession();
  if (lookup.type !== "worker") return null;
  const supabase = await createServerSupabase({ channel: "worker_app" });
  const [state, testModel] = await Promise.all([
    loadWorkerLiraState(supabase, lookup.session.organisationId),
    liraTestModelActive(),
  ]);
  const entry = workerLiraEntry(state, WORKER_LIRA_NOTICE.version);
  if (!state || entry === null) return null;
  return { entry, state, connected: workerLiraConnected() || testModel };
}

/**
 * Review L6: the worker's own Lira state for Me > Lira whenever they have a worker login, whether or
 * not worker Lira is available to the company yet, so they can always switch it off for themselves.
 * `available` is the gate on the server and the database's own answer together.
 */
export async function loadWorkerLiraOwnState(): Promise<
  (WorkerLiraState & { availableHere: boolean }) | null
> {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type !== "worker") return null;
  const supabase = await createServerSupabase({ channel: "worker_app" });
  const state = await loadWorkerLiraState(supabase, lookup.session.organisationId);
  if (!state) return null;
  return { ...state, availableHere: state.available && workerLiraGateIsOpen() };
}
