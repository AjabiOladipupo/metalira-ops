/**
 * The accountant's answers of 4 Dec 2026 on withholding evidence (slice AC.1; docs/RULES_NIGERIA.md
 * "Accountant's answers (4 Dec 2026)" answers 1, 2, 3 and 10). Pure; money in kobo.
 *
 * - `wholeInvoiceWhtShares` (answer 2): one WHT credit note covering an invoice paid in parts is
 *   spread in proportion to what each payment settled (cash + WHT + VAT withheld) of what the
 *   invoice stands for. The unpaid rest takes its own share, which stays on the note awaiting
 *   payment. Rounded with `allocateKobo` (largest remainder, ties to the earlier payment by id, the
 *   rest last), so the shares sum to the note exactly. SQL twin: `private.wht_note_spread`.
 * - `namedPaymentShares`: a note (or a proof of VAT withheld) mapped to payments Finance names is
 *   shared in proportion to what was recorded on each (their WHT, or their VAT withheld); equal to
 *   it, each share is exactly what was recorded. SQL twin: `record_wht_credit_note` and
 *   `record_vat_withholding_proof`.
 * - `vatCollected` (answer 3; money review M3; confirmed by the accountant, 4 Dec 2026, follow-up
 *   answers 2 and 4: WHT deducted counts as payment received): decided per allocation, not per invoice flag. The
 *   VAT in what a payment settled is (cash + WHT + VAT withheld) × invoice VAT ÷ the invoice's
 *   gross total, rounded half away from zero; VAT collected is that less the VAT withheld on that
 *   allocation, never below 0. A reversal takes back exactly what its payment counted. A client
 *   that withholds VAT but pays gross shows the VAT as collected.
 * - `evidenceFigures` (money review M2): what a payment's WHT credit note or VAT proof covers is
 *   the share the note gave it, never the full amount recorded; the rest stays awaited.
 */

import { allocateKobo, roundHalfUp, type Kobo } from "@/lib/money";

export interface SettledPayment {
  allocationId: string;
  /** Cash + WHT + VAT withheld recorded on this allocation. */
  settledKobo: Kobo;
}

export interface WholeInvoiceShares {
  /** Per payment, by allocation id ascending. */
  shares: { allocationId: string; shareKobo: Kobo }[];
  /** The note's share for the part of the invoice not paid yet: awaiting payment. */
  awaitingPaymentKobo: Kobo;
}

const byId = <T extends { allocationId: string }>(rows: readonly T[]) =>
  // Postgres orders uuids by their bytes, which is the order of their lowercase text.
  [...rows].sort((a, b) =>
    a.allocationId.toLowerCase() < b.allocationId.toLowerCase()
      ? -1
      : a.allocationId.toLowerCase() > b.allocationId.toLowerCase()
        ? 1
        : 0,
  );

/**
 * Spreads `noteLeftKobo` (a note's amount less the shares it has already given) over the
 * invoice's payments not yet given a share (`newPayments`) and its unpaid rest, which is
 * `basisKobo` (what the invoice stands for) less what every standing payment settled
 * (`settledAllKobo`, the new ones included).
 */
export function wholeInvoiceWhtShares(input: {
  noteLeftKobo: Kobo;
  basisKobo: Kobo;
  settledAllKobo: Kobo;
  newPayments: readonly SettledPayment[];
}): WholeInvoiceShares {
  if (input.newPayments.length === 0) throw new RangeError("No payment to share the note over");
  const sorted = byId(input.newPayments);
  const rest = input.basisKobo - input.settledAllKobo;
  const parts = allocateKobo(input.noteLeftKobo, [
    ...sorted.map((p) => (p.settledKobo < 0n ? 0n : p.settledKobo)),
    rest < 0n ? 0n : rest,
  ]);
  return {
    shares: sorted.map((p, i) => ({ allocationId: p.allocationId, shareKobo: parts[i] ?? 0n })),
    awaitingPaymentKobo: parts[sorted.length] ?? 0n,
  };
}

/** A note or proof over named payments, in proportion to what was recorded on each. */
export function namedPaymentShares(
  amountKobo: Kobo,
  payments: readonly { allocationId: string; recordedKobo: Kobo }[],
): { allocationId: string; shareKobo: Kobo }[] {
  if (payments.length === 0) throw new RangeError("No payment to share over");
  const sorted = byId(payments);
  const parts = allocateKobo(
    amountKobo,
    sorted.map((p) => p.recordedKobo),
  );
  return sorted.map((p, i) => ({ allocationId: p.allocationId, shareKobo: parts[i] ?? 0n }));
}

