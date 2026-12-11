import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

/**
 * Reading a company's tables for the data exports (slice 9.2), always as the signed-in person
 * under their own row-level security: an export never carries a row their role can't read.
 *
 * `public.data_export_catalog()` names every public table with an `organisation_id` column, the
 * columns a member may be granted (never a hash, token, secret or password, never a raw PostGIS
 * value), its key, its CR.4 area and the columns that point at a worker. A new table therefore
 * joins the export without a code change.
 */

export interface ExportColumn {
  name: string;
  type: string;
}

export interface ExportTable {
  name: string;
  /** The CR.4 area it belongs to, or `company`: the folder in the ZIP. */
  area: string;
  columns: ExportColumn[];
  /** Primary key columns, for a stable order. */
  key: string[];
  /** Columns that point at a worker (`worker_id`, `reporter_worker_id`, …). */
  workerColumns: string[];
}

/** How many rows one read asks for (the Data API's own cap is 1,000). */
export const PAGE_ROWS = 1000;

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

export async function loadCatalog(supabase: SupabaseClient<Database>): Promise<ExportTable[]> {
  const { data, error } = await supabase.rpc("data_export_catalog");
  if (error) throw new Error(`Could not read the export catalog (${error.code})`);
  return (data ?? [])
    .filter((t) => IDENTIFIER.test(t.table_name))
    .map((t) => ({
      name: t.table_name,
      area: IDENTIFIER.test(t.area) ? t.area : "company",
      columns: ((t.columns ?? []) as unknown as ExportColumn[]).filter((c) =>
        IDENTIFIER.test(c.name),
      ),
      key: (t.key_columns ?? []).filter((k) => IDENTIFIER.test(k)),
      workerColumns: (t.worker_columns ?? []).filter((k) => IDENTIFIER.test(k)),
    }))
    .filter((t) => t.columns.length > 0);
}

/** Types read as text so no digit is lost on the way (kobo is bigint: rule 1). */
const AS_TEXT = /^(bigint|numeric|money)/;

/** The Data API select list: every column, big numbers cast to text. */
export function selectList(columns: readonly ExportColumn[]): string {
  return columns
    .map((c) => (AS_TEXT.test(c.type) ? `${c.name}:${c.name}::text` : c.name))
    .join(",");
}

export interface PageFilter {
  column: string;
  value: string;
}

/** The first and last `created_at` (or `at`) seen, for the README's date range. */
export interface RowStats {
  rows: number;
  first: string | null;
  last: string | null;
}

function stamp(row: Record<string, unknown>): string | null {
  const value = row.created_at ?? row.at ?? row.built_at ?? row.recorded_at ?? null;
  return typeof value === "string" ? value : null;
}

/**
 * The rows of one table matching every filter, a page at a time. With a single `id` key it reads
 * by key (`id > last`), so a large table costs the same per page; otherwise by offset, ordered by
 * the key (or every column when there is none). `stats` is updated as pages go by; `onError`
 * gets the error code of a failed read (the file then ends where it got to).
 */
export async function* tablePages(
  supabase: SupabaseClient<Database>,
  table: ExportTable,
  filters: readonly PageFilter[],
  stats: RowStats,
  shouldStop: () => boolean = () => false,
): AsyncGenerator<Record<string, unknown>[]> {
  const untyped = supabase as unknown as SupabaseClient;
  const select = selectList(table.columns);
  const byId = table.key.length === 1 && table.key[0] === "id";
  const order = table.key.length > 0 ? table.key : table.columns.map((c) => c.name);
  let after: string | null = null;
  let offset = 0;
  for (;;) {
    if (shouldStop()) return;
    let query = untyped.from(table.name).select(select);
    for (const f of filters) query = query.eq(f.column, f.value);
    if (byId) {
      if (after !== null) query = query.gt("id", after);
      query = query.order("id", { ascending: true }).limit(PAGE_ROWS);
    } else {
      for (const column of order) query = query.order(column, { ascending: true });
      query = query.range(offset, offset + PAGE_ROWS - 1);
    }
    const { data, error } = await query;
    if (error) throw new TableReadError(table.name, error.code ?? "unknown");
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    for (const row of rows) {
      stats.rows += 1;
      const at = stamp(row);
      if (at) {
        if (stats.first === null || at < stats.first) stats.first = at;
        if (stats.last === null || at > stats.last) stats.last = at;
      }
    }
    if (rows.length > 0) yield rows;
    if (rows.length < PAGE_ROWS) return;
    if (byId) after = String(rows[rows.length - 1]!.id);
    else offset += rows.length;
  }
}

/** A read the database refused or failed (the code only: never the query or the data). */
export class TableReadError extends Error {
  override name = "TableReadError";
  constructor(
    readonly table: string,
    readonly code: string,
  ) {
    super(`Could not read ${table} (${code})`);
  }
}
