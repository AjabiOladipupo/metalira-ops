import "server-only";

import { createHash } from "node:crypto";

import { DEFAULT_REMINDER_POLICY, type ReminderPolicy } from "@/lib/billing/reminders";
import { toKobo, type Kobo } from "@/lib/money";
import type { RunTotals } from "@/lib/payroll/run";
import { organisationToday } from "@/server/business/contracts-data";
import { loadReminderPauses } from "@/server/business/collections/ageing-data";
import type { AllocationInput } from "@/server/business/collections/payments";
import {
  loadClientRows,
  loadInvoiceBalances,
  loadLatestProposals,
  loadPayments,
  loadWaitingCredits,
  type InvoiceBalance,
  type PaymentView,
  type StoredProposal,
} from "@/server/business/collections/payments-data";
import {
  pauseRemindersPreview,
  resumeRemindersPreview,
} from "@/server/business/collections/reminders";
import { planPost, type PostPlan } from "@/server/business/invoicing/invoices";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { calculateRun, type RunCalculation } from "@/server/payroll/run";
import { loadRun, type PayrollRunRow } from "@/server/payroll/run-data";
import { draftRun, targetOf } from "@/server/payroll/runs";

import {
  describeAdjustment,
  describeAllocate,
  describeConfirm,
  describePost,
  describePublish,
  describeRecalc,
  describeRemoveAdjustment,
  type PostReminders,
  type RunRef,
} from "./finance-card-previews";
import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * What Lira's Finance cards read (role parity Finance; docs/LIRA.md "What role parity Finance
 * built"), always with the person's own client under RLS, never the secret key. Each `plan…`
 * reads what the card shows and what it depends on, once: the card's preview and its pin come
 * from the same plan, and Confirm plans again as the person and writes only if the pin matches.
 * Statement narrations, account numbers and payers' details are never returned.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(value ?? null, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)),
      "utf8",
    )
    .digest("hex");

const READ_FAILED = "That couldn't be read just now. Try again in a minute.";

function failed(cause: { code?: string } | null): never {
  throw new MutationError("failed", READ_FAILED, {}, { cause });
}

/** A planned card: what it shows, what it pins, and what the write needs. */
export interface CardPlanOf<T> {
  preview: CapabilityPreview;
  pin: string;
  facts: T;
}

// ---------------------------------------------------------------------------------------------
// Finding things by what the person said
// ---------------------------------------------------------------------------------------------

/** Every client of the company (id and name), as the person reads them. */
export function loadClientList(ctx: ReadCtx): Promise<{ id: string; name: string }[]> {
  return loadClientRows(ctx.supabase, ctx.organisationId);
}

export interface DraftRef {
  id: string;
  periodFrom: string;
  periodTo: string;
  inputsSha256: string;
}

/** A client's draft invoices (no number yet). */
export async function loadClientDrafts(ctx: ReadCtx, clientId: string): Promise<DraftRef[]> {
  const { data, error } = await ctx.supabase
    .from("invoices")
    .select("id, period_from, period_to, inputs_sha256")
    .eq("organisation_id", ctx.organisationId)
    .eq("client_id", clientId)
    .eq("lifecycle", "draft")
    .order("period_to", { ascending: true })
    .limit(50);
  if (error) failed(error);
  return (data ?? []).map((r) => ({
    id: r.id,
    periodFrom: r.period_from,
    periodTo: r.period_to,
    inputsSha256: r.inputs_sha256,
  }));
}

/** Posted invoices by their printed numbers (as the database writes them). */
export async function loadPostedByNumber(
  ctx: ReadCtx,
  numbers: readonly string[],
): Promise<{ id: string; number: string; clientId: string }[]> {
  if (numbers.length === 0) return [];
  const { data, error } = await ctx.supabase
    .from("invoices")
    .select("id, number, client_id, lifecycle")
    .eq("organisation_id", ctx.organisationId)
    .eq("lifecycle", "posted")
    .in("number", [...numbers]);
  if (error) failed(error);
  return (data ?? [])
    .filter((r) => r.lifecycle === "posted" && typeof r.number === "string")
    .map((r) => ({ id: r.id, number: r.number as string, clientId: r.client_id }));
}

/** Statement credits waiting for a decision: dates and amounts only, never the narration. */
export async function loadWaitingCreditRefs(
  ctx: ReadCtx,
): Promise<{ id: string; valueDate: string; amountKobo: Kobo }[]> {
  const lines = await loadWaitingCredits(ctx.supabase, ctx.organisationId);
  return lines
    .filter((l) => l.status === "new")
    .map((l) => ({ id: l.id, valueDate: l.valueDate, amountKobo: l.amountKobo }));
}

