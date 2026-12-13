import "server-only";

import { MAINTENANCE_TEST_COOKIE, readMaintenance, type MaintenanceState } from "@/lib/maintenance";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Slice AP.4: the maintenance switch for the proxy and the /updating page. Read with the secret
 * key (no database function is callable signed out, 9.0 review L7), cached 30 seconds and failing
 * open (src/lib/maintenance.ts). Returns only the switch, the message and the end time.
 *
 * The end-to-end build sets METALIRA_MAINTENANCE_TEST=1 (playwright.config.ts): the page then
 * covers only a browser carrying the test cookie, with no cache, so one spec can turn it on while
 * the others run. Ignored on Vercel.
 */

function loader(): (() => Promise<unknown>) | null {
  let admin: ReturnType<typeof createAdminSupabase>;
  try {
    admin = createAdminSupabase({ channel: "system" });
  } catch {
    // Not configured (a preview with no keys): the app stays open.
    return null;
  }
  return async () => {
    const { data, error } = await admin.rpc("platform_maintenance_state");
    if (error) throw new Error(`maintenance read ${error.code}`);
    return data;
  };
}

function testScope(): boolean {
  return process.env.METALIRA_MAINTENANCE_TEST === "1" && !process.env.VERCEL;
}

export function currentMaintenance(): Promise<MaintenanceState> {
  return readMaintenance(loader(), Date.now(), testScope() ? 0 : undefined);
}

/**
 * The switch for this request: in the test build, only a browser with the test cookie sees it on.
 */
export async function maintenanceFor(cookie: string | undefined): Promise<MaintenanceState> {
  const state = await currentMaintenance();
  if (state.active && testScope() && cookie !== "1") {
    return { active: false, message: null, endsAt: null };
  }
  return state;
}

export { MAINTENANCE_TEST_COOKIE };
