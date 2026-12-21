/**
 * Isolation registry for slice 11.11 (details links). Members hold no write grants on the table
 * (only the worker_details functions write it), so every attack is refused. Owner and HR of the
 * company read its links; the seed asks for a link as the company's owner.
 *
 * Named to sort after the setup checklist registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";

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
];
