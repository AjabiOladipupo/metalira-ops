import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { RateCardVersion } from "@/lib/rate-cards";
import { normaliseKeyPart, STANDARD_BAND } from "@/lib/rate-cards";
import type { Database } from "@/types/db";

/**
 * Reads for recorded jobs (slice 6.1), with the signed-in user's own client so RLS decides who
 * sees them (Work Units: owner, admin, finance, ops_manager).
 */

type Client = SupabaseClient<Database>;

export interface RecordedJob {
  id: string;
  workDate: string;
  siteId: string;
  role: string;
  band: string;
  quantity: number;
  description: string;
  status: "approved" | "cancelled";
  cancelReason: string | null;
}

/** A contract's recorded jobs, newest first (up to 200). */
export async function loadContractJobs(
  supabase: Client,
  organisationId: string,
  contractId: string,
): Promise<RecordedJob[]> {
  const { data, error } = await supabase
    .from("work_units")
    .select(
      "id, work_date, site_id, rate_role, rate_band, quantity, description, status, cancel_reason",
    )
    .eq("organisation_id", organisationId)
    .eq("contract_id", contractId)
    .eq("kind", "job")
    .order("work_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`Couldn't read recorded jobs: ${error.message}`);
  return (data ?? []).map((row) => ({
    id: row.id,
    workDate: row.work_date,
    siteId: row.site_id,
    role: row.rate_role ?? "",
    band: row.rate_band ?? STANDARD_BAND,
    quantity: row.quantity ?? 0,
    description: row.description ?? "",
    status: row.status === "cancelled" ? "cancelled" : "approved",
    cancelReason: row.cancel_reason,
  }));
}

export interface JobRateOption {
  /** "role\tband", what the form sends. */
  value: string;
  label: string;
}

/** The job rate keys on any version of the contract's rate card, each once. */
export function jobRateOptions(versions: readonly RateCardVersion[]): JobRateOption[] {
  const seen = new Map<string, JobRateOption>();
  for (const version of [...versions].reverse()) {
    for (const line of version.lines) {
      if (line.unit !== "job") continue;
      const key = `${normaliseKeyPart(line.role)}|${normaliseKeyPart(line.band) || STANDARD_BAND}`;
      if (seen.has(key)) continue;
      const band = normaliseKeyPart(line.band) === STANDARD_BAND ? "" : ` · ${line.band}`;
      seen.set(key, { value: `${line.role}\t${line.band}`, label: `${line.role}${band}` });
    }
  }
  return [...seen.values()];
}

/** People to name as having done the job: current workers, by name (up to 500). */
export async function loadJobWorkers(
  supabase: Client,
  organisationId: string,
): Promise<{ value: string; label: string }[]> {
  const { data, error } = await supabase
    .from("workers")
    .select("id, first_name, last_name, staff_id")
    .eq("organisation_id", organisationId)
    .is("end_date", null)
    .order("first_name")
    .order("last_name")
    .limit(500);
  if (error) return [];
  return (data ?? []).map((w) => ({
    value: w.id,
    label: `${w.first_name} ${w.last_name}${w.staff_id ? ` · ${w.staff_id}` : ""}`,
  }));
}
