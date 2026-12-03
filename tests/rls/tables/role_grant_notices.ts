/**
 * Isolation registry for the owners' sensitive-grant outbox (slice CR.2 review M1). Rows are
 * written only by the memberships trigger, so they are seeded as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

export const tables: TableSpec[] = [
  {
    table: "role_grant_notices",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      const db = await pgClient();
      try {
        await db.query(
          "insert into public.role_grant_notices (organisation_id, member_user_id, pack) values ($1, $2, 'finance')",
          [side.orgId, randomUUID()],
        );
      } finally {
        await db.end();
      }
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("role_grant_notices")
        .select("id")
        .eq("organisation_id", side.orgId)
        .order("created_at")
        .limit(1)
        .single();
      if (error) throw new Error(error.message);
      return data.id;
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      member_user_id: randomUUID(),
      pack: "finance",
    }),
    patch: { notified_at: new Date().toISOString() },
  },
];
