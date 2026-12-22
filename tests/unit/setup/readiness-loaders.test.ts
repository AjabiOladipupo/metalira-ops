// Slice 11.7: the shared readiness reads against doubles: what each asks for (one row, the right
// filters), what comes back (counts, a status, never a number), and that a failure throws.
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/types/db";

const mocks = vi.hoisted(() => ({
  loadVerifications: vi.fn(),
  loadBillingSettingsSummary: vi.fn(),
  loadPayrollNotReady: vi.fn(),
  listClients: vi.fn(),
  loadUnbilledInputsAndQueue: vi.fn(),
}));
vi.mock("@/server/billing/bank-verification", () => ({
  loadVerifications: mocks.loadVerifications,
}));
vi.mock("@/server/business/invoicing/billing-settings-data", () => ({
  loadBillingSettingsSummary: mocks.loadBillingSettingsSummary,
}));
vi.mock("@/server/payroll/checks", () => ({ loadPayrollNotReady: mocks.loadPayrollNotReady }));
vi.mock("@/server/business/clients-data", () => ({ listClients: mocks.listClients }));
vi.mock("@/server/business/invoicing/unbilled", () => ({
  loadUnbilledInputsAndQueue: mocks.loadUnbilledInputsAndQueue,
}));
vi.mock("@/server/business/contracts-data", () => ({
  organisationToday: vi.fn().mockResolvedValue("2026-12-21"),
}));

import {
  loadBankFacts,
  loadInvoiceBlockers,
  loadInvoiceState,
  loadPayrollMembers,
  loadPayrollPeople,
  loadPayrollState,
  loadVatAndNumbering,
} from "@/server/setup/readiness";

const ORG = "a0000000-0000-4000-8000-000000000001";
const USER = "b0000000-0000-4000-8000-000000000002";

interface Call {
  table: string;
  ops: [string, unknown[]][];
}

function fakeClient(
  tables: Record<string, { rows?: unknown[]; error?: { code: string } | null }>,
  rpc?: { data: unknown; error: { code: string } | null },
) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const call: Call = { table, ops: [] };
    calls.push(call);
    const result = tables[table] ?? { rows: [] };
    const builder: Record<string, unknown> = {};
    for (const op of ["select", "eq", "neq", "in", "is", "order", "limit", "overlaps", "gt"]) {
      builder[op] = (...args: unknown[]) => {
        call.ops.push([op, args]);
        return builder;
      };
    }
    builder.then = (resolve: (value: unknown) => void) => {
      // Keyset paging (`readAllPages`): rows after the last id, at most `limit`.
      const arg = (op: string) => call.ops.find(([name]) => name === op)?.[1];
      const after = arg("gt")?.[1] as string | undefined;
      const rows = ((result.rows ?? []) as { id?: string }[])
        .filter((r) => after === undefined || r.id! > after)
        .slice(0, arg("limit")?.[0] as number | undefined);
      resolve({ data: rows, error: result.error ?? null });
    };
    return builder;
  };
  const rpcFn = vi.fn().mockResolvedValue(rpc ?? { data: [], error: null });
  return { client: { from, rpc: rpcFn } as unknown as SupabaseClient<Database>, calls, rpc: rpcFn };
}

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
});

describe("loadInvoiceState", () => {
  it("asks for one row each and keeps posted apart from drafted", async () => {
    const fake = fakeClient({ clients: { rows: [{ id: "c" }] }, invoices: { rows: [] } });
    expect(await loadInvoiceState(fake.client, ORG)).toEqual({
      clients: true,
      invoiceDrafted: false,
      invoicePosted: false,
    });
    for (const call of fake.calls) {
      expect(call.ops).toContainEqual(["limit", [1]]);
      expect(call.ops).toContainEqual(["eq", ["organisation_id", ORG]]);
    }
    const invoiceCalls = fake.calls.filter((c) => c.table === "invoices");
    expect(invoiceCalls.map((c) => c.ops.filter(([op]) => op === "in" || op === "eq"))).toEqual(
      expect.arrayContaining([
        [
          ["eq", ["organisation_id", ORG]],
          ["in", ["lifecycle", ["draft", "posted"]]],
        ],
        [
          ["eq", ["organisation_id", ORG]],
          ["eq", ["lifecycle", "posted"]],
        ],
      ]),
    );
  });

  it("throws when a read fails", async () => {
    const fake = fakeClient({ clients: { error: { code: "XX" } } });
    await expect(loadInvoiceState(fake.client, ORG)).rejects.toThrow(/clients/);
  });
});

