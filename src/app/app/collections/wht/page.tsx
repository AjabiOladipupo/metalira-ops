import { hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { OrTooManyRows } from "@/app/app/_components/too-many-rows";
import { Status } from "@/components/status";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { whtNoteLabel } from "@/lib/billing/credit-notes";
import { VAT_PROOF_KIND_LABELS, vatProofLabel } from "@/lib/billing/withholding-evidence";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { createServerSupabase } from "@/lib/supabase/server";
import { CREDIT_EDITORS, CREDIT_READERS } from "@/server/business/collections/credit-notes";
import {
  loadWhtTracker,
  type WhtTrackerRow,
} from "@/server/business/collections/credit-notes-data";
import {
  loadVatProofTracker,
  type VatProofRow,
} from "@/server/business/collections/vat-proofs-data";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";
import {
  OpenScanButton,
  OpenVatProofScanButton,
  RecordVatProofForm,
  RecordWhtCreditNoteForm,
  SpreadWhtCreditNoteForm,
  VoidVatProofForm,
  VoidWhtCreditNoteForm,
} from "./_components/wht-forms";

export const metadata: Metadata = { title: "WHT credit notes" };

const PATH = "/app/collections/wht";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthLabel(ym: string): string {
  const [y, m] = ym.split("-");
  return `${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

function varianceNote(r: WhtTrackerRow): string | null {
  if (r.expectedWhtKobo === null || r.expectedWhtKobo === r.whtKobo) return null;
  const diff = r.whtKobo - r.expectedWhtKobo;
  const abs = diff < 0n ? -diff : diff;
  return `${formatNaira(abs)} ${diff < 0n ? "less" : "more"} than the ${formatNaira(r.expectedWhtKobo)} expected on this payment`;
}

/**
 * The WHT credit-note tracker (slice 6.7; decision 10 and the accountant: "WHT credit note
 * pending", then "received"). Every payment a client made with WHT deducted waits here as
 * awaiting its WHT credit note until Finance records it. Owner, admin and Finance read it; the
 * owner and Finance record and void. A note may cover an invoice, spread over its part payments
 * in proportion (AC.1, the accountant's answer 2). Beside it, the proof a client that withholds
 * VAT sends for the VAT it withheld (AC.1, answer 10), tracked the same way.
 */
async function WhtPage() {
  const session = await getPageSession();
  if (!session?.active || !hasAnyPack(session.active.access, CREDIT_READERS)) {
    redirect(NO_ACCESS_PATH);
  }
  const { organisationId, access } = session.active;
  const canEdit = hasAnyPack(access, CREDIT_EDITORS);
  const supabase = await createServerSupabase();
  const today = lagosToday();
  const [tracker, vat] = await Promise.all([
    loadWhtTracker(supabase, organisationId, today),
    loadVatProofTracker(supabase, organisationId, today),
  ]);
  // AC.1 money review M1 and M2: short payments (a note's share below the WHT recorded) and
  // payments waiting on their invoice's whole-invoice note are listed too; only payments no note
  // covers can be named on a new note.
  const awaited = tracker.rows.filter((r) => r.state !== "received");
  const awaitedInvoices = new Set(awaited.map((r) => r.invoiceId));
  const vatAwaited = vat.rows.filter((r) => r.state !== "received");
  const vatByClient = new Map<string, { name: string; rows: VatProofRow[] }>();
  for (const r of vatAwaited) {
    const c = vatByClient.get(r.clientId) ?? { name: r.clientName, rows: [] };
    c.rows.push(r);
    vatByClient.set(r.clientId, c);
  }
  const byClient = new Map<string, { name: string; rows: WhtTrackerRow[] }>();
  for (const r of awaited) {
    const c = byClient.get(r.clientId) ?? { name: r.clientName, rows: [] };
    c.rows.push(r);
    byClient.set(r.clientId, c);
  }
  const tiles = [
    { id: "deducted", label: "WHT deducted by clients", value: tracker.totals.deductedKobo },
    { id: "received", label: "Credit notes received", value: tracker.totals.receivedKobo },
    { id: "awaited", label: "Awaiting a credit note", value: tracker.totals.awaitedKobo },
  ];

  return (
    <>
      <PageHeader
        back={{ href: "/app/collections", label: "Collections" }}
        eyebrow="Collections"
        title="WHT credit notes"
        description="WHT your clients deducted from their payments. Each payment waits here until you record the client's WHT credit note: you need them for company income tax. Clients that withhold VAT send proof of it, tracked below."
      />
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3 p-0">
        {tiles.map((t) => (
          <li
            key={t.id}
            className="flex flex-col gap-1 rounded-xl border border-line p-4"
            data-testid={`wht-tile-${t.id}`}
          >
            <span className="type-label text-fg-muted">{t.label}</span>
            <span className="font-heading text-xl font-medium tabular-nums">
              {formatNaira(t.value)}
            </span>
          </li>
        ))}
      </ul>

      <section aria-labelledby="awaited-heading" className="flex flex-col gap-3">
        <h2 id="awaited-heading" className="m-0 type-h3">
          Awaiting a WHT credit note ({tracker.totals.awaitedCount})
        </h2>
        {awaited.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">Every WHT deduction has its credit note.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {[...byClient].map(([clientId, c]) => (
              <li
                key={clientId}
                className="flex flex-col gap-3 rounded-xl border border-line p-4"
                data-testid="wht-client"
              >
                <h3 className="m-0 text-base font-semibold">{c.name}</h3>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {c.rows.map((r) => (
                    <li
                      key={r.allocationId}
                      className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm"
                      data-testid="wht-awaited"
                    >
                      <span className="flex min-w-0 flex-col">
                        <Link href={`/app/invoices/${r.invoiceId}`} className="font-medium">
                          {r.invoiceNumber}
                        </Link>
                        <span className="text-[13px] text-fg-muted">
                          Paid {formatDate(r.date)}
                          {varianceNote(r) ? ` · ${varianceNote(r)}` : ""}
                          {r.state === "short"
                            ? ` · ${formatNaira(r.receivedKobo)} of ${formatNaira(r.whtKobo)} covered`
                            : ""}
                          {r.state === "waiting_on_note"
                            ? " · spread the invoice's WHT credit note below"
                            : ""}
                        </span>
                      </span>
                      <span className="flex items-center gap-3">
                        <span className="font-semibold tabular-nums" data-testid="wht-amount">
                          {formatNaira(r.awaitedKobo)}
                        </span>
                        <Status tone="pending">{whtNoteLabel(r.state)}</Status>
                      </span>
                    </li>
                  ))}
                </ul>
                {canEdit ? (
                  <details className="rounded-xl border border-line p-3">
                    <summary className="cursor-pointer text-sm font-semibold">
                      Record a WHT credit note
                    </summary>
                    <div className="mt-3">
                      <RecordWhtCreditNoteForm
                        key={c.rows.map((r) => r.allocationId).join(",")}
                        clientId={clientId}
                        clientName={c.name}
                        today={today}
                        invoices={[
                          ...new Map(
                            c.rows
                              .filter((r) => r.state === "awaited")
                              .map((r) => [r.invoiceId, r.invoiceNumber]),
                          ),
                        ].map(([invoiceId, number]) => ({ invoiceId, label: number }))}
                        awaited={c.rows
                          .filter((r) => r.state === "awaited")
                          .map((r) => ({
                            allocationId: r.allocationId,
                            label: `${r.invoiceNumber} · paid ${formatDate(r.date)} · ${formatNaira(r.whtKobo)} WHT`,
                          }))}
                      />
                    </div>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {tracker.byMonth.length > 0 ? (
        <section aria-labelledby="month-heading" className="flex flex-col gap-2">
          <h2 id="month-heading" className="m-0 type-h3">
            By month and client
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-line text-left text-[13px] text-fg-muted">
                  <th className="py-2 pr-3 font-medium">Month</th>
                  <th className="py-2 pr-3 font-medium">Client</th>
                  <th className="py-2 pr-3 text-right font-medium">Deducted</th>
                  <th className="py-2 pr-3 text-right font-medium">Received</th>
                  <th className="py-2 text-right font-medium">Awaited</th>
                </tr>
              </thead>
              <tbody>
                {tracker.byMonth.map((m) => (
                  <tr key={`${m.month}:${m.clientId}`} className="border-b border-line">
                    <td className="py-2 pr-3">{monthLabel(m.month)}</td>
                    <td className="py-2 pr-3">{m.clientName}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatNaira(m.deductedKobo)}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatNaira(m.receivedKobo)}
                    </td>
                    <td className="py-2 text-right tabular-nums">{formatNaira(m.awaitedKobo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {tracker.notes.length > 0 ? (
        <section aria-labelledby="recorded-heading" className="flex flex-col gap-3">
          <h2 id="recorded-heading" className="m-0 type-h3">
            Recorded
          </h2>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {tracker.notes.map((n) => (
              <li
                key={n.id}
                className="flex flex-col gap-2 rounded-xl border border-line p-4"
                data-testid="wht-note"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="font-semibold">
                    {n.reference} · {n.clientName}
                  </span>
                  <span className="font-semibold tabular-nums">{formatNaira(n.amountKobo)}</span>
                </div>
                <p className="m-0 text-[13px] text-fg-muted">
                  Dated {formatDate(n.issuedOn)}
                  {n.invoiceNumber ? ` · covers ${n.invoiceNumber}, shared over` : " · covers"}{" "}
                  {n.allocations} {n.allocations === 1 ? "payment" : "payments"} with{" "}
                  {formatNaira(n.recordedKobo)} WHT recorded
                  {n.coveredKobo !== n.recordedKobo
                    ? ` (its shares come to ${formatNaira(n.coveredKobo)})`
                    : ""}
                  {n.awaitingPaymentKobo > 0n
                    ? ` · ${formatNaira(n.awaitingPaymentKobo)} waits for the rest of the invoice to be paid`
                    : ""}
                </p>
                {n.voided ? (
                  <Status tone="partial">Voided: {n.voidReason}</Status>
                ) : (
                  <Status tone="done">{whtNoteLabel("received")}</Status>
                )}
                {canEdit ? (
                  <div className="flex flex-wrap items-start gap-4">
                    {n.hasScan ? <OpenScanButton id={n.id} /> : null}
                    {!n.voided && n.invoiceId && awaitedInvoices.has(n.invoiceId) ? (
                      <details>
                        <summary className="cursor-pointer text-[13px] font-semibold">
                          Spread over new payments
                        </summary>
                        <div className="mt-2">
                          <SpreadWhtCreditNoteForm id={n.id} reference={n.reference} />
                        </div>
                      </details>
                    ) : null}
                    {!n.voided ? (
                      <details>
                        <summary className="cursor-pointer text-[13px] font-semibold">
                          Void it
                        </summary>
                        <div className="mt-2">
                          <VoidWhtCreditNoteForm id={n.id} reference={n.reference} />
                        </div>
                      </details>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {vat.rows.length > 0 || vat.proofs.length > 0 ? (
        <section aria-labelledby="vat-heading" className="flex flex-col gap-3">
          <h2 id="vat-heading" className="m-0 type-h3">
            Proof of VAT withheld ({vat.totals.awaitedCount} awaited)
          </h2>
          <p className="m-0 text-sm text-fg-muted">
            {formatNaira(vat.totals.withheldKobo)} VAT withheld by clients at source,{" "}
            {formatNaira(vat.totals.receivedKobo)} with proof, {formatNaira(vat.totals.awaitedKobo)}{" "}
            awaiting it. The proof is a VAT withholding schedule or remittance receipt (or the
            TaxPro-Max VAT credit note) showing your TIN, the invoice number and the VAT amount.
          </p>
          {vatAwaited.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-4 p-0">
              {[...vatByClient].map(([clientId, c]) => (
                <li
                  key={clientId}
                  className="flex flex-col gap-3 rounded-xl border border-line p-4"
                  data-testid="vat-proof-client"
                >
                  <h3 className="m-0 text-base font-semibold">{c.name}</h3>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {c.rows.map((r) => (
                      <li
                        key={r.allocationId}
                        className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm"
                        data-testid="vat-proof-awaited"
                      >
                        <span className="flex min-w-0 flex-col">
                          <Link href={`/app/invoices/${r.invoiceId}`} className="font-medium">
                            {r.invoiceNumber}
                          </Link>
                          <span className="text-[13px] text-fg-muted">
                            Paid {formatDate(r.date)}
                            {r.state === "short"
                              ? ` · ${formatNaira(r.receivedKobo)} of ${formatNaira(r.vatWithheldKobo)} covered`
                              : ""}
                          </span>
                        </span>
                        <span className="flex items-center gap-3">
                          <span className="font-semibold tabular-nums">
                            {formatNaira(r.awaitedKobo)}
                          </span>
                          <Status tone="pending">{vatProofLabel(r.state)}</Status>
                        </span>
                      </li>
                    ))}
                  </ul>
                  {canEdit ? (
                    <details className="rounded-xl border border-line p-3">
                      <summary className="cursor-pointer text-sm font-semibold">
                        Record proof of VAT withheld
                      </summary>
                      <div className="mt-3">
                        <RecordVatProofForm
                          key={c.rows.map((r) => r.allocationId).join(",")}
                          clientId={clientId}
                          clientName={c.name}
                          today={today}
                          awaited={c.rows
                            .filter((r) => r.state === "awaited")
                            .map((r) => ({
                              allocationId: r.allocationId,
                              label: `${r.invoiceNumber} · paid ${formatDate(r.date)} · ${formatNaira(r.vatWithheldKobo)} VAT withheld`,
                            }))}
                        />
                      </div>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-sm text-fg-muted">Every VAT withholding has its proof.</p>
          )}
          {vat.proofs.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {vat.proofs.map((p) => (
                <li
                  key={p.id}
                  className="flex flex-col gap-2 rounded-xl border border-line p-4"
                  data-testid="vat-proof"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <span className="font-semibold">
                      {p.reference} · {p.clientName}
                    </span>
                    <span className="font-semibold tabular-nums">{formatNaira(p.amountKobo)}</span>
                  </div>
                  <p className="m-0 text-[13px] text-fg-muted">
                    {VAT_PROOF_KIND_LABELS[p.kind]} · dated {formatDate(p.issuedOn)} · covers{" "}
                    {p.allocations} {p.allocations === 1 ? "payment" : "payments"} with{" "}
                    {formatNaira(p.recordedKobo)} VAT withheld
                    {p.amountKobo !== p.recordedKobo ? " (amounts differ)" : ""}
                  </p>
                  {p.voided ? (
                    <Status tone="partial">Voided: {p.voidReason}</Status>
                  ) : (
                    <Status tone="done">{vatProofLabel("received")}</Status>
                  )}
                  {canEdit ? (
                    <div className="flex flex-wrap items-start gap-4">
                      {p.hasScan ? <OpenVatProofScanButton id={p.id} /> : null}
                      {!p.voided ? (
                        <details>
                          <summary className="cursor-pointer text-[13px] font-semibold">
                            Void it
                          </summary>
                          <div className="mt-2">
                            <VoidVatProofForm id={p.id} reference={p.reference} />
                          </div>
                        </details>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <OrTooManyRows render={() => WhtPage()} />
    </RouteGate>
  );
}
