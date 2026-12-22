import { axisLabels, chartPercent, chartScale } from "@/lib/charts";
import { formatNaira, formatNairaShort, type Kobo } from "@/lib/money";
import { cn } from "@/lib/utils";

/**
 * A line of amounts over time (slice 13.4), drawn on the server: the line is SVG, the words are
 * HTML so they never stretch. Each point shows its exact amount on hover, focus or tap.
 *
 * - The scale always holds zero; the zero line is darker when a point is below it.
 * - Below zero the point is a red triangle pointing down, never colour alone. An estimate is a
 *   hollow ring (a hollow triangle below zero), with a key under the chart.
 * - An amount the reader can't see leaves a gap that says "Not shown". It is never drawn, and the
 *   scale is worked out without it.
 * - One point is a dot with its value; all zeros is a flat line on ₦0.
 */
export type LinePoint = {
  key: string;
  /** "December 2026". */
  label: string;
  /** "Dec". */
  short: string;
  /** Null: not shown to the reader. */
  kobo: Kobo | null;
  estimate?: boolean;
};

export function LineChart({
  points,
  label,
  estimateNote = "Estimate",
}: {
  points: readonly LinePoint[];
  label: string;
  /** The key under the chart, when a point is an estimate. */
  estimateNote?: string;
}) {
  const scale = chartScale(points.flatMap((p) => (p.kobo === null ? [] : [p.kobo])));
  const labels = axisLabels(scale.ticks);
  const step = points.length > 1 ? 100 / (points.length - 1) : 100;
  const x = (i: number) => (points.length > 1 ? i * step : 50);
  const segments: string[][] = [[]];
  points.forEach((p, i) => {
    if (p.kobo === null) segments.push([]);
    else segments.at(-1)?.push(`${x(i)},${100 - chartPercent(p.kobo, scale)}`);
  });
  const lastShown = points.findLastIndex((p) => p.kobo !== null);
  // The last value sits above its point, or below it when the line comes down to it.
  const last = points[lastShown]?.kobo ?? null;
  const before = points[lastShown - 1]?.kobo ?? null;
  const under =
    last !== null && before !== null && before > last && chartPercent(last, scale) >= 12;
  const anyEstimate = points.some((p) => p.kobo !== null && p.estimate);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="relative mt-3 mr-5 mb-6 ml-13 h-48 min-w-0">
        {scale.ticks.map((t, i) => (
          <div
            key={t.toString()}
            aria-hidden
            className={cn(
              "absolute inset-x-0 border-t",
              t === 0n && scale.min < 0n ? "border-fg-muted" : "border-line",
            )}
            style={{ bottom: `${chartPercent(t, scale)}%` }}
          >
            <span className="absolute right-full -translate-y-1/2 pr-2 text-xs whitespace-nowrap text-fg-muted tabular-nums">
              {labels[i]}
            </span>
          </div>
        ))}
        <svg
          aria-hidden
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full overflow-visible text-foreground"
        >
          {segments
            .filter((s) => s.length > 1)
            .map((s) => (
              <polyline
                key={s[0]}
                points={s.join(" ")}
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
        </svg>
        <ol aria-label={label} className="m-0 list-none p-0">
          {points.map((p, i) => {
            const from = Math.max(0, x(i) - step / 2);
            const width = Math.min(100, x(i) + step / 2) - from;
            const loss = p.kobo !== null && p.kobo < 0n;
            const words =
              p.kobo === null
                ? "Not shown"
                : `${formatNaira(p.kobo)}${p.estimate ? ", estimate" : ""}`;
            const at = p.kobo === null ? 0 : chartPercent(p.kobo, scale);
            const inside = ((x(i) - from) / width) * 100;
            return (
              <li
                key={p.key}
                tabIndex={0}
                aria-label={`${p.label}: ${words}`}
                className="group/point absolute inset-y-0 rounded-sm hover:z-10 focus:z-10"
                style={{ left: `${from}%`, width: `${width}%` }}
              >
                <span
                  aria-hidden
                  className="absolute inset-y-0 border-l border-fg-muted opacity-0 group-hover/point:opacity-100 group-focus/point:opacity-100"
                  style={{ left: `${inside}%` }}
                />
                {p.kobo === null ? null : (
                  <span
                    aria-hidden
                    className="absolute flex -translate-x-1/2 translate-y-1/2 items-center justify-center"
                    style={{ left: `${inside}%`, bottom: `${at}%` }}
                  >
                    {loss ? (
                      <span className="text-xs leading-none text-loss">
                        {p.estimate ? "▽" : "▼"}
                      </span>
                    ) : (
                      <span
                        className={cn(
                          "size-2.5 rounded-full border-2",
                          p.estimate
                            ? "border-foreground bg-background"
                            : "border-background bg-foreground",
                        )}
                      />
                    )}
                  </span>
                )}
                {i === lastShown && p.kobo !== null ? (
                  <span
                    aria-hidden
                    className={cn(
                      "absolute text-xs font-semibold whitespace-nowrap tabular-nums group-hover/point:opacity-0 group-focus/point:opacity-0",
                      points.length > 1 && i === points.length - 1
                        ? "-right-4"
                        : "-translate-x-1/2",
                    )}
                    style={{
                      bottom: under ? `calc(${at}% - 25px)` : `calc(${at}% + 9px)`,
                      ...(points.length > 1 && i === points.length - 1
                        ? {}
                        : { left: `${inside}%` }),
                    }}
                  >
                    {formatNairaShort(p.kobo)}
                  </span>
                ) : null}
                <span
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute top-0 rounded-md border border-line bg-background px-2.5 py-1.5 text-xs whitespace-nowrap text-foreground opacity-0 shadow-(--shadow-card) group-hover/point:opacity-100 group-focus/point:opacity-100",
                    i < points.length / 3
                      ? "left-0"
                      : i >= (points.length * 2) / 3
                        ? "right-0"
                        : "left-1/2 -translate-x-1/2",
                  )}
                >
                  <span className="block font-semibold tabular-nums">
                    {loss ? "▼ " : ""}
                    {p.kobo === null ? "Not shown" : formatNaira(p.kobo)}
                  </span>
                  <span className="block text-fg-muted">
                    {p.label}
                    {p.kobo !== null && p.estimate ? ", estimate" : ""}
                  </span>
                </span>
                <span
                  aria-hidden
                  className="absolute top-full -translate-x-1/2 pt-2 text-xs text-fg-muted"
                  style={{ left: `${inside}%` }}
                >
                  {p.short}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      {anyEstimate ? (
        <p className="m-0 flex items-center gap-2 type-caption text-fg-muted">
          <span aria-hidden className="size-2.5 rounded-full border-2 border-foreground" />
          {estimateNote}
        </p>
      ) : null}
    </div>
  );
}
