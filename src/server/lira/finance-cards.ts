import "server-only";

import { after } from "next/server";
import { z } from "zod";

import { accessFromRole, canSeeArea, type Access } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import { canReadPay } from "@/lib/pay-access";
import type { ManagerRole } from "@/lib/roles";
import { formatNaira, koboToMajorString, parseNairaToKobo, type Kobo } from "@/lib/money";
import {
  allocatePaymentSpec,
  confirmPaymentSpec,
  type AllocationInput,
} from "@/server/business/collections/payments";
import { pauseRemindersSpec, resumeRemindersSpec } from "@/server/business/collections/reminders";
import { makeInvoiceDocumentQuietly } from "@/server/business/invoicing/invoice-documents";
import {
  postInvoiceSpec,
  writePost,
  type PostedResult,
  type PostPlan,
} from "@/server/business/invoicing/invoices";
import {
  loadBalances,
  loadClientDrafts,
  loadClientList,
  loadPaymentsToAllocate,
  loadPostedByNumber,
  loadProposal,
  loadRegularRuns,
  loadWaitingCreditRefs,
  loadWorkerAdjustments,
  organisationTodayOf,
  planAdjustmentCard,
  planAllocateCard,
  planConfirmCard,
  planPauseCard,
  planPostCard,
  planPublishCard,
  planRecalcCard,
  planRemoveAdjustmentCard,
  removalProblem,
  type CardPlanOf,
  type RecalcPlanFacts,
} from "@/server/capabilities/finance-card-data";
import type { CapabilityPreview } from "@/server/capabilities/types";
import type { MutationContext } from "@/server/identity/mutate";
import { publishPayslipsSpec, publishSummary } from "@/server/payroll/payslips";
import {
  addAdjustmentSpec,
  recalculateAndSave,
  recalculateRunSpec,
  removeAdjustmentSpec,
} from "@/server/payroll/runs";

import type { CardConfig, CardPlan } from "./cards";
import { invoiceNumberOf } from "./message-cards";
import { findWorker, key, loadIndex, text } from "./onboarding-cards";
import { matchClient } from "./reads/client-match";

/**
 * Role parity Finance (owner's decisions of 3 Dec 2026; docs/LIRA.md "What role parity Finance
 * built"): posting an invoice, recording a client's payment from a statement credit and
 * allocating money to a posted invoice, payroll adjustments, recalculating the regular draft and
 * finishing publishing a released run's payslips, plus pausing and resuming payment reminders.
 *
 * Each card runs the screen's own `mutate()` spec (roles, area, module, Zod, the `lira` audit).
 * The model names things the way a person does (a client's name, an invoice number, a worker's
 * name, an amount and a date, a pay period) and never an id: the `prepare` step finds them as
 * the person and refuses anything it can't single out. Every money card is planned once as the
 * person; Confirm plans again and writes only if the pin is unchanged. Lira never emails a
 * client, never approves, releases, reverses or marks a run paid, and never makes a bank file.
 */

type Raw = Record<string, unknown>;
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

const NO_IDS = "Lira finds it from what the person said. Ask again without an id.";
export const FINANCE_FIGURES_CHANGED =
  "The figures changed since the card was made. Ask Lira again to see them as they are now.";

const idOf = (result: unknown, k: string): string | null => {
  const v = typeof result === "object" && result !== null ? (result as Raw)[k] : undefined;
  return typeof v === "string" && UUID.test(v) ? v : null;
};

/** A plan whose preview and pin come from one read; `write` gets that same plan. */
function planned<F>(
  make: (ctx: ReadCtx, data: never) => Promise<CardPlanOf<F>>,
  write: (ctx: MutationContext, plan: CardPlanOf<F>) => Promise<unknown>,
): CardPlan<CardPlanOf<F>> {
  return {
    make: (ctx, data) => make(ctx, data as never),
    preview: async (_ctx, _data, plan) => plan.preview,
    pin: (plan) => plan.pin,
    write,
  };
}

