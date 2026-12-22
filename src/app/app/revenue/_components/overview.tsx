import Link from "next/link";

import { DataTable, type Column } from "@/components/data-table";
import { BarChart } from "@/components/dashboard/bar-chart";
import { ChartCard } from "@/components/dashboard/chart-card";
import { LineChart } from "@/components/dashboard/line-chart";
import { NumberCards, type NumberCard } from "@/components/dashboard/number-cards";
import { EmptyState } from "@/components/empty-state";
import { pickBars } from "@/lib/charts";
import { labelInWords } from "@/lib/label-words";
import { formatNaira } from "@/lib/money";
import { monthLabel, type Month } from "@/lib/revenue/costs";
import { MARGIN_VIEW_LABELS, NONE, type Figure, type Measure } from "@/lib/revenue/margins";
import { APPROVED_DAYS_ONLY, isProvisional, payReason } from "@/lib/revenue/pay-state";
import {
  changeText,
  nameList,
  noWagesYet,
  leftOutText,
  percentOf,
  type MoneyRow,
  type Overview,
} from "@/lib/revenue/overview";
import { cn } from "@/lib/utils";
import type { Say } from "@/lib/words";
import type { MarginNames } from "@/server/revenue/margins";

import { NOT_SHOWN, figureText, rowHref, rowName } from "./figures";

/** How the page may be grouped (a month has its own chart and table). */
export type TableView = "site" | "client" | "contract";

/**
 * Site names for the page: two clients may each have an "Apapa Warehouse 1", so a name used twice
 * carries its client's.
 */
export function siteLabels(names: Pick<MarginNames, "sites" | "clients">): Map<string, string> {
  const uses = new Map<string, number>();
  for (const s of names.sites.values()) uses.set(s.name, (uses.get(s.name) ?? 0) + 1);
  return new Map(
    [...names.sites].map(([id, s]) => {
      const client = s.clientId ? names.clients.get(s.clientId) : undefined;
      return [id, (uses.get(s.name) ?? 0) > 1 && client ? `${s.name} (${client})` : s.name];
    }),
  );
}

function labeller(view: TableView, names: MarginNames, say: Say): (key: string) => string {
  const sites = siteLabels(names);
  const none = {
    site: say("Not tied to {a site}"),
    client: "Not tied to a client",
    contract: "Not tied to a contract",
  } satisfies Record<TableView, string>;
  return (key) => {
    if (key === NONE) return none[view];
    return (view === "site" ? sites.get(key) : undefined) ?? rowName(view, key, names, say);
  };
}

const estimated = (f: Figure) => f.estimate && f.kobo !== null;
/** Wages as they read on this page: "None yet" before any are worked out, never ₦0.00. */
const wagesText = (f: Figure) => (noWagesYet(f) ? "None yet" : figureText(f));

/** One amount of the table, with "Estimate" under it from its own figure. */
function Amount({ figure, text }: { figure: Figure; text: string }) {
  return (
    <span className="inline-flex flex-col items-end leading-tight">
      <span className="tabular-nums">{text}</span>
      {estimated(figure) && !noWagesYet(figure) ? (
        <span className="type-caption font-normal text-fg-muted">Estimate</span>
      ) : null}
    </span>
  );
}

const isLoss = (f: Figure) => f.kobo !== null && f.kobo < 0n;

/** What is left over, with a mark and a colour when it is a loss. */
function LeftOver({ figure }: { figure: Figure }) {
  return (
    <span className="inline-flex flex-col items-end leading-tight">
      <span className={cn("font-semibold tabular-nums", isLoss(figure) && "text-loss")}>
        {isLoss(figure) ? (
          <>
            <span aria-hidden>▼ </span>
            <span className="sr-only">Losing money: </span>
          </>
        ) : null}
        {figureText(figure)}
      </span>
      {estimated(figure) ? <span className="type-caption text-fg-muted">Estimate</span> : null}
    </span>
  );
}

