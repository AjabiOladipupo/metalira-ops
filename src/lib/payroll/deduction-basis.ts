/**
 * Slice LW.1 (owner answer 2; Claude default under the owner's delegation, 4 Dec 2026, confirm
 * with an adviser): Labour Act s.5 allows only lawful deductions from wages. The only deductions
 * are statutory ones, overpayment corrections inside the 3-month window, unpaid leave and unworked
 * days (wage adjustments), and loans, advances or property under a recorded signed agreement. A
 * deduction added by hand as a payroll adjustment says what it repays; a loss, damage or a fine is
 * refused (the database's `add_payroll_adjustment` refuses it too, MLSX9). Pure.
 */
export const DEDUCTION_BASES = {
  loan_or_advance: "A loan or salary advance the worker agreed to",
  worker_requested: "Something the worker asked for in writing",
  loss_damage_discipline: "A loss, damage or a fine (not allowed)",
} as const;

export type DeductionBasis = keyof typeof DEDUCTION_BASES;

export const DEDUCTION_BASIS_IDS = Object.keys(DEDUCTION_BASES) as [
  DeductionBasis,
  ...DeductionBasis[],
];

export const DEDUCTION_BASIS_REFUSED =
  "A loss, damage or a fine can't come off wages through a payroll adjustment. Recover it outside payroll, or, for a leaver, as a company property set-off under a signed agreement.";

export const DEDUCTION_BASIS_OPTIONS = DEDUCTION_BASIS_IDS.map((value) => ({
  value,
  label: DEDUCTION_BASES[value],
}));