export function loadProposal(ctx: ReadCtx, lineId: string): Promise<StoredProposal | undefined> {
  return loadLatestProposals(ctx.supabase, ctx.organisationId, [lineId]).then((m) => m.get(lineId));
}

export async function loadBalances(
  ctx: ReadCtx,
  invoiceIds: readonly string[],
  clientId?: string,
): Promise<{ today: string; balances: InvoiceBalance[] }> {
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const balances = await loadInvoiceBalances(ctx.supabase, ctx.organisationId, {
    today,
    invoiceIds,
    ...(clientId ? { clientId } : {}),
  });
  return { today, balances };
}

/** A client's payments with money a reversal put back, still to allocate. */
export async function loadPaymentsToAllocate(
  ctx: ReadCtx,
  clientId: string,
): Promise<PaymentView[]> {
  const payments = await loadPayments(ctx.supabase, ctx.organisationId, { clientId });
  return payments.filter((p) => p.unallocatedKobo > 0n);
}

export function organisationTodayOf(ctx: ReadCtx): Promise<string> {
  return organisationToday(ctx.supabase, ctx.organisationId);
}

/** Whether the company emails receipts to clients when a payment is confirmed (slice 6.6). */
export async function loadEmailsReceipts(ctx: ReadCtx): Promise<boolean> {
  const { data, error } = await ctx.supabase
    .from("organisations")
    .select("auto_email_receipts")
    .eq("id", ctx.organisationId)
    .maybeSingle();
  if (error || !data) failed(error);
  return data.auto_email_receipts;
}

/** The regular pay runs in a status, newest period first (an id each, for the card to load). */
export async function loadRegularRuns(
  ctx: ReadCtx,
  status: "draft" | "released",
): Promise<{ id: string; periodStart: string; periodEnd: string }[]> {
  const { data, error } = await ctx.supabase
    .from("payroll_runs")
    .select("id, period_start, period_end, discarded_at")
    .eq("organisation_id", ctx.organisationId)
    .eq("kind", "regular")
    .eq("status", status)
    .order("period_start", { ascending: false })
    .limit(24);
  if (error) failed(error);
  return (data ?? [])
    .filter((r) => r.discarded_at === null)
    .map((r) => ({ id: r.id, periodStart: r.period_start, periodEnd: r.period_end }));
}

export interface AdjustmentRow {
  id: string;
  runId: string;
  workerId: string;
  kind: "earning" | "deduction";
  label: string;
  amountKobo: Kobo;
  finalPayItemId: string | null;
  correctsPayslipId: string | null;
}

/** One worker's adjustments on a run. */
export async function loadWorkerAdjustments(
  ctx: ReadCtx,
  runId: string,
  workerId: string,
): Promise<AdjustmentRow[]> {
  const { data, error } = await ctx.supabase
    .from("payroll_adjustments")
    .select(
      "id, run_id, worker_id, kind, label, amount_kobo::text, final_pay_item_id, corrects_payslip_id",
    )
    .eq("organisation_id", ctx.organisationId)
    .eq("run_id", runId)
    .eq("worker_id", workerId);
  if (error) failed(error);
  return ((data ?? []) as unknown as Record<string, string | null>[]).map((r) => ({
    id: r.id!,
    runId: r.run_id!,
    workerId: r.worker_id!,
    kind: r.kind === "deduction" ? "deduction" : "earning",
    label: r.label ?? "",
    amountKobo: toKobo(r.amount_kobo ?? "0"),
    finalPayItemId: r.final_pay_item_id ?? null,
    correctsPayslipId: r.corrects_payslip_id ?? null,
  }));
}

async function loadAdjustment(ctx: ReadCtx, adjustmentId: string): Promise<AdjustmentRow | null> {
  const { data, error } = await ctx.supabase
    .from("payroll_adjustments")
    .select(
      "id, run_id, worker_id, kind, label, amount_kobo::text, final_pay_item_id, corrects_payslip_id",
    )
    .eq("organisation_id", ctx.organisationId)
    .eq("id", adjustmentId)
    .maybeSingle();
  if (error) failed(error);
  if (!data) return null;
  const r = data as unknown as Record<string, string | null>;
  return {
    id: r.id!,
    runId: r.run_id!,
    workerId: r.worker_id!,
    kind: r.kind === "deduction" ? "deduction" : "earning",
    label: r.label ?? "",
    amountKobo: toKobo(r.amount_kobo ?? "0"),
    finalPayItemId: r.final_pay_item_id ?? null,
    correctsPayslipId: r.corrects_payslip_id ?? null,
  };
}

