import "server-only";

import { z } from "zod";

import {
  depositAmount,
  depositFromReceived,
  DepositError,
  type DeductionRecord,
  type DepositFacts,
  unpaidMessage,
} from "@/lib/billing/deposits";
import {
  computeDraft,
  draftPayload,
  type DepositRecord,
  type DraftInputs,
} from "@/lib/billing/drafts";
import { formatDate } from "@/lib/dates";
import { formatNaira, parseNairaToKobo, type Kobo } from "@/lib/money";
import { DEFAULT_WHT_BPS, SERVICE_TYPES, type ServiceType } from "@/lib/rate-cards";
import type { ManagerRole } from "@/lib/roles";
import { organisationToday } from "@/server/business/contracts-data";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Json } from "@/types/db";

import {
  DraftReadError,
  draftSha256,
  loadContractDeposits,
  loadDraftInputs,
  type PricedDraft,
} from "./invoice-drafts";
import {
  draftExtras,
  draftHead,
  fromInvoiceDbError,
  INVOICE_DRAFTERS,
  percentToBps,
  plainReason,
  repriceDraft,
  requiredSha,
  totalsChanges,
  vatLabel,
  writeRefresh,
} from "./invoices";

/**
 * Deposits and the final invoice (Freelancer pack FP.5; docs/FREELANCER_PACK.md "What FP.5
 * built"). Services companies only (the database refuses others, MLDP1).
 *
 * - "New deposit invoice": an ordinary invoice draft of kind deposit with one line, "Advance
 *   Deposit for <service>" (answer 8), dated today. Drafted like any invoice: priced by the
 *   billing engine, written with the secret key naming the person, checked again by the database,
 *   then posted from its page (owner or Finance).
 * - "Deposit for this payment" (Collections, answer 7): the same for an unmatched statement
 *   credit, dated the bank's value date, with the amount before VAT worked out from the money
 *   received. Owner or Finance. The payment is then recorded against the posted deposit invoice
 *   in Collections, as any payment.
 * - "Deduct a deposit" on a regular draft of the same contract (answers 4 and 5): a negative line
 *   with the deposit's VAT and WHT for that amount; "Remove" takes it off again.
 * Every write has a preview, used by the screen's confirm step and the capability registry.
 */

/** Who makes a deposit invoice for a statement credit (reads the company's statements). */
export const DEPOSIT_FROM_CREDIT_ROLES = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];

const money = (k: Kobo) => formatNaira(k);
const uuid = z.uuid("Reload the page and try again.");

function fromReadError(error: unknown): never {
  if (error instanceof DraftReadError) fromInvoiceDbError(error);
  if (error instanceof DepositError) throw new MutationError("invalid", error.message);
  throw error;
}

/** "50", "12.5", "50%" as basis points; null when it isn't from 0.01% to 100%. */
export function depositPercentToBps(text: string): number | null {
  const m = /^\s*(\d{1,3})(?:\.(\d{1,2}))?\s*%?\s*$/.exec(text);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bps >= 1 && bps <= 10_000 ? bps : null;
}

const naira = (message: string) =>
  z.string().transform((v, ctx) => {
    try {
      const kobo = parseNairaToKobo(v);
      if (kobo > 0n && kobo <= 100_000_000_000_000n) return kobo;
    } catch {
      // fall through
    }
    ctx.addIssue({ code: "custom", message });
    return z.NEVER;
  });

const service = plainReason(
  2,
  200,
  "Say what the deposit is for, in plain text of 2 to 200 characters.",
).refine(
  (v) => !/[0-9]{10}/.test(v.replace(/[\s.\-/]/g, "")),
  "Leave account numbers out of the description.",
);

const whtRate = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v.trim() === "") return null;
    const bps = percentToBps(v);
    if (bps === null) {
      ctx.addIssue({ code: "custom", message: "Enter WHT as a percentage from 0 to 20." });
      return z.NEVER;
    }
    return bps;
  });

// ---------------------------------------------------------------------------
// New deposit invoice
// ---------------------------------------------------------------------------

