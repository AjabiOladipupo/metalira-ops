/**
 * Isolation registry for slice 6.0 (VAT rates, numbering, billing settings). Signed-in roles have
 * no write grants on these tables (their functions write), so every attack is 42501. Seeds: the
 * secret key gives each company its first VAT version (ensure_vat_rate) and a settings row; a
 * number is given as the database owner through private.next_billing_number (nobody else can
 * write billing_sequences).
 */
import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function idOf(
  admin: Client,
  table: "vat_rates" | "billing_sequences" | "billing_settings",
  orgId: string,
): Promise<string> {
  const { data, error } = await admin
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .order("created_at")
    .limit(1)
    .single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id;
}

export const tables: TableSpec[] = [
  {
    table: "vat_rates",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      const { error } = await admin.rpc("ensure_vat_rate", { p_organisation_id: side.orgId });
      if (error) throw new Error(`vat_rates: ${error.message}`);
    },
    rowOf: ({ admin, side }) => idOf(admin, "vat_rates", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      rate_bps: 0,
      effective_from: "2099-01-01",
      reason: "Hijack",
    }),
    patch: { reason: "Hijacked" },
  },
  {
    table: "billing_sequences",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      const db = await pgClient();
      try {
        await db.query("select private.next_billing_number($1, 'receipt')", [side.orgId]);
      } finally {
        await db.end();
      }
    },
    rowOf: ({ admin, side }) => idOf(admin, "billing_sequences", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      kind: "credit_note",
      next_value: 1,
    }),
    patch: { next_value: 999 },
  },
  {
    table: "billing_settings",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      const { error } = await admin
        .from("billing_settings")
        .insert({ organisation_id: side.orgId });
      if (error) throw new Error(`billing_settings: ${error.message}`);
    },
    rowOf: ({ admin, side }) => idOf(admin, "billing_settings", side.orgId),
    attackInsert: ({ victim }) => ({ organisation_id: victim.orgId, reminders_enabled: false }),
    patch: { reminders_enabled: false },
  },
];
