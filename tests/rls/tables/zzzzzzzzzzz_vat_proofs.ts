/**
 * Isolation registry for slice AC.1 (proof of VAT withheld: proofs, their items and voids). Each
 * side already has an allocation (zzzzzzzzz_payments.ts). One row of each is written as the
 * database owner inside the functions' flag (the ENABLE ALWAYS guards still run). Signed-in roles
 * have no write grants, so every attack is refused.
 *
 * Named to sort after the credit notes registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  proof: string;
  item: string;
  void: string;
}

const seeded = new Map<string, Seeded>();

async function seedProofs(orgId: string): Promise<Seeded> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const { rows: allocations } = await db.query<{ id: string; client_id: string }>(
      `select id::text, client_id::text from public.payment_allocations
       where organisation_id = $1 and entry = 'allocation' limit 1`,
      [orgId],
    );
    const allocation = allocations[0];
    if (!allocation) throw new Error("VAT proofs: no allocation for this side");
    const owner = await db.query<{ user_id: string }>(
      `select user_id::text from public.memberships where organisation_id = $1 and role = 'owner' limit 1`,
      [orgId],
    );
    const actor = owner.rows[0]!.user_id;
    const ids: Seeded = { proof: randomUUID(), item: randomUUID(), void: randomUUID() };
    await db.query("begin");
    await db.query("select set_config('metalira.credit_note_write', 'seed', true)");
    await db.query(
      `insert into public.vat_withholding_proofs (id, organisation_id, client_id, kind, reference,
         issued_on, amount_kobo, recorded_by)
       values ($1, $2, $3, 'schedule', 'VAT-ISOLATION', current_date, 1, $4)`,
      [ids.proof, orgId, allocation.client_id, actor],
    );
    await db.query(
      `insert into public.vat_withholding_proof_items (id, organisation_id, proof_id, client_id,
         allocation_id, vat_kobo)
       values ($1, $2, $3, $4, $5, 0)`,
      [ids.item, orgId, ids.proof, allocation.client_id, allocation.id],
    );
    await db.query(
      `insert into public.vat_withholding_proof_voids (id, organisation_id, proof_id, reason,
         voided_by)
       values ($1, $2, $3, 'Isolation seed', $4)`,
      [ids.void, orgId, ids.proof, actor],
    );
    await db.query("commit");
    seeded.set(orgId, ids);
    return ids;
  } catch (error) {
    await db.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await db.end();
  }
}

const spec = (
  table: string,
  pick: (s: Seeded) => string,
  attackInsert: TableSpec["attackInsert"],
  patch: Record<string, unknown>,
  seed = false,
): TableSpec => ({
  table,
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side) => side.orgId,
  ...(seed
    ? {
        seed: async ({ side }) => {
          await seedProofs(side.orgId);
        },
      }
    : {}),
  rowOf: async ({ side }) => pick(await seedProofs(side.orgId)),
  attackInsert,
  patch,
});

export const tables: TableSpec[] = [
  spec(
    "vat_withholding_proofs",
    (s) => s.proof,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      client_id: randomUUID(),
      kind: "schedule",
      reference: "VAT-HIJACK",
      issued_on: "2026-12-04",
      amount_kobo: 1,
      recorded_by: victim.id,
    }),
    { reference: "Changed" },
    true,
  ),
  spec(
    "vat_withholding_proof_items",
    (s) => s.item,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      proof_id: randomUUID(),
      client_id: randomUUID(),
      allocation_id: randomUUID(),
      vat_kobo: 1,
    }),
    { vat_kobo: 2 },
  ),
  spec(
    "vat_withholding_proof_voids",
    (s) => s.void,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      proof_id: randomUUID(),
      reason: "Hijack",
      voided_by: victim.id,
    }),
    { reason: "Changed" },
  ),
];