export const createDepositSchema = z
  .object({
    contractId: uuid,
    service,
    serviceType: z.enum(SERVICE_TYPES, "Choose the service type."),
    whtRate,
    basis: z.enum(["amount", "percent"], "Choose a fixed amount or a percentage."),
    amount: z.string().optional(),
    base: z.string().optional(),
    percent: z.string().optional(),
  })
  .transform((v, ctx) => {
    let spec: Parameters<typeof depositAmount>[0];
    if (v.basis === "amount") {
      const amount = naira("Enter the deposit before VAT in naira, above zero.").safeParse(
        v.amount ?? "",
      );
      if (!amount.success) {
        ctx.addIssue({
          code: "custom",
          path: ["amount"],
          message: "Enter the deposit before VAT in naira, above zero.",
        });
        return z.NEVER;
      }
      spec = { kind: "amount", amountKobo: amount.data };
    } else {
      const base = naira("Enter the contract sum before VAT in naira, above zero.").safeParse(
        v.base ?? "",
      );
      const bps = depositPercentToBps(v.percent ?? "");
      if (!base.success || bps === null) {
        ctx.addIssue({
          code: "custom",
          path: [!base.success ? "base" : "percent"],
          message: !base.success
            ? "Enter the contract sum before VAT in naira, above zero."
            : "Enter the percentage, from 0.01 to 100.",
        });
        return z.NEVER;
      }
      spec = { kind: "percent", baseKobo: base.data, percentBps: bps };
    }
    let amountKobo: Kobo;
    try {
      amountKobo = depositAmount(spec);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        path: [v.basis === "amount" ? "amount" : "percent"],
        message: error instanceof DepositError ? error.message : "Check the amount.",
      });
      return z.NEVER;
    }
    return {
      contractId: v.contractId,
      record: {
        service: v.service,
        amountKobo,
        serviceType: v.serviceType,
        whtRateBps: v.whtRate ?? DEFAULT_WHT_BPS[v.serviceType as ServiceType],
        baseKobo: spec.kind === "percent" ? spec.baseKobo : null,
        percentBps: spec.kind === "percent" ? spec.percentBps : null,
        paidOn: null,
        statementLineId: null,
      } satisfies DepositRecord,
    };
  });

/** Prices a deposit invoice dated `day` (a one-day period), issued today. */
async function priceDeposit(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  contractId: string,
  day: string,
  today: string,
  record: DepositRecord,
  loaded?: DraftInputs,
): Promise<PricedDraft> {
  try {
    const inputs =
      loaded ??
      (await loadDraftInputs(ctx.supabase, ctx.organisationId, {
        contractId,
        period: { from: day, to: day },
        issueDate: today,
      }));
    const draft = computeDraft(inputs, {
      contractId,
      period: { from: day, to: day },
      issueDate: today,
      deposit: record,
    });
    return { draft, inputs, inputsSha256: draftSha256(draft) };
  } catch (error) {
    fromReadError(error);
  }
}

function depositPreview(priced: PricedDraft, lead: string): CapabilityPreview {
  const d = priced.draft;
  const t = d.totals;
  const contract = priced.inputs.contracts[0];
  return {
    summary: `${lead} "${d.lines[0]?.description ?? "Advance Deposit"}", ${money(t.subtotalKobo)} before VAT, ${money(t.totalKobo)} in all. It is a draft: post it from its page to give it a number. Nothing is sent.`,
    changes: [
      ...(contract ? [{ label: "Contract", after: contract.name }] : []),
      { label: "Deposit", after: money(t.subtotalKobo) },
      ...(d.vatTreatment === "not_registered"
        ? []
        : [{ label: vatLabel(d), after: money(t.vatKobo) }]),
      { label: "Total", after: money(t.totalKobo) },
      { label: "WHT the client deducts", after: money(t.expectedWhtKobo) },
    ],
  };
}

async function writeDeposit(
  ctx: Pick<MutationContext, "organisationId" | "userId">,
  priced: PricedDraft,
): Promise<{ invoiceId: string }> {
  const admin = createAdminSupabase({ channel: "web" });
  const { data, error } = await admin.rpc("create_deposit_invoice_draft", {
    p_organisation_id: ctx.organisationId,
    p_actor: ctx.userId,
    p_draft: draftPayload(
      priced.draft,
      priced.inputs,
      priced.inputsSha256,
      null,
    ) as unknown as Json,
  });
  if (error) fromInvoiceDbError(error);
  const id = ((data ?? {}) as { invoice_id?: string }).invoice_id;
  if (!id) throw new MutationError("failed", "The change was not saved.");
  return { invoiceId: id };
}

