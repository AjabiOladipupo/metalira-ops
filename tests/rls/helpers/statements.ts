/**
 * Slice 6.4 seeding for the RLS suite: a company's first bank account (an owner alone during
 * setup, so it is active at once; GTBank ending 4410), and a statement import recorded with the
 * secret key exactly as the server does after reading the file (the object uploaded to the
 * private bucket first, the lines parsed with the fixture's column map).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { statementColumnMapSchema, type StatementColumnMap } from "@/lib/billing/statement-format";
import { accountNumberEndings, parseStatementRows } from "@/lib/billing/statement-parse";
import { decodeCsvBytes, parseCsv } from "@/server/people/import/csv";
import type { Json } from "@/types/db";

import { makeLookup } from "./bank-lookup";
import type { Client, TenantUser } from "./supabase";

export const STATEMENTS_BUCKET = "bank-statements";

export function fixtureBytes(name: string): Buffer {
  return readFileSync(
    fileURLToPath(new URL(`../../../fixtures/statements/${name}`, import.meta.url)),
  );
}

export const OCTOBER_MAP: StatementColumnMap = statementColumnMapSchema.parse(
  (
    JSON.parse(fixtureBytes("generic-october-2026.expected.json").toString("utf8")) as {
      column_map: unknown;
    }
  ).column_map,
);

/**
 * The company's first account: active at once (owner, setup unfinished), raised with an account
 * name lookup made for the owner by the server (slice 2.3b), as the screen does. Returns its id.
 */
export async function addActiveAccount(
  admin: Client,
  owner: TenantUser,
  last4 = "4410",
): Promise<string> {
  const lookup = await makeLookup(admin, {
    orgId: owner.orgId,
    userId: owner.id,
    purpose: "company_bank",
    last4,
  });
  const { data, error } = await owner.client.rpc("request_org_bank_account", {
    p_organisation_id: owner.orgId,
    p_id: randomUUID(),
    p_bank_name: "GTBank",
    p_account_name: "Adebayo Facility Services Ltd",
    p_bank_account_enc: `\\x${randomBytes(40).toString("hex")}`,
    p_bank_account_last4: last4,
    p_bank_code: lookup.bankCode,
    p_bank_lookup_id: lookup.id,
    p_bank_account_digest: lookup.digest,
    p_name_check: "match",
  });
  if (error) throw new Error(`account: ${error.message}`);
  const made = data?.[0];
  if (!made || made.status !== "active") {
    throw new Error(`account is ${made?.status ?? "missing"}, not active`);
  }
  return made.id;
}

/** The lines and summary as importStatementSpec sends them, from CSV bytes. */
export function statementPayload(bytes: Buffer, map: StatementColumnMap = OCTOBER_MAP) {
  const parsed = parseCsv(decodeCsvBytes(bytes));
  if (!parsed.ok) throw new Error("fixture did not parse");
  const out = parseStatementRows(parsed.rows, map);
  if (!out.ok) throw new Error(out.message);
  const s = out.statement;
  return {
    endings: accountNumberEndings(parsed.rows, map.headerRow),
    summary: {
      opening_balance_kobo: s.openingBalanceKobo?.toString() ?? null,
      closing_balance_kobo: s.closingBalanceKobo?.toString() ?? null,
      refused_count: s.refusedCount,
      refused_rows: s.refused,
      non_transaction_count: s.nonTransactionRows.length,
    },
    lines: s.lines.map((l) => ({
      position: l.row,
      value_date: l.valueDate,
      narration: l.narration,
      direction: l.direction,
      amount_kobo: l.amountKobo.toString(),
      balance_kobo: l.balanceKobo?.toString() ?? null,
      bank_reference: l.bankReference,
    })),
  };
}

/** Uploads CSV bytes to the import's path with the secret key, as the browser would. */
export async function uploadStatement(
  admin: Client,
  orgId: string,
  accountId: string,
  bytes: Buffer,
): Promise<{ importId: string; path: string }> {
  const importId = randomUUID();
  const path = `${orgId}/${accountId}/${importId}.csv`;
  const { error } = await admin.storage
    .from(STATEMENTS_BUCKET)
    .upload(path, bytes, { contentType: "text/csv" });
  if (error) throw new Error(`upload: ${error.message}`);
  return { importId, path };
}

/** Records an import of CSV bytes with the secret key, naming `actorId`. Returns the rpc result. */
export async function recordImport(
  admin: Client,
  orgId: string,
  accountId: string,
  actorId: string,
  bytes: Buffer,
  over: { last4?: string | null; map?: StatementColumnMap } = {},
) {
  const { importId } = await uploadStatement(admin, orgId, accountId, bytes);
  const payload = statementPayload(bytes, over.map);
  const result = await admin.rpc("record_statement_import", {
    p_organisation_id: orgId,
    p_account_id: accountId,
    p_import_id: importId,
    p_actor: actorId,
    p_file_ext: "csv",
    p_size_bytes: bytes.length,
    p_sha256: createHash("sha256").update(bytes).digest("hex"),
    p_format: {
      name: "Mapped columns",
      kind: "generic",
      template_id: null,
      column_map: (over.map ?? OCTOBER_MAP) as unknown as Json,
    },
    p_summary: {
      ...payload.summary,
      file_account_last4: over.last4 === undefined ? (payload.endings[0] ?? null) : over.last4,
    } as unknown as Json,
    p_lines: payload.lines as unknown as Json,
  });
  return { importId, ...result };
}
