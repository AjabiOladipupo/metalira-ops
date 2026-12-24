import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who hears about a payroll run or a bank change (CR.3 money review L2, L3): only the people
 * whose decision would count. The admin client is a small in-memory stand-in.
 */

const ORG = "00000000-0000-4000-8000-000000000001";
const DECISION = "00000000-0000-4000-8000-000000000002";
const RUN = "00000000-0000-4000-8000-000000000003";
const CHANGE = "00000000-0000-4000-8000-000000000004";
const WORKER = "00000000-0000-4000-8000-000000000005";

type Row = Record<string, unknown>;
type Filters = [string, unknown][];

const state = {
  single: {} as Record<string, (filters: Filters) => Row | null>,
  list: {} as Record<string, (filters: Filters) => Row[]>,
  rpc: {} as Record<string, (args: Row) => unknown>,
  rpcCalls: [] as { name: string; args: Row }[],
  rpcErrors: {} as Record<string, { code: string }>,
  tables: [] as string[],
  confirmed: new Set<string>(),
};

vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc(name: string, args: Row) {
      state.rpcCalls.push({ name, args });
      const error = state.rpcErrors[name] ?? null;
      return Promise.resolve({ data: error ? null : (state.rpc[name]?.(args) ?? null), error });
    },
    from(table: string) {
      state.tables.push(table);
      const filters: Filters = [];
      const builder: Record<string, unknown> = {};
      for (const name of ["select", "order", "limit", "not"]) builder[name] = () => builder;
      for (const name of ["eq", "in", "overlaps"]) {
        builder[name] = (column: string, value: unknown) => {
          filters.push([column, value]);
          return builder;
        };
      }
      builder.maybeSingle = () =>
        Promise.resolve({ data: state.single[table]?.(filters) ?? null, error: null });
      builder.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: state.list[table]?.(filters) ?? [], error: null }).then(resolve);
      return builder;
    },
    auth: {
      admin: {
        getUserById: (id: string) =>
          Promise.resolve({
            data: {
              user: {
                email: `${id.slice(-4)}@example.test`,
                email_confirmed_at: "2026-11-01T09:00:00Z",
              },
            },
          }),
      },
    },
  }),
}));

const sent: string[] = [];
vi.mock("@/server/email/send", () => ({
  sendEmail: (message: { to: string }) => {
    sent.push(message.to);
    return Promise.resolve();
  },
}));
vi.mock("@/server/email/config", () => ({ emailAppUrl: () => "https://app.example.test" }));
vi.mock("@/server/email/bank-changes", () => ({
  sendBankChangeAppliedEmail: vi.fn(),
  sendBankChangeApprovedEmail: vi.fn(),
  sendBankChangeRequestedEmail: (message: { to: string }) => {
    sent.push(message.to);
    return Promise.resolve();
  },
}));

const { notifyRunDecided, notifyRunSubmitted } = await import("@/server/payroll/run-notices");
const { notifyApproversOfBankChange } = await import("@/server/people/bank-change-notices");

const id = (n: number) => `00000000-0000-4000-8000-0000000010${String(n).padStart(2, "0")}`;
const to = (userId: string) => `${userId.slice(-4)}@example.test`;

const RUN_ROW = {
  id: RUN,
  kind: "regular",
  period_start: "2026-11-20",
  period_end: "2026-12-19",
  pay_date: "2026-12-17",
};

beforeEach(() => {
  state.single = {
    organisations: () => ({ name: "Test Ltd" }),
    profiles: () => ({ full_name: "Ada Test" }),
  };
  state.list = {};
  state.rpc = { claim_manager_email: () => true };
  state.rpcCalls = [];
  state.rpcErrors = {};
  state.tables = [];
  sent.length = 0;
});

