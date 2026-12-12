import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

/**
 * Whether the company is read-only for its subscription (slice 9.4), for the paused actions the
 * database's write guard can't see: client emails sent from the server (the contract welcome) and
 * Lira cards confirmed after the account went read-only (review L2), and receipts the daily job
 * would retry (review L9). Read with the member's own client (`my_subscription_status`) or the
 * secret key (the table). Fails open on a read error: the database guards still hold.
 */
export async function subscriptionReadOnly(
  client: SupabaseClient<Database>,
  organisationId: string,
  how: "member" | "server" = "member",
): Promise<boolean> {
  if (how === "server") {
    const { data } = await client
      .from("company_subscriptions")
      .select("status")
      .eq("organisation_id", organisationId)
      .maybeSingle();
    return data?.status === "read_only";
  }
  const { data } = await client.rpc("my_subscription_status", {
    p_organisation_id: organisationId,
  });
  return data?.[0]?.status === "read_only";
}
