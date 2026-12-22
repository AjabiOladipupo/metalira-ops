import { formatNaira, toKobo } from "@/lib/money";

/**
 * What still waits in Clients and billing when a company is about to switch it off (slice 12.0,
 * money review M1). The database counts it (`billing_waiting`), shows naira only to roles that see
 * it on screen already, and checks it again at Confirm; here it becomes the lines of the warning.
 */
export const WAITING_ITEMS = [
  "work",
  "periods",
  "drafts",
  "milestones",
  "costs",
  "client_credit",
  "statement_credits",
  "wht_proofs",
  "vat_proofs",
  "receipt_emails",
  "bank_verification",
] as const;

export type WaitingItemId = (typeof WAITING_ITEMS)[number];

export interface WaitingItem {
  item: WaitingItemId;
  count: number;
  /** Whole kobo as text, or null when there is no figure or the role doesn't see it. */
  kobo: string | null;
}

export interface BillingWaiting {
  items: WaitingItem[];
  /** The database's fingerprint of what it showed this person. */
  digest: string;
  /** Approved work and monthly contracts priced as Ready to bill prices them, before VAT. */
  workKobo: string | null;
}

const TEXT: Record<WaitingItemId, readonly [one: string, many: string]> = {
  work: ["approved piece of work not billed", "approved pieces of work not billed"],
  periods: [
    "fixed monthly contract with days not billed",
    "fixed monthly contracts with days not billed",
  ],
  drafts: ["draft invoice", "draft invoices"],
  milestones: ["signed-off stage amount not billed", "signed-off stage amounts not billed"],
  costs: ["cost to charge to a client", "costs to charge to clients"],
  client_credit: ["client with credit you owe them", "clients with credit you owe them"],
  statement_credits: [
    "bank statement credit not matched to an invoice",
    "bank statement credits not matched to an invoice",
  ],
  wht_proofs: [
    "payment with its WHT credit note to collect",
    "payments with WHT credit notes to collect",
  ],
  vat_proofs: [
    "payment with proof of VAT withheld to collect",
    "payments with proof of VAT withheld to collect",
  ],
  receipt_emails: [
    "receipt not emailed yet. It won't be emailed later either",
    "receipts not emailed yet. They won't be emailed later either",
  ],
  bank_verification: [
    "bank account verification waiting or on hold",
    "bank account verifications waiting or on hold",
  ],
};

/** One sentence per item, numbers first: "3 draft invoices, ₦1,250,000.00". */
export function waitingLines(waiting: BillingWaiting): string[] {
  const priced = waiting.items.find((i) => i.item === "work" || i.item === "periods")?.item;
  return waiting.items.map((i) => {
    const words = `${i.count.toLocaleString("en-NG")} ${TEXT[i.item][i.count === 1 ? 0 : 1]}`;
    const kobo = i.item === priced ? waiting.workKobo : i.kobo;
    if (kobo === null) return words;
    const both = i.item === "work" && waiting.items.some((o) => o.item === "periods");
    return `${words}, ${formatNaira(toKobo(kobo))}${
      i.item === priced ? ` before VAT${both ? ", with the monthly contracts below" : ""}` : ""
    }`;
  });
}
