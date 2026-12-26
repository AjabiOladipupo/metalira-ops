import type { Metadata } from "next";
import { Suspense } from "react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { rateText, whtDueDate } from "@/lib/contractors";
import { formatDate } from "@/lib/dates";
import { formatNaira, sumKobo, toKobo } from "@/lib/money";
import { loadWhtMonth } from "@/server/payroll/contractors";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../_shell/slots";

export const metadata: Metadata = { title: "Withholding tax to send" };

const PATH = "/app/payroll/contractors";

async function Month({
  searchParams,
}: {
  searchParams: PageProps<"/app/payroll/contractors/tax">["searchParams"];
}) {
  const asked = (await searchParams).month;
  const { supabase, organisationId, today } = await peoplePageContext();
  const month =
    typeof asked === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(asked)
      ? asked
      : today.slice(0, 7);
  const rows = await loadWhtMonth(supabase, organisationId, month);
  const groups = Map.groupBy(rows, (r) => r.authority);
  return (
    <>
      <form className="flex max-w-xs items-end gap-2">
        <label className="flex flex-1 flex-col gap-1 text-sm font-medium">
          Month paid
          <input
            type="month"
            name="month"
            defaultValue={month}
            className="h-11 w-full rounded-lg border border-line bg-background px-3 text-base"
          />
        </label>
        <Button type="submit" variant="outline">
          Show
        </Button>
      </form>
      {rows.length === 0 ? (
        <EmptyState
          message="No withholding tax was taken from contractor payments that month."
          action={
            <Button asChild variant="outline">
              <a href={PATH}>Open contractor payments</a>
            </Button>
          }
          help="contractors"
        />
      ) : (
        <>
          <p className="m-0 text-sm">Due by {formatDate(whtDueDate(month))}.</p>
          {[...groups].map(([authority, list]) => (
            <section key={authority} className="flex flex-col gap-2">
              <h2 className="m-0 text-base font-semibold">
                {formatNaira(sumKobo(list.map((r) => toKobo(r.wht_kobo))))} to {authority}
              </h2>
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                {list.map((r) => (
                  <li key={r.id}>
                    {formatNaira(toKobo(r.wht_kobo))} · {r.payee_name} · {rateText(r.wht_rate_bps)}{" "}
                    of {formatNaira(toKobo(r.gross_kobo))} ·{" "}
                    <a className="underline" href={`${PATH}/certificate/${r.id}`}>
                      certificate
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="m-0 text-sm">
            <a
              className="inline-flex min-h-11 items-center underline"
              href={`${PATH}/tax/export?month=${month}`}
            >
              Download the list (CSV)
            </a>
          </p>
        </>
      )}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/payroll/contractors/tax">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: PATH, label: "Contractor payments" }}
          eyebrow="Payroll"
          title="Withholding tax to send"
          description="Tax taken from contractor payments, by authority. You pay it yourself by the 21st of the next month."
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Month searchParams={searchParams} />
        </Suspense>
      </div>
    </RouteGate>
  );
}
