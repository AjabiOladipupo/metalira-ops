/**
 * Isolation registry for slice 11.11 (details links). Members hold no write grants on the table
 * (only the worker_details functions write it), so every attack is refused. Owner and HR of the
 * company read its links; the seed asks for a link as the company's owner.
 *
 * Named to sort after the setup checklist registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

export const tables: TableSpec[] = [
  {
    table: "worker_detail_links",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side, admin }) => {
      // Only the functions write links: the company's owner asks for one for a new employee.
      const worker = await admin
        .from("workers")
        .insert({
          organisation_id: side.orgId,
          staff_id: `SDR-${randomUUID().slice(0, 8)}`,
          first_name: "Isolation",
          last_name: "Details",
          employment_type: "permanent",
          start_date: "2025-01-06",
        })
        .select("id")
        .single();
      if (worker.error) throw new Error(worker.error.message);
      const { error } = await side.client.rpc("create_worker_details_link", {
        p_organisation_id: side.orgId,
        p_worker_id: worker.data.id,
        p_sections: ["bank"],
        p_delivery: "copy",
      });
      if (error) throw new Error(error.message);
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("worker_detail_links")
        .select("id")
        .eq("organisation_id", side.orgId)
        .order("created_at")
        .limit(1)
        .single();
      if (error) throw new Error(error.message);
      return data.id;
    },
    attackInsert: ({ attacker, victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      sections: ["bank"],
      check_kind: "phone",
      delivery: "copy",
      token_hash: "b".repeat(64),
      issued_by: attacker.id,
      created_by: attacker.id,
    }),
    patch: { status: "cancelled" },
  },
  {
    // Review M1: where a bank change that came from a details link came from. Written only by
    // apply_worker_details; the seed writes one row as the database owner on a change it adds.
    table: "bank_change_link_origins",
    key: "change_id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedOrigin(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedOrigin(side.orgId, side.id)).changeId,
    attackInsert: ({ attacker, victim }) => ({
      change_id: randomUUID(),
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      link_id: randomUUID(),
      issued_by: attacker.id,
      reviewed_by: randomUUID(),
    }),
    patch: { typed_account_name: "Changed" },
  },
];

interface SeededOrigin {
  changeId: string;
}

const seeded = new Map<string, Promise<SeededOrigin>>();

function seedOrigin(orgId: string, actor: string): Promise<SeededOrigin> {
  let promise = seeded.get(orgId);
  if (!promise) {
    promise = (async () => {
      const db = await pgClient();
      try {
        const worker = randomUUID();
        const link = randomUUID();
        const change = randomUUID();
        const reviewer = randomUUID();
        await db.query(
          `insert into public.workers (id, organisation_id, staff_id, first_name, last_name,
             employment_type, start_date)
           values ($1, $2, $3, 'Isolation', 'Origin', 'permanent', '2025-01-06')`,
          [worker, orgId, `SDO-${worker.slice(0, 8)}`],
        );
        // A submitted link, then a pending bank change by someone else, as a reviewer would raise.
        await db.query(
          `insert into public.worker_detail_links (id, organisation_id, worker_id, sections, check_kind,
             delivery, token_hash, issued_by, created_by)
           values ($1, $2, $3, array['bank'], 'staff_id', 'copy', $4, $5, $5)`,
          [link, orgId, worker, randomUUID().replaceAll("-", "").repeat(2), actor],
        );
        await db.query(
          `insert into public.bank_detail_changes (id, organisation_id, worker_id, bank_name,
             account_name, bank_account_enc, bank_account_last4, requested_by, name_check)
           values ($1, $2, $3, 'GTBank (Guaranty Trust Bank)', 'Isolation Origin',
             decode('00', 'hex'), '6789', $4, 'not_checked')`,
          [change, orgId, worker, reviewer],
        );
        await db.query(
          `insert into public.bank_change_link_origins (change_id, organisation_id, worker_id, link_id,
             issued_by, reviewed_by, typed_account_name)
           values ($1, $2, $3, $4, $5, $6, 'Isolation Origin')`,
          [change, orgId, worker, link, actor, reviewer],
        );
        return { changeId: change };
      } finally {
        await db.end();
      }
    })();
    seeded.set(orgId, promise);
  }
  return promise;
}
