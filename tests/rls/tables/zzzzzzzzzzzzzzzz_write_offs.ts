/**
 * Isolation registry for slice 13.7 (billing_write_offs). Rows are written only by the slice's own
 * functions (nobody holds a write grant) and the ENABLE ALWAYS guard refuses an update or a delete
 * (MLNRA). Seeds: one entry per company on a contract that started without rates, written as the
 * database owner with ordinary triggers off for the client and contract.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const seeded = new Map<string, { contract: string; row: string }>();

async function seedWriteOff(orgId: string, actor: string) {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const client = randomUUID();
    const contract = randomUUID();
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.clients (id, organisation_id, name) values ($1, $2, 'Write-off isolation client')`,
      [client, orgId],
    );
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
         start_date, go_live_date, billing_frequency, vat_applies, status, started_without_rates)
       values ($1, $2, $3, $4, 'Write-off isolation', 'manned_post', '2026-09-01', '2026-09-01',
         'monthly', true, 'ended', true)`,
      [contract, orgId, client, `WOF-${contract.slice(0, 6)}`],
    );
    const { rows } = await db.query<{ id: string }>(
      `insert into public.billing_write_offs (organisation_id, contract_id, from_date, to_date,
         reason, created_by)
       values ($1, $2, '2026-09-01', '2026-09-05', 'Isolation write-off', $3) returning id::text`,
      [orgId, contract, actor],
    );
    await db.query("commit");
    const out = { contract, row: rows[0]!.id };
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
    table: "billing_write_offs",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side: { orgId: string }) => side.orgId,
    seed: async ({ side }) => {
      await seedWriteOff(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedWriteOff(side.orgId, side.id)).row,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      contract_id: seeded.get(victim.orgId)?.contract,
      from_date: "2026-09-10",
      to_date: "2026-09-11",
      reason: "Attack write-off",
      created_by: attacker.id,
    }),
    patch: { reason: "Attack write-off" },
  },
];
