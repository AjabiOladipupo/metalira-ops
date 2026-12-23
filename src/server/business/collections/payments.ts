import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { entryText } from "@/lib/billing/hand-payments";
import { proposeCredits, type MatchProposal } from "@/lib/billing/matching";
import { formatInvoiceNumber } from "@/lib/billing/numbers";
import { settle, settlementLabel, whtVarianceText } from "@/lib/billing/settlement";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira, parseNairaToKobo, toKobo, type Kobo } from "@/lib/money";
import type { ManagerRole } from "@/lib/roles";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Json } from "@/types/db";

import {
  loadClientCredit,
  loadInvoiceBalances,
  loadMatchClients,
  loadMatchInputsAsSystem,
  loadOpenInvoices,
  loadPayments,
  loadWaitingCredits,
  type InvoiceBalance,
} from "./payments-data";
import { onPaymentsConfirmed } from "./receipt-hook";

/**
 * Matching, payments and client credit (slice 6.5; docs/PHASE_6.md decisions 10, 11, 14, 15 and
 * 18). A payment records a credit already on the company's own bank statement; Metalira never
 * moves the money (CLAUDE.md rule 6).
 *
 * - `matchStatementCredits`: the server's step after an import commits. It scores every waiting
 *   credit with the matcher (src/lib/billing/matching.ts), stores the proposals with the secret
 *   key, then confirms exact matches as the system (`auto_confirm_payments`, which re-checks the
 *   rule in SQL), and scores again with the new balances. It never fails the import.
 * - People (owner, Finance) Accept or Change a proposal (`confirmPaymentSpec`), keep a credit as
 *   the client's credit, allocate money a reversal put back, reverse an allocation with a reason,
 *   and apply a client's credit to an invoice. The database checks every invariant.
 *
 * Personal data (rule 9): narrations name payers and may hold account numbers. They never reach a
 * log, an error message, a preview, a proposal or audit_log.
 */

/** Owner and Finance confirm, change and reverse payments (as they import statements). */
export const PAYMENT_EDITORS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];

/** Up to this many invoices in one Change form. */
export const MAX_ALLOCATION_ROWS = 5;

const reload = "Reload the page and try again";

type Client = MutationContext["supabase"];
type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const reasonText = z
  .string()
  .trim()
  .max(500, "Say why in up to 500 characters")
  .refine((v) => !/[\u0000-\u001f\u007f-\u009f<>]/.test(v), "Use letters, numbers and spaces")
  .refine(
    (v) => !/[0-9]{10}/.test(v.replace(/[\s.\-/]/g, "")),
    "Leave account numbers out of the reason",
  );

export const requiredReason = reasonText.pipe(z.string().min(1, "Say why"));
export const optionalReason = z
  .optional(reasonText)
  .transform((v) => (v && v.length > 0 ? v : null));

export const optionalUuid = z
  .union([z.uuid(reload), z.literal("")])
  .optional()
  .transform((v) => (v ? v : null));

/** Naira typed by a person (or filled in from a proposal): "417,780.00"; empty is ₦0. */
export const naira = z
  .string()
  .optional()
  .transform((v, ctx): Kobo => {
    if (v === undefined || v.trim() === "") return 0n;
    try {
      const k = parseNairaToKobo(v);
      if (k >= 0n && k <= 100_000_000_000_000n) return k;
    } catch {
      // fall through
    }
    ctx.addIssue({ code: "custom", message: "Enter an amount in naira, ₦0 or more." });
    return z.NEVER;
  });

// Up to MAX_ALLOCATION_ROWS invoice rows, spelled out so the schema's type stays plain.
export const rowShape = {
  invoice1: optionalUuid,
  amount1: naira,
  wht1: naira,
  vat1: naira,
  invoice2: optionalUuid,
  amount2: naira,
  wht2: naira,
  vat2: naira,
  invoice3: optionalUuid,
  amount3: naira,
  wht3: naira,
  vat3: naira,
  invoice4: optionalUuid,
  amount4: naira,
  wht4: naira,
  vat4: naira,
  invoice5: optionalUuid,
  amount5: naira,
  wht5: naira,
  vat5: naira,
};

export type RowFields = { [K in keyof typeof rowShape]: z.output<(typeof rowShape)[K]> };

export interface AllocationInput {
  invoiceId: string;
  amountKobo: Kobo;
  whtKobo: Kobo;
  vatWithheldKobo: Kobo;
}

