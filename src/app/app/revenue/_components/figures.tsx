import type { Say } from "@/lib/words";
import Link from "next/link";

import type { Column } from "@/components/data-table";
import { NO_RATE_YET } from "@/lib/billing/waiting-rates";
import { formatNaira } from "@/lib/money";
import { monthLabel, type Month } from "@/lib/revenue/costs";
import { NONE, type Figure, type MarginRow, type MarginView } from "@/lib/revenue/margins";
import type { MarginNames } from "@/server/revenue/margins";

export const NOT_SHOWN = "Not shown";

/** A figure's value: naira, "No rate agreed yet" (slice 13.7), or "Not shown". */
export function figureText(f: Figure): string {
  if (f.noRate) return NO_RATE_YET;
  return f.kobo === null ? NOT_SHOWN : formatNaira(f.kobo);
}

/**
 * The mark: Estimate while pay may still change (pay-state.ts), "Approved days only" for a reader
 * who can't see waiting days, else Actual.
 */
export function markText(f: Figure): string {
  return f.estimate ? "Estimate" : f.approvedOnly ? "Approved days only" : "Actual";
}

/** A figure in a table cell, with its Actual or Estimate mark when `marked`. */
export function FigureCell({ figure, marked = false }: { figure: Figure; marked?: boolean }) {
  return (
    <span className="inline-flex flex-col items-end leading-tight">
      <span className="tabular-nums">{figureText(figure)}</span>
      {marked && figure.kobo !== null ? (
        <span
          className={
            figure.estimate ? "type-caption text-fg-muted italic" : "type-caption text-fg-muted"
          }
        >
          {markText(figure)}
        </span>
      ) : null}
    </span>
  );
}

const notBy = (say: Say): Record<MarginView, string> => ({
  site: say("Not by {site}"),
  client: "Not by client",
  contract: "Not by contract",
  month: "Not by month",
});

/** The name of a row of a view. */
export function rowName(view: MarginView, key: string, names: MarginNames, say: Say): string {
  if (key === NONE) return notBy(say)[view];
  switch (view) {
    case "site":
      return names.sites.get(key)?.name ?? "Not found";
    case "client":
      return names.clients.get(key) ?? "Not found";
    case "contract":
      return names.contracts.get(key)?.name ?? "Not found";
    case "month":
      return monthLabel(key);
  }
}

const nameHeader = (say: Say): Record<MarginView, string> => ({
  site: say("{Site}"),
  client: "Client",
  contract: "Contract",
  month: "Month",
});

/** Where a row's P&L and its lines open. */
export function rowHref(view: MarginView, key: string, month: Month): string {
  return view === "month"
    ? `/app/revenue/month/${key.slice(0, 7)}`
    : `/app/revenue/${view}/${key}?month=${month.slice(0, 7)}`;
}

/** The margins table's columns: each row's name opens its P&L. */
export function marginColumns(
  view: MarginView,
  month: Month,
  names: MarginNames,
  say: Say,
): Column<MarginRow>[] {
  const money = (
    key: string,
    header: string,
    pick: (r: MarginRow) => Figure,
    marked = false,
  ): Column<MarginRow> => ({
    key,
    header,
    kind: "money",
    cell: (r) => <FigureCell figure={pick(r)} marked={marked} />,
  });
  return [
    {
      key: "name",
      header: nameHeader(say)[view],
      cell: (r) => (
        <Link href={rowHref(view, r.key, month)}>{rowName(view, r.key, names, say)}</Link>
      ),
    },
    money("revenue", "Revenue", (r) => r.figures.revenue),
    money("labour", "Loaded labour", (r) => r.figures.labour, true),
    money("lm", "Labour margin", (r) => r.labourMargin, true),
    money("costs", "Direct costs", (r) => r.figures.costs),
    money("materials", "Materials", (r) => r.figures.materials),
    money("cm", "Contribution margin", (r) => r.contributionMargin, true),
    money("overhead", "Overhead share", (r) => r.figures.overhead, true),
    money("tm", "True margin", (r) => r.trueMargin, true),
  ];
}
