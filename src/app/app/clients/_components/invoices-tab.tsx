import { hasAnyPack } from "@/lib/access";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Status, type StatusTone } from "@/components/status";
import { Button } from "@/components/ui/button";
import { byHandNote } from "@/lib/billing/hand-payments";
import { settlementLabel, whtVarianceText, type Settlement } from "@/lib/billing/settlement";
import { addDays, formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import {
  AGEING_BUCKETS,
  AGEING_BUCKET_LABEL,
  daysPastDueLabel,
  daysPastDue,
} from "@/lib/billing/ageing";
import { ageingFromBalances, loadReminderPauses } from "@/server/business/collections/ageing-data";
import { loadClientCredit, loadInvoiceBalances } from "@/server/business/collections/payments-data";
import { PAYMENT_EDITORS } from "@/server/business/collections/payments";
import { AGEING_READERS, REMINDER_PAUSERS } from "@/server/business/collections/reminders";

import {
  loadRefundDebits,
  loadRefunds,
  type RefundView,
} from "@/server/business/collections/credit-notes-data";

import { ApplyCreditForm } from "../../collections/_components/payment-forms";
import { MatchRefundForm, RecordRefundForm } from "../../collections/_components/refund-forms";
import {
  PauseRemindersForm,
  ResumeRemindersForm,
} from "../../collections/_components/reminder-forms";
import { canOpenPages } from "../../_shell/can-open";
import type { ClientsPageContext } from "./context";

/** Who reads a client's invoices and balances here (as on /app/invoices). */
export const CLIENT_INVOICE_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
  "ops_manager",
] as const;
/** Who sees the client's credit (payments and credit are owner, admin and Finance). */
const CREDIT_READERS = ["owner", "super_admin", "admin", "finance"] as const;

function tone(s: Settlement): StatusTone {
  if (s.overdue) return "action";
  if (s.status === "paid") return "done";
  if (s.status === "part_paid") return "partial";
  return "pending";
}

/**
 * The client's posted invoices with what each still owes (slice 6.5, worked out on read), its
 * credit with "Apply credit" (owner, Finance), and decision 11's flag: a client marked as
 * deducting WHT that paid an invoice in full without it. The app never changes the setting.
 */
