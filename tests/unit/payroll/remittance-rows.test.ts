/**
 * Slice L2.12 (money re-review L-c): the remittance reads behind the accountant pack and the
 * remittances screen page through the API's 1,000-row cap, so a company with more than 1,000
 * remittances, voids or payments never loses rows silently, and a failed page throws.
 */
import { describe, expect, it } from "vitest";

import { readRemittanceRows } from "@/server/payroll/remittance-data";

type Row = Record<string, unknown> & { id: string };

/**
 * A fake Supabase client over in-memory tables. Like the API, it answers at most `cap` rows a
 * request whatever `.limit()` asks for, and applies eq, in, gt and order on id.
 */
function fakeClient(tables: Record<string, Row[]>, options: { cap?: number; fail?: string } = {}) {
  const cap = options.cap ?? 1000;
  const requests: Record<string, number> = {};
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let limit = Infinity;
    const q = {
      select: () => q,
      eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), q),
      in: (col: string, vs: readonly unknown[]) => (filters.push((r) => vs.includes(r[col])), q),
      gt: (col: string, v: string) => (filters.push((r) => String(r[col]) > v), q),
      order: () => q,
      limit: (n: number) => ((limit = n), q),
      then: (
        resolve: (v: { data: Row[] | null; error: { code: string } | null }) => unknown,
        reject?: (e: unknown) => unknown,
      ) => {
        requests[table] = (requests[table] ?? 0) + 1;
        if (options.fail === table) {
          return Promise.resolve({ data: null, error: { code: "57014" } }).then(resolve, reject);
        }
        const rows = (tables[table] ?? [])
          .filter((r) => filters.every((f) => f(r)))
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .slice(0, Math.min(limit, cap));
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return q;
  };
  return { client: { from } as never, requests };
}

const ORG = "org-1";
const id = (prefix: string, i: number) => `${prefix}${String(i).padStart(5, "0")}`;

function tables(remittances: number, paymentsEach: number) {
  const rems: Row[] = Array.from({ length: remittances }, (_, i) => ({
    id: id("rem", i),
    organisation_id: ORG,
    run_id: i % 2 === 0 ? "run-a" : "run-b",
    kind: "paye",
    amount_kobo: "100",
    created_at: "2026-11-30T10:00:00+00:00",
  }));
  const pays: Row[] = rems.flatMap((r, i) =>
    Array.from({ length: paymentsEach }, (_, j) => ({
      id: id(`pay${j}-`, i),
      organisation_id: ORG,
      remittance_id: r.id,
      entry: "payment",
      // Later payments are newer.
      created_at: `2026-12-0${j + 1}T10:00:00.${String(i % 1000).padStart(3, "0")}+00:00`,
    })),
  );
  const voids: Row[] = rems.map((r, i) => ({
    id: id("void", i),
    organisation_id: ORG,
    remittance_id: r.id,
    reason: "Run reversed",
    created_at: "2026-12-03T10:00:00+00:00",
  }));
  return {
    statutory_remittances: [
      ...rems,
      // Another company's row never comes back.
      { ...rems[0]!, id: "zzz-other", organisation_id: "org-2" },
    ],
    statutory_payments: pays,
    statutory_remittance_voids: voids,
  };
}

describe("readRemittanceRows (money re-review L-c)", () => {
  it("reads past 1,000 rows on every table, page by page", async () => {
    const { client, requests } = fakeClient(tables(2500, 2));
    const out = await readRemittanceRows(client, ORG, ["run-a", "run-b"]);
    expect(out.remRows).toHaveLength(2500);
    expect(new Set(out.remRows.map((r) => r.id)).size).toBe(2500);
    expect(out.remVoids).toHaveLength(2500);
    expect(out.payments).toHaveLength(5000);
    // 3 full pages and an empty one for the remittances. Their voids and payments are asked for by the
    // remittances' ids, 100 at a time (slice 14.1), each with an empty page after it.
    expect(requests).toEqual({
      statutory_remittances: 4,
      statutory_remittance_voids: 50,
      statutory_payments: 50,
    });
  });

  it("keeps reading when the server answers fewer rows than asked for", async () => {
    const { client } = fakeClient(tables(1200, 1), { cap: 500 });
    const out = await readRemittanceRows(client, ORG, ["run-a", "run-b"]);
    expect(out.remRows).toHaveLength(1200);
    expect(out.payments).toHaveLength(1200);
  });

  it("lists payments newest first", async () => {
    const { client } = fakeClient(tables(3, 3));
    const out = await readRemittanceRows(client, ORG, ["run-a", "run-b"]);
    const times = out.payments.map((p) => p.created_at);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it("throws rather than give part of the rows when a read fails", async () => {
    for (const fail of [
      "statutory_remittances",
      "statutory_payments",
      "statutory_remittance_voids",
    ]) {
      const { client } = fakeClient(tables(1500, 1), { fail });
      await expect(readRemittanceRows(client, ORG, ["run-a"])).rejects.toThrow(/Could not read/);
    }
  });
});