function cardsOf(o: Overview, hidden: ReadonlySet<Measure>): NumberCard[] {
  const { billed, wages, other, leftOver, beforeOverheads } = o.total;
  const share = (f: Figure) => {
    const p = percentOf(f, billed);
    return p ? `${p} of what you billed` : null;
  };
  const notes = (...bits: (string | null | undefined | false)[]) =>
    bits.filter(Boolean).join(" · ") || undefined;
  const reason = payReason(o.pay);
  return [
    {
      id: "left-over",
      label: "Left over",
      value: `${isLoss(leftOver) ? "▼ " : ""}${figureText(leftOver)}`,
      note:
        leftOver.kobo !== null
          ? notes(
              leftOver.estimate && "Estimate",
              isLoss(leftOver)
                ? "Losing money"
                : noWagesYet(wages)
                  ? "no wages counted yet"
                  : share(leftOver),
            )
          : beforeOverheads.kobo !== null
            ? notes(
                `Before overheads: ${formatNaira(beforeOverheads.kobo)}`,
                beforeOverheads.estimate && "Estimate",
              )
            : undefined,
    },
    {
      id: "billed",
      label: "Billed",
      value: figureText(billed),
      note: notes(changeText(billed, o.previous)),
    },
    {
      id: "wages",
      label: o.pay && isProvisional(o.pay) ? "Wages so far" : "Wages",
      value: wagesText(wages),
      note:
        wages.kobo === null
          ? hidden.has("labour")
            ? "Your role doesn't see pay"
            : "Some pay isn't shown to you"
          : noWagesYet(wages)
            ? (reason ?? undefined)
            : notes(
                wages.estimate &&
                  (reason
                    ? `Estimate: ${reason.replace(/\.$/, "")}`
                    : "Estimate: pay not released yet"),
                wages.approvedOnly && !wages.estimate && "Approved days only",
                share(wages),
              ),
    },
    {
      id: "other-costs",
      label: "Other costs",
      value: figureText(other),
      note:
        other.kobo === null
          ? "Not all of it is shown to you"
          : notes(estimated(other) && "Estimate", "Costs, materials and overheads"),
    },
  ];
}

/** The lines under the cards: what isn't included, what isn't shown and why. */
export function MarginNotes({ children }: { children: React.ReactNode }) {
  return (
    <ul
      className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted"
      data-testid="margins-notes"
    >
      {children}
    </ul>
  );
}

/** Said in place of a chart when the reader can't see a single amount in it. */
function whyNoChart(rows: readonly MoneyRow[]): string | null {
  if (rows.length === 0 || rows.some((r) => r.leftOver.kobo !== null)) return null;
  return "Not shown: you don't see everything that makes up what is left over.";
}

/**
 * The Money overview's cards, charts and table (slice 13.4). It draws what `buildOverview` worked
 * out and decides nothing about who sees what: a figure that isn't shown says "Not shown" in every
 * place, with no bar, no point and no sum that would give it away.
 */
