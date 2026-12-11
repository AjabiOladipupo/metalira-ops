/**
 * A small in-memory stand-in for the Supabase client, enough for the data export's reads: `from`
 * with select, eq, neq, gt, in, is, order, limit, range and maybeSingle; `rpc` from a map; and
 * `storage.from(b).download/remove`. Records every rpc call so a test can prove what ran.
 */
type Row = Record<string, unknown>;

export interface FakeOptions {
  tables?: Record<string, Row[]>;
  rpc?: Record<string, (args: Record<string, unknown>) => { data: unknown; error: unknown }>;
  objects?: Record<string, Uint8Array>;
  /** Table names whose reads fail with this code. */
  failing?: Record<string, string>;
}

export function fakeSupabase(options: FakeOptions = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const removed: string[] = [];
  const reads: { table: string; select: string }[] = [];

  function query(table: string) {
    const filters: ((row: Row) => boolean)[] = [];
    const orders: string[] = [];
    let limit: number | null = null;
    let range: [number, number] | null = null;
    let select = "*";
    const run = () => {
      if (options.failing?.[table]) {
        return { data: null, error: { code: options.failing[table], message: "refused" } };
      }
      let rows = (options.tables?.[table] ?? []).filter((row) => filters.every((f) => f(row)));
      if (orders.length > 0) {
        rows = [...rows].sort((a, b) => {
          for (const column of orders) {
            const x = String(a[column] ?? "");
            const y = String(b[column] ?? "");
            if (x !== y) return x < y ? -1 : 1;
          }
          return 0;
        });
      }
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (limit !== null) rows = rows.slice(0, limit);
      // The select list's casts (`a:a::text`) keep the key `a`.
      if (select !== "*") {
        const keys = select.split(",").map((part) => part.split(":")[0]!.trim());
        rows = rows.map((row) => Object.fromEntries(keys.map((k) => [k, row[k] ?? null])));
      }
      return { data: rows, error: null };
    };
    const builder = {
      select(list: string) {
        select = list;
        reads.push({ table, select: list });
        return builder;
      },
      eq(column: string, value: unknown) {
        filters.push((row) => row[column] === value);
        return builder;
      },
      neq(column: string, value: unknown) {
        filters.push((row) => row[column] !== value);
        return builder;
      },
      gt(column: string, value: unknown) {
        filters.push((row) => String(row[column]) > String(value));
        return builder;
      },
      in(column: string, values: unknown[]) {
        filters.push((row) => values.includes(row[column]));
        return builder;
      },
      is(column: string, value: unknown) {
        filters.push((row) => (row[column] ?? null) === value);
        return builder;
      },
      overlaps() {
        return builder;
      },
      order(column: string) {
        orders.push(column);
        return builder;
      },
      limit(n: number) {
        limit = n;
        return builder;
      },
      range(from: number, to: number) {
        range = [from, to];
        return builder;
      },
      maybeSingle() {
        const result = run();
        const rows = (result.data ?? []) as Row[];
        return Promise.resolve({ data: rows[0] ?? null, error: result.error });
      },
      then<T>(resolve: (value: { data: unknown; error: unknown }) => T) {
        return Promise.resolve(run()).then(resolve);
      },
    };
    return builder;
  }

  const client = {
    from: (table: string) => query(table),
    rpc: (name: string, args: Record<string, unknown> = {}) => {
      calls.push({ name, args });
      const handler = options.rpc?.[name];
      return Promise.resolve(handler ? handler(args) : { data: null, error: null });
    },
    storage: {
      from: (bucket: string) => ({
        download: (name: string) => {
          const bytes = options.objects?.[`${bucket}/${name}`];
          return Promise.resolve(
            bytes
              ? { data: new Blob([bytes as unknown as ArrayBuffer]), error: null }
              : { data: null, error: { message: "not found" } },
          );
        },
        remove: (names: string[]) => {
          removed.push(...names.map((n) => `${bucket}/${n}`));
          return Promise.resolve({ data: [], error: null });
        },
      }),
    },
    auth: {
      admin: {
        getUserById: () => Promise.resolve({ data: { user: null }, error: null }),
      },
    },
  };
  return { client, calls, removed, reads };
}
