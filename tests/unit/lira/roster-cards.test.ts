/**
 * Slice L2.7, decisions 29 (sick call) and 35 (a line manager's shift changes): the one-row
 * previews behind the `roster.assign`, `roster.remove_assignment`, `team.assign_shift` and
 * `team.remove_shift` cards, and the `team.shifts` read that gives a line manager the ids. The
 * card path itself (role, schema, stored card, Confirm) is tested in cards.test.ts; the database
 * checks the change again at Confirm (tests/rls/roster.test.ts, team-roster.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const loaders = vi.hoisted(() => ({
  loadRequiredShifts: vi.fn(),
  loadOpenShifts: vi.fn(),
  loadTeamShifts: vi.fn(),
  loadTeamMembers: vi.fn(),
  loadRosterSettings: vi.fn(async () => ({
    timeZone: "Africa/Lagos",
    weeklyStandardMinutes: 2400,
  })),
}));
vi.mock("@/server/business/activation-data", async (original) => ({
  ...(await original<typeof import("@/server/business/activation-data")>()),
  loadRequiredShifts: loaders.loadRequiredShifts,
}));
vi.mock("@/server/workforce/roster-data", async (original) => ({
  ...(await original<typeof import("@/server/workforce/roster-data")>()),
  loadRosterSettings: loaders.loadRosterSettings,
}));
vi.mock("@/server/people/team-board", async (original) => ({
  ...(await original<typeof import("@/server/people/team-board")>()),
  loadOpenShifts: loaders.loadOpenShifts,
  loadTeamShifts: loaders.loadTeamShifts,
}));
vi.mock("@/server/people/team", async (original) => ({
  ...(await original<typeof import("@/server/people/team")>()),
  loadTeamMembers: loaders.loadTeamMembers,
}));

import { addDays, todayIn } from "@/lib/dates";
import { findCapability } from "@/server/capabilities/registry";
import {
  previewRosterAssign,
  previewRosterRemove,
  previewTeamAssign,
  previewTeamRemove,
} from "@/server/capabilities/roster-card-previews";
import type { MutationContext } from "@/server/identity/mutate";
import { LIRA_CARDS, isCardCapability } from "@/server/lira/cards";
import { LIRA_LINKS } from "@/server/lira/links";
import { LIRA_MANAGER_DECISION_CARDS } from "@/server/lira/supervisor/names";
import { loadTeamRosterForLira } from "@/server/people/team-roster-read";

type Row = Record<string, unknown>;

const ORG = "00000000-0000-4000-8000-000000000001";
const POST = "00000000-0000-4000-8000-0000000000a1";
const SITE = "00000000-0000-4000-8000-0000000000a2";
const SHIFT = "00000000-0000-4000-8000-0000000000a3";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a4";
const BISI = "00000000-0000-4000-8000-0000000000a5";
const MUSA = "00000000-0000-4000-8000-0000000000a6";
const DAY = "2026-12-04";

function fakeDb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      const builder: Record<string, unknown> = {};
      for (const m of ["select", "in"]) builder[m] = () => builder;
      builder.eq = (column: string, value: unknown) => {
        rows = rows.filter((r) => !(column in r) || r[column] === value);
        return builder;
      };
      builder.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      builder.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve);
      return builder;
    },
  };
}

const assignment = (status = "assigned") => ({
  id: ASSIGNMENT,
  worker_id: MUSA,
  shift_id: SHIFT,
  site_id: SITE,
  shift_date: DAY,
  starts_at: `${DAY}T06:00:00Z`,
  ends_at: `${DAY}T18:00:00Z`,
  status,
});

function tables(over: Record<string, Row[]> = {}) {
  return {
    workers: [
      { id: BISI, first_name: "Bisi", last_name: "Ade", staff_id: "EMP-7" },
      { id: MUSA, first_name: "Musa", last_name: "Bello", staff_id: "EMP-1" },
    ],
    sites: [{ id: SITE, name: "Apapa Warehouse 3" }],
    posts: [{ id: POST, name: "Gate A · Day" }],
    shifts: [{ id: SHIFT, post_id: POST, shift_date: DAY }],
    shift_assignments: [assignment()],
    ...over,
  };
}

function ctx<D>(data: D, db = fakeDb(tables())) {
  return {
    supabase: db,
    organisationId: ORG,
    userId: "00000000-0000-4000-8000-0000000000u1",
    role: "owner",
    data,
  } as unknown as MutationContext & { data: D };
}

const requiredShift = {
  requirementId: POST,
  postId: POST,
  siteId: SITE,
  contractId: POST,
  postName: "Gate A · Day",
  role: "Guard",
  band: "Day",
  date: DAY,
  startsAt: `${DAY}T07:00`,
  endsAt: `${DAY}T19:00`,
  requiredCount: 2,
};
const openShift = {
  postId: POST,
  postName: "Gate A · Day",
  siteId: SITE,
  siteName: "Apapa Warehouse 3",
  shiftDate: DAY,
  startsAt: `${DAY}T06:00:00Z`,
  endsAt: `${DAY}T18:00:00Z`,
  required: 2,
  assigned: 1,
};
const teamShift = {
  ...openShift,
  assignmentId: ASSIGNMENT,
  workerId: MUSA,
  canRemove: true,
};
const member = (id: string, firstName: string, lastName: string, staffId: string) => ({
  id,
  firstName,
  lastName,
  staffId,
});

beforeEach(() => {
  loaders.loadRequiredShifts.mockReset().mockResolvedValue([requiredShift]);
  loaders.loadOpenShifts.mockReset().mockResolvedValue([openShift]);
  loaders.loadTeamShifts.mockReset().mockResolvedValue([teamShift]);
  loaders.loadTeamMembers
    .mockReset()
    .mockResolvedValue([
      member(BISI, "Bisi", "Ade", "EMP-7"),
      member(MUSA, "Musa", "Bello", "EMP-1"),
    ]);
});

describe("which roster writes are cards (decisions 29 and 35)", () => {
  it("offers the four as one-row cards, and the team read with its link", () => {
    for (const name of [
      "roster.assign",
      "roster.remove_assignment",
      "team.assign_shift",
      "team.remove_shift",
    ]) {
      const c = findCapability(name)!;
      expect(isCardCapability(c), name).toBe(true);
      expect(c.changes, name).toBe("one");
      expect(LIRA_CARDS[name], name).toBeDefined();
    }
    const read = findCapability("team.shifts")!;
    expect(read).toMatchObject({ kind: "read", agent: true });
    expect(LIRA_LINKS["team.shifts"]?.href).toBe("/app/team");
  });

  // Publishing a week became a card in L2.5 (decision 3). The line manager's leave decision
  // became a card in role parity HR (owner's role-parity decision 2, 3 Dec 2026): one request a
  // card, a named manager decision card, the person who confirms deciding.
  it("offers the line manager's leave decision only as a named decision card", () => {
    expect(LIRA_CARDS["leave.decide_line_manager"]).toBeDefined();
    expect(isCardCapability(findCapability("leave.decide_line_manager")!)).toBe(true);
    expect(LIRA_MANAGER_DECISION_CARDS.has("leave.decide_line_manager")).toBe(true);
  });
});

describe("roster.assign preview", () => {
  it("names the person, post, site, day and hours, and how many are on the shift", async () => {
    const out = await previewRosterAssign(ctx({ postId: POST, date: DAY, workerId: BISI }));
    expect(out.summary).toBe(
      "Assigns Bisi Ade (EMP-7) to Gate A · Day at Apapa Warehouse 3 on Fri 4 Dec, 07:00 to 19:00.",
    );
    expect(out.changes).toContainEqual({
      label: "People on this shift",
      before: "1 of 2",
      after: "One more",
    });
    expect(JSON.stringify(out)).not.toContain(BISI);
  });

  it("makes no card when the post has no shift that day or the person isn't found", async () => {
    loaders.loadRequiredShifts.mockResolvedValueOnce([]);
    const none = await previewRosterAssign(ctx({ postId: POST, date: DAY, workerId: BISI }));
    expect(none.changes).toEqual([]);
    const nobody = await previewRosterAssign(
      ctx({ postId: POST, date: DAY, workerId: BISI }, fakeDb(tables({ workers: [] }))),
    );
    expect(nobody).toEqual({ summary: "That person wasn't found.", changes: [] });
  });
});

describe("roster.remove_assignment preview (the sick call)", () => {
  it("shows the shift, the person and the reason", async () => {
    const out = await previewRosterRemove(ctx({ assignmentId: ASSIGNMENT, reason: "Sick" }));
    expect(out.summary).toContain("Takes Musa Bello (EMP-1) off Gate A · Day at Apapa Warehouse 3");
    expect(out.summary).toContain("07:00 to 19:00");
    expect(out.changes).toContainEqual({ label: "Reason", after: "Sick" });
  });

  it("makes no card for a shift the person is already off", async () => {
    const out = await previewRosterRemove(
      ctx(
        { assignmentId: ASSIGNMENT, reason: "Sick" },
        fakeDb(tables({ shift_assignments: [assignment("removed")] })),
      ),
    );
    expect(out).toEqual({ summary: "That person is already off that shift.", changes: [] });
  });
});

describe("team.assign_shift and team.remove_shift previews (a line manager's own team)", () => {
  it("assigns a reportee to an open shift at the team's site", async () => {
    const out = await previewTeamAssign(ctx({ postId: POST, date: DAY, workerId: BISI }));
    expect(out.summary).toBe(
      "Assigns Bisi Ade (EMP-7) to Gate A · Day at Apapa Warehouse 3 on Fri 4 Dec, 07:00 to 19:00.",
    );
  });

  it("refuses someone who doesn't report to the person, or a post with no open shift", async () => {
    loaders.loadTeamMembers.mockResolvedValueOnce([member(MUSA, "Musa", "Bello", "EMP-1")]);
    const notTeam = await previewTeamAssign(ctx({ postId: POST, date: DAY, workerId: BISI }));
    expect(notTeam.changes).toEqual([]);
    expect(notTeam.summary).toMatch(/doesn't report to you/);
    loaders.loadOpenShifts.mockResolvedValueOnce([]);
    const noOpen = await previewTeamAssign(ctx({ postId: POST, date: DAY, workerId: BISI }));
    expect(noOpen.changes).toEqual([]);
  });

  it("takes a reportee off a coming shift, and refuses one that started", async () => {
    const out = await previewTeamRemove(ctx({ assignmentId: ASSIGNMENT, reason: "Sick" }));
    expect(out.summary).toContain("Takes Musa Bello (EMP-1) off Gate A · Day");
    loaders.loadTeamShifts.mockResolvedValueOnce([{ ...teamShift, canRemove: false }]);
    const started = await previewTeamRemove(ctx({ assignmentId: ASSIGNMENT, reason: "Sick" }));
    expect(started.changes).toEqual([]);
    loaders.loadTeamShifts.mockResolvedValueOnce([]);
    const other = await previewTeamRemove(ctx({ assignmentId: ASSIGNMENT, reason: "" }));
    expect(other.changes).toEqual([]);
  });
});

describe("team.shifts read", () => {
  it("gives names, posts and hours with the ids, open shifts that still need people only", async () => {
    loaders.loadOpenShifts.mockResolvedValueOnce([
      openShift,
      { ...openShift, postId: SHIFT, assigned: 2 },
    ]);
    const today = todayIn("Africa/Lagos");
    const out = await loadTeamRosterForLira(fakeDb({}) as never, ORG, {});
    expect(out.from).toBe(today);
    expect(out.to).toBe(addDays(today, 14));
    expect(out.shifts).toEqual([
      {
        assignmentId: ASSIGNMENT,
        workerId: MUSA,
        worker: "Musa Bello",
        date: DAY,
        hours: "07:00–19:00",
        postName: "Gate A · Day",
        siteName: "Apapa Warehouse 3",
        canRemove: true,
      },
    ]);
    expect(out.openShifts.map((s) => s.postId)).toEqual([POST]);
    expect(JSON.stringify(out)).not.toMatch(/phone|email/i);
  });

  it("never looks back before today or more than 14 days ahead", async () => {
    const today = todayIn("Africa/Lagos");
    const out = await loadTeamRosterForLira(fakeDb({}) as never, ORG, {
      from: "2020-01-01",
      to: "2099-01-01",
    });
    expect(out).toMatchObject({ from: today, to: addDays(today, 14) });
  });
});