async function planDeposit(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof createDepositSchema>,
): Promise<PricedDraft> {
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  return priceDeposit(ctx, data.contractId, today, today, data.record);
}

export async function previewCreateDeposit(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof createDepositSchema>,
): Promise<CapabilityPreview> {
  return depositPreview(await planDeposit(ctx, data), "Drafts");
}

/** "New deposit invoice": a services company's advance deposit, as a draft. */
export const createDepositSpec: MutationSpec<typeof createDepositSchema, { invoiceId: string }> = {
  area: "invoices",
  schema: createDepositSchema,
  roles: INVOICE_DRAFTERS,
  run: async (ctx) => writeDeposit(ctx, await planDeposit(ctx, ctx.data)),
};

// ---------------------------------------------------------------------------
// Deposit for an unmatched statement credit (answer 7)
// ---------------------------------------------------------------------------

export const depositFromCreditSchema = z.object({
  statementLineId: uuid,
  contractId: uuid,
  service,
  serviceType: z.enum(SERVICE_TYPES, "Choose the service type."),
  whtRate,
});

const creditSchema = z.object({
  id: z.uuid(),
  amount_kobo: z.string().regex(/^\d{1,15}$/),
  value_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  direction: z.string(),
  status: z.string(),
});

/** The statement credit (as the person reads it: RLS and the Collections area). */
async function readCredit(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  statementLineId: string,
): Promise<{ id: string; amountKobo: Kobo; valueDate: string }> {
  const { data, error } = await ctx.supabase
    .from("bank_statement_lines")
    .select("id, amount_kobo::text, value_date, direction, status")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", statementLineId)
    .maybeSingle();
  if (error) fromInvoiceDbError(error);
  if (!data)
    throw new MutationError("invalid", "That statement line wasn't found. Reload the page.");
  const row = creditSchema.parse(data);
  if (row.direction !== "credit" || row.status !== "new") {
    throw new MutationError("invalid", "Only an unmatched credit takes a deposit invoice.");
  }
  return { id: row.id, amountKobo: BigInt(row.amount_kobo), valueDate: row.value_date };
}

/** What the client is expected to pay for a deposit of `amountKobo` (the invoice's own pattern). */
function expectedReceipt(inputs: DraftInputs, base: PricedDraft, amountKobo: Kobo): Kobo {
  const d = computeDraft(inputs, {
    contractId: base.draft.contractId,
    period: base.draft.period,
    issueDate: base.draft.issueDate,
    deposit: { ...(base.draft.deposit as DepositRecord), amountKobo },
  });
  const t = d.totals;
  return t.totalKobo - t.expectedWhtKobo - t.expectedVatWithheldKobo;
}

export interface CreditDepositPlan {
  priced: PricedDraft;
  receivedKobo: Kobo;
  /** Kobo of the credit the deposit's expected receipt leaves over (kept as the client's credit). */
  leftOverKobo: Kobo;
}

async function planDepositFromCredit(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof depositFromCreditSchema>,
): Promise<CreditDepositPlan> {
  const credit = await readCredit(ctx, data.statementLineId);
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const record: DepositRecord = {
    service: data.service,
    amountKobo: 1n,
    serviceType: data.serviceType,
    whtRateBps: data.whtRate ?? DEFAULT_WHT_BPS[data.serviceType],
    baseKobo: null,
    percentBps: null,
    paidOn: credit.valueDate,
    statementLineId: credit.id,
  };
  const probe = await priceDeposit(ctx, data.contractId, credit.valueDate, today, record);
  let found: { amountKobo: Kobo; exact: boolean };
  try {
    found = depositFromReceived(credit.amountKobo, (a) => expectedReceipt(probe.inputs, probe, a));
  } catch (error) {
    fromReadError(error);
  }
  const priced = await priceDeposit(
    ctx,
    data.contractId,
    credit.valueDate,
    today,
    { ...record, amountKobo: found.amountKobo },
    probe.inputs,
  );
  const t = priced.draft.totals;
  return {
    priced,
    receivedKobo: credit.amountKobo,
    leftOverKobo: credit.amountKobo - (t.totalKobo - t.expectedWhtKobo - t.expectedVatWithheldKobo),
  };
}

