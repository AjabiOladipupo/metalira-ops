import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import {
  BILL_CATEGORY_LABELS,
  BILL_STATUS_LABELS,
  FOREIGN_GOODS_NOTE,
  NO_VAT_FOREIGN_HINT,
  SELF_ACCOUNT_DUE,
  vatCanBeClaimed,
  type BillCategory,
} from "@/lib/suppliers/bills";
import { loadBills } from "@/server/revenue/bills";

import { RouteGate } from "../../../_shell/slots";
import { billsContext } from "../context";
import { BillFileButton, BillVatForm, CancelBillForm } from "../forms";
import { repeatsOf } from "../list";

export const metadata: Metadata = { title: "Supplier bill" };

const PATH = "/app/costs/bills";

async function Bill({ params }: { params: PageProps<"/app/costs/bills/[id]">["params"] }) {
  const { id } = await params;
  const { supabase, organisationId } = await billsContext();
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
  // Under the person's own access: everyone who keeps bills reads every request.
  const request = bill.purchaseRequestId
    ? await supabase
        .from("purchase_request_versions")
        .select("title")
        .eq("organisation_id", organisationId)
        .eq("request_id", bill.purchaseRequestId)
        .order("version", { ascending: false })
        .limit(1)
        .maybeSingle()
    : null;
  if (request?.error) throw new Error(`Could not read the request (${request.error.code})`);
  const tax =
    bill.taxBasis === "exempt"
      ? "No tax on this kind of bill"
      : bill.taxBasis === "none"
        ? "No tax"
        : `${formatNaira(bill.whtKobo)}${bill.whtRateBps === null ? " (typed)" : ` (${bill.whtRateBps / 100}%)`}`;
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
            </Link>
          ))}
        </div>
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
      {bill.status === "waiting" ? (
        <>
          {mayClaim ? <BillVatForm billId={bill.id} claimable={bill.vatClaimable} /> : null}
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
              Entered wrongly?
            </summary>
            <div className="py-2">
              <CancelBillForm billId={bill.id} />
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