export function rowsOf(v: RowFields): AllocationInput[] {
  const rows = [
    [v.invoice1, v.amount1, v.wht1, v.vat1],
    [v.invoice2, v.amount2, v.wht2, v.vat2],
    [v.invoice3, v.amount3, v.wht3, v.vat3],
    [v.invoice4, v.amount4, v.wht4, v.vat4],
    [v.invoice5, v.amount5, v.wht5, v.vat5],
  ] as const;
  return rows.flatMap(([invoiceId, amountKobo, whtKobo, vatWithheldKobo]) =>
    invoiceId ? [{ invoiceId, amountKobo, whtKobo, vatWithheldKobo }] : [],
  );
}

export const confirmPaymentSchema = z
  .object({
    lineId: z.uuid(reload),
    clientId: optionalUuid,
    creditKept: naira,
    reason: optionalReason,
    ...rowShape,
  })
  .transform((v) => ({
    lineId: v.lineId,
    clientId: v.clientId,
    creditKeptKobo: v.creditKept,
    reason: v.reason,
    allocations: rowsOf(v),
  }))
  .refine((v) => v.allocations.length > 0 || v.creditKeptKobo > 0n, {
    message: "Choose an invoice, or keep the money as credit",
    path: ["invoice1"],
  })
  .refine((v) => new Set(v.allocations.map((a) => a.invoiceId)).size === v.allocations.length, {
    message: "Choose each invoice once",
    path: ["invoice1"],
  })
  .refine((v) => v.allocations.every((a) => a.amountKobo > 0n), {
    message: "Allocate an amount above ₦0 to each invoice",
    path: ["amount1"],
  });

export const keepAsCreditSchema = z.object({
  lineId: z.uuid(reload),
  clientId: z.uuid("Choose the client who paid"),
  reason: requiredReason,
});

export const allocatePaymentSchema = z
  .object({
    paymentId: z.uuid(reload),
    creditKept: naira,
    reason: optionalReason,
    ...rowShape,
  })
  .transform((v) => ({
    paymentId: v.paymentId,
    creditKeptKobo: v.creditKept,
    reason: v.reason,
    allocations: rowsOf(v),
  }))
  .refine((v) => v.allocations.length > 0 || v.creditKeptKobo > 0n, {
    message: "Choose an invoice, or keep the money as credit",
    path: ["invoice1"],
  })
  .refine((v) => v.allocations.every((a) => a.amountKobo > 0n), {
    message: "Allocate an amount above ₦0 to each invoice",
    path: ["amount1"],
  });

export const reverseAllocationSchema = z.object({
  allocationId: z.uuid(reload),
  reason: requiredReason,
});

export const applyCreditSchema = z.object({
  clientId: z.uuid(reload),
  invoiceId: z.uuid("Choose the invoice"),
  amount: naira.refine((v) => v > 0n, "Enter an amount above ₦0"),
  reason: optionalReason,
});

export function allocationsJson(rows: readonly AllocationInput[]): Json {
  return rows.map((a) => ({
    invoice_id: a.invoiceId,
    amount_kobo: a.amountKobo.toString(),
    wht_kobo: a.whtKobo.toString(),
    vat_withheld_kobo: a.vatWithheldKobo.toString(),
  }));
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/** Database refusals in plain English (the messages carry no narration). */
export function fromPaymentDbError(error: Pick<PostgrestError, "code" | "message">): never {
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Your role can't confirm payments. The owner or Finance does.",
    );
  }
  if (error.code === "P0002") throw new MutationError("invalid", `${error.message} ${reload}.`);
  // MLCXB: a reversal that would undo what a credit note released (slice 6.7). MLCXD: a reversal
  // of an allocation a standing WHT credit note covers, MLRT7: more than 50 invoices on one
  // payment's receipt (slice 6.10). MLCXE: a reversal of an allocation a standing proof of VAT
  // withheld covers (slice AC.1).
  if (
    /^MLMA[1-9A-D]$/.test(error.code) ||
    // Slice 13.8: payments entered by hand.
    /^MLHE[0-9ACD]$/.test(error.code) ||
    error.code === "MLCXB" ||
    error.code === "MLCXD" ||
    error.code === "MLCXE" ||
    error.code === "MLRT7" ||
    error.code === "22023"
  ) {
    // The code rides on the cause (tests and logs read it); the message is plain English.
    throw new MutationError("invalid", error.message, {}, { cause: { code: error.code } });
  }
  throw new Error(`Database refused the change (${error.code})`);
}

