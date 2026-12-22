import "server-only";

import { MATCH_LEVEL_LABEL, type MatchLevel } from "@/lib/billing/matching";
import { reminderSteps, type ReminderPolicy } from "@/lib/billing/reminders";
import { addDays, formatDate } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";
import { formatNaira, type Kobo } from "@/lib/money";
import type { RunTotals } from "@/lib/payroll/run";
import { runTitle } from "@/lib/payroll/run-format";
import type { ComputedDraft } from "@/lib/billing/drafts";
import { balanceChanges, type AllocationInput } from "@/server/business/collections/payments";
import type { InvoiceBalance } from "@/server/business/collections/payments-data";
import { vatLabel } from "@/server/business/invoicing/invoices";
import { MutationError } from "@/server/identity/mutate";

import type { CapabilityPreview } from "./types";

/**
 * What Lira's Finance cards show (role parity Finance; docs/LIRA.md "What role parity Finance
 * built"). Pure: each takes the plan its loader read as the person (finance-card-data.ts) and
 * says, numbers first, what Confirm will write. Money is kobo throughout and formatted only here
 * with `formatNaira()`. No account numbers: a bank account is its bank and last 4 digits, as the
 * invoice page shows it; statement narrations are never shown or returned.
 */

const money = (k: Kobo) => formatNaira(k);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** A name as the owner of what follows: "Greenfield Foods'", "Bisi Ade's". */
const owns = (name: string) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);

/** More invoice lines than a card shows one by one: post it on the screen. */
// 15 lines plus up to 14 fixed rows stays inside the card's 30 rows.
export const MAX_POST_LINES = 15;

// ---------------------------------------------------------------------------------------------
// Posting an invoice
// ---------------------------------------------------------------------------------------------

export interface PostFacts {
  clientName: string;
  number: string;
  issueDate: string;
  today: string;
  periodFrom: string;
  periodTo: string;
  draft: Pick<
    ComputedDraft,
    "lines" | "totals" | "dueDate" | "termsDays" | "vatTreatment" | "vatRateBps" | "heldOut"
  >;
  /** The account the invoice will print, masked; null when the person's role can't see it. */
  bank: { name: string; last4: string } | null;
  bankKnown: boolean;
  /**
   * The automatic payment reminders that will email the client about this invoice once it is
   * posted (slice 6.8): the company's schedule, unless the company has them off or the client is
   * paused (review M2).
   */
  reminders: PostReminders;
}

export type PostReminders =
  { state: "on"; policy: ReminderPolicy } | { state: "paused" } | { state: "off" };

/**
 * The card's "Payment reminders" row ("On: first reminder around 31 Dec 2026", "Paused for this
 * client", "Off for your company") and the summary's sentence saying the same.
 */
export function postReminders(
  r: PostReminders,
  invoice: { dueDate: string; termsDays: number },
  today: string,
): { row: string; sentence: string } {
  if (r.state === "paused") {
    return {
      row: "Paused for this client",
      sentence: "Payment reminders are paused for this client.",
    };
  }
  if (r.state === "off" || !r.policy.enabled) {
    return { row: "Off for your company", sentence: "Your company's payment reminders are off." };
  }
  const first = reminderSteps(invoice, r.policy, addDays(invoice.dueDate, 400))[0];
  if (first === undefined || first <= today) {
    return {
      row: "On: first reminder with the next daily run",
      sentence: "Your company's payment reminders will email the client from the next daily run.",
    };
  }
  return {
    row: `On: first reminder around ${formatDate(first)}`,
    sentence: `Your company's payment reminders will email the client, the first around ${formatDate(first)}.`,
  };
}

