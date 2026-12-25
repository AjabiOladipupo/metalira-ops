/** Isolation registry for slice 4.3a: saved groups. */
import type { TableSpec } from "../helpers/registry";

export const tables: TableSpec[] = [
  {
    table: "people_groups",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      // The secret key only reads groups; the company's owner makes one.
      const { error } = await side.client
        .from("people_groups")
        .insert({ organisation_id: side.orgId, name: "Cashiers", job_titles: ["Cashier"] });
      if (error) throw new Error(error.message);
      void admin;
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("people_groups")
        .select("id")
        .eq("organisation_id", side.orgId)
        .limit(1);
      if (error || !data?.[0]) throw new Error("fixture row not found in people_groups");
      return data[0].id;
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Theirs",
      job_titles: ["Cashier"],
    }),
    patch: { name: "Changed" },
  },
];
