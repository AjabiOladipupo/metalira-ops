/**
 * Slice 11.1 review fixes: a failed read is never "all clear". `loadTodayList` run against a fake
 * Supabase client whose memberships read (the approval standing) or whose company-today read
 * fails: the approval rows are reported as "couldn't check" and the rest still loads, and a
 * list that can't start is `failedToday()`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { accessFromRole } from "@/lib/access";
import { ALL_MODULES_ON } from "@/lib/modules";
import { bellState, isAllClear } from "@/lib/home/today";

const today = vi.hoisted(() => ({ fails: false }));

vi.mock("@/server/business/contracts-data", async (orig) => ({
  ...(await orig<typeof import("@/server/business/contracts-data")>()),
  organisationToday: vi.fn(async () => {
    if (today.fails) throw new Error("no company clock");
    return "2026-12-21";
  }),
}));
vi.mock("@/server/business/collections/ageing-data", () => ({
  loadAgeing: vi.fn(async () => ({
    ageing: {
      totals: new Proxy({}, { get: () => ({ count: 0, kobo: 0n }) }),
      overdue: { kobo: 0n, count: 0 },
    },
  })),
}));
vi.mock("@/server/business/invoicing/unbilled", () => ({
  loadUnbilledQueue: vi.fn(async () => ({ invoiceCount: 0 })),
  loadUnbilledInputsAndQueue: vi.fn(async () => ({ inputs: {}, queue: { invoiceCount: 0 } })),
}));
vi.mock("@/server/lira/reads/data", () => ({
  countPayRunsWaiting: vi.fn(async () => 2),
  countPendingRequests: vi.fn(async () => 1),
  notInFilter: vi.fn(() => null),
  ownWorkerIds: vi.fn(async () => []),
}));
vi.mock("@/server/people/leave-data", () => ({ loadLeaveRequests: vi.fn(async () => []) }));
vi.mock("@/server/payroll/checks", () => ({
  loadPayrollNotReady: vi.fn(async () => ({
    readiness: { run: null, workers: 0, payDate: "2026-12-25" },
    notReady: 0,
  })),
}));
vi.mock("@/server/projects/tasks", () => ({ loadMyTasks: vi.fn(async () => []) }));
vi.mock("@/server/workforce/timesheets-data", () => ({
  loadTimesheetSettings: vi.fn(async () => ({ payCycleStartDay: 20 })),
}));

import { loadTodayList } from "@/server/home/today";

/** A query builder that answers every chain with no rows, but fails the membership read. */
function fakeSupabase(membership: "ok" | "error") {
  const chain = (table: string): unknown => {
    const result =
      table === "memberships"
        ? membership === "error"
          ? { data: null, error: { code: "XX000" } }
          : { data: { packs: ["owner"], payroll_approver_confirmed_at: null }, error: null }
        : { data: [], count: 0, error: null };
    const proxy: unknown = new Proxy(() => undefined, {
      get: (_t, prop) => {
        if (prop === "then") return (resolve: (v: unknown) => void) => resolve(result);
        if (prop === "maybeSingle") return () => Promise.resolve(result);
        return () => proxy;
      },
    });
    return proxy;
  };
  return { from: chain, rpc: () => Promise.resolve({ data: [], error: null }) } as never;
}

const input = (membership: "ok" | "error") => ({
  supabase: fakeSupabase(membership),
  organisationId: "org",
  userId: "user",
  access: accessFromRole("owner"),
  modules: ALL_MODULES_ON,
  payCycleStartDay: 20,
  payDay: 25,
});

describe("loadTodayList", () => {
  beforeEach(() => {
    today.fails = false;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("with the standing read working, an owner sees the approval rows", async () => {
    const list = await loadTodayList(input("ok"));
    expect(list.rows.map((r) => r.key)).toEqual(
      expect.arrayContaining(["pay_runs", "bank_changes", "company_bank"]),
    );
    expect(list.unavailable).toEqual([]);
  });

  it("with the standing read failing, the approval rows are 'couldn't check', never hidden clear", async () => {
    const list = await loadTodayList(input("error"));
    expect(list.rows.map((r) => r.key)).not.toContain("pay_runs");
    expect(list.rows.map((r) => r.key)).not.toContain("bank_changes");
    expect(list.rows.map((r) => r.key)).not.toContain("company_bank");
    expect(list.unavailable.map((u) => u.key)).toEqual(
      expect.arrayContaining(["pay_runs", "bank_changes", "company_bank"]),
    );
    expect(isAllClear(list)).toBe(false);
    // The bell goes plain rather than showing a number or "nothing waiting".
    expect(bellState(list).badge).toBeNull();
    expect(bellState(list).label).not.toMatch(/nothing waiting/i);
  });

  it("a person who could never approve doesn't get 'couldn't check' for approvals", async () => {
    const list = await loadTodayList({ ...input("error"), access: accessFromRole("line_manager") });
    expect(list.unavailable.map((u) => u.key)).toEqual([]);
  });

  it("a list that can't start is failed, not clear and not a throw", async () => {
    today.fails = true;
    const list = await loadTodayList(input("ok"));
    expect(list.failed).toBe(true);
    expect(isAllClear(list)).toBe(false);
    expect(bellState(list).badge).toBeNull();
  });
});
