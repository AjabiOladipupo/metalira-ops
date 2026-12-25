import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { toKobo, type Kobo } from "@/lib/money";
import { PAY_READERS } from "@/lib/pay-access";
import { applyCostSplits } from "@/lib/revenue/cost-split";
import {
  allocateLabourCost,
  monthOf,
  type LabourBasis,
  type LabourBucket,
  type LabourBucketKind,
} from "@/lib/revenue/labour";
import { loadPayPeriod } from "@/server/payroll/inputs";
import { calculateRun } from "@/server/payroll/run";
import { readAllPages } from "@/server/supabase/read-all";
import { loadCostSplits } from "./cost-split-data";
import type { Database } from "@/types/db";

/**
 * Slice 7.0: labour cost by site (docs/PHASE_7.md "What 7.0 built"). Reads
 * `labour_cost_lines` as the signed-in person (never the secret key): actual rows come shared
 * already; estimate rows carry minutes only and are priced here with the payroll engine's own
 * preview of the period (`calculateRun`: the pay rate in force, the dated rule set's employer
 * pension, NSITF and ITF), then shared with the same largest-remainder split as the SQL
 * (`allocateLabourCost`). Every row is read, page by page past the API's 1,000-row cap, or the
 * read refuses (`TooManyRowsError`), never a partial total (review H1). Readers: owner, super admin, HR and Finance with Payroll shown (the
 * database refuses everyone else).
 */

type Client = SupabaseClient<Database>;

/** Who reads labour cost: the people who see pay on screen. */
export const LABOUR_COST_READERS = PAY_READERS;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = z
  .string()
  .regex(DATE, "Use a date like 2026-10-01.")
  .refine((v) => {
    const t = Date.parse(`${v}T00:00:00Z`);
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
  }, "Use a real date.");

/** Whole months from the start's month to the end's, both included. */
export function monthsSpanned(from: string, to: string): number {
  const y = (d: string) => Number(d.slice(0, 4));
  const m = (d: string) => Number(d.slice(5, 7));
  return (y(to) - y(from)) * 12 + (m(to) - m(from)) + 1;
}

export const labourCostInput = z
  .object({ from: day, to: day })
  .strict()
  .refine((v) => v.from <= v.to, "The start must be on or before the end.")
  // The range is widened to whole months, at most 12 (review L5; the database checks it too).
  .refine((v) => monthsSpanned(v.from, v.to) <= 12, "Choose 12 months or less.");

export type LabourCostInput = z.output<typeof labourCostInput>;

const kobo = z.union([z.number(), z.string()]).transform((v) => toKobo(v));

const rowSchema = z.object({
  line_key: z.string().min(1),
  worker_id: z.string().uuid(),
  month: z.string().regex(DATE),
  bucket: z.enum(["site", "office", "unallocated"]),
  site_id: z.string().uuid().nullable(),
  contract_id: z.string().uuid().nullable(),
  period_start: z.string().regex(DATE),
  period_end: z.string().regex(DATE),
  approved_minutes: z.number().int().nonnegative(),
  // Slice 12.9: the working days of someone who doesn't clock in, as weight in an estimate (absent until
  // that migration runs).
  off_minutes: z.number().int().nonnegative().default(0),
  cost_kobo: kobo.nullable(),
  basis: z.enum(["actual", "estimate"]),
  run_id: z.string().uuid().nullable(),
  currency: z.literal("NGN"),
});

export interface LabourCostLine {
  workerId: string;
  /** First day of the month, YYYY-MM-01. */
  month: string;
  bucket: LabourBucketKind;
  /** Null for office (overhead) and unallocated buckets. */
  siteId: string | null;
  contractId: string | null;
  periodStart: string;
  periodEnd: string;
  approvedMinutes: number;
  costKobo: Kobo;
  basis: LabourBasis;
  /** The released run, for actual lines. */
  runId: string | null;
  currency: "NGN";
  /** Slice 3.11: set on a part of a cost split: "kind|id" and its basis points. */
  costTag?: string;
  splitBps?: number;
}

export interface LabourCostResult {
  /** The range, widened to whole months. */
  fromMonth: string;
  toMonth: string;
  lines: LabourCostLine[];
  /**
   * Workers with approved days but no estimate for that period: the engine refused them or raised
   * a blocking anomaly (`engine`, review L3), or the company's pay cycle changed since the days
   * were recorded (`cycle_changed`, review L2). Never a ₦0 estimate.
   */
  unpriced: {
    workerId: string;
    periodStart: string;
    /** The months in the range that hold their approved days. */
    months: string[];
    reason: "engine" | "cycle_changed";
  }[];
}

interface OpenPeriod {
  periodEnd: string;
  workers: Map<string, LabourBucket[]>;
}

