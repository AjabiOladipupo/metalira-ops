/**
 * Lira for crew supervisors, slice L2.21 S.2: the four cards (docs/LIRA.md "What L2.21 built").
 * - Clock in the crew: who is on the card and who is skipped, and why; refused with no shift,
 *   another site, no geofence, no location consent, nobody waiting or more than 30 people; the
 *   phone's location only at Confirm, never in the stored input or its hash; pinned to each
 *   person's shift and last punch.
 * - Approve crew days: every rule in APPROVE_SKIP_RULES leaves a day for My team with its reason
 *   (a posted pay period, owner decision 4 and the owner's answer to M1); 30 at most; one day per
 *   transaction, stopping at the first refusal, done with the partial count.
 * - Names are matched against the whole crew first: a shared first or full name is refused.
 * - Reject a day and leave step 1: found by name on the server; a reason or a decline note is
 *   required; leave notices only after the decision is saved.
 * The database side (inside only, accuracy, consent, the crew) is in
 * tests/rls/lira-supervisor.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ loadCrewToday: vi.fn() }));
const team = vi.hoisted(() => ({ readCrewLeave: vi.fn(), loadCrewQueueWith: vi.fn() }));
const notices = vi.hoisted(() => ({
  notifyWorkerOfLeave: vi.fn(async () => {}),
  notifyLeaveDeciders: vi.fn(async () => {}),
}));
vi.mock("@/server/lira/supervisor/reads", async (original) => ({
  ...(await original<typeof import("@/server/lira/supervisor/reads")>()),
  loadCrewToday: reads.loadCrewToday,
}));
vi.mock("@/server/workforce/crew-team", async (original) => ({
  ...(await original<typeof import("@/server/workforce/crew-team")>()),
  readCrewLeave: team.readCrewLeave,
  loadCrewQueueWith: team.loadCrewQueueWith,
}));
vi.mock("@/server/workforce/timesheets-data", async (original) => ({
  ...(await original<typeof import("@/server/workforce/timesheets-data")>()),
  loadTimesheetSettings: async () => ({ timeZone: "Africa/Lagos" }),
}));
vi.mock("@/server/people/leave-notices", () => notices);

import { ALL_MODULES_ON } from "@/lib/modules";
import {
  CREW_CARD_MAX,
  approvePreviewOf,
  APPROVE_SKIP_RULES,
  approveSkip,
  clockInPin,
  clockInPreviewOf,
  clockInSelection,
  crewLeavePin,
  findCrewDay,
  findCrewLeave,
  groupedRows,
  liraClockInSpec,
  matchPeople,
  resolveCrewPerson,
  selectApproveDays,
  type CrewDayFacts,
  type CrewPerson,
  writeApproveDays,
} from "@/server/capabilities/crew-card-previews";
import { findCapability } from "@/server/capabilities/registry";
import { MutationError, runMutation, type MutationContext } from "@/server/identity/mutate";
import { PIN_KEY, canonicalJson, confirmWith, proposeWith, sha256Hex } from "@/server/lira/cards";
import { SUPERVISOR_CARDS, supervisorCardTable } from "@/server/lira/supervisor/cards";
import type { CrewToday, CrewTodayMember } from "@/server/lira/supervisor/reads";
import type { CardStore } from "@/server/supabase/lira-cards";
import type { CrewDay, CrewLeave } from "@/server/workforce/crew-team";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-0000000000c0";
const TOKEN = `${CARD}.${"s".repeat(43)}`;
const SITE = "00000000-0000-4000-8000-000000000301";
const OTHER_SITE = "00000000-0000-4000-8000-000000000302";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

function member(n: number, over: Partial<CrewTodayMember> = {}): CrewTodayMember {
  return {
    workerId: id(n),
    firstName: "Person",
    lastName: `No ${n}`,
    staffId: `CS-${String(n).padStart(4, "0")}`,
    onLeave: false,
    leaveType: null,
    shift: {
      assignmentId: id(1000 + n),
      siteId: SITE,
      siteName: "Apapa Warehouse 3",
      clientName: "Coastline Logistics",
      postName: "Gate",
      startsAt: iso(NOW - 3_600_000),
      endsAt: iso(NOW + 8 * 3_600_000),
      now: true,
    },
    lastPunch: null,
    lateNotIn: false,
    ...over,
  };
}

function crewOf(members: CrewTodayMember[], over: Partial<CrewToday> = {}): CrewToday {
  return {
    today: "2026-12-03",
    shiftsEnabled: true,
    locationConsent: true,
    crewSize: members.length,
    myShift: {
      siteId: SITE,
      siteName: "Apapa Warehouse 3",
      clientName: "Coastline Logistics",
      postName: "Gate",
      startsAt: iso(NOW - 3_600_000),
      endsAt: iso(NOW + 8 * 3_600_000),
      hasGeofence: true,
    },
    crew: members,
    ...over,
  };
}

function day(n: number, over: Partial<CrewDay> = {}): CrewDay {
  return {
    id: id(400 + n),
    workerId: id(n),
    workerName: `Person No ${n}`,
    staffId: `CS-${String(n).padStart(4, "0")}`,
    workDate: "2026-11-28",
    status: "pending",
    siteName: "Apapa Warehouse 3",
    postName: "Gate",
    startsAt: "2026-11-28T05:00:00Z",
    endsAt: "2026-11-28T17:00:00Z",
    workedMinutes: 720,
    lateMinutes: 0,
    earlyMinutes: 0,
    otMinutes: 0,
    exceptions: [],
    needsReview: false,
    running: false,
    disputeReason: null,
    ...over,
  };
}

function leave(n: number, over: Partial<CrewLeave> = {}): CrewLeave {
  return {
    id: id(500 + n),
    workerId: id(n),
    workerName: `Person No ${n}`,
    leaveTypeName: "Annual leave",
    counting: "working_days",
    needsCertificate: false,
    startDate: "2026-12-07",
    endDate: "2026-12-09",
    days: 3,
    half: null,
    reason: "Family wedding in Ibadan",
    balance: 12,
    otherPending: 0,
    openShifts: [],
    ...over,
  };
}

function fakeStore(overrides: Partial<CardStore> = {}) {
  const calls: { op: string; args: unknown }[] = [];
  const store: CardStore = {
    issue: async (card) => {
      calls.push({ op: "issue", args: card });
      return { ok: true, id: CARD };
    },
    take: async () => ({ ok: false, reason: "not_found" }),
    finish: async (cardId, outcome) => {
      calls.push({ op: "finish", args: { cardId, outcome } });
    },
    ...overrides,
  };
  return { store, calls };
}

function proposeCtx(rpc = vi.fn()) {
  return {
    supabase: { rpc } as unknown as MutationContext["supabase"],
    userId: USER,
    organisationId: ORG,
    role: "worker" as const,
    modules: ALL_MODULES_ON,
  };
}

beforeEach(() => {
  reads.loadCrewToday.mockReset();
  team.readCrewLeave.mockReset();
  team.loadCrewQueueWith.mockReset();
  notices.notifyWorkerOfLeave.mockClear();
  notices.notifyLeaveDeciders.mockClear();
});

/** The whole crew as crew_today lists it: a person per number. */
function rosterOf(...people: [number, string, string?][]): CrewPerson[] {
  return people.map(([n, name, staffId]) => ({
    workerId: id(n),
    name,
    staffId: staffId ?? `CS-${String(n).padStart(4, "0")}`,
  }));
}

