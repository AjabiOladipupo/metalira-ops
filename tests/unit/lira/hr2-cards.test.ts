/**
 * Role parity RP.HR-2 (docs/LIRA.md "What RP.HR-2 built"): each card's prepare step (names to
 * ids, refusals), its pin (Confirm refuses when the row moved), its preview (money effects shown,
 * refusals in paid periods and while a run is in review), the two conditional writes, and which
 * HR actions stay on the screen. The card path itself (role, area, schema, stored card, Confirm)
 * is tested in cards.test.ts; the database checks each change again when the spec runs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { hrDay } from "./hr-fixture";
import {
  HR2_IDS,
  HR2_USER,
  hr2Calendar,
  hr2Entitlement,
  hr2Loaders,
  hr2Pay,
  hr2Setup,
  hr2StaffId,
  hr2Type,
} from "./hr2-fixture";

const loaders = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const hr = vi.hoisted(() => ({
  loadWorkerDays: vi.fn(),
  loadDecisionDay: vi.fn(),
  loadOwnWorkerIds: vi.fn(),
  loadPostedDays: vi.fn(),
  loadIndex: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("@/server/capabilities/hr2-card-data", async (original) => {
  const actual = await original<typeof import("@/server/capabilities/hr2-card-data")>();
  const proxied: Record<string, unknown> = { ...actual };
  for (const name of Object.keys((await import("./hr2-fixture")).hr2Loaders())) {
    proxied[name] = (...args: unknown[]) =>
      (loaders.current[name] as (...a: unknown[]) => unknown)(...args);
  }
  return proxied;
});
vi.mock("@/server/capabilities/hr-card-data", async (original) => ({
  ...(await original<typeof import("@/server/capabilities/hr-card-data")>()),
  loadWorkerDays: hr.loadWorkerDays,
  loadDecisionDay: hr.loadDecisionDay,
  loadOwnWorkerIds: hr.loadOwnWorkerIds,
  loadPostedDays: hr.loadPostedDays,
}));
vi.mock("@/server/lira/onboarding-cards", async (original) => ({
  ...(await original<typeof import("@/server/lira/onboarding-cards")>()),
  loadIndex: hr.loadIndex,
}));
vi.mock("@/server/people/staff-id-notices", () => ({
  notifyApproversOfStaffIdCorrection: hr.notify,
}));

import { findCapability } from "@/server/capabilities/registry";
import {
  earlierDraftRows,
  movedWeekdays,
  payProblem,
  workWeekProblem,
} from "@/server/capabilities/hr2-card-previews";
import { LIRA_CARDS, isCardCapability, type CardConfig } from "@/server/lira/cards";
import {
  HR2_CARDS,
  clockOf,
  entitlementCardSpec,
  presetCardSpec,
  typeDetails,
  typesSnapshot,
  findLeaveType,
  minutesOf,
  saveTypeCardSpec,
  versionFrom,
  wholeOf,
  workDaysOf,
  workWeekCardSpec,
  zoneOffset,
} from "@/server/lira/hr2-cards";

const ORG = "00000000-0000-4000-8000-000000000001";
const ctx = { supabase: {}, organisationId: ORG, userId: HR2_USER, role: "hr" } as never;
const card = (name: string): CardConfig => HR2_CARDS[name]!;
const prepare = (name: string, raw: Record<string, unknown>) => card(name).prepare!(ctx, raw);
const pin = (name: string, data: unknown) => card(name).pin!(ctx, data as never);

const person = (id: string, name: string, staffId: string) => ({
  id,
  name,
  staffId,
  status: "active",
});
const INDEX = {
  people: [
    person(HR2_IDS.bisi, "Bisi Ade", "CS-0001"),
    person(HR2_IDS.tunde, "Tunde Bakare", "CS-0002"),
  ],
  departments: [],
  managers: [],
  sites: [],
  projects: [],
};

/** A capability's preview, run on parsed data as cards.ts does. */
async function preview(name: string, data: Record<string, unknown>) {
  const c = findCapability(name)!;
  return c.preview!({ ...(ctx as object), data: c.input!.parse(data) } as never);
}

async function refusalOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a refusal");
}

const rowsText = (p: {
  summary: string;
  changes: { label: string; before?: string; after: string }[];
}) => [p.summary, ...p.changes.flatMap((c) => [c.label, c.before ?? "", c.after])].join("\n");

beforeEach(() => {
  vi.clearAllMocks();
  loaders.current = hr2Loaders();
  hr.loadIndex.mockResolvedValue(INDEX);
  hr.loadWorkerDays.mockResolvedValue([hrDay()]);
  hr.loadDecisionDay.mockResolvedValue(hrDay());
  hr.loadOwnWorkerIds.mockResolvedValue(new Set());
  hr.loadPostedDays.mockResolvedValue(new Set());
});

