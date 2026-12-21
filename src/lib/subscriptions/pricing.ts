/**
 * Subscription prices (slice 9.4; docs/SUBSCRIPTION_MODEL.md section 1). Pure: kobo in, kobo out
 * (rule 1). Rounding happens twice at most, half away from zero, each time once: the discount
 * (bps of the subtotal) and VAT (bps of the amount after the discount). Every other figure is an
 * exact product of whole-naira prices and whole counts.
 *
 * - Per-worker prices are banded at the margin: workers 1 to 300 at the plan rate, 301 to 1,000
 *   at band 2, above 1,000 at band 3 (the proposal's table: Workforce at 1,000 workers is
 *   ₦15,000 + 300 × ₦800 + 700 × ₦640 = ₦703,000).
 * - Monthly invoice: the company fee for the month ahead, plus the active workers of the month just
 *   ended (counted by the database, `subscription_count_active_workers`). The first invoice after
 *   the trial carries no workers (the trial was free).
 * - Annual invoice (Q7, the proposal): 10 × the monthly company fee, plus a committed worker count
 *   × the banded monthly price × 10, paid in advance for 12 months. Active workers above the
 *   commitment are billed monthly in arrears at the plan's banded rate for those extra workers;
 *   nothing is refunded for fewer.
 * - No proration: a plan or cycle change applies from the next invoice (Claude default under the
 *   owner's delegation, 12 Dec 2026).
 */

import { applyBps, formatNaira, sumKobo, type Kobo } from "@/lib/money";

import { LIRA_PACK, type PlanVersion } from "./plans";

export type InvoiceKind = "subscription" | "extra_workers" | "lira_pack";
export type LineKind = "company_fee" | "workers" | "extra_workers" | "lira_pack";

export interface InvoiceLine {
  kind: LineKind;
  description: string;
  quantity: number;
  unitKobo: Kobo;
  amountKobo: Kobo;
}

export interface WorkerBand {
  /** First and last worker of the band in this charge (1-based). */
  from: number;
  to: number;
  workers: number;
  unitKobo: Kobo;
}

/** "1,000": thousands grouped, the same on every machine. */
export function countLabel(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function assertCount(n: number, label: string): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`${label}: ${n} is not a count`);
}

/** The bands workers `after + 1` to `upTo` fall in (empty when upTo <= after). */
export function workerBands(plan: PlanVersion, after: number, upTo: number): WorkerBand[] {
  assertCount(after, "workerBands after");
  assertCount(upTo, "workerBands upTo");
  if (!plan.includesWorkers || upTo <= after) return [];
  const bands: { from: number; to: number; unitKobo: Kobo }[] = [
    { from: 1, to: plan.band2From - 1, unitKobo: plan.workerRateKobo },
    { from: plan.band2From, to: plan.band3From - 1, unitKobo: plan.workerRateBand2Kobo },
    { from: plan.band3From, to: Number.MAX_SAFE_INTEGER, unitKobo: plan.workerRateBand3Kobo },
  ];
  const out: WorkerBand[] = [];
  for (const b of bands) {
    const from = Math.max(b.from, after + 1);
    const to = Math.min(b.to, upTo);
    if (to >= from) out.push({ from, to, workers: to - from + 1, unitKobo: b.unitKobo });
  }
  return out;
}

/** What `count` active workers cost for one month on `plan`, before VAT. */
export function workerCharge(plan: PlanVersion, count: number): Kobo {
  return sumKobo(workerBands(plan, 0, count).map((b) => BigInt(b.workers) * b.unitKobo));
}

/** One month before VAT and discount: the company fee plus `count` workers. */
export function monthlyPrice(plan: PlanVersion, count: number): Kobo {
  return plan.companyFeeKobo + workerCharge(plan, count);
}

function bandLabel(b: WorkerBand): string {
  return b.from === 1 && b.to < 301
    ? ""
    : ` (workers ${countLabel(b.from)} to ${countLabel(b.to)})`;
}

function workerLines(
  kind: "workers" | "extra_workers",
  bands: readonly WorkerBand[],
  months: number,
  what: string,
): InvoiceLine[] {
  return bands.map((b) => {
    const unitKobo = b.unitKobo * BigInt(months);
    const each = months === 1 ? "a month" : `a month × ${months} months`;
    return {
      kind,
      description: `${what}${bandLabel(b)}: ${countLabel(b.workers)} × ${formatNaira(b.unitKobo)} ${each}`,
      quantity: b.workers,
      unitKobo,
      amountKobo: unitKobo * BigInt(b.workers),
    };
  });
}

/**
 * A monthly invoice: the company fee for the period ahead, and the active workers of the period
 * just ended (`workers` null when there was no paid period before, as after the trial).
 */
