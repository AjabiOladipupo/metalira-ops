/**
 * Lira's strictly clean days card (slice L2.15; owner decision 44 of 3 Dec 2026, "no flags at
 * all"; owner's answer 1: crew days are never clean):
 * - `isStrictlyCleanLine` passes only a pending, finished, rostered day clocked in and out on the
 *   worker's own phone inside the site, with no overtime, no time check and no flag at all;
 * - the card approves only those days, shows them by site with the Work Units they make, and the
 *   days left for a person grouped by reason; the model gets counts only;
 * - never one's own day, a non-reportee's day or a day in a posted pay period;
 * - Confirm re-plans (a changed set refuses the card) and sends the days in one call with
 *   p_strict, so the database checks each again and skips a day that changed.
 * The database twin and the skips are in tests/rls/lira-hr-cards.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const fill = vi.hoisted(() => ({
  loadCardDays: vi.fn(),
  postsOf: vi.fn(),
  reviewRunDaysOf: vi.fn(),
}));
vi.mock("@/server/workforce/timesheet-fill", async (original) => ({
  ...(await original<typeof import("@/server/workforce/timesheet-fill")>()),
  loadCardDays: fill.loadCardDays,
  postsOf: fill.postsOf,
  reviewRunDaysOf: fill.reviewRunDaysOf,
}));

import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { isStrictlyCleanLine, type StrictInput } from "@/lib/timesheets/approval";
import type { FillDay } from "@/lib/timesheets/fill";
import { TIMESHEET_EXCEPTIONS } from "@/lib/timesheets/minutes";
import {
  classifyStrictDay,
  selectStrictDays,
  strictLeftText,
  strictPinText,
} from "@/lib/timesheets/strict";
import { findCapability } from "@/server/capabilities/registry";
import { runMutation } from "@/server/identity/mutate";
import {
  PIN_KEY,
  canonicalJson,
  confirmCard,
  createProposeTools,
  proposeCard,
  sha256Hex,
} from "@/server/lira/cards";
import type { LiraToolContext } from "@/server/lira/tools";
import type { CardStore } from "@/server/supabase/lira-cards";
import { TIMESHEET_DECIDERS } from "@/server/workforce/timesheet-approval";
import {
  strictCleanSpec,
  strictPlanPin,
  strictPreviewOf,
  strictSummary,
  type StrictPlan,
} from "@/server/workforce/timesheet-strict";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-0000000000cc";
const CAP = "timesheets.approve_clean_strict";
const SITE_A = "00000000-0000-4000-8000-0000000000a1";
const SITE_B = "00000000-0000-4000-8000-0000000000a2";
const OFFICE = "00000000-0000-4000-8000-0000000000a3";

let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

/** A finished, pending, rostered 07:00 to 19:00 day with no flag at all, unless changed. */
function day(over: Partial<FillDay> = {}): FillDay {
  return {
    id: uuid(),
    workerId: uuid(),
    workerName: "Musa Bello",
    staffId: "EMP-101",
    workDate: "2026-11-20",
    status: "pending",
    hasShift: true,
    shiftAssignmentId: uuid(),
    postId: uuid(),
    siteId: SITE_A,
    siteName: "Apapa Warehouse 3",
    office: false,
    clientId: uuid(),
    clientName: "Coastline Logistics",
    contractType: "manned_post",
    postUnit: "shift",
    scheduledMinutes: 720,
    workedMinutes: 720,
    otMinutes: 0,
    exceptions: [],
    needsReview: false,
    running: false,
    canDecide: true,
    inPunch: { id: uuid(), geofence: "inside", source: "self" },
    outPunch: { id: uuid(), geofence: "inside", source: "self" },
    own: false,
    posted: false,
    ...over,
  };
}

function strict(over: Partial<StrictInput> = {}): StrictInput {
  return {
    status: "pending",
    exceptions: [],
    needsReview: false,
    hasShift: true,
    running: false,
    otMinutes: 0,
    inPunch: { source: "self", geofence: "inside" },
    outPunch: { source: "self", geofence: "inside" },
    ...over,
  };
}

function planOf(days: FillDay[], over: Partial<StrictPlan> = {}): StrictPlan {
  return {
    range: { from: "2026-11-20", to: "2026-11-21" },
    scope: { site: null, client: null, team: null },
    selection: selectStrictDays(days),
    inReview: 0,
    ...over,
  };
}

