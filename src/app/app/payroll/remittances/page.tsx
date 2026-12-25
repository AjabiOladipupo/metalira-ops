import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { ListSelectionBar } from "@/components/list-export";
import { PageHeader } from "@/components/page-header";
import { RowCheckbox, RowSelection, SelectAllCheckbox } from "@/components/row-selection";
import { Status } from "@/components/status";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";
import { formatNaira, koboToMajorString, sumKobo } from "@/lib/money";
import { TAX_ADVISER_LINE } from "@/lib/payroll/rule-set";
import { runMonth } from "@/lib/payroll/run-format";
import {
  DEADLINE_RULES,
  REMITTANCE_KINDS,
  REMITTANCE_STATUS,
  annualPayeReturnDue,
  remittanceTitle,
} from "@/lib/payroll/statutory";
import { loadRemittances, type RemittanceRow } from "@/server/payroll/remittance-data";
import { canRecordRemittances } from "@/server/payroll/remittances";
import { peoplePageContext } from "@/server/people/page-context";

import { loadVoidedPayments, type VoidedPayment } from "@/server/payroll/remittance-resolutions";

import { RouteGate } from "../../_shell/slots";
import {
  ReceiptLinkButton,
  RecordPaymentForm,
  VoidPaymentForm,
} from "./_components/remittance-forms";
import { VoidedPayments } from "./_components/voided-payments";

