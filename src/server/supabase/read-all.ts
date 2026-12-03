/**
 * Reads every row of a query in pages (slice 6.10). The API answers at most `max_rows` rows a
 * request (1,000, supabase/config.toml and the hosted default), whatever `.limit()` asks for, so
 * a read that must see everything (ageing, balances) pages with `.range()` until a short page.
 * The query must have a total, stable order (end it with a unique column) or rows can repeat or
 * be skipped between pages. `maxRows` stops a runaway read: past it, the read refuses rather than
 * show a partial total.
 */

/** Rows per request: the API's `max_rows`. */
export const API_MAX_ROWS = 1000;

export class TooManyRowsError extends Error {
  override name = "TooManyRowsError";
}

export async function readAllPages<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { code: string } | null }>,
  options: { pageSize?: number; maxRows?: number } = {},
): Promise<{ data: T[]; error: { code: string } | null }> {
  const size = options.pageSize ?? API_MAX_ROWS;
  const max = options.maxRows ?? 50_000;
  const rows: T[] = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) return { data: rows, error };
    const got = data ?? [];
    rows.push(...got);
    if (got.length < size) return { data: rows, error: null };
    if (rows.length >= max) {
      throw new TooManyRowsError(`More than ${max} rows to read`);
    }
  }
}
