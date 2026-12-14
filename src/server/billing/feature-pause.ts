import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { PlatformFeature } from "@/lib/admin/features";
import type { Database } from "@/types/db";

/**
 * Slice AP.4 (review M1, L1): whether Metalira support paused a feature for the company, for the
 * server's own sends the database's choke points don't see in time (the contract welcome after
 * activation, the receipts the daily job retries). Read with the member's own client
 * (`my_paused_features`) or the secret key (`feature_paused_for`). Fails open on a read error:
 * the database's guards still hold.
 */
export async function featurePaused(
  client: SupabaseClient<Database>,
  organisationId: string,
  feature: PlatformFeature,
  how: "member" | "server" = "member",
): Promise<boolean> {
  if (how === "server") {
    const { data, error } = await client.rpc("feature_paused_for", {
      p_organisation_id: organisationId,
      p_feature: feature,
    });
    return !error && data === true;
  }
  const { data, error } = await client.rpc("my_paused_features", {
    p_organisation_id: organisationId,
  });
  return !error && Array.isArray(data) && data.includes(feature);
}
