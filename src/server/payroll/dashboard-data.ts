import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { DepartmentNode } from "@/lib/departments";
import { toKobo } from "@/lib/money";
import {
  AMOUNTS,
  howCounted,
  monthOfRun,
  type Amounts,
  type DashboardSlip,
} from "@/lib/payroll/dashboard";
import { addMonths, type Month } from "@/lib/revenue/costs";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import type { PayrollRunRow } from "./run-data";
import { loadRunTurn, loadStillUnpaid, type RunTurnDetail, type RunTurnResult } from "./run-turn";

/**
 * Reads behind the Pay staff dashboard (slice 13.9), all under the viewer's own RLS: owner, super
 * admin, HR and Finance with Payroll shown read runs and payslips; anyone else gets no rows.
 */

type Client = SupabaseClient<Database>;

const SLIP_COLUMNS =
  "id, run_id, worker_id, gross_kobo::text, paye_kobo::text, pension_employee_kobo::text, pension_employer_kobo::text, nhf_kobo::text, other_deductions_kobo::text, net_kobo::text, nsitf_kobo::text, itf_kobo::text, employer_cost_kobo::text" as const;

type SlipRecord = {
  id: string;
  run_id: string;
  worker_id: string;
  gross_kobo: string;
  paye_kobo: string;
  pension_employee_kobo: string;
  pension_employer_kobo: string;
  nhf_kobo: string;
  other_deductions_kobo: string;
  net_kobo: string;
  nsitf_kobo: string;
  itf_kobo: string;
  employer_cost_kobo: string;
};

const amountsOf = (r: SlipRecord): Amounts => ({
  gross: toKobo(r.gross_kobo),
  paye: toKobo(r.paye_kobo),
  pensionEmployee: toKobo(r.pension_employee_kobo),
  pensionEmployer: toKobo(r.pension_employer_kobo),
  nhf: toKobo(r.nhf_kobo),
  otherDeductions: toKobo(r.other_deductions_kobo),
  net: toKobo(r.net_kobo),
  nsitf: toKobo(r.nsitf_kobo),
  itf: toKobo(r.itf_kobo),
  employerCost: toKobo(r.employer_cost_kobo),
});

/** Whether a run's payslips are exactly the run: every amount to the kobo, and how many. */
export function slipsEqualRun(run: PayrollRunRow, slips: readonly DashboardSlip[]): boolean {
  if (slips.length !== run.totals.workerCount) return false;
  return AMOUNTS.every(
    (a) => slips.reduce((sum, s) => sum + s.amounts[a], 0n) === run.totals[`${a}Kobo`],
  );
}