/**
 * The upper bound on an invoice-wide WHT credit note: the larger of the invoice's expected WHT
 * (net of credit notes) and the WHT recorded on its standing payments.
 */
export function wholeInvoiceWhtBound(expectedWhtKobo: Kobo, recordedWhtKobo: Kobo): Kobo {
  const a = expectedWhtKobo < 0n ? 0n : expectedWhtKobo;
  const b = recordedWhtKobo < 0n ? 0n : recordedWhtKobo;
  return a > b ? a : b;
}

/**
 * VAT collected on one allocation, cash basis (a reversal is negative): the VAT in what it settled
 * less the VAT withheld on it, never below 0. Credit applied from a client's balance isn't passed
 * here (no cash moved: 0).
 */
export function vatCollected(input: {
  cashKobo: Kobo;
  whtKobo: Kobo;
  vatWithheldKobo: Kobo;
  invoiceVatKobo: Kobo;
  invoiceTotalKobo: Kobo;
}): Kobo {
  if (input.invoiceVatKobo <= 0n || input.invoiceTotalKobo <= 0n) return 0n;
  const settled = input.cashKobo + input.whtKobo + input.vatWithheldKobo;
  const sign = settled < 0n ? -1n : 1n;
  const abs = (k: Kobo) => (k < 0n ? -k : k);
  const vatIn = roundHalfUp(abs(settled) * input.invoiceVatKobo, input.invoiceTotalKobo);
  const collected = vatIn - abs(input.vatWithheldKobo);
  return collected > 0n ? sign * collected : 0n;
}

/**
 * A payment's place on the WHT or VAT-proof tracker (money review M2): received is the share the
 * standing note or proof gave it (null when none covers it); awaited is what was recorded less that
 * share, never below 0. A payment stays "short" while its share is below what was recorded.
 * "waiting_on_note" is a payment no note covers on an invoice whose standing whole-invoice WHT
 * credit note still has a share to spread (money review M1): spread that note, don't name it again.
 */
export type EvidenceState = "awaited" | "short" | "received" | "waiting_on_note";

export function evidenceFigures(input: {
  recordedKobo: Kobo;
  shareKobo: Kobo | null;
  waitingOnNote?: boolean;
}): { state: EvidenceState; receivedKobo: Kobo; awaitedKobo: Kobo } {
  const received = input.shareKobo ?? 0n;
  const left = input.recordedKobo - received;
  const awaitedKobo = left > 0n ? left : 0n;
  if (input.shareKobo === null) {
    return {
      state: input.waitingOnNote ? "waiting_on_note" : "awaited",
      receivedKobo: 0n,
      awaitedKobo,
    };
  }
  return { state: awaitedKobo > 0n ? "short" : "received", receivedKobo: received, awaitedKobo };
}

/** What a client sent as proof of VAT withheld (the accountant's answer 10). */
export const VAT_PROOF_KINDS = ["schedule", "remittance_receipt", "taxpromax_credit_note"] as const;
export type VatProofKind = (typeof VAT_PROOF_KINDS)[number];

export const VAT_PROOF_KIND_LABELS: Record<VatProofKind, string> = {
  schedule: "VAT withholding schedule",
  remittance_receipt: "Remittance receipt",
  taxpromax_credit_note: "TaxPro-Max VAT credit note",
};

export type VatProofState = "awaited" | "short" | "received";

export function vatProofLabel(state: VatProofState): string {
  if (state === "received") return "VAT proof received";
  if (state === "short") return "VAT proof short";
  return "Awaiting VAT proof";
}

/**
 * What the invoice asks a VAT-withholding client for (answer 10). Printed on the invoice PDF and
 * in its email.
 */
export function vatProofRequest(number: string, vatWithheldKobo: Kobo, money: (k: Kobo) => string) {
  return `Please send a VAT withholding schedule or remittance receipt (or the TaxPro-Max VAT credit note) showing our TIN, ${number} and the VAT amount of ${money(vatWithheldKobo)}.`;
}

/**
 * The credit-note line for a client that withholds VAT (answer 1): the credit note credits only
 * the net cash; the client adjusts the VAT it withheld in its next VAT schedule. Null when the
 * client doesn't withhold VAT or the credit note carries no VAT.
 */
export function vatWithheldCreditLine(doc: {
  clientWithholdsVat: boolean;
  vatKobo: Kobo;
}): string | null {
  if (!doc.clientWithholdsVat || doc.vatKobo === 0n) return null;
  return "You withhold VAT at source on our invoices: please adjust the VAT you withheld in your next VAT withholding schedule against this credit note.";
}
