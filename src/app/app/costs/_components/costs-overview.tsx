import Link from "next/link";

import { BarChart } from "@/components/dashboard/bar-chart";
import { ChartCard } from "@/components/dashboard/chart-card";
import { LineChart } from "@/components/dashboard/line-chart";
import { NumberCards, type NumberCard } from "@/components/dashboard/number-cards";
import { pickBars } from "@/lib/charts";
import { formatNaira, sumKobo, type Kobo } from "@/lib/money";
import {
  monthLabel,
  totalsBy,
  type CostLine,
  type CostTagKind,
  type Month,
} from "@/lib/revenue/costs";
import type { CostCards, WaitingFigure, notAtASite } from "@/lib/revenue/cost-dashboard";
import type { Say } from "@/lib/words";

import { NOT_SHOWN } from "../../revenue/_components/figures";
import { MarginNotes } from "../../revenue/_components/overview";

const money = formatNaira;

function rebillCard(waiting: WaitingFigure): NumberCard[] {
  const card = (value: string, note: string) => [
    { id: "to-rebill", label: "To rebill", value, note },
  ];
  switch (waiting.state) {
    case "off":
      return [];
    case "hidden":
      return card(NOT_SHOWN, "Your role doesn't see what waits to be billed");
    case "failed":
      return card(NOT_SHOWN, "It couldn't be read. Reload the page to try again");
    case "future":
      return card("None yet", "The month hasn't started");
    case "read":
      return card(
        money(waiting.total),
        "Not yet on an invoice, before markup and VAT. Whole costs dated in the month, so not a part of costs logged",
      );
  }
}

/** The cards, what they leave out, and the two charts: one set of month lines behind them all. */
export function CostsOverview({
  month,
  months,
  trend,
  lines,
  cards,
  site,
  left,
  waiting,
  unbilledHref,
  categoryName,
  categoryHref,
  say,
}: {
  month: Month;
  months: readonly Month[];
  /** The filtered lines of every month in `months`. */
  trend: readonly CostLine[];
  /** The filtered lines of `month`. */
  lines: readonly CostLine[];
  cards: CostCards;
  site: { name: string; office: boolean } | null;
  left: ReturnType<typeof notAtASite>;
  waiting: WaitingFigure;
  unbilledHref: string | null;
  categoryName: (id: string) => string;
  categoryHref: (id: string) => string;
  say: Say;
}) {
  const unknown = say("Some costs are at {a site} your role can't see, which may be {an office}");
  const numberCards: NumberCard[] = [
    {
      id: "logged",
      label: "Costs logged",
      value: money(cards.total),
      note: "This month's part of every cost. Direct and overheads add up to it",
    },
    {
      id: "direct",
      label: "Direct costs",
      value: cards.direct === null ? NOT_SHOWN : money(cards.direct),
      note:
        cards.direct === null
          ? unknown
          : site?.office
            ? say("{An office}'s costs are overheads")
            : waiting.state === "off"
              ? say("For {a site} or a person")
              : say("For {a site}, contract, client or person"),
    },
    {
      id: "overheads",
      label: "Overheads",
      // A client's site has no overheads of its own, so ₦0 would read as if there were none.
      value:
        cards.overheads === null
          ? NOT_SHOWN
          : site && !site.office
            ? say("Not by {site}")
            : money(cards.overheads),
      note:
        cards.overheads === null
          ? unknown
          : site && !site.office
            ? say("Overheads aren't tied to {a site}, so none are counted here")
            : say("Includes costs at your own {offices}"),
    },
    ...rebillCard(waiting),
  ];
  const notes = [
    left
      ? {
          id: "not-included",
          text: `${say("Not included, because it isn't tied to {a site}")}: ${money(left.total)}${
            left.overheads !== 0n ? `, of which ${money(left.overheads)} is overheads` : ""
          }.`,
        }
      : null,
    waiting.state === "read" && waiting.notAtASite !== 0n
      ? {
          id: "rebill-not-included",
          text: `${say("To rebill leaves out costs for a client or contract, because they aren't tied to {a site}")}: ${money(waiting.notAtASite)}.`,
        }
      : null,
    waiting.state === "read" && waiting.storesHidden
      ? {
          id: "rebill-stores-hidden",
          text: "Some materials may be missing from To rebill: your role doesn't see Stores.",
        }
      : null,
    waiting.state === "read" && waiting.materials > 0n
      ? {
          id: "rebill-materials",
          text: `To rebill includes ${money(waiting.materials)} of materials from your stores. Costs logged has no materials: Money overview counts them.`,
        }
      : null,
    waiting.state === "read" && waiting.materialsLeftOut > 0n
      ? {
          id: "rebill-materials-out",
          text: `${money(waiting.materialsLeftOut)} of materials from your stores also waits to be rebilled. Materials have no category, so this filter leaves them out.`,
        }
      : null,
  ].filter((n) => n !== null);

  const byMonth = months.map((m) => ({
    month: m,
    kobo: sumKobo(trend.filter((l) => l.month === m).map((l) => l.amountKobo)),
  }));
  const byCategory = totalsBy(lines, (l) => l.categoryId)
    .map((t) => ({ key: t.key, label: categoryName(t.key), kobo: t.amountKobo }))
    .sort((a, b) =>
      a.kobo === b.kobo ? a.label.localeCompare(b.label) : a.kobo > b.kobo ? -1 : 1,
    );
  const { bars, left: more } = pickBars(
    byCategory.map((c) => ({ ...c, href: categoryHref(c.key) })),
  );
  const nothing = (from: readonly CostLine[], when: string) =>
    from.length === 0 ? `No costs in ${when}.` : null;

  return (
    <>
      <NumberCards cards={numberCards} label={`Costs in ${monthLabel(month)}`} />
      {notes.length > 0 ? (
        <MarginNotes>
          {notes.map((n) => (
            <li key={n.id} data-testid={`note-${n.id}`}>
              {n.text}
            </li>
          ))}
        </MarginNotes>
      ) : null}
      {unbilledHref && waiting.state === "read" && waiting.total > 0n ? (
        <p className="m-0 text-sm">
          <Link href={unbilledHref}>See what waits in Ready to bill</Link>
        </p>
      ) : null}
      <div className="grid min-w-0 gap-3 lg:grid-cols-2">
        <ChartCard
          testId="chart-by-month"
          title="Costs logged by month"
          subtitle={`${months.length} months to ${monthLabel(month)}`}
          notShown={nothing(trend, `the ${months.length} months to ${monthLabel(month)}`)}
          table={{
            head: ["Month", "Costs logged"],
            rows: byMonth.map((r) => ({
              key: r.month,
              cells: [monthLabel(r.month), money(r.kobo)],
            })),
          }}
        >
          <LineChart
            label="Costs logged by month"
            points={byMonth.map((r) => ({
              key: r.month,
              label: monthLabel(r.month),
              short: monthLabel(r.month).slice(0, 3),
              kobo: r.kobo,
            }))}
          />
        </ChartCard>
        <ChartCard
          testId="chart-by-category"
          title="Costs logged by category"
          subtitle={monthLabel(month)}
          notShown={nothing(lines, monthLabel(month))}
          table={{
            head: ["Category", "Costs logged"],
            rows: byCategory.map((c) => ({ key: c.key, cells: [c.label, money(c.kobo)] })),
          }}
        >
          <BarChart label="Costs logged by category" rows={bars} />
          {more > 0 ? (
            <p className="m-0 type-caption text-fg-muted">{more} more in the table below.</p>
          ) : null}
        </ChartCard>
      </div>
    </>
  );
}

