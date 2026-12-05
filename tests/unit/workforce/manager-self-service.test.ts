/**
 * Slice MC.2 (owner, 5 Dec 2026): a manager login linked to its own employee record gets the
 * worker app's self-service for that one record under "Me": My hours, My leave, My pay and the
 * location and selfie notices. These tests pin the sidebar, the page rules, the link check every
 * spec makes first, and the own-payslip check. The database side is in
 * tests/rls/manager-self-service.test.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { accessFromRole } from "@/lib/access";
import { ALL_MODULES_ON } from "@/lib/modules";
import {
  MY_HOURS_NAV_ITEM,
  MY_LEAVE_NAV_ITEM,
  MY_PAY_NAV_ITEM,
  MY_TIME_NAV_ITEM,
  canAccessHref,
  myNavItems,
  navForRole,
  withMyTime,
} from "@/lib/nav";
import type { Role } from "@/lib/roles";
import { runMutation, type MutationContext } from "@/server/identity/mutate";
import {
  cancelMyLeaveSpec,
  disputeMyDaySpec,
  downloadMyOwnPayslipSpec,
  requestMyLeaveSpec,
  withdrawMyNoticeSpec,
} from "@/server/workforce/my-self-service";
import type { Database } from "@/types/db";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: vi.fn() }));

const payslips = vi.hoisted(() => ({
  mine: [] as { payslipId: string }[],
  link: vi.fn(),
}));
vi.mock("@/server/payroll/payslip-reads", async (original) => ({
  ...(await original<object>()),
  loadMyPayslips: vi.fn(async () => payslips.mine),
}));
vi.mock("@/server/payroll/payslip-documents", async (original) => ({
  ...(await original<object>()),
  payslipDownloadLink: payslips.link,
}));

const ORG = "a0000000-0000-4000-8000-000000000001";
const WORKER = "b0000000-0000-4000-8000-000000000002";
const USER = "e0000000-0000-4000-8000-000000000005";
const LINE = "d0000000-0000-4000-8000-000000000004";
const MINE = "f0000000-0000-4000-8000-000000000006";
const SOMEONE_ELSES = "f0000000-0000-4000-8000-000000000007";
const LEAVE_TYPE = "c0000000-0000-4000-8000-000000000008";

/** A custom role that shows only Invoices (hides People, Payroll, Timesheets, Leave...). */
const NARROW = accessFromRole("custom", {
  role: { id: "r1", name: "Invoice clerk" },
  packs: ["finance"],
  areas: ["invoices"],
});

interface Fake {
  rpc: ReturnType<typeof vi.fn>;
  /** The caller's membership (worker_id is the linked record). */
  membership: { worker_id: string | null; role: string } | null;
  /** Whether the link to that record is accepted (default yes). */
  accepted?: boolean;
  /** The day or leave request read under RLS (default: the linked record's own). */
  row?: { worker_id: string } | null;
  /** The filters the row read was made with, recorded per table. */
  filters?: Record<string, [string, unknown][]>;
}

function client(fake: Fake): SupabaseClient<Database> {
  const query = (table: string, row: unknown) => {
    const q = {
      select: () => q,
      eq: (column: string, value: unknown) => {
        if (fake.filters) (fake.filters[table] ??= []).push([column, value]);
        return q;
      },
      maybeSingle: async () => ({ data: row, error: null }),
    };
    return q;
  };
  return {
    rpc: fake.rpc,
    from: (table: string) =>
      query(
        table,
        table === "memberships"
          ? fake.membership
          : table === "manager_clock_links"
            ? fake.accepted === false
              ? null
              : { id: "link" }
            : fake.row === undefined
              ? { worker_id: WORKER }
              : fake.row,
      ),
  } as unknown as SupabaseClient<Database>;
}

