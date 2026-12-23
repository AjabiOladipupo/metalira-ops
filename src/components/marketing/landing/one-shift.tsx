import { formatNaira } from "@/lib/money";

import { RATE_KOBO, TAKE_HOME } from "./documents";
import { PAYSLIP } from "./sample";

/**
 * "From the rota to payday" as one line (slice LP.4): one person's one shift, stop by stop, each
 * with the figure the app holds at that point. Replaces the LP.1 strip of five cards.
 */
const STOPS = [
  {
    title: "Rota",
    figure: "07:00–19:00",
    body: "Main gate, Apapa Warehouse. His phone shows it once the week is published.",
  },
  {
    title: "Clock-in",
    figure: "06:52",
    body: "On his own phone, at the gate, with a selfie. It works with no network too.",
  },
  {
    title: "Timesheet",
    figure: "12 h",
    body: "The day fills itself in from the clock-ins. His line manager approves it.",
  },
  {
    title: "Payroll",
    figure: formatNaira(TAKE_HOME, { whole: true }),
    body: "His month after PAYE and pension. You upload the bank file to your own bank.",
  },
  {
    title: "Invoice",
    figure: formatNaira(12n * RATE_KOBO, { whole: true }),
    body: "If you bill clients, the same 12 hours go out at the contract's rate.",
  },
] as const;

export function OneShift() {
  return (
    <div>
      <p className="m-0 mb-8 text-[15px] text-fg-muted lg:mb-12">
        <b className="font-semibold text-foreground">{PAYSLIP.name}</b>, one Monday shift
      </p>
      <ol className="shift-line m-0 grid list-none gap-0 p-0 lg:grid-cols-5">
        {STOPS.map((stop) => (
          <li key={stop.title} className="relative pb-9 pl-9 last:pb-0 lg:pt-10 lg:pr-6 lg:pb-0 lg:pl-0">
            <h3 className="m-0 text-[15px] font-semibold">{stop.title}</h3>
            <p className="m-0 mt-1.5 font-display text-[28px] leading-tight font-medium tracking-[-0.02em] whitespace-nowrap tabular-nums lg:text-[24px] xl:text-[30px]">
              {stop.figure}
            </p>
            <p className="m-0 mt-2 max-w-[300px] text-[15px] leading-normal text-fg-muted">
              {stop.body}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}