export function describePost(f: PostFacts): CapabilityPreview {
  const d = f.draft;
  if (!f.bankKnown) {
    throw new MutationError(
      "invalid",
      "There's no company bank account in force for this issue date, so it can't be posted. An owner sets it in Settings > Bank account.",
    );
  }
  if (d.lines.length > MAX_POST_LINES) {
    throw new MutationError(
      "invalid",
      `That draft has ${d.lines.length} lines, more than a card shows. Post it on the invoice's page.`,
    );
  }
  const when = f.issueDate === f.today ? "today" : `on ${formatDate(f.issueDate)}`;
  const due = d.termsDays === 0 ? "on receipt" : formatDate(d.dueDate);
  const t = d.totals;
  const held = d.heldOut.reduce((s, g) => s + g.workUnitIds.length, 0);
  const rows: CapabilityPreview["changes"] = [
    { label: "Client", after: f.clientName },
    { label: "Period", after: `${formatDate(f.periodFrom)} to ${formatDate(f.periodTo)}` },
    { label: "Invoice", before: "Draft, no number yet", after: `${f.number}, posted` },
    { label: "Issue date", after: formatDate(f.issueDate) },
    ...d.lines.map((l) => ({ label: l.description, after: money(l.amountKobo) })),
    { label: "Subtotal", after: money(t.subtotalKobo) },
    { label: vatLabel(d), after: money(t.vatKobo) },
    { label: "Total", after: money(t.totalKobo) },
  ];
  if (t.expectedWhtKobo > 0n) {
    rows.push({ label: "WHT the client may deduct", after: money(t.expectedWhtKobo) });
  }
  if (t.expectedVatWithheldKobo > 0n) {
    rows.push({ label: "VAT the client may withhold", after: money(t.expectedVatWithheldKobo) });
  }
  rows.push({ label: "Due", after: d.termsDays === 0 ? "On receipt" : formatDate(d.dueDate) });
  rows.push({
    label: "Pay into",
    after: f.bank ? `${f.bank.name} account ending ${f.bank.last4}` : "The account in force",
  });
  if (held > 0) rows.push({ label: "Work held out", after: plural(held, "unit", "units") });
  rows.push({
    label: "Sent to the client",
    after: "Not sent now. Send it from the invoice yourself",
  });
  const reminders = postReminders(f.reminders, d, f.today);
  rows.push({ label: "Payment reminders", after: reminders.row });
  return {
    summary: `Posts ${f.number} to ${f.clientName} ${when}: ${money(t.totalKobo)}, due ${due}. Once posted it never changes: corrections are credit notes. Not sent now. ${reminders.sentence}`,
    changes: rows,
  };
}

// ---------------------------------------------------------------------------------------------
// Recording a statement credit as a payment (the engine's suggestion)
// ---------------------------------------------------------------------------------------------

export interface ConfirmFacts {
  clientName: string;
  credit: { valueDate: string; amountKobo: Kobo };
  level: MatchLevel;
  allocations: readonly AllocationInput[];
  creditKeptKobo: Kobo;
  balances: ReadonlyMap<string, InvoiceBalance>;
  today: string;
}