// ---------------------------------------------------------------------------
// The server's matching step
// ---------------------------------------------------------------------------

function proposalJson(lineId: string, p: MatchProposal) {
  return {
    line_id: lineId,
    level: p.level,
    reason: p.reason,
    candidates: p.candidates.map((c) => ({ invoice_id: c.invoiceId, pattern: c.pattern })),
    allocations: p.allocations
      ? p.allocations.map((a) => ({
          invoice_id: a.invoiceId,
          amount_kobo: a.amountKobo.toString(),
          wht_kobo: a.whtKobo.toString(),
          vat_withheld_kobo: a.vatWithheldKobo.toString(),
        }))
      : null,
    credit_kept_kobo: p.creditKeptKobo.toString(),
    client_id: p.clientId,
  };
}

/**
 * Scores every waiting credit of the company and stores the proposals that changed (the secret
 * key). Read with the signed-in user's client (owner or Finance). Returns the proposals by line.
 */
export async function refreshMatchProposals(
  supabase: Client,
  organisationId: string,
  options: {
    beforeAutoConfirm?: boolean;
    /** `supabase` is the secret-key client (slice 12.0, billing switched on again). */
    asSystem?: boolean;
  } = {},
): Promise<Map<string, MatchProposal>> {
  const today = lagosToday();
  // Suspected duplicates count as waiting credits, as the SQL rule counts them (money review L5),
  // but only new lines get a proposal.
  const [all, system, own] = await Promise.all([
    loadWaitingCredits(supabase, organisationId, { includeSuspected: true }),
    options.asSystem ? loadMatchInputsAsSystem(supabase, organisationId) : null,
    options.asSystem ? [] : loadMatchClients(supabase, organisationId),
  ]);
  const clients = system?.clients ?? own;
  const lines = all.filter((l) => l.status === "new");
  if (lines.length === 0) return new Map();
  const invoices =
    system?.invoices ?? (await loadOpenInvoices(supabase, organisationId, today, clients));
  const scored = proposeCredits(
    all.map((l) => ({ id: l.id, amountKobo: l.amountKobo, narration: l.narration })),
    invoices,
    clients,
  );
  const proposals = new Map<string, MatchProposal>();
  for (const l of lines) {
    const p = scored.get(l.id)!;
    // Outside the step just before auto-confirmation, a credit still waiting wasn't confirmed by
    // the SQL rule: it is a suggestion for a person, never labelled exact.
    proposals.set(
      l.id,
      p.level === "exact" && !options.beforeAutoConfirm
        ? {
            ...p,
            level: "high",
            reason: `Amount and number match ${p.candidates
              .map((c) => formatInvoiceNumber(c.numberValue))
              .join(", ")}. It wasn't confirmed automatically: check it before accepting.`,
          }
        : p,
    );
  }
  const { error } = await createAdminSupabase().rpc("record_match_proposals", {
    p_organisation_id: organisationId,
    p_proposals: [...proposals].map(([id, p]) => proposalJson(id, p)) as unknown as Json,
  });
  if (error) throw new Error(`Could not store the match proposals (${error.code})`);
  return proposals;
}

/**
 * After Clients and billing is switched on again, by the company or by Metalira support (slice 12.0):
 * every waiting statement credit is compared with the open invoices as they are now, so Suggested
 * isn't out of date. Nothing is confirmed: a person accepts each. It reads with the secret key, because
 * an admin doesn't read statement lines and support reads nothing of a company's, and nothing of it is
 * returned. A failure is logged by name and changes nothing.
 */
export async function refreshProposalsAfterSwitchOn(organisationId: string): Promise<void> {
  try {
    await refreshMatchProposals(createAdminSupabase(), organisationId, { asSystem: true });
  } catch (error) {
    console.error(
      "payment_matching.switch_on_failed:",
      error instanceof Error ? error.name : "unknown",
    );
  }
}

export interface CreditMatchResult {
  /** Payments the server confirmed with nobody touching them. */
  confirmed: number;
  /** Credits of the import waiting in Suggested. */
  suggested: number;
  /** Credits of the import with nothing to suggest. */
  unmatched: number;
}

/**
 * The server's step after an import commits: propose, confirm exact matches as the system, then
 * propose again with the new balances. Never fails the import: a failure leaves every credit for a
 * person, and only the error's name is logged.
 */