/** A client by the name the person typed (L2.10's `matchClient`), or the refusal. */
async function clientNamed(
  ctx: ReadCtx,
  typed: string,
): Promise<{ id: string; name: string } | string> {
  if (!typed) return "Say which client, by name.";
  const match = matchClient(typed, await loadClientList(ctx));
  if (match.status === "found") return { id: match.id, name: match.name };
  if (match.status === "several") {
    return `More than one client could be ${typed}: ${match.names.join(", ")}. Say which.`;
  }
  return `No client called ${typed} was found.`;
}

/** An amount the person said ("417,780" or "₦417,780.00"), or null. */
export function amountOf(value: string): Kobo | null {
  try {
    const kobo = parseNairaToKobo(value.replace(/^₦/u, "").trim());
    return kobo > 0n ? kobo : null;
  } catch {
    return null;
  }
}

/** Invoice numbers the person named, as printed (INV-0412), or the refusal. */
export function invoiceNumbersOf(value: string): string[] | string {
  const parts = value
    .split(/[,;]|\band\b/u)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return "Say which posted invoices, by number (such as INV-0412).";
  const numbers: string[] = [];
  for (const part of parts) {
    const n = invoiceNumberOf(part);
    if (!n) return `${part} isn't an invoice number. Use numbers such as INV-0412.`;
    if (!numbers.includes(n)) numbers.push(n);
  }
  return numbers;
}

// ---------------------------------------------------------------------------------------------
// Post an invoice
// ---------------------------------------------------------------------------------------------

const POST_INPUT = z.object({
  client: z.string().describe("The draft's client, by name, as the person said it."),
  period: z
    .string()
    .optional()
    .describe(
      "Only when the client has more than one draft: the month the draft's period ends (YYYY-MM).",
    ),
  issueDate: z
    .string()
    .optional()
    .describe("The issue date (YYYY-MM-DD) when the person named one; otherwise leave it out."),
});

async function preparePost(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const client = await clientNamed(ctx, text(raw, "client"));
  if (typeof client === "string") return client;
  const period = text(raw, "period", 10);
  if (period && !MONTH.test(period)) return "Say the month the draft's period ends as YYYY-MM.";
  const issue = text(raw, "issueDate", 10);
  if (issue && !ISO_DATE.test(issue)) return "Say the issue date as YYYY-MM-DD.";
  const drafts = (await loadClientDrafts(ctx, client.id)).filter(
    (d) => !period || d.periodTo.startsWith(period),
  );
  if (drafts.length === 0) {
    return period
      ? `${client.name} has no draft invoice for a period ending in ${period}.`
      : `${client.name} has no draft invoice. Lira can draft one from the unbilled work first.`;
  }
  if (drafts.length > 1) {
    const ends = drafts.map((d) => formatDate(d.periodTo)).join(", ");
    return `${client.name} has ${drafts.length} draft invoices (periods ending ${ends}). Say the month the one to post ends, or post it on Invoices.`;
  }
  const draft = drafts[0]!;
  return {
    invoiceId: draft.id,
    expectedSha: draft.inputsSha256,
    issueDate: issue || (await organisationTodayOf(ctx)),
  };
}

const POST_PLAN = planned<PostPlan>(planPostCard, (ctx, plan) => writePost(ctx, plan.facts));

const POST_CARD: CardConfig = {
  spec: postInvoiceSpec,
  title: "Post an invoice",
  toolInput: POST_INPUT,
  fields: { client: null, period: null, issueDate: null },
  refuse: { invoiceId: NO_IDS, expectedSha: NO_IDS },
  prepare: preparePost,
  plan: POST_PLAN,
  pinMessage: FINANCE_FIGURES_CHANGED,
  toolDescription:
    "Posts one draft invoice: the next number, the issue and due dates, and the company bank account it prints are fixed and it can never be edited again. Name the draft by its client (and the month its period ends when the client has several). It is not sent now; the person sends it from the invoice page. Once posted, the company's automatic payment reminders may email the client about it (the card says when).",
  // The PDF is made once the posting has committed, as on the screen; never emailed by Lira.
  follow: (result) => {
    const r = result as Partial<PostedResult> | null;
    if (r?.organisationId && r.invoiceId) {
      const { organisationId, invoiceId, actorId } = r as PostedResult;
      after(() => makeInvoiceDocumentQuietly(organisationId, invoiceId, actorId));
    }
  },
  done: (result) => {
    const r = result as Partial<PostedResult> | null;
    const id = idOf(result, "invoiceId");
    return {
      message: `Posted as ${typeof r?.number === "string" ? r.number : "a new invoice"}. It isn't sent now: send it to the client from the invoice page.`,
      link: id
        ? { href: `/app/invoices/${id}`, label: "Open the invoice" }
        : { href: "/app/invoices", label: "Open invoices" },
    };
  },
  revalidate: [{ path: "/app/invoices", type: "layout" }, { path: "/app/unbilled" }],
};

