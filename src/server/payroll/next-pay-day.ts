import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays } from "@/lib/dates";
import { pickPayPeriod, payPeriodsAround, type PayPeriod } from "@/lib/home/today";
import type { Database } from "@/types/db";

type Client = SupabaseClient<Database>;

/**
 * The pay period the company pays next, with its real pay day (slice 13.1 review M3): the pay date
 * on that period's own regular run when there is one, else the company's default. A released run's
 * period is done, so the next one counts. Someone who can't read runs (their own row-level
 * security) gets the default, and so does a failed read, logged by name.
 */
export async function loadNextPayPeriod(
  supabase: Client,
  organisationId: string,
  today: string,
  startDay: number,
  payDay: number,
  /** Slice ML.1: a failed read throws, for a caller that says it couldn't check. */
  strict = false,
): Promise<PayPeriod> {
  const periods = payPeriodsAround(today, startDay, payDay);
  const { data, error } = await supabase
    .from("payroll_runs")
    .select("period_start, pay_date, status")
    .eq("organisation_id", organisationId)
    .eq("kind", "regular")
    .neq("status", "reversed")
    .is("discarded_at", null)
    .in(
      "period_start",
      periods.map((p) => p.start),
    );
  if (error && strict) throw new Error(`Could not read the pay day (${error.code})`);
  if (error) console.error(`payroll.next_pay_day_failed: ${error.code}`);
  return pickPayPeriod(
    periods,
    today,
    (data ?? []).map((r) => ({
      start: r.period_start,
      payDate: r.pay_date,
      released: r.status === "released",
    })),
  );
}

/** How far back a pay day's run of weekends and holidays is looked for. */
const HOLIDAY_LOOKBACK_DAYS = 21;

/**
 * The company's own holidays in the days up to a pay day, for the last safe day for bank details.
 * A failed read leaves only weekends counted (logged by name).
 */
export async function loadHolidaysBefore(
  supabase: Client,
  organisationId: string,
  payDate: string,
  strict = false, // ML.1, as above
): Promise<string[]> {
  const days = Array.from({ length: HOLIDAY_LOOKBACK_DAYS }, (_, i) => addDays(payDate, -i));
  const { data, error } = await supabase
    .from("public_holidays")
    .select("holiday_date")
    .eq("organisation_id", organisationId)
    .is("removed_at", null)
    .in("holiday_date", days);
  if (error && strict) throw new Error(`Could not read the holidays (${error.code})`);
  if (error) console.error(`payroll.pay_day_holidays_failed: ${error.code}`);
  return (data ?? []).map((h) => h.holiday_date);
}
