import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { toKobo, type Kobo } from "@/lib/money";
import type { Database } from "@/types/db";

/**
 * Reads for /app/collections/statements (slice 6.4), always with the signed-in user's own client
 * under RLS: owner, admin and finance read import summaries; only owner and finance read lines
 * (an admin's line reads come back empty). Amounts stay `bigint` kobo until the page formats them.
 */

type Client = SupabaseClient<Database>;

export interface AccountOption {
  id: string;
  label: string;
  status: "active" | "retired";
}

export async function loadStatementAccounts(
  supabase: Client,
  organisationId: string,
): Promise<AccountOption[]> {
  const { data, error } = await supabase
    .from("organisation_bank_accounts")
    .select("id, bank_name, bank_account_last4, status, created_at")
    .eq("organisation_id", organisationId)
    .in("status", ["active", "retired"])
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Could not read the bank accounts (${error.code})`);
  return (data ?? [])
    .map((a) => ({
      id: a.id,
      label: `${a.bank_name} ••••${a.bank_account_last4}`,
      status: a.status as "active" | "retired",
    }))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === "active" ? -1 : 1));
}

export interface RefusedRow {
  row: number;
  column: string | null;
  message: string;
}

export interface ImportSummary {
  id: string;
  accountId: string;
  fileExt: "csv" | "xlsx";
  periodFrom: string;
  periodTo: string;
  linesRead: number;
  creditCount: number;
  creditTotalKobo: Kobo;
  debitCount: number;
  debitTotalKobo: Kobo;
  inserted: number;
  skipped: number;
  suspected: number;
  refused: number;
  refusedRows: RefusedRow[];
  nonTransaction: number;
  openingBalanceKobo: Kobo | null;
  closingBalanceKobo: Kobo | null;
  balanceCheck: "ok" | "failed" | "none";
  /** Slice 6.4c: rows whose own balances didn't agree with their amount (up to 200). */
  balanceFailedRows: number[];
  importedByName: string;
  createdAt: string;
}

function refusedRowsOf(value: unknown): RefusedRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((r) => {
    if (typeof r !== "object" || r === null) return [];
    const row = Number((r as { row?: unknown }).row);
    const message = (r as { message?: unknown }).message;
    const column = (r as { column?: unknown }).column;
    if (!Number.isInteger(row) || typeof message !== "string") return [];
    return [{ row, message, column: typeof column === "string" ? column : null }];
  });
}

export async function loadStatementImports(
  supabase: Client,
  organisationId: string,
  limit = 50,
): Promise<ImportSummary[]> {
  const { data, error } = await supabase
    .from("bank_statement_imports")
    .select(
      "id, organisation_bank_account_id, file_ext, period_from, period_to, lines_read, credit_count, credit_total_kobo::text, debit_count, debit_total_kobo::text, inserted_count, skipped_count, suspected_count, refused_count, refused_rows, non_transaction_count, opening_balance_kobo::text, closing_balance_kobo::text, balance_check, balance_failed_rows, imported_by, created_at",
    )
    .eq("organisation_id", organisationId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Could not read the statement imports (${error.code})`);
  const rows = (data ?? []) as unknown as {
    id: string;
    organisation_bank_account_id: string;
    file_ext: "csv" | "xlsx";
    period_from: string;
    period_to: string;
    lines_read: number;
    credit_count: number;
    credit_total_kobo: string;
    debit_count: number;
    debit_total_kobo: string;
    inserted_count: number;
    skipped_count: number;
    suspected_count: number;
    refused_count: number;
    refused_rows: unknown;
    non_transaction_count: number;
    opening_balance_kobo: string | null;
    closing_balance_kobo: string | null;
    balance_check: "ok" | "failed" | "none";
    balance_failed_rows: number[] | null;
    imported_by: string;
    created_at: string;
  }[];
  const names = new Map<string, string>();
  const ids = [...new Set(rows.map((r) => r.imported_by))];
  if (ids.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", ids);
    for (const p of profiles ?? []) if (p.full_name) names.set(p.user_id, p.full_name);
  }
  return rows.map((r) => ({
    id: r.id,
    accountId: r.organisation_bank_account_id,
    fileExt: r.file_ext,
    periodFrom: r.period_from,
    periodTo: r.period_to,
    linesRead: r.lines_read,
    creditCount: r.credit_count,
    creditTotalKobo: toKobo(r.credit_total_kobo),
    debitCount: r.debit_count,
    debitTotalKobo: toKobo(r.debit_total_kobo),
    inserted: r.inserted_count,
    skipped: r.skipped_count,
    suspected: r.suspected_count,
    refused: r.refused_count,
    refusedRows: refusedRowsOf(r.refused_rows),
    nonTransaction: r.non_transaction_count,
    openingBalanceKobo: r.opening_balance_kobo === null ? null : toKobo(r.opening_balance_kobo),
    closingBalanceKobo: r.closing_balance_kobo === null ? null : toKobo(r.closing_balance_kobo),
    balanceCheck: r.balance_check,
    balanceFailedRows: r.balance_failed_rows ?? [],
    importedByName: names.get(r.imported_by) ?? "A former member",
    createdAt: r.created_at,
  }));
}

