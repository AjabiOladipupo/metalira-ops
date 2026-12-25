/** Isolation registry for slice 4.4a: saved report layouts. */
import type { TableSpec } from "../helpers/registry";

export const tables: TableSpec[] = [
  {
    table: "saved_reports",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      // The secret key only reads layouts; the company's owner saves one.
      const { error } = await side.client.from("saved_reports").insert({
        organisation_id: side.orgId,
        name: "Hours last month",
        source: "days",
        columns: ["name", "worked_minutes"],
      });
      if (error) throw new Error(error.message);
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("saved_reports")
        .select("id")
        .eq("organisation_id", side.orgId)
        .limit(1);
      if (error || !data?.[0]) throw new Error("fixture row not found in saved_reports");
      return data[0].id;
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Theirs",
      source: "people",
      columns: ["name"],
    }),
    patch: { name: "Changed" },
  },
];
