import type { ManagerRole } from "@/lib/roles";

/**
 * Who makes the two downloads of slice L2.12 (docs/LIRA.md "L2.12"):
 *
 * - The client service report (decision 31): owner and ops_manager only (owner's answer 5,
 *   3 Dec 2026). A super admin does what an owner does, as everywhere in the app.
 * - The accountant pack (decision 41): owner and Finance (the plan's readers; owner's answer 7
 *   puts the per-worker payroll schedule in it for the same roles, as on the payroll screens).
 *
 * Roles are packs (CR.1): a custom role holding the ops_manager or finance pack makes them too,
 * within the areas it shows (CR.4).
 */
export const SERVICE_REPORT_MAKERS = [
  "owner",
  "super_admin",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

export const ACCOUNTANT_PACK_MAKERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];

/** Who reads payments and receipts (`payments`, `receipts` RLS): the report's payments part. */
export const PAYMENT_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
] as const satisfies readonly ManagerRole[];
