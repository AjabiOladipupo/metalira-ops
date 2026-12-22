import Link from "next/link";

import { chartPercent, chartScale } from "@/lib/charts";
import { formatNaira, formatNairaShort, type Kobo } from "@/lib/money";
import { cn } from "@/lib/utils";

/**
 * Bars of amounts by name (slice 13.4), drawn on the server in plain HTML. Every bar starts from
 * the same zero line: gains go right in ink, losses go left in red with "▼ Losing" in words. The
 * short amount becomes the exact one on hover or focus. A row the reader can't see says "Not
 * shown" with no bar, and the scale is worked out without it. Long names wrap; on a phone the name
 * sits above its bar. Pass the rows through `pickBars` first (src/lib/charts.ts).
 */
export type BarRow = {
  key: string;
  label: string;
  /** Null: not shown to the reader. */
  kobo: Kobo | null;
  estimate?: boolean;
  href?: string;
};

/** The narrowest a chart gets, in characters: a phone's card. */
const NARROWEST = 36;

const shortText = (kobo: Kobo) =>
  kobo < 0n ? `▼ Losing ${formatNairaShort(-kobo)}` : formatNairaShort(kobo);
const exactText = (kobo: Kobo) => `${kobo < 0n ? "▼ " : ""}${formatNaira(kobo)}`;

/**
 * Room to keep free at the right, in characters: only what the amounts need, so the bars use the
 * rest. An amount starts where its bar ends (a loss's at zero), and one that starts further left
 * has the space beside it already.
 */
function roomFor(rows: readonly BarRow[], startOf: (r: BarRow) => number): number {
  return rows.reduce((room, r) => {
    const at = startOf(r) / 100;
    const text = (r.kobo === null ? "Not shown" : shortText(r.kobo)).length + 3;
    return at <= 0 ? room : Math.max(room, Math.ceil((text - NARROWEST * (1 - at)) / at));
  }, 0);
}

export function BarChart({ rows, label }: { rows: readonly BarRow[]; label: string }) {
  const scale = chartScale(rows.flatMap((r) => (r.kobo === null ? [] : [r.kobo])));
  // The ends are the data's own, not the round ticks: no axis is drawn, the values are written.
  const values = rows.flatMap((r) => (r.kobo === null ? [] : [r.kobo]));
  const ends = values.some((v) => v !== 0n)
    ? {
        min: values.reduce((m, v) => (v < m ? v : m), 0n),
        max: values.reduce((m, v) => (v > m ? v : m), 0n),
      }
    : scale;
  const zero = chartPercent(0n, ends);
  const pointOf = (r: BarRow) => (r.kobo === null ? zero : chartPercent(r.kobo, ends));
  const room = roomFor(rows, (r) => Math.max(pointOf(r), zero));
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
        const loss = r.kobo !== null && r.kobo < 0n;
        const at = pointOf(r);
        const exact = r.kobo === null ? "" : exactText(r.kobo);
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
              {r.kobo === null || r.kobo === 0n ? null : (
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
                {r.kobo === null ? (
                  <span className="font-normal text-fg-muted">Not shown</span>
                ) : (
                  <>
                    <span className="sr-only">
                      {loss ? "Losing " : ""}
                      {formatNaira(loss ? -r.kobo : r.kobo)}
                      {r.estimate ? ", estimate" : ""}
                    </span>
                    <span
                      aria-hidden
                      className="group-focus-within/bar:hidden group-hover/bar:hidden group-focus/bar:hidden"
                    >
                      {shortText(r.kobo)}
                    </span>
                  </>
                )}
              </span>
              {r.kobo === null ? null : (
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
