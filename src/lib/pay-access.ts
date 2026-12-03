import { hasAnyPack, type Access } from "@/lib/access";
import type { ManagerRole, Role } from "@/lib/roles";

/**
 * Who sees and changes pay (owner decision, 23 Nov 2026; migration 20261122110000_pay_inputs).
 * Pay amounts are personal pay data: owner, hr and finance read them (finance through payroll);
 * owner and hr add and cancel pay versions and import the people file, which carries pay. Admin,
 * ops_manager and line managers see no pay. RLS on pay_rates holds the same line.
 */
export const PAY_READERS = [
  "owner",
  "super_admin",
  "hr",
  "finance",
] as const satisfies readonly ManagerRole[];
export const PAY_EDITORS = ["owner", "super_admin", "hr"] as const satisfies readonly ManagerRole[];
/** The people import carries pay columns, so it follows PAY_EDITORS. */
export const PEOPLE_IMPORTERS = PAY_EDITORS;
/** Who reads payroll inputs and runs (docs/PHASE_5.md "Roles and access"). */
export const PAYROLL_READERS = PAY_READERS;

export function canReadPay(who: Access | Role): boolean {
  return hasAnyPack(who, PAY_READERS);
}

export function canEditPay(who: Access | Role): boolean {
  return hasAnyPack(who, PAY_EDITORS);
}

/**
 * Finance a super admin gave can't approve, return, reverse or release payroll, or confirm a
 * bank file went to the bank, until an owner confirms it in Settings, Team (owner decision,
 * 3 Dec 2026; the database refuses with MLCR6 and the same words).
 */
export const PAYROLL_CONFIRMATION_MESSAGE =
  "An owner needs to confirm your Finance access before you can approve, return, reverse or release payroll, or confirm a bank file went to the bank.";

/**
 * HR or Finance a super admin gave can't approve a worker's bank-detail change or a company
 * bank-account change until an owner confirms it (owner decision, 3 Dec 2026; MLCR8).
 */
export const BANK_APPROVAL_CONFIRMATION_MESSAGE =
  "An owner needs to confirm your access before you can approve bank changes. Ask an owner to confirm it in Settings, Team.";

/** Shown on the payroll screens in place of those buttons while the confirmation waits. */
export const PAYROLL_CONFIRMATION_NOTE = `${PAYROLL_CONFIRMATION_MESSAGE} Ask an owner to confirm it in Settings, Team.`;
