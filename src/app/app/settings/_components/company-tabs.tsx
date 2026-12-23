import { PageTabs } from "@/components/dashboard/page-tabs";
import { COMPANY_SETTINGS } from "@/lib/company-settings";

import { canOpenPages } from "../../_shell/can-open";

/**
 * Slice 13.6: the pages Settings > Company details was split into, as tabs on each of them, so whoever
 * lands on one (an old link, a bookmark) sees where the rest went. Only pages that open for the
 * viewer: Attendance goes with Shifts. Call inside the page's RouteGate.
 */
export async function CompanyTabs({ current }: { current: string }) {
  const opens = await canOpenPages(...COMPANY_SETTINGS.map((p) => p.href));
  return (
    <PageTabs
      label="Company settings"
      tabs={COMPANY_SETTINGS.filter((p) => opens[p.href]).map((p) => ({
        id: p.href,
        label: p.label,
        href: p.href,
      }))}
      current={current}
    />
  );
}
