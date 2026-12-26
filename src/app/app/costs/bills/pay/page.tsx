import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira, koboToMajorString, toKobo } from "@/lib/money";
import { billProblemText, overEstimate } from "@/lib/suppliers/bills";
import {
  BILL_PAYERS,
  loadAccountEnterers,
  loadBillBatches,
  loadBillChecks,
  loadBillPayments,
} from "@/server/revenue/bill-payments";
import { loadBillRequests, loadBills } from "@/server/revenue/bills";

import { pageSay } from "@/server/identity/company-words";
import { RouteGate } from "../../../_shell/slots";
import { billsContext } from "../context";
import { BillBatchForms, BillDownloadForm, BillFileForm } from "../pay-forms";

export const metadata: Metadata = { title: "Pay suppliers" };

async function Pay() {
  const say = await pageSay();
  const { supabase, organisationId, userId, access } = await billsContext();
  if (!hasAnyPack(access, BILL_PAYERS)) notFound();
  // Supplier accounts sit with pay accounts (3.10), so the file needs the Payroll part of a role.
  if (!canSeeArea(access, "payroll")) {
    return (
      <p className="m-0 max-w-md text-sm">
        Your role hides Payroll, where bank accounts are kept, so you can&apos;t approve, reject,
        stop or pay supplier bills. You can still record them. An owner can change this in Settings,
        Team.
      </p>
    );
  }
  const [bills, checks, payments, batches, requests, touched, enterers] = await Promise.all([
    loadBills(supabase, organisationId),
    loadBillChecks(supabase, organisationId),
    loadBillPayments(supabase, organisationId),
    loadBillBatches(supabase, organisationId),
    loadBillRequests(supabase, organisationId),
    supabase
      .from("supplier_bills")
      .select("id, touched_by")
      .eq("organisation_id", organisationId)
      .eq("status", "approved")
      .contains("touched_by", [userId]),
    loadAccountEnterers(supabase, organisationId),
  ]);
  if (touched.error) throw new Error(`Could not read bills (${touched.error.code})`);
  const own = new Set(touched.data.map((b) => b.id));
  const waiting = bills.filter((b) => b.status === "waiting").length;
  const rows = bills
    .filter((b) => b.status === "approved")
    .filter((b) => !payments.some((p) => p.bill_id === b.id && p.status === "in_file"))
    .map((b) => {
      const paid = payments
        .filter((p) => p.bill_id === b.id && p.status === "paid" && !p.bounced)
        .reduce((sum, p) => sum + BigInt(p.net_kobo), 0n);
      const left = toKobo(b.netKobo - paid);
      const problem = checks.get(b.id) ?? null;
      const request = requests.find((r) => r.id === b.purchaseRequestId);
      const over = request ? overEstimate(request.id, request.amountKobo, bills) : null;
      const entered = enterers.get(b.supplierId);
      return {
        id: b.id,
        note: entered
          ? `Account entered by ${entered.name}.${entered.userId === userId ? " That is you: ask someone else to check the number with the supplier." : ""}`
          : "",
        label: [
          `${b.payeeName}, invoice ${b.invoiceNumber}: ${formatNaira(left)} left, due ${formatDate(b.dueDate)}`,
          over
            ? `Bills on its purchase request come to ${formatNaira(toKobo(over.billedKobo))}, above the estimate of ${formatNaira(toKobo(over.estimateKobo))}`
            : "",
        ]
          .filter(Boolean)
          .join(". "),
        amount: koboToMajorString(left),
        blocked: own.has(b.id)
          ? "You recorded or changed this bill, so someone else makes its file."
          : problem
            ? billProblemText(problem, b)
            : null,
      };
    });
  const today = lagosToday();

  return (
    <>
      {waiting > 0 ? (
        <p className="m-0 text-sm">
          <Link href="/app/costs/bills" className="underline">
            {waiting} {waiting === 1 ? "bill is" : "bills are"} not yet approved.
          </Link>
        </p>
      ) : null}
      <section className="flex flex-col gap-3">
        <h2 className="m-0 text-base font-semibold">Approved bills</h2>
        <p className="m-0 max-w-md text-sm text-fg-muted">
          {say(
            "Paying a bill adds it to Costs, so don't log it there as well. If you also receive what you bought into Stores and issue it to {a site}, it is counted a second time.",
          )}
        </p>
        {rows.length === 0 ? (
          <p className="m-0 text-sm">No approved bills to pay.</p>
        ) : (
          <BillFileForm rows={rows} />
        )}
      </section>
      {batches.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-base font-semibold">Bank files</h2>
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {batches.map((b) => (
              <li key={b.id} className="flex flex-col gap-2 border-b border-line pb-3">
                <p className="m-0 text-sm font-semibold">
                  {formatNaira(toKobo(b.total_net_kobo))} · {b.payment_count}{" "}
                  {b.payment_count === 1 ? "bill" : "bills"} · made {formatDate(b.made_at)}
                </p>
                <p className="m-0 text-sm">
                  {b.status === "paid"
                    ? `Paid ${formatDate(b.paid_on!)}`
                    : b.status === "voided"
                      ? "Voided"
                      : "Upload it to your bank, then mark it paid"}
                </p>
                {b.status === "paid" ? <BillDownloadForm batchId={b.id} paid /> : null}
                {b.status === "made" ? (
                  <BillBatchForms
                    batchId={b.id}
                    downloaded={Boolean(b.first_downloaded_at)}
                    today={today}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/costs/bills/pay">
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/costs/bills", label: "Supplier bills" }}
          eyebrow="Costs"
          title="Pay suppliers"
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Pay />
        </Suspense>
      </div>
    </RouteGate>
  );
}
