import Link from "next/link";

import { chartPercent } from "@/lib/charts";
import { formatNaira, formatNairaShort, type Kobo } from "@/lib/money";
import { cn } from "@/lib/utils";

/**
 * Two amounts side by side for each name (slice 13.13), e.g. budget against spend, drawn on the
 * server in plain HTML from one zero line and one scale. The first is an outlined bar and the
 * second a filled one, so the two are told apart without colour; the legend says which is which
 * and each bar has its amount beside it. The short amount becomes the exact one on hover or focus.
 * An amount the reader can't see says "Not shown" with no bar.
 */
export type PairRow = {
  key: string;
  label: string;
  href?: string;
  first: Kobo | null;
  second: Kobo | null;
  /** Said beside the name, e.g. "▼ Over by ₦1.2m". */
  flag?: string | null;
};

function Key({ filled }: { filled: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block h-3 w-5 shrink-0 rounded-sm border border-foreground",
        filled && "bg-foreground",
      )}
    />
  );
}

export function PairChart({
  rows,
  names,
  label,
}: {
  rows: readonly PairRow[];
  /** What the two bars are, e.g. ["Budget", "Spent"]. */
  names: readonly [string, string];
  label: string;
}) {
  const max = rows
    .flatMap((r) => [r.first ?? 0n, r.second ?? 0n])
    .reduce((m, v) => (v > m ? v : m), 1n);
  const bar = (name: string, value: Kobo | null, filled: boolean) => (
    <span className="flex h-6 min-w-0 items-center gap-2 text-sm">
      {value !== null && value > 0n ? (
        <span
          aria-hidden
          className={cn(
            "h-3.5 min-w-0.5 shrink-0 rounded-r-sm border border-l-0 border-foreground",
            filled && "bg-foreground",
          )}
          // The amount beside the longest bar always fits: 15 characters are kept for it.
          style={{ width: `calc((100% - 15ch) * ${chartPercent(value, { min: 0n, max }) / 100})` }}
        />
      ) : null}
      <span className="sr-only">
        {name}: {value === null ? "Not shown" : formatNaira(value)}
      </span>
      {value === null ? (
        <span aria-hidden className="ml-2 text-fg-muted">
          Not shown
        </span>
      ) : (
        <span
          aria-hidden
          className={cn("font-semibold whitespace-nowrap tabular-nums", value <= 0n && "ml-2")}
        >
          <span className="group-focus-within/pair:hidden group-hover/pair:hidden group-focus/pair:hidden">
            {formatNairaShort(value)}
          </span>
          <span className="hidden group-focus-within/pair:inline group-hover/pair:inline group-focus/pair:inline">
            {formatNaira(value)}
          </span>
        </span>
      )}
    </span>
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="chart-legend">
        {names.map((n, i) => (
          <span key={n} className="inline-flex items-center gap-2">
            <Key filled={i === 1} />
            {n}
          </span>
        ))}
      </p>
      <ul aria-label={label} className="m-0 flex min-w-0 list-none flex-col gap-3 p-0">
        {rows.map((r) => (
          <li
            key={r.key}
            tabIndex={r.href ? undefined : 0}
            className="group/pair flex min-w-0 flex-col"
          >
            <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {r.href ? (
                  <Link href={r.href} className="text-foreground no-underline hover:underline">
                    {r.label}
                  </Link>
                ) : (
                  r.label
                )}
              </span>
              {r.flag ? <span className="font-semibold text-loss">{r.flag}</span> : null}
            </span>
            <span className="flex min-w-0 flex-col border-l border-fg-muted">
              {bar(names[0], r.first, false)}
              {bar(names[1], r.second, true)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
