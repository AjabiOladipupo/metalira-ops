/**
 * A rate increase (or decrease) across a whole rate card (Lira decision 47, slice L2.13,
 * docs/LIRA.md "What L2.13 built"). Pure: no database, no clock.
 *
 * - The percent is basis points of change: +12% is 1200, -5% is -500. From -50% to +100%, never
 *   0, at most two decimal places ("12.5%").
 * - Each line's rate becomes rate × (10000 + bps) ÷ 10000, rounded half up once per line
 *   (`roundHalfUp`, as RULES_NIGERIA "Rounding"), in integer kobo. Never floats.
 * - Overtime rates are uplifted the same way unless the person leaves them out (`overtime:
 *   false`). An hourly line whose overtime comes from its multiplier keeps the multiplier, so its
 *   overtime is worked out from the new rate exactly as the rate editor does
 *   (`overtimeFromMultiplier`). When overtime is left out, such a line keeps its overtime rate in
 *   kobo and drops the multiplier (an entry helper only: what bills is the rate per hour), so the
 *   new version passes the same checks the editor makes.
 * - Everything else on a line (role, band, unit, service type, WHT) stays as it is.
 * - The new version starts on a day that hasn't started yet (`from` after `today`).
 *
 * The result feeds `rate_cards.add_version`, which adds a new dated version and closes the one
 * before the day before (rule 3: a past version is never edited).
 */

import { roundHalfUp, type Kobo } from "@/lib/money";
import {
  formatRateKey,
  MAX_RATE_KOBO,
  overtimeFromMultiplier,
  toRateLineInput,
  type RateLine,
  type RateLineInput,
} from "@/lib/rate-cards";

/** -50%: the largest cut a card makes. */
export const UPLIFT_MIN_BPS = -5_000;
/** +100%: the largest rise a card makes. */
export const UPLIFT_MAX_BPS = 10_000;

const PERCENT = /^([+-])?\s*(\d{1,3})(?:\.(\d{1,2}))?\s*%?$/;

/**
 * "12", "+12%", "-5", "12.5%" as basis points of change, or null when it isn't one, is 0 or is
 * outside -50% to +100%.
 */
export function parseUpliftPercent(text: string): number | null {
  const match = PERCENT.exec(text.trim());
  if (!match) return null;
  const whole = Number(match[2]);
  const fraction = Number((match[3] ?? "").padEnd(2, "0"));
  const bps = (match[1] === "-" ? -1 : 1) * (whole * 100 + fraction);
  if (bps === 0 || bps < UPLIFT_MIN_BPS || bps > UPLIFT_MAX_BPS) return null;
  return bps;
}

/** 1200 as "+12%"; -550 as "-5.5%". */
export function formatUpliftPercent(bps: number): string {
  const sign = bps < 0 ? "-" : "+";
  const abs = Math.abs(bps);
  const whole = Math.trunc(abs / 100);
  const rest = (abs % 100).toString().padStart(2, "0").replace(/0+$/, "");
  return `${sign}${whole}${rest ? `.${rest}` : ""}%`;
}

/** One amount moved by `bps`, rounded half up once. */
export function upliftKobo(kobo: Kobo, bps: number): Kobo {
  if (!Number.isSafeInteger(bps)) throw new RangeError("upliftKobo: bps must be whole");
  return roundHalfUp(kobo * BigInt(10_000 + bps), 10_000n);
}

export interface UpliftOptions {
  /** Basis points of change, from `parseUpliftPercent`. */
  bps: number;
  /** Whether overtime rates move too (default yes). */
  overtime: boolean;
}

export interface UpliftedLine {
  before: RateLine;
  after: RateLine;
}

export type UpliftResult = { ok: true; lines: UpliftedLine[] } | { ok: false; reason: string };

/** Every line of `lines` moved by the percent: the rate, and the overtime unless left out. */
export function upliftRateLines(lines: readonly RateLine[], options: UpliftOptions): UpliftResult {
  const { bps, overtime } = options;
  if (!Number.isSafeInteger(bps) || bps === 0 || bps < UPLIFT_MIN_BPS || bps > UPLIFT_MAX_BPS) {
    return { ok: false, reason: "Say a change from -50% to +100%, like +12%." };
  }
  if (lines.length === 0) return { ok: false, reason: "That rate card has no lines." };
  const out: UpliftedLine[] = [];
  for (const line of lines) {
    const rateKobo = upliftKobo(line.rateKobo, bps);
    let otRateKobo = line.otRateKobo;
    let otMultiplierBps = line.otMultiplierBps;
    if (line.otRateKobo !== null) {
      if (line.unit === "hour" && line.otMultiplierBps !== null) {
        if (overtime) otRateKobo = overtimeFromMultiplier(rateKobo, line.otMultiplierBps);
        // Kept in kobo; the multiplier would make a different overtime from the new rate.
        else otMultiplierBps = null;
      } else if (overtime) {
        otRateKobo = upliftKobo(line.otRateKobo, bps);
      }
    }
    if (rateKobo <= 0n || rateKobo > MAX_RATE_KOBO) {
      return { ok: false, reason: "A new rate would be outside ₦0.01 to ₦1,000,000,000." };
    }
    if (otRateKobo !== null && (otRateKobo <= 0n || otRateKobo > MAX_RATE_KOBO)) {
      return { ok: false, reason: "A new overtime rate would be outside ₦0.01 to ₦1,000,000,000." };
    }
    out.push({ before: line, after: { ...line, rateKobo, otRateKobo, otMultiplierBps } });
  }
  return { ok: true, lines: out };
}

/** Whether a new version may start on `from`: a day after `today` (it hasn't started). */
export function upliftDateRefusal(from: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return "Say the day the new rates start, like 2027-01-01.";
  return from > today ? null : "New rates through Lira start on a day that hasn't started yet.";
}

/**
 * The hourly lines whose overtime rate is below the line's own rate, by name (a warning on the
 * card, never a block: L2.13 review L4, Claude default under the owner's delegation, 4 Dec 2026).
 * It happens when overtime stays as it is and the rate goes up past it. Overtime is always a rate
 * an hour, so only hourly lines compare like with like; a shift, visit or job line's overtime is
 * meant to be below its rate.
 */
export function overtimeBelowRate(
  lines: readonly Pick<RateLine, "role" | "band" | "unit" | "rateKobo" | "otRateKobo">[],
): string[] {
  return lines
    .filter((l) => l.unit === "hour" && l.otRateKobo !== null && l.otRateKobo < l.rateKobo)
    .map((l) => formatRateKey(l));
}

/** The card's warning for `overtimeBelowRate`, or null when no overtime rate is below its rate. */
export function overtimeBelowRateWarning(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const which = names.length === 1 ? "1 line" : `${names.length} lines`;
  return `${which} would pay overtime below the normal rate: ${names.join(", ")}. Check before you confirm, or change overtime on the Rate card tab.`;
}

/** The lines as the rate editor sends them (`rate_cards.add_version`'s `lines` field). */
export function upliftedLinesInput(lines: readonly UpliftedLine[]): RateLineInput[] {
  return lines.map((l) => toRateLineInput(l.after));
}
