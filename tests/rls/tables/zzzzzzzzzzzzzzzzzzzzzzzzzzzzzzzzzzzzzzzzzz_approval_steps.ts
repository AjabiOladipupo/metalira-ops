/**
 * Isolation registry for slice 4.2a: the extra approval step. Written only by the database's own
 * function, so the seed writes as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

export const tables: TableSpec[] = [
  {
    table: "approval_extra_steps",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      const db = await pgClient();
      try {
        await db.query(
          `insert into public.approval_extra_steps
             (organisation_id, kind, seq, enabled, approver_role, set_by)
           values ($1, 'leave', 1, true, 'owner', $2)`,
          [side.orgId, side.id],
        );
      } finally {
        await db.end();
      }
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("approval_extra_steps")
        .select("id")
        .eq("organisation_id", side.orgId)
        .limit(1);
      if (error) throw new Error(error.message);
      return data![0]!.id;
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      kind: "leave",
      seq: 99,
      enabled: false,
      set_by: randomUUID(),
    }),
    patch: { enabled: false },
  },
];
