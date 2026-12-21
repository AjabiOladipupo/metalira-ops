// Slice 11.7 security review M1: the two heaviest Home reads run once for a request. The payroll
// readiness check and the unbilled queue are read by "Needs you today" and by the later
// checklists; the memo is per request (React `cache`), keyed by person and company, and shares a
// failure too. `react`'s `cache` is replaced by a one-request memo so this runs like a render.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { accessFromRole } from "@/lib/access";
import { ALL_MODULES_ON } from "@/lib/modules";

const request = vi.hoisted(() => ({ id: 0 }));
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>();
  return {
    ...actual,
    // One request at a time: the first call in a request decides, later calls get the same value;
    // `request.id` moving on starts the next request.
    cache: <T extends (...args: never[]) => unknown>(fn: T): T => {
      let madeIn = -1;
      let value: unknown;
      return ((...args: never[]) => {
        if (madeIn !== request.id) {
          value = fn(...args);
          madeIn = request.id;
        }
        return value;
      }) as T;
    },
  };
});

const mocks = vi.hoisted(() => ({
  loadPayrollNotReady: vi.fn(),
  loadUnbilledInputsAndQueue: vi.fn(),
  listClients: vi.fn(),
}));
vi.mock("@/server/payroll/checks", () => ({ loadPayrollNotReady: mocks.loadPayrollNotReady }));
vi.mock("@/server/business/invoicing/unbilled", () => ({
  loadUnbilledQueue: vi.fn(),
  loadUnbilledInputsAndQueue: mocks.loadUnbilledInputsAndQueue,
}));
vi.mock("@/server/business/clients-data", () => ({ listClients: mocks.listClients }));
vi.mock("@/server/billing/bank-verification", () => ({ loadVerifications: vi.fn() }));
vi.mock("@/server/business/invoicing/billing-settings-data", () => ({
  loadBillingSettingsSummary: vi.fn(),
}));
vi.mock("@/server/business/contracts-data", async (orig) => ({
  ...(await orig<typeof import("@/server/business/contracts-data")>()),
  organisationToday: vi.fn(async () => "2026-12-21"),
}));
vi.mock("@/server/business/collections/ageing-data", () => ({
  loadAgeing: vi.fn(async () => ({
    ageing: {
      totals: new Proxy({}, { get: () => ({ count: 0, kobo: 0n }) }),
      overdue: { kobo: 0n, count: 0 },
    },
  })),
}));
vi.mock("@/server/lira/reads/data", () => ({
  countPayRunsWaiting: vi.fn(async () => 0),
  countPendingRequests: vi.fn(async () => 0),
  notInFilter: vi.fn(() => null),
  ownWorkerIds: vi.fn(async () => []),
}));
vi.mock("@/server/people/leave-data", () => ({ loadLeaveRequests: vi.fn(async () => []) }));
vi.mock("@/server/projects/tasks", () => ({ loadMyTasks: vi.fn(async () => []) }));
vi.mock("@/server/workforce/timesheets-data", () => ({
  loadTimesheetSettings: vi.fn(async () => ({ payCycleStartDay: 20 })),
}));

import { loadTodayList } from "@/server/home/today";
import { loadInvoiceBlockers, loadPayrollPeople } from "@/server/setup/readiness";
import {
  memoRead,
  payrollNotReadyOnce,
  unbilledOnce,
  type MemoStore,
} from "@/server/setup/shared-reads";

const ORG = "a0000000-0000-4000-8000-000000000001";
const USER = "b0000000-0000-4000-8000-000000000002";

const readiness = {
  workers: 4,
  workersMissingPayRate: 0,
  workersMissingBankDetails: 0,
  workersMissingRsaPin: 0,
  payDate: "2026-12-25",
  run: null,
  people: {},
};

/** A query builder that answers every chain with no rows, like Home's own load test. */
function fakeSupabase() {
  const chain = (): unknown => {
    const result = { data: [], count: 0, error: null };
    const proxy: unknown = new Proxy(() => undefined, {
      get: (_t, prop) => {
        if (prop === "then") return (resolve: (v: unknown) => void) => resolve(result);
        if (prop === "maybeSingle") {
          return () =>
            Promise.resolve({
              data: { packs: ["owner"], payroll_approver_confirmed_at: null },
              error: null,
            });
        }
        return () => proxy;
      },
    });
    return proxy;
  };
  return { from: chain, rpc: () => Promise.resolve({ data: [], error: null }) } as never;
}

