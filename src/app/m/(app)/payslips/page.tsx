import type { Metadata } from "next";
import { Suspense } from "react";

import { Illustration } from "@/components/illustration";
import { formatDate } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { workerMessages } from "@/lib/messages/worker";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyPayslips } from "@/server/payroll/payslip-reads";

import { WorkerTopBar } from "../../_components/worker-top-bar";
import { WorkerLiraEntry } from "../../_components/lira/worker-lira-entry";
import { PayEstimateCard, PayEstimateSkeleton } from "./pay-estimate-card";
import { PayslipDetail } from "./payslip-detail";
import { AskHrButton, DownloadPdfButton, MonthSwitcher } from "./payslip-controls";

export const metadata: Metadata = { title: "Payslips" };

const copy = workerMessages.payslips;

/** Slice PE.1: "Pay so far this cycle", above the payslips, streamed on its own. */
function Estimate({ organisationId }: { organisationId: string }) {
  return (
    <Suspense fallback={<PayEstimateSkeleton />}>
      <PayEstimateCard organisationId={organisationId} />
    </Suspense>
  );
}

function TopBar({ children }: { children?: React.ReactNode }) {
  return (
    <div className="px-4 pt-3 pb-1">
      <WorkerTopBar back={{ href: "/m", label: workerMessages.back.home }} inbox>
        <h1 className="m-0 font-display text-xl font-bold">{copy.title}</h1>
        <span className="flex-1" />
        {children}
      </WorkerTopBar>
    </div>
  );
}

async function Payslips({
  searchParams,
}: {
  searchParams: PageProps<"/m/payslips">["searchParams"];
}) {
  const [session, query] = await Promise.all([requireWorkerPageSession(), searchParams]);
  const payslips = await loadMyPayslips(await createServerSupabase(), session.organisationId);
  if (payslips.length === 0) {
    return (
      <>
        <TopBar />
        <div className="flex flex-col gap-4 px-4 pt-2 pb-4">
          <Estimate organisationId={session.organisationId} />
          <section
            data-testid="payslips-empty"
            className="flex items-center gap-3 rounded-xl border border-dashed border-line px-4 py-3"
          >
            <p className="m-0 min-w-0 flex-1 text-[15px] text-fg-muted">{copy.empty}</p>
            <Illustration name="payslip-empty" size="worker" decorative />
          </section>
        </div>
      </>
    );
  }
  const wanted = typeof query.p === "string" ? query.p : undefined;
  const view = payslips.find((p) => p.payslipId === wanted) ?? payslips[0]!;
  return (
    <>
      <TopBar>
        {payslips.length > 1 ? (
          <MonthSwitcher
            current={view.payslipId}
            options={payslips.map((p) => ({
              id: p.payslipId,
              // An off-cycle payslip (slice 5.7b) shares its month with the regular one: the pay
              // date tells them apart.
              month:
                payslips.filter((q) => q.month === p.month).length > 1
                  ? `${p.month}, ${formatDate(p.payDate)}`
                  : p.month,
            }))}
          />
        ) : null}
      </TopBar>
      <div className="flex flex-1 flex-col gap-4 px-4 pt-2 pb-4">
        <Estimate organisationId={session.organisationId} />
        <PayslipDetail view={view} />
      </div>
      <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] border-t border-line bg-background px-4 pt-3 pb-4">
        <div className="grid grid-cols-2 gap-2.5">
          <DownloadPdfButton payslipId={view.payslipId} ready={view.hasDocument} />
          <AskHrButton payslipId={view.payslipId} month={view.month} />
        </div>
      </div>
    </>
  );
}

/**
 * The worker's payslips (slice 5.5), per the WkPayslip board: You received with the bank (masked)
 * and pay date, What you earned, Taken out, Your employer also paid, This year so far, the rent
 * line, Download PDF and Ask HR, with a month switcher. Released payslips only (my_payslips).
 */
export default function PayslipsPage({ searchParams }: PageProps<"/m/payslips">) {
  return (
    <main className="flex flex-1 flex-col">
      <Suspense fallback={<span aria-hidden className="m-4 block h-64 rounded-xl bg-surface" />}>
        <Payslips searchParams={searchParams} />
      </Suspense>
      <div className="px-4 pt-2 empty:hidden">
        <Suspense fallback={null}>
          <WorkerLiraEntry topic="pay" />
        </Suspense>
      </div>
    </main>
  );
}