describe("RP.HR-2: the cards", () => {
  it("are the eleven screen actions, each a card capability on the screen's own schema", () => {
    expect(Object.keys(HR2_CARDS).sort()).toEqual([
      "calendar.add_holiday",
      "calendar.copy_holidays",
      "calendar.remove_holiday",
      "calendar.set_work_week",
      "leave.add_entitlement_version",
      "leave.apply_preset",
      "leave.create_type",
      "leave.save_type",
      "staff_ids.request_correction",
      "staff_ids.withdraw_correction",
      "timesheets.correct",
    ]);
    for (const name of Object.keys(HR2_CARDS)) {
      const c = findCapability(name)!;
      expect(LIRA_CARDS[name], name).toBe(HR2_CARDS[name]);
      expect(isCardCapability(c), name).toBe(true);
      expect(c.input, name).toBe(HR2_CARDS[name]!.spec.schema);
      expect(HR2_CARDS[name]!.spec.area, name).toBeDefined();
    }
  });

  it("keeps the decision, the emailing and the file actions on the screen", () => {
    for (const name of [
      "staff_ids.decide_correction",
      "roster.resend_notices",
      "onboarding.cancel",
      "imports.start",
      "imports.check",
      "imports.cancel",
    ]) {
      const c = findCapability(name)!;
      expect(c.agent, name).toBe(false);
      expect(isCardCapability(c), name).toBe(false);
      expect(LIRA_CARDS[name], name).toBeUndefined();
    }
  });

  it("never lets the model set an id", () => {
    for (const [name, config] of Object.entries(HR2_CARDS)) {
      for (const key of Object.keys(config.fields)) {
        expect(
          ["workerId", "correctionId", "holidayId", "leaveTypeId", "lineId", "punchId"],
          name,
        ).not.toContain(key);
      }
    }
    expect(card("timesheets.correct").refuse).toMatchObject({
      lineId: expect.any(String),
      punchId: expect.any(String),
      correctedAt: expect.any(String),
    });
    expect(card("staff_ids.withdraw_correction").refuse).toHaveProperty("correctionId");
    expect(card("calendar.remove_holiday").refuse).toHaveProperty("holidayId");
    expect(card("leave.save_type").refuse).toHaveProperty("leaveTypeId");
  });
});

describe("the parsers", () => {
  it("read working weeks as said", () => {
    expect(workDaysOf("Mon-Fri")).toEqual([1, 2, 3, 4, 5]);
    expect(workDaysOf("weekdays")).toEqual([1, 2, 3, 4, 5]);
    expect(workDaysOf("Monday to Saturday")).toEqual([1, 2, 3, 4, 5, 6]);
    expect(workDaysOf("Mon, Wed and Fri")).toEqual([1, 3, 5]);
    expect(workDaysOf("every day")).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(workDaysOf("Fri-Mon")).toEqual([1, 5, 6, 7]);
    expect(workDaysOf("Funday")).toBeNull();
    expect(workDaysOf("")).toBeNull();
  });

  it("read minutes, clock times, whole numbers and start dates", () => {
    expect(minutesOf("8h")).toBe(480);
    expect(minutesOf("7h30")).toBe(450);
    expect(minutesOf("7:30")).toBe(450);
    expect(minutesOf("450 minutes")).toBe(450);
    expect(minutesOf("lots")).toBeNull();
    expect(clockOf("07:00")).toEqual({ h: 7, m: 0 });
    expect(clockOf("6:30 pm")).toEqual({ h: 18, m: 30 });
    expect(clockOf("12am")).toEqual({ h: 0, m: 0 });
    expect(clockOf("7")).toBeNull();
    expect(clockOf("25:00")).toBeNull();
    expect(wholeOf("15 days")).toBe(15);
    expect(wholeOf("50%")).toBe(50);
    expect(wholeOf("1.5")).toBeNull();
    expect(versionFrom("tomorrow", "2026-12-04")).toBe("2026-12-05");
    expect(versionFrom("next year", "2026-12-04")).toBe("2027-01-01");
    expect(versionFrom("1 January 2028", "2026-12-04")).toBe("2028-01-01");
    expect(versionFrom("soon", "2026-12-04")).toBeNull();
    expect(zoneOffset("Africa/Lagos", "2026-11-20T19:00")).toBe("+01:00");
    expect(zoneOffset("UTC", "2026-11-20T19:00")).toBe("+00:00");
  });

  it("find a leave type by name or code, and refuse two that fit", () => {
    const setup = hr2Setup([
      hr2Type(),
      hr2Type({ id: HR2_IDS.sick, code: "sick", name: "Sick leave" }),
    ]);
    expect(findLeaveType(setup, "annual leave")).toMatchObject({ id: HR2_IDS.annual });
    expect(findLeaveType(setup, "sick")).toMatchObject({ id: HR2_IDS.sick });
    expect(findLeaveType(setup, "leave")).toMatch(/More than one/);
    expect(findLeaveType(setup, "Study leave")).toMatch(/No leave type called Study leave/);
  });
});

