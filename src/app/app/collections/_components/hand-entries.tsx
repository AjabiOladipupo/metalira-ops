import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Status } from "@/components/status";
import {
  bankFigures,
  entryText,
  lookText,
  near,
  sameMoney,
  type HandEntry,
} from "@/lib/billing/hand-payments";
import { formatDate } from "@/lib/dates";
import { formatNaira, koboToMajorString, type Kobo } from "@/lib/money";
import type { HandEntries } from "@/server/business/collections/hand-payments-data";
import type {
  CreditLineView,
  InvoiceBalance,
  PaymentView,
  StoredProposal,
} from "@/server/business/collections/payments-data";
import type { ReceiptView } from "@/server/business/collections/receipts-data";

import {
  ApartHandForm,
  CheckCashForm,
  LinkHandForm,
  ReplaceHandForm,
  ReverseHandForm,
} from "./hand-payment-forms";
import type { InvoiceOption } from "./payment-forms";
import { ReceiptList } from "./receipt-list";

/**
 * Slice 13.8 on Money in: the payments entered by hand (what wants a look first), and, on a waiting bank
 * credit, whether it is one of them. The database refuses a credit that may be an entry's money until a
 * person says which it is, so the question is asked before the ordinary buttons.
 */

const asEntry = (p: PaymentView): HandEntry => ({
  id: p.id,
  clientId: p.clientId,
  method: p.method ?? "transfer",
  amountKobo: p.amountKobo,
  paidOn: p.paidOn,
});

const asField = (k: Kobo) => (k === 0n ? "" : koboToMajorString(k));
const standing = (p: PaymentView) =>
  p.allocations.filter((a) => a.entry === "allocation" && !a.reversed);
const sum = (list: readonly PaymentView[]) => list.reduce((s, p) => s + p.amountKobo, 0n);

export interface CreditQuestion {
  /** The entries that add up to the credit, or null. */
  same: PaymentView[] | null;
  /** Every other open entry the database would stop the credit for, by client. */
  others: { clientId: string; entries: PaymentView[] }[];
  /** The suggestion names one of those clients: asked in the open, else under one closed line. */
  likely: boolean;
}

/** What to ask about a waiting credit, or null when no entry could be its money. */
export function creditQuestion(
  line: CreditLineView,
  proposal: StoredProposal | undefined,
  hand: HandEntries,
  balances: ReadonlyMap<string, InvoiceBalance>,
): CreditQuestion | null {
  const open = hand.open.filter(
    (p) =>
      near(asEntry(p), line.valueDate, p.amountKobo === line.amountKobo) &&
      !hand.apart.has(`${p.id}:${line.id}`),
  );
  if (open.length === 0) return null;
  const found = sameMoney(line, open.map(asEntry));
  const ids = new Set(found?.map((e) => e.id));
  // The clients the credit may be from: the suggestion's, else any with an entry near it.
  const named = new Set(
    [
      proposal?.clientId ?? null,
      ...(proposal?.candidateInvoiceIds ?? []).map((id) => balances.get(id)?.clientId ?? null),
    ].filter((c): c is string => c !== null),
  );
  const rest = open.filter(
    (p) => !ids.has(p.id) && (found === null ? named.size === 0 || named.has(p.clientId) : false),
  );
  const others = [...new Set(rest.map((p) => p.clientId))].map((clientId) => ({
    clientId,
    entries: rest.filter((p) => p.clientId === clientId),
  }));
  if (!found && others.length === 0) return null;
  return {
    same: found ? open.filter((p) => ids.has(p.id)) : null,
    others,
    likely: found !== null || named.size > 0,
  };
}

