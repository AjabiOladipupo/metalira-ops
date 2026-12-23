/**
 * Slice 13.11: the figures at the top of Invoices and Money in (docs/PHASE_13.md "Dashboards").
 * Pure and browser-safe. It adds up what the existing definitions give it and makes none of its own:
 *
 * - Owed, overdue and owed by age: posted invoices' balances (`invoice_balances` through `settle()`,
 *   net of cash, applied credit, WHT recorded, VAT withheld and credit notes) in the Ageing page's
 *   own buckets. A chosen month keeps the invoices issued in it.
 * - Received: confirmed payments in full by the bank's value date (`paymentsInMonth`).
 *   Money entered by hand that no statement shows is never in it (slice 13.8): it has its own card,
 *   shown only when there is some.
 * - Not yet billed: Ready to bill's own figure, before VAT. No month narrows it.
 *
 * A figure the reader can't see, or whose rows couldn't all be read, is `hidden` with its reason:
 * never zero, never short.
 */
import { NO_HAND, type ByHand } from "@/lib/billing/hand-payments";
import {
  AGEING_BUCKETS,
  AGEING_BUCKET_LABEL,
  ageingBuckets,
  type Ageing,
} from "@/lib/billing/ageing";
import type { UnbilledQueue } from "@/lib/billing/unbilled";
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

/** Ready to bill's figure, and what it leaves out (each said in words, never added). */
export interface ToBillFigures {
  kobo: Kobo;
  upTo: string;
  /** Invoices ready to draft. */
  toDraft: number;
  /** Approved work held out, and costs and stages that can't be billed yet. */
  waiting: number;
  /** Fixed monthly contracts with days that have no monthly rate. */
  contractsWithoutRate: number;
  /** Days billed for their normal time only: the rate line has no overtime rate. */
  overtimeDays: number;
  /** Drafts made and not posted: out of the queue, not yet owed. The chosen client's, if any. */
  openDrafts: number;
  /** With a client chosen, costs and stages waiting for a contract aren't read. */
  unsplit: boolean;
}
export type ToBill = Shown<ToBillFigures>;

/** Ready to bill's queue as the card and its notes read it. */
export function toBillOf(queue: UnbilledQueue, options: { client: boolean }): ToBillFigures {
  const contracts = queue.clients.flatMap((c) => c.contracts);
  return {
    kobo: queue.subtotalKobo,
    upTo: queue.upTo,
    toDraft: queue.invoiceCount,
    waiting: queue.heldOutCount + queue.waitingCosts.length + queue.waitingMilestones.length,
    contractsWithoutRate: contracts.filter((c) => c.rateGaps.length > 0).length,
    overtimeDays: contracts
      .flatMap((c) => c.overtimeNotBilled)
      .reduce((s, g) => s + g.workUnitIds.length, 0),
    openDrafts: queue.openDrafts,
    unsplit: options.client,
  };
}

/** Whether Ready to bill holds anything at all, with a price or without one. */
export function anythingToBill(t: ToBill): boolean {
  return (
    !t.hidden && (t.kobo > 0n || t.waiting > 0 || t.contractsWithoutRate > 0 || t.openDrafts > 0)
  );
}

export interface BalanceFigures {
  invoiceId: string;
  clientId: string;
  issueDate: string;
  dueDate: string;
  outstandingKobo: Kobo;
  byHand?: ByHand;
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
  /** Entered by hand on the invoices counted, not on a statement. */
  byHand: ByHand;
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
  const kept = keepBalances(input.balances, input);
  return {
    month: input.month,
    receivedIn: input.month ?? input.thisMonth,
    clientName: input.clientName,
    ageing: ageingBuckets(kept, input.today),
    byHand: kept.reduce<ByHand>((sum, b) => {
      const { transferKobo, cashKobo } = b.byHand ?? NO_HAND;
      return { transferKobo: sum.transferKobo + transferKobo, cashKobo: sum.cashKobo + cashKobo };
    }, NO_HAND),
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
  id: "owed" | "overdue" | "received" | "by-hand" | "to-bill";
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
  const byHand = f.byHand.transferKobo + f.byHand.cashKobo;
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
    ...(byHand > 0n
      ? [
          {
            id: "by-hand" as const,
            label: "Entered by hand",
            value: formatNaira(byHand),
            note: `Not on a bank statement yet, not in Received${
              f.byHand.cashKobo > 0n
                ? f.byHand.transferKobo > 0n
                  ? ` · ${formatNaira(f.byHand.cashKobo)} of it cash`
                  : " · all of it cash"
                : ""
            } · invoices ${f.month ? issued : "of every month"}`,
          },
        ]
      : []),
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
            text: "Received is money matched to a client. Bank credits still waiting to be matched aren't in it, nor is tax a client deducted. Refunds you paid back aren't taken off.",
          },
        ]),
    ...(f.toBill.hidden ? [] : toBillNotes(f.toBill, f.clientName)),
  ];
}

function toBillNotes(t: ToBillFigures, clientName: string | null): { id: string; text: string }[] {
  const said = [
    t.waiting > 0 && {
      id: "waiting",
      text: `Not in Not yet billed: ${plural(t.waiting, "approved item")} that can't be billed yet. Ready to bill says why.`,
    },
    t.contractsWithoutRate > 0 && {
      id: "no-rate",
      text: `Not in Not yet billed: ${plural(t.contractsWithoutRate, "monthly contract")} with no monthly rate for some or all of the days. Add the rate to bill ${t.contractsWithoutRate === 1 ? "it" : "them"}.`,
    },
    t.overtimeDays > 0 && {
      id: "overtime",
      text: `Overtime on ${plural(t.overtimeDays, "day")} isn't in Not yet billed, because there is no overtime rate. The normal time is.`,
    },
    t.unsplit && {
      id: "unsplit",
      text: "Costs and stages waiting for a contract aren't split by client. See Ready to bill.",
    },
    t.openDrafts > 0 && {
      id: "drafts",
      text: `${plural(t.openDrafts, "draft")}${clientName ? ` for ${clientName}` : ""} not posted yet ${
        t.openDrafts === 1 ? "isn't" : "aren't"
      } in Owed to you or Not yet billed, whichever month you choose.`,
    },
  ];
  return said.filter((n) => n !== false);
}