function ctx(role: ManagerRole): LiraToolContext {
  return {
    supabase: null as unknown as LiraToolContext["supabase"],
    userId: USER,
    organisationId: ORG,
    role,
    modules: ALL_MODULES_ON,
    businessType: "workforce",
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

describe("isStrictlyCleanLine (decision 44: no flags at all)", () => {
  it("passes a pending, finished, rostered day clocked in and out on the worker's phone inside the site", () => {
    expect(isStrictlyCleanLine(strict())).toBe(true);
  });

  it("refuses every flag the timesheet can carry, one at a time", () => {
    for (const flag of TIMESHEET_EXCEPTIONS) {
      expect(isStrictlyCleanLine(strict({ exceptions: [flag] })), flag).toBe(false);
    }
  });

  it("refuses crew clock-ins (owner's answer 1), at either end", () => {
    expect(
      isStrictlyCleanLine(strict({ inPunch: { source: "supervisor", geofence: "inside" } })),
    ).toBe(false);
    expect(
      isStrictlyCleanLine(strict({ outPunch: { source: "supervisor", geofence: "inside" } })),
    ).toBe(false);
    expect(isStrictlyCleanLine(strict({ exceptions: ["supervisor"] }))).toBe(false);
  });

  it("refuses near, outside or unknown places even without a flag", () => {
    for (const geofence of ["near", "outside", "unknown", null]) {
      expect(
        isStrictlyCleanLine(strict({ inPunch: { source: "self", geofence } })),
        String(geofence),
      ).toBe(false);
      expect(
        isStrictlyCleanLine(strict({ outPunch: { source: "self", geofence } })),
        String(geofence),
      ).toBe(false);
    }
  });

  it("refuses a missing clock-in or clock-out, overtime, a time check, no shift and a running shift", () => {
    expect(isStrictlyCleanLine(strict({ inPunch: null }))).toBe(false);
    expect(isStrictlyCleanLine(strict({ outPunch: null }))).toBe(false);
    expect(isStrictlyCleanLine(strict({ otMinutes: 1 }))).toBe(false);
    expect(isStrictlyCleanLine(strict({ needsReview: true }))).toBe(false);
    expect(isStrictlyCleanLine(strict({ hasShift: false }))).toBe(false);
    expect(isStrictlyCleanLine(strict({ running: true }))).toBe(false);
  });

  it("refuses any status but pending", () => {
    for (const status of ["approved", "rejected", "disputed"] as const) {
      expect(isStrictlyCleanLine(strict({ status })), status).toBe(false);
    }
  });
});

describe("which days the card approves and which stay for a person", () => {
  it("approves a day with no flag", () => {
    expect(classifyStrictDay(day())).toEqual({ kind: "clean" });
  });

  it("never approves one's own day, a non-reportee's day or a day in a posted period", () => {
    expect(classifyStrictDay(day({ own: true }))).toEqual({ kind: "left", reason: "own" });
    expect(classifyStrictDay(day({ canDecide: false }))).toEqual({
      kind: "left",
      reason: "not_yours",
    });
    expect(classifyStrictDay(day({ posted: true }))).toEqual({ kind: "left", reason: "posted" });
  });

  it("never approves a crew day (owner's answer 1)", () => {
    const crewIn = day({ inPunch: { id: uuid(), geofence: "inside", source: "supervisor" } });
    expect(classifyStrictDay(crewIn)).toEqual({ kind: "left", reason: "crew" });
    expect(classifyStrictDay(day({ exceptions: ["supervisor"] }))).toEqual({
      kind: "left",
      reason: "crew",
    });
  });

  it("names each flag's reason, and never approves a day with any flag", () => {
    const cases: [Partial<FillDay>, string][] = [
      [{ status: "disputed" }, "disputed"],
      [{ running: true }, "running"],
      [{ hasShift: false }, "no_shift"],
      [{ needsReview: true }, "device_time"],
      [{ exceptions: ["clock_drift"] }, "device_time"],
      [{ exceptions: ["corrected"] }, "corrected"],
      [{ exceptions: ["near"] }, "geofence"],
      [{ outPunch: { id: "x", geofence: "near", source: "self" } }, "geofence"],
      [{ inPunch: null, exceptions: ["no_show"] }, "no_show"],
      [{ outPunch: null, exceptions: ["no_clock_out"] }, "no_clock_out"],
      [{ otMinutes: 30, exceptions: ["overtime"] }, "overtime"],
      [{ exceptions: ["late"] }, "late"],
      [{ exceptions: ["early_out"] }, "early_out"],
      [{ exceptions: ["no_selfie"] }, "other"],
    ];
    for (const [over, reason] of cases) {
      expect(classifyStrictDay(day(over)), reason).toEqual({ kind: "left", reason });
    }
    for (const flag of TIMESHEET_EXCEPTIONS) {
      expect(classifyStrictDay(day({ exceptions: [flag] })).kind, flag).toBe("left");
    }
  });

  it("leaves days already decided off the card", () => {
    expect(classifyStrictDay(day({ status: "approved" }))).toEqual({ kind: "decided" });
    expect(classifyStrictDay(day({ status: "rejected" }))).toEqual({ kind: "decided" });
  });

  it("groups the clean days by site id, counts Work Units, and counts what is left by reason", () => {
    const s = selectStrictDays([
      day(),
      day({ workerName: "Ngozi Eze" }),
      day({ siteId: SITE_B, siteName: "Gate B", contractType: "fixed_monthly" }),
      day({ siteId: OFFICE, siteName: "Head office", office: true, contractType: null }),
      day({ exceptions: ["late"] }),
      day({ exceptions: ["late"] }),
      day({ outPunch: null, exceptions: ["no_clock_out"] }),
      day({ status: "approved" }),
    ]);
    expect(s.approved).toEqual({ days: 4, minutes: 2880 });
    expect(s.bySite.map((r) => [r.siteName, r.days, r.billable, r.withContract, r.office])).toEqual(
      [
        ["Apapa Warehouse 3", 2, 2, 0, false],
        ["Gate B", 1, 0, 1, false],
        ["Head office", 1, 0, 0, true],
      ],
    );
    expect(s.workUnits).toEqual({ billable: 2, withContract: 1, office: 1 });
    expect(s.left).toEqual({ late: 2, no_clock_out: 1 });
    expect(s.leftTotal).toBe(3);
    expect(strictLeftText(s.left)).toBe("no clock-out 1 · late 2");
  });

  it("keeps two sites with the same name as two rows, by id", () => {
    const s = selectStrictDays([
      day({ siteId: SITE_A, siteName: "Apapa Warehouse 1" }),
      day({ siteId: SITE_B, siteName: "Apapa Warehouse 1" }),
    ]);
    expect(s.bySite).toHaveLength(2);
  });

  it("pins the exact days with their punches, flags and billing", () => {
    const d = day();
    const before = strictPinText(selectStrictDays([d]));
    expect(strictPinText(selectStrictDays([{ ...d, workedMinutes: 700 }]))).not.toBe(before);
    expect(strictPinText(selectStrictDays([{ ...d, contractType: "per_job" }]))).not.toBe(before);
    expect(strictPinText(selectStrictDays([d, day()]))).not.toBe(before);
  });
});

describe("the card (what the person sees)", () => {
  it("shows the days by site, the Work Units, the rule and the days left by reason", () => {
    const plan = planOf(
      [
        day(),
        day({ siteId: OFFICE, siteName: "Head office", office: true, contractType: null }),
        day({ exceptions: ["late"] }),
        day({ own: true }),
      ],
      { scope: { site: null, client: "Coastline Logistics", team: null } },
    );
    const p = strictPreviewOf(plan);
    const rows = Object.fromEntries(p.changes.map((c) => [c.label, c]));
    expect(rows.Days?.after).toBe("20 Nov 2026 to 21 Nov 2026");
    expect(rows.Client?.after).toBe("Coastline Logistics");
    expect(rows["Apapa Warehouse 3"]).toMatchObject({
      before: "1 day pending",
      after: expect.stringContaining("1 ready to bill"),
    });
    expect(rows["Head office (office)"]?.after).toContain("office: paid, never billed");
    expect(rows.Approved?.after).toContain("2 days");
    expect(rows["Clean means"]?.after).toContain("No flag at all");
    expect(rows["At Confirm"]?.after).toContain("skipped");
    expect(rows["Left for a person"]?.after).toBe("2 days: your own days 1 · late 1");
  });

  it("gives the model counts only: no worker, site or client name", () => {
    const plan = planOf([day({ workerName: "Ngozi Eze" }), day({ exceptions: ["late"] })], {
      scope: { site: "Apapa Warehouse 3", client: "Coastline Logistics", team: "Night guards" },
    });
    const summary = strictSummary(plan);
    expect(summary).toContain("Approves 1 day with no flag at all at 1 site");
    expect(summary).toContain("1 day need");
    for (const name of ["Ngozi", "Musa", "Apapa", "Coastline", "Night guards"]) {
      expect(summary).not.toContain(name);
    }
  });

  it('has no rows when nothing is clean ("approve all days"), and says why the rest wait', () => {
    const p = strictPreviewOf(planOf([day({ exceptions: ["late"] }), day({ outPunch: null })]));
    expect(p.changes).toEqual([]);
    expect(p.summary).toContain("No strictly clean timesheet days to approve");
    expect(p.summary).toContain("late 1");
  });

  it("refuses more sites than a card shows", () => {
    const days = Array.from({ length: 30 }, (_, i) =>
      day({
        siteId: `00000000-0000-4000-8000-1000000000${String(i).padStart(2, "0")}`,
        siteName: `Site ${i}`,
      }),
    );
    expect(() => strictPreviewOf(planOf(days))).toThrow(/more than a card shows/);
  });
});

describe("who may have the card", () => {
  it("follows the timesheet approvers", () => {
    const cap = findCapability(CAP)!;
    expect(cap.agent).toBe(true);
    expect([...cap.roles].sort()).toEqual([...TIMESHEET_DECIDERS].sort());
  });

  it("is offered as a card to the approvers, line managers included", () => {
    const { store } = fakeStore();
    for (const role of ["owner", "hr", "ops_manager", "line_manager"] as const) {
      expect(Object.keys(createProposeTools(ctx(role), store).tools), role).toContain(
        "propose__timesheets__approve_clean_strict",
      );
    }
  });

  it("refuses to run any way but the card", async () => {
    await expect(
      runMutation(
        { supabase: null as never, userId: USER, organisationId: ORG, role: "owner" },
        strictCleanSpec,
        {},
      ),
    ).rejects.toThrow();
  });
});

describe("propose and confirm", () => {
  // What the database holds as each day's post (the review read doesn't return it).
  const posts = new Map<string, string | null>();
  beforeEach(() => {
    fill.loadCardDays.mockReset();
    fill.postsOf.mockReset();
    // Each day keeps the post it was seeded with unless a test moves it.
    fill.postsOf.mockImplementation(
      async (_ctx: unknown, ids: string[]) => new Map(ids.map((id) => [id, posts.get(id) ?? null])),
    );
    posts.clear();
    reviewDays.clear();
    fill.reviewRunDaysOf.mockReset();
    fill.reviewRunDaysOf.mockImplementation(async () => new Set(reviewDays));
  });
  // Dates in a period whose regular run is in review.
  const reviewDays = new Set<string>();

  const loaded = (days: FillDay[]) => {
    for (const d of days) if (!posts.has(d.id)) posts.set(d.id, d.postId);
    return {
      range: { from: "2026-11-20", to: "2026-11-21" },
      scope: { site: null, client: null, team: null },
      days,
      person: "Ada Obi",
    };
  };

  it("shows the card, gives the model counts only, and pins the plan", async () => {
    const days = [day({ workerName: "Ngozi Eze" }), day({ exceptions: ["late"] })];
    fill.loadCardDays.mockResolvedValue(loaded(days));
    const { store, calls } = fakeStore();
    const out = await proposeCard(ctx("ops_manager"), findCapability(CAP)!, {}, store);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.card.changes.some((c) => c.label === "Apapa Warehouse 3")).toBe(true);
    expect(out.summary).not.toContain("Ngozi");
    expect(out.summary).toContain("The person sees the days by site");
    const issued = calls[0]!.args as { input: Record<string, unknown> };
    expect(issued.input[PIN_KEY]).toBe(strictPlanPin(planOf(days)));
  });

  async function confirmWith(daysAtConfirm: FillDay[], pin: string, refused: unknown[] = []) {
    const input = { [PIN_KEY]: pin };
    const { store, calls } = fakeStore({
      take: async () => ({
        ok: true,
        capability: CAP,
        input,
        inputSha256: sha256Hex(canonicalJson(input)),
      }),
    });
    fill.loadCardDays.mockResolvedValue(loaded(daysAtConfirm));
    const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => ({
      data: {
        dry_run: false,
        approved: (args.p_line_ids as string[])
          .filter((id) => !refused.some((r) => (r as { line_id: string }).line_id === id))
          .map((id) => ({ line_id: id, work_date: "2026-11-20", worked_minutes: 720 })),
        refused,
      },
      error: null,
    }));
    const supabase = { rpc };
    const run = vi.fn(async (spec: unknown, stored: unknown) =>
      runMutation(
        { supabase: supabase as never, userId: USER, organisationId: ORG, role: "ops_manager" },
        spec as never,
        stored,
      ),
    );
    const out = await confirmCard(
      { userId: USER, organisationId: ORG, role: "ops_manager" },
      `${CARD}.${"s".repeat(43)}`,
      { store, run },
    );
    return { out, rpc, calls };
  }

  it("Confirm sends the clean days in one call with p_strict, so the database checks each again", async () => {
    const a = day();
    const b = day({ siteId: SITE_B, siteName: "Gate B" });
    const flagged = day({ exceptions: ["late"] });
    const days = [a, b, flagged];
    const { out, rpc } = await confirmWith(days, strictPlanPin(planOf(days)));
    expect(out).toMatchObject({ ok: true, message: expect.stringContaining("2 days approved.") });
    expect(rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = rpc.mock.calls[0]!;
    expect(fn).toBe("approve_clean_timesheet_lines");
    expect(args).toMatchObject({ p_organisation_id: ORG, p_dry_run: false, p_strict: true });
    expect([...(args.p_line_ids as string[])].sort()).toEqual([a.id, b.id].sort());
  });

  it("says how many days the database skipped at Confirm", async () => {
    const a = day();
    const b = day();
    const { out } = await confirmWith([a, b], strictPlanPin(planOf([a, b])), [
      { line_id: b.id, code: "changed" },
    ]);
    expect(out).toMatchObject({
      ok: true,
      message: expect.stringContaining(
        "1 day approved. 1 day changed or couldn't be approved at Confirm",
      ),
    });
  });

  it("refuses and writes nothing when a day gained a flag since the card was made", async () => {
    const d = day();
    const before = strictPlanPin(planOf([d]));
    const { out, rpc, calls } = await confirmWith([{ ...d, exceptions: ["late"] }], before);
    expect(out).toEqual({
      ok: false,
      message: "Those timesheet days changed since the card was made. Ask Lira again.",
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(calls.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "refused" } });
  });

  it("reads each clean day's post for the pin, and refuses when a day moved post (review L1)", async () => {
    const d = day();
    const days = [d, day({ exceptions: ["late"] })];
    fill.loadCardDays.mockResolvedValue(loaded(days));
    const { store } = fakeStore();
    const out = await proposeCard(ctx("owner"), findCapability(CAP)!, {}, store);
    expect(out.ok).toBe(true);
    // Only the clean day's post is read.
    expect(fill.postsOf).toHaveBeenCalledWith(expect.anything(), [d.id]);
    const before = strictPlanPin(planOf([{ ...d }]));
    // The day is moved to another post (same minutes, flags and shift) before Confirm.
    posts.set(d.id, "00000000-0000-4000-8000-00000000ffff");
    const { out: confirmed, rpc } = await confirmWith([{ ...d }], before);
    expect(confirmed).toMatchObject({ ok: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("still approves a day whose period's run is in review, with a row to recalculate (review L4)", async () => {
    const inReview = day({ workDate: "2026-11-20" });
    const open = day({ workDate: "2026-11-21" });
    reviewDays.add("2026-11-20");
    fill.loadCardDays.mockResolvedValue(loaded([inReview, open]));
    const { store, calls } = fakeStore();
    const out = await proposeCard(ctx("hr"), findCapability(CAP)!, {}, store);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.card.changes).toContainEqual({
      label: "Payroll run in review",
      after: "1 day in a period whose run is in review: recalculate the run",
    });
    expect(out.summary).toContain("Approves 2 days");
    expect(out.summary).toContain("1 day in a period whose payroll run is in review");
    // The count is pinned: the run leaving review before Confirm refuses the card.
    const issued = calls[0]!.args as { input: Record<string, unknown> };
    const pin = issued.input[PIN_KEY] as string;
    expect(pin).toBe(strictPlanPin(planOf([inReview, open], { inReview: 1 })));
    expect(pin).not.toBe(strictPlanPin(planOf([inReview, open])));
    reviewDays.clear();
    const { out: confirmed, rpc } = await confirmWith([inReview, open], pin);
    expect(confirmed).toMatchObject({ ok: false });
    expect(rpc).not.toHaveBeenCalled();
    // Still in review at Confirm: both days are sent.
    reviewDays.add("2026-11-20");
    const again = await confirmWith([inReview, open], pin);
    expect(again.out).toMatchObject({ ok: true });
    expect(again.rpc.mock.calls[0]![1].p_line_ids).toHaveLength(2);
  });
});
