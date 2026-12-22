/**
 * Slice 13.11: the figures at the top of Invoices and Money in (docs/PHASE_13.md "Dashboards").
 * Pure and browser-safe. It adds up what the existing definitions give it and makes none of its own:
 *
 * - Owed, overdue and owed by age: posted invoices' balances (`invoice_balances` through `settle()`,
 *   net of cash, applied credit, WHT recorded, VAT withheld and credit notes) in the Ageing page's
 *   own buckets. A chosen month keeps the invoices issued in it.
 * - Received: confirmed payments in full by the bank's value date (`paymentsInMonth`).
 * - Not yet billed: Ready to bill's own figure, before VAT. No month narrows it.
 *
 * A figure the reader can't see, or whose rows couldn't all be read, is `hidden` with its reason:
 * never zero, never short.
 */
import {
  AGEING_BUCKETS,
  AGEING_BUCKET_LABEL,
  ageingBuckets,
  type Ageing,
} from "@/lib/billing/ageing";
import { formatDate } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";
import { addMonths, monthLabel, type Month } from "@/lib/revenue/costs";

/** Months on the received chart, the chosen one last. */
export const RECEIVED_MONTHS = 6;

export type HiddenWhy = "role" | "incomplete";
export type Shown<T> = ({ hidden: null } & T) | { hidden: HiddenWhy };

export interface ReceivedMonth {
  month: Month;
  kobo: Kobo;
  payments: number;
}

export type Received = Shown<{ months: readonly ReceivedMonth[] }>;
export type ToBill = Shown<{ kobo: Kobo; upTo: string; waiting: number; toDraft: number }>;

export interface BalanceFigures {
  invoiceId: string;
  clientId: string;
  issueDate: string;
  dueDate: string;
  outstandingKobo: Kobo;
}

/** The first and last day of a month, for a date filter. */
export function monthSpan(month: Month): { from: string; to: string } {
  const next = new Date(`${addMonths(month, 1)}T00:00:00Z`);
  next.setUTCDate(0);
  return { from: month, to: next.toISOString().slice(0, 10) };
}

/** The balances a filter keeps: the client's, and those issued in the month. */
export function keepBalances<T extends Pick<BalanceFigures, "clientId" | "issueDate">>(
  balances: readonly T[],
  filter: { clientId: string | null; month: Month | null },
): T[] {
  return balances.filter(
    (b) =>
      (filter.clientId === null || b.clientId === filter.clientId) &&
      (filter.month === null || b.issueDate.slice(0, 7) === filter.month.slice(0, 7)),
  );
}

/** The months of the received chart, oldest first. */
export function receivedMonths(last: Month): Month[] {
  return Array.from({ length: RECEIVED_MONTHS }, (_, i) =>
    addMonths(last, i + 1 - RECEIVED_MONTHS),
  );
}

/** `?month=2026-10`: this month or an earlier one; anything else is no month. */
export function monthChoice(value: Month | null, thisMonth: Month): Month | null {
  return value !== null && value <= thisMonth ? value : null;
}

export interface MoneyInFigures {
  /** The month chosen; null when every posted invoice is counted. */
  month: Month | null;
  /** The month received is counted in: the chosen one, else this month. */
  receivedIn: Month;
  clientName: string | null;
  ageing: Ageing;
  received: Received;
  toBill: ToBill;
}

export function moneyInFigures(input: {
  balances: readonly BalanceFigures[];
  received: Received;
  toBill: ToBill;
  clientId: string | null;
  clientName: string | null;
  month: Month | null;
  thisMonth: Month;
  /** The company's own day. */
  today: string;
}): MoneyInFigures {
  return {
    month: input.month,
    receivedIn: input.month ?? input.thisMonth,
    clientName: input.clientName,
    ageing: ageingBuckets(keepBalances(input.balances, input), input.today),
    received: input.received,
    toBill: input.toBill,
  };
}

/** What came in during the month counted; null when it isn't shown. */
export function receivedNow(f: Pick<MoneyInFigures, "received" | "receivedIn">) {
  if (f.received.hidden) return null;
  return f.received.months.find((m) => m.month === f.receivedIn) ?? null;
}

