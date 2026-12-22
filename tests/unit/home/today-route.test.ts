/**
 * GET /app/today, the bell's list off Home (docs/PHASE_11.md "Bell panel"): who is refused, that
 * no answer may be stored, and that the company the page names is compared, never read. The list
 * is Home's own (`readTodayList`), run here against a fake client for the role check.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { APP_AREAS, accessFromRole, type Access } from "@/lib/access";
import { failedToday, type TodayList } from "@/lib/home/today";
import { ALL_MODULES_ON } from "@/lib/modules";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getCompany: vi.fn(),
  readTodayList: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/server/identity/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/server/identity/company-data", () => ({ getCompany: mocks.getCompany }));
vi.mock("@/server/home/list", () => ({ readTodayList: mocks.readTodayList }));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: async () => fakeSupabase() }));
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
vi.mock("@/server/business/invoicing/unbilled", () => ({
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
    readiness: { run: null, workers: 3, payDate: "2026-12-25" },
    notReady: 1,
  })),
}));
vi.mock("@/server/projects/tasks", () => ({ loadMyTasks: vi.fn(async () => []) }));
vi.mock("@/server/workforce/timesheets-data", () => ({
  loadTimesheetSettings: vi.fn(async () => ({ payCycleStartDay: 20 })),
}));

import { GET } from "@/app/app/today/route";

/** Home's real read, loaded with the file so no test's own time pays for it. */
const real = await vi.importActual<typeof import("@/server/home/list")>("@/server/home/list");

/** Answers every query with no rows, and the membership with a confirmed approver. */
function fakeSupabase() {
  const chain = (table: string): unknown => {
    const result =
      table === "memberships"
        ? {
            data: { packs: ["finance"], payroll_approver_confirmed_at: "2026-12-01T00:00:00Z" },
            error: null,
          }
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
  return { from: chain, rpc: () => Promise.resolve({ data: [], error: null }) };
}

const company = { id: A, modules: ALL_MODULES_ON, payCycleStartDay: 20, payDay: 25 };
const session = (access: Access = accessFromRole("owner")) => ({
  user: { id: "user" },
  active: { organisationId: A, access },
});
const ask = (query = `?company=${A}`) => GET(new Request(`http://localhost/app/today${query}`));

/** The status and body, having checked that nothing may store the answer. */
async function answer(response: Response) {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return { status: response.status, body: (await response.json()) as TodayList | null };
}

describe("GET /app/today", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getSession.mockResolvedValue(session());
    mocks.getCompany.mockResolvedValue(company);
  });

  it("refuses someone signed out, or who manages no company, with 401", async () => {
    for (const who of [null, { user: { id: "user" }, active: null }]) {
      mocks.getSession.mockResolvedValue(who);
      expect(await answer(await ask())).toEqual({ status: 401, body: null });
    }
    expect(mocks.getCompany).not.toHaveBeenCalled();
    expect(mocks.readTodayList).not.toHaveBeenCalled();
  });

  it("refuses with 403 when the company can't be read", async () => {
    mocks.getCompany.mockResolvedValue(null);
    expect(await answer(await ask())).toEqual({ status: 403, body: null });
    expect(mocks.readTodayList).not.toHaveBeenCalled();
  });

  it("answers 409 for a page drawn for another company, and reads neither", async () => {
    expect(await answer(await ask(`?company=${B}`))).toEqual({ status: 409, body: null });
    expect(mocks.getCompany).not.toHaveBeenCalled();
    expect(mocks.readTodayList).not.toHaveBeenCalled();
  });

  it("refuses a page that names no company, or not an id, with 400", async () => {
    for (const query of ["", "?company=", "?company=acme"])
      expect(await answer(await ask(query))).toEqual({ status: 400, body: null });
    expect(mocks.readTodayList).not.toHaveBeenCalled();
  });

  it("returns exactly what Home's read gives, for the session's person and company", async () => {
    const list: TodayList = { rows: [], unavailable: [], total: 0 };
    mocks.readTodayList.mockResolvedValue(list);
    expect(await answer(await ask())).toEqual({ status: 200, body: list });
    expect(mocks.getCompany).toHaveBeenCalledWith(A);
    expect(mocks.readTodayList).toHaveBeenCalledExactlyOnceWith(
      "user",
      session().active,
      company,
      expect.any(Function),
    );
  });

  it("says the list couldn't be read when the session read throws", async () => {
    mocks.getSession.mockRejectedValue(new Error("down"));
    expect(await answer(await ask())).toEqual({ status: 200, body: failedToday() });
  });

  it("gives a custom role that hides Payroll no payroll row", async () => {
    mocks.readTodayList.mockImplementation(real.readTodayList);
    const keys = async (areas: readonly string[]) => {
      const role = { role: { id: "r", name: "Money" }, packs: ["finance"], areas } as const;
      mocks.getSession.mockResolvedValue(
        session(accessFromRole("custom", role as unknown as Parameters<typeof accessFromRole>[1])),
      );
      const { body } = await answer(await ask());
      return [...body!.rows, ...body!.unavailable].map((r) => r.key);
    };
    expect(await keys(APP_AREAS)).toEqual(expect.arrayContaining(["pay_runs", "payroll_due"]));
    const hidden = await keys(APP_AREAS.filter((a) => a !== "payroll"));
    expect(hidden).not.toContain("pay_runs");
    expect(hidden).not.toContain("payroll_due");
  });
});
