import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { toKobo } from "@/lib/money";
import type { NothingDuePerson } from "@/lib/payroll/nothing-due";
import type { Database } from "@/types/db";

const people = z.array(
  z
    .object({
      worker_id: z.uuid(),
      name: z.string(),
      staff_id: z.string(),
      end_date: z.iso.date().nullable(),
      waiting_days: z.number().int(),
      running_item: z.boolean(),
    })
    .transform((p) => ({
      workerId: p.worker_id,
      name: p.name,
      staffId: p.staff_id,
      endDate: p.end_date,
      waitingDays: p.waiting_days,
      runningItem: p.running_item,
    })),
);

/** The people a run left off because they left and nothing is due (slice PS.2), by name. */
export async function loadNothingDue(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  workerIds: readonly string[],
): Promise<NothingDuePerson[]> {
  if (workerIds.length === 0) return [];
  const { data, error } = await supabase.rpc("payroll_nothing_due_people", {
    p_organisation_id: organisationId,
    p_worker_ids: [...workerIds],
  });
  if (error) throw new Error(`Could not read who left (${error.code})`);
  return people.parse(data);
}

const paidAfter = z.array(
  z
    .object({
      worker_id: z.uuid(),
      last_day: z.iso.date(),
      paid_to: z.iso.date(),
      corrected_kobo: z.string().regex(/^\d{1,16}$/),
      handled: z.boolean(),
    })
    .transform((p) => ({
      workerId: p.worker_id,
      lastDay: p.last_day,
      paidTo: p.paid_to,
      /** Already taken back by corrections of those payslips, for whatever reason. */
      correctedKobo: toKobo(p.corrected_kobo),
      handled: p.handled,
    })),
);

/** Who left before `before` with a standing salary paid past their last day, and whether a person marked it. */
export async function loadPaidAfterLeaving(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  before: string,
  runId: string | null,
): Promise<z.output<typeof paidAfter>> {
  const { data, error } = await supabase.rpc("payroll_paid_after_leaving", {
    p_organisation_id: organisationId,
    p_before: before,
    ...(runId ? { p_run_id: runId } : {}),
  });
  if (error) throw new Error(`Could not read who was paid after leaving (${error.code})`);
  return paidAfter.parse(data);
}
