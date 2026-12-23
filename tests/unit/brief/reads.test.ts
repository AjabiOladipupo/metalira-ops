/**
 * Slice ML.1: which reads a manager's morning brief makes, by role, and what happens when one is
 * slow or fails. Each read itself is the screen's own and is tested there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BriefOn } from "@/lib/brief";
import { buildToday } from "@/lib/home/today";
import { APP_AREAS, accessFromRole, type Access } from "@/lib/access";
import { plainSay } from "@/lib/words";

const calls = vi.hoisted(() => {
  const named = (name: string) => vi.fn(() => Promise.reject(new Error(`${name} not set`)));
  return {
    today: named("today"),
    board: named("board"),
    leave: named("leave"),
    rota: named("rota"),
    period: named("period"),
    holidays: named("holidays"),
    certificates: named("certificates"),
    shifts: named("shifts"),
  } as Record<string, ReturnType<typeof vi.fn>>;
});
vi.mock("@/server/home/list", () => ({ readTodayList: calls.today }));
vi.mock("@/server/workforce/attendance-board", () => ({
  BOARD_READERS: ["owner", "super_admin", "admin", "hr", "ops_manager", "line_manager"],
  loadAttendanceBoard: calls.board,
}));
vi.mock("@/server/people/leave-data", () => ({ loadLeaveRequests: calls.leave }));
vi.mock("@/server/workforce/roster-data", () => ({ loadRosterSiteWeeks: calls.rota }));
vi.mock("@/server/payroll/next-pay-day", () => ({
  loadNextPayPeriod: calls.period,
  loadHolidaysBefore: calls.holidays,
}));
vi.mock("@/server/people/certificates-data", () => ({
  loadExpiringCertificates: calls.certificates,
}));
vi.mock("@/server/workforce/roster-publish-data", () => ({
  loadMyPublishedShifts: calls.shifts,
}));

import { loadManagerBrief } from "@/server/brief/manager";
import { part, within } from "@/server/brief/within";

const state: BriefOn = {
  state: "on",
  manager: true,
  today: "2026-12-25",
  time: "07:00",
  timeZone: "Africa/Lagos",
  working: true,
  ready: true,
  morning: true,
  stopped: false,
  seen: false,
  since: "2026-12-24T06:00:00Z",
  nextOn: "2026-12-28",
  nextDay: "2026-12-28",
};
const load = (
  role: string | Access,
  modules = { shifts: true, people: true, payroll: true },
  team: string[] = [],
) =>
  loadManagerBrief({
    supabase: { rpc: async () => ({ data: team.map((id) => ({ id })), error: null }) } as never,
    userId: "u1",
    active: {
      organisationId: "o1",
      access: typeof role === "string" ? accessFromRole(role as never) : role,
    } as never,
    company: { modules, payCycleStartDay: 20, payDay: 30 } as never,
    state,
    words: async () => plainSay,
  });
const cell = (date: string, required: number, open: number) => ({
  date,
  required,
  open,
  assigned: Array.from({ length: required - open }),
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  calls.today!.mockResolvedValue(buildToday({}));
  calls.board!.mockResolvedValue({ rows: [{ status: "late" }, { status: "on_site" }] });
  calls.leave!.mockResolvedValue([
    { workerId: "w1", workerName: "Ada Obi", reason: "surgery", leaveTypeName: "Sick leave" },
    { workerId: "w1", workerName: "Ada Obi", reason: "surgery", leaveTypeName: "Sick leave" },
  ]);
  calls.rota!.mockImplementation(async (_s: unknown, _o: string, _t: string, week: string) => ({
    sites: [
      { scope: "team", week: { posts: [{ cells: [cell("2026-12-25", 9, 9)] }] } },
      {
        scope: "all",
        week: {
          posts: [
            {
              cells:
                week === "2026-12-21"
                  ? [cell("2026-12-24", 2, 2), cell("2026-12-25", 2, 1), cell("2026-12-27", 1, 1)]
                  : [cell("2026-12-28", 3, 1), cell("2026-12-29", 3, 3)],
            },
          ],
        },
      },
    ],
  }));
  calls.period!.mockResolvedValue({ payDate: "2026-12-30" });
  calls.holidays!.mockResolvedValue([]);
  calls.certificates!.mockResolvedValue([
    { state: "expired" },
    { state: "expiring" },
    { state: "valid" },
  ]);
  calls.shifts!.mockResolvedValue([
    {
      organisationId: "another",
      date: "2026-12-25",
      startsAt: "2026-12-25T06:00:00Z",
      endsAt: "2026-12-25T18:00:00Z",
      siteName: "Elsewhere",
    },
  ]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a manager's reads", () => {
  it("an owner's, with no reason for leave and nothing of another company", async () => {
    const brief = await load("owner");
    expect(Object.fromEntries(brief.lines.map((l) => [l.key, l.text]))).toEqual({
      attendance: "1 late right now.",
      // Friday to Monday: the open places on those days alone, over two weeks of the rota.
      gaps: "3 open shifts from today to Mon 28 Dec.",
      away: "1 person on leave today: Ada Obi.",
      bankDay: "Last safe day to approve bank details for the 30 Dec 2026 pay day: 26 Dec 2026.",
      certificates: "1 expired, 1 expiring soon.",
    });
    expect(JSON.stringify(brief)).not.toMatch(/surgery|sick|elsewhere/i);
    expect(brief.unchecked).toBeNull();
  });

  it("asks only for what the person's role and the company's parts open", async () => {
    const brief = await load("finance");
    for (const not of ["board", "certificates"]) expect(calls[not], not).not.toHaveBeenCalled();
    expect(brief.unchecked).toBeNull();
    vi.clearAllMocks();
    await load("owner", { shifts: false, people: true, payroll: true });
    for (const not of ["board", "rota", "shifts"]) expect(calls[not], not).not.toHaveBeenCalled();
  });

  it("without the Leave pages, says one's own team only, and nothing without a team", async () => {
    calls.leave!.mockResolvedValue([
      { workerId: "w1", workerName: "Ada Obi" },
      { workerId: "w2", workerName: "Bola Ade" },
    ]);
    const hidden = accessFromRole("custom", {
      role: { id: "r1", name: "People desk" },
      packs: ["hr"],
      areas: APP_AREAS.filter((a) => a !== "leave"),
      liraEnabled: true,
    });
    const away = async (role: string | Access, team: string[]) => {
      const brief = await load(role, undefined, team);
      expect(brief.unchecked).toBeNull();
      return brief.lines.find((l) => l.key === "away");
    };
    expect(await away(hidden, ["w2"])).toMatchObject({
      text: "1 person on leave today: Bola Ade.",
      href: "/app/team?tab=leave",
    });
    expect(await away("finance", ["w1"])).toMatchObject({
      text: "1 person on leave today: Ada Obi.",
    });
    calls.leave!.mockClear();
    for (const role of [hidden, "finance"]) expect(await away(role, [])).toBeUndefined();
    expect(calls.leave).not.toHaveBeenCalled();
  });

  it("goes on without a read that hangs or fails, and says which", async () => {
    vi.useFakeTimers();
    calls.rota!.mockReturnValue(new Promise(() => {}));
    calls.leave!.mockRejectedValue(new Error("a person's name"));
    const brief = load("owner");
    await vi.advanceTimersByTimeAsync(5_001);
    const got = await brief;
    expect(got.unchecked).toBe("Couldn't check leave today, rota just now.");
    expect(got.lines.map((l) => l.key)).toEqual(["attendance", "bankDay", "certificates"]);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("a person's name");
  });
});

describe("a part's time limit", () => {
  it("answers, fails or gives up", async () => {
    await expect(within(async () => 1, 50)).resolves.toBe(1);
    await expect(within(() => new Promise(() => {}), 5)).rejects.toMatchObject({
      name: "TimedOut",
    });
    await expect(part(false, "x", async () => 1)).resolves.toBeUndefined();
    await expect(part(true, "x", () => Promise.reject(new Error("no")))).resolves.toBeNull();
  });
});