/** Slice 7.1's totals as they were, closed until asked for. */
export function CostsBreakdown({
  lines,
  categoryName,
  tagLabel,
  billing,
  overheadHref,
  say,
}: {
  lines: readonly CostLine[];
  categoryName: (id: string) => string;
  tagLabel: (kind: CostTagKind, id: string | null) => string;
  billing: boolean;
  overheadHref: string | null;
  say: Say;
}) {
  if (lines.length === 0) return null;
  const rows = (totals: { key: string; amountKobo: Kobo }[], label: (key: string) => string) =>
    totals
      .map((t) => ({ key: t.key, label: label(t.key), amount: money(t.amountKobo) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  const rebillable = sumKobo(lines.filter((l) => l.rebillable).map((l) => l.amountKobo));
  return (
    <details
      data-testid="full-breakdown"
      data-no-fx=""
      className="min-w-0 rounded-lg border border-line bg-background"
    >
      <summary className="cursor-pointer px-4 py-3.5 font-semibold">Show full breakdown</summary>
      <div className="flex min-w-0 flex-col gap-6 border-t border-line p-4">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] gap-6">
          <TotalsTable
            caption="By category"
            testId="costs-by-category"
            rows={rows(
              totalsBy(lines, (l) => l.categoryId),
              categoryName,
            )}
          />
          <TotalsTable
            caption="By what it is for"
            testId="costs-by-tag"
            rows={rows(
              totalsBy(lines, (l) => `${l.tagKind}|${l.tagId ?? ""}`),
              (key) => {
                const [kind, id] = key.split("|");
                return tagLabel(kind as CostTagKind, id || null);
              },
            )}
          />
        </div>
        {billing ? (
          <p className="m-0 text-sm" data-testid="costs-rebillable">
            {money(rebillable)} of costs logged is marked rebillable, whether it is on an invoice
            yet or not.
          </p>
        ) : null}
        {overheadHref ? (
          <p className="m-0 text-sm">
            <Link href={overheadHref}>{say("Overhead shares by {site}")}</Link>
          </p>
        ) : null}
      </div>
    </details>
  );
}

function TotalsTable({
  caption,
  rows,
  testId,
}: {
  caption: string;
  rows: { key: string; label: string; amount: string }[];
  testId: string;
}) {
  return (
    <table className="w-full border-collapse text-sm" data-testid={testId}>
      <caption className="pb-2 text-left font-semibold">{caption}</caption>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="border-t border-line">
            <th scope="row" className="py-2 pr-4 text-left font-normal">
              {r.label}
            </th>
            <td className="py-2 text-right tabular-nums">{r.amount}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