export type LineStatus = "new" | "suspected_duplicate" | "matched" | "ignored";
/** Slice 6.4c: a bank charge is never matched. */
export type LineKind = "transaction" | "bank_charge";

export interface StatementLine {
  id: string;
  importId: string;
  position: number;
  valueDate: string;
  narration: string;
  direction: "credit" | "debit";
  amountKobo: Kobo;
  balanceKobo: Kobo | null;
  bankReference: string | null;
  kind: LineKind;
  status: LineStatus;
  statusReason: string | null;
  duplicateOfLineId: string | null;
}

const LINE_COLUMNS =
  "id, import_id, position, part, kind, value_date, narration, direction, amount_kobo::text, balance_kobo::text, bank_reference, status, status_reason, duplicate_of_line_id";

type LineRow = {
  id: string;
  import_id: string;
  position: number;
  value_date: string;
  narration: string;
  direction: "credit" | "debit";
  amount_kobo: string;
  balance_kobo: string | null;
  bank_reference: string | null;
  kind: LineKind;
  status: LineStatus;
  status_reason: string | null;
  duplicate_of_line_id: string | null;
};

function lineOf(r: LineRow): StatementLine {
  return {
    id: r.id,
    importId: r.import_id,
    position: r.position,
    valueDate: r.value_date,
    narration: r.narration,
    direction: r.direction,
    amountKobo: toKobo(r.amount_kobo),
    balanceKobo: r.balance_kobo === null ? null : toKobo(r.balance_kobo),
    bankReference: r.bank_reference,
    kind: r.kind,
    status: r.status,
    statusReason: r.status_reason,
    duplicateOfLineId: r.duplicate_of_line_id,
  };
}

export const LINES_PAGE_SIZE = 50;

/** An import's lines, a page at a time; `kind` narrows them to bank charges (slice 6.4c). */
export async function loadImportLines(
  supabase: Client,
  organisationId: string,
  importId: string,
  page: number,
  kind?: LineKind,
): Promise<{ lines: StatementLine[]; total: number }> {
  const from = (page - 1) * LINES_PAGE_SIZE;
  let query = supabase
    .from("bank_statement_lines")
    .select(LINE_COLUMNS, { count: "exact" })
    .eq("organisation_id", organisationId)
    .eq("import_id", importId);
  if (kind) query = query.eq("kind", kind);
  const { data, error, count } = await query
    .order("position")
    // A split row's transaction (main) before its charge.
    .order("part", { ascending: false })
    .range(from, from + LINES_PAGE_SIZE - 1);
  if (error) throw new Error(`Could not read the statement lines (${error.code})`);
  return { lines: ((data ?? []) as unknown as LineRow[]).map(lineOf), total: count ?? 0 };
}

/**
 * The bank charges an import added (slice 6.4c): how many and their total, summed here in kobo
 * a page of 1,000 at a time (an import holds at most 20,000 lines).
 */
