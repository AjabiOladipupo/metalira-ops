// Slice 11.7 security review M1: before the pay day is near, "Get ready for payroll" counts what is
// missing with cheap reads (head counts and one light worker read), not the payroll engine's
// company-wide inputs. What each asks for, what comes back (counts, at most three names, never a
// number), and that a failure throws.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/types/db";

vi.mock("@/server/payroll/checks", () => ({ loadPayrollNotReady: vi.fn() }));
vi.mock("@/server/business/invoicing/unbilled", () => ({ loadUnbilledInputsAndQueue: vi.fn() }));
vi.mock("@/server/business/clients-data", () => ({ listClients: vi.fn() }));
vi.mock("@/server/billing/bank-verification", () => ({ loadVerifications: vi.fn() }));
vi.mock("@/server/business/invoicing/billing-settings-data", () => ({
  loadBillingSettingsSummary: vi.fn(),
}));
vi.mock("@/server/business/contracts-data", () => ({ organisationToday: vi.fn() }));

import { loadPayrollPeopleCheap } from "@/server/setup/readiness";

const ORG = "a0000000-0000-4000-8000-000000000001";
const PERIOD = { start: "2026-11-20", end: "2026-12-19" };

interface Call {
  select: unknown[];
  ops: [string, unknown[]][];
}

interface Fake {
  /** Head counts by the column asked to be null. */
  counts: Record<string, number>;
  /** Named rows by the column asked to be null. */
  named: Record<string, unknown[]>;
  /** The paged worker read: one page of rows, then nothing. */
  workers: {
    id: string;
    first_name: string;
    last_name: string;
    staff_id: string;
    pay_rates: unknown[];
  }[];
  /** Slice 12.4: people paid outside Metalira, as `worker_pay_exclusions` rows. */
  notPaidHere?: { worker_id: string; excluded: boolean }[];
  error?: { table: "workers"; on: "head" | "named" | "page" };
}

function fakeClient(f: Fake) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const exclusions = table === "worker_pay_exclusions";
    if (!exclusions) expect(table).toBe("workers");
    const call: Call = { select: [], ops: [] };
    if (!exclusions) calls.push(call);
    const builder: Record<string, unknown> = {};
    for (const op of ["eq", "lte", "or", "gt", "is", "in", "order", "limit"]) {
      builder[op] = (...args: unknown[]) => {
        call.ops.push([op, args]);
        return builder;
      };
    }
    builder.select = (...args: unknown[]) => {
      call.select = args;
      return builder;
    };
    builder.then = (resolve: (value: unknown) => void) => {
      if (exclusions) {
        const rows = (f.notPaidHere ?? []).map((x, i) => ({
          id: `x${i}`,
          version: i + 1,
          effective_from: PERIOD.start,
          ...x,
        }));
        const more = call.ops.some(([op]) => op === "gt");
        return resolve({ data: more ? [] : rows, error: null });
      }
      const nullCol = call.ops.find(([op]) => op === "is")?.[1][0] as string | undefined;
      const head = (call.select[1] as { head?: boolean } | undefined)?.head === true;
      if (head) {
        if (f.error?.on === "head")
          return resolve({ data: null, count: null, error: { code: "XX" } });
        // Every one of the people asked for by id has the gap in this fake.
        const ids = call.ops.find(([op]) => op === "in")?.[1][1] as string[] | undefined;
        if (ids) return resolve({ data: null, count: ids.length, error: null });
        return resolve({ data: null, count: f.counts[nullCol ?? ""] ?? 0, error: null });
      }
      if (nullCol) {
        if (f.error?.on === "named") return resolve({ data: null, error: { code: "XX" } });
        return resolve({ data: f.named[nullCol] ?? [], error: null });
      }
      if (f.error?.on === "page") return resolve({ data: null, error: { code: "XX" } });
      const paged = call.ops.some(([op]) => op === "gt");
      return resolve({ data: paged ? [] : f.workers, error: null });
    };
    return builder;
  };
  return { client: { from } as unknown as SupabaseClient<Database>, calls };
}

const worker = (n: number, rates: number) => ({
  id: `w${n}`,
  first_name: `First${n}`,
  last_name: `Last${n}`,
  staff_id: `S${String(n).padStart(3, "0")}`,
  pay_rates: Array.from({ length: rates }, () => ({ id: "r" })),
});

