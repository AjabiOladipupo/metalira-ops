import { addDays, formatDate } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";

import type { Settlement } from "./settlement";

/**
 * Slice 13.8: payments a person enters before the bank statement shows them. Pure and browser-safe:
 * the words, and which entries a bank credit could be the same money as. The database decides
 * (migration 20270111110000_paid_by_hand); this only offers.
 */

export const HAND_METHODS = ["transfer", "cheque", "cash"] as const;
export type HandMethod = (typeof HAND_METHODS)[number];

export const HAND_METHOD_LABEL: Record<HandMethod, string> = {
  transfer: "Bank transfer",
  cheque: "Cheque",
  cash: "Cash",
};

/** The furthest back an entry may be dated (the database refuses more, MLHE3). */
export const HAND_DAYS_BACK = 60;
/** The most invoices one entry pays from the form. */
export const HAND_INVOICES = 5;

/** What an invoice was paid by hand and no statement has shown yet. */
export interface ByHand {
  /** Transfers and cheques. */
  transferKobo: Kobo;
  cashKobo: Kobo;
}

export const NO_HAND: ByHand = { transferKobo: 0n, cashKobo: 0n };

/** The sentence beside an invoice's status, or null when nothing was entered by hand. */
export function byHandText(
  settlement: Pick<Settlement, "status">,
  byHand: ByHand,
  paidKobo: Kobo,
): string | null {
  const { transferKobo, cashKobo } = byHand;
  const total = transferKobo + cashKobo;
  if (total <= 0n) return null;
  const paid = settlement.status === "paid";
  if (paid && total >= paidKobo) {
    if (cashKobo === 0n) return "Paid, entered by hand, not yet seen on a statement";
    if (transferKobo === 0n) return "Paid in cash, entered by hand";
  }
  const parts = [
    transferKobo > 0n
      ? `${formatNaira(transferKobo)} entered by hand, not yet seen on a statement`
      : null,
    cashKobo > 0n ? `${formatNaira(cashKobo)} in cash, entered by hand` : null,
  ].filter((p): p is string => p !== null);
  return `${paid ? "Paid" : "Part paid"}, with ${parts.join(" and ")}`;
}

/** The short note under a status in a list. */
export function byHandNote(byHand: ByHand): string | null {
  if (byHand.transferKobo > 0n) return "By hand, not seen yet";
  return byHand.cashKobo > 0n ? "By hand, in cash" : null;
}

export interface HandEntry {
  id: string;
  clientId: string;
  method: HandMethod;
  amountKobo: Kobo;
  /** The day the person said the client paid. */
  paidOn: string;
}

export interface WaitingCredit {
  id: string;
  amountKobo: Kobo;
  valueDate: string;
}

/** Whether a credit of that day could be an entry's money (private.hand_near). */
export function near(
  entry: Pick<HandEntry, "method" | "paidOn">,
  valueDate: string,
  sameAmount = false,
): boolean {
  return (
    valueDate >= addDays(entry.paidOn, -HAND_DAYS_BACK) &&
    (sameAmount || entry.method !== "cash" || valueDate <= addDays(entry.paidOn, 45))
  );
}

/** Days after the typed date in which the bank usually shows the money. */
const USUAL: Record<HandMethod, number> = { transfer: 14, cheque: 30, cash: 45 };
const usual = (e: HandEntry, valueDate: string) =>
  valueDate >= addDays(e.paidOn, -3) && valueDate <= addDays(e.paidOn, USUAL[e.method]);

/** A few entries of one client are tried together; more than this many at once never. */
const TOGETHER = 4;
const TRIED = 14;

/**
 * The entries whose amounts add up to the credit exactly: one entry, else a few of one client's. A
 * single entry in its usual days comes first, then the nearest day. Null when nothing adds up.
 */
