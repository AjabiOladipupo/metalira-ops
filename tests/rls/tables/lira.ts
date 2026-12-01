/** Isolation registry for Lira's usage ledger (Lira stage 1, slice L1.1). */
import { createHash } from "node:crypto";

import type { TableSpec } from "../helpers/registry";

export const tables: TableSpec[] = [
  {
    table: "lira_usage",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      // Rows are written only by lira_begin_question, as a manager of a company with Lira on.
      const on = await side.client.rpc("set_company_lira", {
        p_organisation_id: side.orgId,
        p_enabled: true,
      });
      if (on.error) throw new Error(on.error.message);
      const { error } = await side.client.rpc("lira_begin_question", {
        p_organisation_id: side.orgId,
        p_model: "test/model",
        p_finish_hash: createHash("sha256").update("seed", "utf8").digest("hex"),
      });
      if (error) throw new Error(error.message);
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("lira_usage")
        .select("id")
        .eq("organisation_id", side.orgId)
        .limit(1)
        .single();
      if (error) throw new Error(error.message);
      return data.id;
    },
    attackInsert: ({ attacker, victim }) => ({
      organisation_id: victim.orgId,
      user_id: attacker.id,
      status: "answered",
    }),
    patch: { status: "failed" },
  },
];
