import { formatNaira, toKobo } from "@/lib/money";

/**
 * What still waits in Clients and billing when a company is about to switch it off (slice 12.0,
 * money review M1). The database counts it (`billing_waiting`), shows naira only to roles that see
 * it on screen already, and checks it again at Confirm; here it becomes the lines of the warning.
 */
export const WAITING_ITEMS = [
  "work",
  "periods",
  "pending_days",
  "drafts",
  "deposits",
  "milestones",
  "costs",
  "client_credit",
  "statement_credits",
  "wht_proofs",
  "vat_proofs",
  "receipt_emails",
  "bank_verification",
  "hand_payments",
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
  /** Ready to bill's own estimate of the days waiting for approval, before VAT. */
  pendingKobo: string | null;
  /** What those two figures leave out, because Ready to bill can't price it. */
  unpriced: Unpriced;
}

export interface Unpriced {
  /** Pieces of work with no rate on the rate card. */
  workNoRate: number;
  /** Pieces of work Ready to bill holds back for another reason (outside the contract's dates). */
  workHeld: number;
  /** Monthly contracts with a period no rate covers. */
  periodsNoRate: number;
  /** Days waiting for approval with no rate on the rate card. */
  pendingNoRate: number;
}

export const NOTHING_UNPRICED: Unpriced = {
  workNoRate: 0,
  workHeld: 0,
  periodsNoRate: 0,
  pendingNoRate: 0,
};

const TEXT: Record<WaitingItemId, readonly [one: string, many: string]> = {
  work: ["approved piece of work not billed", "approved pieces of work not billed"],
  periods: [
    "fixed monthly contract with days not billed",
    "fixed monthly contracts with days not billed",
  ],
  drafts: ["draft invoice", "draft invoices"],
  pending_days: [
    "timesheet day waiting for approval on a client's post",
    "timesheet days waiting for approval on clients' posts",
  ],
  deposits: [
    "paid deposit not yet taken off a final invoice",
    "paid deposits not yet taken off a final invoice",
  ],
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
  hand_payments: [
    "payment entered by hand that no bank statement shows yet",
    "payments entered by hand that no bank statement shows yet",
  ],
  bank_verification: [
    "bank account verification waiting or on hold",
    "bank account verifications waiting or on hold",
  ],
};

const count = (n: number) => n.toLocaleString("en-NG");
const noRate = (n: number) =>
  n > 0 ? [`${count(n)} ${n === 1 ? "has" : "have"} no rate yet`] : [];

/** What the figure on an item's line leaves out. */
function leftOut(item: WaitingItemId, u: Unpriced): string[] {
  if (item === "work") {
    return [
      ...noRate(u.workNoRate),
      ...(u.workHeld > 0 ? [`${count(u.workHeld)} can't be billed as recorded`] : []),
    ];
  }
  if (item === "periods") return noRate(u.periodsNoRate);
  if (item === "pending_days") return noRate(u.pendingNoRate);
  return [];
}

/** One sentence per item, numbers first: "3 draft invoices, ₦1,250,000.00". */
export function waitingLines(waiting: BillingWaiting): string[] {
  const priced = waiting.items.find((i) => i.item === "work" || i.item === "periods")?.item;
  return waiting.items.map((i) => {
    const words = `${count(i.count)} ${TEXT[i.item][i.count === 1 ? 0 : 1]}`;
    const parts = [words];
    const kobo =
      i.item === priced
        ? waiting.workKobo
        : i.item === "pending_days"
          ? waiting.pendingKobo
          : i.kobo;
    if (kobo !== null) {
      const naira = formatNaira(toKobo(kobo));
      if (i.item === priced) {
        parts.push(`${naira} before VAT`);
        if (i.item === "work" && waiting.items.some((o) => o.item === "periods")) {
          parts.push("with the monthly contracts below");
        }
      } else if (i.item === "pending_days") parts.push(`about ${naira} before VAT (an estimate)`);
      else if (i.item === "costs") parts.push(`${naira} at cost, before markup`);
      else parts.push(naira);
    }
    return [...parts, ...leftOut(i.item, waiting.unpriced)].join(", ");
  });
}