export async function slipsOf(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<DashboardSlip[]> {
  const { data, error } = await readAllPages<SlipRecord>(
    (after, limit) => {
      let q = supabase
        .from("payslips")
        .select(SLIP_COLUMNS)
        .eq("organisation_id", organisationId)
        .eq("run_id", runId);
      if (after !== null) q = q.gt("id", after);
      return q
        .order("id", { ascending: true })
        .limit(limit)
        .overrideTypes<SlipRecord[], { merge: false }>();
    },
    (r) => r.id,
  );
  if (error) throw new Error(`Could not read payslips (${error.code})`);
  return data.map((r) => ({ runId: r.run_id, workerId: r.worker_id, amounts: amountsOf(r) }));
}

/** Runs read at the same time, so a year of off-cycle runs doesn't open a connection each. */
const AT_ONCE = 6;

export interface PayDashboardData {
  slips: DashboardSlip[];
  /** Runs whose payslips don't equal their own totals; their payslips aren't in `slips`. */
  broken: Set<string>;
  departmentOf: Map<string, string | null>;
  departments: DepartmentNode[];
  /** People the month's released runs left out of the bank file and nobody paid; null: not read. */
  stillUnpaid: Map<string, string[]> | null;
}

/** The payslips of every counted run in the 6 months to `month`, and everyone's department today. */
export async function loadPayDashboard(
  supabase: Client,
  organisationId: string,
  runs: readonly PayrollRunRow[],
  month: Month,
): Promise<PayDashboardData> {
  const from = addMonths(month, -5);
  const counted = runs.filter((r) => {
    const m = monthOfRun(r);
    return howCounted(r) !== null && m >= from && m <= month;
  });
  const [workers, departments] = await Promise.all([
    readAllPages(
      (after, limit) => {
        let q = supabase
          .from("workers")
          .select("id, department_id")
          .eq("organisation_id", organisationId);
        if (after !== null) q = q.gt("id", after);
        return q.order("id", { ascending: true }).limit(limit);
      },
      (w) => w.id,
    ),
    readAllPages(
      (after, limit) => {
        let q = supabase
          .from("departments")
          .select("id, name, parent_id")
          .eq("organisation_id", organisationId);
        if (after !== null) q = q.gt("id", after);
        return q.order("id", { ascending: true }).limit(limit);
      },
      (d) => d.id,
    ),
  ]);
  for (const r of [workers, departments]) {
    if (r.error) throw new Error(`Could not read departments (${r.error.code})`);
  }
  const slips: DashboardSlip[] = [];
  const broken = new Set<string>();
  for (let i = 0; i < counted.length; i += AT_ONCE) {
    const batch = counted.slice(i, i + AT_ONCE);
    const read = await Promise.all(batch.map((r) => slipsOf(supabase, organisationId, r.id)));
    batch.forEach((run, j) => {
      const own = read[j] ?? [];
      if (slipsEqualRun(run, own)) slips.push(...own);
      else broken.add(run.id);
    });
  }
  // Only a note hangs on this one, so a failed read says so there and keeps the figures.
  const released = counted.filter((r) => r.status === "released" && monthOfRun(r) === month);
  const stillUnpaid = await Promise.all(
    released.map(
      async (r) =>
        [r.id, (await loadStillUnpaid(supabase, organisationId, r.id)).workerIds] as const,
    ),
  ).then(
    (all) => new Map(all),
    (e: unknown) => {
      console.error(`payroll.still_unpaid_failed: ${e instanceof Error ? e.name : "unknown"}`);
      return null;
    },
  );
  if (broken.size > 0) console.error(`payroll.dashboard_not_equal: ${broken.size}`);
  const departmentOf = new Map(workers.data.map((w) => [w.id, w.department_id]));
  // A person who can't be read would sit under "No department": refuse rather than guess.
  if (slips.some((s) => !departmentOf.has(s.workerId))) {
    throw new Error("A payslip's person could not be read");
  }
  return {
    slips,
    broken,
    stillUnpaid,
    departmentOf,
    departments: departments.data.map((d) => ({ id: d.id, name: d.name, parentId: d.parent_id })),
  };
}

/** Open runs shown at the top; the others are in the list with their status. */
export const OPEN_RUNS_SHOWN = 3;

/** Not finished: a draft, one in review or one not released, and a reversal waiting. */
export function isOpenRun(run: PayrollRunRow): boolean {
  if (run.discardedAt !== null) return false;
  if (run.kind === "reversal") return run.status === "review";
  return run.status === "draft" || run.status === "review" || run.status === "approved";
}

/** Whose turn each open run is (slice 13.2's answer); a run whose turn can't be read has null. */
export async function loadOpenTurns(
  supabase: Client,
  organisationId: string,
  runs: readonly PayrollRunRow[],
  viewerId: string,
  today: string,
): Promise<{ run: PayrollRunRow; result: RunTurnResult | null }[]> {
  return Promise.all(
    runs.slice(0, OPEN_RUNS_SHOWN).map(async (run) => {
      try {
        const detail = await turnDetail(supabase, organisationId, run);
        return {
          run,
          result: await loadRunTurn(supabase, organisationId, detail, viewerId, today),
        };
      } catch (e) {
        console.error(`payroll.open_run_failed: ${e instanceof Error ? e.name : "unknown"}`);
        return { run, result: null };
      }
    }),
  );
}

/** What `loadRunTurn` reads of a run, without the payslips the run's own page needs. */
async function turnDetail(
  supabase: Client,
  organisationId: string,
  run: PayrollRunRow,
): Promise<RunTurnDetail> {
  const page = <T extends { id: string }>(
    read: (
      after: string | null,
      limit: number,
    ) => PromiseLike<{ data: T[] | null; error: { code: string } | null }>,
  ) => readAllPages<T>(read, (r) => r.id);
  const [anomalies, adjustments, decisions, reversals] = await Promise.all([
    page((after, limit) => {
      let q = supabase
        .from("payroll_anomalies")
        .select("id, code, acknowledged_at, acknowledged_by")
        .eq("organisation_id", organisationId)
        .eq("run_id", run.id);
      if (after !== null) q = q.gt("id", after);
      return q.order("id", { ascending: true }).limit(limit);
    }),
    page((after, limit) => {
      let q = supabase
        .from("payroll_adjustments")
        .select("id, created_by")
        .eq("organisation_id", organisationId)
        .eq("run_id", run.id);
      if (after !== null) q = q.gt("id", after);
      return q.order("id", { ascending: true }).limit(limit);
    }),
    supabase
      .from("payroll_run_decisions")
      .select("decision, reason, created_at")
      .eq("organisation_id", organisationId)
      .eq("run_id", run.id)
      .order("created_at", { ascending: false })
      .limit(1),
    supabase
      .from("payroll_runs")
      .select("id, status, created_at")
      .eq("organisation_id", organisationId)
      .eq("reverses_run_id", run.id)
      .order("created_at", { ascending: false }),
  ]);
  for (const r of [anomalies, adjustments, decisions, reversals]) {
    if (r.error) throw new Error(`Could not read the run (${r.error.code})`);
  }
  return {
    run,
    anomalies: anomalies.data.map((a) => ({
      code: a.code,
      acknowledgedAt: a.acknowledged_at,
      acknowledgedBy: a.acknowledged_by,
    })),
    adjustments: adjustments.data.map((a) => ({ createdBy: a.created_by })),
    decisions: (decisions.data ?? []).map((d) => ({
      decision: d.decision as RunTurnDetail["decisions"][number]["decision"],
      reason: d.reason,
      createdAt: d.created_at,
    })),
    reversals: (reversals.data ?? []).map((r) => ({
      id: r.id,
      status: r.status as PayrollRunRow["status"],
    })),
  };
}
