/**
 * Slice 9.1, backup and restore drill, step 5 (docs/OPERATIONS.md): does the key the owner saved
 * decrypt the restored data? Run by 5-verify-key.ps1, which reads the key with hidden input and
 * passes it on standard input (never on the command line, in an environment variable or a file).
 *
 *   tsx scripts/restore-drill/verify-key.ts < key
 *
 * Reads ONE encrypted value from the RESTORE copy (RESTORE_DB_URL, which must carry the drill's
 * marker), read-only, over verify-full TLS with Supabase's CA: the first stored
 * bank account number, NIN or RSA PIN on `workers`, with its row's context. It refuses unless
 * PROD_DB_URL is set and names another database (restoreTargetProblem), so it never reads
 * production. It decrypts with the app's own code (src/server/ops/pii-key-check.ts) and prints
 * only "Key works: yes" or "Key works: no (<reason>)": never the key, the value or the ciphertext.
 */
import { readFileSync } from "node:fs";

import pg from "pg";

import {
  checkPiiKey,
  formatKeyCheck,
  type EncryptedSample,
} from "../../src/server/ops/pii-key-check";
import { isLoopback, parseDbUrl, restoreTargetProblem } from "./lib";

const SAMPLE_SQL = `
select organisation_id::text as org, id::text as row_id, col, encode(val, 'hex') as hex
from (
  select organisation_id, id, 'bank_account_enc' as col, bank_account_enc as val, 1 as o
  from public.workers where bank_account_enc is not null
  union all
  select organisation_id, id, 'nin_enc', nin_enc, 2 from public.workers where nin_enc is not null
  union all
  select organisation_id, id, 'rsa_pin_enc', rsa_pin_enc, 3 from public.workers where rsa_pin_enc is not null
) values_found
order by o, id
limit 1`;

function refuse(message: string): never {
  process.stderr.write(`REFUSED: ${message}\n`);
  process.exit(1);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  const text = Buffer.concat(chunks).toString("utf8").trim();
  for (const chunk of chunks) chunk.fill(0);
  return text;
}

/**
 * TLS as psql's verify-full: the server's certificate must chain to Supabase's CA (the file in
 * PGSSLROOTCERT) and name the host. No CA file means no connection, never a weaker one. Only a
 * local rehearsal stack (loopback) may go without TLS, with PGSSLMODE=disable.
 */
function tlsOptions(url: string): false | { ca: string; rejectUnauthorized: true } {
  const host = parseDbUrl(url)?.host ?? "";
  if (process.env.PGSSLMODE === "disable") {
    if (!isLoopback(host)) refuse("PGSSLMODE=disable is only for a local rehearsal.");
    return false;
  }
  const caFile = process.env.PGSSLROOTCERT ?? "";
  let ca = "";
  try {
    ca = caFile ? readFileSync(caFile, "utf8") : "";
  } catch {
    ca = "";
  }
  if (!/BEGIN CERTIFICATE/.test(ca)) {
    refuse(
      "Supabase's CA certificate was not found (PGSSLROOTCERT). Run 0-set-variables.ps1 again.",
    );
  }
  return { ca, rejectUnauthorized: true };
}

async function readSample(url: string): Promise<EncryptedSample | null> {
  // The password comes from PGPASSWORD, set by 5-verify-key.ps1 for this run only.
  const client = new pg.Client({
    connectionString: url,
    ssl: tlsOptions(url),
    application_name: "metalira-restore-drill",
  });
  await client.connect();
  try {
    await client.query("begin read only");
    const marker = await client.query<{ ok: boolean }>(
      "select to_regclass('restore_drill.marker') is not null as ok",
    );
    if (!marker.rows[0]?.ok)
      refuse("RESTORE_DB_URL has no restore-drill marker: it is not the copy.");
    const { rows } = await client.query<{ org: string; row_id: string; col: string; hex: string }>(
      SAMPLE_SQL,
    );
    await client.query("rollback");
    const row = rows[0];
    if (!row) return null;
    return {
      value: Buffer.from(row.hex, "hex"),
      ctx: { organisationId: row.org, table: "workers", column: row.col, rowId: row.row_id },
    };
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const prod = process.env.PROD_DB_URL ?? "";
  const restore = process.env.RESTORE_DB_URL ?? "";
  if (!prod) refuse("PROD_DB_URL is not set, so the copy can't be told apart from production.");
  if (!restore) refuse("RESTORE_DB_URL is not set in this PowerShell window.");
  const problem = restoreTargetProblem(prod, restore);
  if (problem) refuse(problem);

  const key = await readStdin();
  const sample = await readSample(restore);
  const result = checkPiiKey(key, sample);
  process.stdout.write(`${formatKeyCheck(result)}\n`);
  if (!result.works) process.exitCode = 3;
}

main().catch((error: unknown) => {
  // pg errors name the host at most, never the password; the key is not in scope here.
  process.stderr.write(`FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