describe("loadVatAndNumbering", () => {
  it("maps the billing settings summary and the next invoice number", async () => {
    mocks.loadBillingSettingsSummary.mockResolvedValue({
      vatRegistered: true,
      vatRegisteredFrom: "2026-01-01",
      vatInForce: { rateBps: 750, effectiveFrom: "2026-01-01" },
      nextNumbers: { invoice: "INV-0042", credit_note: "CN-0001" },
      smallBusinessConfirmed: null,
    });
    expect(await loadVatAndNumbering({} as never, ORG)).toEqual({
      vat: {
        registered: true,
        registeredFrom: "2026-01-01",
        rateInForce: true,
        smallBusinessConfirmed: null,
      },
      nextInvoiceNumber: "INV-0042",
    });
  });

  it("no VAT rate in force reads as false, a missing number as null", async () => {
    mocks.loadBillingSettingsSummary.mockResolvedValue({
      vatRegistered: false,
      vatRegisteredFrom: null,
      vatInForce: null,
      nextNumbers: {},
      smallBusinessConfirmed: true,
    });
    const r = await loadVatAndNumbering({} as never, ORG);
    expect(r.vat.rateInForce).toBe(false);
    expect(r.nextInvoiceNumber).toBeNull();
  });
});

describe("loadBankFacts", () => {
  it("is not in force when there is no account, and reads no verification", async () => {
    const fake = fakeClient({}, { data: [], error: null });
    expect(await loadBankFacts(fake.client, ORG)).toEqual({
      inForce: false,
      verification: "none",
    });
    expect(mocks.loadVerifications).not.toHaveBeenCalled();
  });

  it("returns the account's latest verification status, never the account", async () => {
    const fake = fakeClient(
      {},
      {
        data: [
          {
            id: "acc-1",
            bank_name: "GTBank",
            account_name: "ACME LTD",
            bank_account_last4: "4410",
            in_force_from: "2026-01-01",
          },
        ],
        error: null,
      },
    );
    mocks.loadVerifications.mockResolvedValue(
      new Map([["acc-1", { accountId: "acc-1", latest: { status: "pending" }, history: [] }]]),
    );
    const result = await loadBankFacts(fake.client, ORG);
    expect(result).toEqual({ inForce: true, verification: "pending" });
    expect(JSON.stringify(result)).not.toMatch(/4410|GTBank|ACME/);
  });

  it("an account with no verification yet needs verification", async () => {
    const fake = fakeClient({}, { data: [{ id: "acc-1" }], error: null });
    mocks.loadVerifications.mockResolvedValue(new Map());
    expect(await loadBankFacts(fake.client, ORG)).toEqual({
      inForce: true,
      verification: "none",
    });
  });

  it("throws when the account can't be read", async () => {
    const fake = fakeClient({}, { data: null, error: { code: "42501" } });
    await expect(loadBankFacts(fake.client, ORG)).rejects.toThrow(/42501/);
  });
});

describe("loadInvoiceBlockers", () => {
  it("summarises the unbilled queue's readiness as counts", async () => {
    mocks.loadUnbilledInputsAndQueue.mockResolvedValue({
      inputs: { contracts: [], pending: [], vat: {}, today: "2026-12-21" },
      queue: { upTo: "2026-11-30", clients: [] },
    });
    mocks.listClients.mockResolvedValue([]);
    expect(await loadInvoiceBlockers({} as never, ORG, USER, new Map())).toEqual({
      invoicesReady: 0,
      clientsBlocked: 0,
      noBillingContact: 0,
      noRate: 0,
      outsideContractDates: 0,
      toCorrect: 0,
      daysNotApproved: 0,
    });
    expect(mocks.loadUnbilledInputsAndQueue).toHaveBeenCalledWith({}, ORG, {
      upTo: "2026-11-30",
      billToToday: false,
    });
  });

  it("throws when the queue can't be read", async () => {
    mocks.loadUnbilledInputsAndQueue.mockRejectedValue(new Error("x"));
    mocks.listClients.mockResolvedValue([]);
    await expect(loadInvoiceBlockers({} as never, ORG, USER, new Map())).rejects.toThrow();
  });
});

describe("loadPayrollState", () => {
  it("looks at regular, undiscarded runs only, one row each", async () => {
    const fake = fakeClient({
      workers: { rows: [{ id: "w" }] },
      pay_rates: { rows: [{ id: "r" }] },
      payroll_runs: { rows: [] },
    });
    expect(await loadPayrollState(fake.client, ORG)).toEqual({
      workers: true,
      anyPayRate: true,
      runReleased: false,
      runPrepared: false,
    });
    const runs = fake.calls.filter((c) => c.table === "payroll_runs");
    expect(runs).toHaveLength(2);
    for (const call of runs) {
      expect(call.ops).toContainEqual(["eq", ["kind", "regular"]]);
      expect(call.ops).toContainEqual(["is", ["discarded_at", null]]);
      expect(call.ops).toContainEqual(["limit", [1]]);
    }
    expect(
      runs.some((c) =>
        c.ops.some(
          ([op, args]) =>
            op === "in" &&
            JSON.stringify(args) === JSON.stringify(["status", ["released", "reversed"]]),
        ),
      ),
    ).toBe(true);
  });

  it("throws when a read fails", async () => {
    const fake = fakeClient({ workers: { error: { code: "XX" } } });
    await expect(loadPayrollState(fake.client, ORG)).rejects.toThrow(/workers/);
  });
});

