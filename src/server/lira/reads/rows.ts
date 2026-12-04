import "server-only";

import { readAllPages, type PageResult } from "@/server/supabase/read-all";

/**
 * Reading rows for the L2.10 reads (docs/LIRA.md "L2.10 More reads"): every row, never the
 * first 1,000 only (slice 6.10), and long id lists in chunks so the query string stays short.
 * Always with the person's own client; errors carry the table name and code, never row data.
 */

export class LiraReadError extends Error {
  constructor(what: string, code: string | undefined) {
    super(`Could not read ${what} (${code ?? "unknown"})`);
    this.name = "LiraReadError";
  }
}

export const ID_CHUNK = 100;

export function chunked<T>(list: readonly T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Every row of a keyset-paged read; throws `LiraReadError` naming `what` on an error. */
export async function allRows<T extends { id: string }>(
  what: string,
  page: (after: string | null, limit: number) => PageResult<T>,
): Promise<T[]> {
  const { data, error } = await readAllPages(page, (r) => r.id);
  if (error) throw new LiraReadError(what, error.code);
  return data;
}

/** Every row for a list of ids (or other keys), `ID_CHUNK` at a time. */
export async function allRowsFor<T extends { id: string }>(
  what: string,
  keys: readonly string[],
  page: (keys: string[], after: string | null, limit: number) => PageResult<T>,
): Promise<T[]> {
  const unique = [...new Set(keys)];
  const parts = await Promise.all(
    chunked(unique).map((part) => allRows(what, (after, limit) => page(part, after, limit))),
  );
  return parts.flat();
}