function context(who: Role | ReturnType<typeof accessFromRole>, fake: Fake): MutationContext {
  const access = typeof who === "string" ? accessFromRole(who) : who;
  return { supabase: client(fake), userId: USER, organisationId: ORG, role: access.kind, access };
}

const linked = (role: string) => ({ worker_id: WORKER, role });

/** Each spec with an input it accepts and the database call it makes. */
const SPECS = [
  {
    name: "dispute",
    run: (ctx: MutationContext) =>
      runMutation(ctx, disputeMyDaySpec, { lineId: LINE, reason: "I was there until six" }),
    rpc: "dispute_timesheet_line",
    data: { line_id: LINE },
  },
  {
    name: "request leave",
    run: (ctx: MutationContext) =>
      runMutation(ctx, requestMyLeaveSpec, {
        leaveTypeId: LEAVE_TYPE,
        startDate: "2027-01-11",
        endDate: "2027-01-12",
        reason: "",
      }),
    rpc: "request_leave",
    data: { id: "r1", days: 2, shifts: 0, site_names: [] },
  },
  {
    name: "cancel leave",
    run: (ctx: MutationContext) => runMutation(ctx, cancelMyLeaveSpec, { requestId: LINE }),
    rpc: "cancel_leave_request",
    data: null,
  },
  {
    name: "withdraw a notice",
    run: (ctx: MutationContext) => runMutation(ctx, withdrawMyNoticeSpec, { kind: "location" }),
    rpc: "withdraw_worker_consent",
    data: null,
  },
] as const;

beforeEach(() => {
  payslips.mine = [];
  payslips.link.mockReset();
});

describe("the Me group (slice MC.2)", () => {
  it("lists My time, My hours, My leave and My pay, the first two only with Shifts on", () => {
    expect(myNavItems()).toEqual([
      MY_TIME_NAV_ITEM,
      MY_HOURS_NAV_ITEM,
      MY_LEAVE_NAV_ITEM,
      MY_PAY_NAV_ITEM,
    ]);
    expect(myNavItems({ ...ALL_MODULES_ON, shifts: false })).toEqual([
      MY_LEAVE_NAV_ITEM,
      MY_PAY_NAV_ITEM,
    ]);
  });

  it("shows the group after Home only to a linked login", () => {
    const groups = navForRole("finance");
    expect(withMyTime(groups, false)).toBe(groups);
    expect(withMyTime(groups, true)[1]).toEqual({ label: "Me", items: myNavItems() });
  });

  it("opens the pages for every manager kind and a narrow custom role, never a worker", () => {
    const pages = ["/app/my-hours", "/app/my-leave", "/app/my-pay", "/app/my-time/notices"];
    for (const role of [
      "owner",
      "super_admin",
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
    ] as const) {
      for (const href of pages) expect(canAccessHref(role, href)).toBe(true);
    }
    for (const href of pages) {
      expect(canAccessHref(NARROW, href)).toBe(true);
      expect(canAccessHref("worker", href)).toBe(false);
    }
  });

  it("keeps My hours behind Shifts, and My leave and My pay open with it off", () => {
    const off = { ...ALL_MODULES_ON, shifts: false };
    expect(canAccessHref("hr", "/app/my-hours", off)).toBe(false);
    expect(canAccessHref("hr", "/app/my-leave", off)).toBe(true);
    expect(canAccessHref("hr", "/app/my-pay", off)).toBe(true);
  });
});

