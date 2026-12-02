/**
 * Isolation registry for slice 6.9 (payroll payout debits). Each side already has a released run
 * with its bank file (zz_payslip_documents.ts) and a company account with an imported statement
 * (zzzzzzz_statements.ts). Here a statement with a debit equal to that file's total is imported
 * with the secret key, and the side's owner confirms the match through confirm_payout_match,
 * which writes one row per item. Signed-in roles have no write grants (the functions write; the
 * guard keeps rows as written), so every attack is 42501.
 *
 * Named to sort after the statements registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { statementCsv } from "../helpers/payout-matches";
import { recordImport } from "../helpers/statements";
import type { Client } from "../helpers/supabase";

async function firstId(admin: Client, orgId: string): Promise<string> {
  const { data, error } = await admin
    .from("payout_item_matches")
    .select("id")
    .eq("organisation_id", orgId)
    .limit(1)
    .single();
  if (error) throw new Error(`payout_item_matches: ${error.message}`);
  return data.id;
}

export const tables: TableSpec[] = [
  {
    table: "payout_item_matches",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      const { data: runs } = await admin
        .from("payroll_runs")
        .select("id")
        .eq("organisation_id", side.orgId)
        .eq("status", "released");
      const { data: batches, error } = await admin
        .from("payout_batches")
        .select("id, total_kobo, run_id")
        .eq("organisation_id", side.orgId)
        .eq("status", "active")
        .in(
          "run_id",
          (runs ?? []).map((r) => r.id),
        )
        .limit(1);
      if (error) throw new Error(`payout batch: ${error.message}`);
      const batch = batches?.[0];
      if (!batch) throw new Error("payout batch: no released bank file for this side");
      const { data: account } = await admin
        .from("organisation_bank_accounts")
        .select("id")
        .eq("organisation_id", side.orgId)
        .eq("status", "active")
        .limit(1)
        .single();
      if (!account) throw new Error("payout matches: no company account");
      const made = await recordImport(
        admin,
        side.orgId,
        account.id,
        side.id,
        statementCsv([{ narration: "BULK TRF SALARY RLS", debitKobo: BigInt(batch.total_kobo) }]),
      );
      if (made.error) throw new Error(`statement import: ${made.error.message}`);
      const { data: line } = await admin
        .from("bank_statement_lines")
        .select("id")
        .eq("import_id", made.importId)
        .single();
      const confirmed = await side.client.rpc("confirm_payout_match", {
        p_organisation_id: side.orgId,
        p_line_id: line!.id,
        p_basis: "batch_total",
        p_target_id: batch.id,
        p_reason: "Isolation seed",
      });
      if (confirmed.error) throw new Error(`payout match: ${confirmed.error.message}`);
    },
    rowOf: ({ admin, side }) => firstId(admin, side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      group_id: randomUUID(),
      entry: "match",
      basis: "outside_file",
      value_date: "2026-10-25",
      run_id: randomUUID(),
      batch_id: randomUUID(),
      payout_item_id: randomUUID(),
      amount_kobo: 1,
      confirmation: "person",
      actor_id: randomUUID(),
      reason: "Attack",
    }),
    patch: { reason: "Changed" },
  },
];
