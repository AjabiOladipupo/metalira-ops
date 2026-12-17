import "server-only";

import { liraButtonStatus } from "@/lib/lira";
import { getActiveCompany } from "@/server/identity/company-data";
import { pausedFeatures } from "@/server/identity/platform-notices";
import { getPageSession } from "@/server/identity/session";
import { liraConnected } from "@/server/lira/config";
import { liraTestModelActive } from "@/server/lira/test-model";

/**
 * Whether the signed-in manager can ask Lira now (slice PJ.S's "Ask Lira to set it up"): the same
 * rule as the floating button (src/app/app/_shell/slots.tsx), and only when it is ready.
 */
export async function liraReadyForPage(): Promise<boolean> {
  const [session, company, testModel] = await Promise.all([
    getPageSession(),
    getActiveCompany(),
    liraTestModelActive(),
  ]);
  const paused = company ? await pausedFeatures(company.id) : [];
  return (
    liraButtonStatus({
      role: session?.active?.access,
      hasCompany: company !== null,
      liraEnabled: (company?.liraEnabled ?? false) && !paused.includes("lira"),
      connected: liraConnected() || testModel,
    }) === "ready"
  );
}
