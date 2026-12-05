/**
 * Isolation registry for slice L2.14: the offboarding policy (notice during probation, dated
 * versions) and the insert-only record of each ending. Named so it loads after people.ts, whose
 * workers the seeds point at. worker_offboardings is written only by end_employment_with_notice,
 * so its seed writes with the secret key; members have no write grant on it at all, and read every
 * column but the two reasons (security review L1). The policy is written only through
 * set_offboarding_policy (money review L4), so members have no write grant on it either.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import type { Client } from "../helpers/supabase";

type OffboardingTable = "workers" | "offboarding_policies" | "worker_offboardings";

async function firstId(admin: Client, table: OffboardingTable, orgId: string): Promise<string> {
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
    table: "offboarding_policies",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const { error } = await admin.from("offboarding_policies").insert({
        organisation_id: side.orgId,
        probation_notice_days: 1,
        effective_from: "2020-01-01",
        effective_to: "2020-12-31",
      });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "offboarding_policies", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      probation_notice_days: 5,
      effective_from: "2099-01-01",
    }),
    patch: { effective_to: "2099-12-31" },
  },
  {
    table: "worker_offboardings",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const workerId = await firstId(admin, "workers", side.orgId);
      const { error } = await admin.from("worker_offboardings").insert({
        organisation_id: side.orgId,
        worker_id: workerId,
        end_date: "2020-03-31",
        notice_on: "2020-03-01",
        category: "other",
        reason: "Fixture ending",
        service_months: 2,
        preset_notice_days: 1,
        notice_days: 1,
        notice_ends_on: "2020-03-02",
        unworked_notice_days: 0,
        notice_outcome: "worked",
        final_pay_due_on: "2020-03-31",
      });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "worker_offboardings", side.orgId),
    // Members read every column but `reason` and `notice_reason` (security review L1).
    selectColumns: "id, organisation_id, worker_id, end_date, notice_outcome",
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      end_date: "2099-01-31",
      notice_on: "2099-01-01",
      category: "other",
      reason: "Attack ending",
      service_months: 0,
      preset_notice_days: 1,
      notice_days: 1,
      notice_ends_on: "2099-01-02",
      unworked_notice_days: 0,
      notice_outcome: "worked",
      final_pay_due_on: "2099-01-31",
    }),
    patch: { reason: "Changed" },
  },
];
