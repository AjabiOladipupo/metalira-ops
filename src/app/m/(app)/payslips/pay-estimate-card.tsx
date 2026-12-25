import { formatDate } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import type { PayEstimate } from "@/lib/payroll/pay-estimate";
import { appNaira, lessNaira, signedNaira, workerLineLabel } from "@/lib/payroll/payslip-view";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadExpensesWaiting } from "@/server/people/expenses";
import { formatMinutes } from "@/lib/timesheets/minutes";
import { cn } from "@/lib/utils";
import { lagosTime } from "@/lib/worker-invites";
import { loadMyPayEstimate, PayEstimateLimitError } from "@/server/payroll/pay-estimate";

import { EstimateFreshness } from "./estimate-freshness";

const copy = workerMessages.payEstimate;

function Frame({
  children,
  testId = "pay-estimate",
}: {
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section
      aria-labelledby={`${testId}-title`}
      className="flex flex-col gap-3 rounded-xl border border-line px-4 py-3.5"
      data-testid={testId}
    >
      <h2 id={`${testId}-title`} className="m-0 type-label text-fg-muted">
        {copy.title}
      </h2>
      {children}
    </section>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div
      className={cn(
        "flex justify-between gap-3 py-2 text-[15px]",
        strong ? "font-semibold" : "border-b border-line",
      )}
    >
      <span className="min-w-0 break-words">{label}</span>
      <span className="whitespace-nowrap tabular-nums">{value}</span>
    </div>
  );
}

function Plain({ text, testId }: { text: string; testId: string }) {
  return (
    <p className="m-0 text-[15px] text-fg-muted" data-testid={testId}>
      {text}
    </p>
  );
}

/** The loading state: the card's frame and a quiet block, so nothing shifts. */
export function PayEstimateSkeleton() {
  return (
    <Frame testId="pay-estimate-loading">
      <span aria-hidden className="block h-24 rounded-lg bg-surface" />
    </Frame>
  );
}

function Estimate({
  estimate,
  time,
}: {
  estimate: Extract<PayEstimate, { kind: "estimate" }>;
  time: string;
}) {
  const p = estimate.period;
  const takenOut = [
    { label: copy.incomeTax, kobo: estimate.payeKobo },
    { label: copy.pension, kobo: estimate.pensionKobo },
    { label: copy.nhf, kobo: estimate.nhfKobo },
    { label: copy.other, kobo: estimate.otherDeductionsKobo },
  ].filter((l) => l.kobo > 0n);
  const overtime = estimate.overtimeMinutes > 0 ? formatMinutes(estimate.overtimeMinutes) : null;
  return (
    <>
      <p className="m-0 text-[13px] text-fg-muted" data-testid="pay-estimate-period">
        {copy.period(formatDate(p.start), formatDate(p.end), formatDate(p.payDate))}
      </p>
      <div className="flex flex-col gap-0.5">
        <span className="text-[13px] text-fg-muted">{copy.takeHome}</span>
        <span
          className="font-display text-[31px] leading-[1.1] font-bold tabular-nums"
          data-testid="pay-estimate-net"
        >
          {appNaira(estimate.netKobo)}
        </span>
        <span className="text-[13px] font-medium" data-testid="pay-estimate-label">
          {copy.label}
        </span>
      </div>

      <div>
        <h3 className="m-0 mb-0.5 type-label text-fg-muted">{copy.earned}</h3>
        {estimate.earned.map((l, i) => (
          <Row
            key={`${l.code}-${i}`}
            label={workerLineLabel(l.code, l.label)}
            value={signedNaira(l.amountKobo)}
          />
        ))}
        <Row label={copy.grossPay} value={appNaira(estimate.grossKobo)} strong />
      </div>
      {takenOut.length > 0 ? (
        <div data-testid="pay-estimate-taken-out">
          {takenOut.map((l) => (
            <Row key={l.label} label={l.label} value={lessNaira(l.kobo)} />
          ))}
          <Row label={copy.takeHome} value={appNaira(estimate.netKobo)} strong />
        </div>
      ) : null}

      <p className="m-0 text-[13px] text-fg-muted" data-testid="pay-estimate-counted">
        {copy.counted(estimate.approvedDays, overtime)}
        {estimate.payType === "monthly" ? ` ${copy.monthly}` : null}
      </p>
      <p
        className="m-0 rounded-lg bg-surface px-3 py-2.5 text-[14px]"
        data-testid="pay-estimate-pending"
      >
        {estimate.pending.days === 0
          ? copy.pendingNone
          : estimate.pending.grossKobo === 0n
            ? copy.pendingNothing(estimate.pending.days)
            : copy.pending(
                estimate.pending.days,
                appNaira(estimate.pending.grossKobo),
                appNaira(estimate.pending.netKobo),
              )}
      </p>
      {estimate.pending.arrearsDays > 0 ? (
        <p className="m-0 text-[13px] text-fg-muted" data-testid="pay-estimate-pending-arrears">
          {copy.pendingArrears(estimate.pending.arrearsDays)}
        </p>
      ) : null}
      <p className="m-0 text-[13px] text-fg-muted">{copy.notIncluded}</p>
      <EstimateFreshness time={time} />
    </>
  );
}