export function MoneyOverview({
  overview,
  view,
  names,
  hidden,
  filtered,
  notes,
  say,
  noSiteHref,
}: {
  overview: Overview;
  view: TableView;
  names: MarginNames;
  hidden: ReadonlySet<Measure>;
  /** What the filter is on, for "Not included"; null with no filter. */
  filtered: "site" | "client" | null;
  notes: readonly { id: string; text: string }[];
  say: Say;
  /** Where what has no site (or client) opens. */
  noSiteHref: string;
}) {
  const { month, rows, trend } = overview;
  const labelOf = labeller(view, names, say);
  const named = rows.map((row) => ({ row, label: labelOf(row.key) }));
  const { bars, left } = pickBars(
    named.map(({ row, label }) => ({
      key: row.key,
      label,
      kobo: row.leftOver.kobo,
      estimate: row.leftOver.estimate,
      href: rowHref(view, row.key, month),
    })),
  );
  // The table keeps the bars' order: highest first, what isn't shown last by name.
  const order = new Map(
    pickBars(
      named.map(({ row, label }) => ({ key: row.key, label, kobo: row.leftOver.kobo })),
      Number.MAX_SAFE_INTEGER,
    ).bars.map((b, i) => [b.key, i]),
  );
  const listed = [...named].sort(
    (a, b) => (order.get(a.row.key) ?? 0) - (order.get(b.row.key) ?? 0),
  );
  const by = labelInWords(MARGIN_VIEW_LABELS[view], say).toLowerCase();
  const thing = { site: say("{site}"), client: "client", contract: "contract" }[view];
  const tie = filtered === "client" ? "a client" : say("{a site}");
  const trendGaps = overview.trendLeftOut.filter((r) => leftOutText(r, hidden, formatNaira));
  const approvedOnly = overview.trend.some((r) => r.wages.kobo !== null && r.wages.approvedOnly);
  const notIncluded = overview.leftOut && leftOutText(overview.leftOut, hidden, formatNaira);

  return (
    <>
      <NumberCards cards={cardsOf(overview, hidden)} label={`The sum for ${monthLabel(month)}`} />
      {notIncluded || approvedOnly || notes.length > 0 ? (
        <MarginNotes>
          {notIncluded ? (
            <li data-testid="not-included">
              Not included, because it isn&apos;t tied to {tie}: {notIncluded}.{" "}
              <Link href={noSiteHref}>See what is in it</Link>
            </li>
          ) : null}
          {approvedOnly ? <li data-testid="approved-only">{APPROVED_DAYS_ONLY}</li> : null}
          {notes.map((n) => (
            <li key={n.id}>{n.text}</li>
          ))}
        </MarginNotes>
      ) : null}

      <div className="grid min-w-0 gap-3 lg:grid-cols-2">
        <ChartCard
          testId="chart-by-month"
          title="Left over by month"
          subtitle={`${trend.length} months to ${monthLabel(month)}`}
          notShown={whyNoChart(trend)}
          table={{
            head: ["Month", "Left over"],
            rows: trend.map((r) => ({
              key: r.key,
              cells: [
                monthLabel(r.key),
                `${figureText(r.leftOver)}${estimated(r.leftOver) ? " (estimate)" : ""}`,
              ],
            })),
          }}
        >
          <LineChart
            label="Left over by month"
            points={trend.map((r) => ({
              key: r.key,
              label: monthLabel(r.key),
              short: monthLabel(r.key).slice(0, 3),
              kobo: r.leftOver.kobo,
              estimate: r.leftOver.estimate,
            }))}
            estimateNote="Estimate: not all the pay is in yet"
          />
          {trendGaps.length > 0 ? (
            <p className="m-0 type-caption text-fg-muted" data-testid="trend-not-included">
              Some amounts aren&apos;t tied to {tie}, so the line leaves them out in{" "}
              {trendGaps.length === trend.length && trend.length > 1
                ? `all ${trend.length} months`
                : nameList(
                    trendGaps.map((r) => monthLabel(r.key)),
                    trendGaps.length,
                  )}
              .
            </p>
          ) : null}
        </ChartCard>
        <ChartCard
          testId="chart-by-group"
          title={`Left over ${by}`}
          subtitle={
            rows.some((r) => estimated(r.leftOver))
              ? `${monthLabel(month)}, estimate`
              : monthLabel(month)
          }
          notShown={rows.length === 0 ? `Nothing in ${monthLabel(month)} yet.` : whyNoChart(rows)}
          table={{
            head: [
              { site: say("{Site}"), client: "Client", contract: "Contract" }[view],
              "Left over",
            ],
            rows: listed.map(({ row, label }) => ({
              key: row.key,
              cells: [
                label,
                `${figureText(row.leftOver)}${estimated(row.leftOver) ? " (estimate)" : ""}`,
              ],
            })),
          }}
        >
          <BarChart label={`Left over ${by}`} rows={bars} />
          {left > 0 ? (
            <p className="m-0 type-caption text-fg-muted">{left} more in the table below.</p>
          ) : null}
        </ChartCard>
      </div>

      <section aria-labelledby="every-row" className="flex min-w-0 flex-col gap-3">
        <h2 id="every-row" className="m-0 type-h3">
          Every {thing}
        </h2>
        {rows.length > 0 ? (
          <Detail rows={listed} total={overview.total} view={view} month={month} say={say} />
        ) : (
          <EmptyState
            message={`Nothing in ${monthLabel(month)} yet.`}
            noAction="A month with no figures; the filter bar above is the way on."
          />
        )}
      </section>
    </>
  );
}

