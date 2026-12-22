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

/** Room kept for the amount beside the longest bar. */
const VALUE_WIDTH = "9.5rem";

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
  const along = (percent: number) => `calc((100% - ${VALUE_WIDTH}) * ${percent / 100})`;
  return (
    <ul aria-label={label} className="m-0 flex min-w-0 list-none flex-col p-0">
      {rows.map((r) => {
        const loss = r.kobo !== null && r.kobo < 0n;
        const at = r.kobo === null ? zero : chartPercent(r.kobo, ends);
        return (
          <li
            key={r.key}
            tabIndex={r.href ? undefined : 0}
            className="group/bar grid min-w-0 gap-x-3 sm:grid-cols-[minmax(0,34%)_minmax(0,1fr)] sm:items-center"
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
            <span className="relative block h-10 min-w-0">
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
                className="absolute inset-y-0 flex items-center pl-2 text-sm font-semibold whitespace-nowrap tabular-nums"
                style={{ left: along(Math.max(at, zero)) }}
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
                      {loss ? `▼ Losing ${formatNairaShort(-r.kobo)}` : formatNairaShort(r.kobo)}
                    </span>
                    <span
                      aria-hidden
                      className="hidden group-focus-within/bar:inline group-hover/bar:inline group-focus/bar:inline"
                    >
                      {loss ? "▼ " : ""}
                      {formatNaira(r.kobo)}
                    </span>
                  </>
                )}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
