import "server-only";

import { createAdminSupabase } from "@/server/supabase/admin";
import { errorSummary } from "@/lib/observability/scrub";

/**
 * Daily (the bank-detail-changes cron route): self-onboarding submissions nobody decided within
 * 14 days are cancelled and their personal data cleared (slice U.4, security review L4), and so
 * are details an employee sent through a details link that nobody reviewed in that time (slice
 * 11.11). Never throws; returns how many it closed, or 0 for a part that failed (logged by code).
 */
export async function expireOnboardingSubmissions(): Promise<number> {
  const admin = createAdminSupabase();
  let closed = 0;
  try {
    const { data, error } = await admin.rpc("expire_self_onboarding_submissions");
    if (error) throw new Error(error.code);
    closed += data ?? 0;
  } catch (error) {
    console.error("onboarding.expire_failed:", errorSummary(error));
  }
  try {
    const { data, error } = await admin.rpc("expire_worker_detail_links");
    if (error) throw new Error(error.code);
    closed += data ?? 0;
  } catch (error) {
    console.error("details_link.expire_failed:", errorSummary(error));
  }
  return closed;
}