type Listed = { row: MoneyRow; label: string };

/** The month by site, client or contract: a table, and a list on a phone. */
function Detail({
  rows,
  total,
  view,
  month,
  say,
}: {
  rows: readonly Listed[];
  total: MoneyRow;
  view: TableView;
  month: Month;
  say: Say;
}) {
  const all: (Listed & { isTotal?: boolean })[] = [
    ...rows,
    { row: total, label: "Total", isTotal: true },
  ];
  const caption = `Money ${labelInWords(MARGIN_VIEW_LABELS[view], say).toLowerCase()}`;
  const money = (
    key: string,
    header: string,
    pick: (r: MoneyRow) => Figure,
    text: (f: Figure) => string = figureText,
  ): Column<(typeof all)[number]> => ({
    key,
    header,
    kind: "money",
    cell: (r) => (
      <span className={cn(r.isTotal && "font-semibold")}>
        <Amount figure={pick(r.row)} text={text(pick(r.row))} />
      </span>
    ),
  });
  return (
    <>
      <DataTable
        className="max-sm:hidden"
        caption={caption}
        columns={[
          {
            key: "name",
            header: { site: say("{Site}"), client: "Client", contract: "Contract" }[view],
            className: "whitespace-normal",
            cell: (r) =>
              r.isTotal ? (
                <span className="font-semibold">Total</span>
              ) : (
                <Link href={rowHref(view, r.row.key, month)}>{r.label}</Link>
              ),
          },
          money("billed", "Billed", (r) => r.billed),
          money("wages", "Wages", (r) => r.wages, wagesText),
          money("other", "Other costs", (r) => r.other),
          {
            key: "left",
            header: "Left over",
            kind: "money",
            cell: (r) => <LeftOver figure={r.row.leftOver} />,
          },
        ]}
        rows={all}
        getRowId={(r) => (r.isTotal ? "total" : r.row.key)}
      />
      <ul
        aria-label={caption}
        data-testid="money-list"
        className="m-0 flex list-none flex-col rounded-lg border border-line p-0 sm:hidden"
      >
        {all.map((r) => (
          <li
            key={r.isTotal ? "total" : r.row.key}
            className="flex flex-col gap-1 border-b border-line px-4 py-3 last:border-b-0"
          >
            <span className="flex items-start justify-between gap-3">
              <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                {r.isTotal ? (
                  "Total"
                ) : (
                  <Link href={rowHref(view, r.row.key, month)}>{r.label}</Link>
                )}
              </span>
              <span className="shrink-0">
                <LeftOver figure={r.row.leftOver} />
              </span>
            </span>
            <span className="type-caption text-fg-muted">
              Billed {figure(r.row.billed)} · wages {figure(r.row.wages, wagesText)} · other costs{" "}
              {figure(r.row.other)}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

const figure = (f: Figure, text: (f: Figure) => string = figureText) => {
  if (f.kobo === null) return NOT_SHOWN.toLowerCase();
  if (noWagesYet(f)) return text(f).toLowerCase();
  return `${text(f)}${f.estimate ? " (estimate)" : ""}`;
};
