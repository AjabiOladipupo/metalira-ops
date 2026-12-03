/**
 * Reads every row of a query (slice 6.10). The API answers at most `max_rows` rows a request
 * (1,000 in supabase/config.toml and the hosted default, possibly fewer on a hosted project),
 * whatever `.limit()` asks for, so a read that must see everything (balances, credit, ageing, the
 * WHT tracker) pages through it.
 *
 * Keyset paging: each page asks for the rows after the last key seen, in the order of a unique
 * column (usually `id`), never by offset, so a row that changes or leaves the result between pages
 * can't make another row be skipped or read twice. A page shorter than asked for does not end the
 * read (a project's `max_rows` may be below the page size); only an empty page does.
 *
 * `maxRows` stops a runaway read: a read with more rows than that throws `TooManyRowsError` rather
 * than give a partial total. A read of exactly `maxRows` rows is complete and is returned.
 */

/** Rows asked for each request: the API's `max_rows`. */
export const API_MAX_ROWS = 1000;

/** The most rows one read returns before it refuses. */
export const READ_ALL_MAX_ROWS = 50_000;

export class TooManyRowsError extends Error {
  override name = "TooManyRowsError";
}

/** The message a screen shows when a read refused with `TooManyRowsError`. */
export const TOO_MANY_ROWS_MESSAGE =
  "There are more records here than this page can add up at once, so it shows no totals rather than wrong ones. Contact Metalira support.";

/** Orders keys as Postgres orders ids and ISO timestamps (code-point order, not locale). */
export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A Postgres timestamptz string as microseconds since the epoch (Date.parse keeps milliseconds). */
export function timestampMicros(ts: string): bigint {
  const m = /^(.+?:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(ts.replace(" ", "T"));
  if (!m) throw new RangeError(`Not a timestamp: ${ts}`);
  let zone = m[3] ?? "Z";
  if (/^[+-]\d{2}$/.test(zone)) zone += ":00";
  const ms = Date.parse(`${m[1]}${zone}`);
  if (Number.isNaN(ms)) throw new RangeError(`Not a timestamp: ${ts}`);
  return BigInt(ms) * 1000n + BigInt((m[2] ?? "").padEnd(6, "0").slice(0, 6));
}

/** Orders rows oldest first by a timestamptz, then by a unique key, as Postgres would. */
export function compareByTime(
  a: { at: string; key: string },
  b: { at: string; key: string },
): number {
  const d = timestampMicros(a.at) - timestampMicros(b.at);
  return d < 0n ? -1 : d > 0n ? 1 : compareKeys(a.key, b.key);
}

export type PageResult<T> = PromiseLike<{ data: T[] | null; error: { code: string } | null }>;

/**
 * `page(after, limit)` must return up to `limit` rows whose key is greater than `after` (all rows
 * when `after` is null), ordered by that key ascending; `keyOf` gives a row's key. The key must be
 * unique, as `id` is.
 */
export async function readAllPages<T>(
  page: (after: string | null, limit: number) => PageResult<T>,
  keyOf: (row: T) => string,
  options: { pageSize?: number; maxRows?: number } = {},
): Promise<{ data: T[]; error: { code: string } | null }> {
  const size = options.pageSize ?? API_MAX_ROWS;
  const max = options.maxRows ?? READ_ALL_MAX_ROWS;
  const rows: T[] = [];
  let after: string | null = null;
  for (;;) {
    const { data, error } = await page(after, size);
    if (error) return { data: rows, error };
    const got = data ?? [];
    if (got.length === 0) return { data: rows, error: null };
    rows.push(...got);
    if (rows.length > max) throw new TooManyRowsError(`More than ${max} rows to read`);
    const next = keyOf(got[got.length - 1]!);
    // A page function that ignores `after` would loop for ever; refuse instead.
    if (after !== null && next <= after) {
      throw new Error("readAllPages: the page function didn't move past the last key");
    }
    after = next;
  }
}