export async function matchStatementCredits(
  supabase: Client,
  organisationId: string,
  importId: string,
): Promise<CreditMatchResult> {
  const result: CreditMatchResult = { confirmed: 0, suggested: 0, unmatched: 0 };
  try {
    await refreshMatchProposals(supabase, organisationId, { beforeAutoConfirm: true });
    const { data, error } = await createAdminSupabase().rpc("auto_confirm_payments", {
      p_organisation_id: organisationId,
      p_import_id: importId,
    });
    if (error) {
      console.error("payment_matching.auto_failed:", error.code);
    } else {
      const r = (data ?? {}) as { confirmed?: number; payment_ids?: string[] };
      const ids = Array.isArray(r.payment_ids) ? r.payment_ids : [];
      result.confirmed = Number(r.confirmed ?? ids.length);
      if (ids.length > 0) await onPaymentsConfirmed(organisationId, ids);
    }
    const proposals = await refreshMatchProposals(supabase, organisationId);
    const { data: lines } = await supabase
      .from("bank_statement_lines")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("import_id", importId)
      .eq("direction", "credit")
      .eq("status", "new");
    for (const l of lines ?? []) {
      const p = proposals.get(l.id);
      if (!p || p.level === "none") result.unmatched += 1;
      else result.suggested += 1;
    }
  } catch (error) {
    console.error("payment_matching.failed:", error instanceof Error ? error.name : "unknown");
  }
  return result;
}

/** After a person's decision: store fresh proposals; never fails the decision. */
export async function afterDecision(ctx: Ctx, paymentIds: readonly string[]) {
  try {
    if (paymentIds.length > 0) await onPaymentsConfirmed(ctx.organisationId, paymentIds);
    await refreshMatchProposals(ctx.supabase, ctx.organisationId);
  } catch (error) {
    console.error(
      "payment_matching.refresh_failed:",
      error instanceof Error ? error.name : "unknown",
    );
  }
}

// ---------------------------------------------------------------------------
// Previews: the invoice balances before and after
// ---------------------------------------------------------------------------

export async function creditLineOrRefuse(ctx: Ctx, lineId: string) {
  const { data, error } = await ctx.supabase
    .from("bank_statement_lines")
    .select("id, direction, status, value_date, amount_kobo::text")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", lineId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the statement line (${error.code})`);
  if (!data || data.direction !== "credit") {
    throw new MutationError("invalid", `That credit wasn't found. ${reload}.`);
  }
  if (data.status !== "new") {
    throw new MutationError("invalid", `That credit isn't waiting for a match. ${reload}.`);
  }
  return { valueDate: data.value_date, amountKobo: toKobo(data.amount_kobo) };
}

/**
 * Each invoice's balance before and after the allocations (pure; the confirm step's rows). Exported
 * for Lira's payment cards (role parity Finance), which show the same rows.
 */
export function balanceChanges(
  rows: readonly AllocationInput[],
  balances: ReadonlyMap<string, InvoiceBalance>,
  today: string,
  sign: 1n | -1n,
): { label: string; before: string; after: string }[] {
  return rows.map((a) => {
    const b = balances.get(a.invoiceId);
    if (!b) throw new MutationError("invalid", `That invoice isn't open to a payment. ${reload}.`);
    const settled = sign * (a.amountKobo + a.whtKobo + a.vatWithheldKobo);
    if (settled > b.outstandingKobo) {
      throw new MutationError("invalid", `That is more than ${b.number} still owes.`);
    }
    const after = settle(
      {
        totalKobo: b.totalKobo,
        paidKobo: b.paidKobo + sign * a.amountKobo,
        whtRecordedKobo: b.whtRecordedKobo + sign * a.whtKobo,
        vatWithheldKobo: b.vatWithheldKobo + sign * a.vatWithheldKobo,
        creditedKobo: b.creditedKobo,
        releasedKobo: b.releasedKobo,
        expectedWhtKobo: b.expectedWhtKobo,
        clientDeductsWht: b.clientDeductsWht,
        dueDate: b.dueDate,
      },
      today,
    );
    const withheld = [
      a.whtKobo > 0n ? `${formatNaira(a.whtKobo)} WHT` : null,
      a.vatWithheldKobo > 0n ? `${formatNaira(a.vatWithheldKobo)} VAT withheld` : null,
    ].filter(Boolean);
    const variance =
      after.whtVarianceKobo !== null ? ` · ${whtVarianceText(after.whtVarianceKobo)}` : "";
    return {
      label: b.number,
      before: `${settlementLabel(b.settlement)} · ${formatNaira(b.outstandingKobo)} due`,
      after: `${settlementLabel(after)} · ${formatNaira(after.outstandingKobo)} due${withheld.length ? ` · ${withheld.join(", ")} recorded` : ""}${variance}`,
    };
  });
}

