import "server-only";

import { cache } from "react";

import type { TodayList } from "@/lib/home/today";
import { createServerSupabase } from "@/lib/supabase/server";
import { getActiveCompany } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";

import { loadTodayList } from "./today";

/**
 * Render only (slice 11.1): reads the page session, so Server Actions and Route Handlers never
 * import it (tests/unit/identity/page-session-boundary.test.ts).
 *
 * The signed-in manager's "Needs you today" list for this request (React cache: Home and the
 * top bar's bell share one read), or null when signed out or managing no company.
 */
export const getTodayList = cache(async (): Promise<TodayList | null> => {
  const [session, company] = await Promise.all([getPageSession(), getActiveCompany()]);
  const active = session?.active;
  if (!session || !active || !company) return null;
  const supabase = await createServerSupabase();
  return loadTodayList({
    supabase,
    organisationId: active.organisationId,
    userId: session.user.id,
    access: active.access,
    modules: company.modules,
    payCycleStartDay: company.payCycleStartDay,
    payDay: company.payDay,
  });
});