export function CreditQuestionPanel({
  line,
  question,
  balances,
  clientName,
  invoiceOptions,
}: {
  line: CreditLineView;
  question: CreditQuestion;
  balances: ReadonlyMap<string, InvoiceBalance>;
  clientName: ReadonlyMap<string, string>;
  invoiceOptions: InvoiceOption[];
}) {
  const nameOf = (id: string) => clientName.get(id) ?? "the client";
  if (question.same) {
    const { same } = question;
    return (
      <div
        className="flex min-w-0 flex-col gap-3 rounded-lg border border-foreground p-3"
        data-testid="same-money"
      >
        <p className="m-0 text-sm font-semibold">
          {same.length === 1
            ? "This looks like the payment you entered by hand:"
            : `This looks like the ${same.length} payments you entered by hand:`}
        </p>
        <Entries entries={same} nameOf={nameOf} />
        <div className="flex flex-wrap items-start gap-3">
          <LinkHandForm lineId={line.id} paymentIds={same.map((p) => p.id)} />
          <ApartHandForm lineId={line.id} paymentIds={same.map((p) => p.id)} />
        </div>
      </div>
    );
  }
  return (
    <details
      open={question.likely}
      className="flex min-w-0 flex-col gap-2 text-sm"
      data-testid="maybe-hand"
    >
      <summary className="cursor-pointer font-semibold">
        Is this a payment you entered by hand?
      </summary>
      {question.others.map(({ clientId, entries }) => {
        // What each invoice would owe beside these entries, and the options, theirs included.
        const own = entries.flatMap(standing);
        const figures = bankFigures(
          line.amountKobo,
          own,
          new Map([...balances].map(([id, b]) => [id, b.outstandingKobo])),
        );
        const options = [
          ...invoiceOptions.filter((o) => balances.get(o.value)?.clientId === clientId),
          ...[...new Set(own.map((a) => a.invoiceId))]
            .filter((id) => !invoiceOptions.some((o) => o.value === id))
            .map((id) => ({
              value: id,
              label: `${balances.get(id)?.number ?? "Invoice"} · entered by hand`,
            })),
        ];
        return (
          <div
            key={clientId}
            className="mt-2 flex min-w-0 flex-col gap-3 rounded-lg border border-line p-3"
            data-testid="maybe-hand-client"
          >
            <Entries entries={entries} nameOf={nameOf} />
            <p className="m-0 text-xs text-fg-muted">
              You entered {formatNaira(sum(entries))}; the bank shows {formatNaira(line.amountKobo)}
              .
            </p>
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-signal">
                Yes: use the bank&apos;s figures instead
              </summary>
              <div className="mt-2">
                <ReplaceHandForm
                  lineId={line.id}
                  paymentIds={entries.map((p) => p.id)}
                  clientId={clientId}
                  invoices={options}
                  defaults={figures.allocations.slice(0, 5).map((a) => ({
                    invoiceId: a.invoiceId,
                    amount: asField(a.amountKobo),
                    wht: asField(a.whtKobo),
                    vat: asField(a.vatWithheldKobo),
                  }))}
                  creditKept={asField(figures.creditKeptKobo)}
                />
              </div>
            </details>
            <ApartHandForm lineId={line.id} paymentIds={entries.map((p) => p.id)} />
          </div>
        );
      })}
    </details>
  );
}

function Entries({
  entries,
  nameOf,
}: {
  entries: readonly PaymentView[];
  nameOf: (id: string) => string;
}) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
      {entries.map((p) => (
        <li key={p.id} className="break-words">
          {nameOf(p.clientId)}: {entryText(asEntry(p))}
        </li>
      ))}
    </ul>
  );
}