const BY_HAND = "Entered by hand";

/**
 * Slice 13.8: what was entered by hand for these clients that no bank credit is linked to, in words.
 * Named before cash of another amount is passed by (`cash`), and before money is kept as the client's
 * credit while an invoice reads paid by money nobody has seen (`any`). The database stops a credit that
 * may be the same money; this only tells.
 */
async function enteredByHand(
  ctx: Ctx,
  clientIds: readonly string[],
  which: "cash" | "any",
): Promise<string | null> {
  const lists = await Promise.all(
    [...new Set(clientIds)].map((clientId) =>
      loadPayments(ctx.supabase, ctx.organisationId, { clientId, kind: "open" }),
    ),
  );
  const entries = lists.flat().filter((p) => which === "any" || p.method === "cash");
  if (entries.length === 0) return null;
  const shown = entries
    .slice(0, 3)
    .map((p) =>
      entryText({ method: p.method ?? "transfer", amountKobo: p.amountKobo, paidOn: p.paidOn }),
    );
  const more = entries.length > 3 ? ` and ${entries.length - 3} more` : "";
  return `${shown.join(", ")}${more}, not on a bank statement. If this is that money, stop and settle that entry on Money in first`;
}

export async function previewConfirmPayment(
  ctx: Ctx,
  data: z.output<typeof confirmPaymentSchema>,
): Promise<CapabilityPreview> {
  const today = lagosToday();
  const line = await creditLineOrRefuse(ctx, data.lineId);
  const balances = new Map(
    (
      await loadInvoiceBalances(ctx.supabase, ctx.organisationId, {
        today,
        invoiceIds: data.allocations.map((a) => a.invoiceId),
      })
    ).map((b) => [b.invoiceId, b]),
  );
  const allocated = data.allocations.reduce((s, a) => s + a.amountKobo, 0n);
  if (allocated + data.creditKeptKobo !== line.amountKobo) {
    throw new MutationError(
      "invalid",
      `The amounts add up to ${formatNaira(allocated + data.creditKeptKobo)}; the credit is ${formatNaira(line.amountKobo)}.`,
    );
  }
  const changes = balanceChanges(data.allocations, balances, today, 1n);
  if (data.creditKeptKobo > 0n) {
    changes.push({
      label: "Client credit",
      before: "",
      after: `${formatNaira(data.creditKeptKobo)} kept`,
    });
  }
  const byHand = await enteredByHand(
    ctx,
    [...(data.clientId ? [data.clientId] : []), ...[...balances.values()].map((b) => b.clientId)],
    data.creditKeptKobo > 0n ? "any" : "cash",
  );
  if (byHand) changes.push({ label: BY_HAND, before: "", after: byHand });
  return {
    summary: `Records the ${formatNaira(line.amountKobo)} credit of ${formatDate(line.valueDate)} as a payment${
      data.allocations.length
        ? ` for ${changes
            .filter((c) => c.label !== "Client credit" && c.label !== BY_HAND)
            .map((c) => c.label)
            .join(", ")}`
        : ""
    }${data.creditKeptKobo > 0n ? `, ${formatNaira(data.creditKeptKobo)} kept as credit` : ""}.`,
    changes: changes.map((c) => (c.before ? c : { label: c.label, after: c.after })),
  };
}

export async function previewKeepAsCredit(
  ctx: Ctx,
  data: z.output<typeof keepAsCreditSchema>,
): Promise<CapabilityPreview> {
  const line = await creditLineOrRefuse(ctx, data.lineId);
  const credit = (await loadClientCredit(ctx.supabase, ctx.organisationId, data.clientId)).get(
    data.clientId,
  );
  const before = credit ?? 0n;
  const byHand = await enteredByHand(ctx, [data.clientId], "any");
  return {
    summary: `Keeps the ${formatNaira(line.amountKobo)} credit of ${formatDate(line.valueDate)} as the client's credit.`,
    changes: [
      {
        label: "Client credit",
        before: formatNaira(before),
        after: formatNaira(before + line.amountKobo),
      },
      ...(byHand ? [{ label: BY_HAND, after: byHand }] : []),
    ],
  };
}