/** The roster for day(n) and leave(n): "Person No n". */
const PEOPLE = rosterOf(
  ...Array.from({ length: 120 }, (_, i): [number, string] => [i, `Person No ${i}`]),
);

const DAY_OF = {
  workerId: (d: CrewDay) => d.workerId,
  name: (d: CrewDay) => d.workerName,
  staffId: (d: CrewDay) => d.staffId,
};

describe("finding people by name (security review L1)", () => {
  const roster = rosterOf(
    [2, "Musa Ibrahim"],
    [3, "Musa Bello"],
    [4, "Amaka Udo"],
    [5, "Tunde Bello"],
    [6, "Tunde Bello"],
  );
  const find = (w: string) => {
    const r = resolveCrewPerson(roster, w);
    return r && typeof r === "object" ? r.workerId : r;
  };

  it("takes a staff ID, a full name, or a first name only one of the whole crew has", () => {
    expect(find("musa  IBRAHIM")).toBe(id(2));
    expect(find("cs-0003")).toBe(id(3));
    expect(find("Amaka")).toBe(id(4));
    expect(find("Ibra")).toBeNull();
    expect(find("Nobody")).toBeNull();
  });

  it("refuses a first name two of the crew share, even when only one has anything waiting", () => {
    expect(find("Musa")).toBe(
      "More than one of your crew is called Musa. Say their full name or staff ID.",
    );
    // Only Musa Ibrahim has a day waiting: "Musa" still doesn't pick him.
    expect(matchPeople([day(2)], "Musa", roster, DAY_OF)).toBe(
      "More than one of your crew is called Musa. Say their full name or staff ID.",
    );
  });

  it("refuses a full name two of the crew share, and takes their staff IDs", () => {
    expect(find("Tunde Bello")).toBe(
      "More than one of your crew is called Tunde Bello. Say their staff ID.",
    );
    expect(find("CS-0006")).toBe(id(6));
  });

  it("matches someone not on the crew list by full name or staff ID only", () => {
    const leaver = day(90, { workerName: "Efe Okon", staffId: "CS-0090" });
    expect(matchPeople([leaver], "Efe Okon", roster, DAY_OF)).toEqual([leaver]);
    expect(matchPeople([leaver], "cs-0090", roster, DAY_OF)).toEqual([leaver]);
    expect(matchPeople([leaver], "Efe", roster, DAY_OF)).toEqual([]);
  });

  it("refuses a shared name on the approve, reject and leave cards alike", () => {
    expect(() =>
      selectApproveDays([day(2)], { worker: "Musa", date: null }, new Map(), "UTC", roster),
    ).toThrow("More than one of your crew is called Musa.");
    expect(findCrewDay([day(2)], "Musa", null, roster)).toBe(
      "More than one of your crew is called Musa. Say their full name or staff ID.",
    );
    expect(findCrewLeave([leave(2)], "Musa", null, roster)).toBe(
      "More than one of your crew is called Musa. Say their full name or staff ID.",
    );
    expect(findCrewLeave([leave(5), leave(6)], "Tunde Bello", null, roster)).toBe(
      "More than one of your crew is called Tunde Bello. Say their staff ID.",
    );
    // findCrewLeave takes a staff ID.
    expect(findCrewLeave([leave(5), leave(6)], "CS-0006", null, roster)).toMatchObject({
      id: id(506),
    });
  });
});