export function sameMoney(
  credit: WaitingCredit,
  entries: readonly HandEntry[],
): HandEntry[] | null {
  const days = (e: HandEntry) => Math.abs(Date.parse(e.paidOn) - Date.parse(credit.valueDate));
  const open = entries
    .filter(
      (e) =>
        e.amountKobo <= credit.amountKobo &&
        near(e, credit.valueDate, e.amountKobo === credit.amountKobo),
    )
    .sort(
      (a, b) =>
        Number(usual(b, credit.valueDate)) - Number(usual(a, credit.valueDate)) ||
        days(a) - days(b) ||
        a.id.localeCompare(b.id),
    );
  const one = open.find((e) => e.amountKobo === credit.amountKobo);
  if (one) return [one];
  for (const clientId of new Set(open.map((e) => e.clientId))) {
    const own = open
      .filter((e) => e.clientId === clientId && usual(e, credit.valueDate))
      .slice(0, TRIED);
    const search = (from: number, left: Kobo, taken: HandEntry[]): HandEntry[] | null => {
      if (left === 0n) return taken;
      if (taken.length === TOGETHER) return null;
      for (let i = from; i < own.length; i += 1) {
        const e = own[i]!;
        if (e.amountKobo > left) continue;
        const found = search(i + 1, left - e.amountKobo, [...taken, e]);
        if (found) return found;
      }
      return null;
    };
    const several = search(0, credit.amountKobo, []);
    if (several) return several;
  }
  return null;
}

export interface EnteredAllocation {
  invoiceId: string;
  amountKobo: Kobo;
  whtKobo: Kobo;
  vatWithheldKobo: Kobo;
}

/**
 * "Use the bank's figures instead", filled in: the entry's own invoices, in its order, take the bank's
 * amount, each up to what it would owe with the entry reversed; what is left is kept as credit.
 */
export function bankFigures(
  creditKobo: Kobo,
  entered: readonly EnteredAllocation[],
  outstanding: ReadonlyMap<string, Kobo>,
): { allocations: EnteredAllocation[]; creditKeptKobo: Kobo } {
  let left = creditKobo;
  const rows: EnteredAllocation[] = [];
  const byInvoice = new Map<string, EnteredAllocation>();
  for (const a of entered) {
    const cur = byInvoice.get(a.invoiceId);
    byInvoice.set(a.invoiceId, {
      invoiceId: a.invoiceId,
      amountKobo: (cur?.amountKobo ?? 0n) + a.amountKobo,
      whtKobo: (cur?.whtKobo ?? 0n) + a.whtKobo,
      vatWithheldKobo: (cur?.vatWithheldKobo ?? 0n) + a.vatWithheldKobo,
    });
  }
  const last = [...byInvoice.keys()].at(-1);
  for (const a of byInvoice.values()) {
    // Room for cash: what the entry paid, and what the invoice still owes beside it.
    const room = a.amountKobo + (outstanding.get(a.invoiceId) ?? 0n);
    // The last invoice may take more than was entered; the others get what was entered.
    const wants = a.invoiceId === last ? room : a.amountKobo;
    const amountKobo = left < wants ? left : wants;
    if (amountKobo <= 0n) break;
    rows.push({ ...a, amountKobo });
    left -= amountKobo;
  }
  return { allocations: rows, creditKeptKobo: left };
}

/** Why an entry is on the list of entries to look at (public.hand_payments_to_look_at). */
export type LookWhy = "cash" | "again" | "apart" | "statement" | "days";

export function lookText(why: LookWhy, entry: Pick<HandEntry, "amountKobo" | "paidOn">): string {
  if (why === "cash") return "Cash. Someone else checks it was received.";
  if (why === "again") return "Entered again after being reversed.";
  if (why === "apart") {
    return "Money of the same amount is on record too, and someone said it is another payment. Check that both came in.";
  }
  if (why === "statement") {
    return `Your bank statement for ${formatDate(entry.paidOn)} is in and shows no payment linked to this ${formatNaira(entry.amountKobo)}.`;
  }
  return "No bank statement has shown it after 7 days.";
}

/** "₦512,500.00 by bank transfer on 3 Dec 2026". */
export function entryText(entry: Pick<HandEntry, "method" | "amountKobo" | "paidOn">): string {
  const how =
    entry.method === "cash" ? "in cash" : `by ${HAND_METHOD_LABEL[entry.method].toLowerCase()}`;
  return `${formatNaira(entry.amountKobo)} ${how} on ${formatDate(entry.paidOn)}`;
}