// ---------------------------------------------------------------------------------------------
// Record a statement credit as a payment (Collections' suggestion, exactly)
// ---------------------------------------------------------------------------------------------

const CONFIRM_INPUT = z.object({
  amount: z.string().describe("The bank credit's amount in naira, as the person said it."),
  date: z
    .string()
    .optional()
    .describe("The credit's date (YYYY-MM-DD), when more than one credit has that amount."),
  invoices: z
    .string()
    .describe(
      "The posted invoices it pays, by number, comma-separated (such as INV-0412, INV-0414): exactly those Collections suggests.",
    ),
});

const MAX_ROWS = 5;

async function prepareConfirm(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const amount = amountOf(text(raw, "amount", 40));
  if (amount === null) return "Say the bank credit's amount, such as 417,780.";
  const date = text(raw, "date", 10);
  if (date && !ISO_DATE.test(date)) return "Say the credit's date as YYYY-MM-DD.";
  const numbers = invoiceNumbersOf(text(raw, "invoices", 200));
  if (typeof numbers === "string") return numbers;
  const credits = (await loadWaitingCreditRefs(ctx)).filter(
    (c) => c.amountKobo === amount && (!date || c.valueDate === date),
  );
  if (credits.length === 0) {
    return `No bank credit of ${formatNaira(amount)}${date ? ` on ${formatDate(date)}` : ""} is waiting on Collections.`;
  }
  if (credits.length > 1) {
    return `${credits.length} credits of ${formatNaira(amount)} are waiting. Say the date of the one you mean.`;
  }
  const credit = credits[0]!;
  const proposal = await loadProposal(ctx, credit.id);
  if (!proposal?.allocations || proposal.allocations.length === 0) {
    return "Collections has no invoice suggestion for that credit. Decide it on Collections.";
  }
  if (proposal.allocations.length > MAX_ROWS) {
    return "That credit pays more invoices than a card holds. Decide it on Collections.";
  }
  const posted = await loadPostedByNumber(ctx, numbers);
  const named = new Set(posted.map((p) => p.id));
  const suggested = new Set(proposal.allocations.map((a) => a.invoiceId));
  if (
    posted.length !== numbers.length ||
    named.size !== suggested.size ||
    [...suggested].some((id) => !named.has(id))
  ) {
    return "Lira records a credit only as Collections suggests it, to the same posted invoices. To change the invoices or amounts, use Change on Collections.";
  }
  const rows: Raw = {};
  proposal.allocations.forEach((a: AllocationInput, i) => {
    rows[`invoice${i + 1}`] = a.invoiceId;
    rows[`amount${i + 1}`] = koboToMajorString(a.amountKobo);
    rows[`wht${i + 1}`] = koboToMajorString(a.whtKobo);
    rows[`vat${i + 1}`] = koboToMajorString(a.vatWithheldKobo);
  });
  return {
    lineId: credit.id,
    clientId: proposal.clientId ?? "",
    creditKept: koboToMajorString(proposal.creditKeptKobo),
    ...rows,
  };
}

const ROW_KEYS = Array.from({ length: MAX_ROWS }, (_, i) => [
  `invoice${i + 1}`,
  `amount${i + 1}`,
  `wht${i + 1}`,
  `vat${i + 1}`,
]).flat();

const CONFIRM_PLAN = planned<{ lineId: string }>(planConfirmCard, (ctx) =>
  // The screen's own write: the payment, its allocations and the decision, as the person.
  confirmPaymentSpec.run(ctx as Parameters<typeof confirmPaymentSpec.run>[0]),
);

