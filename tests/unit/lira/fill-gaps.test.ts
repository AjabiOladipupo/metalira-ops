/**
 * Lira decision 28, "Fill tomorrow's gaps" (docs/LIRA.md "What decision 28 built"): the selection
 * (one person per open place, the roster's own ranking), the per-row pins, the card the person
 * unticks, and Confirm (only ticked, unchanged rows are assigned, each through roster.assign's
 * spec; changed and refused rows are reported with the reason).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const gaps = vi.hoisted(() => ({ load: vi.fn(), days: vi.fn(), sites: vi.fn() }));
vi.mock("@/server/workforce/roster-fill-gaps", async (original) => {
  const real = await original<typeof import("@/server/workforce/roster-fill-gaps")>();
  return {
    ...real,
    loadGapContext: gaps.load,
    fillGapsDays: gaps.days,
    previewFillGaps: async (c: { data: never }) =>
      real.fillGapsPreviewOf(c.data, await gaps.load(c, "", [])),
  };
});
vi.mock("@/server/workforce/roster-data", async (original) => ({
  ...(await original<typeof import("@/server/workforce/roster-data")>()),
  loadRosterSites: gaps.sites,
}));

import { LIRA_PICK_KEY } from "@/lib/lira";
import type { ManagerRole } from "@/lib/roles";
import { changedReason, checkGapRows, selectGapRows, type GapState } from "@/lib/roster-fill-gaps";
import { findCapability } from "@/server/capabilities/registry";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import {
  canonicalJson,
  checkCardConfigs,
  confirmCard,
  isCardCapability,
  LIRA_CARDS,
  managerCardTable,
  proposeCard,
  sha256Hex,
} from "@/server/lira/cards";
import { fillGapsDone } from "@/server/lira/fill-gaps-card";
import type { LiraToolContext } from "@/server/lira/tools";
import type { CardStore } from "@/server/supabase/lira-cards";
import { ROSTER_SITE_ROLES } from "@/server/workforce/roster";
import {
  fillGapsSchema,
  fillGapsSpec,
  gapPin,
  runFillGaps,
  storedRows,
  type FillGapsInput,
} from "@/server/workforce/roster-fill-gaps";
import { ALL_MODULES_ON } from "@/lib/modules";

import {
  DAY_SLOT,
  GAP_DATE,
  GAP_PEOPLE,
  GAP_POST_DAY,
  GAP_POST_NIGHT,
  GAP_SITE,
  GAP_SITE_ROW,
  GAP_WORKERS,
  NIGHT_SLOT,
  gapContext,
  gapState,
  lagos,
  slot,
  worker,
} from "./fill-gaps-fixture";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-0000000000cc";
const TOKEN = `${CARD}.${"a".repeat(43)}`;

const who = (s: ReturnType<typeof selectGapRows>) =>
  s.rows.map((r) => [r.key, r.slot.postName, r.workerId]);

describe("picking one person per open place", () => {
  it("takes the roster's top suggestion, and never offers one person for two overlapping places", () => {
    const s = selectGapRows(gapState());
    expect(who(s)).toEqual([
      // Gate A · Day needs two: Musa (mapped, 0 h, first by name), then Yusuf. Musa is on paper
      // for the first place, so he is "Already on Gate A · Day then" for the second.
      ["r1", "Gate A · Day", GAP_WORKERS.musa],
      ["r2", "Gate A · Day", GAP_WORKERS.yusuf],
      // Night starts as the day ends: Musa is free, mapped, and first by name at 12 h each.
      ["r3", "Gate A · Night", GAP_WORKERS.musa],
    ]);
    expect(s.open).toBe(3);
    expect(s.left).toEqual([]);
    // Their week counts the earlier picks.
    expect(s.rows[2]!.suggestion.reason).toBe("Mapped here · 12 h this week");
  });

  it("fills only the open places: someone already on a post counts", () => {
    const s = selectGapRows(
      gapState({ slots: [{ ...DAY_SLOT, assigned: [GAP_WORKERS.yusuf] }, NIGHT_SLOT] }),
    );
    expect(s.rows.map((r) => r.slot.postName)).toEqual(["Gate A · Day", "Gate A · Night"]);
    expect(s.rows[0]!.workerId).toBe(GAP_WORKERS.musa);
  });

  it("never suggests the person asking", () => {
    const s = selectGapRows(gapState({ excludeWorkerIds: [GAP_WORKERS.musa] }));
    expect(s.rows.map((r) => r.workerId)).not.toContain(GAP_WORKERS.musa);
    // Daniel (relief pool) takes the second day place.
    expect(s.rows.map((r) => r.workerId)).toEqual([
      GAP_WORKERS.yusuf,
      GAP_WORKERS.daniel,
      GAP_WORKERS.yusuf,
    ]);
  });

  it("leaves a shift that has started, and a place nobody is free for", () => {
    const s = selectGapRows(
      gapState({
        now: lagos(GAP_DATE, "07:00"),
        candidates: {
          [GAP_SITE]: {
            workers: [GAP_PEOPLE[0]!],
            leave: [],
          },
        },
        slots: [DAY_SLOT, NIGHT_SLOT, { ...NIGHT_SLOT, postId: GAP_POST_DAY.replace("c1", "c9") }],
      }),
    );
    expect(s.rows.map((r) => [r.slot.postName, r.workerId])).toEqual([
      ["Gate A · Night", GAP_WORKERS.musa],
    ]);
    expect(s.left.map((l) => [l.slot.postName, l.places, l.reason])).toEqual([
      ["Gate A · Day", 2, "started"],
      ["Gate A · Night", 1, "nobody_free"],
    ]);
    expect(s.open).toBe(4);
  });

  it("skips people on approved leave, a leaver and someone not started", () => {
    const s = selectGapRows(
      gapState({
        slots: [NIGHT_SLOT],
        candidates: {
          [GAP_SITE]: {
            workers: [
              worker(GAP_WORKERS.musa, "Musa", "Ibrahim", "EMP-0001"),
              worker(GAP_WORKERS.yusuf, "Yusuf", "Bello", "EMP-0002", GAP_SITE, {
                endDate: "2026-12-01",
              }),
              worker(GAP_WORKERS.ada, "Ada", "Obi", "EMP-0004", GAP_SITE, {
                startDate: "2026-12-10",
              }),
              worker(GAP_WORKERS.daniel, "Daniel", "Okafor", "EMP-0003"),
            ],
            leave: [
              {
                workerId: GAP_WORKERS.musa,
                startDate: GAP_DATE,
                endDate: GAP_DATE,
                status: "approved",
              },
            ],
          },
        },
      }),
    );
    expect(s.rows.map((r) => r.workerId)).toEqual([GAP_WORKERS.daniel]);
  });

  it("works at an office (HO.2): anyone the person rosters may take an office shift", () => {
    const OFFICE = "00000000-0000-4000-8000-0000000000b2";
    const desk = slot({
      siteId: OFFICE,
      postId: GAP_POST_NIGHT,
      postName: "Front desk",
      startsAt: lagos(GAP_DATE, "08:00"),
      endsAt: lagos(GAP_DATE, "17:00"),
    });
    const s = selectGapRows(
      gapState({
        slots: [desk],
        candidates: { [OFFICE]: { workers: [GAP_PEOPLE[1]!], leave: [] } },
      }),
    );
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]!.suggestion.reason).toBe("Not mapped to this site · 0 h this week");
  });
});

describe("pins: each row is checked again against the day as it is now", () => {
  const picked = () => {
    const state = gapState();
    return { state, rows: storedRows(selectGapRows(state)) };
  };

  it("an unchanged day gives every row its pin back", () => {
    const { state, rows } = picked();
    const checked = checkGapRows(state, rows);
    expect(checked.map((c, i) => changedReason(c, rows[i]!, gapPin))).toEqual([null, null, null]);
    for (const r of rows) expect(r.pin).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a row's pin never depends on which other rows were unticked", () => {
    const { state, rows } = picked();
    // Checking works out every stored row in order, ticked or not.
    const again = checkGapRows(state, rows);
    expect(again[2]!.status === "found" && gapPin(again[2]!.fingerprint)).toBe(rows[2]!.pin);
  });

  it("someone assigned to the post since: that post's rows changed, the others stand", () => {
    const { rows } = picked();
    const now = gapState({
      slots: [{ ...DAY_SLOT, assigned: [GAP_WORKERS.daniel] }, NIGHT_SLOT],
    });
    const reasons = checkGapRows(now, rows).map((c, i) => changedReason(c, rows[i]!, gapPin));
    expect(reasons[0]).toMatch(/changed since the card/);
    expect(reasons[1]).toMatch(/changed since the card/);
    // The night row's person is unchanged (Daniel's day isn't Musa's week).
    expect(reasons[2]).toBeNull();
  });

  it("the post now covered says so, and a later row of the same person still stands", () => {
    const { rows } = picked();
    const now = gapState({
      slots: [{ ...DAY_SLOT, assigned: [GAP_WORKERS.daniel, GAP_WORKERS.ada] }, NIGHT_SLOT],
    });
    const checked = checkGapRows(now, rows);
    expect(changedReason(checked[0]!, rows[0]!, gapPin)).toBe("The shift is covered now.");
    expect(changedReason(checked[1]!, rows[1]!, gapPin)).toBe("The shift is covered now.");
    // Musa's night row was pinned with his day row booked on paper; it still is.
    expect(changedReason(checked[2]!, rows[2]!, gapPin)).toBeNull();
  });

  it("the person no longer free gives the roster's own reason", () => {
    const { rows } = picked();
    const now = gapState({
      candidates: {
        [GAP_SITE]: {
          workers: GAP_PEOPLE,
          leave: [
            {
              workerId: GAP_WORKERS.yusuf,
              startDate: GAP_DATE,
              endDate: GAP_DATE,
              status: "approved",
            },
          ],
        },
      },
    });
    const reasons = checkGapRows(now, rows).map((c, i) => changedReason(c, rows[i]!, gapPin));
    expect(reasons[1]).toMatch(/^On leave/);
  });

  it("a shift gone from the roster, started, or a person no longer on the list", () => {
    const { rows } = picked();
    expect(
      changedReason(checkGapRows(gapState({ slots: [NIGHT_SLOT] }), rows)[0]!, rows[0]!, gapPin),
    ).toBe("That shift is no longer on the rota.");
    expect(
      changedReason(
        checkGapRows(gapState({ now: lagos(GAP_DATE, "06:00") }), rows)[0]!,
        rows[0]!,
        gapPin,
      ),
    ).toBe("That shift has started.");
    expect(
      changedReason(
        checkGapRows(gapState({ excludeWorkerIds: [GAP_WORKERS.musa] }), rows)[0]!,
        rows[0]!,
        gapPin,
      ),
    ).toBe("That person can no longer be put on the rota here.");
  });
});

describe("Confirm assigns the ticked, unchanged rows only", () => {
  const state = gapState();
  const rows = storedRows(selectGapRows(state));
  const data = (selected?: string[]): FillGapsInput => ({
    date: GAP_DATE,
    siteIds: [GAP_SITE],
    rows,
    ...(selected ? { selected } : {}),
  });
  const ctx = (input: FillGapsInput) =>
    ({
      supabase: null,
      organisationId: ORG,
      userId: USER,
      role: "ops_manager",
      data: input,
    }) as unknown as MutationContext & { data: FillGapsInput };
  const load = (s: GapState = state) => vi.fn(async () => gapContext(s));

  it("never touches an unticked row, and assigns ticked ones in order, as roster.assign", async () => {
    const assign = vi.fn(async () => ({}));
    const out = await runFillGaps(ctx(data(["r1", "r3"])), load(), assign);
    expect(assign.mock.calls.map((c) => (c as unknown[])[1])).toEqual([
      { postId: GAP_POST_DAY, date: GAP_DATE, workerId: GAP_WORKERS.musa },
      { postId: GAP_POST_NIGHT, date: GAP_DATE, workerId: GAP_WORKERS.musa },
    ]);
    expect(out).toMatchObject({ assigned: 2, unticked: 1 });
    expect(out.rows.map((r) => [r.key, r.outcome])).toEqual([
      ["r1", "assigned"],
      ["r3", "assigned"],
    ]);
    expect(out.rows[0]).toMatchObject({
      place: "Gate A · Day, Apapa Warehouse 1",
      person: "Musa Ibrahim (EMP-0001)",
    });
  });

  it("reports a changed row with the reason and never assigns it", async () => {
    const assign = vi.fn(async () => ({}));
    const moved = gapState({
      slots: [DAY_SLOT, { ...NIGHT_SLOT, endsAt: lagos("2026-12-08", "07:00") }],
    });
    const out = await runFillGaps(ctx(data(["r1", "r3"])), load(moved), assign);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(out.rows[1]).toMatchObject({ key: "r3", outcome: "changed" });
    expect(out.rows[1]!.reason).toMatch(/changed since the card/);
  });

  it("reports the database's refusal and goes on to the next row", async () => {
    const assign = vi
      .fn()
      .mockRejectedValueOnce(
        new MutationError("invalid", "This employee is already on an overlapping shift."),
      )
      .mockResolvedValue({});
    const out = await runFillGaps(ctx(data(["r1", "r2", "r3"])), load(), assign);
    expect(assign).toHaveBeenCalledTimes(3);
    expect(out.assigned).toBe(2);
    expect(out.rows[0]).toMatchObject({
      outcome: "refused",
      reason: "This employee is already on an overlapping shift.",
    });
  });

  it("a scope refusal (a line manager's reach) is a refused row too", async () => {
    const assign = vi
      .fn()
      .mockRejectedValue(
        new MutationError(
          "forbidden",
          "You can assign only people who report to you, at your team's sites.",
        ),
      );
    const out = await runFillGaps(ctx(data(["r2"])), load(), assign);
    expect(out.rows).toEqual([
      expect.objectContaining({
        key: "r2",
        outcome: "refused",
        reason: expect.stringMatching(/report to you/),
      }),
    ]);
  });

  it("stops at an unexpected failure: the rows after it are not tried", async () => {
    const assign = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("boom"));
    const out = await runFillGaps(ctx(data(["r1", "r2", "r3"])), load(), assign);
    expect(assign).toHaveBeenCalledTimes(2);
    expect(out.rows.map((r) => r.outcome)).toEqual(["assigned", "not_tried", "not_tried"]);
  });

  it("writes one app event with counts only: no names, places, reasons or ids", async () => {
    const assign = vi
      .fn()
      .mockRejectedValueOnce(
        new MutationError("invalid", "This employee is already on an overlapping shift."),
      )
      .mockResolvedValue({});
    const moved = gapState({
      slots: [DAY_SLOT, { ...NIGHT_SLOT, endsAt: lagos("2026-12-08", "07:00") }],
    });
    const out = await runFillGaps(ctx(data(["r1", "r3"])), load(moved), assign);
    const event = fillGapsSpec.event!({ result: out, data: data(["r1", "r3"]) })!;
    expect(event).toEqual({
      action: "roster.fill_gaps_run",
      entity: "shift_assignments",
      after: {
        date: GAP_DATE,
        ticked: 2,
        assigned: 0,
        unticked: 1,
        changed: 1,
        refused: 1,
        not_tried: 0,
      },
    });
    const text = JSON.stringify(event);
    for (const name of [
      "Musa",
      "Yusuf",
      "Gate A",
      "Apapa",
      "overlapping",
      ...Object.values(GAP_WORKERS),
    ]) {
      expect(text).not.toContain(name);
    }
  });

  it("an unexpected failure before anything is saved fails the card", async () => {
    const assign = vi.fn().mockRejectedValue(new Error("boom"));
    await expect(runFillGaps(ctx(data(["r1"])), load(), assign)).rejects.toThrow("boom");
  });

  it("refuses without ticked keys (the screen's action never runs it) or with a key not on the card", async () => {
    const assign = vi.fn();
    await expect(runFillGaps(ctx(data()), load(), assign)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      runFillGaps(ctx({ ...data(), selected: ["r9"] }), load(), assign),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(assign).not.toHaveBeenCalled();
  });

  it("the stored input's schema: rows in order, pins, no duplicates", () => {
    expect(fillGapsSchema.safeParse(data()).success).toBe(true);
    expect(fillGapsSchema.safeParse({ ...data(), rows: [rows[1], rows[0]] }).success).toBe(false);
    expect(fillGapsSchema.safeParse({ ...data(), selected: ["r1", "r1"] }).success).toBe(false);
    expect(fillGapsSchema.safeParse({ ...data(), selected: [] }).success).toBe(false);
    expect(fillGapsSchema.safeParse({ ...data(), rows: [{ ...rows[0], pin: "x" }] }).success).toBe(
      false,
    );
  });
});

describe("the card", () => {
  const ctx = (role: ManagerRole): LiraToolContext => ({
    supabase: null as unknown as LiraToolContext["supabase"],
    userId: USER,
    organisationId: ORG,
    role,
    modules: ALL_MODULES_ON,
    businessType: "workforce",
  });

  function fakeStore(over: Partial<CardStore> = {}) {
    const calls: { op: string; args: unknown }[] = [];
    const store: CardStore = {
      issue: async (card) => {
        calls.push({ op: "issue", args: card });
        return { ok: true, id: CARD };
      },
      take: async (claim) => {
        calls.push({ op: "take", args: claim });
        return { ok: false, reason: "not_found" };
      },
      finish: async (cardId, outcome) => {
        calls.push({ op: "finish", args: { cardId, outcome } });
      },
      ...over,
    };
    return { store, calls };
  }

  beforeEach(() => {
    gaps.load.mockReset();
    gaps.load.mockResolvedValue(gapContext());
    gaps.days.mockResolvedValue({
      today: "2026-12-06",
      tomorrow: GAP_DATE,
      last: "2026-12-20",
      timeZone: "Africa/Lagos",
    });
    gaps.sites.mockResolvedValue([GAP_SITE_ROW]);
  });

  it("is a card with roster.assign's roles, offices and line managers included", () => {
    const c = findCapability("roster.fill_gaps")!;
    expect(isCardCapability(c)).toBe(true);
    expect(c.kind).toBe("write");
    expect(c.changes).toBe("many");
    expect(fillGapsSpec.roles).toBe(ROSTER_SITE_ROLES);
    expect(findCapability("roster.assign")!.roles).toEqual(c.roles);
    expect(c.roles).toEqual(expect.arrayContaining(["hr", "line_manager"]));
  });

  it("lists every row ticked to start, with the day, the site and what stays open", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("ops_manager"),
      findCapability("roster.fill_gaps")!,
      {},
      store,
    );
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    expect(out.card.title).toBe("Fill open shifts");
    expect(out.card.pick?.label).toBe("Shifts to fill");
    expect(out.card.pick?.rows).toEqual([
      {
        key: "r1",
        label: "Gate A · Day, Apapa Warehouse 1, 06:00 to 18:00",
        after: "Musa Ibrahim (EMP-0001)",
        note: "Off Monday · 0 h this week",
      },
      {
        key: "r2",
        label: "Gate A · Day, Apapa Warehouse 1, 06:00 to 18:00",
        after: "Yusuf Bello (EMP-0002)",
        note: "Off Monday · 0 h this week",
      },
      {
        key: "r3",
        label: "Gate A · Night, Apapa Warehouse 1, 18:00 to 06:00",
        after: "Musa Ibrahim (EMP-0001)",
        note: "Mapped here · 12 h this week",
      },
    ]);
    for (const r of out.card.pick!.rows) expect(r.key).toMatch(LIRA_PICK_KEY);
    expect(out.card.changes).toEqual(
      expect.arrayContaining([
        { label: "Day", after: "Mon 7 Dec (7 Dec 2026)" },
        { label: "Site", after: "Apapa Warehouse 1 · Greenfield Foods" },
      ]),
    );
    expect(out.card.summary).toBe(
      "Assigns 3 people to open shifts on Mon 7 Dec, one per row; untick any you don't want. Nothing is published.",
    );
    // The model gets counts only: no names.
    expect(out.summary).not.toMatch(/Musa|Yusuf|EMP-/);
    // Stored: the day, the sites and each row's post, person and pin; never names.
    const issued = calls.find((c) => c.op === "issue")!.args as { input: FillGapsInput };
    expect(issued.input).toEqual({
      date: GAP_DATE,
      siteIds: [GAP_SITE],
      rows: storedRows(selectGapRows(gapState())),
    });
  });

  it("the model can't send rows, ticks or ids", async () => {
    const { store } = fakeStore();
    const cap = findCapability("roster.fill_gaps")!;
    for (const input of [
      { rows: [{ key: "r1" }] },
      { selected: ["r1"] },
      { siteIds: [GAP_SITE] },
      { workerId: GAP_WORKERS.musa },
    ]) {
      const out = await proposeCard(ctx("owner"), cap, input, store);
      expect(out.ok, JSON.stringify(input)).toBe(false);
    }
  });

  it("refuses a day that has passed or is too far ahead, and a day with nothing open", async () => {
    const { store } = fakeStore();
    const cap = findCapability("roster.fill_gaps")!;
    expect(await proposeCard(ctx("owner"), cap, { date: "2026-12-01" }, store)).toEqual({
      ok: false,
      refusal: "That day has passed. Lira fills today's or a coming day's gaps.",
    });
    expect(await proposeCard(ctx("owner"), cap, { date: "2027-01-30" }, store)).toMatchObject({
      ok: false,
      refusal: expect.stringMatching(/up to 14 days ahead/),
    });
    gaps.load.mockResolvedValue(
      gapContext(gapState({ slots: [{ ...NIGHT_SLOT, assigned: [GAP_WORKERS.daniel] }] })),
    );
    expect(await proposeCard(ctx("owner"), cap, {}, store)).toEqual({
      ok: false,
      refusal: "No open shifts on Mon 7 Dec at the sites whose rota you plan.",
    });
  });

  it("refuses when the roster moved between picking and showing", async () => {
    const { store } = fakeStore();
    gaps.load
      .mockResolvedValueOnce(gapContext())
      .mockResolvedValueOnce(
        gapContext(
          gapState({ slots: [{ ...DAY_SLOT, assigned: [GAP_WORKERS.daniel] }, NIGHT_SLOT] }),
        ),
      );
    const out = await proposeCard(ctx("owner"), findCapability("roster.fill_gaps")!, {}, store);
    expect(out).toEqual({
      ok: false,
      refusal: "The rota changed while the card was being made. Ask Lira again.",
    });
  });

  describe("Confirm with the ticked rows", () => {
    const stored = {
      date: GAP_DATE,
      siteIds: [GAP_SITE],
      rows: storedRows(selectGapRows(gapState())),
    };
    const taken = (input: unknown = stored) => ({
      take: async () => ({
        ok: true as const,
        capability: "roster.fill_gaps",
        input,
        inputSha256: sha256Hex(canonicalJson(input)),
      }),
    });
    const session = { userId: USER, organisationId: ORG, role: "ops_manager" as const };

    it("runs the stored rows with only the keys still ticked", async () => {
      const { store, calls } = fakeStore(taken());
      const run = vi.fn(async () => ({
        date: GAP_DATE,
        assigned: 1,
        unticked: 2,
        rows: [
          {
            key: "r2",
            place: "Gate A · Day, Apapa Warehouse 1",
            person: "Yusuf Bello (EMP-0002)",
            outcome: "assigned",
          },
        ],
      }));
      const out = await confirmCard(session, TOKEN, { store, run }, ["r2"]);
      expect(run).toHaveBeenCalledTimes(1);
      expect((run.mock.calls[0] as unknown[])[1]).toEqual({ ...stored, selected: ["r2"] });
      expect(out).toMatchObject({
        ok: true,
        message:
          "1 of 1 ticked shift assigned. 2 unticked rows left open. Nothing is published yet.",
        rows: [
          { label: "Gate A · Day, Apapa Warehouse 1", after: "Yusuf Bello (EMP-0002): assigned" },
        ],
      });
      expect(calls.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "done" } });
    });

    it("nothing ticked: refused before the card is taken, so it stays open", async () => {
      const { store, calls } = fakeStore(taken());
      const run = vi.fn();
      expect(await confirmCard(session, TOKEN, { store, run }, [])).toEqual({
        ok: false,
        message: "Tick at least one row to confirm, or press Cancel.",
      });
      expect(calls).toEqual([]);
      expect(run).not.toHaveBeenCalled();
    });

    it("a key the card didn't show, no keys at all, or keys on another card refuse it", async () => {
      for (const selected of [["r9"], undefined, ["r1", "r1"], ["R1"], "r1"]) {
        const { store } = fakeStore(taken());
        const run = vi.fn();
        const out = await confirmCard(session, TOKEN, { store, run }, selected);
        expect(out.ok, JSON.stringify(selected)).toBe(false);
        expect(run).not.toHaveBeenCalled();
      }
      const quick = { name: "Coastline Logistics", billingEmail: "a@b.ng", siteName: "Apapa" };
      const { store } = fakeStore({
        take: async () => ({
          ok: true,
          capability: "clients.quick_add",
          input: quick,
          inputSha256: sha256Hex(canonicalJson(quick)),
        }),
      });
      const run = vi.fn();
      expect(await confirmCard(session, TOKEN, { store, run }, ["r1"])).toMatchObject({
        ok: false,
      });
      expect(run).not.toHaveBeenCalled();
    });
  });

  it("says what happened to each ticked row", () => {
    expect(
      fillGapsDone(
        {
          assigned: 1,
          unticked: 0,
          rows: [
            {
              key: "r1",
              place: "Gate A · Day, Apapa Warehouse 1",
              person: "Musa Ibrahim (EMP-0001)",
              outcome: "assigned",
            },
            {
              key: "r2",
              place: "Gate A · Day, Apapa Warehouse 1",
              person: "Yusuf Bello (EMP-0002)",
              outcome: "changed",
              reason: "The shift is covered now.",
            },
          ],
        },
        { date: GAP_DATE, siteIds: [GAP_SITE] },
      ),
    ).toEqual({
      message:
        "1 of 2 ticked shifts assigned. 1 not assigned: see why below. Nothing is published yet.",
      link: { href: `/app/roster?site=${GAP_SITE}&week=${GAP_DATE}`, label: "Open the rota" },
      rows: [
        { label: "Gate A · Day, Apapa Warehouse 1", after: "Musa Ibrahim (EMP-0001): assigned" },
        {
          label: "Gate A · Day, Apapa Warehouse 1",
          after: "Yusuf Bello (EMP-0002): not assigned. The shift is covered now.",
        },
      ],
    });
  });

  it("is listed with a pick config, and no whole-card pin (each row has its own)", () => {
    const config = LIRA_CARDS["roster.fill_gaps"]!;
    expect(config.pick).toBeDefined();
    expect(config.pin).toBeUndefined();
    expect(config.plan).toBeUndefined();
  });

  it("a card table with a pick card that also has a pin or a plan is refused when built", () => {
    const config = LIRA_CARDS["roster.fill_gaps"]!;
    expect(() => checkCardConfigs(LIRA_CARDS)).not.toThrow();
    expect(() => managerCardTable(fakeStore().store)).not.toThrow();
    expect(() =>
      checkCardConfigs({ "roster.fill_gaps": { ...config, pin: async () => "x" } }),
    ).toThrow(/pick card can't also have a pin or a plan/);
    expect(() =>
      checkCardConfigs({
        "roster.fill_gaps": {
          ...config,
          plan: { make: async () => ({}), pin: () => "x", preview: () => ({}) } as never,
        },
      }),
    ).toThrow(/pick card can't also have a pin or a plan/);
  });
});
