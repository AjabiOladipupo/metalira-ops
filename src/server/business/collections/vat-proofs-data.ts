import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  evidenceFigures,
  type VatProofKind,
  type VatProofState,
} from "@/lib/billing/withholding-evidence";
import { toKobo, type Kobo } from "@/lib/money";
import { compareKeys, readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { CreditReadError } from "./credit-notes-data";
import { loadClientNames, loadInvoiceBalances } from "./payments-data";

/**
 * The proof-of-VAT-withheld tracker (slice AC.1; docs/RULES_NIGERIA.md "Accountant's answers
 * (4 Dec 2026)" answer 10), beside the WHT credit-note tracker and built the same way: every
 * standing allocation with VAT the client withheld at source is awaited until a proof that stands
 * covers it (a VAT withholding schedule, a remittance receipt or the TaxPro-Max VAT credit note).
 * Read with the signed-in user's own client under RLS (owner, admin and Finance), every row past
 * the API's 1,000-row cap.
 */

type Client = SupabaseClient<Database>;

const kobo = z
  .string()
  .regex(/^-?\d{1,15}$/)
  .transform((v) => toKobo(v));

export interface VatProofRow {
  allocationId: string;
  clientId: string;
  clientName: string;
  invoiceId: string;
  invoiceNumber: string;
  /** The day the payment reached the bank (or credit was applied). */
  date: string;
  vatWithheldKobo: Kobo;
  /** The standing proof's share for it (AC.1 money review M2), else 0. */
  receivedKobo: Kobo;
  /** The VAT withheld less that share, never below 0. */
  awaitedKobo: Kobo;
  state: VatProofState;
  proofId: string | null;
  proofReference: string | null;
}

export interface VatProofView {
  id: string;
  clientId: string;
  clientName: string;
  kind: VatProofKind;
  reference: string;
  issuedOn: string;
  amountKobo: Kobo;
  /** The VAT withheld recorded on the payments it covers. */
  recordedKobo: Kobo;
  allocations: number;
  hasScan: boolean;
  voided: boolean;
  voidReason: string | null;
}

export interface VatProofTracker {
  rows: VatProofRow[];
  proofs: VatProofView[];
  totals: { withheldKobo: Kobo; receivedKobo: Kobo; awaitedKobo: Kobo; awaitedCount: number };
}

const allocationRow = z.object({
  id: z.uuid(),
  client_id: z.uuid(),
  invoice_id: z.uuid(),
  payment_id: z.uuid().nullable(),
  entry: z.enum(["allocation", "reversal"]),
  reverses_id: z.uuid().nullable(),
  vat_withheld_kobo: kobo,
  created_at: z.string(),
});

const proofRow = z.object({
  id: z.uuid(),
  client_id: z.uuid(),
  kind: z.enum(["schedule", "remittance_receipt", "taxpromax_credit_note"]),
  reference: z.string(),
  issued_on: z.string(),
  amount_kobo: kobo,
  scan_path: z.string().nullable(),
});

export async function loadVatProofTracker(
  supabase: Client,
  organisationId: string,
  today: string,
  options: { clientId?: string } = {},
): Promise<VatProofTracker> {
  const [allocs, proofs, nameOf] = await Promise.all([
    readAllPages(
      (after, limit) => {
        let query = supabase
          .from("payment_allocations")
          .select(
            "id, client_id, invoice_id, payment_id, entry, reverses_id, vat_withheld_kobo::text, created_at",
          )
          .eq("organisation_id", organisationId)
          .neq("vat_withheld_kobo", 0);
        if (options.clientId) query = query.eq("client_id", options.clientId);
        if (after) query = query.gt("id", after);
        return query.order("id").limit(limit);
      },
      (r) => r.id,
    ),
    readAllPages(
      (after, limit) => {
        let query = supabase
          .from("vat_withholding_proofs")
          .select("id, client_id, kind, reference, issued_on, amount_kobo::text, scan_path")
          .eq("organisation_id", organisationId);
        if (options.clientId) query = query.eq("client_id", options.clientId);
        if (after) query = query.gt("id", after);
        return query.order("id").limit(limit);
      },
      (n) => n.id,
    ),
    loadClientNames(supabase, organisationId),
  ]);
  if (allocs.error) throw new CreditReadError("allocations", allocs.error.code);
  if (proofs.error) throw new CreditReadError("VAT withholding proofs", proofs.error.code);

  const parsed = allocs.data.map((raw) => allocationRow.parse(raw));
  const reversed = new Set(parsed.flatMap((r) => (r.reverses_id ? [r.reverses_id] : [])));
  const standing = parsed.filter((a) => a.entry === "allocation" && !reversed.has(a.id));
  const proofRows = proofs.data
    .map((raw) => proofRow.parse(raw))
    .sort((x, y) => compareKeys(y.issued_on, x.issued_on) || compareKeys(y.id, x.id));
  const proofIds = new Set(proofRows.map((p) => p.id));
  const paymentIds = [...new Set(standing.flatMap((a) => (a.payment_id ? [a.payment_id] : [])))];

  const [items, voids, payments, balances] = await Promise.all([
    proofIds.size
      ? readAllPages(
          (after, limit) => {
            let query = supabase
              .from("vat_withholding_proof_items")
              .select("id, proof_id, allocation_id, vat_kobo::text")
              .eq("organisation_id", organisationId);
            if (after) query = query.gt("id", after);
            return query.order("id").limit(limit);
          },
          (r) => r.id,
        )
      : Promise.resolve({ data: [], error: null }),
    proofIds.size
      ? readAllPages(
          (after, limit) => {
            let query = supabase
              .from("vat_withholding_proof_voids")
              .select("id, proof_id, reason")
              .eq("organisation_id", organisationId);
            if (after) query = query.gt("id", after);
            return query.order("id").limit(limit);
          },
          (r) => r.id,
        )
      : Promise.resolve({ data: [], error: null }),
    Promise.all(
      Array.from({ length: Math.ceil(paymentIds.length / 100) }, (_, i) =>
        supabase
          .from("payment_facts")
          .select("id, value_date")
          .eq("organisation_id", organisationId)
          .in("id", paymentIds.slice(i * 100, i * 100 + 100)),
      ),
    ).then((parts) => ({
      data: parts.flatMap((p) => p.data ?? []),
      error: parts.find((p) => p.error)?.error ?? null,
    })),
    loadInvoiceBalances(supabase, organisationId, {
      today,
      invoiceIds: [...new Set(standing.map((a) => a.invoice_id))],
    }),
  ]);
  if (items.error) throw new CreditReadError("VAT withholding proof items", items.error.code);
  if (voids.error) throw new CreditReadError("VAT withholding proof voids", voids.error.code);
  if (payments.error) throw new CreditReadError("payments", payments.error.code);

  const voidOf = new Map(
    voids.data.filter((v) => proofIds.has(v.proof_id)).map((v) => [v.proof_id, v.reason]),
  );
  const withheldOf = new Map(parsed.map((a) => [a.id, a.vat_withheld_kobo]));
  const coverOf = new Map<string, string>();
  const shareOf = new Map<string, Kobo>();
  const countOf = new Map<string, number>();
  const recordedOf = new Map<string, Kobo>();
  for (const it of items.data.filter((i) => proofIds.has(i.proof_id))) {
    countOf.set(it.proof_id, (countOf.get(it.proof_id) ?? 0) + 1);
    recordedOf.set(
      it.proof_id,
      (recordedOf.get(it.proof_id) ?? 0n) + (withheldOf.get(it.allocation_id) ?? 0n),
    );
    if (!voidOf.has(it.proof_id)) {
      coverOf.set(it.allocation_id, it.proof_id);
      shareOf.set(it.allocation_id, (shareOf.get(it.allocation_id) ?? 0n) + toKobo(it.vat_kobo));
    }
  }
  const refOf = new Map(proofRows.map((p) => [p.id, p.reference]));
  const valueDateOf = new Map(payments.data.map((p) => [p.id, p.value_date]));
  const numberOf = new Map(balances.map((b) => [b.invoiceId, b.number]));

  const rows: VatProofRow[] = standing.map((a) => {
    const covering = coverOf.get(a.id) ?? null;
    const figures = evidenceFigures({
      recordedKobo: a.vat_withheld_kobo,
      shareKobo: covering ? (shareOf.get(a.id) ?? 0n) : null,
    });
    return {
      allocationId: a.id,
      clientId: a.client_id,
      clientName: nameOf.get(a.client_id) ?? "Client",
      invoiceId: a.invoice_id,
      invoiceNumber: numberOf.get(a.invoice_id) ?? "",
      date: (a.payment_id ? valueDateOf.get(a.payment_id) : null) ?? a.created_at.slice(0, 10),
      vatWithheldKobo: a.vat_withheld_kobo,
      receivedKobo: figures.receivedKobo,
      awaitedKobo: figures.awaitedKobo,
      state: figures.state === "received" || figures.state === "short" ? figures.state : "awaited",
      proofId: covering,
      proofReference: covering ? (refOf.get(covering) ?? null) : null,
    };
  });
  rows.sort(
    (x, y) => y.date.localeCompare(x.date) || x.invoiceNumber.localeCompare(y.invoiceNumber),
  );

  const totals = { withheldKobo: 0n, receivedKobo: 0n, awaitedKobo: 0n, awaitedCount: 0 };
  for (const r of rows) {
    totals.withheldKobo += r.vatWithheldKobo;
    totals.receivedKobo += r.receivedKobo;
    totals.awaitedKobo += r.awaitedKobo;
    if (r.state !== "received") totals.awaitedCount += 1;
  }

  return {
    rows,
    totals,
    proofs: proofRows.map((p) => ({
      id: p.id,
      clientId: p.client_id,
      clientName: nameOf.get(p.client_id) ?? "Client",
      kind: p.kind,
      reference: p.reference,
      issuedOn: p.issued_on,
      amountKobo: p.amount_kobo,
      recordedKobo: recordedOf.get(p.id) ?? 0n,
      allocations: countOf.get(p.id) ?? 0,
      hasScan: p.scan_path !== null,
      voided: voidOf.has(p.id),
      voidReason: voidOf.get(p.id) ?? null,
    })),
  };
}
