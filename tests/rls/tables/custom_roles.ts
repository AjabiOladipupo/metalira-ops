/**
 * Isolation registry for custom roles (slice CR.1). The table has no write grants until CR.3, so
 * rows are seeded as the database owner (postgres).
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

export const tables: TableSpec[] = [
  {
    table: "custom_roles",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      const db = await pgClient();
      try {
        await db.query(
          "insert into public.custom_roles (organisation_id, name, packs, areas) values ($1, $2, '{hr}', '{people,leave}')",
          [side.orgId, `Isolation ${randomUUID().slice(0, 8)}`],
        );
      } finally {
        await db.end();
      }
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("custom_roles")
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
      name: "Attack",
      packs: ["admin"],
    }),
    patch: { name: "Renamed" },
  },
];
