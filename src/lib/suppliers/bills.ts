/**
 * Slice 6.3a: suppliers' bills (docs/PHASE_12_WAVE_6.md "What 6.3a built"). Pure.
 *
 * The rates here only tell the person what will be taken before they save; the database works the
 * tax out from its own dated table (`private.supplier_wht_rates`), and
 * tests/rls/supplier-bills.test.ts holds the two equal.
 */
import { formatNaira, toKobo } from "@/lib/money";
import { sameName } from "@/lib/contractors";

export const BILL_INVOICE_BUCKET = "supplier-invoices";

export const BILL_CATEGORIES = [
  "goods_supplied",
  "goods_maker",
  "counter_goods",
  "professional",
  "royalty_interest_fees",
  "other_service",
  "construction",
  "rent",
  "utility",
  "insurance",
  "not_listed",
] as const;
export type BillCategory = (typeof BILL_CATEGORIES)[number];

export const BILL_CATEGORY_LABELS: Record<BillCategory, string> = {
  goods_supplied: "Goods or materials, from a seller who didn't make them",
  goods_maker: "Goods from the maker (manufacturer or producer)",
  counter_goods: "Goods bought over the counter",
  professional: "Consultancy, professional, technical, management, commission or brokerage",
  royalty_interest_fees: "Royalties, interest or directors' fees",
  other_service: "Installation, support or another service",
  construction: "Construction of roads, bridges, buildings or power plants",
  rent: "Rent of land or buildings",
  utility: "Utilities and telecom",
  insurance: "Insurance premium",
  not_listed: "Something else",
};

/** [resident, not resident] in basis points; null: no rate, the preparer decides. */
export const BILL_WHT_BPS: Record<BillCategory, readonly [number, number] | null> = {
  goods_supplied: [200, 0],
  goods_maker: [0, 0],
  counter_goods: [0, 0],
  professional: [500, 1000],
  royalty_interest_fees: [1000, 1000],
  other_service: [200, 500],
  construction: [200, 500],
  rent: [1000, 1000],
  utility: [0, 0],
  insurance: [0, 0],
  not_listed: null,
};

export const BILL_TAX_CAP_BPS = 2000;

/** The rate for this bill, or null when the preparer types the tax. */
export function billRateBps(
  category: BillCategory,
  resident: boolean,
  hasTin: boolean,
): number | null {
  const rates = BILL_WHT_BPS[category];
  if (!rates) return null;
  const rate = rates[resident ? 0 : 1];
  return hasTin ? rate : Math.min(rate * 2, BILL_TAX_CAP_BPS);
}

export const FOREIGN_GOODS_NOTE =
  "No tax is taken on goods from a supplier who doesn't live in Nigeria. If they have a taxable presence in Nigeria, or the contract includes installation or support, enter the service part as a separate bill at its own rate.";

/** A non-resident supplier isn't paid the VAT: the company pays it to the tax authority itself. */
export const SELF_ACCOUNT_DUE = "by the 21st of the month after you pay the supplier";

export const NO_VAT_FOREIGN_HINT =
  "The invoice shows no VAT. Your company may need to work out the VAT itself and pay it to the tax authority (self-account). Check with your accountant.";

export const MIXED_WORK_NOTE =
  "If one invoice covers design or consultancy and construction, enter two bills with the same invoice number, one for each part.";

export const BILL_STATUS_LABELS: Record<string, string> = {
  waiting: "Not yet approved",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
  paid: "Paid",
};

export const ACCOUNT_STATE_LABELS: Record<string, string> = {
  ready: "Bank account ready",
  on_hold: "Bank account approved, waiting 72 hours",
  waiting: "Bank account waiting for approval",
  none: "No bank account yet",
};

/** VAT can be set off only by a company registered by the invoice date, for 2026 onwards. */
export function vatCanBeClaimed(
  company: { vatRegistered: boolean; vatRegisteredFrom: string | null },
  invoiceDate: string,
): boolean {
  return (
    company.vatRegistered &&
    (company.vatRegisteredFrom === null || company.vatRegisteredFrom <= invoiceDate) &&
    invoiceDate >= "2026-01-01"
  );
}

