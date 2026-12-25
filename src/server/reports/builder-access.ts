import { hasAnyPack, type Access } from "@/lib/access";
import type { Modules } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import { canReadPay } from "@/lib/pay-access";
import { REPORT_SOURCES, type ReportSource } from "@/lib/reports/builder";
import type { ManagerRole } from "@/lib/roles";

/**
 * Who builds reports (slice 4.4a, owner answer 6): owner, super admin, admin, HR, Finance and
 * operations managers, each only within what they already see. No new access: a kind of report is
 * offered only when the page it mirrors opens for the person (role, areas, switched-off parts), and
 * every row is then read with their own client, under row-level security.
 */
export const REPORT_BUILDERS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

export function reportSourcesFor(access: Access, modules: Modules): ReportSource[] {
  if (!hasAnyPack(access, REPORT_BUILDERS)) return [];
  return REPORT_SOURCES.filter(
    // Pay: only for roles that see pay on screen, and only while their role shows Payroll (the page).
    (s) => (s.id !== "pay" || canReadPay(access)) && canAccessHref(access, s.page, modules),
  );
}
