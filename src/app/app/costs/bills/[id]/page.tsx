import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { rateText } from "@/lib/contractors";
import { formatDate } from "@/lib/dates";
import { formatNaira, toKobo } from "@/lib/money";
import {
  BILL_CATEGORY_LABELS,
  BILL_STATUS_LABELS,
  FOREIGN_GOODS_NOTE,
  NO_VAT_FOREIGN_HINT,
  SELF_ACCOUNT_DUE,
  billProblemText,
  overEstimate,
  vatCanBeClaimed,
  type BillCategory,
} from "@/lib/suppliers/bills";
import {
  BILL_PAYERS,
  loadAccountEnterers,
  loadBillChecks,
  loadBillPayments,
  loadContractorTwins,
} from "@/server/revenue/bill-payments";
import { loadBills } from "@/server/revenue/bills";

import { RouteGate } from "../../../_shell/slots";
import { billsContext } from "../context";
import { BillFileButton, BillVatForm, CancelBillForm } from "../forms";
import { BounceForm, DecideBillForm } from "../pay-forms";
import { repeatsOf } from "../list";

export const metadata: Metadata = { title: "Supplier bill" };

const PATH = "/app/costs/bills";

async function Bill({ params }: { params: PageProps<"/app/costs/bills/[id]">["params"] }) {
  const { id } = await params;
  const { supabase, organisationId, userId, access } = await billsContext();
  const bills = await loadBills(supabase, organisationId);
  const bill = bills.find((b) => b.id === id);
  if (!bill) notFound();
  const company = await supabase
    .from("organisations")
    .select("vat_registered, vat_registered_from")
    .eq("id", organisationId)
    .single();
  if (company.error) throw new Error(`Could not read the company (${company.error.code})`);
  const mayClaim =
    bill.vatKobo > 0n &&
    vatCanBeClaimed(
      {
        vatRegistered: company.data.vat_registered,
        vatRegisteredFrom: company.data.vat_registered_from,
      },
      bill.invoiceDate,
    );
  const repeats = repeatsOf(bill, bills);
  const paidOn = (billId: string) => bills.find((b) => b.id === billId)?.paidKobo ?? 0n;
  const payer = hasAnyPack(access, BILL_PAYERS);
  const [checks, allPayments, twins, enterers, decision] = await Promise.all([
    loadBillChecks(supabase, organisationId),
    loadBillPayments(supabase, organisationId),
    loadContractorTwins(supabase, organisationId, bill.supplierId),
    loadAccountEnterers(supabase, organisationId),
    supabase
      .from("supplier_bills")
      .select("touched_by, decision_note")
      .eq("organisation_id", organisationId)
      .eq("id", id)
      .single(),
  ]);
  if (decision.error) throw new Error(`Could not read the bill (${decision.error.code})`);
  const problem = checks.get(bill.id) ?? null;
  const payments = allPayments.filter((p) => p.bill_id === bill.id && p.status !== "void");
  const paidKobo = payments
    .filter((p) => p.status === "paid" && !p.bounced)
    .reduce((sum, p) => sum + BigInt(p.net_kobo), 0n);
  const inFile = payments.some((p) => p.status === "in_file");
  const own = decision.data.touched_by.includes(userId);
  const entered = enterers.get(bill.supplierId);
  const payroll = canSeeArea(access, "payroll");
  // Under the person's own access: everyone who keeps bills reads every request.
  const request = bill.purchaseRequestId
    ? await supabase
        .from("purchase_request_versions")
        .select("title, amount_kobo")
        .eq("organisation_id", organisationId)
        .eq("request_id", bill.purchaseRequestId)
        .order("version", { ascending: false })
        .limit(1)
        .maybeSingle()
    : null;
  if (request?.error) throw new Error(`Could not read the request (${request.error.code})`);
  const over =
    bill.purchaseRequestId && request?.data
      ? overEstimate(bill.purchaseRequestId, BigInt(request.data.amount_kobo), bills)
      : null;
  const tax =
    bill.taxBasis === "exempt"
      ? "No tax on this kind of bill"
      : bill.taxBasis === "none"
        ? "No tax"
        : `${formatNaira(bill.whtKobo)}${bill.whtRateBps === null ? " (typed)" : ` (${rateText(bill.whtRateBps)})`}`;
  const rows: [string, string][] = [
    ["Invoice number", bill.invoiceNumber],
    ["Status", BILL_STATUS_LABELS[bill.status] ?? bill.status],
    ["Invoice date", formatDate(bill.invoiceDate)],
    ["Due date", formatDate(bill.dueDate)],
    ["For", BILL_CATEGORY_LABELS[bill.billFor as BillCategory] ?? bill.billFor],
    ["Before VAT", formatNaira(bill.amountKobo)],
    ["VAT", formatNaira(bill.vatKobo)],
    ["Invoice total", formatNaira(bill.totalKobo)],
    ["Tax to take when paid", tax],
    ["To the supplier", formatNaira(bill.netKobo)],
    ...(paidKobo > 0n
      ? ([
          ["Paid so far", formatNaira(toKobo(paidKobo))],
          [
            "Left to pay",
            bill.status === "cancelled" ? "Stopped" : formatNaira(toKobo(bill.netKobo - paidKobo)),
          ],
        ] as [string, string][])
      : []),
    ...(bill.vatToRemitKobo > 0n
      ? ([["VAT to pay to the tax authority", formatNaira(bill.vatToRemitKobo)]] as [
          string,
          string,
        ][])
      : []),
    ["VAT can be claimed", bill.vatClaimable ? "Yes" : "No"],
    ...(request?.data ? ([["Purchase request", request.data.title]] as [string, string][]) : []),
    ...(bill.taxReason ? ([["Reason given", bill.taxReason]] as [string, string][]) : []),
    ...(bill.description ? ([["Note", bill.description]] as [string, string][]) : []),
    ...(decision.data.decision_note
      ? ([["Approver's note", decision.data.decision_note]] as [string, string][])
      : []),
    ...(bill.cancelReason
      ? ([["Cancelled because", bill.cancelReason]] as [string, string][])
      : []),
  ];

  return (
    <>
      <h2 className="m-0 text-base font-semibold">
        <Link href={`/app/costs/suppliers/${bill.supplierId}`} className="underline">
          {bill.payeeName}
        </Link>
      </h2>
      {repeats.length > 0 ? (
        <div role="status" className="flex flex-col gap-1">
          <p className="m-0 text-sm font-semibold">Check this is not entered twice.</p>
          {repeats.map(({ bill: other, why }) => (
            <Link key={other.id} href={`${PATH}/${other.id}`} className="text-sm underline">
              {why === "number" ? "Same invoice number" : "Same total and date"}:{" "}
              {other.invoiceNumber}, {formatNaira(other.totalKobo)}, {formatDate(other.invoiceDate)}
              {paidOn(other.id) > 0n
                ? `. ${formatNaira(toKobo(paidOn(other.id)))} already paid on it`
                : ""}
            </Link>
          ))}
        </div>
      ) : null}
      {over ? (
        <p role="status" className="m-0 max-w-md text-sm font-semibold">
          Bills on this purchase request come to {formatNaira(toKobo(over.billedKobo))}. The
          approved estimate was {formatNaira(toKobo(over.estimateKobo))}.
        </p>
      ) : null}
      {twins.length > 0 ? (
        <div role="status" className="flex flex-col gap-1">
          <p className="m-0 text-sm font-semibold">
            This supplier also has contractor payments. Check this bill is not paid twice.
          </p>
          {twins.map((t) => (
            <p key={t.id} className="m-0 text-sm">
              {formatNaira(toKobo(t.gross_kobo))} on {formatDate(t.pay_on)}: {t.description}
              {t.description.toLowerCase().includes(bill.invoiceNumber.toLowerCase())
                ? " (names this invoice number)"
                : ""}
            </p>
          ))}
        </div>
      ) : null}
      {problem ? (
        <p role="status" className="m-0 max-w-md text-sm font-semibold">
          {billProblemText(problem, bill)}
        </p>
      ) : null}
      <dl className="m-0 grid max-w-md grid-cols-2 gap-x-4 gap-y-2 text-sm">
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt>{term}</dt>
            <dd className="m-0 font-medium break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {bill.billFor === "goods_supplied" && bill.taxBasis === "exempt" ? (
        <p className="m-0 max-w-md text-sm">{FOREIGN_GOODS_NOTE}</p>
      ) : null}
      {bill.vatToRemitKobo > 0n ? (
        <p className="m-0 max-w-md text-sm">
          This supplier is not resident in Nigeria, so don&apos;t pay them the VAT. Pay it to the
          tax authority {SELF_ACCOUNT_DUE}.
        </p>
      ) : null}
      {!bill.payeeResident && bill.vatKobo === 0n ? (
        <p className="m-0 max-w-md text-sm">{NO_VAT_FOREIGN_HINT}</p>
      ) : null}
      {bill.hasFile ? (
        <BillFileButton billId={bill.id} />
      ) : (
        <p className="m-0 text-sm">No invoice attached.</p>
      )}
      {payments.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="m-0 text-sm font-semibold">Payments</h3>
          {payments.map((p) => (
            <div key={p.id} className="flex flex-col gap-1">
              <p className="m-0 text-sm">
                {formatNaira(toKobo(p.net_kobo))}
                {p.wht_kobo > 0 ? `, tax kept ${formatNaira(toKobo(p.wht_kobo))}` : ""} ·{" "}
                {p.status === "in_file"
                  ? "in a bank file"
                  : p.bounced
                    ? `the bank didn't pay it: ${p.bounced}`
                    : `paid ${formatDate(p.paid_on!)}`}
              </p>
              {payer && payroll && p.status === "paid" && !p.bounced && !inFile ? (
                <BounceForm paymentId={p.id} />
              ) : null}
            </div>
          ))}
        </section>
      ) : null}
      {(bill.status === "waiting" || bill.status === "approved") && payer && entered ? (
        <p className="m-0 max-w-md text-sm">
          Account entered by {entered.name}.
          {entered.userId === userId ? (
            <span className="font-semibold">
              {" "}
              That is you: ask someone else to check the number with the supplier.
            </span>
          ) : null}
        </p>
      ) : null}
      {(bill.status === "waiting" || bill.status === "approved") && payer && !payroll ? (
        <p className="m-0 max-w-md text-sm">
          Your role hides Payroll, so you can&apos;t approve, reject, stop or pay this bill.
        </p>
      ) : null}
      {bill.status === "waiting" && payer && payroll ? (
        own ? (
          <p className="m-0 text-sm">
            You recorded or changed this bill, so another owner or Finance person approves it.
          </p>
        ) : (
          <DecideBillForm billId={bill.id} canApprove={!problem} />
        )
      ) : null}
      {bill.status === "approved" && payer && payroll && !inFile ? (
        <>
          <Link href={`${PATH}/pay`} className="flex min-h-11 w-fit items-center text-sm underline">
            Pay approved bills
          </Link>
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
              Should not be paid?
            </summary>
            <div className="py-2">
              <CancelBillForm billId={bill.id} stop />
            </div>
          </details>
        </>
      ) : null}
      {bill.status === "waiting" ? (
        <>
          {mayClaim && payments.length === 0 ? (
            <BillVatForm billId={bill.id} claimable={bill.vatClaimable} />
          ) : null}
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
              Entered wrongly?
            </summary>
            <div className="py-2">
              <CancelBillForm billId={bill.id} stop={bill.paidKobo > 0n} />
            </div>
          </details>
        </>
      ) : null}
    </>
  );
}

export default function Page({ params }: PageProps<"/app/costs/bills/[id]">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader back={{ href: PATH, label: "Supplier bills" }} eyebrow="Costs" title="Bill" />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Bill params={params} />
        </Suspense>
      </div>
    </RouteGate>
  );
}
