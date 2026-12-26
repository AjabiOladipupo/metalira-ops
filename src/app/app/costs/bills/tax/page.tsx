import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { hasAnyPack } from "@/lib/access";
import { whtDueDate } from "@/lib/contractors";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira, toKobo } from "@/lib/money";
import {
  BILL_PAYERS,
  LATE_BOUNCE_NOTE,
  lateBounces,
  loadBillPayments,
  paidInMonth,
  taxToSend,
} from "@/server/revenue/bill-payments";

import { RouteGate } from "../../../_shell/slots";
import { billsContext } from "../context";

export const metadata: Metadata = { title: "Supplier tax and VAT" };

async function Tax({
  searchParams,
}: {
  searchParams: PageProps<"/app/costs/bills/tax">["searchParams"];
}) {
  const { month: asked } = await searchParams;
  const { supabase, organisationId, access } = await billsContext();
  if (!hasAnyPack(access, BILL_PAYERS)) notFound();
  const month =
    typeof asked === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(asked)
      ? asked
      : lagosToday().slice(0, 7);
  const all = await loadBillPayments(supabase, organisationId);
  const rows = paidInMonth(all, month);
  const late = lateBounces(all, month);
  const lateTax = taxToSend(late).reduce((sum, l) => sum + l.kobo, 0n);
  const lateVat = late.reduce((sum, p) => sum + BigInt(p.vat_kobo), 0n);
  const lines = taxToSend(rows);
  const groups = Map.groupBy(lines, (l) => `${l.tax}, ${l.authority}`);
  const vat = rows.reduce((sum, p) => sum + BigInt(p.vat_kobo), 0n);

  return (
    <>
      <form method="get" className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Month paid
          <input
            type="month"
            name="month"
            defaultValue={month}
            className="h-11 rounded-lg border border-line bg-background px-3 text-base"
          />
        </label>
        <button
          type="submit"
          className="h-11 cursor-pointer rounded-lg border border-line px-4 text-sm font-medium"
        >
          Show
        </button>
      </form>
      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-base font-semibold">To send by {formatDate(whtDueDate(month))}</h2>
        {groups.size === 0 ? (
          <p className="m-0 text-sm">Nothing to send for this month.</p>
        ) : (
          [...groups].map(([name, list]) => (
            <p key={name} className="m-0 text-sm">
              {name}:{" "}
              <span className="font-semibold tabular-nums">
                {formatNaira(toKobo(list.reduce((sum, l) => sum + l.kobo, 0n)))}
              </span>
            </p>
          ))
        )}
        {lateTax > 0n ? (
          <p className="m-0 max-w-md text-sm font-semibold">
            {formatNaira(toKobo(lateTax))}: {LATE_BOUNCE_NOTE}
          </p>
        ) : null}
        <a
          href={`/app/costs/bills/tax/export?month=${month}`}
          className="flex min-h-11 w-fit items-center text-sm underline"
        >
          Download the list
        </a>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-base font-semibold">
          VAT on supplier bills: {formatNaira(toKobo(vat))}
        </h2>
        <p className="m-0 max-w-md text-sm">
          Each line says whether the VAT can be claimed. Metalira takes nothing off the VAT you
          charge; your accountant does.
        </p>
        {lateVat > 0n ? (
          <p className="m-0 max-w-md text-sm font-semibold">
            VAT {formatNaira(toKobo(lateVat))}: {LATE_BOUNCE_NOTE}
          </p>
        ) : null}
        <a
          href={`/app/costs/bills/tax/vat?month=${month}`}
          className="flex min-h-11 w-fit items-center text-sm underline"
        >
          Download VAT paid
        </a>
      </section>
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/costs/bills/tax">) {
  return (
    <RouteGate href="/app/costs/bills/tax">
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/costs/bills", label: "Supplier bills" }}
          eyebrow="Costs"
          title="Tax to send and VAT paid"
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Tax searchParams={searchParams} />
        </Suspense>
      </div>
    </RouteGate>
  );
}