const CONFIRM_CARD: CardConfig = {
  spec: confirmPaymentSpec,
  title: "Record a client payment",
  toolInput: CONFIRM_INPUT,
  fields: { amount: null, date: null, invoices: null },
  refuse: Object.fromEntries(
    ["lineId", "clientId", "creditKept", "reason", ...ROW_KEYS].map((k) => [k, NO_IDS]),
  ),
  prepare: prepareConfirm,
  plan: CONFIRM_PLAN,
  pinMessage: FINANCE_FIGURES_CHANGED,
  toolDescription:
    "Records one waiting bank credit as a payment exactly as Collections suggests: the same posted invoices, amounts, WHT and VAT withheld and any credit kept, with each invoice's balance before and after. Name the credit by its amount (and date when two match) and the invoice numbers. Anything else is decided on Collections. No receipt is emailed, now or later (offered only while the company's receipt emails are off).",
  done: () => ({
    message:
      "Payment recorded. The receipt isn't emailed, now or later; send it from the payment if needed.",
    link: { href: "/app/collections", label: "Open collections" },
  }),
  revalidate: [
    { path: "/app/collections", type: "layout" },
    { path: "/app/invoices", type: "layout" },
  ],
};

// ---------------------------------------------------------------------------------------------
// Allocate money left on a payment to one posted invoice
// ---------------------------------------------------------------------------------------------

const ALLOCATE_INPUT = z.object({
  client: z.string().describe("The client who paid, by name."),
  invoice: z.string().describe("The posted invoice to allocate to, by number (such as INV-0412)."),
  amount: z
    .string()
    .optional()
    .describe(
      "The amount in naira when the person named one; otherwise the lesser of what is left and what the invoice owes.",
    ),
  date: z
    .string()
    .optional()
    .describe(
      "The payment's date (YYYY-MM-DD), when the client has more than one with money left.",
    ),
});

async function prepareAllocate(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const client = await clientNamed(ctx, text(raw, "client"));
  if (typeof client === "string") return client;
  const number = invoiceNumberOf(text(raw, "invoice", 40));
  if (!number) return "Say which posted invoice, by its number (such as INV-0412).";
  const date = text(raw, "date", 10);
  if (date && !ISO_DATE.test(date)) return "Say the payment's date as YYYY-MM-DD.";
  const typed = text(raw, "amount", 40);
  const amount = typed ? amountOf(typed) : null;
  if (typed && amount === null) return "Say the amount in naira, above ₦0.";
  const payments = (await loadPaymentsToAllocate(ctx, client.id)).filter(
    (p) => !date || p.valueDate === date,
  );
  if (payments.length === 0) {
    return `${client.name} has no payment with money left to allocate${date ? ` on ${formatDate(date)}` : ""}.`;
  }
  if (payments.length > 1) {
    return `${client.name} has ${payments.length} payments with money left. Say the date of the one you mean.`;
  }
  const payment = payments[0]!;
  const [invoice] = (await loadPostedByNumber(ctx, [number])).filter(
    (i) => i.clientId === client.id,
  );
  if (!invoice) return `${number} isn't a posted invoice of ${client.name}.`;
  const { balances } = await loadBalances(ctx, [invoice.id], client.id);
  const owed = balances[0]?.outstandingKobo ?? 0n;
  if (owed <= 0n) return `${number} owes nothing now.`;
  const left = payment.unallocatedKobo;
  const chosen = amount ?? (left < owed ? left : owed);
  if (chosen > left) return `Only ${formatNaira(left)} is left on that payment.`;
  if (chosen > owed) return `${number} owes ${formatNaira(owed)}; allocate that or less.`;
  return {
    paymentId: payment.id,
    creditKept: "0",
    invoice1: invoice.id,
    amount1: koboToMajorString(chosen),
    wht1: "0",
    vat1: "0",
  };
}

const ALLOCATE_PLAN = planned<{ paymentId: string }>(planAllocateCard, (ctx) =>
  allocatePaymentSpec.run(ctx as Parameters<typeof allocatePaymentSpec.run>[0]),
);