export async function ClientInvoicesTab({
  ctx,
  clientId,
  deductsWht,
}: {
  ctx: ClientsPageContext;
  clientId: string;
  deductsWht: "expected" | "not_deducted" | null;
}) {
  const [balances, canBill] = await Promise.all([
    loadInvoiceBalances(ctx.supabase, ctx.organisationId, { today: ctx.today, clientId }),
    canOpenPages("/app/unbilled"),
  ]);
  const readsCredit = hasAnyPack(ctx.access, CREDIT_READERS);
  const canApply = hasAnyPack(ctx.access, PAYMENT_EDITORS);
  const credit = readsCredit
    ? ((await loadClientCredit(ctx.supabase, ctx.organisationId, clientId)).get(clientId) ?? 0n)
    : 0n;
  const refunds: RefundView[] = readsCredit
    ? await loadRefunds(ctx.supabase, ctx.organisationId, { clientId })
    : [];
  const debitsFor = new Map(
    canApply
      ? await Promise.all(
          refunds
            .filter((r) => !r.matchedLineId)
            .map(
              async (r) =>
                [
                  r.id,
                  await loadRefundDebits(ctx.supabase, ctx.organisationId, r, addDays),
                ] as const,
            ),
        )
      : [],
  );
  const open = balances.filter((b) => b.outstandingKobo > 0n);
  const outstanding = open.reduce((s, b) => s + b.outstandingKobo, 0n);
  const noWht = balances.filter((b) => b.settlement.paidWithoutWht);
  // Ageing (slice 6.8): an ops manager reads it here too; pauses are owner, admin and Finance.
  const ageing = ageingFromBalances(balances, ctx.today);
  const readsPauses = hasAnyPack(ctx.access, AGEING_READERS);
  const canPause = hasAnyPack(ctx.access, REMINDER_PAUSERS);
  const pauses = await loadReminderPauses(ctx.supabase, ctx.organisationId, {
    clientId,
    readable: readsPauses,
  });
  const clientPause = pauses.client(clientId);

  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-sm" data-testid="client-outstanding">
        {formatNaira(outstanding)} outstanding on {open.length}{" "}
        {open.length === 1 ? "invoice" : "invoices"}
        {readsCredit && credit > 0n ? ` · ${formatNaira(credit)} credit` : ""}.
      </p>
      {open.length > 0 ? (
        <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="client-ageing">
          {AGEING_BUCKETS.filter((b) => ageing.totals[b].count > 0).map((b) => (
            <span key={b}>
              {AGEING_BUCKET_LABEL[b]}: {formatNaira(ageing.totals[b].kobo)}
            </span>
          ))}
        </p>
      ) : null}
      {readsPauses ? (
        <section
          aria-label="Payment reminders"
          className="flex flex-col gap-2 rounded-lg border border-line p-3"
          data-testid="client-reminders"
        >
          <p className="m-0 text-sm" data-testid="client-reminders-state">
            {clientPause.paused
              ? `Reminders paused${clientPause.reason ? `: ${clientPause.reason}` : ""}. No reminder goes to this client until you resume them.`
              : "Reminders are on: the daily job emails the billing contacts when an invoice falls due, at most 6 per invoice."}
          </p>
          {canPause ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-signal">
                {clientPause.paused ? "Resume reminders" : "Pause reminders"}
              </summary>
              <div className="mt-2">
                {clientPause.paused ? (
                  <ResumeRemindersForm clientId={clientId} label="Resume reminders" />
                ) : (
                  <PauseRemindersForm clientId={clientId} label="Pause reminders" />
                )}
              </div>
            </details>
          ) : null}
        </section>
      ) : null}
      {deductsWht === "expected" && noWht.length > 0 ? (
        <p className="m-0 rounded-lg border border-line p-3 text-sm" data-testid="wht-learning">
          Paid {noWht.map((b) => b.number).join(", ")} in full without WHT. This client is set to
          deduct WHT: if they no longer do, change their tax settings on the Overview tab.
        </p>
      ) : null}
      {balances.length === 0 ? (
        <EmptyState
          message={
            canBill["/app/unbilled"]
              ? "No posted invoices for this client yet. Draft one from approved work in Ready to bill."
              : "No posted invoices for this client yet."
          }
          action={
            canBill["/app/unbilled"] ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/unbilled">Open Ready to bill</Link>
              </Button>
            ) : undefined
          }
          noAction="Roles that can't open Ready to bill see the sentence only."
          help="bill-approved-work"
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {balances
            .slice()
            .reverse()
            .map((b) => (
              <li
                key={b.invoiceId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3 text-sm"
                data-testid="client-invoice"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <Link href={`/app/invoices/${b.invoiceId}`} className="font-semibold">
                    {b.number}
                  </Link>
                  <span className="text-xs text-fg-muted">
                    Issued {formatDate(b.issueDate)} · due {formatDate(b.dueDate)} ·{" "}
                    {formatNaira(b.totalKobo)}
                    {b.outstandingKobo > 0n
                      ? ` · ${daysPastDueLabel(daysPastDue(b.dueDate, ctx.today))}`
                      : ""}
                    {pauses.invoice(b.invoiceId).paused ? " · reminders paused" : ""}
                  </span>
                  {b.settlement.whtVarianceKobo !== null ? (
                    <span className="text-xs font-medium">
                      {whtVarianceText(b.settlement.whtVarianceKobo)}
                    </span>
                  ) : null}
                </span>
                <span className="flex items-center gap-3">
                  <span className="tabular-nums">{formatNaira(b.outstandingKobo)} due</span>
                  <Status tone={tone(b.settlement)}>{settlementLabel(b.settlement)}</Status>
                  {byHandNote(b.byHand) ? (
                    <span className="block text-xs text-fg-muted">{byHandNote(b.byHand)}</span>
                  ) : null}
                </span>
              </li>
            ))}
        </ul>
      )}
      {canApply && credit > 0n && open.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-signal">Apply credit</summary>
          <div className="mt-2">
            <ApplyCreditForm
              clientId={clientId}
              invoices={open.map((b) => ({
                value: b.invoiceId,
                label: `${b.number} · ${formatNaira(b.outstandingKobo)} due`,
              }))}
            />
          </div>
        </details>
      ) : null}
      {canApply && credit > 0n ? (
        <details className="text-sm" data-testid="refund-credit">
          <summary className="cursor-pointer font-medium text-signal">Refund credit</summary>
          <p className="mt-2 mb-2 text-[13px] text-fg-muted">
            Record a refund you made by your own bank transfer. Metalira moves no money; match it to
            the statement debit once you import that statement.
          </p>
          <RecordRefundForm clientId={clientId} today={ctx.today} />
        </details>
      ) : null}
      {refunds.length > 0 ? (
        <section aria-labelledby="refunds-heading" className="flex flex-col gap-2">
          <h3 id="refunds-heading" className="m-0 text-sm font-semibold">
            Refunds of credit
          </h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {refunds.map((r) => {
              const debits = debitsFor.get(r.id) ?? [];
              return (
                <li
                  key={r.id}
                  className="flex flex-col gap-2 rounded-lg border border-line p-3 text-sm"
                  data-testid="client-refund"
                >
                  <span className="flex flex-wrap items-baseline justify-between gap-2">
                    <span>
                      Paid {formatDate(r.paidOn)} · ref {r.reference}
                    </span>
                    <span className="font-semibold tabular-nums">{formatNaira(r.amountKobo)}</span>
                  </span>
                  {r.matchedLineId ? (
                    <Status tone="done">Matched to the statement</Status>
                  ) : canApply && debits.length > 0 ? (
                    <MatchRefundForm
                      clientId={clientId}
                      refundId={r.id}
                      debits={debits.map((d) => ({
                        value: d.id,
                        label: `${formatDate(d.valueDate)} · ${formatNaira(d.amountKobo)} out`,
                      }))}
                    />
                  ) : (
                    <Status tone="pending">Not on a statement yet</Status>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