export async function previewDepositFromCredit(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof depositFromCreditSchema>,
): Promise<CapabilityPreview> {
  const plan = await planDepositFromCredit(ctx, data);
  const base = depositPreview(plan.priced, "Drafts");
  return {
    summary: `${base.summary} Dated the bank's value date, ${formatDate(plan.priced.draft.period.from)}. Once it is posted, record this payment against it in Collections.`,
    changes: [
      { label: "Received", after: money(plan.receivedKobo) },
      ...base.changes,
      ...(plan.leftOverKobo > 0n
        ? [{ label: "Left over as the client's credit", after: money(plan.leftOverKobo) }]
        : []),
    ],
  };
}

/** "Deposit for this payment" on an unmatched statement credit. Owner or Finance. */
export const depositFromCreditSpec: MutationSpec<
  typeof depositFromCreditSchema,
  { invoiceId: string }
> = {
  // Security review M1: it reads a statement credit and drafts an invoice, so both areas.
  area: ["collections", "invoices"],
  schema: depositFromCreditSchema,
  roles: DEPOSIT_FROM_CREDIT_ROLES,
  run: async (ctx) => writeDeposit(ctx, (await planDepositFromCredit(ctx, ctx.data)).priced),
};

// ---------------------------------------------------------------------------
// Deducting a deposit on a final invoice (answers 4 and 5)
// ---------------------------------------------------------------------------

export const addDeductionSchema = z.object({
  invoiceId: uuid,
  expectedSha: requiredSha,
  depositInvoiceId: uuid,
  /** Blank: everything left of the deposit. */
  amount: z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === "") return null;
      try {
        const kobo = parseNairaToKobo(v);
        if (kobo > 0n && kobo <= 100_000_000_000_000n) return kobo;
      } catch {
        // fall through
      }
      ctx.addIssue({
        code: "custom",
        message:
          "Enter the part of the deposit before VAT in naira, or leave it blank for all of it.",
      });
      return z.NEVER;
    }),
});

export const removeDeductionSchema = z.object({
  invoiceId: uuid,
  expectedSha: requiredSha,
  depositInvoiceId: uuid,
});

/** The draft as it is now (refused when stale) and with `change` applied to its deductions. */
async function deductionPlan(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  invoiceId: string,
  sha: string,
  change: (deductions: DeductionRecord[], deposits: DepositFacts[]) => DeductionRecord[],
) {
  const head = await draftHead(ctx, invoiceId, sha);
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const extras = await draftExtras(ctx, head.id);
  if (extras.deposit) {
    throw new MutationError(
      "invalid",
      "A deposit is deducted on a regular invoice, not on a deposit invoice.",
    );
  }
  const current = await repriceDraft(ctx, head, today, extras);
  if (current.inputsSha256 !== head.inputsSha256) {
    throw new MutationError(
      "invalid",
      "Something changed since this draft was made. Refresh it first, then change its lines.",
    );
  }
  const deposits = await loadContractDeposits(
    ctx.supabase,
    ctx.organisationId,
    head.contractId,
    head.id,
  ).catch(fromReadError);
  const next = await repriceDraft(ctx, head, today, {
    ...extras,
    deductions: change(extras.deductions, deposits),
  });
  return { head, current, next, deposits };
}

function deductionPreview(
  current: PricedDraft,
  next: PricedDraft,
  summary: string,
): CapabilityPreview {
  return {
    summary,
    changes: totalsChanges(
      {
        subtotalKobo: current.draft.totals.subtotalKobo,
        vatKobo: current.draft.totals.vatKobo,
        totalKobo: current.draft.totals.totalKobo,
        lines: current.draft.lines.length,
      },
      next.draft,
    ),
  };
}

function withDeduction(data: z.output<typeof addDeductionSchema>) {
  return (deductions: DeductionRecord[], deposits: DepositFacts[]): DeductionRecord[] => {
    if (deductions.some((d) => d.depositInvoiceId === data.depositInvoiceId)) {
      throw new MutationError(
        "invalid",
        "That deposit is already deducted on this draft. Remove it first to change the amount.",
      );
    }
    if (deductions.length >= 20) {
      throw new MutationError("invalid", "A draft deducts at most 20 deposits.");
    }
    const facts = deposits.find((f) => f.invoiceId === data.depositInvoiceId);
    if (!facts) {
      throw new MutationError("invalid", "That deposit isn't a posted deposit of this contract.");
    }
    // Money review M2: only what the client has paid of it is deducted; blank means all of that.
    const amountKobo = data.amount ?? facts.deductibleKobo;
    if (amountKobo > facts.availableKobo) {
      throw new MutationError(
        "invalid",
        `Only ${money(facts.availableKobo)} of ${facts.number} is left to deduct.`,
      );
    }
    if (amountKobo <= 0n || amountKobo > facts.deductibleKobo) {
      throw new MutationError(
        "invalid",
        facts.deductibleKobo > 0n
          ? `Only ${money(facts.deductibleKobo)} of ${facts.number} is paid and left to deduct. Record the rest of its payment first, or deduct less.`
          : unpaidMessage(facts.number),
      );
    }
    return [...deductions, { depositInvoiceId: data.depositInvoiceId, amountKobo }];
  };
}

