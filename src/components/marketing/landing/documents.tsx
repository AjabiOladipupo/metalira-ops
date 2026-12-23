import { formatNaira } from "@/lib/money";
import { cn } from "@/lib/utils";

import { DocumentMark } from "./app-frame";
import { COMPANY, PAYSLIP, SITES, sum } from "./sample";

/**
 * The payslip and the invoice as the app prints them (slice LP.4): the Classic PDF style of
 * src/server/pdf, same words and order. Paper stays white in dark mode, as the PDF does.
 */
export const paperLabel = "text-[10px] font-semibold tracking-[0.08em] uppercase text-fg-muted";

export function Paper({
  company = COMPANY,
  address = "12 Marina, Lagos",
  mark = <DocumentMark />,
  describe,
  title,
  sub,
  line,
  children,
}: {
  company?: string;
  address?: string;
  /** The company's logo, as its invoices carry it. */
  mark?: React.ReactNode;
  describe: string;
  title: string;
  sub: string;
  line: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <p className="sr-only">{describe}</p>
      <div inert className="light paper flex flex-col gap-5 overflow-hidden bg-background p-5 text-foreground sm:p-8 lg:h-[510px]">
        <div className="flex items-start justify-between gap-4 border-b border-foreground pb-5">
          <span className="flex min-w-0 items-center gap-3">
            {mark}
            <span className="flex min-w-0 flex-col">
              <span className="text-[15px] font-bold">{company}</span>
              <span className="text-[12px] text-fg-muted">{address}</span>
            </span>
          </span>
          <span className="flex flex-col items-end text-right">
            <span className="text-[24px] leading-tight font-bold tracking-tight">{title}</span>
            <span className="text-[12px] font-semibold whitespace-nowrap">{sub}</span>
            <span className="text-[12px] whitespace-nowrap text-fg-muted">{line}</span>
          </span>
        </div>
        {children}
      </div>
    </>
  );
}

function Lines({
  title,
  rows,
  total,
  minus = false,
}: {
  title: string;
  rows: readonly (readonly [string, bigint])[];
  total: string;
  minus?: boolean;
}) {
  const sign = minus ? "−" : "";
  return (
    <div className="flex flex-col text-[13px]">
      <span className={cn(paperLabel, "mb-1.5")}>{title}</span>
      {rows.map(([name, kobo]) => (
        <span key={name} className="flex justify-between gap-3 border-b border-line py-2">
          {name}
          <span className="whitespace-nowrap tabular-nums">
            {sign}
            {formatNaira(kobo)}
          </span>
        </span>
      ))}
      <span className="-mt-px flex justify-between gap-3 border-t border-foreground py-2 font-semibold">
        {total}
        <span className="whitespace-nowrap tabular-nums">
          {sign}
          {formatNaira(sum(rows.map(([, kobo]) => kobo)))}
        </span>
      </span>
    </div>
  );
}

export const TAKE_HOME =
  sum(PAYSLIP.earned.map(([, k]) => k)) - sum(PAYSLIP.takenOut.map(([, k]) => k));

export function PayslipPaper() {
  const gross = sum(PAYSLIP.earned.map(([, k]) => k));
  return (
    <Paper
      describe={`A payslip: ${PAYSLIP.name}, November 2026, received ${formatNaira(TAKE_HOME)}, with what he earned, the income tax and the pension taken out.`}
      title="Payslip"
      sub="November 2026"
      line="Pay date 25 Nov 2026"
    >
      <div className="flex justify-between gap-4 text-[13px]">
        <span className="flex flex-col">
          <span className={paperLabel}>Employee</span>
          <span className="mt-1 font-semibold">{PAYSLIP.name}</span>
          <span className="text-fg-muted">
            Staff ID {PAYSLIP.staffId} · {PAYSLIP.job}
          </span>
        </span>
      </div>
      <div className="flex flex-col gap-1 rounded-lg bg-surface p-4">
        <span className={paperLabel}>You received · November 2026</span>
        <span className="text-[28px] leading-tight font-bold tracking-tight tabular-nums">
          {formatNaira(TAKE_HOME)}
        </span>
        <span className="text-[12px] text-fg-muted">
          Gross pay {formatNaira(gross)} less {formatNaira(gross - TAKE_HOME)} taken out
        </span>
      </div>
      <div className="grid gap-6 sm:grid-cols-2">
        <Lines title="What you earned" rows={PAYSLIP.earned} total="Gross pay" />
        <Lines title="Taken out" rows={PAYSLIP.takenOut} total="Total taken out" minus />
      </div>
    </Paper>
  );
}

/** Hours on Coastline's October invoice, at one contract rate, adding up to the site's figure. */
export const RATE_KOBO = 230_000n;
const billed = SITES[0]?.billed ?? 0n;
const NIGHT_RATE = 250_000n;
const NIGHT_HOURS = 2_016n;
const DAY_HOURS = (billed - NIGHT_HOURS * NIGHT_RATE) / RATE_KOBO;

export function InvoicePaper() {
  const vat = (billed * 75n) / 1000n;
  const rows = [
    ["Guard · Day shifts", DAY_HOURS, RATE_KOBO],
    ["Guard · Night shifts", NIGHT_HOURS, NIGHT_RATE],
  ] as const;
  return (
    <Paper
      describe={`An invoice to Coastline Foods for October 2026: approved hours at the contract's rates, ${formatNaira(billed)} plus 7.5% VAT, total due ${formatNaira(billed + vat)}, payable into the company's own bank account.`}
      title="Invoice"
      sub="INV-0421 · 5 Nov 2026"
      line="Due 5 Dec 2026"
    >
      <div className="flex justify-between gap-4 text-[13px]">
        <span className="flex flex-col">
          <span className={paperLabel}>Bill to</span>
          <span className="mt-1 font-semibold">Coastline Foods</span>
          <span className="text-fg-muted">4 Wharf Road, Apapa, Lagos</span>
        </span>
        <span className="hidden flex-col sm:flex">
          <span className={paperLabel}>Work</span>
          <span className="mt-1 font-semibold">Apapa Warehouse</span>
          <span className="text-fg-muted">1–31 Oct 2026</span>
        </span>
      </div>
      <div className="flex flex-col text-[13px]">
        <span className={cn(paperLabel, "flex justify-between border-b border-foreground pb-2")}>
          Description <span>Amount</span>
        </span>
        {rows.map(([name, hours, rate]) => (
          <span key={name} className="flex justify-between gap-3 border-b border-line py-2.5">
            <span className="flex flex-col">
              {name}
              <span className="text-[12px] text-fg-muted tabular-nums">
                {hours.toLocaleString("en-NG")} approved h at {formatNaira(rate)} / h
              </span>
            </span>
            <span className="whitespace-nowrap tabular-nums">{formatNaira(hours * rate)}</span>
          </span>
        ))}
      </div>
      <dl className="m-0 flex flex-col gap-2 rounded-lg bg-surface p-4 text-[13px] sm:ml-auto sm:w-[300px]">
        <div className="flex justify-between">
          <dt>Subtotal</dt>
          <dd className="m-0 tabular-nums">{formatNaira(billed)}</dd>
        </div>
        <div className="flex justify-between">
          <dt>VAT 7.5%</dt>
          <dd className="m-0 tabular-nums">{formatNaira(vat)}</dd>
        </div>
        <div className="flex justify-between border-t border-foreground pt-2 text-[15px] font-bold">
          <dt>Total due</dt>
          <dd className="m-0 tabular-nums">{formatNaira(billed + vat)}</dd>
        </div>
      </dl>
    </Paper>
  );
}
