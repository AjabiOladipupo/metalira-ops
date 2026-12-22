import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { compareRuns, type RunComparison } from "@/lib/payroll/run-compare";
import type { Database } from "@/types/db";

import { payslipWorkers } from "./checks";
import { loadRun, type PayrollRunRow } from "./run-data";

/**
 * Slice 13.2: a monthly run against the last released monthly run of an earlier period, read under
 * the viewer's own RLS (owner, super admin, HR and Finance with Payroll shown, who already see
 * every payslip on the run).
 */

type Client = SupabaseClient<Database>;

export type RunComparisonResult =
  /** An off-cycle run: a monthly run isn't something to compare it with. */
  | { kind: "off_cycle" }
  /** No monthly run has been released for an earlier period. */
  | { kind: "first"; skipped: string[] }
  | {
      kind: "compared";
      previous: PayrollRunRow;
      /** Later runs (their period ends) approved but not released, so not compared with. */
      skipped: string[];
      comparison: RunComparison;
      people: Map<string, { name: string; startDate: string; endDate: string | null }>;
    }
  /** A read failed or its payslips didn't add up, so nothing is shown rather than a wrong figure. */
  | { kind: "unavailable" };

export async function loadLastReleasedRun(
  supabase: Client,
  organisationId: string,
  beforePeriod: string,
): Promise<PayrollRunRow | null> {
  const { data, error } = await supabase
    .from("payroll_runs")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("kind", "regular")
    .eq("status", "released")
    .is("discarded_at", null)
    .lt("period_start", beforePeriod)
    .order("period_start", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read earlier runs (${error.code})`);
  return data ? loadRun(supabase, organisationId, data.id) : null;
}

/** Period ends of the monthly runs approved but not released after `afterPeriod`, oldest first. */
async function loadSkippedRuns(
  supabase: Client,
  organisationId: string,
  beforePeriod: string,
  afterPeriod: string | null,
): Promise<string[]> {
  let q = supabase
    .from("payroll_runs")
    .select("period_end")
    .eq("organisation_id", organisationId)
    .eq("kind", "regular")
    .eq("status", "approved")
    .is("discarded_at", null)
    .lt("period_start", beforePeriod);
  if (afterPeriod !== null) q = q.gt("period_start", afterPeriod);
  const { data, error } = await q.order("period_start", { ascending: true }).limit(24);
  if (error) throw new Error(`Could not read earlier runs (${error.code})`);
  return data.map((r) => r.period_end);
}

/** Null for a run with nothing to compare yet: a reversal, a discarded run, one never worked out. */
export async function loadRunComparison(
  supabase: Client,
  organisationId: string,
  run: PayrollRunRow,
): Promise<RunComparisonResult | null> {
  if (run.kind === "reversal" || run.discardedAt !== null || run.status === "reversed") return null;
  if (run.kind !== "regular") return { kind: "off_cycle" };
  if (run.calculatedAt === null) return null;
  try {
    const previous = await loadLastReleasedRun(supabase, organisationId, run.periodStart);
    const skipped = await loadSkippedRuns(
      supabase,
      organisationId,
      run.periodStart,
      previous?.periodStart ?? null,
    );
    if (!previous) return { kind: "first", skipped };
    const [before, after] = await Promise.all([
      payslipWorkers(supabase, organisationId, previous.id),
      payslipWorkers(supabase, organisationId, run.id),
    ]);
    const comparison = compareRuns(
      { net: before, netTotalKobo: previous.totals.netKobo },
      { net: after, netTotalKobo: run.totals.netKobo },
    );
    const ids = [...comparison.joined, ...comparison.gone, ...comparison.changed].map(
      (x) => x.workerId,
    );
    const people = new Map<string, { name: string; startDate: string; endDate: string | null }>();
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await supabase
        .from("workers")
        .select("id, first_name, last_name, start_date, end_date")
        .eq("organisation_id", organisationId)
        .in("id", ids.slice(i, i + 200));
      if (error) throw new Error(`Could not read workers (${error.code})`);
      for (const w of data ?? []) {
        people.set(w.id, {
          name: `${w.first_name} ${w.last_name}`.trim(),
          startDate: w.start_date,
          endDate: w.end_date,
        });
      }
    }
    return { kind: "compared", previous, skipped, comparison, people };
  } catch (e) {
    console.error(`payroll.run_comparison_failed: ${e instanceof Error ? e.name : "unknown"}`);
    return { kind: "unavailable" };
  }
}
