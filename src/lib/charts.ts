import { formatNaira, formatNairaShort, roundHalfUp, type Kobo } from "@/lib/money";

/**
 * Slice 13.4: the arithmetic behind the dashboards' charts (src/components/dashboard). Money stays
 * bigint kobo; a number appears only as a position on the screen, in percent, never as an amount.
 * Slice 13.10: a chart draws naira (`kobo`) or whole counts (`count`, with a noun), never both.
 */

/** What a chart counts, e.g. { one: "person", many: "people" }. */
export interface CountNoun {
  one: string;
  many: string;
}

/** One figure in a chart: naira, or a count of zero or more. Null: not shown to the reader. */
export type Charted =
  { kobo: Kobo | null; count?: undefined } | { count: number | null; kobo?: undefined };

/** The figure on the chart's scale: kobo for naira, the count itself otherwise. */
export function chartValue(row: Charted): bigint | null {
  if (row.count === undefined) return row.kobo;
  return row.count === null ? null : BigInt(row.count);
}

export interface ChartWords {
  /** In full: "₦9,912,345.50", "1,204 people". */
  exact: (value: bigint) => string;
  /** Beside a bar or a point: "₦9.9m", "1,204". */
  short: (value: bigint) => string;
  axis: (ticks: readonly bigint[]) => string[];
  /** The smallest step between two ticks. */
  step: bigint;
}

const grouped = (value: bigint) => value.toLocaleString("en-NG");

/** How a chart says its figures: naira, or a count with its noun. */
export function chartWords(noun?: CountNoun): ChartWords {
  if (!noun) {
    // Whole naira at least, so a tick never needs kobo.
    return { exact: formatNaira, short: formatNairaShort, axis: axisLabels, step: 100n };
  }
  return {
    exact: (v) => `${grouped(v)} ${v === 1n ? noun.one : noun.many}`,
    short: grouped,
    axis: (ticks) => ticks.map(grouped),
    step: 1n,
  };
}

/**
 * Which points say their name under a line: every one up to 7, then evenly spaced and always the
 * last, so a month of days stays readable on a phone.
 */
export function showsLabel(index: number, points: number, max = 7): boolean {
  return (points - 1 - index) % Math.ceil(points / max) === 0;
}

export interface ChartScale {
  min: Kobo;
  max: Kobo;
  /** From `min` to `max`; always holds 0. */
  ticks: Kobo[];
}

const floorDiv = (a: bigint, b: bigint) => (a >= 0n ? a / b : -((-a + b - 1n) / b));

/**
 * A scale that always starts from or crosses zero, with 1 to 6 round steps of 1, 2 or 5, none
 * smaller than `least` (₦1, or 1 for a count).
 */
export function chartScale(values: readonly Kobo[], least = 100n): ChartScale {
  const lo = values.reduce((m, v) => (v < m ? v : m), 0n);
  const hi = values.reduce((m, v) => (v > m ? v : m), 0n);
  if (lo === hi) return { min: 0n, max: least, ticks: [0n] };
  const rough = (hi - lo + 3n) / 4n;
  const raw = rough < least ? least : rough;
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
export function pickBars<Row extends { label: string } & Charted>(
  rows: readonly Row[],
  max = 8,
): { bars: Row[]; left: number } {
  const shown = rows.filter((r) => chartValue(r) !== null);
  const hidden = rows
    .filter((r) => chartValue(r) === null)
    .sort((a, b) => a.label.localeCompare(b.label));
  const byAmount = (a: Row, b: Row) => {
    const [x, y] = [chartValue(a) ?? 0n, chartValue(b) ?? 0n];
    return x === y ? a.label.localeCompare(b.label) : x > y ? -1 : 1;
  };
  shown.sort(byAmount);
  const all = [...shown, ...hidden];
  if (all.length <= max) return { bars: all, left: 0 };
  const losses = shown.filter((r) => (chartValue(r) ?? 0n) < 0n).slice(-Math.floor(max / 2));
  const rest = all.filter((r) => !losses.includes(r)).slice(0, max - losses.length);
  const keep = new Set([...losses, ...rest]);
  return { bars: all.filter((r) => keep.has(r)), left: all.length - keep.size };
}