describe("the clock-in card: who is on it", () => {
  it("takes everyone waiting at the supervisor's site and says why the others are skipped", () => {
    const crew = crewOf([
      member(2),
      member(3, { onLeave: true, leaveType: "Annual leave" }),
      member(4, {
        lastPunch: { id: id(904), kind: "in", at: iso(NOW - 600_000), bySupervisor: false },
      }),
      member(5, { shift: { ...member(5).shift!, siteId: OTHER_SITE, siteName: "Ikeja Office" } }),
      member(6, { shift: { ...member(6).shift!, now: false } }),
      member(7, { shift: null }),
      // Clocked out earlier: waiting again.
      member(8, {
        lastPunch: { id: id(908), kind: "out", at: iso(NOW - 600_000), bySupervisor: true },
      }),
    ]);
    const chosen = clockInSelection(crew, null);
    expect(typeof chosen).toBe("object");
    if (typeof chosen === "string") return;
    expect(chosen.siteId).toBe(SITE);
    expect(chosen.members.map((m) => m.workerId)).toEqual([id(2), id(8)]);

    const preview = clockInPreviewOf(
      crew,
      { siteId: SITE, workerIds: [id(2), id(8)] },
      "Africa/Lagos",
    );
    expect(preview.summary).toBe(
      "Clocks in 2 people of your crew at Apapa Warehouse 3 (Coastline Logistics).",
    );
    const rows = preview.changes;
    expect(rows[0]).toEqual({ label: "Site", after: "Apapa Warehouse 3 (Coastline Logistics)" });
    expect(rows.filter((r) => r.label === "Clock in").map((r) => r.after)).toEqual([
      expect.stringMatching(/^Person No 2 \(CS-0002\) · .+ · Gate$/),
      expect.stringMatching(/^Person No 8 \(CS-0008\) · /),
    ]);
    expect(rows.find((r) => r.label === "Skipped · On leave")?.after).toBe("Person No 3");
    expect(rows.find((r) => r.label === "Skipped · Already clocked in")?.after).toMatch(
      /^Person No 4 \(\d\d:\d\d\)$/,
    );
    expect(rows.find((r) => r.label === "Skipped · Not on a shift here now")?.after).toBe(
      "Person No 5, Person No 6, Person No 7",
    );
    expect(rows.slice(-3).map((r) => r.label)).toEqual(["Location", "Group photo", "Recorded as"]);
    expect(rows.find((r) => r.label === "Group photo")?.after).toBe("None");
    expect(rows.find((r) => r.label === "Location")?.after).toContain("inside the site's geofence");
    expect(rows.find((r) => r.label === "Recorded as")?.after).toContain("by supervisor");
  });

  it("refuses a card whose people can't be clocked in now", () => {
    const crew = crewOf([member(2), member(3, { onLeave: true })]);
    expect(() =>
      clockInPreviewOf(crew, { siteId: SITE, workerIds: [id(3)] }, "Africa/Lagos"),
    ).toThrow("Someone on this card can't be clocked in now. Ask Lira again.");
    expect(() =>
      clockInPreviewOf(crew, { siteId: OTHER_SITE, workerIds: [id(2)] }, "Africa/Lagos"),
    ).toThrow("You aren't on shift at that site now.");
  });

  it("is refused with no shift, another site, no geofence, no consent, nobody waiting or Shifts off", () => {
    const one = [member(2)];
    expect(clockInSelection(crewOf(one, { myShift: null }), null)).toMatch(
      /^You aren't on a shift now\./,
    );
    expect(clockInSelection(crewOf(one), "Ikeja Office")).toBe(
      "You can only clock in your crew at Apapa Warehouse 3 (Coastline Logistics), where you're on shift now.",
    );
    expect(typeof clockInSelection(crewOf(one), "apapa warehouse 3 (coastline logistics)")).toBe(
      "object",
    );
    expect(
      clockInSelection(
        crewOf(one, { myShift: { ...crewOf(one).myShift!, hasGeofence: false } }),
        null,
      ),
    ).toBe("This site has no geofence. Use Crew clock-in.");
    expect(clockInSelection(crewOf(one, { locationConsent: false }), null)).toMatch(
      /^Read the location notice first/,
    );
    expect(clockInSelection(crewOf([member(2, { onLeave: true })]), null)).toMatch(
      /^Nobody in your crew is waiting to clock in at Apapa Warehouse 3/,
    );
    expect(clockInSelection(crewOf(one, { shiftsEnabled: false }), null)).toBe(
      "Clock-in is switched off for your company.",
    );
  });

  it("takes 30 people and refuses 31", () => {
    const thirty = Array.from({ length: CREW_CARD_MAX }, (_, i) => member(i + 2));
    const ok = clockInSelection(crewOf(thirty), null);
    expect(typeof ok === "object" && ok.members.length).toBe(30);
    const rows = clockInPreviewOf(
      crewOf(thirty),
      { siteId: SITE, workerIds: thirty.map((m) => m.workerId) },
      "Africa/Lagos",
    ).changes;
    expect(rows.length).toBeLessThanOrEqual(40);
    const thirtyOne = [...thirty, member(40)];
    expect(clockInSelection(crewOf(thirtyOne), null)).toBe(
      "More than 30 people are waiting to clock in. Use Crew clock-in.",
    );
  });

  it("pins each person's shift and last punch", () => {
    const crew = crewOf([member(2), member(3)]);
    const data = { siteId: SITE, workerIds: [id(2), id(3)] };
    const pin = clockInPin(crew, data);
    expect(clockInPin(crewOf([member(2), member(3)]), data)).toBe(pin);
    const punched = crewOf([
      member(2, { lastPunch: { id: id(902), kind: "in", at: iso(NOW), bySupervisor: false } }),
      member(3),
    ]);
    expect(clockInPin(punched, data)).not.toBe(pin);
    const moved = crewOf([
      member(2, { shift: { ...member(2).shift!, assignmentId: id(2999) } }),
      member(3),
    ]);
    expect(clockInPin(moved, data)).not.toBe(pin);
  });

  it("names many skipped people in one row, within a card value", () => {
    const names = Array.from({ length: 40 }, (_, i) => `Somebody Long-Named ${i}`);
    const [row] = groupedRows("Skipped", new Map([["On leave", names]]));
    expect(row!.after.length).toBeLessThanOrEqual(200);
    expect(row!.after).toMatch(/ and \d+ more$/);
  });
});