async function workerName(
  ctx: ReadCtx,
  workerId: string,
): Promise<{ name: string; staffId: string | null }> {
  const { data, error } = await ctx.supabase
    .from("workers")
    .select("first_name, last_name, staff_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", workerId)
    .maybeSingle();
  if (error) failed(error);
  if (!data) throw new MutationError("invalid", "That employee wasn't found.");
  return { name: `${data.first_name} ${data.last_name}`.trim(), staffId: data.staff_id ?? null };
}

const runRef = (run: PayrollRunRow): RunRef => ({
  kind: run.kind,
  periodStart: run.periodStart,
  periodEnd: run.periodEnd,
  offCycleReason: run.offCycleReason,
});

const totalsPin = (t: RunTotals) =>
  Object.fromEntries(Object.entries(t).map(([k, v]) => [k, String(v)]));

// ---------------------------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------------------------

/** Posting one draft: the screen's own plan (`planPost`) for the issue date, and its client. */
/**
 * Whether the automatic payment reminders (slice 6.8) will email this client about a posted
 * invoice: the company's schedule from Settings > Billing (the defaults when never saved), unless
 * the company has them off or the client is paused (review M2). Read as the person: invoice
 * posters (owner, super admin, Finance) read both.
 */
export async function loadPostReminders(ctx: ReadCtx, clientId: string): Promise<PostReminders> {
  const [settings, pauses] = await Promise.all([
    ctx.supabase
      .from("billing_settings")
      .select(
        "reminders_enabled, reminder_days_before_due, reminder_days_after_due, reminder_repeat_days, reminder_cap",
      )
      .eq("organisation_id", ctx.organisationId)
      .maybeSingle(),
    loadReminderPauses(ctx.supabase, ctx.organisationId, { clientId, readable: true }),
  ]);
  if (settings.error) failed(settings.error);
  const s = settings.data;
  const policy: ReminderPolicy = s
    ? {
        enabled: s.reminders_enabled,
        daysBeforeDue: s.reminder_days_before_due,
        daysAfterDue: s.reminder_days_after_due,
        repeatDays: s.reminder_repeat_days,
        cap: s.reminder_cap,
      }
    : DEFAULT_REMINDER_POLICY;
  if (!policy.enabled) return { state: "off" };
  if (pauses.client(clientId).paused) return { state: "paused" };
  return { state: "on", policy };
}

export async function planPostCard(
  ctx: ReadCtx,
  data: { invoiceId: string; expectedSha: string; issueDate: string },
): Promise<CardPlanOf<PostPlan>> {
  const post = await planPost(ctx, data);
  const { data: client, error } = await ctx.supabase
    .from("clients")
    .select("name")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", post.head.clientId)
    .maybeSingle();
  if (error) failed(error);
  const p = post.priced.inputs.posting;
  const d = post.priced.draft;
  const preview = describePost({
    clientName: client?.name ?? "Client",
    number: post.number,
    issueDate: post.issueDate,
    today: post.today,
    periodFrom: post.head.periodFrom,
    periodTo: post.head.periodTo,
    draft: d,
    bank: p.bankName && p.bankLast4 ? { name: p.bankName, last4: p.bankLast4 } : null,
    bankKnown: p.bankKnown,
    reminders: await loadPostReminders(ctx, post.head.clientId),
  });
  return {
    preview,
    facts: post,
    // The draft's priced inputs (its hash already names the account it prints, FP.3), the number,
    // the dates, the terms, the account and every figure on the card.
    pin: sha({
      inputs: post.priced.inputsSha256,
      stored: post.head.inputsSha256,
      number: post.number,
      issue: post.issueDate,
      due: d.dueDate,
      terms: d.termsDays,
      bank: p.bankAccountId ?? null,
      replaced: p.bankReplacedOn ?? null,
      preview,
    }),
  };
}

export interface ConfirmPlanFacts {
  lineId: string;
}

/**
 * Recording one statement credit as Collections suggested it. The stored input must be the
 * engine's own suggestion for the credit, figure for figure (allocations, WHT, VAT, credit kept,
 * client); a credit whose suggestion moved, an invoice not posted, or a company that emails
 * receipts to clients is refused.
 */