export async function previewAddDeduction(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof addDeductionSchema>,
): Promise<CapabilityPreview> {
  const { current, next, deposits } = await deductionPlan(
    ctx,
    data.invoiceId,
    data.expectedSha,
    withDeduction(data),
  );
  const facts = deposits.find((f) => f.invoiceId === data.depositInvoiceId);
  const line = next.draft.lines.find(
    (l) =>
      l.unit === "deposit_deduction" &&
      l.sources.some(
        (s) => s.kind === "deposit_deduction" && s.depositInvoiceId === data.depositInvoiceId,
      ),
  );
  const amount = line ? -line.amountKobo : 0n;
  return deductionPreview(
    current,
    next,
    `Deducts ${money(amount)} of ${facts?.number ?? "the deposit"} before VAT: VAT is charged on the balance only, and the total becomes ${money(next.draft.totals.totalKobo)}.`,
  );
}

/** "Deduct a deposit" on a regular draft of the deposit's contract. */
export const addDeductionSpec: MutationSpec<typeof addDeductionSchema, { invoiceId: string }> = {
  area: "invoices",
  schema: addDeductionSchema,
  roles: INVOICE_DRAFTERS,
  run: async (ctx) => {
    const { head, next } = await deductionPlan(
      ctx,
      ctx.data.invoiceId,
      ctx.data.expectedSha,
      withDeduction(ctx.data),
    );
    return writeRefresh(ctx, head, next, "deposit_deducted");
  },
};

function withoutDeduction(depositInvoiceId: string) {
  return (deductions: DeductionRecord[]): DeductionRecord[] => {
    if (!deductions.some((d) => d.depositInvoiceId === depositInvoiceId)) {
      throw new MutationError("invalid", "That deduction wasn't found. Reload the page.");
    }
    return deductions.filter((d) => d.depositInvoiceId !== depositInvoiceId);
  };
}

export async function previewRemoveDeduction(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof removeDeductionSchema>,
): Promise<CapabilityPreview> {
  const { current, next } = await deductionPlan(
    ctx,
    data.invoiceId,
    data.expectedSha,
    withoutDeduction(data.depositInvoiceId),
  );
  return deductionPreview(
    current,
    next,
    `Removes the deposit deduction: the total becomes ${money(next.draft.totals.totalKobo)}.`,
  );
}

/** Removes a deposit deduction from a draft. */
export const removeDeductionSpec: MutationSpec<
  typeof removeDeductionSchema,
  { invoiceId: string }
> = {
  area: "invoices",
  schema: removeDeductionSchema,
  roles: INVOICE_DRAFTERS,
  run: async (ctx) => {
    const { head, next } = await deductionPlan(
      ctx,
      ctx.data.invoiceId,
      ctx.data.expectedSha,
      withoutDeduction(ctx.data.depositInvoiceId),
    );
    return writeRefresh(ctx, head, next, "deposit_deduction_removed");
  },
};

// ---------------------------------------------------------------------------
// Previews in the registry's shape
// ---------------------------------------------------------------------------

export const createDepositPreview: PreviewFn<typeof createDepositSchema> = (ctx) =>
  previewCreateDeposit(ctx, ctx.data);
export const depositFromCreditPreview: PreviewFn<typeof depositFromCreditSchema> = (ctx) =>
  previewDepositFromCredit(ctx, ctx.data);
export const addDeductionPreview: PreviewFn<typeof addDeductionSchema> = (ctx) =>
  previewAddDeduction(ctx, ctx.data);
export const removeDeductionPreview: PreviewFn<typeof removeDeductionSchema> = (ctx) =>
  previewRemoveDeduction(ctx, ctx.data);
