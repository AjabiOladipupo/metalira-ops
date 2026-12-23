import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { settlementLabel } from "@/lib/billing/settlement";
import { whtAwaitedByClient, type WhtAwaited } from "@/lib/billing/wht-awaited";
import {
  contractsEndingSoon,
  ENDING_SOON_MAX_DAYS,
  type ContractsEnding,
} from "@/lib/contracts-ending";
import type { ReadContext } from "@/server/capabilities/types";
import { loadWhtTracker } from "@/server/business/collections/credit-notes-data";
import { loadVatProofTracker } from "@/server/business/collections/vat-proofs-data";
import {
  loadClientNames,
  loadInvoiceBalances,
  type InvoiceBalance,
} from "@/server/business/collections/payments-data";
import { listContracts, organisationToday } from "@/server/business/contracts-data";
import { MutationError } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { matchClient } from "./client-match";
import { LiraReadError } from "./rows";

/**
 * Three of L2.10's reads (docs/LIRA.md "L2.10 More reads"), each from a loader the screens use,
 * with the person's own client under RLS:
 *
 * - `contracts.ending_soon` (decision 12): live contracts ending in the next N days.
 * - `wht.summary` (decision 26): WHT awaited by client, from the WHT tracker (6.7).
 * - `payments.short_explain` (decision 26): why an invoice was paid short, every figure from
 *   `invoice_balances` (the SQL twin of `private.invoice_outstanding`), as the invoice page shows
 *   them. Lira never adds them up.
 *
 * Money leaves here as whole-kobo text; the dispatcher formats it once (../clean.ts).
 */

type Client = SupabaseClient<Database>;

// ---------------------------------------------------------------------------
// contracts.ending_soon
// ---------------------------------------------------------------------------

export const endingSoonInput = z.object({
  days: z
    .number()
    .int()
    .min(1)
    .max(ENDING_SOON_MAX_DAYS)
    .optional()
    .describe(
      "How many days ahead (1 to 180, default 60). 'Before February' is the days to 31 Jan.",
    ),
});

export async function contractsEndingRead(
  ctx: ReadContext,
  input: z.input<typeof endingSoonInput>,
  deps: {
    today?: typeof organisationToday;
    contracts?: typeof listContracts;
    names?: typeof loadClientNames;
  } = {},
): Promise<ContractsEnding> {
  const { days } = endingSoonInput.parse(input ?? {});
  const today = await (deps.today ?? organisationToday)(ctx.supabase, ctx.organisationId);
  const [rows, names] = await Promise.all([
    (deps.contracts ?? listContracts)(ctx.supabase, ctx.organisationId),
    (deps.names ?? loadClientNames)(ctx.supabase, ctx.organisationId),
  ]);
  return contractsEndingSoon(rows, (id) => names.get(id) ?? "Client", today, days);
}

// ---------------------------------------------------------------------------
// wht.summary
// ---------------------------------------------------------------------------

export interface WhtSummary extends WhtAwaited {
  /** The tracker's own totals, every standing allocation with WHT. */
  deductedKobo: string;
  receivedKobo: string;
  /** Proof of VAT withheld (AC.1): payments with VAT withheld still awaiting proof, and theirs. */
  vatProof: { awaitedPayments: number; awaitedKobo: string; withheldKobo: string };
  note: string;
}

export async function whtSummaryRead(
  ctx: ReadContext,
  deps: {
    today?: typeof organisationToday;
    tracker?: typeof loadWhtTracker;
    vatProofs?: typeof loadVatProofTracker;
  } = {},
): Promise<WhtSummary> {
  const today = await (deps.today ?? organisationToday)(ctx.supabase, ctx.organisationId);
  const [tracker, vat] = await Promise.all([
    (deps.tracker ?? loadWhtTracker)(ctx.supabase, ctx.organisationId, today),
    (deps.vatProofs ?? loadVatProofTracker)(ctx.supabase, ctx.organisationId, today),
  ]);
  const awaited = whtAwaitedByClient(tracker.rows, today);
  return {
    ...awaited,
    deductedKobo: tracker.totals.deductedKobo.toString(),
    receivedKobo: tracker.totals.receivedKobo.toString(),
    vatProof: {
      awaitedPayments: vat.totals.awaitedCount,
      awaitedKobo: vat.totals.awaitedKobo.toString(),
      withheldKobo: vat.totals.withheldKobo.toString(),
    },
    note: "WHT a client deducted when paying, awaited until the client's WHT credit note is recorded on Money in > WHT credit notes; one note may cover an invoice paid in parts, shared in proportion. vatProof counts payments where a client withheld VAT at source and its proof (a VAT withholding schedule, remittance receipt or TaxPro-Max VAT credit note) isn't recorded yet. Figures are as recorded at matching; Lira works out no tax.",
  };
}

// ---------------------------------------------------------------------------
// payments.short_explain
// ---------------------------------------------------------------------------

export const shortExplainInput = z
  .object({
    invoice: z
      .string()
      .trim()
      .max(40)
      .optional()
      .describe("The invoice number as the person said it, like INV-0414."),
    client: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe("The client's name, when the person names a client and no invoice."),
  })
  .refine((v) => Boolean(v.invoice) || Boolean(v.client), {
    message: "Name an invoice number or a client",
  });

/** Reasons an invoice was paid less than its total, by code; the model words them. */
export type ShortReason =
  | "wht_kept"
  | "vat_withheld"
  | "credited"
  | "still_owed"
  | "wht_differs_from_expected"
  | "paid_without_expected_wht";

