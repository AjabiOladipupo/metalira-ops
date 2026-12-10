import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { toKobo, type Kobo } from "@/lib/money";
import { PAY_READERS } from "@/lib/pay-access";
import {
  allocateLabourCost,
  monthOf,
  type LabourBasis,
  type LabourBucket,
  type LabourBucketKind,
} from "@/lib/revenue/labour";
import { loadPayPeriod } from "@/server/payroll/inputs";
import { calculateRun } from "@/server/payroll/run";
import type { Database } from "@/types/db";

/**
 * Slice 7.0: labour cost by site (docs/PHASE_7.md "What 7.0 built"). Reads
 * `labour_cost_lines` as the signed-in person (never the secret key): actual rows come shared
 * already; estimate rows carry minutes only and are priced here with the payroll engine's own
 * preview of the period (`calculateRun`: the pay rate in force, the dated rule set's employer
 * pension, NSITF and ITF), then shared with the same largest-remainder split as the SQL
 * (`allocateLabourCost`). Readers: owner, super admin, HR and Finance with Payroll shown (the
 * database refuses everyone else).
 */

type Client = SupabaseClient<Database>;

/** Who reads labour cost: the people who see pay on screen. */
export const LABOUR_COST_READERS = PAY_READERS;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = z
  .string()
  .regex(DATE, "Use a date like 2026-10-01.")
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Use a real date.");

const DAY_MS = 86_400_000;

export const labourCostInput = z
  .object({ from: day, to: day })
  .strict()
  .refine((v) => v.from <= v.to, "The start must be on or before the end.")
  .refine(
    (v) => Date.parse(`${v.to}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`) <= 366 * DAY_MS,
    "Choose a year or less.",
  );

export type LabourCostInput = z.output<typeof labourCostInput>;

const kobo = z.union([z.number(), z.string()]).transform((v) => toKobo(v));

const rowSchema = z.object({
  worker_id: z.string().uuid(),
  month: z.string().regex(DATE),
  bucket: z.enum(["site", "office", "unallocated"]),
  site_id: z.string().uuid().nullable(),
  contract_id: z.string().uuid().nullable(),
  period_start: z.string().regex(DATE),
  period_end: z.string().regex(DATE),
  approved_minutes: z.number().int().nonnegative(),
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
}

export interface LabourCostResult {
  /** The range, widened to whole months. */
  fromMonth: string;
  toMonth: string;
  lines: LabourCostLine[];
  /** Workers with approved days the engine didn't price for that period (a blocking anomaly). */
  unpriced: { workerId: string; periodStart: string }[];
}

interface OpenPeriod {
  periodEnd: string;
  workers: Map<string, LabourBucket[]>;
}

export async function loadLabourCost(
  supabase: Client,
  organisationId: string,
  input: LabourCostInput,
): Promise<LabourCostResult> {
  const { data, error } = await supabase.rpc("labour_cost_lines", {
    p_organisation_id: organisationId,
    p_from: input.from,
    p_to: input.to,
  });
  // The code only: the message can name the company.
  if (error) throw new Error(`Could not read labour cost (${error.code})`);
  const rows = z.array(rowSchema).parse(data ?? []);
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
    const period = open.get(r.period_start) ?? { periodEnd: r.period_end, workers: new Map() };
    const buckets = period.workers.get(r.worker_id) ?? [];
    buckets.push({
      month: r.month,
      bucket: r.bucket,
      siteId: r.site_id,
      contractId: r.contract_id,
      minutes: r.approved_minutes,
    });
    period.workers.set(r.worker_id, buckets);
    open.set(r.period_start, period);
  }

  const unpriced: LabourCostResult["unpriced"] = [];
  for (const [periodStart, period] of [...open.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const workerIds = [...period.workers.keys()].sort();
    const range = await loadPayPeriod(supabase, organisationId, periodStart);
    const calc = await calculateRun(
      supabase,
      organisationId,
      { runId: null, periodStart: range.start, payDate: range.payDate, ruleSetId: null },
      { workerIds },
    );
    const costs = new Map(calc.workers.map((w) => [w.workerId, w.payslip.employerCostKobo]));
    for (const workerId of workerIds) {
      const cost = costs.get(workerId);
      if (cost === undefined) {
        unpriced.push({ workerId, periodStart });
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
  return { fromMonth, toMonth, lines, unpriced };
}

/** The read's answer with kobo as digit strings (JSON has no bigint). */
export function labourCostForRead(result: LabourCostResult) {
  return {
    ...result,
    lines: result.lines.map((l) => ({ ...l, costKobo: l.costKobo.toString() })),
  };
}
