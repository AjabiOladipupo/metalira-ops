/**
 * A small in-memory stand-in for the secret-key Supabase client (slice 11.14 tests): tables as
 * arrays of rows, the query-builder calls the morning email's code uses, `rpc` answered by
 * handlers, and `auth.admin.getUserById`. Anything it doesn't know fails the test loudly.
 */
export type Row = Record<string, unknown>;

export interface FakeAdminOptions {
  tables: Record<string, Row[]>;
  rpc?: Record<
    string,
    (args: Record<string, unknown>) => { data: unknown; error?: { code: string } | null }
  >;
  users?: Record<string, { email: string; confirmed?: boolean }>;
}

type Filter = (row: Row) => boolean;

function builder(rows: Row[]) {
  const filters: Filter[] = [];
  const orders: { column: string; ascending: boolean }[] = [];
  let max = Infinity;
  const run = () => {
    let out = rows.filter((r) => filters.every((f) => f(r)));
    for (const o of [...orders].reverse()) {
      out = [...out].sort((a, b) => {
        const x = String(a[o.column] ?? "");
        const y = String(b[o.column] ?? "");
        return o.ascending ? x.localeCompare(y) : y.localeCompare(x);
      });
    }
    return out.slice(0, max);
  };
  const api = {
    select: () => api,
    eq: (column: string, value: unknown) => (filters.push((r) => r[column] === value), api),
    in: (column: string, values: unknown[]) => (
      filters.push((r) => values.includes(r[column])),
      api
    ),
    not: (column: string) => (filters.push((r) => (r[column] ?? null) !== null), api),
    gt: (column: string, value: string) => (filters.push((r) => String(r[column]) > value), api),
    overlaps: (column: string, values: unknown[]) => (
      filters.push((r) => ((r[column] as unknown[]) ?? []).some((v) => values.includes(v))),
      api
    ),
    order: (column: string, opts?: { ascending?: boolean }) => (
      orders.push({ column, ascending: opts?.ascending ?? true }),
      api
    ),
    limit: (n: number) => ((max = n), api),
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    then: (resolve: (v: { data: Row[]; error: null }) => unknown) =>
      Promise.resolve({ data: run(), error: null }).then(resolve),
  };
  return api;
}

export function fakeAdmin(options: FakeAdminOptions) {
  const calls: { rpc: { name: string; args: Record<string, unknown> }[] } = { rpc: [] };
  const client = {
    from: (table: string) => {
      const rows = options.tables[table];
      if (!rows) throw new Error(`fake admin: unknown table ${table}`);
      return builder(rows);
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.rpc.push({ name, args });
      const handler = options.rpc?.[name];
      if (!handler) throw new Error(`fake admin: unknown rpc ${name}`);
      const result = handler(args);
      return { data: result.data, error: result.error ?? null };
    },
    auth: {
      admin: {
        getUserById: async (id: string) => {
          const u = options.users?.[id];
          return {
            data: {
              user: u
                ? {
                    email: u.email,
                    email_confirmed_at: u.confirmed === false ? null : "2026-01-01",
                  }
                : null,
            },
          };
        },
      },
    },
  };
  return { client, calls };
}