export interface BillLike {
  id: string;
  supplierId: string;
  invoiceNumber: string;
  invoiceDate: string;
  totalKobo: bigint;
  status: string;
  /** Paid to the supplier so far (slice 6.3b). */
  paidKobo?: bigint;
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export const nameWords = (s: string) =>
  s
    .toLocaleLowerCase("en-NG")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(" ");

/** For the repeat warning: `sameName`, or the same words, so one-word names match too. */
export function sameSupplierName(a: string, b: string): boolean {
  return sameName(a, b) || (nameWords(a) !== "" && nameWords(a) === nameWords(b));
}

/**
 * Bills that may be the same one entered twice: the same supplier (or one with the same name) with
 * the same invoice number, or the same total on the same date. A warning, never a refusal.
 */
export function possibleRepeats(
  bill: BillLike,
  others: readonly BillLike[],
  sameSupplier: (a: string, b: string) => boolean = (a, b) => a === b,
): { bill: BillLike; why: "number" | "amount" }[] {
  if (bill.status === "cancelled" || bill.status === "rejected") return [];
  const found: { bill: BillLike; why: "number" | "amount" }[] = [];
  for (const other of others) {
    // A stopped or rejected bill counts only if something of it was paid.
    const gone = other.status === "cancelled" || other.status === "rejected";
    if (other.id === bill.id || (gone && !other.paidKobo)) continue;
    if (!sameSupplier(bill.supplierId, other.supplierId)) continue;
    if (plain(other.invoiceNumber) === plain(bill.invoiceNumber)) {
      found.push({ bill: other, why: "number" });
    } else if (other.totalKobo === bill.totalKobo && other.invoiceDate === bill.invoiceDate) {
      found.push({ bill: other, why: "amount" });
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Slice 6.3b: approving and paying
// ---------------------------------------------------------------------------

/** What stops a bill being approved or paid (`supplier_bill_checks`). */
export const BILL_PROBLEM_LABELS: Record<string, string> = {
  supplier:
    "The supplier's name, tax number, residency or tax authority changed since this bill was recorded.",
  request: "The purchase request on this bill is no longer approved.",
  rate: "The tax rate changed since this bill was recorded.",
  account:
    "No approved bank account is ready. An approved account can be paid 72 hours after approval.",
};

/** The sentence for a problem. A part-paid bill is never entered again whole. */
export function billProblemText(
  problem: string,
  bill: {
    amountKobo: bigint;
    vatKobo: bigint;
    payeeResident: boolean;
    paidKobo: bigint;
    paidTaxKobo: bigint;
    paidVatKobo: bigint;
  },
): string {
  const why = BILL_PROBLEM_LABELS[problem] ?? "";
  if (problem === "account") return why;
  if (bill.paidKobo === 0n) {
    return problem === "request" ? why : `${why} Cancel the bill and enter it again.`;
  }
  // What was paid, before tax and VAT: a non-resident's VAT was never in the payment.
  const paid = bill.paidKobo + bill.paidTaxKobo - (bill.payeeResident ? bill.paidVatKobo : 0n);
  return `${why} Part of it is paid. Stop this bill and record only the unpaid part: ${formatNaira(toKobo(bill.amountKobo - paid))} before VAT, and ${formatNaira(toKobo(bill.vatKobo - bill.paidVatKobo))} VAT.`;
}

/**
 * The bills on one purchase request (not cancelled or rejected) against its approved estimate: both
 * figures when the bills come to more, else null. A warning, never a refusal.
 */
export function overEstimate(
  requestId: string,
  estimateKobo: bigint,
  bills: readonly { purchaseRequestId: string | null; totalKobo: bigint; status: string }[],
): { billedKobo: bigint; estimateKobo: bigint } | null {
  const billedKobo = bills
    .filter(
      (b) =>
        b.purchaseRequestId === requestId && b.status !== "cancelled" && b.status !== "rejected",
    )
    .reduce((sum, b) => sum + b.totalKobo, 0n);
  return billedKobo > estimateKobo ? { billedKobo, estimateKobo } : null;
}
