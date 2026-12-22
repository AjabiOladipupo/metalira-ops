/**
 * Isolation registry for slice 5.9a (the tax adviser's engine records): opening balances, relief
 * declarations, their proofs and verifications, and NHF numbers. Each side's owner writes through
 * the SQL functions (the proof with the secret key, as the server does); signed-in roles have no
 * write grants and the rows are insert-only, so every attack is refused.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { TableSpec } from "../helpers/registry";
import { addPayrollWorker } from "../helpers/payroll";
import { reliefChecker, verifyRelief } from "../helpers/reliefs";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(admin: Client, table: string, orgId: string): Promise<string> {
  const { data, error } = await (admin as unknown as SupabaseClient)
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .limit(1)
    .single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return (data as { id: string }).id;
}

const base = (table: string) => ({
  table,
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
  rowOf: ({ admin, side }: { admin: Client; side: { orgId: string } }) =>
    firstId(admin, table, side.orgId),
});

/** The same day of the next month (a pay cycle starts on day 1 to 28). */
function addMonth(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
}

export const tables: TableSpec[] = [
  {
    ...base("payroll_opening_balances"),
    seed: async ({ admin, side }) => {
      const { workerId } = await addPayrollWorker(admin, side.orgId);
      const { error } = await side.client.rpc("record_payroll_opening_balance", {
        p_organisation_id: side.orgId,
        p_worker_id: workerId,
        p_tax_year: 2026,
        p_as_of_month: "2026-08-01",
        p_gross_kobo: "96000000",
        p_chargeable_kobo: "88320000",
        p_paye_kobo: "5248000",
        p_pension_kobo: "7680000",
        p_reason: "Isolation seed",
      });
      if (error) throw new Error(`payroll_opening_balances: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      tax_year: 2026,
      as_of_month: "2026-08-01",
      ytd_gross_kobo: 1,
      ytd_chargeable_kobo: 1,
      ytd_paye_kobo: 0,
      ytd_pension_kobo: 0,
      reason: "Attack",
      created_by: randomUUID(),
    }),
    patch: { ytd_paye_kobo: 0 },
  },
  {
    ...base("payroll_relief_declarations"),
    seed: async ({ admin, side }) => {
      const { workerId } = await addPayrollWorker(admin, side.orgId);
      // A second person verifies (MLYA7), then leaves the company again, so the isolation suite's
      // membership checks see only the owner.
      const checker = await reliefChecker(admin, side.orgId);
      await verifyRelief(
        admin,
        { client: side.client, userId: side.id },
        checker,
        side.orgId,
        workerId,
        "rent",
        36_000_000n,
      );
      const left = await admin
        .from("memberships")
        .delete()
        .eq("organisation_id", side.orgId)
        .eq("user_id", checker.userId);
      if (left.error) throw new Error(`relief checker: ${left.error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      tax_year: 2026,
      kind: "rent",
      annual_amount_kobo: 1,
      reason: "Attack",
      created_by: randomUUID(),
    }),
    patch: { annual_amount_kobo: 0 },
  },
  {
    ...base("payroll_relief_proofs"),
    attackInsert: ({ victim }) => ({
      id: randomUUID(),
      organisation_id: victim.orgId,
      declaration_id: randomUUID(),
      worker_id: randomUUID(),
      document_kind: "other",
      file_ext: "pdf",
      mime_type: "application/pdf",
      size_bytes: 10,
      sha256: "0".repeat(64),
      storage_path: "x",
      checked_by: randomUUID(),
    }),
    patch: { document_kind: "other" },
  },
  {
    ...base("payroll_relief_verifications"),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      declaration_id: randomUUID(),
      worker_id: randomUUID(),
      decision: "verified",
      created_by: randomUUID(),
    }),
    patch: { note: "Changed" },
  },
  {
    ...base("payroll_nhf_numbers"),
    seed: async ({ admin, side }) => {
      const { workerId } = await addPayrollWorker(admin, side.orgId);
      const { error } = await side.client.rpc("set_payroll_nhf_number", {
        p_organisation_id: side.orgId,
        p_worker_id: workerId,
        p_id: randomUUID(),
        // Stands in for the server's ciphertext (the database never sees the number).
        p_nhf_number_enc: `\\x${randomBytes(48).toString("hex")}`,
        p_last4: "0042",
        p_reason: "Isolation seed",
      });
      if (error) throw new Error(`payroll_nhf_numbers: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      nhf_number_last4: "9999",
      reason: "Attack",
      created_by: randomUUID(),
    }),
    patch: { reason: "Changed" },
  },
  {
    ...base("payroll_itf_turnover"),
    seed: async ({ side }) => {
      const { error } = await side.client.rpc("set_itf_turnover_flag", {
        p_organisation_id: side.orgId,
        p_value: true,
        p_effective_from: "2026-01-01",
        p_reason: "Isolation seed",
      });
      if (error) throw new Error(`payroll_itf_turnover: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      over_50m: true,
      effective_from: "2026-01-01",
      reason: "Attack",
      created_by: randomUUID(),
    }),
    patch: { over_50m: false },
  },
  // Slice L2.19 (employment lawyer, 4 Dec 2026): the rotation deduction clause.
  {
    ...base("payroll_rotation_clause"),
    seed: async ({ side }) => {
      const { error } = await side.client.rpc("set_rotation_clause", {
        p_organisation_id: side.orgId,
        p_confirmed: true,
        p_effective_from: "2026-01-01",
      });
      if (error) throw new Error(`payroll_rotation_clause: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      confirmed: true,
      effective_from: "2026-01-01",
      statement: "Attack",
      created_by: randomUUID(),
    }),
    patch: { confirmed: false },
  },
  // Slice 12.9: who clocks in. "On" for a category nobody has, so no other seed changes.
  {
    ...base("attendance_settings"),
    seed: async ({ side }) => {
      const { error } = await side.client.rpc("set_attendance", {
        p_organisation_id: side.orgId,
        p_scope: "category",
        p_target: "board",
        p_attendance: "on",
        p_effective_from: new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(
          new Date(),
        ),
      });
      if (error) throw new Error(`attendance_settings: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      version: 9_999,
      scope: "category",
      category: "intern",
      attendance: "off",
      effective_from: "2026-12-01",
      created_by: randomUUID(),
    }),
    patch: { attendance: "off" },
  },
  // Slice 12.7: how working days count at an office. A year from now, so no seeded run is reached.
  {
    ...base("office_pay_rules"),
    seed: async ({ admin, side }) => {
      const { data: site, error: siteError } = await admin
        .from("sites")
        .insert({
          organisation_id: side.orgId,
          kind: "office",
          name: `Rota office ${randomUUID().slice(0, 6)}`,
        })
        .select("id")
        .single();
      if (siteError) throw new Error(`office_pay_rules site: ${siteError.message}`);
      const { data, error: periodError } = await side.client.rpc("payroll_period", {
        p_organisation_id: side.orgId,
        p_date: new Date().toISOString().slice(0, 10),
      });
      if (periodError || !data?.[0]) throw new Error(`payroll_period: ${periodError?.message}`);
      const { error } = await side.client.rpc("set_office_pay_rule", {
        p_organisation_id: side.orgId,
        p_site_id: site.id,
        p_follows: "rota",
        p_effective_from: addMonth(data[0].period_start),
        p_no_approver_known: true,
      });
      if (error) throw new Error(`office_pay_rules: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      site_id: randomUUID(),
      version: 9_999,
      follows: "rota",
      effective_from: "2026-12-20",
      created_by: randomUUID(),
    }),
    patch: { follows: "usual" },
  },
  // Slice 12.7: someone on their usual days for this pay cycle, though their place follows the rota.
  {
    ...base("rota_pay_exceptions"),
    seed: async ({ admin, side }) => {
      const { workerId } = await addPayrollWorker(admin, side.orgId);
      const db = await pgClient();
      try {
        await db.query(
          `insert into public.rota_pay_exceptions
             (organisation_id, worker_id, period_start, version, usual_days, reason, created_by)
           values ($1, $2, '2025-01-20', 1, true, 'Isolation seed', $3)`,
          [side.orgId, workerId, randomUUID()],
        );
      } finally {
        await db.end();
      }
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      period_start: "2025-01-20",
      version: 9_999,
      usual_days: true,
      reason: "Attack",
      created_by: randomUUID(),
    }),
    patch: { usual_days: false },
  },
  // Slice 12.4: people not paid through payroll.
  {
    ...base("worker_pay_exclusions"),
    seed: async ({ admin, side }) => {
      const { workerId } = await addPayrollWorker(admin, side.orgId);
      const { data, error: periodError } = await side.client.rpc("payroll_period", {
        p_organisation_id: side.orgId,
        p_date: new Date().toISOString().slice(0, 10),
      });
      if (periodError || !data?.[0]) throw new Error(`payroll_period: ${periodError?.message}`);
      const { error } = await side.client.rpc("set_worker_pay_exclusion", {
        p_organisation_id: side.orgId,
        p_worker_id: workerId,
        p_excluded: true,
        // The next cycle, so no other seed's run is in the way.
        p_effective_from: addMonth(data[0].period_start),
        p_reason: "Isolation seed",
      });
      if (error) throw new Error(`worker_pay_exclusions: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      version: 1,
      excluded: true,
      effective_from: "2026-01-20",
      reason: "Attack",
      created_by: randomUUID(),
    }),
    patch: { reason: "Attack" },
  },
  // Its settlements need a run approved without someone, so the table's owner writes the row.
  {
    ...base("worker_pay_settlements"),
    seed: async ({ admin, side }) => {
      const { workerId } = await addPayrollWorker(admin, side.orgId);
      const db = await pgClient();
      try {
        await db.query(
          `insert into public.worker_pay_settlements (organisation_id, worker_id, days, reason, created_by)
           values ($1, $2, array[date '2026-01-20'], 'Isolation seed', $3)`,
          [side.orgId, workerId, randomUUID()],
        );
      } finally {
        await db.end();
      }
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      days: ["2026-01-20"],
      reason: "Attack",
      created_by: randomUUID(),
    }),
    patch: { reason: "Attack" },
  },
  // Slice 12.10: which leave days with no shift were working days. Its leave needs a type and a
  // roster, so the owner writes the row with triggers off.
  {
    ...base("leave_day_answers"),
    seed: async ({ admin, side }) => {
      const { workerId } = await addPayrollWorker(admin, side.orgId);
      const db = await pgClient();
      try {
        await db.query("begin");
        await db.query("set local session_replication_role = replica");
        await db.query(
          `insert into public.leave_day_answers (organisation_id, worker_id, leave_request_id, version,
             days, working, reason, created_by)
           values ($1, $2, $3, 1, array[date '2026-10-06'], array[date '2026-10-06'],
             'Isolation seed', $4)`,
          [side.orgId, workerId, randomUUID(), randomUUID()],
        );
        await db.query("commit");
      } finally {
        await db.end();
      }
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      leave_request_id: randomUUID(),
      version: 1,
      days: ["2026-10-06"],
      working: [],
      reason: "Attack",
      created_by: randomUUID(),
    }),
    patch: { reason: "Attack" },
  },
];
