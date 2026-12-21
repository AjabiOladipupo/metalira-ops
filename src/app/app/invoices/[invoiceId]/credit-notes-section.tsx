import { CorrectionExplainer } from "@/components/correction-explainer";
import { hasAnyPack, type Access } from "@/lib/access";
import { lineLeft } from "@/lib/billing/credit-notes";
import { creditNoteExplainer } from "@/lib/corrections/invoices";
import { formatDate } from "@/lib/dates";
import { formatNaira, sumKobo } from "@/lib/money";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  listCreditNotes,
  loadCreditableInvoice,
} from "@/server/business/collections/credit-notes-data";
import type { Database } from "@/types/db";

import {
  CreditInvoiceForm,
  DownloadCreditNoteButton,
  SendCreditNoteForm,
} from "../_components/credit-note-forms";

/**
 * A posted invoice's credit notes and "Credit this invoice" (slice 6.7): owner, admin and Finance
 * read the credit notes; the owner and Finance credit, send and download. Shown only for posted
 * invoices.
 */
export async function CreditNotesSection({
  supabase,
  organisationId,
  invoiceId,
  access,
  today,
  hasContact,
}: {
  supabase: SupabaseClient<Database>;
  organisationId: string;
  invoiceId: string;
  access: Access;
  today: string;
  hasContact: boolean;
}) {
  if (!hasAnyPack(access, ["owner", "super_admin", "admin", "finance"])) return null;
  const canCredit = hasAnyPack(access, ["owner", "super_admin", "finance"]);
  const [notes, creditable] = await Promise.all([
    listCreditNotes(supabase, organisationId, { invoiceId }),
    canCredit ? loadCreditableInvoice(supabase, organisationId, invoiceId, today) : null,
  ]);
  const open = creditable?.invoice.lines.filter((l) => lineLeft(l) > 0n) ?? [];
  return (
    <section aria-labelledby="credit-notes-heading" className="flex flex-col gap-3">
      <h2 id="credit-notes-heading" className="m-0 type-h3">
        Credit notes
      </h2>
      {notes.length === 0 ? (
        <p className="m-0 text-[13px] text-fg-muted">No credit notes against this invoice.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="credit-notes">
          {notes.map((n) => (
            <li
              key={n.id}
              className="flex flex-col gap-2 rounded-xl border border-line p-4"
              data-testid="credit-note"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span className="font-semibold">
                  {n.number} · {formatDate(n.issueDate)}
                </span>
                <span className="font-semibold tabular-nums" data-testid="credit-note-total">
                  {formatNaira(n.totalKobo)}
                </span>
              </div>
              <p className="m-0 text-[13px] text-fg-muted">
                {n.linesCredited} {n.linesCredited === 1 ? "line" : "lines"} credited
                {n.billedAgain > 0 ? `, ${n.billedAgain} to bill again` : ""} · {n.reason}
              </p>
              {n.toCreditKobo > 0n || n.whtKeptKobo > 0n ? (
                <p className="m-0 text-[13px]">
                  {n.toCreditKobo > 0n
                    ? `${formatNaira(n.toCreditKobo)} went to the client's credit. `
                    : ""}
                  {n.whtKeptKobo > 0n
                    ? `${formatNaira(n.whtKeptKobo)} WHT the client deducted is kept.`
                    : ""}
                </p>
              ) : null}
              {canCredit ? (
                <div className="flex flex-wrap items-start gap-4">
                  <DownloadCreditNoteButton creditNoteId={n.id} number={n.number} />
                  {hasContact ? (
                    <SendCreditNoteForm creditNoteId={n.id} label={`Email ${n.number}`} />
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canCredit && creditable && open.length > 0 ? (
        <details className="rounded-xl border border-line p-4" data-testid="credit-invoice">
          <summary className="cursor-pointer text-sm font-semibold">Credit this invoice</summary>
          <CorrectionExplainer
            className="mt-3 mb-4"
            {...creditNoteExplainer({
              number: creditable.number,
              clientName: creditable.clientName,
              balance: creditable.balance
                ? {
                    totalKobo: creditable.balance.totalKobo,
                    paidKobo: creditable.balance.paidKobo,
                    withheldKobo:
                      creditable.balance.whtRecordedKobo + creditable.balance.vatWithheldKobo,
                    creditedKobo: creditable.balance.creditedKobo,
                    outstandingKobo: creditable.balance.outstandingKobo,
                  }
                : null,
              openLineCount: open.length,
              // Money review M1: a deposit invoice, or a final invoice with deposit deductions, is
              // credited only up to what the engine allows after the deposit: no total shown.
              leftKobo:
                creditable.invoiceKind === "deposit" ||
                creditable.invoice.depositAvailableKobo !== undefined ||
                creditable.invoice.lines.some((l) => l.kind === "deposit_deduction")
                  ? null
                  : sumKobo(open.map((l) => lineLeft(l))),
              hasCostOrMilestone: open.some((l) => l.kind === "cost" || l.kind === "milestone"),
              canBillAgain: open.some(
                (l) =>
                  l.kind !== "manual" &&
                  l.kind !== "cost" &&
                  l.kind !== "milestone" &&
                  (creditable.standingSources.get(l.id) ?? 0) > 0,
              ),
            })}
          />
          <CreditInvoiceForm
            invoiceId={invoiceId}
            canSend={hasContact}
            lines={open.map((l) => ({
              id: l.id,
              position: l.position,
              description: l.description,
              left: formatNaira(lineLeft(l)),
              canBillAgain:
                l.kind !== "manual" &&
                l.kind !== "cost" &&
                l.kind !== "milestone" &&
                (creditable.standingSources.get(l.id) ?? 0) > 0,
              rebilledCost: l.kind === "cost",
              milestone: l.kind === "milestone",
            }))}
          />
        </details>
      ) : null}
    </section>
  );
}