describe("loadPayrollPeople", () => {
  const readiness = {
    workers: 6,
    workersMissingPayRate: 4,
    workersMissingBankDetails: 0,
    workersMissingRsaPin: 2,
    people: {
      missingPayRate: {
        people: [1, 2, 3, 4].map((n) => ({ name: `Worker ${n}`, staffId: `S${n}` })),
        more: 0,
      },
      missingBankDetails: { people: [], more: 0 },
      missingPensionNumber: {
        people: [5, 6].map((n) => ({ name: `Worker ${n}`, staffId: `S${n}` })),
        more: 0,
      },
    },
  };

  it("names the first three, with counts, for a role that sees names", async () => {
    mocks.loadPayrollNotReady.mockResolvedValue({ readiness, notReady: 0 });
    const r = await loadPayrollPeople({} as never, ORG, USER, "2026-11-20", true, new Map());
    expect(mocks.loadPayrollNotReady).toHaveBeenCalledWith({}, ORG, "2026-11-20");
    expect(r.missingPayRate).toEqual({
      count: 4,
      names: ["Worker 1", "Worker 2", "Worker 3"],
      more: 1,
    });
    expect(r.missingBankDetails.count).toBe(0);
    expect(r.missingRsaPin).toEqual({ count: 2, names: ["Worker 5", "Worker 6"], more: 0 });
  });

  it("gives counts only without names, and never a staff ID", async () => {
    mocks.loadPayrollNotReady.mockResolvedValue({ readiness, notReady: 0 });
    const r = await loadPayrollPeople({} as never, ORG, USER, "2026-11-20", false, new Map());
    expect(r.missingPayRate).toEqual({ count: 4, names: [], more: 0 });
    expect(JSON.stringify(r)).not.toMatch(/Worker|S\d/);
  });

  it("throws when the check fails", async () => {
    mocks.loadPayrollNotReady.mockRejectedValue(new Error("x"));
    await expect(
      loadPayrollPeople({} as never, ORG, USER, "2026-11-20", true, new Map()),
    ).rejects.toThrow();
  });
});

describe("loadPayrollMembers", () => {
  it("reads packs, confirmation and whether a custom role shows Payroll", async () => {
    const fake = fakeClient({
      memberships: {
        rows: [
          {
            id: "m1",
            user_id: "o",
            custom_role_id: null,
            packs: ["owner"],
            payroll_approver_confirmed_at: null,
          },
          {
            id: "m2",
            user_id: "f",
            custom_role_id: "r1",
            packs: ["finance"],
            payroll_approver_confirmed_at: "2026-12-01T00:00:00Z",
          },
          {
            id: "m3",
            user_id: "g",
            custom_role_id: "r2",
            packs: ["hr"],
            payroll_approver_confirmed_at: null,
          },
        ],
      },
      custom_roles: {
        rows: [
          { id: "r1", areas: ["payroll", "settings"] },
          { id: "r2", areas: ["people"] },
        ],
      },
    });
    expect(await loadPayrollMembers(fake.client, ORG)).toEqual([
      { userId: "o", packs: ["owner"], confirmed: false, payrollShown: true },
      { userId: "f", packs: ["finance"], confirmed: true, payrollShown: true },
      { userId: "g", packs: ["hr"], confirmed: false, payrollShown: false },
    ]);
  });

  it("asks only for payroll's packs, in order, and reads every page (review M4)", async () => {
    const rows = Array.from({ length: 2300 }, (_, i) => ({
      id: String(i).padStart(5, "0"),
      user_id: `u${i}`,
      custom_role_id: null,
      packs: ["finance"],
      payroll_approver_confirmed_at: null,
    }));
    const fake = fakeClient({ memberships: { rows } });
    expect(await loadPayrollMembers(fake.client, ORG)).toHaveLength(2300);
    for (const call of fake.calls.filter((c) => c.table === "memberships")) {
      expect(call.ops).toContainEqual(["eq", ["organisation_id", ORG]]);
      expect(call.ops).toContainEqual([
        "overlaps",
        ["packs", ["owner", "super_admin", "hr", "finance"]],
      ]);
      expect(call.ops).toContainEqual(["order", ["id", { ascending: true }]]);
    }
  });

  it("throws when the members can't be read", async () => {
    const fake = fakeClient({ memberships: { error: { code: "XX" } } });
    await expect(loadPayrollMembers(fake.client, ORG)).rejects.toThrow(/members/);
  });
});
