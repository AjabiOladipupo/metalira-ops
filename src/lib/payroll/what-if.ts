import type { HolidayRateVersion } from "./earnings";
import {
  officeFields,
  type LeaveNoShiftInput,
  type PayrollInputs,
  type RosteredNext,
  type RotaRange,
} from "./inputs";
import type { RuleSet } from "./rule-set";

/**
 * A what-if for the payroll engine (slice 11.12, Phase 11 R17): "if this rule had applied to the
 * last released period". Pure and isomorphic. `calculateRun` takes one in its options and works
 * the period out in memory with the changes; nothing is read differently from the database and
 * nothing is saved. The same engine runs twice (today's rules, then the proposal), so a
 * difference is the rule's, never the engine's drift.
 */
export interface PayWhatIf {
  /** Replaces the run's rule set (statutory figures and pay policy) for the whole period. */
  ruleSet?: RuleSet;
  /** Replaces every holiday pay multiplier with this one, in basis points (10000 = 1.0x). */
  holidayMultiplierBps?: number;
  /**
   * Worked minutes by timesheet line id, for the attendance rule (a different late grace changes
   * the minutes a late clock-in counts). Overtime minutes are never touched.
   */
  workedMinutes?: ReadonlyMap<string, number>;
  /** How working days count at one of the company's own premises (slice 12.7). */
  officeRota?: OfficeRotaWhatIf;
}

/**
 * One office on the rota for the whole period, or on the usual days (`ranges` empty). The days
 * come from the database's own read. Arrears weeks keep their stored counts, so late days from
 * earlier cycles are priced as they are now on both sides.
 */
export interface OfficeRotaWhatIf {
  siteId: string;
  /** By worker: their days mapped to that office and their last rostered day there. */
  ranges: ReadonlyMap<string, readonly RotaRange[]>;
  /** By worker: their approved leave days with no shift, counted with that office on the rota. */
  leave?: ReadonlyMap<string, LeaveNoShiftInput[]>;
  /** By worker: their next shift when they move to or from that office at the cycle's end. */
  next?: ReadonlyMap<string, RosteredNext[]>;
}

/** The inputs with one office's working days counted the other way. */
export function applyOfficeRota(
  inputs: PayrollInputs,
  officeRota: OfficeRotaWhatIf | undefined,
): PayrollInputs {
  if (!officeRota) return inputs;
  return {
    ...inputs,
    workers: inputs.workers.map((w) => ({
      ...w,
      ...officeFields(w.siteOfficeDays, w.attendanceOff, [
        ...w.rotaRanges.filter((r) => r.siteId !== officeRota.siteId),
        ...(officeRota.ranges.get(w.workerId) ?? []),
      ]),
      leaveNoShift: officeRota.leave?.get(w.workerId) ?? w.leaveNoShift,
      rosteredNext: officeRota.next ? (officeRota.next.get(w.workerId) ?? w.rosteredNext) : [],
    })),
  };
}

/** A start date before any pay period, so a what-if version covers every day. */
export const WHAT_IF_FROM = "2000-01-01";

/** One holiday pay multiplier from before any period, in place of the company's dated ones. */
export function whatIfHolidayRates(bps: number): (HolidayRateVersion & { id: string })[] {
  return [{ id: "what-if", effectiveFrom: WHAT_IF_FROM, multiplierBps: bps }];
}

/** The inputs with the what-if's worked minutes on the days it names (cycle and arrears days). */
export function applyWorkedMinutes(
  inputs: PayrollInputs,
  workedMinutes: ReadonlyMap<string, number> | undefined,
): PayrollInputs {
  if (!workedMinutes || workedMinutes.size === 0) return inputs;
  const swap = <T extends { id: string; workedMinutes: number }>(day: T): T => {
    const minutes = workedMinutes.get(day.id);
    return minutes === undefined ? day : { ...day, workedMinutes: minutes };
  };
  return {
    ...inputs,
    workers: inputs.workers.map((w) => ({
      ...w,
      lines: w.lines.map(swap),
      arrears: w.arrears.map(swap),
    })),
  };
}