export function HandEntriesTab({
  hand,
  balances,
  clientName,
  person,
  receipts,
  clientId,
}: {
  hand: HandEntries;
  balances: ReadonlyMap<string, InvoiceBalance>;
  clientName: ReadonlyMap<string, string>;
  person: (id: string | null) => string;
  receipts: ReadonlyMap<string, ReceiptView[]>;
  /** The page's client filter. */
  clientId: string | null;
}) {
  const mine = (p: PaymentView) => clientId === null || p.clientId === clientId;
  // What wants a look first, then the newest.
  const open = hand.open
    .filter(mine)
    .sort((a, b) => Number(hand.look.has(b.id)) - Number(hand.look.has(a.id)));
  const reversed = hand.reversed.filter(mine);
  const cash = sum(open.filter((p) => p.method === "cash"));
  const total = sum(open);
  return (
    <>
      <p className="m-0 text-sm" data-testid="hand-total">
        <span className="font-semibold tabular-nums">{formatNaira(total)}</span> entered by hand and
        not on a bank statement
        {cash > 0n ? `, ${formatNaira(cash)} of it cash` : ""}. It is not in Received. A transfer or
        cheque moves there once you link it to its bank credit.
      </p>
      {open.length === 0 ? (
        <EmptyState
          message="No payment entered by hand is waiting."
          noAction="A tab of the queue above; an invoice's page marks it as paid."
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {open.map((p) => {
            const why = hand.look.get(p.id);
            const entry = asEntry(p);
            return (
              <li
                key={p.id}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4"
                data-testid="hand-entry"
              >
                <EntryHead p={p} balances={balances} clientName={clientName} person={person} />
                <p className="m-0 flex flex-wrap items-center gap-2 text-sm">
                  <Status tone={why ? "action" : "pending"}>
                    {why
                      ? "Look at this"
                      : p.cashChecked
                        ? "Cash checked"
                        : p.method === "cash"
                          ? "Cash, for someone else to check"
                          : "Not on a statement yet"}
                  </Status>
                  {why ? <span data-testid="look-why">{lookText(why, entry)}</span> : null}
                </p>
                {why === "cash" ? (
                  <CheckCashForm paymentId={p.id} label={`Check the ${entryText(entry)}`} />
                ) : null}
                <ReceiptList receipts={receipts.get(p.id) ?? []} canAct />
                <details className="text-sm">
                  <summary className="cursor-pointer font-medium text-signal">
                    It was a mistake: reverse it
                  </summary>
                  <div className="mt-2">
                    <ReverseHandForm paymentId={p.id} label={`Reverse the ${entryText(entry)}`} />
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}
      {reversed.length > 0 ? (
        <details className="min-w-0 rounded-lg border border-line" data-testid="hand-reversed">
          <summary className="cursor-pointer px-4 py-3.5 font-semibold">
            Reversed · {reversed.length}
          </summary>
          <ul className="m-0 flex list-none flex-col gap-3 border-t border-line p-4">
            {reversed.map((p) => {
              const back = p.allocations.find((a) => a.entry === "reversal");
              return (
                <li key={p.id} className="flex min-w-0 flex-col gap-1">
                  <EntryHead p={p} balances={balances} clientName={clientName} person={person} />
                  {back ? (
                    <span className="text-xs text-fg-muted">
                      Reversed by {person(back.actorId)} on{" "}
                      {formatDate(back.createdAt.slice(0, 10))}
                      {back.reason ? `: ${back.reason}` : ""}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </>
  );
}

function EntryHead({
  p,
  balances,
  clientName,
  person,
}: {
  p: PaymentView;
  balances: ReadonlyMap<string, InvoiceBalance>;
  clientName: ReadonlyMap<string, string>;
  person: (id: string | null) => string;
}) {
  const invoices = p.allocations.filter((a) => a.entry === "allocation");
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="min-w-0 text-sm font-semibold break-words">
          {clientName.get(p.clientId) ?? "Client"}
        </span>
        <span className="font-heading text-lg font-medium tabular-nums">
          {formatNaira(p.amountKobo)}
        </span>
      </div>
      <span className="text-sm">
        {entryText(asEntry(p)).replace(/^₦[\d,.]+ /, "Paid ")} for{" "}
        {invoices.map((a, i) => (
          <span key={a.id}>
            {i > 0 ? ", " : ""}
            <Link href={`/app/invoices/${a.invoiceId}`} className="font-semibold">
              {balances.get(a.invoiceId)?.number ?? "an invoice"}
            </Link>
            {a.whtKobo > 0n ? ` (with ${formatNaira(a.whtKobo)} WHT)` : ""}
          </span>
        ))}
      </span>
      <span className="text-xs text-fg-muted">
        Entered by {person(p.confirmedBy)} on {formatDate(p.createdAt.slice(0, 10))}
        {p.reason ? `: ${p.reason}` : ""}
      </span>
    </div>
  );
}
