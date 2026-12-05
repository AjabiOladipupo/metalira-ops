import type { Metadata } from "next";
import { Suspense } from "react";

import { PayEstimateCard, PayEstimateSkeleton } from "@/app/m/(app)/payslips/pay-estimate-card";
import { DownloadPdfButton, MonthSwitcher } from "@/app/m/(app)/payslips/payslip-controls";
import { PayslipDetail } from "@/app/m/(app)/payslips/payslip-detail";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import { MY_PAY_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyPayslips } from "@/server/payroll/payslip-reads";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";

export const metadata: Metadata = { title: "My pay" };

const PATH = MY_PAY_NAV_ITEM.href;
const copy = workerMessages.payslips;

function Card({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <section
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-line p-4 sm:p-5"
      data-testid={testId}
    >
      {children}
    </section>
  );
}

/**
 * My pay (slice MC.2, owner 5 Dec 2026: "a Pay page under Me for linked managers"): the linked
 * record's own released payslips, as the worker app shows them (month switcher, Download PDF),
 * and "Pay so far this cycle" (slice PE.1's estimate, "Estimate. Your payslip is final."). Read
 * with the manager's own client: my_payslips and my_pay_estimate_inputs find the record from the
 * session, never from input, so nobody else's pay can show here, whatever the manager's role reads
 * on the payroll screens. No area: a custom role that hides Payroll still sees its own pay.
 */
async function MyPayPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/my-pay">["searchParams"];
}) {
  const [session, query] = await Promise.all([getPageSession(), searchParams]);
  const active = session?.active;
  if (!active) return null;
  const header = (
    <PageHeader title={MY_PAY_NAV_ITEM.label} description={MY_PAY_NAV_ITEM.description} />
  );
  if (!active.linkedWorkerId) {
    return (
      <>
        {header}
        <NotLinked organisationName={active.organisationName} owner={isOwner(active.access)} />
      </>
    );
  }
  const payslips = await loadMyPayslips(await createServerSupabase(), active.organisationId);
  const wanted = typeof query.p === "string" ? query.p : undefined;
  const view = payslips.find((p) => p.payslipId === wanted) ?? payslips[0];
  return (
    <>
      {header}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <Suspense fallback={<PayEstimateSkeleton />}>
          <PayEstimateCard organisationId={active.organisationId} />
        </Suspense>
        {view ? (
          <Card testId="my-payslip">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="m-0 type-h3">{copy.title}</h2>
              {payslips.length > 1 ? (
                <MonthSwitcher
                  basePath={PATH}
                  current={view.payslipId}
                  options={payslips.map((p) => ({
                    id: p.payslipId,
                    // An off-cycle payslip shares its month with the regular one: the pay date
                    // tells them apart.
                    month:
                      payslips.filter((q) => q.month === p.month).length > 1
                        ? `${p.month}, ${formatDate(p.payDate)}`
                        : p.month,
                  }))}
                />
              ) : null}
            </div>
            <PayslipDetail view={view} />
            <div className="sm:max-w-xs">
              <DownloadPdfButton
                payslipId={view.payslipId}
                ready={view.hasDocument}
                variant="manager"
              />
            </div>
          </Card>
        ) : (
          <Card testId="my-payslips-empty">
            <p className="m-0 text-[15px] text-fg-muted">{copy.empty}</p>
          </Card>
        )}
      </div>
      <p className="m-0 text-[13px] text-fg-muted">
        Questions about a payslip go to HR, as for anyone in the company.
      </p>
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/my-pay">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyPayPage searchParams={searchParams} />
      </div>
    </RouteGate>
  );
}
