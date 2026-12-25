import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays } from "@/lib/dates";
import { nextPayPeriod, PAYROLL_DUE_WINDOW_DAYS, type PayPeriod } from "@/lib/home/today";
import { remindersFrom, type ReminderId } from "@/lib/reminders";
import type { Database } from "@/types/db";

type Client = SupabaseClient<Database>;

/**
 * The company's switched-on reminders (slice 4.5). Read apart from the company, so a deploy that
 * reaches production before the migration still loads: any failure reads as none on.
 */
export async function readReminders(
  supabase: Client,
  organisationId: string,
): Promise<ReadonlySet<ReminderId>> {
  try {
    const { data, error } = await supabase
      .from("organisations")
      .select("reminders_on")
      .eq("id", organisationId)
      .maybeSingle();
    return remindersFrom(error ? null : data?.reminders_on);
  } catch {
    return new Set();
  }
}

/**
 * The reminders that speak on Home: those switched on, none once an owner has closed the company.
 * A failed check reads as closed.
 */
export async function activeReminders(
  supabase: Client,
  organisationId: string,
): Promise<ReadonlySet<ReminderId>> {
  const on = await readReminders(supabase, organisationId);
  if (on.size === 0) return on;
  try {
    const { data, error } = await supabase.rpc("reminders_paused", {
      p_organisation_id: organisationId,
    });
    return error || data ? new Set() : on;
  } catch {
    return new Set();
  }
}

/**
 * The pay period whose pay day is within the Home window and whose regular run isn't released,
 * else null: when the two "before pay day" reminders speak.
 */
export async function payWindow(
  supabase: Client,
  organisationId: string,
  today: string,
  payCycleStartDay: number,
  payDay: number,
): Promise<PayPeriod | null> {
  const period = nextPayPeriod(today, payCycleStartDay, payDay);
  if (period.payDate > addDays(today, PAYROLL_DUE_WINDOW_DAYS)) return null;
  const { data, error } = await supabase
    .from("payroll_runs")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("kind", "regular")
    .eq("period_start", period.start)
    .eq("status", "released")
    .limit(1);
  if (error) throw new Error(`Could not read payroll runs (${error.code})`);
  return data && data.length > 0 ? null : period;
}
