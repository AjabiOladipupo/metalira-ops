import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { SERVICE_TYPE_LABELS, SERVICE_TYPES } from "@/lib/rate-cards";
import type { Database } from "@/types/db";

/**
 * Reads for the deposit forms (Freelancer pack FP.5), under the person's own RLS: whether the
 * company is a services company (deposits are for those only), and the contracts a deposit can
 * be billed on (draft or live), with their client's name.
 */

type Client = SupabaseClient<Database>;

export type Option = { value: string; label: string };

export async function isServicesCompany(supabase: Client, organisationId: string) {
  const { data } = await supabase
    .from("organisations")
    .select("business_type")
    .eq("id", organisationId)
    .maybeSingle();
  return data?.business_type === "services";
}

const contractRow = z.object({
  id: z.uuid(),
  name: z.string(),
  status: z.string(),
  clients: z.object({ name: z.string() }).nullable(),
});

/** Draft and live contracts, by client then contract name. */
export async function loadDepositContracts(
  supabase: Client,
  organisationId: string,
): Promise<Option[]> {
  const { data, error } = await supabase
    .from("contracts")
    .select("id, name, status, clients(name)")
    .eq("organisation_id", organisationId)
    .in("status", ["draft", "active"])
    .limit(500);
  if (error) throw new Error(`Could not read contracts (${error.code})`);
  return (data ?? [])
    .map((raw) => contractRow.parse(raw))
    .map((c) => ({
      value: c.id,
      label: `${c.clients?.name ?? "Client"} · ${c.name}${c.status === "draft" ? " (draft)" : ""}`,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export const SERVICE_TYPE_OPTIONS: Option[] = SERVICE_TYPES.map((t) => ({
  value: t,
  label: SERVICE_TYPE_LABELS[t],
}));