describe("the clock-in card: Confirm takes the phone's location", () => {
  const fix = () => ({
    lat: 6.4474,
    lng: 3.3611,
    accuracyM: 12,
    fixAt: Date.now() - 2_000,
    deviceTime: Date.now(),
  });

  async function propose() {
    const crew = crewOf([member(2), member(3)]);
    reads.loadCrewToday.mockResolvedValue(crew);
    const { store, calls } = fakeStore();
    const capability = findCapability("crew.lira_clock_in")!;
    const out = await proposeWith(supervisorCardTable(store), proposeCtx(), capability, {});
    return { out, calls, crew };
  }

  async function confirm(stored: Record<string, unknown>, context: unknown) {
    const { store, calls } = fakeStore({
      take: async () => ({
        ok: true,
        capability: "crew.lira_clock_in",
        input: stored,
        inputSha256: sha256Hex(canonicalJson(stored)),
      }),
    });
    const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => ({
      data: { count: (args.p_worker_ids as string[]).length, batch_id: args.p_client_batch_id },
      error: null,
    }));
    const run = vi.fn(async (spec: unknown, input: unknown) =>
      runMutation(
        {
          supabase: { rpc } as unknown as MutationContext["supabase"],
          userId: USER,
          organisationId: ORG,
          role: "worker",
        },
        spec as typeof liraClockInSpec,
        input,
      ),
    );
    const out = await confirmWith(
      supervisorCardTable(store),
      { userId: USER, organisationId: ORG, role: "worker" },
      TOKEN,
      { run },
      context,
    );
    return { out, rpc, run, calls };
  }

  it("makes a card that needs the location, with server-made ids and counts only for the model", async () => {
    const { out, calls } = await propose();
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.card.needs).toBe("location");
    expect(out.card.title).toBe("Clock in your crew");
    expect(out.summary).toBe(
      "A card to clock in 2 of the crew is ready to check. Confirm takes the phone's location.",
    );
    expect(out.summary).not.toMatch(/Person|Apapa/);
    const issued = calls.find((c) => c.op === "issue")!.args as { input: Record<string, unknown> };
    expect(issued.input).toMatchObject({ siteId: SITE, workerIds: [id(2), id(3)] });
    expect((issued.input.eventIds as string[]).length).toBe(2);
    expect(JSON.stringify(issued.input)).not.toMatch(/lat|lng|location|accuracy/);
  });

  it("refuses a site the model names that isn't the supervisor's, and any other key", async () => {
    reads.loadCrewToday.mockResolvedValue(crewOf([member(2)]));
    const { store } = fakeStore();
    const capability = findCapability("crew.lira_clock_in")!;
    const table = supervisorCardTable(store);
    expect(
      await proposeWith(table, proposeCtx(), capability, { site: "Ikeja Office" }),
    ).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("where you're on shift now"),
    });
    expect(
      await proposeWith(table, proposeCtx(), capability, { site: "", workerIds: [id(9)] }),
    ).toMatchObject({
      ok: false,
      refusal: 'Lira can\'t set "workerIds" on this card. Make that change on the screen.',
    });
    expect(await proposeWith(table, proposeCtx(), capability, { lat: 6.4 })).toMatchObject({
      ok: false,
    });
  });

  it("is refused without the location, with a stale or poor fix, and nothing is sent", async () => {
    const { calls } = await propose();
    const stored = (calls.find((c) => c.op === "issue")!.args as { input: Record<string, unknown> })
      .input;
    for (const context of [
      undefined,
      { ...fix(), accuracyM: 150 },
      { ...fix(), fixAt: Date.now() - 180_000 },
      { ...fix(), extra: 1 },
    ]) {
      const { out, rpc, run, calls: finish } = await confirm(stored, context);
      expect(out.ok, JSON.stringify(context)).toBe(false);
      expect(rpc).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      expect(finish.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "refused" } });
    }
  });

  it("binds the location after the pin check and records the crew inside the site", async () => {
    const { calls } = await propose();
    const stored = (calls.find((c) => c.op === "issue")!.args as { input: Record<string, unknown> })
      .input;
    const context = fix();
    const { out, rpc } = await confirm(stored, context);
    expect(out).toMatchObject({ ok: true, message: "2 clocked in, by supervisor." });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]![0]).toBe("record_crew_punch_on_site");
    expect(rpc.mock.calls[0]![1]).toMatchObject({
      p_organisation_id: ORG,
      p_site_id: SITE,
      p_worker_ids: [id(2), id(3)],
      p_latitude: 6.4474,
      p_longitude: 3.3611,
      p_accuracy_m: 12,
      p_device_time: new Date(context.deviceTime).toISOString(),
    });
  });

  it("is refused when someone clocked in since the card was made", async () => {
    const { calls } = await propose();
    const stored = (calls.find((c) => c.op === "issue")!.args as { input: Record<string, unknown> })
      .input;
    reads.loadCrewToday.mockResolvedValue(
      crewOf([
        member(2, { lastPunch: { id: id(902), kind: "in", at: iso(NOW), bySupervisor: false } }),
        member(3),
      ]),
    );
    const { out, rpc } = await confirm(stored, fix());
    expect(out).toEqual({
      ok: false,
      message: "Your crew's clock-ins changed since the card was made. Ask Lira again.",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses the spec without a bound location (the direct path)", async () => {
    const rpc = vi.fn();
    await expect(
      runMutation(
        { supabase: { rpc } as never, userId: USER, organisationId: ORG, role: "worker" },
        liraClockInSpec,
        { siteId: SITE, batchId: id(1), workerIds: [id(2)], eventIds: [id(3)] },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a location on a card that doesn't take one", async () => {
    const stored = { lineId: id(401), reason: "Left early", [PIN_KEY]: "0".repeat(64) };
    const { store, calls } = fakeStore({
      take: async () => ({
        ok: true,
        capability: "crew_team.reject_day",
        input: stored,
        inputSha256: sha256Hex(canonicalJson(stored)),
      }),
    });
    const run = vi.fn();
    const out = await confirmWith(
      supervisorCardTable(store),
      { userId: USER, organisationId: ORG, role: "worker" },
      TOKEN,
      { run },
      fix(),
    );
    expect(out.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(calls.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "refused" } });
  });

  it("only the clock-in card takes a Confirm context, and no card both plans and takes one", () => {
    for (const [name, config] of Object.entries(SUPERVISOR_CARDS)) {
      expect(Boolean(config.confirmContext), name).toBe(name === "crew.lira_clock_in");
      expect(Boolean(config.plan && config.confirmContext), name).toBe(false);
    }
  });
});

describe("the approve-days card", () => {
  const clients = new Map<string, CrewDayFacts>();
  const posted: CrewDayFacts = { client: "Coastline Logistics", posted: true };

  it("leaves disputed, needs-review, running, no-location and outside days for My team (decision 4)", () => {
    expect(approveSkip(day(1, { status: "disputed" }))).toBe("Disputed");
    expect(approveSkip(day(1, { needsReview: true }))).toBe("Needs review");
    expect(approveSkip(day(1, { running: true }))).toBe("Still running");
    expect(approveSkip(day(1, { exceptions: ["no_location"] }))).toBe("No location");
    expect(approveSkip(day(1, { exceptions: ["outside"] }))).toBe("Outside the site");
  });

  // The owner's answer to money review M1 (3 Dec 2026): each of these days stays for a person.
  it.each([
    ["supervisor", "Clocked in by a supervisor"],
    ["overtime", "Overtime"],
    ["no_show", "No-show"],
    ["no_clock_out", "No clock-out"],
    ["out_without_in", "Clock-out without clock-in"],
    ["near", "Near the site, not inside"],
    ["no_shift", "No shift"],
  ])("leaves a day flagged %s for My team: %s", (flag, reason) => {
    expect(approveSkip(day(1, { exceptions: [flag] }))).toBe(reason);
    const plan = selectApproveDays(
      [day(2), day(3, { exceptions: ["late", flag] })],
      { worker: null, date: null },
      clients,
      "UTC",
      PEOPLE,
    );
    expect(plan.approve.map((d) => d.id)).toEqual([id(402)]);
    expect(plan.skipped).toEqual([{ day: expect.objectContaining({ id: id(403) }), reason }]);
    expect(
      approvePreviewOf(plan).changes.find((c) => c.label === `Left for My team · ${reason}`)?.after,
    ).toBe("Person No 3 Sat 28 Nov");
  });

  it("leaves overtime minutes for My team even without the flag", () => {
    expect(approveSkip(day(1, { otMinutes: 30 }))).toBe("Overtime");
  });

  it("approves a day with only late, left-early or no-selfie flags", () => {
    expect(approveSkip(day(1, { exceptions: ["late", "early_out", "no_selfie"] }))).toBeNull();
  });

  it("leaves a day in a paid pay period for My team, before any other reason (money review M2)", () => {
    expect(approveSkip(day(1), posted)).toBe("In a paid pay period");
    expect(approveSkip(day(1, { status: "disputed" }), posted)).toBe("In a paid pay period");
    const plan = selectApproveDays(
      [day(2), day(3)],
      { worker: null, date: null },
      new Map([[id(403), posted]]),
      "UTC",
      PEOPLE,
    );
    expect(plan.approve.map((d) => d.id)).toEqual([id(402)]);
    expect(
      approvePreviewOf(plan).changes.find(
        (c) => c.label === "Left for My team · In a paid pay period",
      )?.after,
    ).toBe("Person No 3 Sat 28 Nov");
  });

  it("lists every rule once, the paid pay period first", () => {
    const reasons = APPROVE_SKIP_RULES.map((r) => r.reason);
    expect(new Set(reasons).size).toBe(reasons.length);
    expect(reasons[0]).toBe("In a paid pay period");
  });

  it("names the client from the day's facts and shows who is left", () => {
    const plan = selectApproveDays(
      [day(2), day(3, { status: "disputed" }), day(4, { exceptions: ["outside"] })],
      { worker: null, date: null },
      new Map([[id(402), { client: "Coastline Logistics", posted: false }]]),
      "Africa/Lagos",
      PEOPLE,
    );
    const preview = approvePreviewOf(plan);
    expect(preview.summary).toBe(
      "Approves 1 crew day, one at a time. 2 days are left for you on My team.",
    );
    expect(preview.changes.filter((c) => c.label === "Approve").map((c) => c.after)).toEqual([
      "Person No 2 (CS-0002) · Sat 28 Nov · 12 h · Gate at Apapa Warehouse 3 (Coastline Logistics)",
    ]);
    expect(preview.changes.find((c) => c.label === "Left for My team · Disputed")?.after).toBe(
      "Person No 3 Sat 28 Nov",
    );
  });

  it("narrows by person or date, and shows no card when nothing can be approved", () => {
    const days = [day(2), day(2, { id: id(499), workDate: "2026-11-29" }), day(3)];
    const byPerson = selectApproveDays(
      days,
      { worker: "CS-0002", date: null },
      clients,
      "Africa/Lagos",
      PEOPLE,
    );
    expect(byPerson.approve.map((d) => d.id)).toEqual([id(402), id(499)]);
    const byDate = selectApproveDays(
      days,
      { worker: null, date: "2026-11-29" },
      clients,
      "Africa/Lagos",
      PEOPLE,
    );
    expect(byDate.approve.map((d) => d.id)).toEqual([id(499)]);
    expect(() =>
      selectApproveDays(
        days,
        { worker: "Nobody Here", date: null },
        clients,
        "Africa/Lagos",
        PEOPLE,
      ),
    ).toThrow("No day of Nobody Here is waiting for you.");
    const none = approvePreviewOf(
      selectApproveDays(
        [day(3, { running: true })],
        { worker: null, date: null },
        clients,
        "Africa/Lagos",
        PEOPLE,
      ),
    );
    expect(none.changes).toEqual([]);
    expect(none.summary).toBe(
      "None of those days can be approved by Lira. 1 day is left for you on My team.",
    );
  });

  it("takes 30 days and refuses 31", () => {
    const thirty = Array.from({ length: 30 }, (_, i) => day(i + 2));
    expect(
      selectApproveDays(thirty, { worker: null, date: null }, clients, "UTC", PEOPLE).approve,
    ).toHaveLength(30);
    expect(() =>
      selectApproveDays([...thirty, day(99)], { worker: null, date: null }, clients, "UTC", PEOPLE),
    ).toThrow("31 days match: a card approves at most 30. Name a person or a date.");
  });

  it("approves one day at a time; stopped part way, it is done with the count, not refused (money review L1)", async () => {
    const plan = selectApproveDays(
      [day(2), day(3), day(4)],
      { worker: null, date: null },
      clients,
      "UTC",
      PEOPLE,
    );
    let n = 0;
    const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => {
      n += 1;
      return n === 2
        ? { data: null, error: { code: "MLTA3", message: "This shift hasn't finished yet." } }
        : { data: { line_id: args.p_line_id, worked_minutes: 720, ot_minutes: 0 }, error: null };
    });
    const ctx = {
      supabase: { rpc } as unknown as MutationContext["supabase"],
      userId: USER,
      organisationId: ORG,
      role: "worker" as const,
    };
    const result = await writeApproveDays(ctx, plan);
    expect(result.approved).toBe(1);
    expect(result.stopped).toMatch(
      /^Stopped at Person No 3 on Sat 28 Nov: .+ The rest are untouched; they are on My team\.$/,
    );
    expect(SUPERVISOR_CARDS["crew_team.approve_days"]!.done(result, {}).message).toMatch(
      /^1 day approved\. Stopped at Person No 3 on Sat 28 Nov: /,
    );
    expect(rpc.mock.calls.map(([fn, a]) => [fn, a.p_line_id])).toEqual([
      ["approve_timesheet_line", id(402)],
      ["approve_timesheet_line", id(403)],
    ]);
  });

  it("refuses the spec called directly: only the card approves days", async () => {
    const config = SUPERVISOR_CARDS["crew_team.approve_days"]!;
    await expect(
      runMutation(
        { supabase: {} as never, userId: USER, organisationId: ORG, role: "worker" },
        config.spec,
        {},
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("the reject-day card", () => {
  const config = SUPERVISOR_CARDS["crew_team.reject_day"]!;
  const ctx = { supabase: {} as never, userId: USER, organisationId: ORG, role: "worker" as const };

  it("needs a reason, and finds the one day by name and date", async () => {
    reads.loadCrewToday.mockResolvedValue(crewOf([member(2), member(3)]));
    team.loadCrewQueueWith.mockResolvedValue({
      days: [day(2), day(2, { id: id(499), workDate: "2026-11-29" }), day(3)],
      timeZone: "UTC",
      shiftsEnabled: true,
    });
    expect(await config.prepare!(ctx, { worker: "Person No 2" })).toBe(
      "Say why, so the worker knows.",
    );
    expect(await config.prepare!(ctx, { worker: "Person No 2", reason: "Left early" })).toBe(
      "Person No 2 has 2 days waiting. Say which date.",
    );
    expect(
      await config.prepare!(ctx, {
        worker: "Person No 2",
        date: "2026-11-29",
        reason: "Left early",
      }),
    ).toEqual({ lineId: id(499), reason: "Left early" });
    expect(findCrewDay([day(3)], "Person No 2", null, PEOPLE)).toBe(
      "No day of Person No 2 is waiting for you.",
    );
  });

  it("shows the reason on its own row", async () => {
    team.loadCrewQueueWith.mockResolvedValue({
      days: [day(3)],
      timeZone: "UTC",
      shiftsEnabled: true,
    });
    const preview = await findCapability("crew_team.reject_day")!.preview!({
      supabase: { rpc: async () => ({ data: [], error: null }) } as never,
      userId: USER,
      organisationId: ORG,
      role: "worker",
      data: { lineId: id(403), reason: "Left the yard at 15:00" },
    });
    expect(preview.changes.find((c) => c.label === "Reason")?.after).toBe("Left the yard at 15:00");
  });
});

describe("the leave card (step 1)", () => {
  const config = SUPERVISOR_CARDS["crew_team.decide_leave"]!;
  const ctx = { supabase: {} as never, userId: USER, organisationId: ORG, role: "worker" as const };

  it("needs a note to decline, never ticks the certificate, and finds the request by name", async () => {
    reads.loadCrewToday.mockResolvedValue(crewOf([member(2), member(3)]));
    team.readCrewLeave.mockResolvedValue([leave(2), leave(3, { needsCertificate: true })]);
    expect(await config.prepare!(ctx, { worker: "Person No 2", decision: "declined" })).toBe(
      "Say why, so the worker knows.",
    );
    expect(await config.prepare!(ctx, { worker: "Person No 3", decision: "approved" })).toEqual({
      requestId: id(503),
      decision: "approved",
      certificateSeen: "",
    });
    expect(
      findCrewLeave(
        [leave(2), leave(2, { id: id(599), startDate: "2026-12-20" })],
        "Person No 2",
        null,
        PEOPLE,
      ),
    ).toBe("Person No 2 has 2 requests waiting. Say the first day of the one you mean.");
  });

  it("shows the balance, the shifts it would open and that HR decides next", async () => {
    team.readCrewLeave.mockResolvedValue([
      leave(2, {
        needsCertificate: true,
        openShifts: [
          {
            date: "2026-12-07",
            startsAt: "",
            endsAt: "",
            siteName: "Apapa Warehouse 3",
            postName: "Gate",
          },
        ],
      }),
    ]);
    const preview = await findCapability("crew_team.decide_leave")!.preview!({
      supabase: {} as never,
      userId: USER,
      organisationId: ORG,
      role: "worker",
      data: { requestId: id(502), decision: "approved", note: null, certificateSeen: false },
    });
    const row = (label: string) => preview.changes.find((c) => c.label === label)?.after;
    expect(row("Step 1")).toBe("Approve");
    expect(row("Balance")).toBe("12 days; 9 days after this");
    expect(row("Shifts that would open")).toMatch(/^1: Mon 7 Dec Apapa Warehouse 3$/);
    expect(row("Certificate")).toContain("HR checks it");
    expect(row("Next")).toBe("HR decides next. The worker is told.");
    expect(JSON.stringify(preview)).not.toContain("Family wedding");
  });

  async function confirmLeave(run: () => Promise<unknown>) {
    team.readCrewLeave.mockResolvedValue([leave(2)]);
    const pin = await crewLeavePin(ctx, { requestId: id(502) });
    const stored = {
      requestId: id(502),
      decision: "approved",
      certificateSeen: "",
      [PIN_KEY]: pin,
    };
    const { store } = fakeStore({
      take: async () => ({
        ok: true,
        capability: "crew_team.decide_leave",
        input: stored,
        inputSha256: sha256Hex(canonicalJson(stored)),
      }),
    });
    return confirmWith(
      supervisorCardTable(store),
      { userId: USER, organisationId: ORG, role: "worker" },
      TOKEN,
      { run: vi.fn(run) },
    );
  }

  it("tells the worker and HR only after step 1 is saved", async () => {
    const out = await confirmLeave(async () => ({
      id: id(502),
      status: "pending_hr",
      days: 3,
      workerId: id(2),
    }));
    expect(out).toMatchObject({ ok: true, message: "Approved. 3 days sent to HR." });
    expect(notices.notifyWorkerOfLeave).toHaveBeenCalledWith(ORG, id(502), "line_manager_approved");
    expect(notices.notifyLeaveDeciders).toHaveBeenCalledWith(ORG, id(502), "hr");
  });

  it("tells nobody when the decision is refused", async () => {
    const out = await confirmLeave(async () => {
      throw new MutationError("invalid", "This request has already been decided.");
    });
    expect(out).toEqual({ ok: false, message: "This request has already been decided." });
    expect(notices.notifyWorkerOfLeave).not.toHaveBeenCalled();
    expect(notices.notifyLeaveDeciders).not.toHaveBeenCalled();
  });
});
