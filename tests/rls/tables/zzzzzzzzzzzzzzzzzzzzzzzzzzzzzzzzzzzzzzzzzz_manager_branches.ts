/** Isolation registry for slice 4.3b: a limited manager's branches. */
import type { TableSpec } from "../helpers/registry";
import { createTestUser, pgClient } from "../helpers/supabase";

export const tables: TableSpec[] = [
  {
    table: "manager_branches",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      const manager = await createTestUser("branch-seed");
      const db = await pgClient();
      try {
        const member = await db.query<{ id: string }>(
          `insert into public.memberships (organisation_id, user_id, role)
           values ($1, $2, 'ops_manager') returning id`,
          [side.orgId, manager.id],
        );
        const site = await db.query<{ id: string }>(
          "select id from public.sites where organisation_id = $1 limit 1",
          [side.orgId],
        );
        await db.query("select private.set_branch_limit($1, $2, true, $3)", [
          side.orgId,
          member.rows[0]!.id,
          [site.rows[0]!.id],
        ]);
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