/** The one sentence under the title. */
export function moneyInSentence(f: MoneyInFigures): string {
  const { outstanding, overdue } = f.ageing;
  const who = f.clientName ? `${f.clientName} owes you` : "Clients owe you";
  const issued = f.month ? ` on invoices issued in ${monthLabel(f.month)}` : "";
  const owed =
    outstanding.kobo === 0n
      ? `Nothing is owed to you${f.clientName ? ` by ${f.clientName}` : ""}${issued}.`
      : `${who} ${formatNaira(outstanding.kobo)}${issued}${
          overdue.kobo === 0n
            ? ", none of it overdue."
            : overdue.kobo === outstanding.kobo
              ? ", all of it overdue."
              : `, ${formatNaira(overdue.kobo)} of it overdue.`
        }`;
  const got = receivedNow(f);
  return got
    ? `${owed} ${got.kobo === 0n ? "Nothing" : formatNaira(got.kobo)} received in ${monthLabel(f.receivedIn)}.`
    : owed;
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;

export const NOT_SHOWN = "Not shown";

export interface MoneyInCard {
  id: "owed" | "overdue" | "received" | "to-bill";
  label: string;
  value: string;
  note: string;
}

const WHY_RECEIVED: Record<HiddenWhy, string> = {
  role: "Your role doesn't see payments",
  incomplete: "The payments couldn't all be read",
};
const WHY_TO_BILL: Record<HiddenWhy, string> = {
  role: "Your role doesn't see Ready to bill",
  incomplete: "The work couldn't all be read",
};

/** The four cards. Each says which date the month is, or that the month doesn't change it. */
export function moneyInCards(f: MoneyInFigures): MoneyInCard[] {
  const { outstanding, overdue } = f.ageing;
  const issued = f.month ? `issued in ${monthLabel(f.month)}` : "every month";
  const got = receivedNow(f);
  return [
    {
      id: "owed",
      label: "Owed to you",
      value: formatNaira(outstanding.kobo),
      note: `Today's balance · ${plural(outstanding.count, "invoice")}, ${issued}`,
    },
    {
      id: "overdue",
      label: "Overdue",
      value: formatNaira(overdue.kobo),
      note: `Past the due date today · ${plural(overdue.count, "invoice")}, ${issued}`,
    },
    {
      id: "received",
      label: "Received",
      value: got ? formatNaira(got.kobo) : NOT_SHOWN,
      note: got
        ? `${monthLabel(f.receivedIn)}, by bank value date · ${plural(got.payments, "payment")}`
        : WHY_RECEIVED[f.received.hidden ?? "incomplete"],
    },
    {
      id: "to-bill",
      label: "Not yet billed",
      value: f.toBill.hidden ? NOT_SHOWN : formatNaira(f.toBill.kobo),
      note: f.toBill.hidden
        ? WHY_TO_BILL[f.toBill.hidden]
        : `Work up to ${formatDate(f.toBill.upTo)}, before VAT${
            f.month ? ". The month doesn't change this" : ""
          }`,
    },
  ];
}

/** One bar an age, in order, the Ageing page's buckets. */
export function owedByAge(f: Pick<MoneyInFigures, "ageing">) {
  return AGEING_BUCKETS.map((b) => ({
    key: b,
    label: b === "not_due" ? AGEING_BUCKET_LABEL[b] : `${AGEING_BUCKET_LABEL[b]} late`,
    ...f.ageing.totals[b],
  }));
}

/** What the figures leave out, in words. */
export function moneyInNotes(f: MoneyInFigures): { id: string; text: string }[] {
  return [
    ...(f.received.hidden
      ? []
      : [
          {
            id: "received",
            text: "Received is money matched to a client. Bank credits still waiting to be matched aren't in it, nor is tax a client deducted.",
          },
        ]),
    ...(!f.toBill.hidden && f.toBill.waiting > 0
      ? [
          {
            id: "waiting",
            text: `Not in Not yet billed: ${plural(f.toBill.waiting, "approved item")} that can't be billed yet. Ready to bill says why.`,
          },
        ]
      : []),
  ];
}
