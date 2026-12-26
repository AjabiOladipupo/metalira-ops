import { beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({
  worker: vi.fn(),
  deciders: vi.fn(),
  opened: vi.fn(),
  tell: vi.fn(),
  swap: vi.fn(),
}));
vi.mock("@/server/people/leave-notices", () => ({
  notifyWorkerOfLeave: sent.worker,
  notifyLeaveDeciders: sent.deciders,
}));
vi.mock("@/server/people/leave-cover-notice", () => ({ notifyOpsOfOpenedShifts: sent.opened }));
vi.mock("@/server/people/leave-data", () => ({
  toHrDecisionResult: (o: { status: string; balance_after: number; open_shifts: unknown[] }) => ({
    status: o.status,
    balanceAfter: o.balance_after,
    openShifts: o.open_shifts,
  }),
}));
vi.mock("@/server/workforce/timesheet-approval", () => ({
  tellWorker: sent.tell,
  rejectedNotice: (workDate: string, reason: string) => ({ workDate, reason }),
}));
vi.mock("@/server/workforce/shift-swap-notify", () => ({ notifyShiftSwap: sent.swap }));

const { sendStandInNotices } = await import("@/server/people/stand-in-notices");

const base = { organisationId: "org", id: "id", approve: true, reason: undefined };

describe("stand-in notices", () => {
  beforeEach(() => vi.clearAllMocks());

  it("tells the worker and HR after the line step, and only the worker on a decline", async () => {
    await sendStandInNotices({ ...base, kind: "leave_line", result: { status: "pending_hr" } });
    expect(sent.worker).toHaveBeenCalledWith("org", "id", "line_manager_approved");
    expect(sent.deciders).toHaveBeenCalledWith("org", "id", "hr");
    vi.clearAllMocks();
    await sendStandInNotices({ ...base, kind: "leave_line", result: { status: "declined" } });
    expect(sent.worker).toHaveBeenCalledWith("org", "id", "line_manager_declined");
    expect(sent.deciders).not.toHaveBeenCalled();
  });

  it("tells the worker of HR's decision and operations of opened shifts", async () => {
    await sendStandInNotices({
      ...base,
      kind: "leave_hr",
      result: { status: "approved", balance_after: 4, open_shifts: [{}] },
    });
    expect(sent.worker).toHaveBeenCalledWith("org", "id", "hr_approved", { balanceAfter: 4 });
    expect(sent.opened).toHaveBeenCalledWith("org", "id");
  });

  it("tells the worker of an extra decline only", async () => {
    await sendStandInNotices({ ...base, kind: "extra_leave", result: { status: "pending_hr" } });
    expect(sent.worker).not.toHaveBeenCalled();
    await sendStandInNotices({ ...base, kind: "extra_leave", result: { status: "declined" } });
    expect(sent.worker).toHaveBeenCalledWith("org", "id", "extra_declined");
  });

  it("tells the worker of a rejected day, not an approved one", async () => {
    const result = { worker_id: "w", work_date: "2026-01-05" };
    await sendStandInNotices({ ...base, kind: "hours", result });
    expect(sent.tell).not.toHaveBeenCalled();
    await sendStandInNotices({ ...base, kind: "hours", approve: false, reason: "No", result });
    expect(sent.tell).toHaveBeenCalledWith("org", "w", { workDate: "2026-01-05", reason: "No" });
  });

  it("sends the shift notices, closing the other requests on approval", async () => {
    const publications = { site: "publication" };
    await sendStandInNotices({ ...base, kind: "shift", result: { publications } });
    expect(sent.swap.mock.calls).toEqual([
      ["org", "approved", { claimId: "id" }, publications],
      ["org", "closed", { claimId: "id" }],
    ]);
    vi.clearAllMocks();
    await sendStandInNotices({ ...base, kind: "shift", approve: false, result: {} });
    expect(sent.swap.mock.calls).toEqual([["org", "declined", { claimId: "id" }, {}]]);
  });

  it("sends nothing from the app for a claim", async () => {
    await sendStandInNotices({ ...base, kind: "claim", result: { status: "approved" } });
    for (const fn of Object.values(sent)) expect(fn).not.toHaveBeenCalled();
  });
});