export async function planConfirmCard(
  ctx: ReadCtx,
  data: {
    lineId: string;
    clientId: string | null;
    creditKeptKobo: Kobo;
    allocations: AllocationInput[];
  },
): Promise<CardPlanOf<ConfirmPlanFacts>> {
  if (await loadEmailsReceipts(ctx)) throw new MutationError("invalid", EMAILS_RECEIPTS);
  const credit = (await loadWaitingCreditRefs(ctx)).find((l) => l.id === data.lineId);
  if (!credit) {
    throw new MutationError("invalid", "That credit isn't waiting for a match any more.");
  }
  const proposal = await loadProposal(ctx, data.lineId);
  if (!proposal?.allocations || !sameSuggestion(proposal, data)) {
    throw new MutationError("invalid", SUGGESTION_MOVED);
  }
  const ids = data.allocations.map((a) => a.invoiceId);
  const { today, balances } = await loadBalances(ctx, ids);
  const byId = new Map(balances.map((b) => [b.invoiceId, b]));
  if (ids.some((id) => !byId.has(id))) {
    throw new MutationError("invalid", "Lira allocates only to posted invoices.");
  }
  const clientId = data.clientId ?? balances[0]?.clientId ?? null;
  if (!clientId || balances.some((b) => b.clientId !== clientId)) {
    throw new MutationError("invalid", "Those invoices aren't all the same client's.");
  }
  const client = (await loadClientList(ctx)).find((c) => c.id === clientId);
  const preview = describeConfirm({
    clientName: client?.name ?? "Client",
    credit,
    level: proposal.level,
    allocations: data.allocations,
    creditKeptKobo: data.creditKeptKobo,
    balances: byId,
    today,
  });
  return {
    preview,
    facts: { lineId: data.lineId },
    pin: sha({
      credit,
      proposal: [proposal.id, proposal.level, proposal.allocations, proposal.creditKeptKobo],
      balances: balances.map(balancePin),
      preview,
    }),
  };
}

export const EMAILS_RECEIPTS =
  "Your company emails a receipt to the client when a payment is recorded, and Lira sends no emails to clients. Record it on Collections.";
export const SUGGESTION_MOVED =
  "Collections' suggestion for that credit changed. Ask Lira again, or decide it on Collections.";

/** Whether the stored input is the engine's suggestion, kobo for kobo. */
export function sameSuggestion(
  proposal: Pick<StoredProposal, "allocations" | "creditKeptKobo" | "clientId">,
  data: { clientId: string | null; creditKeptKobo: Kobo; allocations: readonly AllocationInput[] },
): boolean {
  const mine = proposal.allocations ?? [];
  if (mine.length !== data.allocations.length) return false;
  if (proposal.creditKeptKobo !== data.creditKeptKobo) return false;
  if ((proposal.clientId ?? null) !== (data.clientId ?? null)) return false;
  return mine.every((a, i) => {
    const b = data.allocations[i]!;
    return (
      a.invoiceId === b.invoiceId &&
      a.amountKobo === b.amountKobo &&
      a.whtKobo === b.whtKobo &&
      a.vatWithheldKobo === b.vatWithheldKobo
    );
  });
}

const balancePin = (b: InvoiceBalance) => [
  b.invoiceId,
  b.clientId,
  b.totalKobo,
  b.paidKobo,
  b.whtRecordedKobo,
  b.vatWithheldKobo,
  b.creditedKobo,
  b.releasedKobo,
  b.outstandingKobo,
];

/** Allocating money a payment has left to one posted invoice of the same client. */
export async function planAllocateCard(
  ctx: ReadCtx,
  data: { paymentId: string; creditKeptKobo: Kobo; allocations: AllocationInput[] },
): Promise<CardPlanOf<{ paymentId: string }>> {
  if (data.allocations.length !== 1 || data.creditKeptKobo !== 0n) {
    throw new MutationError("invalid", "Lira allocates to one invoice at a time.");
  }
  const allocation = data.allocations[0]!;
  if (allocation.whtKobo !== 0n || allocation.vatWithheldKobo !== 0n) {
    throw new MutationError("invalid", WHT_ON_SCREEN);
  }
  if (await loadEmailsReceipts(ctx)) throw new MutationError("invalid", EMAILS_RECEIPTS);
  const [payment] = await loadPayments(ctx.supabase, ctx.organisationId, {
    paymentIds: [data.paymentId],
  });
  if (!payment) throw new MutationError("invalid", "That payment wasn't found.");
  const { today, balances } = await loadBalances(ctx, [allocation.invoiceId], payment.clientId);
  const balance = balances[0];
  if (!balance || balance.clientId !== payment.clientId) {
    throw new MutationError(
      "invalid",
      "Lira allocates a payment only to a posted invoice of the same client.",
    );
  }
  const client = (await loadClientList(ctx)).find((c) => c.id === payment.clientId);
  const preview = describeAllocate({
    clientName: client?.name ?? "Client",
    payment,
    allocation,
    balances: new Map([[balance.invoiceId, balance]]),
    today,
  });
  return {
    preview,
    facts: { paymentId: payment.id },
    pin: sha({
      payment: [payment.id, payment.amountKobo, payment.unallocatedKobo, payment.creditKeptKobo],
      allocations: payment.allocations.map((a) => [a.id, a.reversed]),
      balance: balancePin(balance),
      preview,
    }),
  };
}

