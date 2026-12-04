/**
 * Role parity HR (docs/LIRA.md "What role parity HR built"): each card's preview, its prepare
 * step (names to ids, refusals) and its pin (Confirm refuses when the row moved). The card path
 * itself (role, area, schema, stored card, Confirm) is tested in cards.test.ts; the database
 * checks each change again when the screen's own spec runs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HR_IDS, hrChange, hrDay, hrDryRun, hrLeave, hrWorker } from "./hr-fixture";

const loaders = vi.hoisted(() => ({
  loadWorkerDays: vi.fn(),
  loadDecisionDay: vi.fn(),
  loadOwnWorkerIds: vi.fn(),
  loadWorkerBasics: vi.fn(),
  loadDepartment: vi.fn(),
  loadOpenChangeRequests: vi.fn(),
  loadChangeRequest: vi.fn(),
  loadLeaveTypes: vi.fn(),
  loadLeaveBalance: vi.fn(),
  loadLeaveRequests: vi.fn(),
  previewHrDecision: vi.fn(),
  loadIndex: vi.fn(),
  loadPostedDays: vi.fn(),
  loadCurrentPayPeriod: vi.fn(),
  loadWorkerInRunUnderReview: vi.fn(),
}));
vi.mock("@/server/capabilities/hr-card-data", async (original) => ({
  ...(await original<typeof import("@/server/capabilities/hr-card-data")>()),
  loadWorkerDays: loaders.loadWorkerDays,
  loadDecisionDay: loaders.loadDecisionDay,
  loadOwnWorkerIds: loaders.loadOwnWorkerIds,
  loadWorkerBasics: loaders.loadWorkerBasics,
  loadDepartment: loaders.loadDepartment,
  loadOpenChangeRequests: loaders.loadOpenChangeRequests,
  loadChangeRequest: loaders.loadChangeRequest,
  loadLeaveTypes: loaders.loadLeaveTypes,
  loadLeaveBalance: loaders.loadLeaveBalance,
  loadPostedDays: loaders.loadPostedDays,
  loadCurrentPayPeriod: loaders.loadCurrentPayPeriod,
  loadWorkerInRunUnderReview: loaders.loadWorkerInRunUnderReview,
}));
vi.mock("@/server/people/leave-data", async (original) => ({
  ...(await original<typeof import("@/server/people/leave-data")>()),
  loadLeaveRequests: loaders.loadLeaveRequests,
  previewHrDecision: loaders.previewHrDecision,
}));
vi.mock("@/server/lira/onboarding-cards", async (original) => ({
  ...(await original<typeof import("@/server/lira/onboarding-cards")>()),
  loadIndex: loaders.loadIndex,
}));
vi.mock("@/server/business/contracts-data", async (original) => ({
  ...(await original<typeof import("@/server/business/contracts-data")>()),
  organisationToday: async () => "2026-12-04",
}));

import { findCapability } from "@/server/capabilities/registry";
import {
  ORDINARY_WORKER_FIELDS,
  NOT_FROM_LIRA,
  changeRequestProblem,
  decisionDayProblem,
  describeAddWorker,
  describeBalanceAdjust,
  describeCancelLeave,
  describeDayDecision,
  describeDepartmentUpdate,
  describeResolveChange,
  describeWorkerUpdate,
} from "@/server/capabilities/hr-card-previews";
import { changeRequestsForModel, hasLongNumber } from "@/server/capabilities/hr-card-data";
import { LIRA_CARDS, isCardCapability, type CardConfig } from "@/server/lira/cards";
import { HR_CARDS } from "@/server/lira/hr-cards";
import { LIRA_MANAGER_DECISION_CARDS } from "@/server/lira/supervisor/names";

const ORG = "00000000-0000-4000-8000-000000000001";
const ctx = { supabase: {}, organisationId: ORG, userId: "u1" } as never;

const person = (id: string, name: string, staffId: string) => ({
  id,
  name,
  staffId,
  status: "active",
});
const INDEX = {
  people: [
    person(HR_IDS.bisi, "Bisi Ade", "CS-0001"),
    person(HR_IDS.tunde, "Tunde Bakare", "CS-0002"),
    person(HR_IDS.kola, "Kola Adebayo", "CS-0003"),
  ],
  departments: [{ id: HR_IDS.department, name: "Security" }],
  managers: [],
  sites: [],
  projects: [],
};

const card = (name: string): CardConfig => HR_CARDS[name]!;
const prepare = (name: string, raw: Record<string, unknown>) => card(name).prepare!(ctx, raw);
const pin = (name: string, data: unknown) => card(name).pin!(ctx, data);

beforeEach(() => {
  vi.clearAllMocks();
  loaders.loadIndex.mockResolvedValue(INDEX);
  loaders.loadWorkerDays.mockResolvedValue([hrDay()]);
  loaders.loadDecisionDay.mockResolvedValue(hrDay());
  loaders.loadOwnWorkerIds.mockResolvedValue(new Set());
  loaders.loadWorkerBasics.mockResolvedValue(hrWorker());
  loaders.loadDepartment.mockResolvedValue({
    id: HR_IDS.department,
    name: "Security",
    headWorkerId: null,
  });
  loaders.loadOpenChangeRequests.mockResolvedValue([hrChange()]);
  loaders.loadChangeRequest.mockResolvedValue(hrChange());
  loaders.loadLeaveTypes.mockResolvedValue([
    { id: HR_IDS.annual, name: "Annual leave", active: true, paid: true },
  ]);
  loaders.loadPostedDays.mockResolvedValue(new Set());
  loaders.loadCurrentPayPeriod.mockResolvedValue({ start: "2026-11-20", end: "2026-12-19" });
  loaders.loadWorkerInRunUnderReview.mockResolvedValue(false);
  loaders.loadLeaveBalance.mockResolvedValue({ balance: 10 });
  loaders.loadLeaveRequests.mockImplementation(
    async (_s: unknown, _o: unknown, f: { statuses?: string[] | null; requestId?: string }) =>
      [hrLeave()].filter(
        (r) =>
          (!f.statuses || f.statuses.includes(r.status)) && (!f.requestId || r.id === f.requestId),
      ),
  );
  loaders.previewHrDecision.mockResolvedValue(hrDryRun());
});

describe("role parity HR: the cards", () => {
  it("are manager write cards on the screen's own specs, each with its area", () => {
    expect(Object.keys(HR_CARDS).sort()).toEqual([
      "departments.create",
      "departments.update",
      "leave.adjust_balance",
      "leave.cancel",
      "leave.decide_hr",
      "leave.decide_line_manager",
      "people.lira_add_worker",
      "people.resolve_change_request",
      "people.update_worker",
      "timesheets.approve",
      "timesheets.reject",
    ]);
    for (const [name, config] of Object.entries(HR_CARDS)) {
      const c = findCapability(name)!;
      expect(LIRA_CARDS[name], name).toBe(config);
      expect(isCardCapability(c), name).toBe(true);
      expect(c.kind, name).toBe("write");
      expect(config.spec.area, name).toBeTruthy();
    }
    expect(card("timesheets.approve").spec.area).toBe("timesheets");
    expect(card("leave.decide_hr").spec.area).toBe("leave");
    expect(card("people.update_worker").spec.area).toBe("people");
  });

  it("names its decision cards for the registry test, one day or request each", () => {
    expect([...LIRA_MANAGER_DECISION_CARDS].sort()).toEqual([
      "leave.decide_hr",
      "leave.decide_line_manager",
      "people.resolve_change_request",
      "probation.confirm",
      "timesheets.approve",
      "timesheets.reject",
    ]);
  });

  it("pins every card that changes an existing row", () => {
    for (const name of Object.keys(HR_CARDS)) {
      const creates = name === "departments.create" || name === "people.lira_add_worker";
      expect(Boolean(card(name).pin), name).toBe(!creates);
      if (!creates) expect(card(name).pinMessage, name).toMatch(/since the card was made/);
    }
  });

  it("refuses the personal-number and contact fields as tool input", () => {
    const update = card("people.update_worker");
    for (const field of ["phone", "email", "nin", "rsaPin", "tin", "bankAccountNumber"]) {
      expect(update.refuse?.[field], field).toBeTruthy();
    }
    const shape = Object.keys((update.toolInput as unknown as { shape: object }).shape);
    expect(shape.sort()).toEqual(["person", ...ORDINARY_WORKER_FIELDS].sort());
    const add = Object.keys(
      (card("people.lira_add_worker").toolInput as unknown as { shape: object }).shape,
    );
    expect(add).not.toContain("phone");
    expect(add).not.toContain("nin");
    expect(add).not.toContain("payType");
  });
});

describe("timesheet day cards", () => {
  it("describes an approval and a rejection", () => {
    const approve = describeDayDecision(hrDay({ otMinutes: 30 }), "approve", null);
    expect(approve.summary).toMatch(/^Approves Bisi Ade's day on 20 Nov 2026/);
    expect(approve.changes.map((c) => c.label)).toContain("Overtime approved");
    expect(approve.changes[0]!.after).toBe("Approved");
    expect(approve.changes.find((c) => c.label === "Flags you approve with it")?.after).toBe(
      "Late",
    );
    const reject = describeDayDecision(hrDay(), "reject", "Was not on site");
    expect(reject.changes.find((c) => c.label === "Reason the worker sees")?.after).toBe(
      "Was not on site",
    );
  });

  it("leaves own, disputed, decided, running and flagged days to the screen", () => {
    expect(decisionDayProblem(hrDay(), new Set([HR_IDS.bisi]))).toMatch(/your own/);
    expect(decisionDayProblem(hrDay({ canDecide: false }))).toMatch(/report to you/);
    expect(decisionDayProblem(hrDay({ status: "disputed" }))).toMatch(/disputes/);
    expect(decisionDayProblem(hrDay({ status: "approved" }))).toMatch(/already decided/);
    expect(decisionDayProblem(hrDay({ running: true }))).toMatch(/hasn't finished/);
    expect(decisionDayProblem(hrDay({ needsReview: true }))).toMatch(/needs a look/);
    expect(decisionDayProblem(hrDay())).toBeNull();
    expect(() => describeDayDecision(hrDay({ status: "disputed" }), "approve", null)).toThrow(
      /disputes/,
    );
  });

  it("finds the day by name and date, and never sends an id from the model", async () => {
    await expect(
      prepare("timesheets.approve", { worker: "Bisi Ade", date: "2026-11-20" }),
    ).resolves.toEqual({ lineId: HR_IDS.line });
    expect(loaders.loadWorkerDays).toHaveBeenCalledWith(ctx, HR_IDS.bisi, "2026-11-20", {
      refresh: true,
    });
    await expect(
      prepare("timesheets.reject", { worker: "CS-0001", date: "2026-11-20" }),
    ).resolves.toMatch(/Say why/);
    await expect(
      prepare("timesheets.approve", { worker: "Bisi Ade", date: "20 Nov" }),
    ).resolves.toMatch(/as a date/);
  });

  it("refuses the person's own day, and a date with two days", async () => {
    loaders.loadOwnWorkerIds.mockResolvedValue(new Set([HR_IDS.bisi]));
    await expect(
      prepare("timesheets.approve", { worker: "Bisi Ade", date: "2026-11-20" }),
    ).resolves.toMatch(/your own/);
    loaders.loadOwnWorkerIds.mockResolvedValue(new Set());
    loaders.loadWorkerDays.mockResolvedValue([hrDay(), hrDay({ id: HR_IDS.request })]);
    await expect(
      prepare("timesheets.approve", { worker: "Bisi Ade", date: "2026-11-20" }),
    ).resolves.toMatch(/more than one day/);
  });

  // Owner's decision (4 Dec 2026): a flagged day may be approved, every flag on the card.
  it("approves a flagged day, showing every flag and the overtime", () => {
    const day = hrDay({
      exceptions: ["supervisor", "outside", "no_clock_out"] as never,
      otMinutes: 90,
    });
    expect(decisionDayProblem(day)).toBeNull();
    const preview = describeDayDecision(day, "approve", null);
    const flags = preview.changes.find((c) => c.label === "Flags you approve with it")!.after;
    expect(flags.split(", ")).toHaveLength(3);
    expect(preview.changes.find((c) => c.label === "Overtime approved")?.after).toBe("1 h 30 min");
  });

  // Money review M1 (PR #147): never a day in a paid pay period, as L2.7 and the crew cards.
  it("refuses a day in a paid pay period, or when that can't be checked", async () => {
    loaders.loadPostedDays.mockResolvedValue(new Set(["2026-11-20"]));
    for (const name of ["timesheets.approve", "timesheets.reject"]) {
      await expect(
        prepare(name, { worker: "Bisi Ade", date: "2026-11-20", reason: "x" }),
        name,
      ).resolves.toBe("That day is in a paid pay period. Decide it on the Timesheets screen.");
    }
    expect(loaders.loadPostedDays).toHaveBeenCalledWith(ctx, "2026-11-20", "2026-11-20");
    loaders.loadPostedDays.mockResolvedValue(null);
    await expect(
      prepare("timesheets.approve", { worker: "Bisi Ade", date: "2026-11-20" }),
    ).resolves.toMatch(/paid pay period/);
  });

  it("moves the pin when a run is approved before Confirm", async () => {
    const before = await pin("timesheets.approve", { lineId: HR_IDS.line });
    loaders.loadPostedDays.mockResolvedValue(new Set(["2026-11-20"]));
    expect(await pin("timesheets.approve", { lineId: HR_IDS.line })).not.toBe(before);
  });

  it("pins the day: a punch, flag or minute that moves changes the pin", async () => {
    const before = await pin("timesheets.approve", { lineId: HR_IDS.line });
    expect(await pin("timesheets.approve", { lineId: HR_IDS.line })).toBe(before);
    for (const moved of [
      { workedMinutes: 700 },
      { exceptions: ["late", "early_leave"] as never },
      { status: "approved" as const },
      { corrections: 1 },
    ]) {
      loaders.loadDecisionDay.mockResolvedValue(hrDay(moved));
      expect(
        await pin("timesheets.approve", { lineId: HR_IDS.line }),
        JSON.stringify(moved),
      ).not.toBe(before);
    }
  });
});

describe("leave cards", () => {
  it("decides one request at step 2, and never marks a certificate seen", async () => {
    await expect(
      prepare("leave.decide_hr", { worker: "Tunde Bakare", decision: "approved" }),
    ).resolves.toEqual({ requestId: HR_IDS.request, decision: "approved", certificateSeen: "" });
    loaders.loadLeaveRequests.mockResolvedValue([
      hrLeave({ needsCertificate: true, leaveTypeName: "Sick leave" }),
    ]);
    await expect(
      prepare("leave.decide_hr", { worker: "Tunde Bakare", decision: "approved" }),
    ).resolves.toMatch(/certificate checked first/);
    // Declining needs no certificate, but needs a note.
    await expect(
      prepare("leave.decide_hr", { worker: "Tunde Bakare", decision: "declined" }),
    ).resolves.toMatch(/Say why/);
    await expect(
      prepare("leave.decide_hr", {
        worker: "Tunde Bakare",
        decision: "declined",
        note: "Clashes with the audit",
      }),
    ).resolves.toEqual({
      requestId: HR_IDS.request,
      decision: "declined",
      note: "Clashes with the audit",
      certificateSeen: "",
    });
    expect(card("leave.decide_hr").refuse?.certificateSeen).toMatch(/never through Lira/);
  });

  it("asks for the first day when a person has two requests", async () => {
    loaders.loadLeaveRequests.mockResolvedValue([
      hrLeave(),
      hrLeave({ id: HR_IDS.change, startDate: "2027-01-04", endDate: "2027-01-08" }),
    ]);
    await expect(
      prepare("leave.decide_hr", { worker: "Tunde Bakare", decision: "approved" }),
    ).resolves.toMatch(/2 requests waiting for HR/);
    await expect(
      prepare("leave.decide_hr", {
        worker: "CS-0002",
        from: "2027-01-04",
        decision: "approved",
      }),
    ).resolves.toMatchObject({ requestId: HR_IDS.change });
  });

  // Security review L2 (PR #147): the employee first, never by first name, never a shared name.
  it("finds the employee before the request, refusing a first name or a shared name", async () => {
    await expect(
      prepare("leave.decide_hr", { worker: "Tunde", decision: "approved" }),
    ).resolves.toMatch(/No active employee called Tunde/);
    loaders.loadIndex.mockResolvedValue({
      ...INDEX,
      people: [...INDEX.people, person(HR_IDS.change, "Tunde Bakare", "CS-0009")],
    });
    for (const name of ["leave.decide_hr", "leave.cancel"]) {
      await expect(
        prepare(name, { worker: "Tunde Bakare", decision: "approved", reason: "x" }),
        name,
      ).resolves.toMatch(/2 employees are called Tunde Bakare/);
    }
    await expect(
      prepare("people.resolve_change_request", { worker: "Tunde Bakare", decision: "done" }),
    ).resolves.toMatch(/2 employees are called/);
    // Another employee's request never matches by name.
    loaders.loadIndex.mockResolvedValue(INDEX);
    loaders.loadLeaveRequests.mockResolvedValue([hrLeave({ workerId: HR_IDS.kola })]);
    await expect(
      prepare("leave.decide_hr", { worker: "Tunde Bakare", decision: "approved" }),
    ).resolves.toMatch(/No leave request waiting for HR is from Tunde Bakare/);
  });

  it("takes only requests the person may decide at that step", async () => {
    loaders.loadLeaveRequests.mockResolvedValue([hrLeave({ canDecideStep2: false })]);
    await expect(
      prepare("leave.decide_hr", { worker: "Tunde Bakare", decision: "approved" }),
    ).resolves.toMatch(/No leave request waiting for HR/);
    await expect(
      prepare("leave.decide_line_manager", { worker: "Tunde Bakare", decision: "approved" }),
    ).resolves.toMatch(/No leave request waiting for you at step 1/);
  });

  it("pins step 2 on the request and its dry run", async () => {
    const data = { requestId: HR_IDS.request, decision: "approved", note: null };
    const before = await pin("leave.decide_hr", data);
    expect(await pin("leave.decide_hr", data)).toBe(before);
    loaders.previewHrDecision.mockResolvedValue(hrDryRun({ balanceBefore: 12, balanceAfter: 7 }));
    expect(await pin("leave.decide_hr", data)).not.toBe(before);
    loaders.previewHrDecision.mockResolvedValue(hrDryRun());
    loaders.loadLeaveRequests.mockResolvedValue([hrLeave({ endDate: "2026-12-19", days: 6 })]);
    expect(await pin("leave.decide_hr", data)).not.toBe(before);
  });

  it("names the request on step 2's card", async () => {
    const context = await card("leave.decide_hr").context!(ctx, { requestId: HR_IDS.request });
    expect(context.rows?.map((r) => r.after)).toContain("Tunde Bakare (CS-0002)");
  });

  // Money review L1 (PR #147): paid or not, its percent, and a paid period's effect.
  it("shows how the leave is paid, and what the next run does in a paid period", async () => {
    const rowsOf = async (data: Record<string, unknown>) =>
      (await card("leave.decide_hr").context!(ctx, { requestId: HR_IDS.request, ...data })).rows!;
    expect((await rowsOf({ decision: "approved" })).find((r) => r.label === "Pay")?.after).toBe(
      "Paid in full (100% of wages)",
    );
    loaders.loadLeaveRequests.mockResolvedValue([hrLeave({ payPercent: 50 })]);
    loaders.loadPostedDays.mockResolvedValue(new Set(["2026-12-15"]));
    const approved = await rowsOf({ decision: "approved" });
    expect(approved.find((r) => r.label === "Pay")?.after).toBe("Part paid (50% of wages)");
    expect(approved.find((r) => r.label === "Paid pay period")?.after).toBe(
      "The next pay run deducts these days",
    );
    const declined = await rowsOf({ decision: "declined" });
    expect(declined.find((r) => r.label === "Paid pay period")).toBeUndefined();
    loaders.loadLeaveTypes.mockResolvedValue([
      { id: HR_IDS.annual, name: "Annual leave", active: true, paid: false },
    ]);
    expect((await rowsOf({ decision: "approved" })).find((r) => r.label === "Pay")?.after).toBe(
      "Unpaid leave",
    );
    loaders.loadPostedDays.mockResolvedValue(null);
    expect(
      (await rowsOf({ decision: "approved" })).find((r) => r.label === "Paid pay period")?.after,
    ).toMatch(/Couldn't check/);
  });

  it("says a cancelled approved leave in a paid period is refunded", () => {
    const approved = hrLeave({ status: "approved", payPercent: 0 });
    const preview = describeCancelLeave(
      approved,
      { reason: "Moved" },
      {
        typePaid: true,
        posted: true,
      },
    );
    expect(preview.changes.find((c) => c.label === "Paid pay period")?.after).toBe(
      "The next pay run refunds these days",
    );
    expect(preview.changes.find((c) => c.label === "Pay")?.after).toBe("Unpaid (0% of wages)");
    // A request not yet approved took nothing from pay.
    const waiting = describeCancelLeave(
      hrLeave(),
      { reason: "Moved" },
      {
        typePaid: true,
        posted: true,
      },
    );
    expect(waiting.changes.find((c) => c.label === "Paid pay period")).toBeUndefined();
  });

  it("cancels with a reason and pins the request", async () => {
    await expect(prepare("leave.cancel", { worker: "Tunde Bakare" })).resolves.toMatch(/Say why/);
    await expect(
      prepare("leave.cancel", { worker: "CS-0002", reason: "Moved to January" }),
    ).resolves.toEqual({ requestId: HR_IDS.request, reason: "Moved to January" });
    const before = await pin("leave.cancel", { requestId: HR_IDS.request });
    loaders.loadLeaveRequests.mockResolvedValue([hrLeave({ status: "approved" })]);
    expect(await pin("leave.cancel", { requestId: HR_IDS.request })).not.toBe(before);
  });

  it("adjusts a balance, this year when none is said, never below 0", async () => {
    await expect(
      prepare("leave.adjust_balance", {
        worker: "Bisi Ade",
        leaveType: "annual leave",
        days: "-2",
        reason: "Took two days in July, not recorded",
      }),
    ).resolves.toEqual({
      workerId: HR_IDS.bisi,
      leaveTypeId: HR_IDS.annual,
      year: "2026",
      days: "-2",
      reason: "Took two days in July, not recorded",
    });
    await expect(
      prepare("leave.adjust_balance", { worker: "Bisi Ade", leaveType: "Study", reason: "x" }),
    ).resolves.toMatch(/No leave type called Study/);
    const preview = describeBalanceAdjust(hrWorker(), "Annual leave", 10, {
      year: 2026,
      days: -2,
      reason: "Correction",
    });
    expect(preview.summary).toBe("Takes 2 days from Bisi Ade's annual leave for 2026: 10 to 8.");
    expect(() =>
      describeBalanceAdjust(hrWorker(), "Annual leave", 1, { year: 2026, days: -2, reason: "x" }),
    ).toThrow(/below 0/);
    const data = { workerId: HR_IDS.bisi, leaveTypeId: HR_IDS.annual, year: 2026 };
    const before = await pin("leave.adjust_balance", data);
    loaders.loadLeaveBalance.mockResolvedValue({ balance: 9 });
    expect(await pin("leave.adjust_balance", data)).not.toBe(before);
  });
});

describe("change request cards", () => {
  it("closes only name, work and other requests without a personal number", () => {
    expect(changeRequestProblem(hrChange())).toBeNull();
    expect(changeRequestProblem(hrChange({ topic: "work" }))).toBeNull();
    for (const topic of ["phone", "email", "next_of_kin", "nin", "tax_pension", "bank"]) {
      expect(changeRequestProblem(hrChange({ topic: topic as never })), topic).toMatch(
        /personal numbers/,
      );
    }
    expect(
      changeRequestProblem(hrChange({ topic: "other", details: "New number 0803 123 4567" })),
    ).toMatch(/personal numbers/);
    expect(changeRequestProblem(hrChange({ status: "done" as never }))).toMatch(/already/);
    expect(hasLongNumber("0803-123-4567")).toBe(true);
    expect(hasLongNumber("Since 12 June 2026")).toBe(false);
  });

  it("describes the decision and says the record is not changed by it", () => {
    const preview = describeResolveChange(hrChange(), { decision: "done", note: null });
    expect(preview.changes.find((c) => c.label === "Record")?.after).toBe(
      "Not changed by this card",
    );
    expect(preview.changes.find((c) => c.label === "Request")?.after).toBe("Done");
  });

  it("finds the request by worker and topic, and keeps its text from the model", async () => {
    await expect(
      prepare("people.resolve_change_request", {
        worker: "Bisi Ade",
        topic: "name",
        decision: "done",
      }),
    ).resolves.toEqual({ requestId: HR_IDS.change, decision: "done" });
    await expect(
      prepare("people.resolve_change_request", {
        worker: "Bisi Ade",
        topic: "colour",
        decision: "done",
      }),
    ).resolves.toMatch(/what the request is about/);
    loaders.loadOpenChangeRequests.mockResolvedValue([hrChange({ topic: "phone" as never })]);
    await expect(
      prepare("people.resolve_change_request", { worker: "Bisi Ade", decision: "done" }),
    ).resolves.toMatch(/personal numbers/);
    const shown = describeResolveChange(hrChange(), { decision: "done", note: null });
    const said = card("people.resolve_change_request").forModel!({ decision: "done" }, shown, {
      role: "hr",
    });
    expect(JSON.stringify(shown)).toContain("Adeyemi");
    expect(JSON.stringify(said)).not.toContain("Adeyemi");
    const read = changeRequestsForModel([hrChange(), hrChange({ topic: "phone" as never })]);
    expect(JSON.stringify(read)).not.toContain("wedding");
    expect(read.requests.map((r) => r.liraMayClose)).toEqual([true, false]);
  });

  it("pins the request", async () => {
    const before = await pin("people.resolve_change_request", { requestId: HR_IDS.change });
    loaders.loadChangeRequest.mockResolvedValue(hrChange({ status: "declined" as never }));
    expect(await pin("people.resolve_change_request", { requestId: HR_IDS.change })).not.toBe(
      before,
    );
  });
});

describe("employee cards", () => {
  it("changes ordinary fields only", () => {
    const preview = describeWorkerUpdate(hrWorker(), {
      workerId: HR_IDS.bisi,
      lastName: "Adeyemi",
      employmentType: "contract",
    } as never);
    expect(preview.changes).toEqual([
      { label: "Employee", after: "Bisi Ade (CS-0001)" },
      { label: "Last name", before: "Ade", after: "Adeyemi" },
      { label: "Employment type", before: "Permanent", after: "Contract" },
      { label: "Pay", after: "Changes how pay is worked out from the next calculation" },
    ]);
    const nameOnly = describeWorkerUpdate(hrWorker(), {
      workerId: HR_IDS.bisi,
      lastName: "Adeyemi",
    } as never);
    expect(nameOnly.changes.find((c) => c.label === "Pay")).toBeUndefined();
    for (const extra of [{ nin: "12345678901" }, { phone: "08031234567" }, { tin: "1" }]) {
      expect(
        () => describeWorkerUpdate(hrWorker(), { workerId: HR_IDS.bisi, ...extra } as never),
        JSON.stringify(extra),
      ).toThrow(/ordinary details only/);
    }
  });

  it("finds the employee and keeps only the ordinary fields", async () => {
    await expect(
      prepare("people.update_worker", { person: "Bisi Ade", jobTitle: "Senior guard", nin: "1" }),
    ).resolves.toEqual({ workerId: HR_IDS.bisi, jobTitle: "Senior guard" });
    await expect(prepare("people.update_worker", { person: "Bisi Ade" })).resolves.toMatch(
      /Say what to change/,
    );
    const before = await pin("people.update_worker", { workerId: HR_IDS.bisi });
    loaders.loadWorkerBasics.mockResolvedValue(hrWorker({ jobTitle: "Supervisor" }));
    expect(await pin("people.update_worker", { workerId: HR_IDS.bisi })).not.toBe(before);
  });

  // Money review L2 (PR #147): no pay-field change while the worker is in a submitted run.
  it("refuses a pay-field change while the employee is in a run in review or approved", async () => {
    const data = { workerId: HR_IDS.bisi, startDate: "2026-02-01" } as never;
    expect(() => describeWorkerUpdate(hrWorker(), data, true)).toThrow(
      "That employee is in a pay run waiting for approval or release. Change it on People after the run is released or returned.",
    );
    expect(() => describeWorkerUpdate(hrWorker(), data, null)).toThrow(/couldn't check/);
    // A name change doesn't touch pay, so a run in review doesn't stop it.
    expect(() =>
      describeWorkerUpdate(
        hrWorker(),
        { workerId: HR_IDS.bisi, lastName: "Adeyemi" } as never,
        true,
      ),
    ).not.toThrow();
    const pinData = { workerId: HR_IDS.bisi, startDate: "2026-02-01" };
    const before = await pin("people.update_worker", pinData);
    loaders.loadWorkerInRunUnderReview.mockResolvedValue(true);
    expect(await pin("people.update_worker", pinData)).not.toBe(before);
  });

  it("adds an employee with no pay, contact or bank details, never a second record", async () => {
    await expect(
      prepare("people.lira_add_worker", {
        firstName: "Ada",
        lastName: "Obi",
        employmentType: "casual",
        startDate: "2026-12-07",
        department: "Security",
        lineManager: "Kola Adebayo",
      }),
    ).resolves.toEqual({
      firstName: "Ada",
      lastName: "Obi",
      employmentType: "casual",
      startDate: "2026-12-07",
      departmentId: HR_IDS.department,
      lineManagerWorkerId: HR_IDS.kola,
    });
    await expect(
      prepare("people.lira_add_worker", {
        firstName: "bisi",
        lastName: "ade",
        employmentType: "casual",
        startDate: "2026-12-07",
      }),
    ).resolves.toMatch(/already called Bisi Ade/);
    const preview = describeAddWorker(
      {
        firstName: "Ada",
        lastName: "Obi",
        jobTitle: null,
        employmentType: "casual",
        startDate: "2026-12-07",
        departmentId: null,
        lineManagerWorkerId: null,
        lineManagerMembershipId: null,
      } as never,
      { department: null, lineManager: null },
    );
    expect(preview.changes.find((c) => c.label === "Not added by Lira")?.after).toBe(NOT_FROM_LIRA);
    expect(preview.changes.find((c) => c.label === "Pay run")).toBeUndefined();
  });

  // Money review L3 (PR #147): a start inside the current period holds that run back.
  it("says the new employee blocks the current pay run until pay and tax are set", () => {
    const data = {
      firstName: "Ada",
      lastName: "Obi",
      jobTitle: null,
      employmentType: "casual",
      startDate: "2026-12-07",
      departmentId: null,
      lineManagerWorkerId: null,
      lineManagerMembershipId: null,
    } as never;
    const names = { department: null, lineManager: null };
    const inPeriod = describeAddWorker(data, names, { start: "2026-11-20", end: "2026-12-19" });
    expect(inPeriod.changes.find((c) => c.label === "Pay run")?.after).toBe(
      "Blocks the pay run for 20 Nov 2026 to 19 Dec 2026 until pay and tax state are set on People",
    );
    const later = describeAddWorker(data, names, { start: "2026-10-20", end: "2026-11-19" });
    expect(later.changes.find((c) => c.label === "Pay run")).toBeUndefined();
  });

  // Security review L1 (PR #147): the registry's action refuses; only the card runs the spec.
  it("refuses the add-employee action called directly", async () => {
    expect(findCapability("people.lira_add_worker")?.action).toEqual({
      module: "src/server/lira/hr-actions.ts",
      export: "liraAddWorkerAction",
    });
    const { liraAddWorkerAction } = await import("@/server/lira/hr-actions");
    await expect(liraAddWorkerAction()).resolves.toMatchObject({ ok: false, status: 403 });
  });
});

describe("department cards", () => {
  it("refuses a name already taken and finds the head", async () => {
    await expect(prepare("departments.create", { name: "security" })).resolves.toMatch(
      /already a department/,
    );
    await expect(
      prepare("departments.create", { name: "Cleaning", head: "CS-0003" }),
    ).resolves.toEqual({ name: "Cleaning", headWorkerId: HR_IDS.kola });
  });

  it("keeps the name or head not mentioned, and pins the department", async () => {
    await expect(
      prepare("departments.update", { department: "Security", head: "Kola Adebayo" }),
    ).resolves.toEqual({
      departmentId: HR_IDS.department,
      name: "Security",
      headWorkerId: HR_IDS.kola,
    });
    expect(
      describeDepartmentUpdate(
        { name: "Security", head: "No head" },
        { name: "Security", head: "No head" },
      ).summary,
    ).toMatch(/already reads like that/);
    const before = await pin("departments.update", { departmentId: HR_IDS.department });
    loaders.loadDepartment.mockResolvedValue({
      id: HR_IDS.department,
      name: "Security",
      headWorkerId: HR_IDS.bisi,
    });
    expect(await pin("departments.update", { departmentId: HR_IDS.department })).not.toBe(before);
  });
});
