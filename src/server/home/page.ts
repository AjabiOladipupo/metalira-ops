import "server-only";

import { cache } from "react";

import { failedToday, type TodayList } from "@/lib/home/today";
import { createServerSupabase } from "@/lib/supabase/server";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";

import { loadTodayList } from "./today";

/**
 * Render only (slice 11.1): reads the page session, so Server Actions and Route Handlers never
 * import it (tests/unit/identity/page-session-boundary.test.ts).
 *
 * The signed-in manager's "Needs you today" list for this request (React cache), or null when
 * signed out or managing no company. Only Home calls it: the top bar's bell takes Home's result
 * (src/components/shell/today-bell.tsx) so no other page runs the reads. Never throws.
 */
export const getTodayList = cache(async (): Promise<TodayList | null> => {
  let session: Awaited<ReturnType<typeof getPageSession>>;
  let company: Awaited<ReturnType<typeof getActiveCompany>>;
  try {
    [session, company] = await Promise.all([getPageSession(), getActiveCompany()]);
  } catch (e) {
    // Home says it couldn't check, never "all clear" and never a broken page.
    console.error(`home.today_read_failed: session ${e instanceof Error ? e.name : "unknown"}`);
    return failedToday();
  }
  const active = session?.active;
  if (!session || !active || !company) return null;
  try {
    const supabase = await createServerSupabase();
    return await loadTodayList({
      supabase,
      organisationId: active.organisationId,
      userId: session.user.id,
      access: active.access,
      modules: company.modules,
      payCycleStartDay: company.payCycleStartDay,
      payDay: company.payDay,
      say: await pageSay(),
    });
  } catch (e) {
    console.error(`home.today_read_failed: load ${e instanceof Error ? e.name : "unknown"}`);
    return failedToday();
  }
});
