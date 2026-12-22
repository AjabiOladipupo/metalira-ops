import Link from "next/link";

import { BarChart } from "@/components/dashboard/bar-chart";
import { ChartCard } from "@/components/dashboard/chart-card";
import type { DashboardFilter } from "@/components/dashboard/filter-bar";
import { LineChart } from "@/components/dashboard/line-chart";
import { NumberCards } from "@/components/dashboard/number-cards";
import {
  NOT_SHOWN,
  RECEIVED_MONTHS,
  moneyInCards,
  moneyInNotes,
  owedByAge,
  type MoneyInFigures,
} from "@/lib/billing/money-in-dashboard";
import { formatNaira } from "@/lib/money";
import { addMonths, monthLabel, type Month } from "@/lib/revenue/costs";

/**
 * Slice 13.11: the cards and charts Invoices and Money in share, and the filters both have. The
 * figures are worked out once (src/lib/billing/money-in-dashboard.ts); a figure that isn't shown
 * has no point, bar or sum that would give it away.
 */

/** Month and client as links that change only that filter. */
export function moneyInFilters({
  month,
  thisMonth,
  client,
  clients,
  href,
}: {
  month: Month | null;
  thisMonth: Month;
  client: { id: string } | null;
  clients: ReadonlyMap<string, string>;
  href: (change: Record<string, string | null>) => string;
}): DashboardFilter[] {
  const months = Array.from({ length: 25 }, (_, i) => addMonths(thisMonth, -i));
  if (month && !months.includes(month)) months.push(month);
  return [
    {
      id: "month",
      label: "Month",
      value: month ?? "",
      on: month !== null,
      ...(month ? { short: `${monthLabel(month).slice(0, 3)} ${month.slice(0, 4)}` } : {}),
      options: [
        { value: "", label: "All months", href: href({ month: null }) },
        ...months.map((m) => ({
          value: m,
          label: monthLabel(m),
          href: href({ month: m.slice(0, 7) }),
        })),
      ],
    },
    {
      id: "client",
      label: "Client",
      value: client?.id ?? "",
      on: client !== null,
      options: [
        { value: "", label: "All clients", href: href({ client: null }) },
        ...[...clients]
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([id, name]) => ({ value: id, label: name, href: href({ client: id }) })),
      ],
    },
  ];
}

export function MoneyInOverview({
  figures,
  ageingHref,
}: {
  figures: MoneyInFigures;
  /** The Ageing page, when the person may open it. */
  ageingHref?: string;
}) {
  const { month, receivedIn, received, ageing } = figures;
  const ages = owedByAge(figures);
  const notes = moneyInNotes(figures);
  return (
    <>
      <NumberCards label="Money in" cards={moneyInCards(figures)} />
      {notes.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-1 p-0 type-caption text-fg-muted"
          data-testid="money-in-notes"
        >
          {notes.map((n) => (
            <li key={n.id}>{n.text}</li>
          ))}
        </ul>
      ) : null}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <ChartCard
          testId="chart-received"
          title="Received by month"
          subtitle={`${RECEIVED_MONTHS} months to ${monthLabel(receivedIn)}, by bank value date`}
          notShown={
            received.hidden === "role"
              ? `${NOT_SHOWN}: your role doesn't see payments.`
              : received.hidden
                ? `${NOT_SHOWN}: the payments couldn't all be read.`
                : null
          }
          table={{
            head: ["Month", "Received"],
            rows: (received.hidden ? [] : received.months).map((m) => ({
              key: m.month,
              cells: [monthLabel(m.month), formatNaira(m.kobo)],
            })),
          }}
        >
          <LineChart
            label="Received by month"
            points={(received.hidden ? [] : received.months).map((m) => ({
              key: m.month,
              label: monthLabel(m.month),
              short: monthLabel(m.month).slice(0, 3),
              kobo: m.kobo,
            }))}
          />
        </ChartCard>
        <ChartCard
          testId="chart-age"
          title="Owed by age"
          subtitle={`Days past the due date today${
            month ? `, invoices issued in ${monthLabel(month)}` : ""
          }`}
          notShown={ageing.outstanding.count === 0 ? "Nothing is owed to you here." : null}
          table={{
            head: ["Age", "Owed"],
            rows: ages.map((a) => ({ key: a.key, cells: [a.label, formatNaira(a.kobo)] })),
          }}
        >
          <BarChart
            label="Owed by age"
            rows={ages.map((a) => ({ key: a.key, label: a.label, kobo: a.kobo }))}
          />
          {ageingHref ? (
            <p className="m-0 text-sm">
              <Link href={ageingHref} className="font-semibold text-signal">
                Ageing by client
              </Link>
            </p>
          ) : null}
        </ChartCard>
      </div>
    </>
  );
}