export const WHT_ON_SCREEN =
  "Lira allocates cash only. Record WHT or VAT withheld on the payment's page on Collections.";

/** Adding one item to one worker's pay on the regular draft. */
export async function planAdjustmentCard(
  ctx: ReadCtx,
  data: {
    runId: string;
    workerId: string;
    kind: "earning" | "deduction";
    label: string;
    amount: Kobo;
    pensionable: boolean;
    instalments: number;
    regular: boolean;
    reason: string;
  },
): Promise<CardPlanOf<{ runId: string }>> {
  const run = await regularDraft(ctx, data.runId);
  const options = { workerIds: [data.workerId], itfApplies: run.itfApplies };
  const extra = {
    id: "00000000-0000-4000-8000-000000000000",
    workerId: data.workerId,
    kind: data.kind,
    label: data.label,
    amountKobo: data.amount,
    pensionable: data.kind === "earning" && data.pensionable,
    taxable: data.kind === "earning",
    instalmentNumber: 1,
    instalmentCount: data.instalments,
    ...(data.regular ? { regular: true } : {}),
  } as const;
  const [before, after, worker] = await Promise.all([
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), options),
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), {
      ...options,
      extraAdjustments: [extra],
    }),
    workerName(ctx, data.workerId),
  ]);
  const netBefore = netOf(before, data.workerId);
  const netAfter = netOf(after, data.workerId);
  const preview = describeAdjustment({
    run: runRef(run),
    worker,
    kind: data.kind,
    label: data.label,
    amountKobo: data.amount,
    instalments: data.instalments,
    pensionable: data.kind === "earning" && data.pensionable,
    regular: data.regular,
    reason: data.reason,
    netBefore,
    netAfter,
  });
  return {
    preview,
    facts: { runId: run.id },
    pin: sha({ run: runPin(run), before: netBefore, after: netAfter, preview }),
  };
}

/** Removing one item from one worker's pay on the regular draft. */
export async function planRemoveAdjustmentCard(
  ctx: ReadCtx,
  data: { adjustmentId: string; reason: string },
): Promise<CardPlanOf<{ runId: string }>> {
  const adj = await loadAdjustment(ctx, data.adjustmentId);
  if (!adj) throw new MutationError("invalid", "That item wasn't found on the run.");
  const problem = removalProblem(adj);
  if (problem) throw new MutationError("invalid", problem);
  const run = await regularDraft(ctx, adj.runId);
  const options = { workerIds: [adj.workerId], itfApplies: run.itfApplies };
  const [before, after, worker] = await Promise.all([
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), options),
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), {
      ...options,
      withoutAdjustmentIds: [adj.id],
    }),
    workerName(ctx, adj.workerId),
  ]);
  const netBefore = netOf(before, adj.workerId);
  const netAfter = netOf(after, adj.workerId);
  const preview = describeRemoveAdjustment({
    run: runRef(run),
    worker,
    kind: adj.kind,
    label: adj.label,
    amountKobo: adj.amountKobo,
    reason: data.reason,
    netBefore,
    netAfter,
  });
  return {
    preview,
    facts: { runId: run.id },
    pin: sha({ run: runPin(run), adj, before: netBefore, after: netAfter, preview }),
  };
}

/** Final-pay items and corrections are removed on the run, where their other parts show. */
export function removalProblem(
  adj: Pick<AdjustmentRow, "finalPayItemId" | "correctsPayslipId">,
): string | null {
  if (adj.finalPayItemId) return "That is part of a final-pay item. Remove it on the run.";
  if (adj.correctsPayslipId) return "That corrects an earlier payslip. Remove it on the run.";
  return null;
}