const ALLOCATE_CARD: CardConfig = {
  spec: allocatePaymentSpec,
  title: "Allocate a payment",
  toolInput: ALLOCATE_INPUT,
  fields: { client: null, invoice: null, amount: null, date: null },
  refuse: Object.fromEntries(
    ["paymentId", "creditKept", "reason", ...ROW_KEYS].map((k) => [k, NO_IDS]),
  ),
  prepare: prepareAllocate,
  plan: ALLOCATE_PLAN,
  pinMessage: FINANCE_FIGURES_CHANGED,
  toolDescription:
    "Allocates cash a client's payment still has (after a reversal) to one of that client's posted invoices, with the invoice's balance before and after. No WHT or VAT withheld (record those on Collections). No receipt is emailed, now or later (offered only while the company's receipt emails are off).",
  done: () => ({
    message: "Allocated. The receipt isn't emailed, now or later.",
    link: { href: "/app/collections", label: "Open collections" },
  }),
  revalidate: [
    { path: "/app/collections", type: "layout" },
    { path: "/app/invoices", type: "layout" },
  ],
};

// ---------------------------------------------------------------------------------------------
// Payroll: the regular draft (adjustments and recalculation) and publishing a released run
// ---------------------------------------------------------------------------------------------

const PERIOD = z
  .string()
  .optional()
  .describe(
    "The pay period, only when the person named one: the month it ends (YYYY-MM) or its first day (YYYY-MM-DD).",
  );

/** The regular run in `status` for the period the person named, else the only one. */
export async function runFor(
  ctx: ReadCtx,
  period: string,
  status: "draft" | "released",
): Promise<string | { runId: string }> {
  if (period && !MONTH.test(period) && !ISO_DATE.test(period)) {
    return "Say the pay period as the month it ends (YYYY-MM) or its first day (YYYY-MM-DD).";
  }
  const all = await loadRegularRuns(ctx, status);
  const runs = period
    ? all.filter((r) =>
        ISO_DATE.test(period) ? r.periodStart === period : r.periodEnd.startsWith(period),
      )
    : status === "released"
      ? all.slice(0, 1)
      : all;
  const what = status === "draft" ? "draft regular pay run" : "released regular pay run";
  if (runs.length === 0) return `There's no ${what}${period ? ` for ${period}` : ""}.`;
  if (runs.length > 1) return `There are ${runs.length} of them. Say which pay period.`;
  return { runId: runs[0]!.id };
}

const ADJUST_INPUT = z.object({
  worker: z.string().describe("The worker, by name or staff ID."),
  kind: z.enum(["earning", "deduction"]),
  label: z.string().describe("What the item is called on the payslip (up to 80 characters)."),
  amount: z.string().describe("The amount in naira (each instalment's, when in instalments)."),
  instalments: z.number().int().min(1).max(60).optional(),
  pensionable: z.boolean().optional().describe("Earnings only: counts for pension."),
  regular: z
    .boolean()
    .optional()
    .describe("Earnings over 2 or more instalments only: a recurring allowance."),
  deductionBasis: z
    .enum(["loan_or_advance", "worker_requested", "loss_damage_discipline"])
    .optional()
    .describe(
      "Deductions only: what it repays, as the person said. A loss, damage or a fine is refused.",
    ),
  reason: z.string().describe("Why, in the person's own words."),
  period: PERIOD,
});

async function prepareAdjust(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const who = text(raw, "worker");
  if (!who) return "Say which worker, by name or staff ID.";
  const reason = text(raw, "reason", 500);
  if (!reason) return "Say why, in the person's own words.";
  const run = await runFor(ctx, text(raw, "period", 10), "draft");
  if (typeof run === "string") return run;
  const worker = findWorker(await loadIndex(ctx), who);
  if (typeof worker === "string") return worker;
  return {
    runId: run.runId,
    workerId: worker.id,
    kind: raw.kind,
    label: raw.label,
    amount: typeof raw.amount === "string" ? raw.amount.replace(/^₦/u, "") : raw.amount,
    instalments: raw.instalments ?? "1",
    pensionable: raw.pensionable === "on" ? "on" : "",
    regular: raw.regular === "on" ? "on" : "",
    deductionBasis: typeof raw.deductionBasis === "string" ? raw.deductionBasis : "",
    reason,
  };
}

