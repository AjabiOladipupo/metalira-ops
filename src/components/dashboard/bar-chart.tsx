import Link from "next/link";

import {
  chartPercent,
  chartScale,
  chartValue,
  chartWords,
  type ChartWords,
  type CountNoun,
} from "@/lib/charts";
import type { Kobo } from "@/lib/money";
import { cn } from "@/lib/utils";

/**
 * Bars of amounts, or of counts (slice 13.10), by name (slice 13.4), drawn on the server in plain HTML. Every bar starts from
 * the same zero line: gains go right in ink, losses go left in red with "▼ Losing" in words. The
 * short amount becomes the exact one on hover or focus. A row the reader can't see says "Not
 * shown" with no bar, and the scale is worked out without it. Long names wrap; on a phone the name
 * sits above its bar. Pass the rows through `pickBars` first (src/lib/charts.ts).
 */
type RowWords = {
  key: string;
  label: string;
  estimate?: boolean;
  href?: string;
  /** Said when there is no amount, instead of "Not shown" (slice 13.7: "No rate agreed yet"). */
  missing?: string;
};

export type BarRow = RowWords & {
  /** Null: not shown to the reader. */
  kobo: Kobo | null;
};

export type CountRow = RowWords & {
  /** Null: not shown to the reader. */
  count: number | null;
};

type Drawn = RowWords & { value: bigint | null };

/** The narrowest a chart gets, in characters: a phone's card. */
const NARROWEST = 36;

const shortText = (words: ChartWords, value: bigint) =>
  value < 0n ? `▼ Losing ${words.short(-value)}` : words.short(value);
const exactText = (words: ChartWords, value: bigint) =>
  `${value < 0n ? "▼ " : ""}${words.exact(value)}`;

/**
 * Room to keep free at the right, in characters: only what the amounts need, so the bars use the
 * rest. An amount starts where its bar ends (a loss's at zero), and one that starts further left
 * has the space beside it already.
 */
function roomFor(rows: readonly Drawn[], words: ChartWords, startOf: (r: Drawn) => number): number {
  return rows.reduce((room, r) => {
    const at = startOf(r) / 100;
    const text =
      (r.value === null ? (r.missing ?? "Not shown") : shortText(words, r.value)).length + 3;
    return at <= 0 ? room : Math.max(room, Math.ceil((text - NARROWEST * (1 - at)) / at));
  }, 0);
}

export function BarChart({
  rows: given,
  label,
  noun,
}: (
  | { rows: readonly BarRow[]; noun?: undefined }
  | {
      rows: readonly CountRow[];
      /** What is counted, e.g. { one: "person", many: "people" }. */
      noun: CountNoun;
    }
) & { label: string }) {
  const words = chartWords(noun);
  const rows: Drawn[] = given.map((r) => ({ ...r, value: chartValue(r) }));
  // The ends are the data's own, not the round ticks: no axis is drawn, the values are written.
  const values = rows.flatMap((r) => (r.value === null ? [] : [r.value]));
  const ends = values.some((v) => v !== 0n)
    ? {
        min: values.reduce((m, v) => (v < m ? v : m), 0n),
        max: values.reduce((m, v) => (v > m ? v : m), 0n),
      }
    : chartScale([], words.step);
  const zero = chartPercent(0n, ends);
  const pointOf = (r: Drawn) => (r.value === null ? zero : chartPercent(r.value, ends));
  const room = roomFor(rows, words, (r) => Math.max(pointOf(r), zero));
  const along = (percent: number) => `calc((100% - ${room}ch) * ${percent / 100})`;
  // Names take what the longest needs, up to a third; longer ones wrap.
  const longest = Math.max(0, ...rows.map((r) => r.label.length));
  return (
    <ul
      aria-label={label}
      className="m-0 flex min-w-0 list-none flex-col p-0"
      style={{ "--names": `min(34%, ${longest + 1}ch)` } as React.CSSProperties}
    >
      {rows.map((r) => {
        const loss = r.value !== null && r.value < 0n;
        const at = pointOf(r);
        const exact = r.value === null ? "" : exactText(words, r.value);
        const start = along(Math.max(at, zero));
        return (
          <li
            key={r.key}
            tabIndex={r.href ? undefined : 0}
            className="group/bar grid min-w-0 gap-x-3 sm:grid-cols-[var(--names)_minmax(0,1fr)] sm:items-center"
          >
            <span className="min-w-0 pt-2 text-sm [overflow-wrap:anywhere] sm:py-2">
              {r.href ? (
                <Link href={r.href} className="text-foreground no-underline hover:underline">
                  {r.label}
                </Link>
              ) : (
                r.label
              )}
            </span>
            {/* One font for the line, the bar and the amount: they are placed in its characters. */}
            <span className="relative block h-10 min-w-0 text-sm font-semibold tabular-nums">
              <span
                aria-hidden
                className="absolute inset-y-0 border-l border-fg-muted"
                style={{ left: along(zero) }}
              />
              {r.value === null || r.value === 0n ? null : (
                <span
                  aria-hidden
                  className={cn(
                    "absolute inset-y-2.5 min-w-0.5",
                    loss ? "rounded-l-sm bg-loss" : "rounded-r-sm bg-foreground",
                  )}
                  style={{ left: along(Math.min(at, zero)), width: along(Math.abs(at - zero)) }}
                />
              )}
              <span
                className="absolute inset-y-0 flex w-max items-center pl-2 whitespace-nowrap"
                style={{ left: start }}
              >
                {r.value === null ? (
                  <span className="font-normal text-fg-muted">{r.missing ?? "Not shown"}</span>
                ) : (
                  <>
                    <span className="sr-only">
                      {loss ? "Losing " : ""}
                      {words.exact(loss ? -r.value : r.value)}
                      {r.estimate ? ", estimate" : ""}
                    </span>
                    <span
                      aria-hidden
                      className="group-focus-within/bar:hidden group-hover/bar:hidden group-focus/bar:hidden"
                    >
                      {shortText(words, r.value)}
                    </span>
                  </>
                )}
              </span>
              {r.value === null ? null : (
                // The exact amount, over the end of a long bar when there is no room beside it.
                <span
                  aria-hidden
                  className="absolute inset-y-2 hidden items-center rounded-sm bg-background px-2 whitespace-nowrap group-focus-within/bar:flex group-hover/bar:flex group-focus/bar:flex"
                  style={{ left: `min(${start}, calc(100% - ${exact.length + 2}ch))` }}
                >
                  {exact}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
