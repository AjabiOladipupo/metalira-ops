import { roundHalfUp, type Kobo } from "@/lib/money";

/**
 * Slice 13.4: the arithmetic behind the dashboards' charts (src/components/dashboard). Money stays
 * bigint kobo; a number appears only as a position on the screen, in percent, never as an amount.
 */

export interface ChartScale {
  min: Kobo;
  max: Kobo;
  /** From `min` to `max`; always holds 0. */
  ticks: Kobo[];
}

const floorDiv = (a: bigint, b: bigint) => (a >= 0n ? a / b : -((-a + b - 1n) / b));

/** A scale that always starts from or crosses zero, with 1 to 6 round steps of 1, 2 or 5. */
export function chartScale(values: readonly Kobo[]): ChartScale {
  const lo = values.reduce((m, v) => (v < m ? v : m), 0n);
  const hi = values.reduce((m, v) => (v > m ? v : m), 0n);
  if (lo === hi) return { min: 0n, max: 100n, ticks: [0n] };
  // Whole naira at least, so a tick never needs kobo.
  const rough = (hi - lo + 3n) / 4n;
  const raw = rough < 100n ? 100n : rough;
  const power = 10n ** BigInt(raw.toString().length - 1);
  const step = [1n, 2n, 5n, 10n].map((m) => m * power).find((s) => s >= raw) ?? raw;
  const min = floorDiv(lo, step) * step;
  const max = -floorDiv(-hi, step) * step;
  const ticks: Kobo[] = [];
  for (let t = min; t <= max; t += step) ticks.push(t);
  return { min, max, ticks };
}

/** Where `value` sits between the scale's ends, 0 to 100, for a CSS position. */
export function chartPercent(value: Kobo, scale: Pick<ChartScale, "min" | "max">): number {
  return Number(((value - scale.min) * 100_000n) / (scale.max - scale.min)) / 1000;
}

const UNITS = [
  { kobo: 100_000_000_000n, suffix: "bn" },
  { kobo: 100_000_000n, suffix: "m" },
  { kobo: 100_000n, suffix: "k" },
] as const;

/** The ticks' labels, all in one unit: ₦0, ₦4m, ₦8m, ₦12m. */
export function axisLabels(ticks: readonly Kobo[]): string[] {
  const top = ticks.reduce((m, t) => ((t < 0n ? -t : t) > m ? (t < 0n ? -t : t) : m), 0n);
  const unit = UNITS.find((u) => top >= u.kobo) ?? { kobo: 100n, suffix: "" };
  return ticks.map((t) => {
    const tenths = roundHalfUp((t < 0n ? -t : t) * 10n, unit.kobo);
    const text = tenths % 10n === 0n ? `${tenths / 10n}` : `${tenths / 10n}.${tenths % 10n}`;
    return `${t < 0n ? "-" : ""}₦${text}${t === 0n ? "" : unit.suffix}`;
  });
}

/**
 * The bars a chart draws, highest first. Hidden rows come last, by name, so their place says
 * nothing about their amount. With more than `max` rows it keeps the biggest losses (up to half
 * the chart) and then the highest, so a loss is never the row left out for space.
 */
export function pickBars<Row extends { label: string; kobo: Kobo | null }>(
  rows: readonly Row[],
  max = 8,
): { bars: Row[]; left: number } {
  const shown = rows.filter((r) => r.kobo !== null);
  const hidden = rows.filter((r) => r.kobo === null).sort((a, b) => a.label.localeCompare(b.label));
  const byAmount = (a: Row, b: Row) => {
    const [x, y] = [a.kobo ?? 0n, b.kobo ?? 0n];
    return x === y ? a.label.localeCompare(b.label) : x > y ? -1 : 1;
  };
  shown.sort(byAmount);
  const all = [...shown, ...hidden];
  if (all.length <= max) return { bars: all, left: 0 };
  const losses = shown.filter((r) => (r.kobo ?? 0n) < 0n).slice(-Math.floor(max / 2));
  const rest = all.filter((r) => !losses.includes(r)).slice(0, max - losses.length);
  const keep = new Set([...losses, ...rest]);
  return { bars: all.filter((r) => keep.has(r)), left: all.length - keep.size };
}