export async function previewAllocatePayment(
  ctx: Ctx,
  data: z.output<typeof allocatePaymentSchema>,
): Promise<CapabilityPreview> {
  const today = lagosToday();
  const [payment] = await loadPayments(ctx.supabase, ctx.organisationId, {
    paymentIds: [data.paymentId],
  });
  if (!payment) throw new MutationError("invalid", `That payment wasn't found. ${reload}.`);
  const allocated = data.allocations.reduce((s, a) => s + a.amountKobo, 0n);
  if (allocated + data.creditKeptKobo > payment.unallocatedKobo) {
    throw new MutationError(
      "invalid",
      `The payment has ${formatNaira(payment.unallocatedKobo)} left to allocate.`,
    );
  }
  const balances = new Map(
    (
      await loadInvoiceBalances(ctx.supabase, ctx.organisationId, {
        today,
        invoiceIds: data.allocations.map((a) => a.invoiceId),
      })
    ).map((b) => [b.invoiceId, b]),
  );
  const changes: CapabilityPreview["changes"] = balanceChanges(
    data.allocations,
    balances,
    today,
    1n,
  );
  if (data.creditKeptKobo > 0n) {
    changes.push({ label: "Client credit", after: `${formatNaira(data.creditKeptKobo)} kept` });
    const byHand = await enteredByHand(ctx, [payment.clientId], "any");
    if (byHand) changes.push({ label: BY_HAND, after: byHand });
  }
  return {
    summary: `Allocates ${formatNaira(allocated + data.creditKeptKobo)} of the payment's ${formatNaira(payment.unallocatedKobo)} left to allocate.`,
    changes,
  };
}

export async function previewReverseAllocation(
  ctx: Ctx,
  data: z.output<typeof reverseAllocationSchema>,
): Promise<CapabilityPreview> {
  const today = lagosToday();
  const { data: row, error } = await ctx.supabase
    .from("payment_allocations")
    .select(
      "id, entry, source, invoice_id, amount_kobo::text, wht_kobo::text, vat_withheld_kobo::text",
    )
    .eq("organisation_id", ctx.organisationId)
    .eq("id", data.allocationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the allocation (${error.code})`);
  if (!row || row.entry !== "allocation") {
    throw new MutationError("invalid", `That allocation wasn't found. ${reload}.`);
  }
  const { count } = await ctx.supabase
    .from("payment_allocations")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", ctx.organisationId)
    .eq("reverses_id", row.id);
  if ((count ?? 0) > 0) {
    throw new MutationError("invalid", `That allocation was already reversed. ${reload}.`);
  }
  const balances = new Map(
    (
      await loadInvoiceBalances(ctx.supabase, ctx.organisationId, {
        today,
        invoiceIds: [row.invoice_id],
      })
    ).map((b) => [b.invoiceId, b]),
  );
  const alloc: AllocationInput = {
    invoiceId: row.invoice_id,
    amountKobo: toKobo(row.amount_kobo),
    whtKobo: toKobo(row.wht_kobo),
    vatWithheldKobo: toKobo(row.vat_withheld_kobo),
  };
  const changes: CapabilityPreview["changes"] = balanceChanges([alloc], balances, today, -1n);
  changes.push(
    row.source === "credit"
      ? { label: "Client credit", after: `${formatNaira(alloc.amountKobo)} back to credit` }
      : { label: "Payment", after: `${formatNaira(alloc.amountKobo)} back to allocate again` },
  );
  return {
    summary: `Reverses ${formatNaira(alloc.amountKobo)} allocated to ${changes[0]!.label}${alloc.whtKobo > 0n ? `, with its ${formatNaira(alloc.whtKobo)} WHT` : ""}.`,
    changes,
  };
}