export interface ShortExplanation {
  invoice: string;
  client: string;
  issueDate: string;
  dueDate: string;
  status: string;
  totalKobo: string;
  /** Cash and client credit applied. */
  paidKobo: string;
  whtKeptKobo: string;
  vatWithheldKobo: string;
  creditedKobo: string;
  /** What credit notes released beyond what was owed (added back to outstanding). */
  releasedKobo: string;
  outstandingKobo: string;
  expectedWhtKobo: string;
  /** Recorded − expected WHT once paid with WHT recorded; null otherwise. */
  whtVarianceKobo: string | null;
  /** Of paid, what was entered by hand and is on no bank statement; left out when none (13.8). */
  paidEnteredByHandKobo?: string;
  reasons: ShortReason[];
}

export interface ShortExplainResult {
  invoices: ShortExplanation[];
  /** Posted invoices of the client beyond those listed. */
  more: number;
  note: string;
}

const NOTE =
  "Every figure is the invoice's own (Money in and the invoice page show the same). total = paid + WHT kept + VAT withheld + credited − released + outstanding. Quote them; never add or subtract them yourself.";

export function explainBalance(b: InvoiceBalance, client: string): ShortExplanation {
  const reasons: ShortReason[] = [];
  if (b.whtRecordedKobo !== 0n) reasons.push("wht_kept");
  if (b.vatWithheldKobo !== 0n) reasons.push("vat_withheld");
  if (b.creditedKobo !== 0n) reasons.push("credited");
  if (b.outstandingKobo > 0n) reasons.push("still_owed");
  if (b.settlement.whtVarianceKobo !== null && b.settlement.whtVarianceKobo !== 0n) {
    reasons.push("wht_differs_from_expected");
  }
  if (b.settlement.paidWithoutWht) reasons.push("paid_without_expected_wht");
  return {
    invoice: b.number,
    client,
    issueDate: b.issueDate,
    dueDate: b.dueDate,
    status: settlementLabel(b.settlement),
    totalKobo: b.totalKobo.toString(),
    paidKobo: b.paidKobo.toString(),
    whtKeptKobo: b.whtRecordedKobo.toString(),
    vatWithheldKobo: b.vatWithheldKobo.toString(),
    creditedKobo: b.creditedKobo.toString(),
    releasedKobo: b.releasedKobo.toString(),
    outstandingKobo: b.outstandingKobo.toString(),
    expectedWhtKobo: b.expectedWhtKobo.toString(),
    whtVarianceKobo:
      b.settlement.whtVarianceKobo === null ? null : b.settlement.whtVarianceKobo.toString(),
    ...(b.byHand.transferKobo + b.byHand.cashKobo > 0n
      ? { paidEnteredByHandKobo: (b.byHand.transferKobo + b.byHand.cashKobo).toString() }
      : {}),
    reasons,
  };
}

/** A client's invoices listed when the person names the client only. */
export const SHORT_EXPLAIN_LIMIT = 5;

async function findInvoiceId(
  supabase: Client,
  organisationId: string,
  number: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("invoices")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("lifecycle", "posted")
    .ilike("number", number.replace(/[%_\\]/g, ""))
    .limit(2);
  if (error) throw new LiraReadError("invoices", error.code);
  return data && data.length === 1 ? data[0]!.id : null;
}

export async function paymentsShortExplain(
  ctx: ReadContext,
  input: z.input<typeof shortExplainInput>,
  deps: {
    today?: typeof organisationToday;
    findInvoice?: typeof findInvoiceId;
    balances?: typeof loadInvoiceBalances;
    names?: typeof loadClientNames;
  } = {},
): Promise<ShortExplainResult> {
  const parsed = shortExplainInput.parse(input ?? {});
  const today = await (deps.today ?? organisationToday)(ctx.supabase, ctx.organisationId);
  const names = await (deps.names ?? loadClientNames)(ctx.supabase, ctx.organisationId);
  const nameOf = (id: string) => names.get(id) ?? "Client";
  const balances = deps.balances ?? loadInvoiceBalances;

  if (parsed.invoice) {
    const number = parsed.invoice.toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9-]{0,39}$/.test(number)) {
      throw new MutationError(
        "invalid",
        "Give the invoice number as it is printed, like INV-0414.",
      );
    }
    const id = await (deps.findInvoice ?? findInvoiceId)(ctx.supabase, ctx.organisationId, number);
    if (!id) throw new MutationError("invalid", `No posted invoice ${number} was found.`);
    const [balance] = await balances(ctx.supabase, ctx.organisationId, {
      today,
      invoiceIds: [id],
    });
    if (!balance) throw new MutationError("invalid", `No posted invoice ${number} was found.`);
    return { invoices: [explainBalance(balance, nameOf(balance.clientId))], more: 0, note: NOTE };
  }

  // By client: its posted invoices paid short or still owing, newest first.
  const match = matchClient(
    parsed.client ?? "",
    [...names.entries()].map(([id, name]) => ({ id, name })),
  );
  if (match.status === "none") {
    throw new MutationError("invalid", `No client called ${parsed.client} was found.`);
  }
  if (match.status === "several") {
    throw new MutationError(
      "invalid",
      `More than one client matches ${parsed.client}: ${match.names.join(", ")}. Which one?`,
    );
  }
  const { id: clientId, name: clientName } = match;
  const own = (await balances(ctx.supabase, ctx.organisationId, { today, clientId }))
    .map((b) => explainBalance(b, clientName))
    .filter((e) => e.reasons.length > 0)
    .sort((a, b) => b.issueDate.localeCompare(a.issueDate) || b.invoice.localeCompare(a.invoice));
  return {
    invoices: own.slice(0, SHORT_EXPLAIN_LIMIT),
    more: Math.max(0, own.length - SHORT_EXPLAIN_LIMIT),
    note: NOTE,
  };
}
