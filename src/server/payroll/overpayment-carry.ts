import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { toKobo, type Kobo } from "@/lib/money";
import {
  correctionCarried,
  type CorrectionLot,
  type LotSlip,
} from "@/lib/payroll/overpayment-window";
import { isOffCycleReason, offCyclePaysFullPeriod } from "@/lib/payroll/run-format";
import type { Database } from "@/types/db";

/**
 * The carried overpayment parts of each worker (slice LW.1; Labour Act s.5(5), the employment
 * lawyer's answer 4 of 4 Dec 2026), read under RLS as the member working out the run: their posted
 * payslips in the carry order, each with what it settled, what it wrote off as outside the window
 * (its `carry_window_passed` trace step) and the part of each correction it couldn't take. The
 * pure replay is src/lib/payroll/overpayment-window.ts. Only workers who bring a carried balance
 * into the run are read.
 */

type Client = SupabaseClient<Database>;

const PAGE = 1000;
const CHUNK = 200;
const POSTED = ["approved", "released"];

interface RunRow {
  id: string;
  kind: string;
  off_cycle_reason: string | null;
  period_start: string;
  pay_date: string;
  approved_at: string | null;
}

interface SlipRow {
  id: string;
  worker_id: string;
  run_id: string;
  carried_forward_kobo: string;
  trace: unknown;
}

