/** Slice 3.10, contractor payments. Pure words and dates; the database works out the tax. */

export const CONTRACTOR_SERVICES = ["professional", "goods", "other"] as const;
export type ContractorService = (typeof CONTRACTOR_SERVICES)[number];

export const SERVICE_LABELS: Record<ContractorService, string> = {
  professional: "Consultancy, professional, technical, management, commission, agency or brokerage",
  goods: "Supply of goods or materials, not by the manufacturer",
  other: "Construction or other services",
};

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  waiting: "Waiting for approval",
  approved: "Approved, not in a bank file",
  rejected: "Rejected",
  cancelled: "Cancelled",
  in_file: "In a bank file",
  paid: "Paid",
};

/** Shown under the kind of work (the accountant, 26 Dec 2026). */
export const GOODS_HINT =
  "Goods: if a foreign supplier has a taxable presence in Nigeria, or the contract includes installation or support, enter the service part as a separate payment under a service choice. Goods bought from the manufacturer have no withholding tax, and no choice here takes none: don't enter them here; pay them outside contractor payments.";

/** "5%", "2.5%". */
export function rateText(bps: number): string {
  return `${bps / 100}%`;
}

/** WHT is due by the 21st of the month after the month it was paid in (`YYYY-MM`). */
export function whtDueDate(month: string): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${year + 1}-01-21` : `${year}-${String(m + 1).padStart(2, "0")}-21`;
}

/** 'individual' and 'company' in the database: who the tax goes to, not how the business trades. */
export const CONTRACTOR_KIND_LABELS = {
  individual: "A person, business name or partnership",
  company: "A limited company",
} as const;

const words = (name: string) => [
  ...new Set(
    name
      .toLocaleLowerCase("en-NG")
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  ),
];

/** Whether two names look like the same person: every word of the shorter is in the longer. */
export function sameName(a: string, b: string): boolean {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length) as [
    string[],
    string[],
  ];
  return short.length >= 2 && short.every((w) => long.includes(w));
}

export interface PaymentLike {
  id: string;
  contractor_id: string;
  gross_kobo: number;
  pay_on: string;
  description: string;
}

/** Another payment to the same contractor, for the same amount, on that date or for that thing. */
export function possibleDuplicate<T extends PaymentLike>(
  payment: PaymentLike,
  others: readonly T[],
): T | undefined {
  const text = (v: string) => words(v).join(" ");
  return others.find(
    (o) =>
      o.id !== payment.id &&
      o.contractor_id === payment.contractor_id &&
      o.gross_kobo === payment.gross_kobo &&
      (o.pay_on === payment.pay_on || text(o.description) === text(payment.description)),
  );
}
