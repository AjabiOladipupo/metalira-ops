import { workerMessages } from "@/lib/messages/worker";
import {
  appNaira,
  lessNaira,
  paidToLine,
  pensionLine,
  rentLine,
  signedNaira,
  type PayslipLineView,
  type PayslipView,
} from "@/lib/payroll/payslip-view";
import { cn } from "@/lib/utils";

const copy = workerMessages.payslips;

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div
      className={cn(
        "flex justify-between gap-3 py-2.5 text-[15px]",
        strong ? "font-semibold" : "border-b border-line",
      )}
    >
      <span className="min-w-0 break-words">{label}</span>
      <span className="whitespace-nowrap tabular-nums">{value}</span>
    </div>
  );
}

function Lines({ lines, less }: { lines: readonly PayslipLineView[]; less?: boolean }) {
  return lines.map((l, i) => (
    <Line
      key={`${l.code}-${i}`}
      label={l.label}
      value={less ? lessNaira(l.amountKobo) : signedNaira(l.amountKobo)}
    />
  ));
}

/**
 * One released payslip (slice 5.5, WkPayslip board): You received, What you earned, Taken out,
 * Your employer also paid, This year so far and the rent line. Shared by the worker app's
 * /m/payslips and, from slice MC.2, a linked manager's My pay.
 */
export function PayslipDetail({ view }: { view: PayslipView }) {
  const pension = pensionLine(view);
  const rent = rentLine(view);
  const ytd = view.yearToDate;
  return (
    <div className="flex flex-col gap-4" data-testid="payslip" data-payslip-id={view.payslipId}>
      <section
        aria-label="Net pay"
        className="flex flex-col gap-1.5 rounded-xl bg-foreground p-5 text-background"
      >
        <span className="type-label opacity-70">{copy.youReceived(view.month)}</span>
        <span
          className="font-display text-[44px] leading-[1.05] font-bold tabular-nums"
          data-testid="payslip-net"
        >
          {appNaira(view.netKobo)}
        </span>
        <span className="text-sm opacity-80" data-testid="payslip-paid-to">
          {paidToLine(view)}
        </span>
      </section>

      <section aria-labelledby="earn">
        <h2 id="earn" className="m-0 mb-1 type-label text-fg-muted">
          {copy.earned}
        </h2>
        <Lines lines={view.earned} />
        <Line label={copy.grossPay} value={appNaira(view.grossKobo)} strong />
      </section>

      <section aria-labelledby="ded">
        <h2 id="ded" className="m-0 mb-1 type-label text-fg-muted">
          {copy.takenOut}
        </h2>
        <Lines lines={view.takenOut} less />
        <Line label={copy.totalTakenOut} value={lessNaira(view.totalTakenOutKobo)} strong />
        {view.carriedForwardKobo > 0n ? (
          <p className="m-0 text-[13px] text-fg-muted">
            {copy.carried(appNaira(view.carriedForwardKobo))}
          </p>
        ) : null}
      </section>

      {view.repaid.length > 0 ? (
        <section aria-labelledby="repaid">
          <h2 id="repaid" className="m-0 mb-1 type-label text-fg-muted">
            Expenses repaid
          </h2>
          <Lines lines={view.repaid} />
          <p className="m-0 text-[13px] text-fg-muted">
            Added to your net pay. Not part of gross pay.
          </p>
        </section>
      ) : null}

      {view.employer.length > 0 ? (
        <section
          aria-labelledby="emp"
          className="flex flex-col gap-1.5 rounded-xl bg-surface px-4 py-3.5"
        >
          <h2 id="emp" className="m-0 type-label text-fg-muted">
            {copy.employer}
          </h2>
          {view.employer.map((l, i) => (
            <span key={`${l.code}-${i}`} className="flex justify-between gap-3 text-[15px]">
              <span>{l.label}</span>
              <span className="tabular-nums">{appNaira(l.amountKobo)}</span>
            </span>
          ))}
          {pension ? <span className="text-[13px] text-fg-muted">{pension}</span> : null}
        </section>
      ) : null}

      <section aria-labelledby="ytd">
        <h2 id="ytd" className="m-0 mb-1 type-label text-fg-muted">
          {copy.yearToDate}
        </h2>
        <Line label={copy.grossPay} value={appNaira(ytd.grossKobo)} />
        <Line label={copy.incomeTax} value={appNaira(ytd.payeKobo)} />
        <Line label={copy.yourPension} value={appNaira(ytd.pensionEmployeeKobo)} />
        {ytd.nhfKobo > 0n ? <Line label={copy.nhf} value={appNaira(ytd.nhfKobo)} /> : null}
        <Line label={copy.netPay} value={appNaira(ytd.netKobo)} strong />
      </section>

      {rent ? (
        <p className="m-0 text-[13px] text-fg-muted" data-testid="payslip-rent">
          {rent}
        </p>
      ) : null}
      {view.ruleSetName ? (
        <p className="m-0 text-[13px] text-fg-muted">{copy.ruleSet(view.ruleSetName)}</p>
      ) : null}
    </div>
  );
}