export function describeConfirm(f: ConfirmFacts): CapabilityPreview {
  const allocated = f.allocations.reduce((s, a) => s + a.amountKobo, 0n);
  if (allocated + f.creditKeptKobo !== f.credit.amountKobo) {
    throw new MutationError(
      "invalid",
      `The suggestion adds up to ${money(allocated + f.creditKeptKobo)}; the credit is ${money(f.credit.amountKobo)}. Decide it on Collections.`,
    );
  }
  const rows = balanceChanges(f.allocations, f.balances, f.today, 1n);
  const wht = f.allocations.reduce((s, a) => s + a.whtKobo, 0n);
  const vat = f.allocations.reduce((s, a) => s + a.vatWithheldKobo, 0n);
  const numbers = rows.map((r) => r.label);
  return {
    summary: `Records the ${money(f.credit.amountKobo)} credit of ${formatDate(f.credit.valueDate)} as ${owns(f.clientName)} payment of ${numbers.join(", ")}${wht > 0n ? `, with ${money(wht)} WHT recorded` : ""}${vat > 0n ? `, ${money(vat)} VAT withheld` : ""}${f.creditKeptKobo > 0n ? `, ${money(f.creditKeptKobo)} kept as credit` : ""}.`,
    changes: [
      { label: "Client", after: f.clientName },
      {
        label: "Bank credit",
        after: `${money(f.credit.amountKobo)} on ${formatDate(f.credit.valueDate)}`,
      },
      { label: "Matched by", after: `${MATCH_LEVEL_LABEL[f.level]} (Collections' suggestion)` },
      ...rows,
      ...(f.creditKeptKobo > 0n
        ? [{ label: "Client credit", after: `${money(f.creditKeptKobo)} kept` }]
        : []),
      {
        label: "Receipt",
        after:
          "Numbered and made as a PDF. Not emailed, now or later: your company's receipt emails are off",
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Allocating money a payment has left
// ---------------------------------------------------------------------------------------------

export interface AllocateFacts {
  clientName: string;
  payment: { valueDate: string; amountKobo: Kobo; unallocatedKobo: Kobo };
  allocation: AllocationInput;
  balances: ReadonlyMap<string, InvoiceBalance>;
  today: string;
}

export function describeAllocate(f: AllocateFacts): CapabilityPreview {
  const a = f.allocation;
  if (a.amountKobo <= 0n) throw new MutationError("invalid", "Allocate an amount above ₦0.");
  if (a.amountKobo > f.payment.unallocatedKobo) {
    throw new MutationError(
      "invalid",
      `The payment has ${money(f.payment.unallocatedKobo)} left to allocate.`,
    );
  }
  const rows = balanceChanges([a], f.balances, f.today, 1n);
  const left = f.payment.unallocatedKobo - a.amountKobo;
  return {
    summary: `Allocates ${money(a.amountKobo)} of ${owns(f.clientName)} ${money(f.payment.amountKobo)} payment of ${formatDate(f.payment.valueDate)} to ${rows[0]!.label}; ${money(left)} stays to allocate.`,
    changes: [
      { label: "Client", after: f.clientName },
      {
        label: "Payment left to allocate",
        before: money(f.payment.unallocatedKobo),
        after: money(left),
      },
      ...rows,
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Payroll: adjustments, recalculation, payslips
// ---------------------------------------------------------------------------------------------

export interface RunRef {
  kind: string;
  periodStart: string;
  periodEnd: string;
  offCycleReason: Parameters<typeof runTitle>[0]["offCycleReason"];
}

const runLabel = (run: RunRef) =>
  `${runTitle(run)}, ${formatLeaveRange(run.periodStart, run.periodEnd)}`;

export interface AdjustmentFacts {
  run: RunRef;
  worker: { name: string; staffId: string | null };
  kind: "earning" | "deduction";
  label: string;
  amountKobo: Kobo;
  instalments: number;
  pensionable: boolean;
  regular: boolean;
  reason: string;
  /** The worker's net pay without and with the item (null: can't be worked out). */
  netBefore: Kobo | null;
  netAfter: Kobo | null;
}

const netText = (k: Kobo | null) => (k === null ? "Can't be worked out" : money(k));

export function describeAdjustment(f: AdjustmentFacts): CapabilityPreview {
  if (f.netAfter === null) {
    throw new MutationError(
      "invalid",
      `${owns(f.worker.name)} pay can't be worked out with that item. Add it on the run's Earnings step.`,
    );
  }
  const who = f.worker.staffId ? `${f.worker.name} (${f.worker.staffId})` : f.worker.name;
  const what = f.kind === "earning" ? "an earning" : "a deduction";
  return {
    summary: `Adds ${what} of ${money(f.amountKobo)} (${f.label}) to ${owns(f.worker.name)} pay in the ${runLabel(f.run)} draft: net pay ${netText(f.netBefore)} becomes ${netText(f.netAfter)}. The run is worked out again.`,
    changes: [
      { label: "Run", after: `${runLabel(f.run)} (draft)` },
      { label: "Worker", after: who },
      {
        label: f.kind === "earning" ? "Earning" : "Deduction",
        after: `${f.label}: ${money(f.amountKobo)}${f.instalments > 1 ? `, 1 of ${f.instalments} instalments` : ""}`,
      },
      ...(f.kind === "earning"
        ? [
            { label: "Pensionable", after: f.pensionable ? "Yes" : "No" },
            ...(f.regular ? [{ label: "Recurring allowance", after: "Yes" }] : []),
          ]
        : []),
      { label: "Reason", after: f.reason },
      {
        label: "Net pay",
        ...(f.netBefore !== null ? { before: money(f.netBefore) } : {}),
        after: netText(f.netAfter),
      },
    ],
  };
}

export interface RemoveAdjustmentFacts {
  run: RunRef;
  worker: { name: string; staffId: string | null };
  kind: "earning" | "deduction";
  label: string;
  amountKobo: Kobo;
  reason: string;
  netBefore: Kobo | null;
  netAfter: Kobo | null;
}

export function describeRemoveAdjustment(f: RemoveAdjustmentFacts): CapabilityPreview {
  const who = f.worker.staffId ? `${f.worker.name} (${f.worker.staffId})` : f.worker.name;
  return {
    summary: `Removes ${f.label} (${f.kind === "earning" ? "an earning" : "a deduction"} of ${money(f.amountKobo)}) from ${owns(f.worker.name)} pay in the ${runLabel(f.run)} draft: net pay ${netText(f.netBefore)} becomes ${netText(f.netAfter)}. The run is worked out again.`,
    changes: [
      { label: "Run", after: `${runLabel(f.run)} (draft)` },
      { label: "Worker", after: who },
      {
        label: f.kind === "earning" ? "Earning" : "Deduction",
        before: `${f.label}: ${money(f.amountKobo)}`,
        after: "Removed",
      },
      { label: "Reason", after: f.reason },
      {
        label: "Net pay",
        ...(f.netBefore !== null ? { before: money(f.netBefore) } : {}),
        after: netText(f.netAfter),
      },
    ],
  };
}

export interface RecalcFacts {
  run: RunRef;
  /** The saved totals, or null when the run was never worked out. */
  before: RunTotals | null;
  after: RunTotals;
  inputsChanged: boolean;
  anomalies: number;
  blocking: number;
}

export function describeRecalc(f: RecalcFacts): CapabilityPreview {
  const row = (label: string, pick: (t: RunTotals) => Kobo) => ({
    label,
    ...(f.before ? { before: money(pick(f.before)) } : {}),
    after: money(pick(f.after)),
  });
  return {
    summary: `Works out the ${runLabel(f.run)} draft again. ${f.inputsChanged ? "The inputs changed since the last calculation" : "Nothing in the inputs changed since the last calculation"}: net pay ${f.before ? `${money(f.before.netKobo)} becomes ` : ""}${money(f.after.netKobo)} for ${plural(f.after.workerCount, "worker", "workers")}; ${f.blocking} to fix and ${f.anomalies - f.blocking} to check.`,
    changes: [
      { label: "Run", after: `${runLabel(f.run)} (draft)` },
      {
        label: "Workers",
        ...(f.before ? { before: String(f.before.workerCount) } : {}),
        after: String(f.after.workerCount),
      },
      row("Gross pay", (t) => t.grossKobo),
      row("PAYE", (t) => t.payeKobo),
      row("Employee pension", (t) => t.pensionEmployeeKobo),
      row("Net pay", (t) => t.netKobo),
      row("Employer cost", (t) => t.employerCostKobo),
      { label: "Problems", after: `${f.blocking} to fix, ${f.anomalies - f.blocking} to check` },
    ],
  };
}

export interface PublishFacts {
  run: RunRef & { status: string; payDate: string };
  payslips: number;
  /** Payslips whose PDF is made already. */
  made: number;
}

export function describePublish(f: PublishFacts): CapabilityPreview {
  if (f.run.status !== "released") {
    throw new MutationError("invalid", "Payslips are published once the run is released.");
  }
  const missing = Math.max(0, f.payslips - f.made);
  return {
    summary: `Finishes publishing the ${runLabel(f.run)} payslips: ${plural(missing, "PDF", "PDFs")} still to make of ${f.payslips}, and a notice to each worker not told yet. Nothing is made or sent twice.`,
    changes: [
      { label: "Run", after: `${runLabel(f.run)}, released, paid ${formatDate(f.run.payDate)}` },
      {
        label: "Payslip PDFs",
        before: `${f.made} of ${f.payslips}`,
        after: `${f.payslips} of ${f.payslips}`,
      },
      {
        label: "Workers told",
        after: "Each worker not told yet: in the app, and by email as on the screen",
      },
    ],
  };
}