export async function loadLabourCost(
  supabase: Client,
  organisationId: string,
  input: LabourCostInput,
  /** `actualOnly`: released pay only, without pricing open days (the accountant pack). */
  { actualOnly = false }: { actualOnly?: boolean } = {},
): Promise<LabourCostResult> {
  const { data, error } = await readAllPages(
    (after, limit) =>
      supabase.rpc("labour_cost_lines", {
        p_organisation_id: organisationId,
        p_from: input.from,
        p_to: input.to,
        p_limit: limit,
        ...(after === null ? {} : { p_after: after }),
      }),
    (row) => row.line_key,
  );
  // The code only: the message can name the company.
  if (error) throw new Error(`Could not read labour cost (${error.code})`);
  const rows = z.array(rowSchema).parse(data);
  const fromMonth = monthOf(input.from);
  const toMonth = monthOf(input.to);

  const lines: LabourCostLine[] = [];
  const open = new Map<string, OpenPeriod>();
  for (const r of rows) {
    if (r.basis === "actual") {
      if (r.cost_kobo === null) throw new Error("An actual labour cost line has no cost");
      lines.push({
        workerId: r.worker_id,
        month: r.month,
        bucket: r.bucket,
        siteId: r.site_id,
        contractId: r.contract_id,
        periodStart: r.period_start,
        periodEnd: r.period_end,
        approvedMinutes: r.approved_minutes,
        costKobo: r.cost_kobo,
        basis: "actual",
        runId: r.run_id,
        currency: "NGN",
      });
      continue;
    }
    if (actualOnly) continue;
    const period = open.get(r.period_start) ?? { periodEnd: r.period_end, workers: new Map() };
    const buckets = period.workers.get(r.worker_id) ?? [];
    buckets.push({
      month: r.month,
      bucket: r.bucket,
      siteId: r.site_id,
      contractId: r.contract_id,
      minutes: r.approved_minutes,
      offMinutes: r.off_minutes,
    });
    period.workers.set(r.worker_id, buckets);
    open.set(r.period_start, period);
  }

  const unpriced: LabourCostResult["unpriced"] = [];
  const monthsOf = (buckets: readonly LabourBucket[]) =>
    [...new Set(buckets.map((b) => b.month))].filter((m) => m >= fromMonth && m <= toMonth).sort();
  for (const [periodStart, period] of [...open.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const workerIds = [...period.workers.keys()].sort();
    const range = await loadPayPeriod(supabase, organisationId, periodStart);
    if (range.start !== periodStart || range.end !== period.periodEnd) {
      for (const workerId of workerIds)
        unpriced.push({
          workerId,
          periodStart,
          months: monthsOf(period.workers.get(workerId) ?? []),
          reason: "cycle_changed",
        });
      continue;
    }
    const calc = await calculateRun(
      supabase,
      organisationId,
      { runId: null, periodStart: range.start, payDate: range.payDate, ruleSetId: null },
      { workerIds },
    );
    const blocked = new Set(
      calc.anomalies
        .filter((a) => a.severity === "blocking" && a.workerId !== null)
        .map((a) => a.workerId),
    );
    const costs = new Map(calc.workers.map((w) => [w.workerId, w.payslip.employerCostKobo]));
    for (const workerId of workerIds) {
      const cost = costs.get(workerId);
      if (cost === undefined || blocked.has(workerId) || calc.failed.includes(workerId)) {
        unpriced.push({
          workerId,
          periodStart,
          months: monthsOf(period.workers.get(workerId) ?? []),
          reason: "engine",
        });
        continue;
      }
      const shares = allocateLabourCost(
        cost,
        period.workers.get(workerId) ?? [],
        monthOf(period.periodEnd),
      );
      for (const s of shares) {
        if (s.month < fromMonth || s.month > toMonth) continue;
        lines.push({
          workerId,
          month: s.month,
          bucket: s.bucket,
          siteId: s.siteId,
          contractId: s.contractId,
          periodStart,
          periodEnd: period.periodEnd,
          approvedMinutes: s.minutes,
          costKobo: s.costKobo,
          basis: "estimate",
          runId: null,
          currency: "NGN",
        });
      }
    }
  }
  // Slice 3.11: months under a cost split are shared across its cost tags. Reports only.
  const split = lines.length > 0 ? await loadCostSplits(supabase, organisationId) : [];
  return { fromMonth, toMonth, lines: applyCostSplits(lines, split), unpriced };
}

/** The read's answer with kobo as digit strings (JSON has no bigint). */
export function labourCostForRead(result: LabourCostResult) {
  return {
    ...result,
    lines: result.lines.map((l) => ({ ...l, costKobo: l.costKobo.toString() })),
  };
}
