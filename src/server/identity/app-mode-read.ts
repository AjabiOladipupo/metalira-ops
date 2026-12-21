import "server-only";

import { appModeOf, type AppMode } from "@/lib/app-mode";
import type { createServerSupabase } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createServerSupabase>>;

/**
 * The company's Simple or Full mode (slice 11.8), read on its own and never allowed to fail the
 * page. It is a separate select, not part of the company read, so a deploy that reaches
 * production before the migration (no `app_mode` column yet) still loads every company: any
 * error, a missing row or an unknown value reads as Full, the side that hides nothing.
 */
export async function readAppMode(supabase: Supabase, organisationId: string): Promise<AppMode> {
  try {
    const { data, error } = await supabase
      .from("organisations")
      .select("app_mode")
      .eq("id", organisationId)
      .maybeSingle();
    if (error) return "full";
    return appModeOf(data?.app_mode);
  } catch {
    return "full";
  }
}
