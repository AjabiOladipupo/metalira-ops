/** Isolation registry for slice 4.3b: a limited manager's branches. */
import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

export const tables: TableSpec[] = [
  {
    table: "manager_branches",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      // No new member (the membership tests count them): the owner's own row holds a branch, which
      // does nothing, since only an operations manager can be limited.
      const db = await pgClient();
      try {
        await db.query(
          `insert into public.manager_branches (organisation_id, membership_id, site_id)
           select m.organisation_id, m.id, s.id
           from public.memberships m join public.sites s on s.organisation_id = m.organisation_id
           where m.organisation_id = $1 and m.user_id = $2 limit 1`,
          [side.orgId, side.id],
        );
      } finally {
        await db.end();
      }
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("manager_branches")
        .select("id")
        .eq("organisation_id", side.orgId)
        .limit(1);
      if (error || !data?.[0]) throw new Error("fixture row not found in manager_branches");
      return data[0].id;
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      membership_id: "00000000-0000-4000-8000-000000000001",
      site_id: "00000000-0000-4000-8000-000000000002",
    }),
    patch: { created_at: "2020-01-01T00:00:00Z" },
  },
];