describe("staff ID corrections", () => {
  it("finds the employee by name and never their own record", async () => {
    expect(
      await prepare("staff_ids.request_correction", {
        worker: "Bisi Ade",
        newStaffId: "CS-0010",
        reason: "Typo at import",
      }),
    ).toEqual({ workerId: HR2_IDS.bisi, newStaffId: "CS-0010", reason: "Typo at import" });
    hr.loadOwnWorkerIds.mockResolvedValue(new Set([HR2_IDS.bisi]));
    expect(
      await prepare("staff_ids.request_correction", {
        worker: "Bisi Ade",
        newStaffId: "CS-0010",
        reason: "Typo",
      }),
    ).toMatch(/your own staff ID/);
    expect(
      await prepare("staff_ids.request_correction", {
        worker: "Ngozi",
        newStaffId: "X",
        reason: "r",
      }),
    ).toMatch(/No active employee/);
  });

  it("previews the request with the second person, and refuses one already waiting", async () => {
    const p = await preview("staff_ids.request_correction", {
      workerId: HR2_IDS.bisi,
      newStaffId: "CS-0010",
      reason: "Typo at import",
    });
    expect(rowsText(p)).toContain("someone other than you approves");
    expect(rowsText(p)).toContain("Lira never approves it");
    expect(
      await refusalOf(
        preview("staff_ids.request_correction", {
          workerId: HR2_IDS.tunde,
          newStaffId: "CS-0099",
          reason: "Typo",
        }),
      ),
    ).toMatch(/already waiting/);
  });

  it("emails the approvers after the request is saved, as the screen does", async () => {
    await card("staff_ids.request_correction").follow!(
      {
        id: HR2_IDS.correction,
        workerId: HR2_IDS.bisi,
        oldStaffId: "CS-0001",
        newStaffId: "CS-0010",
      },
      { organisationId: ORG } as never,
    );
    expect(hr.notify).toHaveBeenCalledWith(ORG, HR2_IDS.correction);
  });

  it("withdraws only the person's own correction", async () => {
    expect(await prepare("staff_ids.withdraw_correction", { worker: "Tunde Bakare" })).toEqual({
      correctionId: HR2_IDS.correction,
    });
    expect(await prepare("staff_ids.withdraw_correction", { worker: "Bisi Ade" })).toMatch(
      /No staff ID correction is waiting/,
    );
    loaders.current = hr2Loaders("someone-else");
    expect(await prepare("staff_ids.withdraw_correction", { worker: "Tunde Bakare" })).toMatch(
      /Only the person who raised/,
    );
    expect(
      await refusalOf(
        preview("staff_ids.withdraw_correction", { correctionId: HR2_IDS.correction }),
      ),
    ).toMatch(/Only the person who raised/);
  });

  it("pins the staff ID and the waiting correction", async () => {
    const before = await pin("staff_ids.request_correction", { workerId: HR2_IDS.bisi });
    loaders.current = {
      ...hr2Loaders(),
      loadStaffIdState: async () => hr2StaffId({ staffId: "CS-0005" }),
    };
    expect(await pin("staff_ids.request_correction", { workerId: HR2_IDS.bisi })).not.toBe(before);
  });
});