export async function previewApplyCredit(
  ctx: Ctx,
  data: z.output<typeof applyCreditSchema>,
): Promise<CapabilityPreview> {
  const today = lagosToday();
  const credit =
    (await loadClientCredit(ctx.supabase, ctx.organisationId, data.clientId)).get(data.clientId) ??
    0n;
  if (data.amount > credit) {
    throw new MutationError("invalid", `The client has ${formatNaira(credit)} of credit.`);
  }
  const balances = new Map(
    (
      await loadInvoiceBalances(ctx.supabase, ctx.organisationId, {
        today,
        invoiceIds: [data.invoiceId],
        clientId: data.clientId,
      })
    ).map((b) => [b.invoiceId, b]),
  );
  const changes: CapabilityPreview["changes"] = balanceChanges(
    [{ invoiceId: data.invoiceId, amountKobo: data.amount, whtKobo: 0n, vatWithheldKobo: 0n }],
    balances,
    today,
    1n,
  );
  changes.push({
    label: "Client credit",
    before: formatNaira(credit),
    after: formatNaira(credit - data.amount),
  });
  return {
    summary: `Applies ${formatNaira(data.amount)} of the client's credit to ${changes[0]!.label}.`,
    changes,
  };
}

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

export const confirmPaymentSpec: MutationSpec<typeof confirmPaymentSchema, { paymentId: string }> =
  {
    area: "collections",
    schema: confirmPaymentSchema,
    roles: PAYMENT_EDITORS,
    run: async (ctx) => {
      const { supabase, organisationId, data } = ctx;
      const { data: paymentId, error } = await supabase.rpc("confirm_payment", {
        p_organisation_id: organisationId,
        p_line_id: data.lineId,
        // A payment with nothing allocated names its client; otherwise the invoices do.
        p_client_id: data.clientId as string,
        p_allocations: allocationsJson(data.allocations),
        p_credit_kept_kobo: data.creditKeptKobo.toString(),
        ...(data.reason ? { p_reason: data.reason } : {}),
      });
      if (error) fromPaymentDbError(error);
      await afterDecision(ctx, [paymentId!]);
      return { paymentId: paymentId! };
    },
  };

export const keepAsCreditSpec: MutationSpec<typeof keepAsCreditSchema, { paymentId: string }> = {
  area: "collections",
  schema: keepAsCreditSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const { data: paymentId, error } = await supabase.rpc("keep_as_credit", {
      p_organisation_id: organisationId,
      p_line_id: data.lineId,
      p_client_id: data.clientId,
      p_reason: data.reason,
    });
    if (error) fromPaymentDbError(error);
    await afterDecision(ctx, [paymentId!]);
    return { paymentId: paymentId! };
  },
};

export const allocatePaymentSpec: MutationSpec<
  typeof allocatePaymentSchema,
  { paymentId: string }
> = {
  area: "collections",
  schema: allocatePaymentSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const { error } = await supabase.rpc("allocate_payment", {
      p_organisation_id: organisationId,
      p_payment_id: data.paymentId,
      p_allocations: allocationsJson(data.allocations),
      p_credit_kept_kobo: data.creditKeptKobo.toString(),
      ...(data.reason ? { p_reason: data.reason } : {}),
    });
    if (error) fromPaymentDbError(error);
    await afterDecision(ctx, [data.paymentId]);
    return { paymentId: data.paymentId };
  },
};

export const reverseAllocationSpec: MutationSpec<
  typeof reverseAllocationSchema,
  { reversalId: string }
> = {
  area: "collections",
  schema: reverseAllocationSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const { data: reversalId, error } = await supabase.rpc("reverse_allocation", {
      p_organisation_id: organisationId,
      p_allocation_id: data.allocationId,
      p_reason: data.reason,
    });
    if (error) fromPaymentDbError(error);
    // Slice 6.6: a reversal may issue a replacement receipt for what the payment still pays.
    const { data: rev } = await supabase
      .from("payment_allocations")
      .select("payment_id")
      .eq("organisation_id", organisationId)
      .eq("id", reversalId!)
      .maybeSingle();
    await afterDecision(ctx, rev?.payment_id ? [rev.payment_id] : []);
    return { reversalId: reversalId! };
  },
};

export const applyCreditSpec: MutationSpec<typeof applyCreditSchema, { allocationId: string }> = {
  area: "collections",
  schema: applyCreditSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const { data: allocationId, error } = await supabase.rpc("apply_client_credit", {
      p_organisation_id: organisationId,
      p_client_id: data.clientId,
      p_invoice_id: data.invoiceId,
      p_amount_kobo: data.amount.toString(),
      ...(data.reason ? { p_reason: data.reason } : {}),
    });
    if (error) fromPaymentDbError(error);
    await afterDecision(ctx, []);
    return { allocationId: allocationId! };
  },
};