/** One row of the card by its label, or null; the model's sentences use named rows only. */
const rowOf = (shown: CapabilityPreview, label: string) =>
  shown.changes.find((c) => c.label === label) ?? null;

/**
 * The model hears which run, which worker and which item, from those rows of the card only:
 * never a worker's net pay, which is on the card for the person (security review L2).
 */
export function adjustmentForModel(_data: unknown, shown: CapabilityPreview): string {
  const run = rowOf(shown, "Run")?.after ?? "the draft run";
  const worker = rowOf(shown, "Worker")?.after ?? "the worker";
  const earning = rowOf(shown, "Earning");
  const item = earning ?? rowOf(shown, "Deduction");
  const what = earning ? "an earning" : "a deduction";
  if (item?.after === "Removed") {
    return `Removes ${what} (${item.before ?? "the item"}) from the pay of ${worker} on ${run}. The run is worked out again; the card shows the result.`;
  }
  return `Adds ${what} (${item?.after ?? "the item"}) to the pay of ${worker} on ${run}. The run is worked out again; the card shows the result.`;
}

/** Whether the person sees pay on screen: a pay-reading pack and, for a custom role, Payroll. */
function seesPay(who: { role: ManagerRole; access?: Access }): boolean {
  const access = who.access ?? accessFromRole(who.role);
  return canReadPay(access) && canSeeArea(access, "payroll");
}

/**
 * The recalculation card's sentence for the model: the card's, totals included, only for someone
 * who sees pay on screen; anyone else's model gets the run, the worker count and the anomalies
 * (security review L3).
 */
export function recalcForModel(
  _data: unknown,
  shown: CapabilityPreview,
  who: { role: ManagerRole; access?: Access },
): string {
  if (seesPay(who)) return shown.summary;
  const run = rowOf(shown, "Run")?.after ?? "the draft run";
  const workers = rowOf(shown, "Workers")?.after;
  const anomalies = rowOf(shown, "Anomalies")?.after;
  return `Works out ${run} again${workers ? ` for ${workers} ${workers === "1" ? "worker" : "workers"}` : ""}${anomalies ? `; anomalies: ${anomalies}` : ""}. The totals before and after are on the card.`;
}

const ADJUST_PLAN = planned<{ runId: string }>(planAdjustmentCard, (ctx) =>
  addAdjustmentSpec.run(ctx as Parameters<typeof addAdjustmentSpec.run>[0]),
);

const PAYROLL_PAGES = [{ path: "/app/payroll", type: "layout" }] as const;

const runLink = (result: unknown) => {
  const id = idOf(result, "runId");
  return id
    ? { href: `/app/payroll/${id}?step=gross-to-net`, label: "Open the run" }
    : { href: "/app/payroll", label: "Open payroll" };
};

const ADJUST_CARD: CardConfig = {
  spec: addAdjustmentSpec,
  title: "Add to a worker's pay",
  toolInput: ADJUST_INPUT,
  fields: {
    worker: null,
    kind: null,
    label: null,
    amount: null,
    instalments: null,
    pensionable: null,
    regular: null,
    deductionBasis: "What the deduction repays",
    reason: null,
    period: null,
  },
  refuse: { runId: NO_IDS, workerId: NO_IDS },
  prepare: prepareAdjust,
  plan: ADJUST_PLAN,
  pinMessage: FINANCE_FIGURES_CHANGED,
  forModel: adjustmentForModel,
  toolDescription:
    "Adds one earning or deduction for one worker to the regular draft pay run, with the person's reason, and works the run out again. The card shows the worker's net pay before and after. Draft runs only; never a submitted, approved or released run.",
  done: (result) => ({
    message: "Added, and the run is worked out again. Nothing is submitted or approved.",
    link: runLink(result),
  }),
  revalidate: PAYROLL_PAGES,
};

const REMOVE_INPUT = z.object({
  worker: z.string().describe("The worker, by name or staff ID."),
  item: z.string().describe("The earning or deduction to remove, by its name on the run."),
  reason: z.string().describe("Why, in the person's own words."),
  period: PERIOD,
});