export interface RecalcPlanFacts {
  run: PayrollRunRow;
  calc: RunCalculation;
}

/** Working the regular draft out again: what changes, from the engine's own calculation. */
export async function planRecalcCard(
  ctx: ReadCtx,
  data: { runId: string },
): Promise<CardPlanOf<RecalcPlanFacts>> {
  const run = await regularDraft(ctx, data.runId);
  const calc = await calculateRun(ctx.supabase, ctx.organisationId, targetOf(run));
  const blocking = calc.anomalies.filter((a) => a.severity === "blocking").length;
  const preview = describeRecalc({
    run: runRef(run),
    before: run.calculatedAt ? run.totals : null,
    after: calc.totals,
    inputsChanged: calc.inputsSha256 !== run.inputsSha256,
    anomalies: calc.anomalies.length,
    blocking,
  });
  return {
    preview,
    facts: { run, calc },
    pin: sha({
      run: runPin(run),
      inputs: calc.inputsSha256,
      totals: totalsPin(calc.totals),
      anomalies: calc.anomalies.map((a) => [a.severity, a.code]),
      preview,
    }),
  };
}

/** Finishing a released run's payslips: how many PDFs are made so far. */
export async function planPublishCard(
  ctx: ReadCtx,
  data: { runId: string },
): Promise<CardPlanOf<{ runId: string }>> {
  const run = await loadRun(ctx.supabase, ctx.organisationId, data.runId);
  if (!run) throw new MutationError("invalid", "That payroll run wasn't found.");
  const [slips, docs] = await Promise.all([
    ctx.supabase
      .from("payslips")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", ctx.organisationId)
      .eq("run_id", run.id),
    ctx.supabase
      .from("payslip_documents")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", ctx.organisationId)
      .eq("run_id", run.id),
  ]);
  if (slips.error) failed(slips.error);
  if (docs.error) failed(docs.error);
  const preview = describePublish({
    run: { ...runRef(run), status: run.status, payDate: run.payDate },
    payslips: slips.count ?? 0,
    made: docs.count ?? 0,
  });
  return {
    preview,
    facts: { runId: run.id },
    pin: sha({
      run: [run.id, run.status, run.releasedAt],
      payslips: slips.count,
      made: docs.count,
      preview,
    }),
  };
}

/** The registry's preview for "Finish publishing" (it had none before role parity Finance). */
export const previewPublishPayslipsCapability: PreviewFn<
  typeof import("@/server/payroll/payslips").publishPayslipsSchema
> = async (ctx) => (await planPublishCard(ctx, ctx.data)).preview;

/** Pausing or resuming reminders: the screen's own preview, pinned as shown. */
export async function planPauseCard(
  ctx: MutationContext,
  data: { clientId: string; invoiceId?: string; reason?: string },
  pause: boolean,
): Promise<CardPlanOf<null>> {
  const preview = pause
    ? await pauseRemindersPreview({ ...ctx, data: { ...data, reason: data.reason ?? "" } })
    : await resumeRemindersPreview({ ...ctx, data: { ...data, reason: data.reason } });
  if (preview.changes.length === 0) throw new MutationError("invalid", preview.summary);
  // The screen's preview names only the invoice when one is given: the card names the client too.
  const client = (await loadClientList(ctx)).find((c) => c.id === data.clientId);
  if (!client) throw new MutationError("invalid", "That client wasn't found.");
  const shown: CapabilityPreview = {
    summary: preview.summary,
    changes: [{ label: "Client", after: client.name }, ...preview.changes],
  };
  return { preview: shown, facts: null, pin: sha(shown) };
}

// ---------------------------------------------------------------------------------------------

/** Lira changes the regular draft only; off-cycle runs stay on the screen. */
async function regularDraft(ctx: ReadCtx, runId: string): Promise<PayrollRunRow> {
  const run = await draftRun(ctx.supabase, ctx.organisationId, runId);
  if (run.kind !== "regular") {
    throw new MutationError(
      "invalid",
      "Lira changes the regular pay run only. Use the run's page.",
    );
  }
  return run;
}

const runPin = (run: PayrollRunRow) => [
  run.id,
  run.status,
  run.inputsSha256,
  run.calculatedAt,
  run.needsRecalculation,
  totalsPin(run.totals),
];

function netOf(calc: RunCalculation, workerId: string): Kobo | null {
  return calc.workers.find((w) => w.workerId === workerId)?.payslip.netKobo ?? null;
}
