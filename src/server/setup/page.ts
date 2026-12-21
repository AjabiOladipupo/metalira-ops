import "server-only";

import { cache } from "react";

import { hasAnyPack } from "@/lib/access";
import type { Checklist } from "@/lib/setup/checklist";
import { createServerSupabase } from "@/lib/supabase/server";
import { getActiveCompany } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";

import { SETUP_CHECKLIST_ROLES, loadSetupChecklist } from "./checklist";

/**
 * Render only (slice 11.5): reads the page session, so Server Actions and Route Handlers never
 * import it (tests/unit/identity/page-session-boundary.test.ts).
 *
 * The signed-in manager's setup checklist for this request (React cache), or null when there is
 * none to show. Never throws: a read that fails is logged and Home shows nothing in its place,
 * never an error and never a wait.
 */
export const getSetupChecklist = cache(async (): Promise<Checklist | null> => {
  try {
    const [session, company] = await Promise.all([getPageSession(), getActiveCompany()]);
    const active = session?.active;
    if (!session || !active || !company) return null;
    if (!hasAnyPack(active.access, SETUP_CHECKLIST_ROLES)) return null;
    const supabase = await createServerSupabase();
    return await loadSetupChecklist({
      supabase,
      organisationId: active.organisationId,
      userId: session.user.id,
      access: active.access,
      modules: company.modules,
    });
  } catch (e) {
    console.error(`setup.checklist_read_failed: ${e instanceof Error ? e.name : "unknown"}`);
    return null;
  }
});
