/**
 * Isolation registry for slice 5.3a: the headcount plan. Written only by the database's own function,
 * so the seed writes as the database owner, with Headcount plan on.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

export const tables: TableSpec[] = [
  {
    table: "headcount_plan_entries",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      const db = await pgClient();
      try {
        await db.query("update public.organisations set headcount_enabled = true where id = $1", [
          side.orgId,
        ]);
        await db.query(
          `insert into public.headcount_plan_entries (organisation_id, site_id, from_month, planned)
           values ($1, $2, '2027-01-01', 3)`,
          [side.orgId, randomUUID()],
        );
      } finally {
        await db.end();
      }
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("headcount_plan_entries")
        .select("id")
        .eq("organisation_id", side.orgId)
        .limit(1);
      if (error || !data?.[0]) throw new Error("fixture row not found in headcount_plan_entries");
      return data[0].id;
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      site_id: randomUUID(),
      from_month: "2027-02-01",
      planned: 1,
    }),
    patch: { planned: 99 },
  },
];