export function monthlyInvoiceLines(input: {
  plan: PlanVersion;
  periodLabel: string;
  workers: { count: number; periodLabel: string } | null;
}): InvoiceLine[] {
  const { plan } = input;
  const lines: InvoiceLine[] = [
    {
      kind: "company_fee",
      description: `${plan.name} plan, ${input.periodLabel}`,
      quantity: 1,
      unitKobo: plan.companyFeeKobo,
      amountKobo: plan.companyFeeKobo,
    },
  ];
  if (input.workers && input.workers.count > 0) {
    lines.push(
      ...workerLines(
        "workers",
        workerBands(plan, 0, input.workers.count),
        1,
        `Active workers, ${input.workers.periodLabel}`,
      ),
    );
  }
  return lines;
}

/** An annual invoice: 10 months of the company fee and the committed workers, for 12 months. */
export function annualInvoiceLines(input: {
  plan: PlanVersion;
  yearLabel: string;
  committedWorkers: number;
}): InvoiceLine[] {
  const { plan } = input;
  assertCount(input.committedWorkers, "annualInvoiceLines committedWorkers");
  const months = plan.annualMonths;
  const fee = plan.companyFeeKobo * BigInt(months);
  return [
    {
      kind: "company_fee",
      description: `${plan.name} plan, ${input.yearLabel} (12 months for the price of ${months})`,
      quantity: 1,
      unitKobo: fee,
      amountKobo: fee,
    },
    ...workerLines(
      "workers",
      workerBands(plan, 0, input.committedWorkers),
      months,
      "Committed workers",
    ),
  ];
}

/** Active workers above an annual commitment, one month in arrears, at their banded rate. */
export function extraWorkerLines(input: {
  plan: PlanVersion;
  committedWorkers: number;
  activeWorkers: number;
  periodLabel: string;
  /** A cancelled monthly plan's last month: no commitment, so the lines say "Active workers". */
  final?: boolean;
}): InvoiceLine[] {
  return workerLines(
    "extra_workers",
    workerBands(input.plan, input.committedWorkers, input.activeWorkers),
    1,
    input.final
      ? `Active workers, ${input.periodLabel}`
      : `Active workers above the ${countLabel(input.committedWorkers)} committed, ${input.periodLabel}`,
  );
}

export function liraPackLines(monthLabel: string): InvoiceLine[] {
  return [
    {
      kind: "lira_pack",
      description: `Lira questions: ${countLabel(LIRA_PACK.questions)} more for ${monthLabel}`,
      quantity: 1,
      unitKobo: LIRA_PACK.priceKobo,
      amountKobo: LIRA_PACK.priceKobo,
    },
  ];
}

export interface InvoiceTotals {
  subtotalKobo: Kobo;
  discountBps: number;
  discountKobo: Kobo;
  netKobo: Kobo;
  /** 0 when Metalira isn't VAT registered on the issue date. */
  vatRateBps: number;
  vatKobo: Kobo;
  totalKobo: Kobo;
}

/**
 * Totals for an invoice's lines. The discount (Q5: a per-company percentage only Metalira sets) is
 * applied to the subtotal; VAT to what is left, at the rate in force on the issue date, or 0 when
 * Metalira isn't VAT registered. The database checks the same sums (MLSU8).
 */
export function invoiceTotals(
  lines: readonly InvoiceLine[],
  opts: { discountBps: number; vatRateBps: number },
): InvoiceTotals {
  for (const n of [opts.discountBps, opts.vatRateBps]) {
    if (!Number.isInteger(n) || n < 0 || n > 10_000)
      throw new RangeError(`invoiceTotals: ${n} bps`);
  }
  for (const l of lines) {
    if (l.amountKobo !== l.unitKobo * BigInt(l.quantity) || l.amountKobo < 0n) {
      throw new RangeError("invoiceTotals: a line's amount isn't quantity × unit");
    }
  }
  const subtotalKobo = sumKobo(lines.map((l) => l.amountKobo));
  const discountKobo = applyBps(subtotalKobo, opts.discountBps);
  const netKobo = subtotalKobo - discountKobo;
  const vatKobo = applyBps(netKobo, opts.vatRateBps);
  return {
    subtotalKobo,
    discountBps: opts.discountBps,
    discountKobo,
    netKobo,
    vatRateBps: opts.vatRateBps,
    vatKobo,
    totalKobo: netKobo + vatKobo,
  };
}

/** "₦25,000 + VAT" or "₦25,000" when Metalira doesn't charge VAT. */
export function priceLabel(kobo: Kobo, vatCharged: boolean): string {
  return vatCharged
    ? `${formatNaira(kobo, { whole: true })} + VAT`
    : formatNaira(kobo, { whole: true });
}

/** The active workers of one month, banded, as invoice lines (none for 0 workers). */
export function activeWorkerLines(
  plan: PlanVersion,
  count: number,
  periodLabel: string,
): InvoiceLine[] {
  return workerLines("workers", workerBands(plan, 0, count), 1, `Active workers, ${periodLabel}`);
}
