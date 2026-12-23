import "server-only";

import { failedToday, type TodayList } from "@/lib/home/today";
import { createServerSupabase } from "@/lib/supabase/server";
import type { Say } from "@/lib/words";
import type { ManagerMembership } from "@/server/identity/active-org";
import type { getCompany } from "@/server/identity/company-data";

import { loadTodayList } from "./today";

/**
 * One person's "Needs you today" list for their active company, for Home (./page.ts) and for the
 * bell's panel on other pages (src/app/app/today/route.ts): the same reads as the signed-in
 * person under their own RLS, so the two never disagree about what someone may see. The caller
 * has resolved the session. Never throws: a list that can't start says so.
 */
export async function readTodayList(
  userId: string,
  active: ManagerMembership,
  company: NonNullable<Awaited<ReturnType<typeof getCompany>>>,
  words: () => Promise<Say>,
  /** Slice ML.1: how long each row may take; left out, as long as it needs. */
  limitMs?: number,
): Promise<TodayList> {
  try {
    const supabase = await createServerSupabase();
    return await loadTodayList({
      supabase,
      organisationId: active.organisationId,
      userId,
      access: active.access,
      modules: company.modules,
      payCycleStartDay: company.payCycleStartDay,
      payDay: company.payDay,
      say: await words(),
      limitMs,
    });
  } catch (e) {
    console.error(`home.today_read_failed: load ${e instanceof Error ? e.name : "unknown"}`);
    return failedToday();
  }
}
