import { hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { OrTooManyRows } from "@/app/app/_components/too-many-rows";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { byHandText, HAND_DAYS_BACK } from "@/lib/billing/hand-payments";
import type { DraftWarning } from "@/lib/billing/drafts";
import { BankVerificationNote } from "../_components/bank-verification-note";
import {
  depositDateLine,
  finalInvoiceRows,
  invoiceVatRowLabel,
  printedQuantity,
  printedRate,
  type InvoiceDocumentLine,
} from "@/lib/billing/invoice-document";
import { formatInvoiceNumber } from "@/lib/billing/numbers";
import { formatPeriod } from "@/lib/billing/pricing";
import { whtVarianceText } from "@/lib/billing/settlement";
import {
  formatVatRate,
  printedSmallBusinessFooter,
  vatOffWording,
  vatWording,
  type InvoiceVatTreatment,
} from "@/lib/billing/vat";
import { vatProofRequest } from "@/lib/billing/withholding-evidence";
import { addDays, formatDate, formatDateTime } from "@/lib/dates";
import { formatNaira, koboToMajorString, type Kobo } from "@/lib/money";
import { SERVICE_TYPE_LABELS, serviceTypesFor } from "@/lib/rate-cards";
import { SoloBankChangeBanner } from "@/components/solo-bank-change-banner";
import { createServerSupabase } from "@/lib/supabase/server";
import { invoiceOwing, invoiceSendState, postedInvoiceNext } from "@/lib/billing/chain";
import { PAYMENT_EDITORS } from "@/server/business/collections/payments";
import {
  loadInvoiceBalances,
  type InvoiceBalance,
} from "@/server/business/collections/payments-data";
import { canImportStatements } from "@/server/business/collections/statements";
import { RECEIPT_EDITORS, RECEIPT_READERS } from "@/server/business/collections/receipts";
import {
  loadReceiptsForInvoice,
  type ReceiptView,
} from "@/server/business/collections/receipts-data";
import { organisationToday } from "@/server/business/contracts-data";
import {
  INVOICE_DRAFTERS,
  INVOICE_POSTERS,
  INVOICE_READERS,
} from "@/server/business/invoicing/invoices";
import { INVOICE_PDF_READERS, contactsLabel } from "@/server/business/invoicing/invoice-sends";
import {
  checkDraft,
  invoiceStatus,
  loadInvoice,
  loadInvoiceSending,
  type DraftCheck,
  type InvoiceSending,
  type InvoiceSendView,
} from "@/server/business/invoicing/invoices-data";
import { loadContractDeposits } from "@/server/business/invoicing/invoice-drafts";
import { getPageSession } from "@/server/identity/session";
import {
  loadInvoiceReminders,
  loadReminderPauses,
  reminderStatusText,
  type InvoiceReminder,
} from "@/server/business/collections/ageing-data";
import { AGEING_READERS, REMINDER_PAUSERS } from "@/server/business/collections/reminders";
import {
  PauseRemindersForm,
  ResumeRemindersForm,
} from "../../collections/_components/reminder-forms";

import { MarkPaidForm } from "../../collections/_components/hand-payment-forms";
import { ReceiptList } from "../../collections/_components/receipt-list";
import { canOpenPages } from "../../_shell/can-open";
import { RouteGate } from "../../_shell/slots";
import { PostedNextSteps } from "../_components/posted-next-steps";
import {
  AddLineForm,
  DiscardDraftForm,
  DownloadPdfButton,
  MakePdfForm,
  PostAndSendForm,
  PostInvoiceForm,
  RefreshDraftForm,
  RemoveLineForm,
  SendInvoiceForm,
} from "../_components/invoice-forms";
import { DeductDepositForm, RemoveDeductionForm } from "../_components/deposit-forms";
import { StatusChip } from "../_components/status-chip";
import { CreditNotesSection } from "./credit-notes-section";

export const metadata: Metadata = { title: "Invoice" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function one(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function vatRowLabel(treatment: InvoiceVatTreatment, bps: number): string | null {
  if (treatment === "standard") return `VAT ${formatVatRate(bps)}`;
  if (treatment === "zero_rated") return "VAT 0.00%";
  return null;
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter((w) => /^[A-Za-z]/.test(w) && !/^(ltd|limited|plc|nig)$/i.test(w))
      .slice(0, 3)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "Co"
  );
}

const SEND_STATUS: Record<InvoiceSendView["status"], string> = {
  pending: "Sending",
  sent: "Sent",
  failed: "Didn't go",
  not_configured: "Not sent: email isn't set up",
  refused_cap: "Refused: daily email limit",
};

const SEND_KIND: Record<InvoiceSendView["kind"], string> = {
  invoice: "Invoice",
  credit_note: "Credit note",
  receipt: "Receipt",
  reminder: "Reminder",
};

/** What the client is expected to pay now: what is owed, less the tax it still holds back. */
function markPaidDefaults(b: InvoiceBalance): { amount: string; wht: string; vat: string } {
  const field = (k: Kobo) => (k > 0n ? koboToMajorString(k) : "");
  const left = (expected: Kobo, recorded: Kobo) => (expected > recorded ? expected - recorded : 0n);
  const wht = b.clientDeductsWht === "expected" ? left(b.expectedWhtKobo, b.whtRecordedKobo) : 0n;
  const vat = b.clientWithholdsVat ? left(b.expectedVatWithheldKobo, b.vatWithheldKobo) : 0n;
  // Tax held back never makes the amount nothing: a small balance is offered whole.
  return b.outstandingKobo > wht + vat
    ? { amount: field(b.outstandingKobo - wht - vat), wht: field(wht), vat: field(vat) }
    : { amount: field(b.outstandingKobo), wht: "", vat: "" };
}

interface DocLine {
  key: string;
  description: string;
  source: string;
  quantity: string;
  rate: string;
  amountKobo: Kobo;
  manualIndex: number | null;
  note: string | null;
  /** FP.5: the deposit a deduction line takes from (its Remove button). */
  depositInvoiceId: string | null;
}

/**
 * One invoice (slice 6.2), laid out as on the Simulate board: the company, "Invoice INV-0412 ·
 * date", "Due …", Bill to, Work, the lines with their source, Subtotal, VAT and Total due, and
 * "Pay by bank transfer". A draft is priced again on every view, so a stale draft says so and
 * can be refreshed; it lists held-out work and the warnings that stop posting. A posted invoice
 * shows only what was posted: it never changes.
 */
async function InvoicePage({
  params,
  searchParams,
}: {
  params: PageProps<"/app/invoices/[invoiceId]">["params"];
  searchParams: PageProps<"/app/invoices/[invoiceId]">["searchParams"];
}) {
  const { invoiceId } = await params;
  const query = await searchParams;
  if (!UUID.test(invoiceId)) notFound();
  const session = await getPageSession();
  if (!session?.active || !hasAnyPack(session.active.access, INVOICE_READERS)) {
    redirect(NO_ACCESS_PATH);
  }
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const today = await organisationToday(supabase, organisationId);
  const invoice = await loadInvoice(supabase, organisationId, invoiceId, today);
  if (!invoice) notFound();
  const canDraft = hasAnyPack(access, INVOICE_DRAFTERS);
  const canPost = hasAnyPack(access, INVOICE_POSTERS);
  const canDownload = hasAnyPack(access, INVOICE_PDF_READERS);
  const isDraft = invoice.lifecycle === "draft";
  const isPosted = invoice.lifecycle === "posted";

  let sending: InvoiceSending | null = null;
  if (isPosted) {
    try {
      sending = await loadInvoiceSending(supabase, organisationId, invoice);
    } catch {
      sending = null;
    }
  }

  // Reminders (slice 6.8): the reminders that named this invoice and whether it is paused.
  let reminders: InvoiceReminder[] = [];
  let invoicePaused: { paused: boolean; reason: string | null } = { paused: false, reason: null };
  let clientPaused = false;
  const readsPauses = hasAnyPack(access, AGEING_READERS);
  const canPause = hasAnyPack(access, REMINDER_PAUSERS);
  if (isPosted) {
    try {
      const [list, pauses] = await Promise.all([
        loadInvoiceReminders(supabase, organisationId, invoice.id),
        loadReminderPauses(supabase, organisationId, {
          clientId: invoice.clientId,
          readable: readsPauses,
        }),
      ]);
      reminders = list;
      invoicePaused = pauses.invoice(invoice.id);
      clientPaused = pauses.client(invoice.clientId).paused;
    } catch {
      reminders = [];
    }
  }

  // Slice 6.6: the receipts that paid it (owner, admin and Finance read receipts).
  let receipts: ReceiptView[] = [];
  if (isPosted && hasAnyPack(access, RECEIPT_READERS)) {
    try {
      receipts = await loadReceiptsForInvoice(supabase, organisationId, invoice.id);
    } catch {
      receipts = [];
    }
  }

  let check: DraftCheck | null = null;
  let checkError = false;
  if (isDraft) {
    try {
      check = await checkDraft(supabase, organisationId, invoice, today);
    } catch {
      checkError = true;
    }
  }

  // The company and the client: as posted, or as they are now for a draft.
  const [org, billing, bank] = await Promise.all([
    isDraft
      ? supabase
          .from("organisations")
          .select("name, legal_name, trading_name, rc_number, tin, address, business_type")
          .eq("id", organisationId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    isDraft
      ? supabase.rpc("client_billing", {
          p_organisation_id: organisationId,
          p_client_id: invoice.clientId,
        })
      : Promise.resolve({ data: null }),
    !isDraft && invoice.lifecycle === "posted"
      ? supabase
          .from("invoices")
          .select("organisation_bank_accounts(bank_name, bank_account_last4)")
          .eq("organisation_id", organisationId)
          .eq("id", invoice.id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const o = org.data as {
    name: string;
    legal_name: string | null;
    trading_name: string | null;
    rc_number: string | null;
    tin: string | null;
    address: string | null;
    business_type: string | null;
  } | null;
  const b = (
    billing.data as
      { legal_name: string | null; billing_address: string | null; tin: string | null }[] | null
  )?.[0];
  const supplier = isDraft
    ? {
        legalName: o?.legal_name ?? o?.name ?? "",
        rcNumber: o?.rc_number ?? null,
        tin: o?.tin ?? null,
        address: o?.address ?? null,
      }
    : {
        legalName: invoice.supplier.legalName ?? "",
        rcNumber: invoice.supplier.rcNumber,
        tin: invoice.supplier.tin,
        address: invoice.supplier.address,
      };
  const billTo = isDraft
    ? {
        name: b?.legal_name ?? invoice.clientName,
        address: b?.billing_address ?? null,
        tin: b?.tin ?? null,
      }
    : {
        name: invoice.billTo.legalName ?? invoice.clientName,
        address: invoice.billTo.address,
        tin: invoice.billTo.tin,
      };
  const postedBank = (
    bank.data as {
      organisation_bank_accounts: { bank_name: string; bank_account_last4: string } | null;
    } | null
  )?.organisation_bank_accounts;
  const payTo = isDraft
    ? (check?.bank ?? null)
    : postedBank
      ? { name: postedBank.bank_name, last4: postedBank.bank_account_last4 }
      : null;

  // Lines: a draft shows the figures priced now when it isn't stale, else what was stored.
  let manualCount = 0;
  const lines: DocLine[] = invoice.lines.map((l) => {
    const manualIndex = l.kind === "manual" ? ++manualCount : null;
    return {
      key: l.id,
      description: l.description,
      source:
        l.kind === "manual"
          ? `${l.disbursement ? "Disbursement at cost" : "Added by hand"}${l.manualReason ? `: ${l.manualReason}` : ""}`
          : l.kind === "deposit"
            ? "Advance deposit, VAT charged now"
            : l.kind === "deposit_deduction"
              ? `${l.sourceSummary}${l.deductionVatKobo ? `, with ${formatNaira(-l.deductionVatKobo)} VAT` : ""}`
              : l.sourceSummary,
      quantity: printedQuantity(l),
      rate: printedRate(l),
      amountKobo: l.amountKobo,
      manualIndex,
      note: l.kind === "manual" && !l.vatable ? "No VAT, no WHT" : null,
      depositInvoiceId: l.kind === "deposit_deduction" ? l.depositInvoiceId : null,
    };
  });
  // FP.5 (answer 4): a final invoice shows the gross sum, each deposit with its VAT, the balance.
  const finalRows = finalInvoiceRows(
    invoice.lines.map((l) => ({
      ...l,
      ...(l.deductionVatKobo !== null ? { deductionVatKobo: l.deductionVatKobo } : {}),
    })) as InvoiceDocumentLine[],
    invoiceVatRowLabel(invoice.vatTreatment, invoice.vatRateBps) !== null,
  );
  const periodText =
    depositDateLine({
      deposit: invoice.deposit ? { paidOn: invoice.deposit.paidOn } : null,
      periodFrom: invoice.periodFrom,
    }) ?? formatPeriod({ from: invoice.periodFrom, to: invoice.periodTo });
  // FP.5: deposits this regular draft can deduct (posted, of its contract, with something left).
  // Money review M2: only what the client has paid of a deposit is deducted; one with nothing
  // paid yet is named, so the person knows to record its payment first.
  let deductible: { value: string; label: string }[] = [];
  let awaitingPayment: string[] = [];
  if (isDraft && canDraft && !invoice.deposit) {
    try {
      const deducted = new Set(invoice.lines.map((l) => l.depositInvoiceId).filter(Boolean));
      const open = (
        await loadContractDeposits(supabase, organisationId, invoice.contractId, invoice.id)
      ).filter((d) => d.availableKobo > 0n && !deducted.has(d.invoiceId));
      deductible = open
        .filter((d) => d.deductibleKobo > 0n)
        .map((d) => ({
          value: d.invoiceId,
          label: `${d.number} · ${formatNaira(d.deductibleKobo)} paid and left before VAT`,
        }));
      awaitingPayment = open.filter((d) => d.deductibleKobo <= 0n).map((d) => d.number);
    } catch {
      deductible = [];
      awaitingPayment = [];
    }
  }
  const number = invoice.number ?? (check ? formatInvoiceNumber(check.nextNumber) : null);
  const vatLabel = vatRowLabel(invoice.vatTreatment, invoice.vatRateBps);
  const wording = vatWording(invoice.vatTreatment);
  // AC.2: a draft shows the footer it would print now (the live check), a posted invoice the one
  // it was posted with.
  const smallBusinessFooter =
    invoice.vatTreatment !== "not_registered"
      ? null
      : isDraft
        ? check
          ? check.draft.smallBusinessFooter
          : invoice.smallBusinessFooter || null
        : printedSmallBusinessFooter(invoice.smallBusinessFooter);
  const warnings: DraftWarning[] = check?.draft.warnings ?? [];
  const blocking = warnings.filter((w) => w.blocksPosting);
  const earliestIssue = (() => {
    const week = addDays(today, -7);
    const latest = check?.latestIssueDate ?? null;
    // Never before the latest posted invoice, nor before the period ends.
    return [week, latest ?? week, invoice.periodTo].sort().at(-1)!;
  })();
  // The notice prints the invoice's own number, never the query text (security review L1).
  const posted =
    invoice.lifecycle === "posted" && one(query.posted) === invoice.number ? invoice.number : "";
  const sentFlag = one(query.sent);
  const postedNotice = !posted
    ? ""
    : sentFlag === "sent"
      ? `${posted} is posted and sent. It never changes: a correction is a credit note.`
      : sentFlag === "refused"
        ? `${posted} is posted, but the email didn't go. Send it from here when you're ready.`
        : sentFlag === "off"
          ? `${posted} is posted. Email isn't set up here, so nothing went out.`
          : `${posted} is posted. It never changes: a correction is a credit note.`;
  const status = invoiceStatus(invoice, today);
  // Slice 11.10: what follows a posted invoice that still owes something.
  const canOpenMoneyIn = isPosted
    ? (await canOpenPages("/app/collections"))["/app/collections"]
    : false;
  // Slice 13.8: "Mark as paid", for the people who confirm payments on Money in.
  const canMarkPaid =
    canOpenMoneyIn &&
    hasAnyPack(access, PAYMENT_EDITORS) &&
    invoiceOwing(invoice.balance?.outstandingKobo);
  const otherOpen = canMarkPaid
    ? (
        await loadInvoiceBalances(supabase, organisationId, {
          today,
          clientId: invoice.clientId,
          openOnly: true,
        })
      )
        .filter((o) => o.invoiceId !== invoice.id)
        .map((o) => ({
          value: o.invoiceId,
          label: `${o.number} · ${formatNaira(o.outstandingKobo)} due`,
        }))
    : [];
  const handText =
    invoice.balance && invoice.settlement
      ? byHandText(invoice.settlement, invoice.balance.byHand, invoice.balance.paidKobo)
      : null;
  const postedNext = isPosted
    ? postedInvoiceNext({
        // Fails closed: with no balance read there is no panel, never a prompt about an unknown debt.
        owing: invoiceOwing(invoice.balance?.outstandingKobo),
        sendState: invoiceSendState(sending?.invoiceEmailRows ?? null),
        canSend: canPost,
        hasRecipient: Boolean(sending?.recipients),
        canUploadStatement: canOpenMoneyIn && canImportStatements(access),
      })
    : null;

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Link href="/app/invoices" className="text-[13px] text-fg-muted">
            Invoices
          </Link>
          <h1 className="m-0 type-h1 break-words" data-testid="invoice-title">
            {invoice.number ?? (invoice.deposit ? "Draft deposit invoice" : "Draft invoice")} ·{" "}
            {invoice.clientName}
          </h1>
          <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 type-body-lg text-fg-muted">
            <span>
              {invoice.contractReference} · {periodText}
            </span>
            <StatusChip status={status} />
          </p>
          {handText ? (
            <p className="m-0 text-sm font-medium" data-testid="by-hand">
              {handText}.
            </p>
          ) : null}
        </div>
      </header>

      <SoloBankChangeBanner organisationId={organisationId} />
      {isDraft ? <BankVerificationNote organisationId={organisationId} /> : null}

      {postedNotice ? (
        <p role="status" className="m-0 text-sm font-medium" data-testid="posted-notice">
          {postedNotice}
        </p>
      ) : null}
      {postedNext ? <PostedNextSteps next={postedNext} /> : null}
      {invoice.lifecycle === "discarded" ? (
        <p role="status" className="m-0 text-sm">
          Discarded on {formatDate(invoice.discardedAt!.slice(0, 10))}: {invoice.discardReason}. Its
          work went back to Ready to bill.
        </p>
      ) : null}
      {invoice.billedEarlyReason ? (
        <p className="m-0 text-sm text-fg-muted">
          Billed before the period ended: {invoice.billedEarlyReason}.
        </p>
      ) : null}

      {isDraft && (check?.stale || checkError) ? (
        <div
          role="alert"
          data-testid="draft-stale"
          className="rounded-xl border border-foreground bg-surface p-4 text-sm"
        >
          {checkError
            ? "This draft can't be priced right now. Reload the page, or refresh the draft."
            : "Something changed since this draft was made: refresh it before posting. The figures below are the draft's."}
        </div>
      ) : null}
      {warnings.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm" aria-label="Warnings">
          {warnings.map((w) => (
            <li key={w.code} data-testid={`draft-warning-${w.code}`}>
              <span className="font-medium">{w.blocksPosting ? "Before posting: " : "Note: "}</span>
              {w.message}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-start gap-5">
        <article
          aria-label="Invoice"
          data-testid="invoice-document"
          className="flex min-w-0 flex-[999_1_560px] flex-col gap-5 rounded-xl border border-line p-4 sm:p-8"
        >
          <div className="flex flex-wrap justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <span
                aria-hidden="true"
                className="flex size-[52px] shrink-0 items-center justify-center rounded-lg bg-foreground font-heading text-[17px] font-bold text-background"
              >
                {initials(supplier.legalName)}
              </span>
              <span className="flex min-w-0 flex-col text-[13px] text-fg-muted">
                <span className="text-[15px] font-semibold break-words text-foreground">
                  {supplier.legalName}
                </span>
                <span>
                  {[
                    supplier.rcNumber ? `RC ${supplier.rcNumber}` : null,
                    supplier.tin ? `TIN ${supplier.tin}` : "No TIN yet",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                {supplier.address ? <span className="break-words">{supplier.address}</span> : null}
              </span>
            </div>
            <div className="flex flex-col gap-0.5 text-right">
              <span className="font-heading text-[28px] font-bold">Invoice</span>
              <span className="text-sm" data-testid="invoice-number">
                {invoice.number
                  ? `${invoice.number} · ${formatDate(invoice.issueDate!)}`
                  : `Draft${number ? ` (next number ${number})` : ""}`}
              </span>
              <span className="text-sm text-fg-muted">
                {invoice.dueDate
                  ? invoice.termsDays === 0
                    ? "Due on receipt"
                    : `Due ${formatDate(invoice.dueDate)}`
                  : check
                    ? `Due ${check.draft.termsDays === 0 ? "on receipt" : `${check.draft.termsDays} days after issue`}`
                    : ""}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-6 text-sm">
            <div className="flex-[1_1_200px]">
              <div className="type-label text-fg-muted">Bill to</div>
              <div className="mt-1 font-semibold break-words">{billTo.name}</div>
              {billTo.address ? (
                <div className="break-words text-fg-muted">{billTo.address}</div>
              ) : null}
              {billTo.tin ? <div className="text-fg-muted">TIN {billTo.tin}</div> : null}
            </div>
            <div className="flex-[1_1_200px]">
              <div className="type-label text-fg-muted">Work</div>
              <div className="mt-1 break-words">{invoice.contractName}</div>
              <div className="text-fg-muted">{periodText}</div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm" data-testid="invoice-lines">
              <thead className="text-left text-[13px] text-fg-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Description
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Qty
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Rate
                  </th>
                  <th scope="col" className="py-2 pl-3 text-right font-medium">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.key} className="border-b border-surface" data-testid="invoice-line">
                    <td className="py-2.5 pr-3 align-top">
                      <span className="flex min-w-[12rem] flex-col">
                        <span>{l.description}</span>
                        <span className="text-xs text-fg-muted">{l.source}</span>
                        {l.note ? <span className="text-xs text-fg-muted">{l.note}</span> : null}
                        {isDraft && canDraft && l.manualIndex !== null ? (
                          <span className="mt-1">
                            <RemoveLineForm
                              invoiceId={invoice.id}
                              expectedSha={invoice.inputsSha256}
                              manualIndex={l.manualIndex}
                              description={l.description}
                            />
                          </span>
                        ) : null}
                        {isDraft && canDraft && l.depositInvoiceId ? (
                          <span className="mt-1">
                            <RemoveDeductionForm
                              invoiceId={invoice.id}
                              expectedSha={invoice.inputsSha256}
                              depositInvoiceId={l.depositInvoiceId}
                              description={l.description}
                            />
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right align-top whitespace-nowrap">
                      {l.quantity}
                    </td>
                    <td className="px-3 py-2.5 text-right align-top whitespace-nowrap tabular-nums">
                      {l.rate}
                    </td>
                    <td className="py-2.5 pl-3 text-right align-top whitespace-nowrap tabular-nums">
                      {formatNaira(l.amountKobo)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <dl className="m-0 ml-auto grid w-full max-w-[320px] grid-cols-[1fr_auto] gap-x-8 gap-y-2 text-[15px]">
            {finalRows.length > 0 ? (
              finalRows.map((r, i) => (
                <div key={r.label} className="contents">
                  <dt className="break-words">{r.label}</dt>
                  <dd
                    className="m-0 text-right tabular-nums"
                    data-testid={i === finalRows.length - 1 ? "invoice-subtotal" : "final-row"}
                  >
                    {r.value}
                  </dd>
                </div>
              ))
            ) : (
              <>
                <dt>Subtotal</dt>
                <dd className="m-0 text-right tabular-nums" data-testid="invoice-subtotal">
                  {formatNaira(invoice.subtotalKobo)}
                </dd>
              </>
            )}
            {vatLabel ? (
              <>
                <dt>{vatLabel}</dt>
                <dd className="m-0 text-right tabular-nums" data-testid="invoice-vat">
                  {formatNaira(invoice.vatKobo)}
                </dd>
              </>
            ) : null}
            <dt className="border-t border-line pt-2 font-semibold">Total due</dt>
            <dd
              className="m-0 border-t border-line pt-2 text-right font-bold tabular-nums"
              data-testid="invoice-total"
            >
              {formatNaira(invoice.totalKobo)}
            </dd>
          </dl>
          {wording ? (
            <p className="m-0 text-[13px] text-fg-muted">
              {wording}
              {invoice.vatReference ? ` Reference ${invoice.vatReference}.` : ""}
            </p>
          ) : null}
          {invoice.vatTreatment === "not_charged" ? (
            <p className="m-0 text-[13px] text-fg-muted">
              {vatOffWording(invoice.vatOffBasis, invoice.vatOffNote) ??
                "VAT not charged on this contract."}
            </p>
          ) : null}
          {smallBusinessFooter ? (
            <p className="m-0 text-[13px] text-fg-muted" data-testid="small-business-footer">
              {smallBusinessFooter}
            </p>
          ) : null}
          {invoice.clientWithholdsVat && invoice.expectedVatWithheldKobo > 0n && number ? (
            <p className="m-0 text-[13px] text-fg-muted">
              {vatProofRequest(number, invoice.expectedVatWithheldKobo, formatNaira)}
            </p>
          ) : null}
          {invoice.clientDeductsWht === "expected" && invoice.expectedWhtKobo > 0n ? (
            <p className="m-0 text-[13px] text-fg-muted">
              If you deduct WHT: {formatNaira(invoice.expectedWhtKobo)}; please send the credit
              note.
            </p>
          ) : invoice.clientDeductsWht === "not_deducted" ? (
            <p className="m-0 text-[13px] text-fg-muted">WHT not expected.</p>
          ) : null}

          <div className="flex flex-wrap gap-4 rounded-lg bg-surface p-4 text-sm">
            <div className="flex-[1_1_220px]">
              <div className="type-label text-fg-muted">Pay by bank transfer</div>
              <div className="mt-1 font-semibold">
                {payTo
                  ? `${payTo.name} ••••${payTo.last4}`
                  : (isDraft ? check?.bankKnown : invoice.lifecycle === "posted") &&
                      !hasAnyPack(access, ["owner", "super_admin", "admin", "finance"])
                    ? "Your company's account (shown to owners, admins and Finance)"
                    : "No bank account in force"}
              </div>
              <div className="text-fg-muted">
                {number
                  ? `Use ${number} as the transfer narration`
                  : "The invoice number is the transfer narration"}
              </div>
            </div>
          </div>
        </article>

        {isDraft && (canDraft || canPost) ? (
          <aside
            aria-label="Draft actions"
            className="flex flex-[1_1_300px] flex-col gap-5 rounded-xl border border-line p-5"
          >
            {canPost ? (
              <section className="flex flex-col gap-2" aria-labelledby="post-heading">
                <h2 id="post-heading" className="m-0 type-h3">
                  Post
                </h2>
                {blocking.length > 0 ? (
                  <p className="m-0 text-[13px] text-fg-muted">
                    Fix the points above before posting.
                  </p>
                ) : null}
                <PostInvoiceForm
                  invoiceId={invoice.id}
                  expectedSha={invoice.inputsSha256}
                  today={today}
                  earliest={earliestIssue}
                />
              </section>
            ) : null}
            {canPost ? (
              <section className="flex flex-col gap-2" aria-labelledby="post-send-heading">
                <h2 id="post-send-heading" className="m-0 type-h3">
                  Post and send
                </h2>
                <p className="m-0 text-[13px] text-fg-muted">
                  Posts it, then emails the PDF to the client&apos;s billing contacts with a copy to
                  your invoice email.
                </p>
                <PostAndSendForm
                  invoiceId={invoice.id}
                  expectedSha={invoice.inputsSha256}
                  today={today}
                  earliest={earliestIssue}
                />
              </section>
            ) : (
              <p className="m-0 text-[13px] text-fg-muted">An owner or Finance posts this draft.</p>
            )}
            {canDraft ? (
              <>
                <section className="flex flex-col gap-2" aria-labelledby="refresh-heading">
                  <h2 id="refresh-heading" className="m-0 type-h3">
                    Refresh
                  </h2>
                  <p className="m-0 text-[13px] text-fg-muted">
                    Re-prices it from today&apos;s approved work, rates and VAT.
                  </p>
                  <RefreshDraftForm invoiceId={invoice.id} expectedSha={invoice.inputsSha256} />
                </section>
                {deductible.length > 0 || awaitingPayment.length > 0 ? (
                  <section className="flex flex-col gap-2" aria-labelledby="deduct-heading">
                    <h2 id="deduct-heading" className="m-0 type-h3">
                      Deduct a deposit
                    </h2>
                    <p className="m-0 text-[13px] text-fg-muted">
                      Only what the client has paid of a deposit is deducted. VAT and WHT here are
                      then on the balance only. The invoice shows the gross sum, the deposit with
                      its VAT and the balance.
                    </p>
                    {awaitingPayment.length > 0 ? (
                      <p className="m-0 text-[13px] text-fg-muted" data-testid="deposit-unpaid">
                        Not paid yet: {awaitingPayment.join(", ")}. Record the payment on Money in
                        first.
                      </p>
                    ) : null}
                    {deductible.length > 0 ? (
                      <DeductDepositForm
                        invoiceId={invoice.id}
                        expectedSha={invoice.inputsSha256}
                        deposits={deductible}
                      />
                    ) : null}
                  </section>
                ) : null}
                {invoice.deposit ? null : (
                  <section className="flex flex-col gap-2" aria-labelledby="add-heading">
                    <h2 id="add-heading" className="m-0 type-h3">
                      Add a line
                    </h2>
                    <AddLineForm
                      invoiceId={invoice.id}
                      expectedSha={invoice.inputsSha256}
                      serviceTypes={serviceTypesFor(
                        o?.business_type === "services" ? "services" : "workforce",
                      ).map((t) => ({
                        value: t,
                        label: SERVICE_TYPE_LABELS[t],
                      }))}
                    />
                  </section>
                )}
                <section className="flex flex-col gap-2" aria-labelledby="discard-heading">
                  <h2 id="discard-heading" className="m-0 type-h3">
                    Discard
                  </h2>
                  <DiscardDraftForm invoiceId={invoice.id} expectedSha={invoice.inputsSha256} />
                </section>
              </>
            ) : null}
          </aside>
        ) : null}

        {invoice.balance ? (
          <aside
            aria-label="Payments"
            className="flex flex-[1_1_300px] flex-col gap-3 rounded-xl border border-line p-5"
          >
            <h2 className="m-0 type-h3">Payments</h2>
            <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
              <dt>Paid</dt>
              <dd className="m-0 text-right tabular-nums" data-testid="invoice-paid">
                {formatNaira(invoice.balance.paidKobo)}
              </dd>
              {invoice.balance.whtRecordedKobo !== 0n ? (
                <>
                  <dt>WHT deducted by the client</dt>
                  <dd className="m-0 text-right tabular-nums" data-testid="invoice-wht-recorded">
                    {formatNaira(invoice.balance.whtRecordedKobo)}
                  </dd>
                </>
              ) : null}
              {invoice.balance.vatWithheldKobo !== 0n ? (
                <>
                  <dt>VAT withheld</dt>
                  <dd className="m-0 text-right tabular-nums">
                    {formatNaira(invoice.balance.vatWithheldKobo)}
                  </dd>
                </>
              ) : null}
              {invoice.balance.creditedKobo !== 0n &&
              hasAnyPack(access, ["owner", "super_admin", "admin", "finance"]) ? (
                <>
                  <dt>Credit notes</dt>
                  <dd className="m-0 text-right tabular-nums" data-testid="invoice-credited">
                    {formatNaira(-invoice.balance.creditedKobo)}
                  </dd>
                </>
              ) : null}
              {invoice.balance.releasedKobo !== 0n &&
              hasAnyPack(access, ["owner", "super_admin", "admin", "finance"]) ? (
                <>
                  <dt>Of which already paid (to credit or WHT kept)</dt>
                  <dd className="m-0 text-right tabular-nums">
                    {formatNaira(invoice.balance.releasedKobo)}
                  </dd>
                </>
              ) : null}
              <dt className="border-t border-line pt-1.5 font-semibold">Outstanding</dt>
              <dd
                className="m-0 border-t border-line pt-1.5 text-right font-semibold tabular-nums"
                data-testid="invoice-outstanding"
              >
                {formatNaira(invoice.balance.outstandingKobo)}
              </dd>
            </dl>
            {canMarkPaid && invoice.balance ? (
              <details className="min-w-0 rounded-lg border border-line" data-testid="mark-paid">
                <summary className="flex min-h-11 cursor-pointer items-center px-4 font-semibold">
                  Mark as paid
                </summary>
                <div className="flex flex-col gap-3 border-t border-line p-4">
                  <p className="m-0 text-[13px] text-fg-muted">
                    For money you were paid that no bank statement shows yet. When the statement is
                    in, link it on Money in and it is counted once.
                  </p>
                  <MarkPaidForm
                    invoiceId={invoice.id}
                    number={invoice.number ?? "this invoice"}
                    defaults={markPaidDefaults(invoice.balance)}
                    others={otherOpen}
                    withholdsVat={invoice.balance.clientWithholdsVat}
                    deductsWht={invoice.balance.clientDeductsWht === "expected"}
                    today={today}
                    earliest={addDays(today, -HAND_DAYS_BACK)}
                  />
                </div>
              </details>
            ) : null}
            {invoice.settlement?.whtVarianceKobo != null ? (
              <p className="m-0 text-[13px] font-medium" data-testid="wht-variance">
                {whtVarianceText(invoice.settlement.whtVarianceKobo)}.
              </p>
            ) : null}
            {invoice.settlement?.paidWithoutWht ? (
              <p className="m-0 text-[13px] text-fg-muted" data-testid="paid-without-wht">
                Paid in full without WHT. The client is set to deduct it: check their tax settings.
              </p>
            ) : null}
            {hasAnyPack(access, ["owner", "super_admin", "admin", "finance"]) ? (
              <Link
                href={`/app/collections?tab=${handText ? "hand" : "matched"}`}
                className="text-[13px] font-semibold text-signal"
              >
                See payments on Money in
              </Link>
            ) : null}
          </aside>
        ) : null}

        {isPosted ? (
          <aside
            aria-label="Send and download"
            className="flex flex-[1_1_300px] flex-col gap-5 rounded-xl border border-line p-5"
          >
            <section className="flex flex-col gap-2" aria-labelledby="pdf-heading">
              <h2 id="pdf-heading" className="m-0 type-h3">
                PDF
              </h2>
              {sending?.hasPdf ? (
                canDownload ? (
                  <DownloadPdfButton invoiceId={invoice.id} number={invoice.number!} />
                ) : (
                  <p className="m-0 text-[13px] text-fg-muted">
                    Owners, Finance and operations managers download the PDF.
                  </p>
                )
              ) : (
                <>
                  <p className="m-0 text-[13px] text-fg-muted" data-testid="pdf-missing">
                    The PDF isn&apos;t made yet. It is made right after posting; if it doesn&apos;t
                    appear, make it here.
                  </p>
                  {canPost ? <MakePdfForm invoiceId={invoice.id} /> : null}
                </>
              )}
            </section>
            {canPost ? (
              <section className="flex flex-col gap-2" aria-labelledby="send-heading">
                <h2 id="send-heading" className="m-0 type-h3">
                  Send
                </h2>
                {sending?.recipients ? (
                  <>
                    <p className="m-0 text-[13px] text-fg-muted">
                      {sending.recipients.role === "ops"
                        ? "The client has no billing contact, so it goes to its operations contact. "
                        : ""}
                      From Metalira with your company&apos;s name, replies to your invoice email and
                      a copy to it. The PDF and your bank details go with it.
                    </p>
                    <SendInvoiceForm
                      invoiceId={invoice.id}
                      label={`Send to ${invoice.clientName} (${contactsLabel(sending.recipients.count, sending.recipients.role)})`}
                      again={sending.sends.some((x) => x.kind === "invoice" && x.status === "sent")}
                    />
                  </>
                ) : (
                  <p className="m-0 text-[13px] text-fg-muted">
                    Add a billing contact for this client to send it.
                  </p>
                )}
              </section>
            ) : null}
          </aside>
        ) : null}
      </div>

      {sending && sending.sends.length > 0 ? (
        <section aria-labelledby="sends-heading" className="flex flex-col gap-2">
          <h2 id="sends-heading" className="m-0 type-h3">
            Sent
          </h2>
          <ul
            className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]"
            data-testid="invoice-sends"
          >
            {sending.sends.map((x) => (
              <li key={x.id} data-testid="invoice-send" className="flex flex-wrap gap-x-2">
                <span className="font-medium">{SEND_STATUS[x.status]}</span>
                <span className="text-fg-muted">
                  {SEND_KIND[x.kind]} to {x.to}
                  {x.ccInvoiceEmail ? ", copy to your invoice email" : ""} ·{" "}
                  {formatDateTime(x.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {isPosted ? (
        <CreditNotesSection
          supabase={supabase}
          organisationId={organisationId}
          invoiceId={invoice.id}
          access={access}
          today={today}
          hasContact={Boolean(sending?.recipients)}
        />
      ) : null}

      {isPosted && (reminders.length > 0 || readsPauses) ? (
        <section
          aria-labelledby="reminders-heading"
          className="flex flex-col gap-2"
          data-testid="invoice-reminders"
        >
          <h2 id="reminders-heading" className="m-0 type-h3">
            Reminders
          </h2>
          {readsPauses ? (
            <p className="m-0 text-[13px] text-fg-muted" data-testid="invoice-reminders-state">
              {clientPaused
                ? `Paused for ${invoice.clientName}: no reminder goes until they are resumed on the client's Invoices tab.`
                : invoicePaused.paused
                  ? `Paused for this invoice${invoicePaused.reason ? `: ${invoicePaused.reason}` : ""}.`
                  : (invoice.balance?.outstandingKobo ?? 0n) > 0n
                    ? "On: the daily job emails the billing contacts when this invoice falls due, at most 6 times."
                    : "Nothing is owed, so no reminder goes."}
            </p>
          ) : null}
          {reminders.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]">
              {reminders.map((r) => (
                <li
                  key={r.sendId}
                  data-testid="invoice-reminder"
                  className="flex flex-wrap gap-x-2"
                >
                  <span className="font-medium">{reminderStatusText(r)}</span>
                  <span className="text-fg-muted">
                    Reminder for {formatNaira(r.outstandingKobo)} to {r.contacts}{" "}
                    {r.contacts === 1 ? "contact" : "contacts"} · {formatDateTime(r.at)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {canPause &&
          !clientPaused &&
          (invoicePaused.paused || (invoice.balance?.outstandingKobo ?? 0n) > 0n) ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-signal">
                {invoicePaused.paused ? "Resume reminders" : "Pause reminders for this invoice"}
              </summary>
              <div className="mt-2">
                {invoicePaused.paused ? (
                  <ResumeRemindersForm
                    clientId={invoice.clientId}
                    invoiceId={invoice.id}
                    label="Resume reminders"
                  />
                ) : (
                  <PauseRemindersForm
                    clientId={invoice.clientId}
                    invoiceId={invoice.id}
                    label="Pause reminders"
                  />
                )}
              </div>
            </details>
          ) : null}
        </section>
      ) : null}

      {receipts.length > 0 ? (
        <section aria-labelledby="receipts-heading" className="flex flex-col gap-2">
          <h2 id="receipts-heading" className="m-0 type-h3">
            Receipts
          </h2>
          <ReceiptList
            receipts={receipts}
            canAct={hasAnyPack(access, RECEIPT_EDITORS)}
            showAmount
          />
        </section>
      ) : null}

      {check && (check.draft.heldOut.length > 0 || check.draft.overtimeNotBilled.length > 0) ? (
        <section aria-labelledby="held-heading" className="flex flex-col gap-2">
          <h2 id="held-heading" className="m-0 type-h3">
            Not on this invoice
          </h2>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]">
            {check.draft.heldOut.map((g) => (
              <li key={`h:${g.reason}:${g.label}:${g.unit}`} data-testid="draft-held-out">
                Held out: {g.label}, {g.count} {g.count === 1 ? g.unit : `${g.unit}s`} (
                {g.reason === "no_rate_line"
                  ? "no rate line"
                  : g.reason === "no_minutes"
                    ? "no minutes worked"
                    : g.reason.replace(/_/g, " ")}
                )
              </li>
            ))}
            {check.draft.overtimeNotBilled.map((g) => (
              <li key={`o:${g.label}:${g.unit}`}>
                Overtime not billed for {g.label}: no overtime rate
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export default function Page({
  params,
  searchParams,
}: {
  params: PageProps<"/app/invoices/[invoiceId]">["params"];
  searchParams: PageProps<"/app/invoices/[invoiceId]">["searchParams"];
}) {
  return (
    <RouteGate href="/app/invoices">
      <OrTooManyRows render={() => InvoicePage({ params, searchParams })} />
    </RouteGate>
  );
}