beforeEach(() => {
  request.id += 1;
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.loadPayrollNotReady.mockResolvedValue({ readiness, notReady: 0 });
  mocks.loadUnbilledInputsAndQueue.mockResolvedValue({
    inputs: { contracts: [], pending: [], vat: {}, today: "2026-12-21" },
    queue: { upTo: "2026-11-30", clients: [], invoiceCount: 0 },
  });
  mocks.listClients.mockResolvedValue([]);
});

describe("memoRead", () => {
  it("runs once for a key in a store and shares the answer", async () => {
    const store: MemoStore = new Map();
    const run = vi.fn(async () => 7);
    expect(await Promise.all([memoRead("k", run, store), memoRead("k", run, store)])).toEqual([
      7, 7,
    ]);
    expect(run).toHaveBeenCalledTimes(1);
    await memoRead("other", run, store);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("shares a failure too, so both cards see the same refusal", async () => {
    const store: MemoStore = new Map();
    const run = vi.fn(async () => {
      throw new Error("read failed");
    });
    const results = await Promise.allSettled([
      memoRead("k", run, store),
      memoRead("k", run, store),
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("the shared reads are keyed by person, company and period", () => {
  it("never hands one person's result to another, or another company's, or period's", async () => {
    const store: MemoStore = new Map();
    const db = {} as never;
    await payrollNotReadyOnce(db, ORG, USER, "2026-11-20", store);
    await payrollNotReadyOnce(db, ORG, USER, "2026-11-20", store);
    expect(mocks.loadPayrollNotReady).toHaveBeenCalledTimes(1);
    await payrollNotReadyOnce(db, ORG, "someone-else", "2026-11-20", store);
    await payrollNotReadyOnce(db, "another-company", USER, "2026-11-20", store);
    await payrollNotReadyOnce(db, ORG, USER, "2026-10-20", store);
    expect(mocks.loadPayrollNotReady).toHaveBeenCalledTimes(4);

    await unbilledOnce(db, ORG, USER, "2026-11-30", store);
    await unbilledOnce(db, ORG, USER, "2026-11-30", store);
    await unbilledOnce(db, ORG, "someone-else", "2026-11-30", store);
    expect(mocks.loadUnbilledInputsAndQueue).toHaveBeenCalledTimes(2);
  });
});

describe("Home and the later checklists in one request", () => {
  const input = {
    supabase: fakeSupabase(),
    organisationId: ORG,
    userId: USER,
    access: accessFromRole("owner"),
    modules: ALL_MODULES_ON,
    payCycleStartDay: 20,
    payDay: 25,
  };

  it("read the payroll readiness once: 'Payroll due' first, then 'Get ready for payroll'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await loadTodayList(input);
    expect(mocks.loadPayrollNotReady).toHaveBeenCalledTimes(1);
    // The card asks for the same period (21 Dec 2026, cycle from the 20th: 20 Nov to 19 Dec).
    await loadPayrollPeople({} as never, ORG, USER, "2026-11-20", true);
    expect(mocks.loadPayrollNotReady).toHaveBeenCalledTimes(1);
    expect(mocks.loadPayrollNotReady).toHaveBeenCalledWith(expect.anything(), ORG, "2026-11-20");
  });

  it("read the unbilled queue once: 'Ready to bill' first, then 'Get ready to bill'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await loadTodayList(input);
    expect(mocks.loadUnbilledInputsAndQueue).toHaveBeenCalledTimes(1);
    await loadInvoiceBlockers({} as never, ORG, USER);
    expect(mocks.loadUnbilledInputsAndQueue).toHaveBeenCalledTimes(1);
    expect(mocks.loadUnbilledInputsAndQueue).toHaveBeenCalledWith(expect.anything(), ORG, {
      upTo: "2026-11-30",
      billToToday: false,
    });
  });
});