describe("loadPayrollPeopleCheap", () => {
  const fake = (over: Partial<Fake> = {}) =>
    fakeClient({
      counts: { bank_account_last4: 2, rsa_pin_enc: 0 },
      named: {
        bank_account_last4: [
          { first_name: "Ada", last_name: "Obi", staff_id: "S001" },
          { first_name: "Bola", last_name: "Musa", staff_id: "S002" },
        ],
      },
      workers: [worker(1, 0), worker(2, 1), worker(3, 0), worker(4, 1), worker(5, 0), worker(6, 0)],
      ...over,
    });

  it("counts the gaps and names the first three by staff ID, for a role that sees names", async () => {
    const f = fake();
    const r = await loadPayrollPeopleCheap(f.client, ORG, PERIOD, true);
    expect(r.workers).toBe(6);
    expect(r.missingPayRate).toEqual({
      count: 4,
      names: ["First1 Last1", "First3 Last3", "First5 Last5"],
      // The people behind the names, for the links on Home (slice 13.1).
      ids: ["w1", "w3", "w5"],
      more: 1,
    });
    expect(r.missingBankDetails).toEqual({ count: 2, names: ["Ada Obi", "Bola Musa"], more: 0 });
    expect(r.missingRsaPin).toEqual({ count: 0, names: [], more: 0 });
  });

  it("asks for people employed in the coming period, and for whether a value is there, not the value", async () => {
    const f = fake();
    await loadPayrollPeopleCheap(f.client, ORG, PERIOD, true);
    for (const call of f.calls) {
      expect(call.ops).toContainEqual(["eq", ["organisation_id", ORG]]);
      expect(call.ops).toContainEqual(["lte", ["start_date", "2026-12-19"]]);
      expect(call.ops).toContainEqual(["or", ["end_date.is.null,end_date.gte.2026-11-20"]]);
    }
    const nulls = f.calls
      .flatMap((c) => c.ops.filter(([op]) => op === "is"))
      .map(([, args]) => args);
    expect(nulls).toContainEqual(["bank_account_last4", null]);
    expect(nulls).toContainEqual(["rsa_pin_enc", null]);
    // Never the encrypted PIN, a bank number or a pay figure.
    const selected = JSON.stringify(f.calls.map((c) => c.select));
    expect(selected).not.toMatch(/rsa_pin_enc|bank_account_enc|kobo|amount/);
    // The worker read takes at most one rate id for each worker, nothing about the rate.
    const page = f.calls.find((c) => String(c.select[0]).includes("pay_rates"))!;
    expect(String(page.select[0])).toBe("id, first_name, last_name, staff_id, pay_rates(id)");
    expect(page.ops).toContainEqual(["limit", [1, { referencedTable: "pay_rates" }]]);
  });

  it("gives counts only, and reads no names, for a role that can't see them", async () => {
    const f = fake();
    const r = await loadPayrollPeopleCheap(f.client, ORG, PERIOD, false);
    expect(r.missingPayRate).toEqual({ count: 4, names: [], more: 0 });
    expect(r.missingBankDetails).toEqual({ count: 2, names: [], more: 0 });
    expect(JSON.stringify(r)).not.toMatch(/First|Ada|S00/);
    // No named read for the bank gap: only the head count and the worker page.
    expect(
      f.calls.filter(
        (c) =>
          (c.select[1] as { head?: boolean } | undefined)?.head !== true &&
          c.ops.some(([op]) => op === "is"),
      ),
    ).toEqual([]);
  });

  it("leaves out people the company pays outside Metalira (slice 12.4)", async () => {
    const f = fake({
      named: {
        bank_account_last4: [
          { id: "w1", first_name: "Ada", last_name: "Obi", staff_id: "S001" },
          { id: "w2", first_name: "Bola", last_name: "Musa", staff_id: "S002" },
        ],
      },
      // w1 is left out; w3 was, and is paid here again.
      notPaidHere: [
        { worker_id: "w1", excluded: true },
        { worker_id: "w3", excluded: true },
        { worker_id: "w3", excluded: false },
      ],
    });
    const r = await loadPayrollPeopleCheap(f.client, ORG, PERIOD, true);
    expect(r.workers).toBe(5);
    expect(r.missingPayRate).toMatchObject({ count: 3, ids: ["w3", "w5", "w6"] });
    expect(r.missingBankDetails).toMatchObject({ count: 1, names: ["Bola Musa"] });
  });

  it("reads no names for a gap that has none", async () => {
    const f = fake({ counts: { bank_account_last4: 0, rsa_pin_enc: 0 }, workers: [worker(1, 1)] });
    const r = await loadPayrollPeopleCheap(f.client, ORG, PERIOD, true);
    expect(r.missingPayRate.count).toBe(0);
    expect(r.missingBankDetails.count).toBe(0);
    expect(
      f.calls.filter(
        (c) =>
          (c.select[1] as { head?: boolean } | undefined)?.head !== true &&
          c.ops.some(([op]) => op === "is"),
      ),
    ).toEqual([]);
  });

  it.each(["head", "named", "page"] as const)("throws when the %s read fails", async (on) => {
    const f = fake({ error: { table: "workers", on } });
    await expect(loadPayrollPeopleCheap(f.client, ORG, PERIOD, true)).rejects.toThrow();
  });
});