describe("the self-service specs check the link first (slice MC.2)", () => {
  for (const spec of SPECS) {
    it(`${spec.name}: runs for a linked manager, whatever areas the role shows`, async () => {
      for (const who of ["ops_manager", "finance", "hr", NARROW] as const) {
        const rpc = vi.fn().mockResolvedValue({ data: spec.data, error: null });
        await spec.run(context(who, { rpc, membership: linked("x") }));
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(rpc.mock.calls[0]?.[0]).toBe(spec.rpc);
      }
    });

    it(`${spec.name}: refused with no database call when the login isn't linked`, async () => {
      for (const fake of [
        { membership: null },
        { membership: { worker_id: null, role: "hr" } },
        { membership: linked("hr"), accepted: false },
        // A worker's own login uses the worker app.
        { membership: linked("worker") },
      ]) {
        const rpc = vi.fn();
        await expect(spec.run(context("hr", { rpc, ...fake }))).rejects.toMatchObject({
          code: "forbidden",
        });
        expect(rpc).not.toHaveBeenCalled();
      }
    });
  }

  it("refuses a worker's session", async () => {
    const rpc = vi.fn();
    await expect(
      runMutation(context("worker", { rpc, membership: linked("worker") }), withdrawMyNoticeSpec, {
        kind: "location",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("Download PDF on My pay (slice MC.2)", () => {
  it("opens one of the caller's own payslips", async () => {
    payslips.mine = [{ payslipId: MINE }];
    payslips.link.mockResolvedValue({ ok: true, url: "https://example.test/slip" });
    const result = await runMutation(
      context("finance", { rpc: vi.fn(), membership: linked("finance") }),
      downloadMyOwnPayslipSpec,
      { payslipId: MINE },
    );
    expect(result).toEqual({ ok: true, url: "https://example.test/slip" });
    expect(payslips.link).toHaveBeenCalledWith(expect.anything(), ORG, MINE);
  });

  it("never opens a payslip outside the caller's own list, even for a payroll reader", async () => {
    payslips.mine = [{ payslipId: MINE }];
    for (const role of ["owner", "hr", "finance"] as const) {
      const result = await runMutation(
        context(role, { rpc: vi.fn(), membership: linked(role) }),
        downloadMyOwnPayslipSpec,
        { payslipId: SOMEONE_ELSES },
      );
      expect(result).toEqual({ ok: false, reason: "not_found" });
    }
    expect(payslips.link).not.toHaveBeenCalled();
  });

  it("refuses a login that isn't linked", async () => {
    payslips.mine = [{ payslipId: MINE }];
    await expect(
      runMutation(
        context("hr", { rpc: vi.fn(), membership: linked("hr"), accepted: false }),
        downloadMyOwnPayslipSpec,
        { payslipId: MINE },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(payslips.link).not.toHaveBeenCalled();
  });
});

describe("the dispute and the cancel read the row first (slice MC.2, security review L2)", () => {
  const OWN_ROW = [
    {
      name: "dispute",
      table: "timesheet_lines",
      run: (ctx: MutationContext) =>
        runMutation(ctx, disputeMyDaySpec, { lineId: LINE, reason: "I was there until six" }),
    },
    {
      name: "cancel leave",
      table: "leave_requests",
      run: (ctx: MutationContext) => runMutation(ctx, cancelMyLeaveSpec, { requestId: LINE }),
    },
  ] as const;

  for (const spec of OWN_ROW) {
    it(`${spec.name}: reads the row in the active company only`, async () => {
      const filters: Record<string, [string, unknown][]> = {};
      const rpc = vi.fn().mockResolvedValue({ data: { id: "r1" }, error: null });
      await spec.run(context("finance", { rpc, membership: linked("finance"), filters }));
      expect(filters[spec.table]).toEqual([
        ["organisation_id", ORG],
        ["id", LINE],
      ]);
      expect(rpc).toHaveBeenCalledTimes(1);
    });

    it(`${spec.name}: someone else's row, or none, is not found and never reaches the database`, async () => {
      for (const row of [{ worker_id: "b0000000-0000-4000-8000-00000000000a" }, null]) {
        const rpc = vi.fn();
        await expect(
          spec.run(context("hr", { rpc, membership: linked("hr"), row })),
        ).rejects.toMatchObject({
          code: "invalid",
          message: expect.stringContaining("wasn't found"),
        });
        expect(rpc).not.toHaveBeenCalled();
      }
    });
  }
});