export async function loadImportCharges(
  supabase: Client,
  organisationId: string,
  importId: string,
): Promise<{ count: number; totalKobo: Kobo }> {
  let count = 0;
  let totalKobo: Kobo = 0n;
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await supabase
      .from("bank_statement_lines")
      .select("id, amount_kobo::text")
      .eq("organisation_id", organisationId)
      .eq("import_id", importId)
      .eq("kind", "bank_charge")
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error(`Could not read the bank charges (${error.code})`);
    const rows = (data ?? []) as unknown as { amount_kobo: string }[];
    for (const r of rows) {
      count += 1;
      totalKobo += toKobo(r.amount_kobo);
    }
    if (rows.length < 1000) break;
  }
  return { count, totalKobo };
}

export interface SuspectedDuplicate {
  line: StatementLine;
  earlier: (StatementLine & { importedAt: string | null }) | null;
}

export async function loadSuspectedDuplicates(
  supabase: Client,
  organisationId: string,
): Promise<SuspectedDuplicate[]> {
  const { data, error } = await supabase
    .from("bank_statement_lines")
    .select(LINE_COLUMNS)
    .eq("organisation_id", organisationId)
    .eq("status", "suspected_duplicate")
    .order("value_date")
    .limit(100);
  if (error) throw new Error(`Could not read the suspected duplicates (${error.code})`);
  const lines = ((data ?? []) as unknown as LineRow[]).map(lineOf);
  const earlierIds = [
    ...new Set(lines.flatMap((l) => (l.duplicateOfLineId ? [l.duplicateOfLineId] : []))),
  ];
  const earlier = new Map<string, StatementLine>();
  const importedAt = new Map<string, string>();
  if (earlierIds.length > 0) {
    const { data: rows, error: earlierError } = await supabase
      .from("bank_statement_lines")
      .select(LINE_COLUMNS)
      .eq("organisation_id", organisationId)
      .in("id", earlierIds);
    if (earlierError) throw new Error(`Could not read the earlier lines (${earlierError.code})`);
    for (const r of (rows ?? []) as unknown as LineRow[]) earlier.set(r.id, lineOf(r));
    const importIds = [...new Set([...earlier.values()].map((l) => l.importId))];
    if (importIds.length > 0) {
      const { data: imports } = await supabase
        .from("bank_statement_imports")
        .select("id, created_at")
        .eq("organisation_id", organisationId)
        .in("id", importIds);
      for (const i of imports ?? []) importedAt.set(i.id, i.created_at);
    }
  }
  return lines.map((line) => {
    const e = line.duplicateOfLineId ? earlier.get(line.duplicateOfLineId) : undefined;
    return {
      line,
      earlier: e ? { ...e, importedAt: importedAt.get(e.importId) ?? null } : null,
    };
  });
}

/**
 * Counts only (Lira groundwork; docs/PHASE_6.md "Lira groundwork"): imports, lines waiting,
 * suspected duplicates and ignored lines. No narration, amount by line or account number.
 */
export async function loadStatementSummary(
  supabase: Client,
  organisationId: string,
): Promise<{
  imports: number;
  lastImportedAt: string | null;
  linesNew: number;
  suspectedDuplicates: number;
  ignored: number;
}> {
  const head = { count: "exact" as const, head: true };
  const [imports, latest, fresh, suspected, ignored] = await Promise.all([
    supabase
      .from("bank_statement_imports")
      .select("id", head)
      .eq("organisation_id", organisationId),
    supabase
      .from("bank_statement_imports")
      .select("created_at")
      .eq("organisation_id", organisationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("bank_statement_lines")
      .select("id", head)
      .eq("organisation_id", organisationId)
      .eq("status", "new"),
    supabase
      .from("bank_statement_lines")
      .select("id", head)
      .eq("organisation_id", organisationId)
      .eq("status", "suspected_duplicate"),
    supabase
      .from("bank_statement_lines")
      .select("id", head)
      .eq("organisation_id", organisationId)
      .eq("status", "ignored"),
  ]);
  for (const r of [imports, latest, fresh, suspected, ignored]) {
    if (r.error) throw new Error(`Could not count the statement lines (${r.error.code})`);
  }
  return {
    imports: imports.count ?? 0,
    lastImportedAt: latest.data?.created_at ?? null,
    linesNew: fresh.count ?? 0,
    suspectedDuplicates: suspected.count ?? 0,
    ignored: ignored.count ?? 0,
  };
}
