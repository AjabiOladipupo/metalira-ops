/**
 * Isolation registry for slice L2.18: probation presets, employees' probations and the
 * insert-only decisions. Named so it loads after people.ts, whose workers the seeds point at.
 * worker_probations is written only by the database (a trigger on workers), so its seed writes
 * with the secret key; members have no write grant on it at all.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import type { Client } from "../helpers/supabase";

type ProbationTable = "workers" | "probation_policies" | "worker_probations";

async function firstId(admin: Client, table: ProbationTable, orgId: string): Promise<string> {
  const { data, error } = await admin
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .order("id")
    .limit(1);
  if (error) throw new Error(error.message);
  const id = data?.[0]?.id;
  if (!id) throw new Error(`fixture row not found in ${table}`);
  return id;
}

const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    table: "probation_policies",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const { error } = await admin.from("probation_policies").insert({
        organisation_id: side.orgId,
        preset: "three_months",
        months: 3,
        effective_from: "2020-01-01",
        effective_to: "2020-12-31",
      });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "probation_policies", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      preset: "none",
      effective_from: "2099-01-01",
    }),
    patch: { effective_to: "2099-12-31" },
  },
  {
    table: "worker_probations",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const [workerId, policyId] = await Promise.all([
        firstId(admin, "workers", side.orgId),
        firstId(admin, "probation_policies", side.orgId),
      ]);
      const { error } = await admin.from("worker_probations").insert({
        organisation_id: side.orgId,
        worker_id: workerId,
        policy_id: policyId,
        months: 3,
        starts_on: "2020-01-06",
        ends_on: "2020-04-05",
      });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "worker_probations", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      policy_id: randomUUID(),
      months: 3,
      starts_on: "2099-01-01",
      ends_on: "2099-03-31",
    }),
    patch: { ends_on: "2099-12-31" },
  },
  {
    table: "probation_decisions",
    ...byOrg,
    // No member reads the note column (owner and HR read notes through probation_decision_notes).
    selectColumns: "id, organisation_id, probation_id, worker_id, decision, decided_on",
    seed: async ({ admin, side }) => {
      const probationId = await firstId(admin, "worker_probations", side.orgId);
      const { data: probation, error: readError } = await admin
        .from("worker_probations")
        .select("worker_id")
        .eq("id", probationId)
        .single();
      if (readError) throw new Error(readError.message);
      const { error } = await admin.from("probation_decisions").insert({
        organisation_id: side.orgId,
        probation_id: probationId,
        worker_id: probation.worker_id,
        decision: "confirmed",
        note: "Settled in well",
        decided_on: "2020-04-01",
      });
      if (error) throw new Error(error.message);
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("probation_decisions")
        .select("id")
        .eq("organisation_id", side.orgId)
        .order("id")
        .limit(1);
      if (error) throw new Error(error.message);
      const id = data?.[0]?.id;
      if (!id) throw new Error("fixture row not found in probation_decisions");
      return id;
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      probation_id: randomUUID(),
      worker_id: randomUUID(),
      decision: "confirmed",
    }),
    patch: { note: "Changed" },
  },
];