describe("the calendar", () => {
  it("shows a holiday's pay effect: the period, days worked and leave", async () => {
    const p = await preview("calendar.add_holiday", { date: "2026-12-07", name: "Eid-el-Maulud" });
    const text = rowsText(p);
    expect(text).toContain("Pay period 20 Nov 2026 to 19 Dec 2026");
    expect(text).toContain("3 days not yet paid (1 approved)");
    expect(text).toContain("public-holiday extra");
    expect(text).toContain("2 requests include it");
  });

  it("says that the role hides Leave instead of a number, on every card that counts leave", async () => {
    const current = hr2Loaders();
    loaders.current = {
      ...current,
      loadDateEffects: async () => ({ workedDays: 3, approvedDays: 1, leaveRequests: null }),
      loadWorkWeekEffects: async () => ({ followers: 4, unrosteredDays: 2, leaveRequests: null }),
      loadLeaveTypeEffects: async () => ({ activeWorkers: 40, waiting: null, approvedFrom: null }),
    };
    const type = await prepare("leave.save_type", { leaveType: "Annual leave", paid: "unpaid" });
    const cards: [string, Record<string, unknown>][] = [
      ["calendar.add_holiday", { date: "2026-12-07", name: "Eid-el-Maulud" }],
      ["calendar.set_work_week", { days: [1, 2, 3, 4, 5, 6] }],
      ["leave.save_type", type as Record<string, unknown>],
      [
        "leave.add_entitlement_version",
        {
          leaveTypeId: HR2_IDS.annual,
          effectiveFrom: "2027-01-01",
          daysPerYear: "20",
          carryOverCapDays: "5",
          payPercent: "50",
          payMinServiceMonths: "6",
        },
      ],
    ];
    for (const [name, data] of cards) {
      const text = rowsText(await preview(name, data));
      expect(text, name).toContain("Your role doesn't show Leave");
      expect(text, name).not.toMatch(/null|NaN|undefined/);
    }
    // Everything else on the card stays.
    const holiday = rowsText(await preview(...cards[0]!));
    expect(holiday).toContain("3 days worked on it are affected.");
  });

  it("refuses a date already a holiday, in a paid period, while a run is in review, or for someone who can't see pay runs", async () => {
    expect(
      await refusalOf(preview("calendar.add_holiday", { date: "2026-12-25", name: "Christmas" })),
    ).toMatch(/already a holiday/);
    loaders.current = {
      ...hr2Loaders(),
      loadPayState: async () => hr2Pay({ posted: ["2026-11-03"] }),
    };
    expect(
      await refusalOf(preview("calendar.add_holiday", { date: "2026-11-03", name: "Day off" })),
    ).toMatch(/in a paid pay period/);
    loaders.current = {
      ...hr2Loaders(),
      loadPayState: async () =>
        hr2Pay({ locked: [{ start: "2026-11-20", end: "2026-12-19", status: "review" }] }),
    };
    expect(
      await refusalOf(preview("calendar.add_holiday", { date: "2026-12-07", name: "Day off" })),
    ).toMatch(/is in review/);
    expect(
      await refusalOf(preview("calendar.remove_holiday", { holidayId: HR2_IDS.holiday })),
    ).toMatch(/in review/);
    loaders.current = {
      ...hr2Loaders(),
      loadPayState: async () =>
        "Your role can't see pay runs, so Lira can't check what this does to pay.",
    };
    expect(
      await refusalOf(preview("calendar.set_work_week", { days: [1, 2, 3, 4, 5, 6] })),
    ).toMatch(/can't see pay runs/);
  });

  it("says why a calendar change is refused", () => {
    expect(payProblem(hr2Pay())).toBeNull();
    expect(payProblem(hr2Pay({ posted: ["2026-11-03"] }))).toMatch(/3 Nov 2026 is in a paid/);
    expect(
      payProblem(
        hr2Pay({ locked: [{ start: "2026-11-20", end: "2026-12-19", status: "approved" }] }),
      ),
    ).toMatch(/is approved/);
  });

  it("finds a holiday to remove by date or by name and year", async () => {
    expect(await prepare("calendar.remove_holiday", { date: "2026-10-01" })).toEqual({
      holidayId: HR2_IDS.holiday,
    });
    expect(
      await prepare("calendar.remove_holiday", { name: "independence day", year: "2026" }),
    ).toEqual({
      holidayId: HR2_IDS.holiday,
    });
    expect(await prepare("calendar.remove_holiday", { date: "2026-10-02" })).toMatch(
      /isn't a holiday/,
    );
    expect(await prepare("calendar.remove_holiday", { name: "Boxing Day", year: "2026" })).toMatch(
      /No holiday called Boxing Day/,
    );
  });

  it("shows the working week's change and who follows it", async () => {
    expect(movedWeekdays([1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6])).toEqual([6]);
    const p = await preview("calendar.set_work_week", { days: [1, 2, 3, 4, 5, 6] });
    const text = rowsText(p);
    expect(text).toContain("4 active employees with no usual days of their own");
    expect(text).toContain("2 days this period on a day that moves");
    expect(text).toContain("a day with a shift is always a working day");
    const same = await preview("calendar.set_work_week", { days: [1, 2, 3, 4, 5] });
    expect(same.changes).toEqual([]);
  });

  it("refuses a pinned holiday list or pay state that moved", async () => {
    const before = await pin("calendar.add_holiday", { date: "2026-12-07" });
    loaders.current = {
      ...hr2Loaders(),
      loadPayState: async () =>
        hr2Pay({ locked: [{ start: "2026-11-20", end: "2026-12-19", status: "review" }] }),
    };
    expect(await pin("calendar.add_holiday", { date: "2026-12-07" })).not.toBe(before);
  });
});

describe("the working week's conditional write", () => {
  const run = async (pinned: unknown, rpc: ReturnType<typeof vi.fn>) =>
    workWeekCardSpec.run({
      supabase: { rpc } as never,
      organisationId: ORG,
      userId: HR2_USER,
      pinned,
      data: { days: [1, 2, 3, 4, 5, 6] },
    } as never);

  it("saves only while the week is the one the card showed", async () => {
    const pinned = await pin("calendar.set_work_week", { days: [1, 2, 3, 4, 5, 6] });
    const rpc = vi.fn().mockResolvedValue({ data: [1, 2, 3, 4, 5, 6], error: null });
    await expect(run(pinned, rpc)).resolves.toEqual({ days: [1, 2, 3, 4, 5, 6] });
    expect(rpc).toHaveBeenCalledWith("lira_set_work_week", {
      p_organisation_id: ORG,
      p_expected: [1, 2, 3, 4, 5],
      p_days: [1, 2, 3, 4, 5, 6],
    });
  });

  it("refuses when the week or the pay state moved, before or inside the database", async () => {
    const pinned = await pin("calendar.set_work_week", {});
    const rpc = vi
      .fn()
      .mockResolvedValue({ data: null, error: { code: "MLLV8", message: "moved" } });
    await expect(run(pinned, rpc)).rejects.toThrow(/changed since the card was made/);
    loaders.current = {
      ...hr2Loaders(),
      loadCalendarState: async () => hr2Calendar({ workDays: [1, 2, 3, 4] }),
    };
    const untouched = vi.fn();
    await expect(run(pinned, untouched)).rejects.toThrow(/changed since the card was made/);
    expect(untouched).not.toHaveBeenCalled();
    await expect(run(undefined, untouched)).rejects.toThrow(/changed since the card was made/);
  });
});

describe("leave setup", () => {
  it("adds a type with safe defaults shown on the card", async () => {
    const data = await prepare("leave.create_type", {
      name: "Study leave",
      daysPerYear: "5",
      paid: "paid",
    });
    expect(data).toEqual({
      name: "Study leave",
      counting: "working_days",
      paid: "on",
      payPercent: "100",
      needsCertificate: "",
      minServiceMonths: "0",
      daysPerYear: "5",
      carryOverCapDays: "",
    });
    const p = await preview("leave.create_type", data as Record<string, unknown>);
    const text = rowsText(p);
    expect(text).toContain("Each of 40 active employees gets 5 days for 2026");
    expect(text).toContain("Paid in full");
    expect(await prepare("leave.create_type", { name: "X", daysPerYear: "5" })).toMatch(
      /paid or unpaid/,
    );
    expect(
      await prepare("leave.create_type", {
        name: "X",
        daysPerYear: "5",
        paid: "unpaid",
        payPercent: "50",
      }),
    ).toMatch(/Unpaid leave pays 0%/);
    expect(
      await refusalOf(
        preview("leave.create_type", { ...(data as object), name: "Annual leave" } as Record<
          string,
          unknown
        >),
      ),
    ).toMatch(/already exists/);
  });

  it("changes only the named details of a type and keeps the rest as stored", async () => {
    const data = await prepare("leave.save_type", { leaveType: "Annual leave", paid: "unpaid" });
    expect(data).toEqual({
      leaveTypeId: HR2_IDS.annual,
      name: "Annual leave",
      counting: "working_days",
      paid: "",
      needsCertificate: "",
      minServiceMonths: "12",
      status: "active",
    });
    const p = await preview("leave.save_type", data as Record<string, unknown>);
    expect(p.changes.map((c) => c.label)).toEqual(["Paid", "Leave pay"]);
    expect(rowsText(p)).toContain("Unpaid from 5 Dec 2026 as a new dated version");
    expect(await prepare("leave.save_type", { leaveType: "Annual leave" })).toMatch(
      /Say what to change/,
    );
    expect(
      await prepare("leave.save_type", { leaveType: "Annual leave", daysPerYear: "20" }),
    ).toMatch(/Say what to change/);
  });

  it("saves a type only while its details are the ones the card showed", async () => {
    const pinned = await pin("leave.save_type", { leaveTypeId: HR2_IDS.annual });
    const data = {
      leaveTypeId: HR2_IDS.annual,
      name: "Annual leave",
      counting: "working_days",
      paid: false,
      needsCertificate: false,
      minServiceMonths: 12,
      status: "active",
    };
    const rpc = vi.fn().mockResolvedValue({ data: HR2_IDS.annual, error: null });
    await expect(
      saveTypeCardSpec.run({ supabase: { rpc }, organisationId: ORG, pinned, data } as never),
    ).resolves.toEqual({ id: HR2_IDS.annual });
    expect(rpc).toHaveBeenCalledWith(
      "lira_save_leave_type",
      expect.objectContaining({
        p_expected: {
          name: "Annual leave",
          counting: "working_days",
          paid: true,
          needs_certificate: false,
          min_service_months: 12,
          status: "active",
          latest_version_id: HR2_IDS.version,
        },
        p_paid: false,
      }),
    );
    const moved = vi
      .fn()
      .mockResolvedValue({ data: null, error: { code: "MLLV9", message: "moved" } });
    await expect(
      saveTypeCardSpec.run({
        supabase: { rpc: moved },
        organisationId: ORG,
        pinned,
        data,
      } as never),
    ).rejects.toThrow(/changed since the card was made/);
    loaders.current = {
      ...hr2Loaders(),
      loadLeaveSetupState: async () => hr2Setup([hr2Type({ name: "Yearly" })]),
    };
    const untouched = vi.fn();
    await expect(
      saveTypeCardSpec.run({
        supabase: { rpc: untouched },
        organisationId: ORG,
        pinned,
        data,
      } as never),
    ).rejects.toThrow(/changed since the card was made/);
    expect(untouched).not.toHaveBeenCalled();
  });

  it("adds a dated entitlement version from tomorrow or a 1 January ahead, keeping unsaid values", async () => {
    expect(
      await prepare("leave.add_entitlement_version", {
        leaveType: "Annual leave",
        from: "next year",
        daysPerYear: "20",
      }),
    ).toEqual({
      leaveTypeId: HR2_IDS.annual,
      effectiveFrom: "2027-01-01",
      daysPerYear: "20",
      carryOverCapDays: "",
      payPercent: "100",
      payMinServiceMonths: "",
    });
    expect(
      await prepare("leave.add_entitlement_version", {
        leaveType: "Annual leave",
        from: "2026-06-01",
        daysPerYear: "20",
      }),
    ).toMatch(/earlier days never change/);
    expect(
      await prepare("leave.add_entitlement_version", {
        leaveType: "Annual leave",
        from: "tomorrow",
      }),
    ).toMatch(/Say what changes/);
  });

  it("shows balances and leave pay on an entitlement change", async () => {
    const p = await preview("leave.add_entitlement_version", {
      leaveTypeId: HR2_IDS.annual,
      effectiveFrom: "2027-01-01",
      daysPerYear: "20",
      carryOverCapDays: "5",
      payPercent: "50",
      payMinServiceMonths: "6",
    });
    const text = rowsText(p);
    expect(text).toContain("From 2027, each of 40 active employees is granted 20 days");
    expect(text).toContain("Balances for 2026 stay as they are");
    expect(text).toContain("3 approved requests keep the pay recorded");
    loaders.current = {
      ...hr2Loaders(),
      loadEntitlementDryRun: async () =>
        hr2Entitlement({
          effectiveFrom: "2026-12-05",
          after: {
            daysPerYear: 300,
            carryOverCapDays: null,
            payPercent: 100,
            payMinServiceMonths: null,
          },
        }),
    };
    const mid = await preview("leave.add_entitlement_version", {
      leaveTypeId: HR2_IDS.annual,
      effectiveFrom: "2026-12-05",
      daysPerYear: "300",
      carryOverCapDays: "",
      payPercent: "100",
      payMinServiceMonths: "",
    });
    expect(rowsText(mid)).toMatch(/2026 balances of 40 active employees change by \+21 days each/);
  });

  it("applies a preset with its source and the adviser line", async () => {
    expect(await prepare("leave.apply_preset", { preset: "a" })).toEqual({
      preset: "A",
      effectiveFrom: "",
    });
    expect(await prepare("leave.apply_preset", { preset: "C" })).toMatch(/preset A or B/);
    const p = await preview("leave.apply_preset", { preset: "A", effectiveFrom: "2027-01-01" });
    const text = rowsText(p);
    expect(text).toContain("docs/RULES_NIGERIA.md presets, to confirm with an adviser");
    expect(text).toContain("Each of 40 active employees is granted the new types' days for 2026");
  });

  it("pins the types so a change on the screen refuses Confirm", async () => {
    const before = await pin("leave.add_entitlement_version", { leaveTypeId: HR2_IDS.annual });
    loaders.current = {
      ...hr2Loaders(),
      loadLeaveSetupState: async () => hr2Setup([hr2Type({ paid: false })]),
    };
    expect(await pin("leave.add_entitlement_version", { leaveTypeId: HR2_IDS.annual })).not.toBe(
      before,
    );
  });
});

describe("timesheet corrections", () => {
  const ask = (over: Record<string, unknown> = {}) =>
    prepare("timesheets.correct", {
      worker: "Bisi Ade",
      date: "2026-11-20",
      change: "clock_out",
      time: "19:00",
      reason: "Clocked out at the gate by mistake",
      ...over,
    });

  it("finds the day and builds the time in the company's zone", async () => {
    expect(await ask()).toEqual({
      lineId: HR2_IDS.line,
      kind: "set_clock_out",
      reason: "Clocked out at the gate by mistake (via Lira)",
      correctedAt: "2026-11-20T19:00:00+01:00",
    });
    expect(
      await ask({ change: "minutes", time: undefined, minutes: "8h", overtime: "1h" }),
    ).toMatchObject({
      kind: "set_minutes",
      minutes: "480",
      otMinutes: "60",
    });
    expect(await ask({ change: "clock_out", time: "06:00", nextDay: "yes" })).toMatchObject({
      correctedAt: "2026-11-21T06:00:00+01:00",
    });
  });

  it("puts a night shift's early clock-out on the next day", async () => {
    hr.loadWorkerDays.mockResolvedValue([
      hrDay({ startsAt: "2026-11-20T17:00:00Z", endsAt: "2026-11-21T05:00:00Z" }),
    ]);
    expect(await ask({ time: "06:00" })).toMatchObject({
      correctedAt: "2026-11-21T06:00:00+01:00",
    });
  });

  it("sets aside the day's own punch, never one the model names", async () => {
    hr.loadWorkerDays.mockResolvedValue([
      hrDay({ inPunch: { id: HR2_IDS.punchIn, recordedAt: "2026-11-20T06:25:00Z" } as never }),
    ]);
    expect(await ask({ change: "set_aside_clock_in", time: undefined })).toMatchObject({
      kind: "void_punch",
      punchId: HR2_IDS.punchIn,
    });
    expect(await ask({ change: "set_aside_clock_out", time: undefined })).toMatch(
      /no clock-out to set aside/,
    );
  });

  it("refuses one's own day, decided, disputed, running and paid days", async () => {
    hr.loadOwnWorkerIds.mockResolvedValue(new Set([HR2_IDS.bisi]));
    expect(await ask()).toMatch(/your own timesheet/);
    hr.loadOwnWorkerIds.mockResolvedValue(new Set());
    hr.loadWorkerDays.mockResolvedValue([hrDay({ status: "approved" })]);
    expect(await ask()).toMatch(/already decided/);
    hr.loadWorkerDays.mockResolvedValue([hrDay({ status: "disputed" })]);
    expect(await ask()).toMatch(/disputes that day/);
    hr.loadWorkerDays.mockResolvedValue([hrDay({ running: true })]);
    expect(await ask()).toMatch(/hasn't finished/);
    hr.loadWorkerDays.mockResolvedValue([hrDay()]);
    hr.loadPostedDays.mockResolvedValue(new Set(["2026-11-20"]));
    expect(await ask()).toMatch(/paid pay period/);
    hr.loadPostedDays.mockResolvedValue(null);
    expect(await ask()).toMatch(/couldn't check/);
  });

  it("previews paid and billed minutes and refuses a paid period at preview too", async () => {
    const data = {
      lineId: HR2_IDS.line,
      kind: "set_clock_out",
      reason: "Clocked out at the gate by mistake (via Lira)",
      correctedAt: "2026-11-20T19:00:00+01:00",
    };
    const p = await preview("timesheets.correct", data);
    const text = rowsText(p);
    expect(text).toContain("11 h 35 min worked");
    expect(text).toContain("12 h 35 min worked");
    expect(text).toContain("billed to the client");
    expect(text).toContain("Not approved by this card");
    hr.loadPostedDays.mockResolvedValue(new Set(["2026-11-20"]));
    expect(await refusalOf(preview("timesheets.correct", data))).toMatch(/paid pay period/);
  });

  it("gives the model the summary, never the person's reason", () => {
    const out = card("timesheets.correct").forModel!(
      {} as never,
      {
        summary: "Corrects one timesheet day.",
        changes: [{ label: "Reason on the correction", after: "Private words" }],
      } as never,
      { role: "hr" },
    );
    expect(out).not.toContain("Private words");
  });

  it("keeps every row of every sample short enough to show in full", async () => {
    const samples: [string, Record<string, unknown>][] = [
      ["calendar.add_holiday", { date: "2026-12-07", name: "Eid-el-Maulud" }],
      ["calendar.remove_holiday", { holidayId: HR2_IDS.holiday }],
      ["calendar.copy_holidays", { fromYear: 2026, toYear: 2027 }],
      ["calendar.set_work_week", { days: [1, 2, 3, 4, 5, 6] }],
      [
        "leave.save_type",
        {
          leaveTypeId: HR2_IDS.annual,
          name: "Yearly",
          counting: "calendar_days",
          paid: "",
          needsCertificate: "on",
          minServiceMonths: "3",
          status: "retired",
        },
      ],
    ];
    for (const [name, data] of samples) {
      const p = await preview(name, data);
      for (const row of p.changes) {
        expect(row.after.length, `${name}: ${row.label}`).toBeLessThanOrEqual(200);
        expect((row.before ?? "").length, `${name}: ${row.label}`).toBeLessThanOrEqual(200);
      }
    }
  });
});

describe("review fixes (money M1, L2, L3; security L2, L3)", () => {
  it("refuses the working week while a run of an earlier period is in review (M1)", async () => {
    loaders.current = {
      ...hr2Loaders(),
      loadCalendarState: async () => hr2Calendar({ today: "2026-12-21" }),
      loadRunsWaiting: async () => ({
        locked: [{ start: "2026-11-20", end: "2026-12-19", status: "review" }],
        drafts: [],
      }),
    };
    expect(
      await refusalOf(preview("calendar.set_work_week", { days: [1, 2, 3, 4, 5, 6] })),
    ).toMatch(
      /20 Nov 2026 to 19 Dec 2026 is in review, and it would be worked out on the new week/,
    );
    expect(workWeekProblem({ locked: [], drafts: [] })).toBeNull();
  });

  it("lists draft runs of earlier periods on the working-week card (M1)", async () => {
    loaders.current = {
      ...hr2Loaders(),
      loadRunsWaiting: async () => ({
        locked: [],
        drafts: [
          { start: "2026-10-20", end: "2026-11-19", offCycle: false },
          { start: "2026-10-25", end: "2026-10-31", offCycle: true },
          { start: "2026-11-20", end: "2026-12-19", offCycle: false },
        ],
      }),
    };
    const p = await preview("calendar.set_work_week", { days: [1, 2, 3, 4, 5, 6] });
    const text = rowsText(p);
    expect(text).toContain("Pay period 20 Oct 2026 to 19 Nov 2026");
    expect(text).toContain("worked out on the new week when it is recalculated");
    expect(text).toContain("Off-cycle draft run, not paid yet");
    expect(
      earlierDraftRows(
        { locked: [], drafts: [{ start: "2026-11-20", end: "2026-12-19", offCycle: false }] },
        { start: "2026-11-20" },
      ),
    ).toEqual([]);
  });

  it("pins every unreleased run, so a run sent for review refuses Confirm (M1)", async () => {
    const before = await pin("calendar.set_work_week", {});
    loaders.current = {
      ...hr2Loaders(),
      loadRunsWaiting: async () => ({
        locked: [{ start: "2026-10-20", end: "2026-11-19", status: "approved" }],
        drafts: [],
      }),
    };
    expect(await pin("calendar.set_work_week", {})).not.toBe(before);
  });

  it("refuses the run lock inside the database too (L1)", async () => {
    const pinned = await pin("calendar.set_work_week", {});
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "MLLV6", message: "A pay run is in review or approved." },
    });
    await expect(
      workWeekCardSpec.run({
        supabase: { rpc },
        organisationId: ORG,
        pinned,
        data: { days: [1, 2, 3, 4, 5, 6] },
      } as never),
    ).rejects.toThrow(/A pay run is in review or approved/);
  });

  it("matches runs of any kind whose period overlaps the dates (L2)", async () => {
    const real = await vi.importActual<typeof import("@/server/capabilities/hr2-card-data")>(
      "@/server/capabilities/hr2-card-data",
    );
    const calls: [string, unknown, unknown][] = [];
    const rows = [
      // An off-cycle run starting mid-period, covering the date.
      { period_start: "2026-12-01", period_end: "2026-12-10", status: "review", kind: "off_cycle" },
      // An off-cycle draft that overlaps the range but not the date itself.
      { period_start: "2026-12-08", period_end: "2026-12-09", status: "draft", kind: "off_cycle" },
      { period_start: "2026-11-20", period_end: "2026-12-19", status: "draft", kind: "regular" },
    ];
    const chain = {
      select: () => chain,
      eq: (c: string, v: unknown) => (calls.push(["eq", c, v]), chain),
      lte: (c: string, v: unknown) => (calls.push(["lte", c, v]), chain),
      gte: (c: string, v: unknown) => (calls.push(["gte", c, v]), chain),
      in: (c: string, v: unknown) => (calls.push(["in", c, v]), chain),
      limit: async () => ({ data: rows, error: null }),
    };
    const pay = await real.loadPayState(
      {
        supabase: { from: () => chain } as never,
        organisationId: ORG,
        access: { kind: "hr", packs: new Set(["hr"]), areas: null } as never,
      },
      ["2026-12-07"],
      20,
    );
    expect(calls).toContainEqual(["lte", "period_start", "2026-12-07"]);
    expect(calls).toContainEqual(["gte", "period_end", "2026-12-07"]);
    expect(calls.some(([op, c]) => op === "in" && c === "period_start")).toBe(false);
    expect(pay).toMatchObject({
      locked: [{ start: "2026-12-01", end: "2026-12-10", status: "review" }],
      drafts: 1,
    });
  });

  it("keeps the day's overtime unless the person names it (L3)", async () => {
    hr.loadWorkerDays.mockResolvedValue([hrDay({ otMinutes: 45 })]);
    const base = {
      worker: "Bisi Ade",
      date: "2026-11-20",
      change: "minutes",
      minutes: "8h",
      reason: "Gate book",
    };
    expect(await prepare("timesheets.correct", base)).toMatchObject({
      minutes: "480",
      otMinutes: "45",
    });
    expect(await prepare("timesheets.correct", { ...base, overtime: "none" })).toMatchObject({
      otMinutes: "0",
    });
    expect(await prepare("timesheets.correct", { ...base, overtime: "0" })).toMatchObject({
      otMinutes: "0",
    });
    expect(await prepare("timesheets.correct", { ...base, overtime: "1h" })).toMatchObject({
      otMinutes: "60",
    });
  });

  it("adds an entitlement version only while the latest version is the one shown (security L2)", async () => {
    const pinned = await pin("leave.add_entitlement_version", { leaveTypeId: HR2_IDS.annual });
    const data = {
      leaveTypeId: HR2_IDS.annual,
      effectiveFrom: "2027-01-01",
      daysPerYear: 20,
      carryOverCapDays: null,
      payPercent: 100,
      payMinServiceMonths: null,
    };
    const rpc = vi.fn().mockResolvedValue({ data: {}, error: null });
    await entitlementCardSpec.run({
      supabase: { rpc },
      organisationId: ORG,
      pinned,
      data,
    } as never);
    expect(rpc).toHaveBeenCalledWith(
      "lira_add_leave_entitlement_version",
      expect.objectContaining({ p_expected_version: HR2_IDS.version, p_from: "2027-01-01" }),
    );
    const moved = vi.fn().mockResolvedValue({ data: null, error: { code: "MLLV7", message: "m" } });
    await expect(
      entitlementCardSpec.run({
        supabase: { rpc: moved },
        organisationId: ORG,
        pinned,
        data,
      } as never),
    ).rejects.toThrow(/changed since the card was made/);
  });

  it("applies a preset only while the leave types are as shown (security L2)", async () => {
    const pinned = await pin("leave.apply_preset", { preset: "A" });
    const rpc = vi.fn().mockResolvedValue({ data: {}, error: null });
    const data = { preset: "A", effectiveFrom: "" };
    await presetCardSpec.run({ supabase: { rpc }, organisationId: ORG, pinned, data } as never);
    expect(rpc).toHaveBeenCalledWith("lira_apply_leave_preset", {
      p_organisation_id: ORG,
      p_preset: "A",
      p_from: undefined,
      p_expected: {
        [HR2_IDS.annual]: {
          code: "annual",
          name: "Annual leave",
          counting: "working_days",
          paid: true,
          needs_certificate: false,
          min_service_months: 12,
          preset: hr2Type().preset,
          source_label: hr2Type().sourceLabel,
          status: "active",
          latest: HR2_IDS.version,
        },
      },
    });
    expect(typesSnapshot([])).toEqual({});
    const moved = vi.fn().mockResolvedValue({ data: null, error: { code: "MLLV7", message: "m" } });
    await expect(
      presetCardSpec.run({ supabase: { rpc: moved }, organisationId: ORG, pinned, data } as never),
    ).rejects.toThrow(/changed since the card was made/);
    loaders.current = {
      ...hr2Loaders(),
      loadLeaveSetupState: async () => hr2Setup([hr2Type({ name: "Yearly" })]),
    };
    const untouched = vi.fn();
    await expect(
      presetCardSpec.run({
        supabase: { rpc: untouched },
        organisationId: ORG,
        pinned,
        data,
      } as never),
    ).rejects.toThrow(/changed since the card was made/);
    expect(untouched).not.toHaveBeenCalled();
  });

  it("sends the latest version's id with a type's details (security L3, re-review L-2)", () => {
    expect(typeDetails(hr2Type())).toMatchObject({ latest_version_id: HR2_IDS.version });
    expect(typeDetails(hr2Type({ versions: [] }))).toMatchObject({ latest_version_id: null });
  });

  it("reads regular and off-cycle runs not discarded for the working week (re-review)", async () => {
    const real = await vi.importActual<typeof import("@/server/capabilities/hr2-card-data")>(
      "@/server/capabilities/hr2-card-data",
    );
    const calls: [string, unknown, unknown][] = [];
    const rows = [
      {
        period_start: "2026-10-25",
        period_end: "2026-10-31",
        status: "approved",
        kind: "off_cycle",
      },
      { period_start: "2026-11-20", period_end: "2026-12-19", status: "draft", kind: "regular" },
    ];
    const chain = {
      select: () => chain,
      eq: (c: string, v: unknown) => (calls.push(["eq", c, v]), chain),
      in: (c: string, v: unknown) => (calls.push(["in", c, v]), chain),
      is: (c: string, v: unknown) => (calls.push(["is", c, v]), chain),
      order: () => chain,
      limit: async () => ({ data: rows, error: null }),
    };
    const waiting = await real.loadRunsWaiting({
      supabase: { from: () => chain } as never,
      organisationId: ORG,
      access: { kind: "hr", packs: new Set(["hr"]), areas: null } as never,
    });
    expect(calls).toContainEqual(["in", "kind", ["regular", "off_cycle"]]);
    expect(calls).toContainEqual(["is", "discarded_at", null]);
    expect(waiting).toEqual({
      locked: [{ start: "2026-10-25", end: "2026-10-31", status: "approved" }],
      drafts: [{ start: "2026-11-20", end: "2026-12-19", offCycle: false }],
    });
  });
});
