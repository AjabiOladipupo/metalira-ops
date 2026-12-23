import { canSeeArea, hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { CorrectionExplainer } from "@/components/correction-explainer";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { MoneyInOverview, moneyInFilters } from "@/app/app/_components/money-in-overview";
import { OrTooManyRows } from "@/app/app/_components/too-many-rows";
import { Status } from "@/components/status";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import {
  keepBalances,
  moneyInSentence,
  monthChoice,
  monthSpan,
} from "@/lib/billing/money-in-dashboard";
import { MATCH_LEVEL_LABEL } from "@/lib/billing/matching";
import { reverseAllocationExplainer } from "@/lib/corrections/payments";
import { entryText } from "@/lib/billing/hand-payments";
import { whtVarianceText } from "@/lib/billing/settlement";
import { formatDate } from "@/lib/dates";
import { formatNaira, koboToMajorString, type Kobo } from "@/lib/money";
import { monthLabel, parseMonthParam } from "@/lib/revenue/costs";
import { createServerSupabase } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { PAYMENT_EDITORS } from "@/server/business/collections/payments";
import {
  loadAccountLabels,
  loadClientNames,
  loadInvoiceBalances,
  loadLatestProposals,
  loadLinesById,
  loadMatchClients,
  loadPayments,
  loadWaitingCredits,
  type CreditLineView,
  type InvoiceBalance,
  type PaymentView,
  type StoredProposal,
} from "@/server/business/collections/payments-data";
import {
  loadReceiptsForPayments,
  type ReceiptView,
} from "@/server/business/collections/receipts-data";
import { loadHandEntries } from "@/server/business/collections/hand-payments-data";
import { loadStatementAccounts } from "@/server/business/collections/statements-data";
import { ageingFromBalances } from "@/server/business/collections/ageing-data";
import { organisationToday } from "@/server/business/contracts-data";
import { DEPOSIT_FROM_CREDIT_ROLES } from "@/server/business/invoicing/deposits";
import {
  isServicesCompany,
  loadDepositContracts,
  SERVICE_TYPE_OPTIONS,
} from "@/server/business/invoicing/deposits-data";
import { loadMoneyIn } from "@/server/business/money-in-dashboard";
import { getPageSession } from "@/server/identity/session";

import { BusinessChain } from "../_shell/business-chain";
import { canOpenPages } from "../_shell/can-open";
import { RouteGate } from "../_shell/slots";
import {
  AcceptMatchForm,
  AllocatePaymentForm,
  ChangeMatchForm,
  KeepAsCreditForm,
  ReverseAllocationForm,
  type InvoiceOption,
  type PrefilledAllocation,
} from "./_components/payment-forms";
import { ReceiptList } from "./_components/receipt-list";
import { DepositFromCreditForm } from "../invoices/_components/deposit-forms";
import { IgnoreLineForm } from "./statements/_components/line-forms";
import { creditQuestion, CreditQuestionPanel, HandEntriesTab } from "./_components/hand-entries";
import { UnlinkHandForm } from "./_components/hand-payment-forms";
import { AgeingTiles } from "./_components/ageing-tiles";

export const metadata: Metadata = { title: "Money in" };

const PATH = "/app/collections";
const TABS = ["suggested", "matched", "unmatched", "hand"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  suggested: "Suggested",
  matched: "Matched",
  unmatched: "Not matched",
  hand: "Entered by hand",
};

type Accounts = Map<string, { bankName: string; last4: string }>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** The payments the Matched tab lists at once, newest first. */
const MATCHED_SHOWN = 200;

/** Naira as a form sends it ("417780.00"); ₦0 as empty. */
const asField = (k: Kobo) => (k === 0n ? "" : koboToMajorString(k));

function SubNav() {
  const links = [
    { href: PATH, label: "Money in", current: true },
    { href: "/app/collections/money-out", label: "Money out", current: false },
    { href: "/app/collections/statements", label: "Bank statements", current: false },
    { href: "/app/collections/ageing", label: "Ageing", current: false },
    { href: "/app/collections/wht", label: "WHT credit notes", current: false },
  ];
  return (
    <nav
      aria-label="Money in and out"
      className="flex flex-wrap gap-x-5 gap-y-2 border-b border-line"
    >
      {links.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          aria-current={l.current ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 pb-2 text-sm font-medium no-underline",
            l.current ? "border-foreground text-foreground" : "border-transparent text-fg-muted",
          )}
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}

function CreditHead({ line, accounts }: { line: CreditLineView; accounts: Accounts }) {
  const bank = accounts.get(line.accountId)?.bankName ?? "Bank";
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-semibold break-words" data-testid="credit-narration">
          {line.narration || <span className="text-fg-muted">No narration</span>}
        </span>
        <span className="text-xs text-fg-muted">
          {bank} statement · imported {formatDate(line.importedAt.slice(0, 10))} · value date{" "}
          {formatDate(line.valueDate)}
        </span>
      </div>
      <span className="font-heading text-lg font-medium tabular-nums" data-testid="credit-amount">
        {formatNaira(line.amountKobo)}
      </span>
    </div>
  );
}

function prefilled(p: StoredProposal | undefined): PrefilledAllocation[] {
  return (p?.allocations ?? []).map((a) => ({
    invoiceId: a.invoiceId,
    amount: asField(a.amountKobo),
    wht: asField(a.whtKobo),
    vat: asField(a.vatWithheldKobo),
  }));
}

function DecideActions({
  line,
  proposal,
  invoiceOptions,
  clientOptions,
  held,
}: {
  line: CreditLineView;
  proposal: StoredProposal | undefined;
  invoiceOptions: InvoiceOption[];
  clientOptions: InvoiceOption[];
  /** Slice 13.8: it may be money entered by hand, so nothing but Ignore until that is answered. */
  held: boolean;
}) {
  const ignore = (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium text-signal">Ignore</summary>
      <div className="mt-2">
        <IgnoreLineForm lineId={line.id} />
      </div>
    </details>
  );
  if (held) return ignore;
  return (
    <div className="flex flex-col gap-2">
      {proposal?.allocations ? (
        <AcceptMatchForm
          lineId={line.id}
          allocations={prefilled(proposal)}
          creditKept={asField(proposal.creditKeptKobo)}
          label="Accept match"
        />
      ) : null}
      <details className="text-sm">
        <summary className="cursor-pointer font-medium text-signal">
          {proposal?.allocations ? "Change" : "Allocate"}
        </summary>
        <div className="mt-2">
          <ChangeMatchForm
            lineId={line.id}
            invoices={invoiceOptions}
            clients={clientOptions}
            defaults={prefilled(proposal)}
            defaultClientId={proposal?.clientId ?? null}
            creditKept={asField(proposal?.creditKeptKobo ?? 0n)}
          />
        </div>
      </details>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium text-signal">Keep as credit</summary>
        <div className="mt-2">
          <KeepAsCreditForm
            lineId={line.id}
            clients={clientOptions}
            defaultClientId={proposal?.clientId ?? null}
          />
        </div>
      </details>
      {ignore}
    </div>
  );
}

function PaymentRow({
  payment,
  line,
  accounts,
  balances,
  clientName,
  person,
  invoiceOptions,
  receipts,
}: {
  payment: PaymentView;
  line: CreditLineView | undefined;
  accounts: Accounts;
  balances: Map<string, InvoiceBalance>;
  clientName: string;
  person: (id: string | null) => string;
  invoiceOptions: InvoiceOption[];
  receipts: readonly ReceiptView[];
}) {
  const standing = payment.allocations.filter((a) => a.entry === "allocation");
  return (
    <li
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4"
      data-testid="matched-payment"
    >
      {line ? (
        <CreditHead line={line} accounts={accounts} />
      ) : (
        <div className="flex justify-between gap-2">
          <span className="text-sm">Value date {formatDate(payment.valueDate)}</span>
          <span className="font-heading text-lg font-medium tabular-nums">
            {formatNaira(payment.amountKobo)}
          </span>
        </div>
      )}
      <p className="m-0 flex flex-wrap items-center gap-2 text-sm">
        <Status tone="done">Matched</Status>
        <span className="font-semibold">{clientName}</span>
      </p>
      {standing.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {standing.map((a) => {
            const b = balances.get(a.invoiceId);
            const number = b?.number ?? "Invoice";
            return (
              <li
                key={a.id}
                className="flex flex-col gap-1.5 rounded-lg border border-line p-3"
                data-testid="allocation"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <Link href={`/app/invoices/${a.invoiceId}`} className="font-semibold">
                    {number}
                  </Link>
                  <span className="tabular-nums">
                    {formatNaira(a.amountKobo)}
                    {a.whtKobo > 0n ? ` + ${formatNaira(a.whtKobo)} WHT` : ""}
                    {a.vatWithheldKobo > 0n
                      ? ` + ${formatNaira(a.vatWithheldKobo)} VAT withheld`
                      : ""}
                  </span>
                </div>
                {b ? (
                  <span className="text-xs text-fg-muted" data-testid="allocation-invoice-status">
                    {b.settlement.status === "paid"
                      ? `${number} paid in full`
                      : `${number}: ${formatNaira(b.outstandingKobo)} still due`}
                    {b.settlement.whtVarianceKobo !== null
                      ? ` · ${whtVarianceText(b.settlement.whtVarianceKobo)}`
                      : ""}
                  </span>
                ) : null}
                {a.reversed ? (
                  <span className="text-xs font-medium">Reversed</span>
                ) : (
                  <details className="text-sm">
                    <summary className="cursor-pointer font-medium text-signal">Reverse</summary>
                    <div className="mt-2 flex flex-col gap-3">
                      <CorrectionExplainer
                        {...reverseAllocationExplainer({
                          invoiceNumber: number,
                          paymentKobo: payment.amountKobo,
                          amountKobo: a.amountKobo,
                          whtKobo: a.whtKobo,
                          vatWithheldKobo: a.vatWithheldKobo,
                          invoice: b
                            ? {
                                paidInFull: b.settlement.status === "paid",
                                outstandingKobo: b.outstandingKobo,
                              }
                            : null,
                        })}
                      />
                      <ReverseAllocationForm
                        allocationId={a.id}
                        label={`Reverse the allocation to ${number}`}
                      />
                    </div>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {payment.creditKeptKobo > 0n ? (
        <p className="m-0 text-sm">{formatNaira(payment.creditKeptKobo)} kept as credit.</p>
      ) : null}
      {payment.source === "hand" ? (
        <div className="flex flex-col gap-2 text-sm" data-testid="linked-by-hand">
          <p className="m-0">
            {entryText({
              method: payment.method ?? "transfer",
              amountKobo: payment.amountKobo,
              paidOn: payment.paidOn,
            })}
            , entered by hand and linked to this bank credit. It is counted once.
            {payment.linkNote ? ` ${payment.linkNote}.` : ""}
          </p>
          {payment.statementLineId ? (
            <details>
              <summary className="cursor-pointer font-medium text-signal">
                Not the same payment: undo the link
              </summary>
              <div className="mt-2">
                <UnlinkHandForm lineId={payment.statementLineId} />
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
      <p className="m-0 text-xs text-fg-muted" data-testid="confirmed-by">
        {payment.confirmation === "auto"
          ? "Matched automatically: an exact match of amount and invoice number."
          : `Confirmed by ${person(payment.confirmedBy)}${payment.reason ? `: ${payment.reason}` : "."}`}
      </p>
      <ReceiptList receipts={receipts} canAct />
      {payment.unallocatedKobo > 0n ? (
        <details className="text-sm" open>
          <summary className="cursor-pointer font-medium text-signal">
            {formatNaira(payment.unallocatedKobo)} to allocate again
          </summary>
          <div className="mt-2">
            <AllocatePaymentForm paymentId={payment.id} invoices={invoiceOptions} />
          </div>
        </details>
      ) : null}
    </li>
  );
}

async function CollectionsPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/collections">["searchParams"];
}) {
  const [session, query] = await Promise.all([getPageSession(), searchParams]);
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const canEdit = hasAnyPack(access, PAYMENT_EDITORS);
  const supabase = await createServerSupabase();
  const today = await organisationToday(supabase, organisationId);
  const [balancesList, accountOptions, clientNames, opens] = await Promise.all([
    loadInvoiceBalances(supabase, organisationId, { today }),
    canEdit ? loadStatementAccounts(supabase, organisationId) : Promise.resolve([]),
    loadClientNames(supabase, organisationId),
    canOpenPages("/app/unbilled"),
  ]);
  // Slice 13.11: the filters only narrow, and only to a client the person can read; anything else
  // in the address is ignored.
  const thisMonth = `${today.slice(0, 7)}-01`;
  const month = monthChoice(parseMonthParam(first(query.month)), thisMonth);
  const askedClient = first(query.client) ?? "";
  const askedName = clientNames.get(askedClient);
  const client = askedName === undefined ? null : { id: askedClient, name: askedName };
  const filtered = month !== null || client !== null;
  const figures = await loadMoneyIn(supabase, organisationId, {
    access,
    seesToBill: opens["/app/unbilled"],
    balances: balancesList,
    client,
    month,
    thisMonth,
    today,
  });
  const tabParam = first(query.tab);
  const tab: Tab = TABS.includes(tabParam as Tab) ? (tabParam as Tab) : "suggested";
  const href = (change: Record<string, string | null>) => {
    const p = new URLSearchParams();
    if (canEdit && tabParam) p.set("tab", tab);
    if (month) p.set("month", month.slice(0, 7));
    if (client) p.set("client", client.id);
    for (const [k, v] of Object.entries(change)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    const search = p.toString();
    return search ? `${PATH}?${search}` : PATH;
  };
  const inForce = accountOptions.find((a) => a.status === "active");

  const header = (
    <>
      <BusinessChain
        current="money_in"
        known={{
          open: balancesList.filter((b) => b.outstandingKobo > 0n).length,
          ...(client === null && !figures.toBill.hidden ? { toDraft: figures.toBill.toDraft } : {}),
        }}
      />
      <PageHeader
        title="Money in"
        description={moneyInSentence(figures)}
        actions={
          canEdit ? (
            <Link
              href="/app/collections/statements"
              className="inline-flex h-11 items-center rounded-lg bg-action px-5 text-sm font-semibold text-on-action no-underline hover:opacity-85"
            >
              Import bank statement
            </Link>
          ) : null
        }
      />
      <SubNav />
      <FilterBar
        label="Filter money in"
        filters={moneyInFilters({ month, thisMonth, client, clients: clientNames, href })}
        clearHref={filtered ? href({ month: null, client: null }) : undefined}
      />
      <MoneyInOverview figures={figures} ageingHref="/app/collections/ageing" />
      <details className="min-w-0 rounded-lg border border-line" data-testid="every-age">
        <summary className="cursor-pointer px-4 py-3.5 font-semibold">
          Every age, with its invoices counted
        </summary>
        <div className="border-t border-line p-4">
          <AgeingTiles
            ageing={ageingFromBalances(
              keepBalances(balancesList, { clientId: client?.id ?? null, month }),
              today,
            )}
            href="/app/collections/ageing"
          />
        </div>
      </details>
    </>
  );

  if (!canEdit) {
    return (
      <>
        {header}
        <p className="m-0 text-sm text-fg-muted" data-testid="summary-only">
          Statement lines name payers: the owner and Finance match them here. Each invoice shows
          what has been paid.
        </p>
      </>
    );
  }

  const [waiting, clients, payments, accounts, hand] = await Promise.all([
    loadWaitingCredits(supabase, organisationId),
    loadMatchClients(supabase, organisationId),
    loadPayments(supabase, organisationId, {
      limit: MATCHED_SHOWN,
      ...(client ? { clientId: client.id } : {}),
      valued: month ? monthSpan(month) : null,
    }),
    loadAccountLabels(supabase, organisationId),
    loadHandEntries(supabase, organisationId),
  ]);
  const actorIds = [
    ...new Set(
      [...payments, ...hand.open, ...hand.reversed].flatMap((p) => [
        ...(p.confirmedBy ? [p.confirmedBy] : []),
        ...(p.reversed ? p.allocations.flatMap((a) => (a.actorId ? [a.actorId] : [])) : []),
      ]),
    ),
  ];
  const [proposals, paidLines, profiles, receipts] = await Promise.all([
    loadLatestProposals(
      supabase,
      organisationId,
      waiting.map((l) => l.id),
    ),
    loadLinesById(
      supabase,
      organisationId,
      payments.flatMap((p) => (p.statementLineId ? [p.statementLineId] : [])),
    ),
    actorIds.length > 0
      ? supabase.from("profiles").select("user_id, full_name").in("user_id", actorIds)
      : Promise.resolve({ data: [] as { user_id: string; full_name: string | null }[] }),
    loadReceiptsForPayments(
      supabase,
      organisationId,
      [...payments, ...hand.open].map((p) => p.id),
    ),
  ]);
  const people = new Map<string, string>();
  for (const p of profiles.data ?? []) if (p.full_name) people.set(p.user_id, p.full_name);
  const person = (id: string | null) => (id && people.get(id)) || "a manager";
  const balances = new Map(balancesList.map((b) => [b.invoiceId, b]));
  const clientName = new Map(clients.map((c) => [c.id, c.name]));

  const invoiceOptions: InvoiceOption[] = balancesList
    .filter((b) => b.outstandingKobo > 0n)
    .map((b) => ({
      value: b.invoiceId,
      label: `${b.number} · ${clientName.get(b.clientId) ?? "Client"} · ${formatNaira(b.outstandingKobo)} due`,
    }));
  const clientOptions: InvoiceOption[] = clients
    .map((c) => ({ value: c.id, label: c.name }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const suggested = waiting.filter((l) => {
    const p = proposals.get(l.id);
    return p !== undefined && p.level !== "none";
  });
  const unmatched = waiting.filter((l) => {
    const p = proposals.get(l.id);
    return p === undefined || p.level === "none";
  });
  // FP.5 (answer 7): a services company can turn an unmatched credit into a deposit invoice.
  const depositContracts =
    tab === "unmatched" &&
    unmatched.length > 0 &&
    hasAnyPack(access, DEPOSIT_FROM_CREDIT_ROLES) &&
    // Security review M1: the deposit is an invoice, so the role must show Invoices too.
    canSeeArea(access, "invoices") &&
    (await isServicesCompany(supabase, organisationId))
      ? await loadDepositContracts(supabase, organisationId)
      : [];
  const counts: Record<Tab, number> = {
    suggested: suggested.length,
    matched: payments.length,
    unmatched: unmatched.length,
    hand: hand.open.length,
  };
  // Slice 13.8: the tab is there once something was entered by hand.
  const usesHand = hand.open.length + hand.reversed.length > 0 || tab === "hand";
  const asked = (line: CreditLineView, p: StoredProposal | undefined) => {
    const question = creditQuestion(line, p, hand, balances);
    return question ? (
      <CreditQuestionPanel
        line={line}
        question={question}
        balances={balances}
        clientName={clientName}
        invoiceOptions={invoiceOptions}
      />
    ) : null;
  };
  /**
   * The credit may be an entry's money: the database refuses it until the person says which it is, so
   * only Ignore is offered beside the question.
   */
  const held = (line: CreditLineView, p: StoredProposal | undefined) =>
    creditQuestion(line, p, hand, balances)?.likely ?? false;
  const nothingOutstanding =
    balancesList.every((b) => b.outstandingKobo === 0n) && waiting.length === 0;

  return (
    <>
      {header}
      <p className="m-0 text-sm text-fg-muted">
        Below are the credits on your bank statements, matched to the invoices they pay.
        {inForce ? ` Paid into ${inForce.label}.` : ""} An exact match of amount and invoice number
        is recorded for you; the rest wait in Suggested for you to decide.
      </p>
      {nothingOutstanding && payments.length === 0 && !filtered && !usesHand ? (
        <EmptyState
          illustration={<Illustration name="all-collected" size="empty" decorative />}
          message="Nothing is outstanding. Import a bank statement to match new payments."
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="/app/collections/statements">Import a bank statement</Link>
            </Button>
          }
          help="money-in"
        />
      ) : (
        <>
          <nav aria-label="Money in" className="flex flex-wrap gap-2">
            {TABS.filter((t) => t !== "hand" || usesHand).map((t) => (
              <Link
                key={t}
                href={href({ tab: t })}
                aria-current={t === tab ? "page" : undefined}
                className={cn(
                  "rounded-lg border px-3 py-2 text-sm font-medium no-underline",
                  t === tab ? "border-foreground text-foreground" : "border-line text-fg-muted",
                )}
                data-testid={`tab-${t}`}
              >
                {TAB_LABEL[t]} · {counts[t]}
              </Link>
            ))}
          </nav>
          {filtered ? (
            <p className="m-0 type-caption text-fg-muted" data-testid="tabs-narrowed">
              {tab === "hand"
                ? `Entries${client ? ` for ${client.name}` : " for every client"}, of every month.`
                : tab === "matched"
                  ? `Payments${client ? ` from ${client.name}` : ""}${
                      month ? ` dated ${monthLabel(month)} by the bank` : ""
                    }.`
                  : "Every credit waiting for you is listed: the filters change the figures above and Matched only."}
            </p>
          ) : null}
          {tab === "matched" && payments.length === MATCHED_SHOWN ? (
            <p className="m-0 type-caption text-fg-muted">
              The newest {MATCHED_SHOWN} are listed. Choose a month or a client to see older ones.
            </p>
          ) : null}

          {tab === "suggested" ? (
            suggested.length === 0 ? (
              nothingOutstanding ? (
                <EmptyState
                  illustration={<Illustration name="all-collected" size="empty" decorative />}
                  message="Nothing is outstanding and no credit is waiting."
                  noAction="A tab of the queue above; the header imports a statement."
                />
              ) : (
                <EmptyState
                  message="No credit is waiting for you."
                  noAction="A tab of the queue above; the header imports a statement."
                />
              )
            ) : (
              <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {suggested.map((line) => {
                  const p = proposals.get(line.id)!;
                  return (
                    <li
                      key={line.id}
                      className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4"
                      data-testid="suggested-credit"
                    >
                      <CreditHead line={line} accounts={accounts} />
                      <p className="m-0 flex flex-wrap items-center gap-2 text-sm">
                        <Status tone="action">{MATCH_LEVEL_LABEL[p.level]}</Status>
                        <span className="font-semibold" data-testid="suggested-invoices">
                          {p.candidateInvoiceIds
                            .map((id) => balances.get(id)?.number ?? "")
                            .filter(Boolean)
                            .join(", ")}
                        </span>
                      </p>
                      <p className="m-0 text-sm" data-testid="suggested-reason">
                        {p.reason}
                      </p>
                      {asked(line, p)}
                      <DecideActions
                        line={line}
                        proposal={p}
                        invoiceOptions={invoiceOptions}
                        clientOptions={clientOptions}
                        held={held(line, p)}
                      />
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}

          {tab === "hand" ? (
            <HandEntriesTab
              hand={hand}
              balances={balances}
              clientName={clientName}
              person={person}
              receipts={receipts}
              clientId={client?.id ?? null}
            />
          ) : null}

          {tab === "matched" ? (
            payments.length === 0 ? (
              <EmptyState
                message={
                  filtered
                    ? `No payment${client ? ` from ${client.name}` : ""}${
                        month ? ` dated ${monthLabel(month)} by the bank` : ""
                      } is matched. Clear the filters to see the others.`
                    : "No payment is matched yet."
                }
                noAction="A tab of the queue above; the header imports a statement."
              />
            ) : (
              <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {payments.map((payment) => (
                  <PaymentRow
                    key={payment.id}
                    payment={payment}
                    line={paidLines.get(payment.statementLineId ?? "")}
                    accounts={accounts}
                    balances={balances}
                    clientName={clientName.get(payment.clientId) ?? "Client"}
                    person={person}
                    invoiceOptions={invoiceOptions.filter(
                      (o) => balances.get(o.value)?.clientId === payment.clientId,
                    )}
                    receipts={receipts.get(payment.id) ?? []}
                  />
                ))}
              </ul>
            )
          ) : null}

          {tab === "unmatched" ? (
            unmatched.length === 0 ? (
              <EmptyState
                message="Every credit is matched or waiting in Suggested."
                noAction="A tab of the queue above; nothing is left to do here."
              />
            ) : (
              <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {unmatched.map((line) => {
                  const p = proposals.get(line.id);
                  return (
                    <li
                      key={line.id}
                      className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4"
                      data-testid="unmatched-credit"
                    >
                      <CreditHead line={line} accounts={accounts} />
                      <p className="m-0 flex flex-wrap items-center gap-2 text-sm">
                        <Status tone="pending">Not matched</Status>
                        <span>{p?.reason ?? "Not checked yet. Reload the page in a moment."}</span>
                      </p>
                      {asked(line, p)}
                      <DecideActions
                        line={line}
                        proposal={p}
                        invoiceOptions={invoiceOptions}
                        clientOptions={clientOptions}
                        held={held(line, p)}
                      />
                      {depositContracts.length > 0 && !held(line, p) ? (
                        <details className="text-sm">
                          <summary className="cursor-pointer font-medium text-signal">
                            Make a deposit invoice
                          </summary>
                          <div className="mt-2">
                            <DepositFromCreditForm
                              statementLineId={line.id}
                              contracts={depositContracts}
                              serviceTypes={SERVICE_TYPE_OPTIONS}
                            />
                          </div>
                        </details>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}
        </>
      )}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/collections">) {
  return (
    <RouteGate href={PATH}>
      <OrTooManyRows render={() => CollectionsPage({ searchParams })} />
    </RouteGate>
  );
}
