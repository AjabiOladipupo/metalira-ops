/**
 * Isolation registry for slice 7.4 (contract_rebill_terms). Rows are written only by
 * set_contract_rebill_terms (members hold no write grants), and the ENABLE ALWAYS guard refuses
 * any insert outside it, an update or a delete (MLRB1), so every attack is refused. Seeds: one
 * version per company on a draft contract, written as the database owner inside the function's
 * flag (ordinary triggers off for the client and contract; the guard still runs).
 *
 * Named to sort after the materials registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const seeded = new Map<string, { contract: string; terms: string }>();

async function seedTerms(orgId: string, actor: string) {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const client = randomUUID();
    const contract = randomUUID();
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.clients (id, organisation_id, name) values ($1, $2, 'Rebill isolation client')`,
      [client, orgId],
    );
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
         start_date, go_live_date, billing_frequency, vat_applies, status)
       values ($1, $2, $3, $4, 'Rebill isolation FM', 'fixed_monthly', '2026-09-01', '2026-09-01',
         'monthly', true, 'draft')`,
      [contract, orgId, client, `RBL-${contract.slice(0, 6)}`],
    );
    await db.query("set local session_replication_role = origin");
    await db.query("select set_config('metalira.rebill_terms_write', 'on', true)");
    const { rows } = await db.query<{ id: string }>(
      `insert into public.contract_rebill_terms (organisation_id, contract_id, effective_from,
         markup_bps, rebill_materials, reason, created_by)
       values ($1, $2, '2026-09-01', 1000, true, 'Isolation terms', $3) returning id::text`,
      [orgId, contract, actor],
    );
    await db.query("commit");
    const out = { contract, terms: rows[0]!.id };
    seeded.set(orgId, out);
    return out;
  } catch (error) {
    await db.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "contract_rebill_terms",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side: { orgId: string }) => side.orgId,
    seed: async ({ side }) => {
      await seedTerms(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedTerms(side.orgId, side.id)).terms,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      contract_id: seeded.get(victim.orgId)?.contract,
      effective_from: "2026-12-01",
      markup_bps: 10000,
      rebill_materials: true,
      reason: "Attack terms",
      created_by: attacker.id,
    }),
    patch: { markup_bps: 10000 },
  },
];