export const metadata: Metadata = { title: "Statutory remittances" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function dueText(r: RemittanceRow): string {
  return `Due ${formatDate(r.dueDate)}`;
}

/**
 * How the due date was worked out (slice 5.9b): pension from the upload date given at release
 * (provisional from the pay date until then, with both dates shown when they differ); the other
 * kinds from the pay date, an earlier working day used when the fixed date isn't one (until the
 * adviser confirms); the company's own day when it is earlier; PAYE's penalty date.
 */
function DeadlineNotes({ r }: { r: RemittanceRow }) {
  const d = r.deadline;
  const notes: string[] = [];
  if (r.kind === "pension") {
    notes.push(
      d.provisional
        ? `Provisional: counted from the scheduled pay date, ${formatDate(d.paidOn)}, until the upload date is given at release.`
        : `Counted from ${formatDate(d.paidOn)}, the day the bank file was uploaded.`,
    );
    if (d.provisionalDueDate) {
      notes.push(
        `Provisional date was ${formatDate(d.provisionalDueDate)} (from the pay date); actual ${formatDate(d.dueDate)}.`,
      );
    }
  } else {
    notes.push(`Counted from the pay date, ${formatDate(d.paidOn)}.`);
  }
  if (d.rolledBackFrom) {
    notes.push(
      `${formatDate(d.rolledBackFrom)} isn't a working day: earlier working day used until confirmed.`,
    );
  }
  if (d.customDay?.applied) {
    notes.push(
      `Your own day (the ${d.customDay.day}${ordinal(d.customDay.day)}) is earlier than the statutory ${formatDate(d.statutoryDate)}, so it applies.`,
    );
  } else if (d.customDay && d.customDay.date > d.statutoryDate) {
    notes.push(
      `Your own day (the ${d.customDay.day}${ordinal(d.customDay.day)}) is later than the statutory ${formatDate(d.statutoryDate)}, so it is ignored. A company day can only make a deadline earlier.`,
    );
  }
  if (d.penaltyAfter) notes.push(`Statutory penalty after ${formatDate(d.penaltyAfter)}.`);
  return (
    <ul
      className="m-0 flex list-none flex-col gap-1 p-0 text-xs text-fg-muted"
      data-testid="deadline-notes"
    >
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

function ordinal(day: number): string {
  if (day % 100 >= 11 && day % 100 <= 13) return "th";
  return ["th", "st", "nd", "rd"][day % 10] ?? "th";
}

async function RemittanceCard({
  r,
  canRecord,
  today,
  periodStart,
  voidedPayment,
}: {
  r: RemittanceRow;
  canRecord: boolean;
  today: string;
  periodStart: string;
  /** Slice 5.7c: how far a payment on this voided remittance is refunded or offset. */
  voidedPayment?: VoidedPayment;
}) {
  const say = await pageSay();
  const title = remittanceTitle(r.kind, r.authorityName);
  const status = REMITTANCE_STATUS[r.status];
  const paid = r.payment;
  // Slice 5.7c: offsets from payments on voided remittances lower what this one owes.
  const due = r.amountKobo - r.offsetsInKobo;
  const gap = paid ? paid.paidAmountKobo - due : 0n;
  return (
    <li
      className="relative flex min-w-0 flex-col gap-4 rounded-xl border border-line p-4 sm:p-5"
      data-testid="remittance"
      aria-label={title}
    >
      {/* Slice U.2: tick remittances to export them. */}
      <span className="absolute top-3.5 left-3.5 sm:top-4.5 sm:left-4.5">
        <RowCheckbox
          rowId={r.id}
          label={`Select ${title}, period from ${formatDate(periodStart)}`}
        />
      </span>
      <div className="flex flex-wrap items-start justify-between gap-2 pl-8">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="m-0 text-base font-semibold break-words">{title}</h3>
          <p className="m-0 text-sm text-fg-muted">
            {r.workerCount} {r.workerCount === 1 ? say("{worker}") : say("{workers}")} ·{" "}
            {dueText(r)}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {r.runVoid ? (
            <Status tone="pending">Voided</Status>
          ) : (
            <Status tone={status.tone}>{status.label}</Status>
          )}
          {r.pastPenalty ? (
            <span data-testid="past-penalty">
              <Status tone="action">Past penalty date</Status>
            </span>
          ) : null}
        </div>
      </div>
      {r.runVoid ? null : <DeadlineNotes r={r} />}
      {r.runVoid ? (
        <p
          className="m-0 rounded-lg border border-line px-3 py-2 text-sm"
          data-testid="remittance-run-void"
        >
          Voided {formatDateTime(r.runVoid.voidedAt)}: the run was reversed, so nothing is owed for
          it.
          {paid ? (
            voidedPayment && voidedPayment.resolution.unresolvedKobo === 0n ? (
              <strong className="block font-semibold" data-testid="refund-needed">
                Resolved: {formatNaira(voidedPayment.resolution.refundedKobo)} refunded,{" "}
                {formatNaira(voidedPayment.resolution.offsetKobo)} offset. The payment record stays
                on file.
              </strong>
            ) : (
              <strong className="block font-semibold" data-testid="refund-needed">
                Offset or refund needed:{" "}
                {formatNaira(voidedPayment?.resolution.unresolvedKobo ?? paid.paidAmountKobo)} of
                the {formatNaira(paid.paidAmountKobo)} already paid to the authority. The payment
                record stays on file.{" "}
                {voidedPayment ? (
                  <a href={`#payment-${voidedPayment.paymentId}`} className="text-signal">
                    Offset it against a later remittance
                  </a>
                ) : null}
              </strong>
            )
          ) : null}
        </p>
      ) : null}
      <p
        className="m-0 font-heading text-2xl font-medium tabular-nums"
        data-testid="remittance-amount"
      >
        {formatNaira(r.amountKobo)}
      </p>
      {r.kind === "pension" ? (
        <p className="m-0 -mt-2 text-xs text-fg-muted">
          {say("{Employee} and employer shares together.")}
        </p>
      ) : null}
      {r.offsetsInKobo > 0n ? (
        <p className="m-0 text-sm font-medium" data-testid="remittance-offset">
          {formatNaira(r.offsetsInKobo)} offset from a payment on a reversed run ·{" "}
          {formatNaira(due)} to pay
        </p>
      ) : null}
      {r.authorityVariants.length > 1 ? (
        <p
          className="m-0 rounded-lg border border-line px-3 py-2 text-xs"
          data-testid="variants-note"
        >
          Spelled {r.authorityVariants.length} ways on the payslips, counted as one:{" "}
          {r.authorityVariants.join(", ")}. Check the people&apos;s{" "}
          {r.kind === "paye" ? "tax state" : "PFA"} if these are different authorities.
        </p>
      ) : null}

      {paid ? (
        <div
          className="flex flex-col gap-1 rounded-lg border border-line px-3 py-2.5 text-sm"
          data-testid="remittance-paid"
        >
          <span className="font-medium">
            Paid {formatNaira(paid.paidAmountKobo)} on {formatDate(paid.paidOn)}
            {paid.reference ? ` · ref ${paid.reference}` : ""}
          </span>
          {gap !== 0n ? (
            <span className="font-medium">
              {gap < 0n
                ? `${formatNaira(-gap)} still owed`
                : `${formatNaira(gap)} more than due: check with the authority`}
            </span>
          ) : null}
          <span className="text-fg-muted">
            Recorded by {paid.recordedByName} · {formatDateTime(paid.recordedAt)}
          </span>
          <ReceiptLinkButton paymentId={paid.id} />
        </div>
      ) : null}

      {r.runVoid ? null : (
        <div className="flex flex-wrap items-start gap-3">
          {/* A plain link: the route streams the CSV (no-store, attachment); nothing is stored. */}
          <a
            href={`/app/payroll/remittances/${r.id}/schedule`}
            aria-label={`Download schedule: ${title}`}
            className="inline-flex h-10 items-center rounded-lg border border-line px-4 text-sm font-medium text-foreground no-underline hover:bg-surface hover:text-foreground"
          >
            Download schedule
          </a>
        </div>
      )}

      {canRecord && !paid && !r.runVoid ? (
        <details className="rounded-lg border border-line px-3 py-2.5">
          <summary className="cursor-pointer text-sm font-semibold">Record payment</summary>
          <div className="pt-3">
            <RecordPaymentForm
              remittanceId={r.id}
              amountDue={koboToMajorString(due)}
              today={today}
              minDate={periodStart}
            />
          </div>
        </details>
      ) : null}
      {canRecord && paid && !r.runVoid ? (
        <details className="rounded-lg border border-line px-3 py-2.5">
          <summary className="cursor-pointer text-sm font-medium">This record is wrong</summary>
          <div className="pt-3">
            <VoidPaymentForm paymentId={paid.id} />
          </div>
        </details>
      ) : null}

      {r.voided.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-1.5 p-0 text-xs text-fg-muted"
          aria-label="Voided records"
        >
          {r.voided.map((v) => (
            <li key={v.id}>
              Voided: {formatNaira(v.paidAmountKobo)} on {formatDate(v.paidOn)}, by{" "}
              {v.void.voidedByName} · {formatDateTime(v.void.voidedAt)}. {v.void.reason}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

async function RemittancesPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/payroll/remittances">["searchParams"];
}) {
  const say = await pageSay();
  const [ctx, query] = await Promise.all([peoplePageContext(), searchParams]);
  const runParam = first(query.run);
  const runId = runParam && UUID.test(runParam) ? runParam : undefined;
  const [runs, voidedPayments] = await Promise.all([
    loadRemittances(ctx.supabase, ctx.organisationId, ctx.today, { runId }),
    loadVoidedPayments(ctx.supabase, ctx.organisationId),
  ]);
  const canRecord = canRecordRemittances(ctx.access);
  const all = runs.flatMap((r) => r.remittances);
  const overdue = all.filter((r) => r.overdue).length;
  const pastPenalty = all.filter((r) => r.pastPenalty).length;
  const h1Year = Number(ctx.today.slice(0, 4)) - (ctx.today.slice(5, 7) === "01" ? 1 : 0);
  const outstanding = sumKobo(all.map((r) => r.outstandingKobo));

  return (
    // Slice U.2: the whole page shares one row selection (the remittances are ticked per card).
    <RowSelection
      rowIds={all.map((r) => r.id)}
      matchingCount={all.length}
      noun={{ one: "remittance", many: "remittances" }}
    >
      <PageHeader
        back={{ href: "/app/payroll", label: say("Pay {staff}") }}
        eyebrow="Payroll"
        title="Statutory remittances"
        description={`${all.length} ${all.length === 1 ? "remittance" : "remittances"} · ${overdue} overdue${pastPenalty > 0 ? ` · ${pastPenalty} past the PAYE penalty date` : ""} · ${formatNaira(outstanding, { whole: true })} still to pay. You pay each authority from your own bank account; record each payment here with its receipt.`}
      />

      <p className="m-0 text-sm">
        <Link
          href="/app/payroll/pension-files"
          className="inline-flex min-h-11 items-center underline"
        >
          Pension file columns
        </Link>
      </p>

      <div
        className="flex flex-col gap-1 rounded-xl border border-foreground bg-surface px-4 py-3"
        data-testid="adviser-line"
      >
        <p className="m-0 text-[15px] font-semibold">{TAX_ADVISER_LINE}</p>
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted">
          {REMITTANCE_KINDS.map((k) => (
            <li key={k}>{DEADLINE_RULES[k]}</li>
          ))}
        </ul>
        <p className="m-0 text-sm text-fg-muted">
          Working days leave out weekends and the{" "}
          <Link href="/app/settings/holidays#official" className="text-signal">
            official public holidays
          </Link>{" "}
          (federal, and the tax state&apos;s for PAYE), not your company&apos;s own days off. When a
          fixed date falls on a non-working day, the earlier working day is used until the tax
          adviser confirms which way it moves. Your own days in{" "}
          <Link href="/app/settings/payroll#due-days" className="text-signal">
            Payroll rules
          </Link>{" "}
          apply only when they are earlier.
        </p>
        <p className="m-0 text-sm font-medium" data-testid="h1-note">
          Annual PAYE return (Form H1) for {h1Year}: due {formatDate(annualPayeReturnDue(h1Year))}.
        </p>
      </div>

      {overdue > 0 ? (
        <p
          className="m-0 rounded-xl border border-foreground px-4 py-3 text-sm font-medium"
          data-testid="overdue-summary"
        >
          {overdue} overdue
          {pastPenalty > 0
            ? `, ${pastPenalty} of them PAYE past the statutory penalty date (after the 21st)`
            : ""}
          . Pay these first.
        </p>
      ) : null}

      <VoidedPayments payments={voidedPayments} canRecord={canRecord} today={ctx.today} />

      {runId ? (
        <p className="m-0 text-sm">
          <Link href="/app/payroll/remittances" className="text-signal">
            Show every posted run
          </Link>
        </p>
      ) : null}

      {all.length > 0 ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 px-1">
            <SelectAllCheckbox label="Select every remittance shown" />
            <span aria-hidden className="text-sm text-fg-muted">
              Select all
            </span>
          </div>
          <ListSelectionBar
            params={{ list: "remittances" }}
            noun={{ one: "remittance", many: "remittances" }}
          />
        </div>
      ) : null}

      {runs.length === 0 ? (
        <EmptyState
          message="No posted payroll yet. Remittances appear here once a run is approved."
          noAction="Remittances follow an approved run; there is nothing to start here."
          help="first-payroll-run"
        />
      ) : (
        runs.map((run) => {
          const heading = `run-${run.id}`;
          return (
            <section key={run.id} aria-labelledby={heading} className="flex flex-col gap-3">
              <div className="flex flex-col gap-0.5">
                <h2 id={heading} className="m-0 type-h2">
                  {runMonth(run.periodEnd)}
                  {run.kind === "off_cycle" ? " · off-cycle" : ""}
                </h2>
                <p className="m-0 text-sm text-fg-muted">
                  {formatLeaveRange(run.periodStart, run.periodEnd)} · pay date{" "}
                  {formatDate(run.payDate)}
                  {run.uploadedOn
                    ? `, bank file uploaded ${formatDate(run.uploadedOn)}`
                    : run.status === "reversed"
                      ? ", reversed"
                      : run.status === "released"
                        ? ", released (no upload date given)"
                        : ", not uploaded to the bank yet"}{" "}
                  ·{" "}
                  <Link href={`/app/payroll/${run.id}?step=submit`} className="text-signal">
                    Open the run
                  </Link>
                </p>
              </div>
              {run.remittances.length === 0 ? (
                <p className="m-0 text-sm text-fg-muted">This run owes no remittances.</p>
              ) : (
                <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-4 p-0">
                  {run.remittances.map((r) => (
                    <RemittanceCard
                      key={r.id}
                      r={r}
                      canRecord={canRecord}
                      today={ctx.today}
                      periodStart={run.periodStart}
                      voidedPayment={voidedPayments.find((p) => p.remittanceId === r.id)}
                    />
                  ))}
                </ul>
              )}
            </section>
          );
        })
      )}
    </RowSelection>
  );
}

export default function Page({ searchParams }: PageProps<"/app/payroll/remittances">) {
  return (
    <RouteGate href="/app/payroll/remittances">
      <RemittancesPage searchParams={searchParams} />
    </RouteGate>
  );
}