/**
 * "Pay so far this cycle" on the Pay page (slice PE.1, owner 4 Dec 2026): the payroll engine's
 * estimate for the signed-in worker's cycle (the one before until its payslip is released or its
 * pay day has passed), from approved days and overtime only, with
 * the days still waiting shown apart. The worker's own client and records only.
 */
export async function PayEstimateCard({ organisationId }: { organisationId: string }) {
  let estimate: PayEstimate;
  try {
    estimate = await loadMyPayEstimate(await createServerSupabase(), organisationId);
  } catch (error) {
    if (error instanceof PayEstimateLimitError) {
      return (
        <Frame>
          <Plain text={copy.tooMany} testId="pay-estimate-limit" />
        </Frame>
      );
    }
    // The page keeps working without the card's figures (the error carries no pay).
    return (
      <Frame>
        <Plain text={copy.failed} testId="pay-estimate-failed" />
      </Frame>
    );
  }
  const time = lagosTime(new Date().toISOString());
  switch (estimate.kind) {
    case "estimate": {
      // Slice 3.2: shown apart, never inside the estimate: it isn't pay.
      const expenses = await loadExpensesWaiting(await createServerSupabase(), organisationId);
      return (
        <Frame>
          <Estimate estimate={estimate} time={time} />
          {expenses > 0n ? (
            <p
              className="m-0 rounded-lg bg-surface px-3 py-2.5 text-[14px]"
              data-testid="pay-estimate-expenses"
            >
              Approved expenses still to be repaid: {appNaira(expenses)}. They are added to your
              next pay and are not in the figures above.
            </p>
          ) : null}
        </Frame>
      );
    }
    case "released":
      return (
        <Frame>
          <Plain text={copy.paidReleased} testId="pay-estimate-paid" />
        </Frame>
      );
    case "preparing":
      return (
        <Frame>
          <Plain text={copy.preparing} testId="pay-estimate-preparing" />
        </Frame>
      );
    case "not_paid_here":
      return (
        <Frame>
          <Plain text={copy.notPaidHere} testId="pay-estimate-not-paid-here" />
        </Frame>
      );
    case "weekly":
      return (
        <Frame>
          <Plain text={copy.weekly} testId="pay-estimate-weekly" />
        </Frame>
      );
    case "no_pay_rate":
      return (
        <Frame>
          <Plain text={copy.noPayRate} testId="pay-estimate-no-rate" />
        </Frame>
      );
    case "not_available":
      return (
        <Frame>
          <Plain text={copy.notAvailable} testId="pay-estimate-unavailable" />
        </Frame>
      );
  }
}
