import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";

import type { PayGapPeople, PayrollReadiness } from "@/lib/payroll/checks";
import type { UnbilledInputs, UnbilledQueue } from "@/lib/billing/unbilled";
import { loadPayrollNotReady } from "@/server/payroll/checks";
import { loadUnbilledInputsAndQueue } from "@/server/business/invoicing/unbilled";
import type { Database } from "@/types/db";

/**
 * Reads Home runs for more than one card in the same request (slice 11.7 review M1): the payroll
 * readiness check behind "Payroll due" and "Get ready for payroll", and the unbilled queue behind
 * "Ready to bill" and "Get ready to bill". Each is the heaviest read on Home, so it runs once.
 *
 * The memo lives for one request only (React `cache`, never across requests) and its key holds the
 * person and the company, so a result read under one person's RLS is never handed to another: two
 * people never share a request, and within one request the reads all run as the same signed-in
 * person. A failure is shared too, so both cards see the same failure and neither shows a tick it
 * could not check.
 */

type Client = SupabaseClient<Database>;
type Store = Map<string, Promise<unknown>>;

/** The per-request store (empty outside a render, where nothing is shared and every call reads). */
const requestStore = cache((): Store => new Map());

/** Runs `run` once for `key` in this store: the first caller reads, the rest share its answer. */
export function memoRead<T>(
  key: string,
  run: () => Promise<T>,
  store: Store = requestStore(),
): Promise<T> {
  const held = store.get(key);
  if (held) return held as Promise<T>;
  const started = run();
  store.set(key, started);
  return started;
}

export type { Store as MemoStore };

/** What the payroll readiness read returns for the period holding `date` (counts and named lists). */
export interface PayrollNotReady {
  readiness: PayrollReadiness;
  notReady: number;
  /** The first people behind each gap, with ids for Home's links only; never passed to Lira. */
  gaps?: PayGapPeople;
}

/** The payroll readiness of the period starting `periodStart`, once for this person and company. */
export function payrollNotReadyOnce(
  supabase: Client,
  organisationId: string,
  userId: string,
  periodStart: string,
  store?: Store,
): Promise<PayrollNotReady> {
  return memoRead(
    `payroll-not-ready:${userId}:${organisationId}:${periodStart}`,
    () => loadPayrollNotReady(supabase, organisationId, periodStart),
    store,
  );
}

/** The unbilled queue (and its inputs) up to `upTo`, once for this person and company. */
export function unbilledOnce(
  supabase: Client,
  organisationId: string,
  userId: string,
  upTo: string,
  store?: Store,
): Promise<{ inputs: UnbilledInputs; queue: UnbilledQueue }> {
  return memoRead(
    `unbilled:${userId}:${organisationId}:${upTo}`,
    () => loadUnbilledInputsAndQueue(supabase, organisationId, { upTo, billToToday: false }),
    store,
  );
}
