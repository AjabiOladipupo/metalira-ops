import { formatDate } from "@/lib/dates";

/**
 * Which pay cycle "Prepare a run" opens on (slice 12.8). The cycles are those with no regular run,
 * newest first, as the page lists them.
 */

export interface PeriodChoice {
  /** The cycle's first day. */
  value: string;
  payDate: string;
}

/**
 * The pay day Home counts down to: the earliest cycle whose pay day hasn't passed, so on 23 Dec the
 * one paid on 25 Dec, not the one that has just started.
 */
export function startingPeriod<T extends PeriodChoice>(
  periods: readonly T[],
  today: string,
): T | undefined {
  return periods.findLast((p) => p.payDate >= today) ?? periods[0];
}

/**
 * "The cycle paid on 25 Dec 2026 has no run yet.", for cycles whose pay day has passed. Null for a
 * company that has never released a run: it paid its earlier cycles somewhere else.
 */
export function latePeriodsText(
  periods: readonly PeriodChoice[],
  today: string,
  /** The first day of each regular cycle whose run was released, or reversed since. */
  released: readonly string[],
): string | null {
  const first = [...released].sort()[0];
  if (!first) return null;
  const days = periods
    .filter((p) => p.payDate < today && p.value >= first)
    .map((p) => formatDate(p.payDate))
    .reverse();
  if (days.length === 0) return null;
  return days.length === 1
    ? `The cycle paid on ${days[0]} has no run yet.`
    : `The cycles paid on ${days.slice(0, -1).join(", ")} and ${days.at(-1)} have no run yet.`;
}