describe("notifyRunSubmitted (money review L2)", () => {
  it("emails the confirmed approvers the database names, owners first, never the submitter, at most 5", async () => {
    const submitter = id(1);
    // In the order public.payroll_run_notice_approvers returns them (owners first).
    const approvers = [id(2), submitter, id(3), id(4), id(5), id(6), id(7)];
    state.single.payroll_run_decisions = () => ({
      id: DECISION,
      run_id: RUN,
      decision: "submitted",
      actor_id: submitter,
      worker_count: 3,
    });
    state.single.payroll_runs = () => ({ ...RUN_ROW, status: "review" });
    state.rpc.payroll_run_notice_approvers = () => approvers.map((user_id) => ({ user_id }));

    expect(await notifyRunSubmitted(ORG, DECISION)).toBe(5);
    expect(sent).toEqual([id(2), id(3), id(4), id(5), id(6)].map(to));
    const call = state.rpcCalls.find((c) => c.name === "payroll_run_notice_approvers");
    expect(call?.args).toEqual({ p_organisation_id: ORG, p_run_id: RUN });
    // The recipients come from the definer only, never a plain membership read by pack.
    expect(state.tables).not.toContain("memberships");
  });

  it("sends nothing when nobody could approve it", async () => {
    state.single.payroll_run_decisions = () => ({
      id: DECISION,
      run_id: RUN,
      decision: "submitted",
      actor_id: id(1),
      worker_count: 3,
    });
    state.single.payroll_runs = () => ({ ...RUN_ROW, status: "review" });
    state.rpc.payroll_run_notice_approvers = () => [];
    expect(await notifyRunSubmitted(ORG, DECISION)).toBe(0);
    expect(sent).toEqual([]);
  });

  it("logs the error code when the approvers can't be read, and sends nothing", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.single.payroll_run_decisions = () => ({
      id: DECISION,
      run_id: RUN,
      decision: "submitted",
      actor_id: id(1),
      worker_count: 3,
    });
    state.single.payroll_runs = () => ({ ...RUN_ROW, status: "review" });
    state.rpcErrors.payroll_run_notice_approvers = { code: "42501" };
    expect(await notifyRunSubmitted(ORG, DECISION)).toBe(0);
    expect(sent).toEqual([]);
    expect(log).toHaveBeenCalledWith("payroll.submitted_approvers_failed:", "42501");
    log.mockRestore();
  });
});

describe("notifyRunDecided", () => {
  it("tells the preparer and the submitter who are still in the company, never the decider", async () => {
    const preparer = id(11);
    const submitter = id(12);
    const approver = id(13);
    state.single.payroll_run_decisions = (filters) =>
      filters.some(([c, v]) => c === "decision" && v === "submitted")
        ? { actor_id: submitter }
        : { id: DECISION, run_id: RUN, decision: "approved", actor_id: approver, worker_count: 3 };
    state.single.payroll_runs = () => ({ ...RUN_ROW, status: "approved", prepared_by: preparer });
    const members = new Set([preparer, submitter, approver]);
    state.single.memberships = (filters) => {
      const user = filters.find(([c]) => c === "user_id")?.[1] as string;
      return members.has(user) ? { user_id: user } : null;
    };

    expect(await notifyRunDecided(ORG, DECISION)).toBe(2);
    expect(sent).toEqual([to(preparer), to(submitter)]);

    // A preparer who left the company hears nothing.
    sent.length = 0;
    members.delete(preparer);
    expect(await notifyRunDecided(ORG, DECISION)).toBe(1);
    expect(sent).toEqual([to(submitter)]);
  });
});

describe("notifyApproversOfBankChange (money review L3)", () => {
  it("asks owners, super admins and confirmed HR or Finance, not the requester or the worker", async () => {
    const owner = id(21);
    const superAdmin = id(22);
    const confirmedFinance = id(23);
    const unconfirmedHr = id(24);
    const unconfirmedCustom = id(25);
    const requester = id(26);
    const workerSelf = id(27);
    state.single.bank_detail_changes = () => ({
      id: CHANGE,
      organisation_id: ORG,
      worker_id: WORKER,
      requested_by: requester,
      raised_by_worker: false,
      status: "pending",
      bank_account_last4: "1234",
      created_at: "2026-12-04T09:00:00Z",
      applies_after: null,
      applied_at: null,
      workers: { first_name: "Tunde", last_name: "Test", staff_id: "S-1", email: null },
      organisations: { name: "Test Ltd" },
    });
    const at = "2026-11-01T09:00:00Z";
    state.list.memberships = () => [
      { user_id: owner, worker_id: null, packs: ["owner"], payroll_approver_confirmed_at: null },
      {
        user_id: superAdmin,
        worker_id: null,
        packs: ["super_admin"],
        payroll_approver_confirmed_at: null,
      },
      {
        user_id: confirmedFinance,
        worker_id: null,
        packs: ["finance"],
        payroll_approver_confirmed_at: at,
      },
      {
        user_id: unconfirmedHr,
        worker_id: null,
        packs: ["hr"],
        payroll_approver_confirmed_at: null,
      },
      {
        user_id: unconfirmedCustom,
        worker_id: null,
        packs: ["hr", "finance"],
        payroll_approver_confirmed_at: null,
      },
      {
        user_id: requester,
        worker_id: null,
        packs: ["owner"],
        payroll_approver_confirmed_at: null,
      },
      {
        user_id: workerSelf,
        worker_id: WORKER,
        packs: ["finance"],
        payroll_approver_confirmed_at: at,
      },
    ];

    expect(await notifyApproversOfBankChange(ORG, CHANGE)).toBe(3);
    expect(sent).toEqual([to(owner), to(superAdmin), to(confirmedFinance)]);
  });
});