async function prepareRemove(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const who = text(raw, "worker");
  const item = text(raw, "item", 80);
  if (!who || !item) return "Say which worker and which item, by its name on the run.";
  const reason = text(raw, "reason", 500);
  if (!reason) return "Say why, in the person's own words.";
  const run = await runFor(ctx, text(raw, "period", 10), "draft");
  if (typeof run === "string") return run;
  const worker = findWorker(await loadIndex(ctx), who);
  if (typeof worker === "string") return worker;
  const items = (await loadWorkerAdjustments(ctx, run.runId, worker.id)).filter(
    (a) => key(a.label) === key(item),
  );
  if (items.length === 0) return `${worker.name} has no item called ${item} on the draft.`;
  if (items.length > 1) {
    return `${worker.name} has ${items.length} items called ${item}. Remove the one you mean on the run.`;
  }
  const problem = removalProblem(items[0]!);
  if (problem) return problem;
  return { adjustmentId: items[0]!.id, reason };
}

const REMOVE_PLAN = planned<{ runId: string }>(planRemoveAdjustmentCard, (ctx) =>
  removeAdjustmentSpec.run(ctx as Parameters<typeof removeAdjustmentSpec.run>[0]),
);

const REMOVE_CARD: CardConfig = {
  spec: removeAdjustmentSpec,
  title: "Remove from a worker's pay",
  toolInput: REMOVE_INPUT,
  fields: { worker: null, item: null, reason: null, period: null },
  refuse: { adjustmentId: NO_IDS },
  prepare: prepareRemove,
  plan: REMOVE_PLAN,
  pinMessage: FINANCE_FIGURES_CHANGED,
  forModel: adjustmentForModel,
  toolDescription:
    "Removes one earning or deduction from one worker's pay on the regular draft pay run, with the person's reason, and works the run out again. Never a final-pay item or a correction of an earlier payslip.",
  done: (result) => ({
    message: "Removed, and the run is worked out again. Nothing is submitted or approved.",
    link: runLink(result),
  }),
  revalidate: PAYROLL_PAGES,
};

const RUN_INPUT = z.object({ period: PERIOD });

async function prepareDraftRun(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  return runFor(ctx, text(raw, "period", 10), "draft");
}

/** The figures shown are the figures saved: the engine's calculation from the plan. */
const RECALC_PLAN = planned<RecalcPlanFacts>(planRecalcCard, async (ctx, plan) => {
  await recalculateAndSave(ctx, plan.facts.run, plan.facts.calc);
  return { runId: plan.facts.run.id };
});

const RECALC_CARD: CardConfig = {
  spec: recalculateRunSpec,
  title: "Recalculate the pay run",
  toolInput: RUN_INPUT,
  fields: { period: null },
  refuse: { runId: NO_IDS },
  prepare: prepareDraftRun,
  plan: RECALC_PLAN,
  pinMessage: FINANCE_FIGURES_CHANGED,
  forModel: recalcForModel,
  toolDescription:
    "Works the regular draft pay run out again from current pay rates, timesheets, leave and adjustments, showing the totals before and after. Draft runs only; it never submits, approves or releases.",
  done: (result) => ({
    message: "Recalculated. Check the anomalies on the run; nothing is submitted.",
    link: runLink(result),
  }),
  revalidate: PAYROLL_PAGES,
};

async function prepareReleasedRun(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  return runFor(ctx, text(raw, "period", 10), "released");
}

const PUBLISH_PLAN = planned<{ runId: string }>(planPublishCard, (ctx) =>
  publishPayslipsSpec.run(ctx as Parameters<typeof publishPayslipsSpec.run>[0]),
);

const PUBLISH_CARD: CardConfig = {
  spec: publishPayslipsSpec,
  title: "Finish publishing payslips",
  toolInput: RUN_INPUT,
  fields: { period: null },
  refuse: { runId: NO_IDS },
  prepare: prepareReleasedRun,
  plan: PUBLISH_PLAN,
  pinMessage: "The payslips changed since the card was made. Ask Lira again.",
  toolDescription:
    "Makes the payslip PDFs a released regular run is still missing and tells each worker not yet told (in the app and by email, as the screen does). Released runs only; nothing is made or sent twice. It never releases or pays a run.",
  done: (result) => ({
    message: publishSummary(result as Parameters<typeof publishSummary>[0]),
    link: { href: "/app/payroll", label: "Open payroll" },
  }),
  revalidate: PAYROLL_PAGES,
};