/** The write-off a stored trace records (0 when none). */
export function writtenOffIn(trace: unknown): Kobo {
  if (typeof trace !== "object" || trace === null) return 0n;
  const steps = (trace as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return 0n;
  let out = 0n;
  for (const s of steps) {
    if (typeof s !== "object" || s === null) continue;
    const step = s as { step?: unknown; value_kobo?: unknown };
    if (step.step !== "carry_window_passed") continue;
    if (typeof step.value_kobo === "string" && /^\d{1,16}$/.test(step.value_kobo)) {
      out += BigInt(step.value_kobo);
    }
  }
  return out;
}

async function paged<T>(
  fetch: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: unknown; error: { code: string } | null }>,
  what: string,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await fetch(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read ${what} (${error.code})`);
    const page = (data ?? []) as T[];
    out.push(...page);
    if (page.length < PAGE) break;
  }
  return out;
}

/**
 * Per worker, the posted payslips that carry (regular, final-pay and missed-worker runs, never a
 * correction, one-off or reversal run), of periods up to `periodStart`, never the run `runId`.
 */
export async function loadCarryLotSlips(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
  periodStart: string,
  runId: string | null,
): Promise<Map<string, LotSlip[]>> {
  const out = new Map<string, LotSlip[]>();
  if (workerIds.length === 0) return out;

  const runs = (
    await paged<RunRow>(
      (from, to) =>
        supabase
          .from("payroll_runs")
          .select("id, kind, off_cycle_reason, period_start, pay_date, approved_at")
          .eq("organisation_id", organisationId)
          .in("status", POSTED)
          .neq("kind", "reversal")
          .lte("period_start", periodStart)
          .order("id")
          .range(from, to),
      "posted runs",
    )
  ).filter(
    (r) =>
      r.id !== runId &&
      (r.kind === "regular" ||
        (r.kind === "off_cycle" &&
          isOffCycleReason(r.off_cycle_reason) &&
          offCyclePaysFullPeriod(r.off_cycle_reason))),
  );
  if (runs.length === 0) return out;
  const runById = new Map(runs.map((r) => [r.id, r] as const));
  const runIds = [...runById.keys()];

  const slips: SlipRow[] = [];
  for (let i = 0; i < workerIds.length; i += CHUNK) {
    const chunk = workerIds.slice(i, i + CHUNK);
    for (let j = 0; j < runIds.length; j += CHUNK) {
      const runChunk = runIds.slice(j, j + CHUNK);
      slips.push(
        ...(await paged<SlipRow>(
          (from, to) =>
            supabase
              .from("payslips")
              .select("id, worker_id, run_id, carried_forward_kobo::text, trace")
              .eq("organisation_id", organisationId)
              .in("worker_id", chunk)
              .in("run_id", runChunk)
              .order("id")
              .range(from, to),
          "posted payslips",
        )),
      );
    }
  }
  if (slips.length === 0) return out;
  const slipIds = slips.map((s) => s.id);

  // What each payslip settled from the balance it brought in.
  const settled = new Map<string, Kobo>();
  // Every line amount by payslip and position (for the corrections' lines).
  const lineAt = new Map<string, Kobo>();
  for (let i = 0; i < slipIds.length; i += CHUNK) {
    const lines = await paged<{
      payslip_id: string;
      position: number;
      code: string;
      amount_kobo: string;
    }>(
      (from, to) =>
        supabase
          .from("payslip_lines")
          .select("id, payslip_id, position, code, amount_kobo::text")
          .eq("organisation_id", organisationId)
          .in("payslip_id", slipIds.slice(i, i + CHUNK))
          .in("code", ["carried_deduction", "clawback", "deduction"])
          .order("id")
          .range(from, to),
      "payslip lines",
    );
    for (const l of lines) {
      const k = toKobo(l.amount_kobo);
      if (l.code === "carried_deduction") {
        settled.set(l.payslip_id, (settled.get(l.payslip_id) ?? 0n) + k);
      } else {
        lineAt.set(`${l.payslip_id}:${l.position}`, k);
      }
    }
  }

  // The adjustments each payslip paid, and which of them correct a released payslip.
  const sources: { payslip_id: string; source_id: string; line_positions: number[] | null }[] = [];
  for (let i = 0; i < slipIds.length; i += CHUNK) {
    sources.push(
      ...(await paged<(typeof sources)[number]>(
        (from, to) =>
          supabase
            .from("payslip_sources")
            .select("id, payslip_id, source_id, line_positions")
            .eq("organisation_id", organisationId)
            .eq("source_kind", "adjustment")
            .in("payslip_id", slipIds.slice(i, i + CHUNK))
            .order("id")
            .range(from, to),
        "payslip sources",
      )),
    );
  }
  const adjustmentIds = [...new Set(sources.map((s) => s.source_id))];
  const corrections = new Map<string, { amountKobo: Kobo; corrects: string }>();
  for (let i = 0; i < adjustmentIds.length; i += CHUNK) {
    const rows = await paged<{ id: string; amount_kobo: string; corrects_payslip_id: string }>(
      (from, to) =>
        supabase
          .from("payroll_adjustments")
          .select("id, amount_kobo::text, corrects_payslip_id")
          .eq("organisation_id", organisationId)
          .eq("kind", "deduction")
          .not("corrects_payslip_id", "is", null)
          .in("id", adjustmentIds.slice(i, i + CHUNK))
          .order("id")
          .range(from, to),
      "corrections",
    );
    for (const a of rows) {
      corrections.set(a.id, { amountKobo: toKobo(a.amount_kobo), corrects: a.corrects_payslip_id });
    }
  }

  // The overpaid payslips' pay dates.
  const overpaid = [...new Set([...corrections.values()].map((c) => c.corrects))];
  const overpaidOn = new Map<string, string>();
  for (let i = 0; i < overpaid.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("payslips")
      .select("id, payroll_runs!payslips_run_fkey ( pay_date )")
      .eq("organisation_id", organisationId)
      .in("id", overpaid.slice(i, i + CHUNK));
    if (error) throw new Error(`Could not read overpaid payslips (${error.code})`);
    for (const p of (data ?? []) as unknown as {
      id: string;
      payroll_runs: { pay_date: string } | null;
    }[]) {
      if (p.payroll_runs) overpaidOn.set(p.id, p.payroll_runs.pay_date);
    }
  }

  const lotsOf = new Map<string, CorrectionLot[]>();
  for (const src of sources) {
    const c = corrections.get(src.source_id);
    const on = c ? overpaidOn.get(c.corrects) : undefined;
    if (!c || !on) continue;
    const amounts = (src.line_positions ?? []).map(
      (p) => lineAt.get(`${src.payslip_id}:${p}`) ?? 0n,
    );
    const kobo = correctionCarried(c.amountKobo, amounts);
    if (kobo <= 0n) continue;
    lotsOf.set(src.payslip_id, [...(lotsOf.get(src.payslip_id) ?? []), { overpaidOn: on, kobo }]);
  }

  const ordered = [...slips].sort((a, b) => {
    const ra = runById.get(a.run_id)!;
    const rb = runById.get(b.run_id)!;
    return (
      ra.period_start.localeCompare(rb.period_start) ||
      (ra.approved_at ?? "").localeCompare(rb.approved_at ?? "") ||
      ra.id.localeCompare(rb.id)
    );
  });
  for (const s of ordered) {
    const list = out.get(s.worker_id) ?? [];
    list.push({
      settledKobo: settled.get(s.id) ?? 0n,
      writtenOffKobo: writtenOffIn(s.trace),
      carriedForwardKobo: toKobo(s.carried_forward_kobo),
      corrections: lotsOf.get(s.id) ?? [],
    });
    out.set(s.worker_id, list);
  }
  return out;
}
