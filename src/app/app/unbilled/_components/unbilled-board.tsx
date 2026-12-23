"use client";

import { useSay } from "@/components/words";
import Link from "next/link";
import { useActionState, useMemo, useState } from "react";

import { Illustration } from "@/components/illustration";
import { EmptyState } from "@/components/empty-state";
import { FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { keepForm } from "@/lib/keep-form";
import {
  createDraftsAction,
  type InvoiceFormState,
} from "@/server/business/invoicing/invoice-actions";
import { formatNaira } from "@/lib/money";
import { cn } from "@/lib/utils";

import { ReturnedMilestones, type ReturnedMilestoneRow } from "./returned-milestones";

/**
 * The unbilled queue (slice 6.1, Unbilled.dc.html): client cards with their lines, the held-out
 * work, the pending-days estimate and the draft summary for the clients ticked. Amounts arrive as
 * whole-kobo text and are added as `bigint`; formatted only here. "Draft N invoices" (slice 6.2)
 * previews the drafts on the server, then makes them.
 */

export interface BoardLine {
  description: string;
  source: string;
  quantity: string;
  unitRateKobo: string;
  amountKobo: string;
}

export interface BoardClient {
  id: string;
  name: string;
  meta: string;
  invoiceCount: number;
  subtotalKobo: string;
  vatKobo: string;
  totalKobo: string;
  ageDays: number;
  drafts: { key: string; heading: string | null; lines: BoardLine[] }[];
  notes: { key: string; kind: "held" | "overtime"; text: string; href: string }[];
}

const AGE_WARNING_DAYS = 7;

function naira(kobo: string | bigint): string {
  const value = typeof kobo === "bigint" ? kobo : BigInt(kobo);
  return value % 100n === 0n ? formatNaira(value, { whole: true }) : formatNaira(value);
}

function ageText(days: number): string {
  if (days <= 0) return "Ready today";
  return `${days} ${days === 1 ? "day" : "days"} old`;
}

function PeriodPicker({
  upTo,
  billToToday,
  reason,
  reasonMissing,
  choices,
}: {
  upTo: string;
  billToToday: boolean;
  reason: string;
  reasonMissing: boolean;
  choices: { value: string; label: string }[];
}) {
  const initial = billToToday || reasonMissing ? "today" : upTo;
  const [value, setValue] = useState(initial);
  const options =
    choices.some((c) => c.value === upTo) || billToToday || reasonMissing
      ? choices
      : [{ value: upTo, label: `Up to ${formatDate(upTo)}` }, ...choices];
  return (
    <form method="get" className="flex flex-wrap items-end gap-2" aria-label="Period">
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        <span>Period</span>
        <select
          data-kept
          name="upTo"
          value={value}
          onChange={(e) => setValue(e.currentTarget.value)}
          className="h-10 rounded-lg border border-line bg-background px-3 text-sm text-foreground"
        >
          {options.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
          <option value="today">Bill to today</option>
        </select>
      </label>
      {value === "today" ? (
        <label className="flex min-w-0 flex-[1_1_14rem] flex-col gap-1.5 text-[13px] font-medium">
          <span>Why bill the running period early?</span>
          <input
            name="reason"
            defaultValue={reason}
            maxLength={300}
            required
            aria-invalid={reasonMissing ? true : undefined}
            placeholder="Client asked for a mid-month invoice"
            className="h-10 min-w-0 rounded-lg border border-line bg-background px-3 text-sm aria-invalid:border-foreground"
          />
        </label>
      ) : null}
      <Button type="submit" variant="outline" className="h-10 px-4">
        Show
      </Button>
      {reasonMissing ? (
        <p role="alert" className="m-0 w-full text-xs font-medium">
          Say why you are billing the running period early. Showing work up to the last month end.
        </p>
      ) : null}
    </form>
  );
}

function DraftForm({
  upTo,
  billToToday,
  reason,
  clientIds,
  count,
  canDraft,
  openDrafts,
  canOpenInvoices,
}: {
  upTo: string;
  billToToday: boolean;
  reason: string;
  clientIds: string[];
  count: number;
  canDraft: boolean;
  openDrafts: number;
  canOpenInvoices: boolean;
}) {
  const [state, formAction] = useActionState<InvoiceFormState, FormData>(createDraftsAction, null);
  const picked = clientIds.join(",");
  // A preview stands for the clients it was made for; changing the ticks asks for a new one.
  const preview = state?.ok && state.values?.clientIds === picked ? state.preview : undefined;
  const label =
    count === 0 ? "Pick a client" : `Draft ${count} ${count === 1 ? "invoice" : "invoices"}`;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Draft invoices"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="upTo" value={upTo} />
      <input type="hidden" name="billToToday" value={billToToday ? "on" : ""} />
      <input type="hidden" name="reason" value={reason} />
      <input type="hidden" name="clientIds" value={picked} />
      <input type="hidden" name="intent" value={preview ? "save" : "preview"} />
      {preview ? (
        <div
          data-testid="draft-preview"
          className="flex flex-col gap-2 rounded-xl border border-foreground bg-surface p-4 text-sm"
        >
          <p className="m-0 font-semibold">{preview.summary}</p>
          <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1">
            {preview.changes.map((c) => (
              <div key={c.label} className="contents">
                <dt className="min-w-0 break-words text-fg-muted">{c.label}</dt>
                <dd className="m-0 text-right tabular-nums">{c.after}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      {canDraft ? (
        <SubmitButton pendingLabel="Working it out…" className="h-11 w-full" disabled={count === 0}>
          {preview ? `Confirm: ${label.toLowerCase()}` : label}
        </SubmitButton>
      ) : (
        <p className="m-0 text-[13px] text-fg-muted">
          An owner, Finance or an operations manager drafts invoices.
        </p>
      )}
      <p className="m-0 text-[13px] text-fg-muted">
        Drafts stay editable until you post them. Each invoice line links to its approved days.
        {openDrafts > 0 ? (
          <>
            {" "}
            {openDrafts} {openDrafts === 1 ? "draft is" : "drafts are"} waiting
            {canOpenInvoices ? "." : " for someone who can open Invoices."}
          </>
        ) : null}
      </p>
      {/* Slice 11.10: the next step after drafting. Nothing is posted or sent from here. */}
      {openDrafts > 0 && canOpenInvoices ? (
        <Button asChild className="h-11 w-full rounded-lg px-5">
          <Link href="/app/invoices?filter=draft" data-testid="open-drafts">
            Open the drafts ({openDrafts.toLocaleString("en-NG")})
          </Link>
        </Button>
      ) : null}
    </form>
  );
}

export function UnbilledBoard({
  upTo,
  upToLabel,
  billToToday,
  reason,
  reasonMissing,
  choices,
  subtotalKobo,
  vatLabel,
  clients,
  pending,
  canDraft = false,
  openDrafts = 0,
  noRateDays = 0,
  noRate = null,
  waitingCosts = [],
  waitingMilestones = [],
  returnedMilestones = [],
  canStopMilestones = false,
  canOpenTimesheets = false,
  canOpenInvoices = false,
}: {
  /** Slice 11.3: the person may open Timesheets, so the empty screen can point there. */
  canOpenTimesheets?: boolean;
  /** Slice 11.10: the person may open Invoices, so "Open the drafts" is a button. */
  canOpenInvoices?: boolean;
  canDraft?: boolean;
  openDrafts?: number;
  /** Slice 13.7: days with no agreed price, and their section. */
  noRateDays?: number;
  noRate?: React.ReactNode;
  /** Slice 7.4: rebillable costs that can't be billed yet, each with why. */
  waitingCosts?: { key: string; text: string; amountKobo: string; reason: string }[];
  /** Slice 8.5: approved project milestones that can't be billed yet, each with why. */
  waitingMilestones?: {
    key: string;
    text: string;
    amountKobo: string;
    reason: string;
    projectId: string;
  }[];
  /** Slice 8.7 (review L1): milestones back in the queue after a full credit. */
  returnedMilestones?: ReturnedMilestoneRow[];
  /** Owner, super admin or Finance: may keep a returned milestone off invoices. */
  canStopMilestones?: boolean;
  upTo: string;
  upToLabel: string;
  billToToday: boolean;
  reason: string;
  reasonMissing: boolean;
  choices: { value: string; label: string }[];
  subtotalKobo: string;
  /** "VAT 7.5%": the rate in force today; each invoice's own treatment decides its VAT. */
  vatLabel: string;
  clients: BoardClient[];
  pending: { days: number; estimateKobo: string; unpricedDays: number };
}) {
  const say = useSay();
  const [off, setOff] = useState<Record<string, boolean>>({});
  const summary = useMemo(() => {
    let count = 0;
    let sub = 0n;
    let vat = 0n;
    let total = 0n;
    for (const c of clients) {
      if (off[c.id] || c.invoiceCount === 0) continue;
      count += c.invoiceCount;
      sub += BigInt(c.subtotalKobo);
      vat += BigInt(c.vatKobo);
      total += BigInt(c.totalKobo);
    }
    return { count, sub, vat, total };
  }, [clients, off]);

  // Shown whether or not anything is approved yet: an estimate, never stored.
  const pendingNote =
    pending.days > 0 ? (
      <p className="m-0 text-[13px] text-fg-muted" data-testid="unbilled-pending">
        Not included: {pending.days} {pending.days === 1 ? "timesheet day" : "timesheet days"}{" "}
        waiting for approval, worth about {naira(pending.estimateKobo)} at today&apos;s rates (an
        estimate)
        {pending.unpricedDays > 0 ? `, ${pending.unpricedDays} of them with no rate yet` : ""}.{" "}
        <Link href="/app/timesheets">Review them</Link>
      </p>
    ) : null;

  const waitingMilestoneNote =
    waitingMilestones.length > 0 ? (
      <section
        aria-labelledby="unbilled-waiting-milestones"
        className="flex flex-col gap-2 rounded-xl border border-line p-4 text-[13px]"
        data-testid="unbilled-waiting-milestones"
      >
        <h2 id="unbilled-waiting-milestones" className="m-0 text-sm font-semibold">
          {waitingMilestones.length} approved{" "}
          {waitingMilestones.length === 1 ? "milestone" : "milestones"} not billed yet
        </h2>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {waitingMilestones.map((m) => (
            <li key={m.key} className="min-w-0 break-words">
              <Link href={`/app/projects/${m.projectId}`} className="font-medium">
                {m.text}
              </Link>
              , {naira(m.amountKobo)}: {m.reason}
            </li>
          ))}
        </ul>
      </section>
    ) : null;

  const waitingCostNote =
    waitingCosts.length > 0 ? (
      <section
        aria-labelledby="unbilled-waiting-costs"
        className="flex flex-col gap-2 rounded-xl border border-line p-4 text-[13px]"
        data-testid="unbilled-waiting-costs"
      >
        <h2 id="unbilled-waiting-costs" className="m-0 text-sm font-semibold">
          {waitingCosts.length} rebillable {waitingCosts.length === 1 ? "cost" : "costs"} not billed
          yet
        </h2>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {waitingCosts.map((c) => (
            <li key={c.key} className="min-w-0 break-words">
              <span className="font-medium">{c.text}</span>, {naira(c.amountKobo)}: {c.reason}
            </li>
          ))}
        </ul>
        <p className="m-0 text-fg-muted">
          <Link href="/app/costs">Open costs</Link> {say("to tag them to {a site} or contract.")}
        </p>
      </section>
    ) : null;

  const returnedMilestoneNote =
    returnedMilestones.length > 0 ? (
      <ReturnedMilestones rows={returnedMilestones} canStop={canStopMilestones} />
    ) : null;

  const waitingNote =
    waitingCostNote || waitingMilestoneNote || returnedMilestoneNote ? (
      <>
        {waitingCostNote}
        {waitingMilestoneNote}
        {returnedMilestoneNote}
      </>
    ) : null;

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <span className="type-label text-fg-muted">Completed, approved, not yet on an invoice</span>
        <PeriodPicker
          upTo={upTo}
          billToToday={billToToday}
          reason={reason}
          reasonMissing={reasonMissing}
          choices={choices}
        />
      </header>

      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 type-h1">Ready to bill</h1>
        <p className="m-0 type-h2" data-testid="unbilled-headline">
          {/* Slice 13.7: with work waiting for a price, ₦0 would say there is nothing to bill. */}
          {noRateDays > 0 && BigInt(subtotalKobo) === 0n
            ? "The work waiting has no price yet"
            : `${naira(subtotalKobo)} of work not yet billed`}
        </p>
        <p className="m-0 max-w-3xl type-body-lg text-fg-muted">
          Approved hours, finished jobs and rebillable costs up to {upToLabel}, priced at each
          contract&apos;s rate card, before VAT. Pick clients to draft one invoice each.
        </p>
      </div>

      {noRate}

      {clients.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="no-invoices" size="empty" decorative />}
          message={
            openDrafts > 0
              ? `Nothing more to bill up to ${upToLabel}. ${openDrafts.toLocaleString("en-NG")} ${openDrafts === 1 ? "draft is" : "drafts are"} waiting to be checked and posted.`
              : noRateDays > 0
                ? `Nothing with an agreed price to bill up to ${upToLabel}.`
                : `Nothing to bill up to ${upToLabel}. Approved shifts and recorded jobs appear here once they are approved.`
          }
          action={
            openDrafts > 0 && canOpenInvoices ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/invoices?filter=draft" data-testid="open-drafts">
                  Open the drafts ({openDrafts.toLocaleString("en-NG")})
                </Link>
              </Button>
            ) : canOpenTimesheets ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/timesheets">Approve timesheets</Link>
              </Button>
            ) : undefined
          }
          noAction="Roles that can't open Timesheets see the sentence only."
          help="bill-approved-work"
        />
      ) : null}
      {clients.length === 0 ? pendingNote : null}
      {clients.length === 0 ? waitingNote : null}

      <div className="flex flex-wrap items-start gap-5">
        {clients.length > 0 ? (
          <section aria-label="Clients" className="flex min-w-0 flex-[999_1_560px] flex-col gap-3">
            {clients.map((client) => {
              const on = !off[client.id] && client.invoiceCount > 0;
              return (
                <article
                  key={client.id}
                  data-testid={`unbilled-client-${client.name}`}
                  className={cn(
                    "overflow-hidden rounded-xl border bg-background",
                    on ? "border-foreground" : "border-line",
                  )}
                >
                  <label className="flex cursor-pointer items-center gap-3 border-b border-line p-4">
                    <input
                      data-kept
                      type="checkbox"
                      checked={on}
                      disabled={client.invoiceCount === 0}
                      onChange={(e) => {
                        const checked = e.currentTarget.checked;
                        setOff((prev) => ({ ...prev, [client.id]: !checked }));
                      }}
                      className="size-[18px] shrink-0 accent-foreground"
                      aria-label={`Include ${client.name}`}
                    />
                    <span className="flex min-w-0 flex-auto flex-col gap-0.5">
                      <span className="text-base font-semibold break-words">{client.name}</span>
                      <span className="text-[13px] break-words text-fg-muted">{client.meta}</span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-0.5">
                      <span
                        className="text-base font-semibold tabular-nums"
                        data-testid="unbilled-client-total"
                      >
                        {naira(client.subtotalKobo)}
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-[13px]">
                        <span
                          aria-hidden="true"
                          className={cn(
                            "inline-block size-2 rounded-full border-[1.5px] border-foreground",
                            client.ageDays > AGE_WARNING_DAYS ? "bg-foreground" : "bg-transparent",
                          )}
                        />
                        {ageText(client.ageDays)}
                      </span>
                    </span>
                  </label>
                  {client.drafts.map((draft) => (
                    <div key={draft.key}>
                      {draft.heading ? (
                        <p className="m-0 border-b border-surface px-4 pt-3 pb-2 text-[13px] font-medium text-fg-muted sm:pl-[46px]">
                          {draft.heading}
                        </p>
                      ) : null}
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-sm">
                          <thead className="sr-only">
                            <tr>
                              <th scope="col">Work</th>
                              <th scope="col">Quantity</th>
                              <th scope="col">Amount</th>
                            </tr>
                          </thead>
                          <tbody>
                            {draft.lines.map((line, i) => (
                              <tr
                                key={`${i}:${line.description}`}
                                className="border-b border-surface"
                              >
                                <td className="py-2.5 pr-3 pl-4 align-top sm:pl-[46px]">
                                  <span className="flex flex-col">
                                    <span>{line.description}</span>
                                    <span className="text-xs text-fg-muted">{line.source}</span>
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 align-top whitespace-nowrap text-fg-muted">
                                  {line.quantity} × {naira(line.unitRateKobo)}
                                </td>
                                <td className="py-2.5 pr-4 pl-3 text-right align-top whitespace-nowrap tabular-nums">
                                  {naira(line.amountKobo)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                  {client.notes.length > 0 ? (
                    <ul
                      className="m-0 flex list-none flex-col gap-1.5 p-4 text-[13px] sm:pl-[46px]"
                      aria-label={`Not priced for ${client.name}`}
                    >
                      {client.notes.map((note) => (
                        <li key={note.key} data-testid="unbilled-held-out">
                          <span className="font-medium">
                            {note.kind === "held" ? "Held out: " : "Flagged: "}
                          </span>
                          {note.text}. <Link href={note.href}>See the rate card</Link>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </article>
              );
            })}
            {pendingNote}
            {waitingNote}
          </section>
        ) : null}

        {clients.length > 0 ? (
          <aside
            aria-labelledby="unbilled-summary"
            className="flex flex-[1_1_300px] flex-col gap-3.5 rounded-xl border border-line p-5"
          >
            <h2 id="unbilled-summary" className="m-0 type-h3">
              Draft summary
            </h2>
            <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-2.5 text-[15px]">
              <dt>Invoices to create</dt>
              <dd className="m-0 text-right font-semibold" data-testid="summary-count">
                {summary.count}
              </dd>
              <dt>Subtotal</dt>
              <dd className="m-0 text-right tabular-nums" data-testid="summary-subtotal">
                {naira(summary.sub)}
              </dd>
              <dt>{vatLabel}</dt>
              <dd className="m-0 text-right tabular-nums" data-testid="summary-vat">
                {naira(summary.vat)}
              </dd>
              <dt className="border-t border-line pt-2.5 font-semibold">Total</dt>
              <dd
                className="m-0 border-t border-line pt-2.5 text-right font-semibold tabular-nums"
                data-testid="summary-total"
              >
                {naira(summary.total)}
              </dd>
            </dl>
            <DraftForm
              upTo={upTo}
              billToToday={billToToday}
              reason={reason}
              clientIds={clients.filter((c) => !off[c.id] && c.invoiceCount > 0).map((c) => c.id)}
              count={summary.count}
              canDraft={canDraft}
              openDrafts={openDrafts}
              canOpenInvoices={canOpenInvoices}
            />
          </aside>
        ) : null}
      </div>
    </div>
  );
}