// ---------------------------------------------------------------------------------------------
// Payment reminders: pause and resume (agent: true since Phase 6; the card was missing)
// ---------------------------------------------------------------------------------------------

const PAUSE_INPUT = z.object({
  client: z.string().describe("The client, by name."),
  invoice: z
    .string()
    .optional()
    .describe("One posted invoice by number, when only that invoice's reminders change."),
  reason: z.string().optional().describe("Why, in the person's own words (pausing needs one)."),
});

function prepareReminders(pause: boolean) {
  return async (ctx: Ctx, raw: Raw): Promise<Raw | string> => {
    const client = await clientNamed(ctx, text(raw, "client"));
    if (typeof client === "string") return client;
    const reason = text(raw, "reason", 500);
    if (pause && !reason) return "Say why the reminders are paused, in the person's own words.";
    const typed = text(raw, "invoice", 40);
    let invoiceId: string | undefined;
    if (typed) {
      const number = invoiceNumberOf(typed);
      if (!number) return "Say the invoice by its number (such as INV-0412).";
      const [found] = (await loadPostedByNumber(ctx, [number])).filter(
        (i) => i.clientId === client.id,
      );
      if (!found) return `${number} isn't a posted invoice of ${client.name}.`;
      invoiceId = found.id;
    }
    return {
      clientId: client.id,
      ...(invoiceId ? { invoiceId } : {}),
      ...(reason ? { reason } : {}),
    };
  };
}

/** The screen's own preview, read once for the card and its pin; Confirm runs the screen's spec. */
const reminderPlan = (pause: boolean) =>
  planned<null>(
    (ctx, data: { clientId: string; invoiceId?: string; reason?: string }) =>
      planPauseCard(ctx as MutationContext, data, pause),
    (ctx) =>
      pause
        ? pauseRemindersSpec.run(ctx as Parameters<typeof pauseRemindersSpec.run>[0])
        : resumeRemindersSpec.run(ctx as Parameters<typeof resumeRemindersSpec.run>[0]),
  );

const PAUSE_CARD: CardConfig = {
  spec: pauseRemindersSpec,
  title: "Pause payment reminders",
  toolInput: PAUSE_INPUT,
  fields: { client: null, invoice: null, reason: null },
  refuse: { clientId: NO_IDS, invoiceId: NO_IDS },
  prepare: prepareReminders(true),
  plan: reminderPlan(true),
  pinMessage: "Those reminders changed since the card was made. Ask Lira again.",
  done: () => ({
    message: "Reminders paused. None go until they are resumed.",
    link: { href: "/app/collections", label: "Open collections" },
  }),
  revalidate: [
    { path: "/app/collections", type: "layout" },
    { path: "/app/invoices", type: "layout" },
  ],
};

const RESUME_CARD: CardConfig = {
  ...PAUSE_CARD,
  spec: resumeRemindersSpec,
  title: "Resume payment reminders",
  // The screen's resume preview doesn't show a reason; the card adds it as its own row.
  fields: { client: null, invoice: null, reason: "Reason" },
  prepare: prepareReminders(false),
  plan: reminderPlan(false),
  done: () => ({
    message: "Reminders resumed. The next goes when it falls due.",
    link: { href: "/app/collections", label: "Open collections" },
  }),
};

/** Role parity Finance, added to LIRA_CARDS (cards.ts). */
export const FINANCE_CARDS: Readonly<Record<string, CardConfig>> = {
  "invoices.post": POST_CARD,
  "payments.confirm": CONFIRM_CARD,
  "payments.allocate": ALLOCATE_CARD,
  "payroll.add_adjustment": ADJUST_CARD,
  "payroll.remove_adjustment": REMOVE_CARD,
  "payroll.recalculate_run": RECALC_CARD,
  "payroll.publish_payslips": PUBLISH_CARD,
  "reminders.pause": PAUSE_CARD,
  "reminders.resume": RESUME_CARD,
};
