import { formatDate } from "@/lib/dates";
import type { RotaOffice } from "@/lib/payroll/office-pay";

/** The company's own premises whose rota decides working days in this run (slice 12.7). */
export function RotaOfficesPanel({ offices }: { offices: readonly RotaOffice[] }) {
  if (offices.length === 0) return null;
  return (
    <section
      aria-labelledby="rota-offices"
      data-testid="rota-offices"
      className="flex flex-col gap-2 rounded-xl border border-line p-4"
    >
      <h2 id="rota-offices" className="m-0 text-[15px] font-semibold">
        Working days follow the rota
      </h2>
      <p className="m-0 text-sm text-fg-muted">
        At these places a day with a shift is a working day and a day without one is an off day.
      </p>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
        {offices.map((o) => (
          <li key={`${o.siteId} ${o.since}`} className="break-words">
            <span className="font-medium">{o.name}</span>{" "}
            <span className="text-fg-muted">
              since {formatDate(o.since)}
              {o.until ? `, until ${formatDate(o.until)}` : ""}
              {o.byName ? `, set by ${o.byName}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
