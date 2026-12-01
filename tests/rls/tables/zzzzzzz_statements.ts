/**
 * Isolation registry for slice 6.4 (bank statement import): statement formats, imports and lines.
 * Each side's owner adds the company's first bank account (active at once during setup) and the
 * server's step is played with the secret key: the October fixture uploaded to the private bucket
 * and recorded by record_statement_import, which writes one row in each table. Signed-in roles
 * have no write grants (the functions write; guards keep rows as written), so every attack is
 * 42501.
 *
 * Its own file, named to sort after Phase 5's registries (docs/PHASE_6.md rules).
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { TableSpec } from "../helpers/registry";
import { OCTOBER_MAP, addActiveAccount, fixtureBytes, recordImport } from "../helpers/statements";
import type { Client } from "../helpers/supabase";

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

export const tables: TableSpec[] = [
  {
    ...base("statement_formats"),
    seed: async ({ admin, side }) => {
      const accountId = await addActiveAccount(admin, side);
      const { error } = await recordImport(
        admin,
        side.orgId,
        accountId,
        side.id,
        fixtureBytes("generic-october-2026.csv"),
      );
      if (error) throw new Error(`statement import: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      organisation_bank_account_id: randomUUID(),
      name: "Attack",
      kind: "generic",
      column_map: OCTOBER_MAP,
      created_by: randomUUID(),
    }),
    patch: { name: "Changed" },
  },
  {
    ...base("bank_statement_imports"),
    attackInsert: ({ victim }) => ({
      id: randomUUID(),
      organisation_id: victim.orgId,
      organisation_bank_account_id: randomUUID(),
      format_id: randomUUID(),
      file_path: "x",
      file_ext: "csv",
      size_bytes: 1,
      sha256: "0".repeat(64),
      period_from: "2026-10-01",
      period_to: "2026-10-31",
      lines_read: 1,
      credit_count: 1,
      credit_total_kobo: 1,
      debit_count: 0,
      debit_total_kobo: 0,
      inserted_count: 1,
      skipped_count: 0,
      suspected_count: 0,
      refused_count: 0,
      non_transaction_count: 0,
      balance_check: "none",
      imported_by: randomUUID(),
    }),
    patch: { lines_read: 2 },
  },
  {
    ...base("bank_statement_lines"),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      import_id: randomUUID(),
      organisation_bank_account_id: randomUUID(),
      position: 1,
      value_date: "2026-10-30",
      narration: "Attack",
      direction: "credit",
      amount_kobo: 1,
      occurrence: 1,
      line_hash: "0".repeat(64),
    }),
    patch: { status: "ignored" },
  },
];
