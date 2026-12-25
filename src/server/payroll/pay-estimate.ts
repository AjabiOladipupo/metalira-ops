import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { formatNaira } from "@/lib/money";
import { estimatePay, type PayEstimate } from "@/lib/payroll/pay-estimate";
import { workRuleVersions } from "./work-rules";
import type { Database } from "@/types/db";

/**
 * The signed-in worker's pay estimate, "Pay so far this cycle" (slice PE.1, owner 4 Dec 2026).
 *
 * One read with the worker's own client (`public.my_pay_estimate_inputs`, migration
 * 20261206010000): the database finds the caller's own worker record from the session and gives
 * back the payroll run's own inputs for that worker alone; `estimatePay` runs the payroll engine
 * on them. Never the secret key, never another worker's records, nothing written (a pure read, so
 * no audit row). Errors carry the database code only; nothing here logs pay.
 */

type Client = SupabaseClient<Database>;

/** The per-person limit was reached (MLPE1: 10 a minute, 60 an hour; security re-review L-6). */
export class PayEstimateLimitError extends Error {
  constructor() {
    super("Too many pay estimates");
    this.name = "PayEstimateLimitError";
  }
}

export async function loadMyPayEstimate(
  supabase: Client,
  organisationId: string,
): Promise<PayEstimate> {
  const { data, error } = await supabase.rpc("my_pay_estimate_inputs", {
    p_organisation_id: organisationId,
  });
  if (error?.code === "MLPE1") throw new PayEstimateLimitError();
  if (error) throw new Error(`Could not work out your pay estimate (${error.code})`);
  return estimatePay(data, await workRuleVersions(supabase, organisationId));
}

/**
 * The estimate as plain JSON for the `me.pay_estimate` read (stage W's worker Lira, later): kobo
 * as strings of digits beside the formatted naira, so a model explains the engine's figures and
 * never works one out.
 */
export function payEstimateForRead(estimate: PayEstimate): Record<string, unknown> {
  const period = {
    start: estimate.period.start,
    end: estimate.period.end,
    payDate: estimate.period.payDate,
  };
  if (estimate.kind !== "estimate") {
    return { kind: estimate.kind, period };
  }
  const money = (k: bigint) => ({ kobo: k.toString(), naira: formatNaira(k) });
  return {
    kind: "estimate",
    label: "Estimate. Your payslip is final.",
    period,
    payType: estimate.payType,
    approvedDays: estimate.approvedDays,
    overtimeMinutes: estimate.overtimeMinutes,
    gross: money(estimate.grossKobo),
    incomeTax: money(estimate.payeKobo),
    pension: money(estimate.pensionKobo),
    nhf: money(estimate.nhfKobo),
    otherDeductions: money(estimate.otherDeductionsKobo),
    takeHome: money(estimate.netKobo),
    earned: estimate.earned.map((l) => ({ label: l.label, ...money(l.amountKobo) })),
    waitingForApproval: {
      days: estimate.pending.days,
      wouldAddGross: money(estimate.pending.grossKobo),
      wouldAddTakeHome: money(estimate.pending.netKobo),
      earlierCycleDaysPaidAsArrears: estimate.pending.arrearsDays,
    },
  };
}
