/**
 * Lira's timesheet fill-and-approve card (slice L2.7; owner's answers of 3 Dec 2026, docs/LIRA.md
 * "Timesheet fill-and-approve"):
 * - which pending days are filled (a missing punch, or short of the rostered shift), which are
 *   approved as clean (decision 44, strict), and which stay for a person, with why;
 * - a no-show is never filled, overtime is never added, a person's own day and a day in a posted
 *   pay period are never touched, crew days are never clean;
 * - the card shows every day with before and after hours, the hours billed per client and the
 *   totals; the model gets counts only; more than 30 rows refuses with "narrow it";
 * - Confirm writes the corrections, then the approvals, through the screens' own specs, and
 *   refuses when the days changed since the card was made.
 * The database side (posted days, the screens' functions refusing) is in
 * tests/rls/lira-roster-timesheets.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const fill = vi.hoisted(() => ({ planFillApprove: vi.fn() }));
vi.mock("@/server/workforce/timesheet-fill", async (original) => ({
  ...(await original<typeof import("@/server/workforce/timesheet-fill")>()),
  planFillApprove: fill.planFillApprove,
}));

import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { classifyFillDay, fillPinText, selectFillDays, type FillDay } from "@/lib/timesheets/fill";
import { findCapability } from "@/server/capabilities/registry";
import { runMutation, type MutationContext } from "@/server/identity/mutate";
import {
  LIRA_CARDS,
  PIN_KEY,
  canonicalJson,
  confirmCard,
  createProposeTools,
  proposeCard,
  sha256Hex,
} from "@/server/lira/cards";
import type { LiraToolContext } from "@/server/lira/tools";
import type { CardStore } from "@/server/supabase/lira-cards";
import {
  FILL_APPROVERS,
  fillApproveSchema,
  fillApproveSpec,
  fillPlanPin,
  fillPreviewOf,
  fillReasons,
  writeFillApprove,
  type FillPlan,
} from "@/server/workforce/timesheet-fill";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-0000000000cc";
const CAP = "timesheets.fill_and_approve";

let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

/** A finished, pending, rostered 07:00 to 19:00 day, clean unless changed. */
function day(over: Partial<FillDay> = {}): FillDay {
  return {
    id: uuid(),
    workerId: uuid(),
    workerName: "Musa Bello",
    staffId: "EMP-101",
    workDate: "2026-11-20",
    status: "pending",
    hasShift: true,
    siteId: null,
    siteName: "Apapa Warehouse 3",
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

const noClockOut = (over: Partial<FillDay> = {}) =>
  day({ workedMinutes: 0, exceptions: ["no_clock_out"], outPunch: null, ...over });

describe("which days are filled, approved or left (owner's answers 1 and 2)", () => {
  it("fills a clock-in with no clock-out to the rostered minutes", () => {
    expect(classifyFillDay(noClockOut())).toEqual({ kind: "fill", afterMinutes: 720 });
  });

  it("fills a clock-out with no clock-in (the other way round)", () => {
    const d = day({
      workedMinutes: 0,
      exceptions: ["no_show", "out_without_in"],
      inPunch: null,
    });
    expect(classifyFillDay(d)).toEqual({ kind: "fill", afterMinutes: 720 });
  });

  it("fills a late arrival and an early leave up to the shift, never past it", () => {
    expect(classifyFillDay(day({ workedMinutes: 695, exceptions: ["late"] }))).toEqual({
      kind: "fill",
      afterMinutes: 720,
    });
    expect(classifyFillDay(day({ workedMinutes: 600, exceptions: ["early_out"] }))).toEqual({
      kind: "fill",
      afterMinutes: 720,
    });
  });

  it("never fills a no-show (no punches at all)", () => {
    const d = day({ workedMinutes: 0, exceptions: ["no_show"], inPunch: null, outPunch: null });
    expect(classifyFillDay(d)).toEqual({ kind: "left", reason: "no_show" });
  });

  it("never adds overtime: a short day that also has overtime stays for a person", () => {
    const d = day({ workedMinutes: 690, otMinutes: 60, exceptions: ["late", "overtime"] });
    expect(classifyFillDay(d)).toEqual({ kind: "left", reason: "overtime" });
    expect(classifyFillDay(day({ otMinutes: 20, exceptions: ["overtime"] }))).toEqual({
      kind: "left",
      reason: "overtime",
    });
  });

  it("approves a strictly clean day as it is", () => {
    expect(classifyFillDay(day())).toEqual({ kind: "clean" });
  });

  it("never touches the person's own day, even a clean one", () => {
    expect(classifyFillDay(day({ own: true }))).toEqual({ kind: "left", reason: "own" });
    expect(classifyFillDay(noClockOut({ own: true }))).toEqual({ kind: "left", reason: "own" });
  });

  it("skips days in a posted pay period", () => {
    expect(classifyFillDay(day({ posted: true }))).toEqual({ kind: "left", reason: "posted" });
    expect(classifyFillDay(noClockOut({ posted: true }))).toEqual({
      kind: "left",
      reason: "posted",
    });
  });

  it("leaves days the person can't decide (an HR manager's non-reportees)", () => {
    expect(classifyFillDay(noClockOut({ canDecide: false }))).toEqual({
      kind: "left",
      reason: "not_yours",
    });
  });

  it("never counts crew clock-in days as clean, nor fills them (owner's answer 1)", () => {
    const crew = day({
      exceptions: ["no_location", "no_selfie", "supervisor"],
      inPunch: { id: uuid(), geofence: "unknown", source: "supervisor" },
      outPunch: { id: uuid(), geofence: "unknown", source: "supervisor" },
    });
    expect(classifyFillDay(crew)).toEqual({ kind: "left", reason: "crew" });
    expect(
      classifyFillDay(
        noClockOut({
          exceptions: ["no_clock_out", "supervisor"],
          inPunch: { id: uuid(), geofence: "inside", source: "supervisor" },
        }),
      ),
    ).toEqual({ kind: "left", reason: "crew" });
  });

  it("leaves outside, near or unknown places, and device-time warnings, for a person", () => {
    expect(
      classifyFillDay(day({ outPunch: { id: uuid(), geofence: "near", source: "self" } })),
    ).toEqual({ kind: "left", reason: "geofence" });
    expect(classifyFillDay(noClockOut({ exceptions: ["no_clock_out", "outside"] }))).toEqual({
      kind: "left",
      reason: "geofence",
    });
    expect(classifyFillDay(day({ exceptions: ["clock_drift"] }))).toEqual({
      kind: "left",
      reason: "device_time",
    });
    expect(classifyFillDay(day({ needsReview: true }))).toEqual({
      kind: "left",
      reason: "device_time",
    });
  });

  it("leaves days already corrected, disputed, running, with no shift or another flag", () => {
    expect(classifyFillDay(day({ exceptions: ["corrected"] }))).toMatchObject({
      reason: "corrected",
    });
    expect(classifyFillDay(day({ status: "disputed" }))).toMatchObject({ reason: "disputed" });
    expect(classifyFillDay(noClockOut({ running: true }))).toMatchObject({ reason: "running" });
    expect(classifyFillDay(day({ hasShift: false, exceptions: ["no_shift"] }))).toMatchObject({
      reason: "no_shift",
    });
    expect(classifyFillDay(day({ exceptions: ["no_selfie"] }))).toMatchObject({ reason: "other" });
    expect(classifyFillDay(day({ exceptions: ["double_in"] }))).toMatchObject({ reason: "other" });
  });

  it("ignores days already decided", () => {
    expect(classifyFillDay(day({ status: "approved" }))).toEqual({ kind: "decided" });
    expect(classifyFillDay(day({ status: "rejected" }))).toEqual({ kind: "decided" });
  });
});

describe("the selection's totals and billing per client (owner's answer 3)", () => {
  it("counts filled and approved days, minutes added, and the days left by reason", () => {
    const s = selectFillDays([
      noClockOut({ workerName: "Ngozi Eze" }),
      day({ workedMinutes: 695, exceptions: ["late"], workerName: "Bisi Ade" }),
      day({ workerName: "Musa Bello" }),
      day({ workedMinutes: 0, exceptions: ["no_show"], inPunch: null, outPunch: null }),
      day({ own: true }),
      day({ posted: true }),
      day({ status: "approved" }),
    ]);
    expect(s.fills.map((f) => f.day.workerName)).toEqual(["Bisi Ade", "Ngozi Eze"]);
    expect(s.cleans.map((c) => c.day.workerName)).toEqual(["Musa Bello"]);
    expect(s.filled).toEqual({ days: 2, addedMinutes: 745, afterMinutes: 1440 });
    expect(s.approved).toEqual({ days: 3, minutes: 2160 });
    expect(s.left).toEqual({ no_show: 1, own: 1, posted: 1 });
    expect(s.leftTotal).toBe(3);
  });

  it("bills filled days on manned-post and per-visit contracts only, by client", () => {
    const s = selectFillDays([
      noClockOut({ clientName: "Coastline Logistics" }),
      noClockOut({ clientName: "Coastline Logistics", postUnit: "hour", workedMinutes: 0 }),
      day({ workedMinutes: 600, exceptions: ["early_out"], clientName: "Greenfield Foods" }),
      noClockOut({ clientName: "Greenfield Foods", contractType: "fixed_monthly" }),
    ]);
    expect(s.billing).toEqual([
      {
        clientName: "Coastline Logistics",
        billedDays: 2,
        billedMinutes: 1440,
        addedMinutes: 1440,
        byUnit: { shift: 1, hour: 1 },
        notBilledDays: 0,
      },
      {
        clientName: "Greenfield Foods",
        billedDays: 1,
        billedMinutes: 720,
        addedMinutes: 120,
        byUnit: { shift: 1 },
        notBilledDays: 1,
      },
    ]);
  });

  it("pins the exact days, punches, status and minutes", () => {
    const d = noClockOut();
    const a = fillPinText(selectFillDays([d]));
    expect(fillPinText(selectFillDays([{ ...d }]))).toBe(a);
    expect(fillPinText(selectFillDays([{ ...d, workedMinutes: 30 }]))).not.toBe(a);
    expect(
      fillPinText(
        selectFillDays([{ ...d, inPunch: { id: uuid(), geofence: "inside", source: "self" } }]),
      ),
    ).not.toBe(a);
    // A new clean day joining the set moves the pin too.
    expect(fillPinText(selectFillDays([d, day()]))).not.toBe(a);
  });
});

function planOf(days: FillDay[], over: Partial<FillPlan> = {}): FillPlan {
  return {
    range: { from: "2026-11-20", to: "2026-11-21" },
    scope: { site: null, client: null, team: null },
    selection: selectFillDays(days),
    ...fillReasons("Ada Obi"),
    ...over,
  };
}

describe("the card (what the person sees)", () => {
  it("lists every day with worker, date, before and after hours, billing and totals", () => {
    const preview = fillPreviewOf(
      planOf([noClockOut({ workerName: "Ngozi Eze" }), day({ workerName: "Musa Bello" })]),
    );
    const rows = preview.changes.map((c) => [c.label, c.before ?? "", c.after].join(" | "));
    expect(rows).toContain(
      "Ngozi Eze (EMP-101), 20 Nov 2026, Apapa Warehouse 3 | 0 min, no clock-out, pending | 12 h, filled and approved",
    );
    expect(rows).toContain(
      "Musa Bello (EMP-101), 20 Nov 2026, Apapa Warehouse 3 | 12 h, pending | 12 h, approved (clean)",
    );
    expect(rows).toContain(
      "Filled hours billed: Coastline Logistics |  | 1 day billed (1 by the shift): 12 h, 12 h of it filled",
    );
    expect(rows).toContain("Filled |  | 1 day, 12 h added, 12 h in all");
    expect(rows).toContain(
      "Reason on each correction |  | Filled to rostered hours via Lira on request of Ada Obi",
    );
    expect(rows).toContain("Approved |  | 2 days, 24 h");
  });

  it("says counts only in its sentence: no worker, site or client name", () => {
    const preview = fillPreviewOf(
      planOf([
        noClockOut({ workerName: "Ngozi Eze" }),
        day({ workerName: "Musa Bello" }),
        day({ workerName: "Tunde Bakare", own: true }),
      ]),
    );
    expect(preview.summary).toBe(
      "Fills 1 day to their rostered hours (12 h added, no overtime), then approves 2 days (1 filled, 1 clean), 20 Nov 2026 to 21 Nov 2026. 1 day left for a person on the Timesheets screen: your own days 1.",
    );
    for (const name of ["Ngozi", "Musa", "Tunde", "Apapa", "Coastline", "EMP-"]) {
      expect(preview.summary).not.toContain(name);
    }
  });

  it("has no rows when there is nothing to fill or approve, and says why in counts", () => {
    const preview = fillPreviewOf(
      planOf([day({ workedMinutes: 0, exceptions: ["no_show"], inPunch: null, outPunch: null })]),
    );
    expect(preview.changes).toEqual([]);
    expect(preview.summary).toContain("1 day need a person: no-show, no punches 1.");
  });

  it("refuses more than 30 rows and asks to narrow by site, team or dates", () => {
    const many = Array.from({ length: 30 }, (_, i) => day({ workerName: `Worker ${i}` }));
    expect(() => fillPreviewOf(planOf(many))).toThrow(
      "That covers more days than a card can show (30 rows at most). Ask again for one site, one team or fewer dates.",
    );
    // 26 days plus the Days and Approved rows and the billing rows fit.
    const fits = Array.from({ length: 26 }, (_, i) => day({ workerName: `Worker ${i}` }));
    expect(fillPreviewOf(planOf(fits)).changes.length).toBeLessThanOrEqual(30);
  });

  it("puts the person's name only in a plain-text reason the database accepts", () => {
    expect(fillReasons("Ada Obi").reason).toBe(
      "Filled to rostered hours via Lira on request of Ada Obi",
    );
    expect(fillReasons("").reason).toBe(
      "Filled to rostered hours via Lira on request of the manager",
    );
    expect(fillReasons("see www.example.com").reason).toContain("the manager");
  });
});

describe("the tool input (names, never ids)", () => {
  it("takes a date range and site, client and team names", () => {
    expect(
      fillApproveSchema.parse({
        from: "2026-11-20",
        to: "2026-11-21",
        site: " Apapa Warehouse 1 ",
      }),
    ).toEqual({ from: "2026-11-20", to: "2026-11-21", site: "Apapa Warehouse 1" });
    expect(fillApproveSchema.safeParse({ from: "2026-11-22", to: "2026-11-21" }).success).toBe(
      false,
    );
    expect(fillApproveSchema.safeParse({ from: "20/11/2026" }).success).toBe(false);
  });

  it("refuses ids or any other key on the card", async () => {
    const { store } = fakeStore();
    const out = await proposeCard(ctx("owner"), findCapability(CAP)!, { lineIds: [uuid()] }, store);
    expect(out).toEqual({
      ok: false,
      refusal: 'Lira can\'t set "lineIds" on this card. Make that change on the screen.',
    });
  });
});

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

describe("who may have the card (owner's answer 4)", () => {
  it("is owner, hr and ops_manager only", () => {
    expect(findCapability(CAP)!.roles).toEqual(["owner", "hr", "ops_manager"]);
    expect(FILL_APPROVERS).toEqual(["owner", "hr", "ops_manager"]);
    expect(findCapability(CAP)!.agent).toBe(true);
  });

  it("offers the tool to those roles only", () => {
    const { store } = fakeStore();
    for (const role of ["owner", "hr", "ops_manager"] as const) {
      expect(Object.keys(createProposeTools(ctx(role), store).tools), role).toContain(
        "propose__timesheets__fill_and_approve",
      );
    }
    for (const role of ["admin", "finance", "line_manager"] as const) {
      expect(Object.keys(createProposeTools(ctx(role), store).tools), role).not.toContain(
        "propose__timesheets__fill_and_approve",
      );
    }
  });

  it("refuses to run any way but the card", async () => {
    await expect(
      runMutation(
        { supabase: null as never, userId: USER, organisationId: ORG, role: "owner" },
        fillApproveSpec,
        {},
      ),
    ).rejects.toThrow("Ask Lira to fill and approve timesheet days");
  });
});

describe("propose and confirm", () => {
  beforeEach(() => fill.planFillApprove.mockReset());

  it("shows the card, gives the model counts only, and pins the plan", async () => {
    const plan = planOf([noClockOut({ workerName: "Ngozi Eze" }), day()]);
    fill.planFillApprove.mockResolvedValue(plan);
    const { store, calls } = fakeStore();
    const out = await proposeCard(ctx("ops_manager"), findCapability(CAP)!, {}, store);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.card.changes.some((c) => c.label.startsWith("Ngozi Eze"))).toBe(true);
    expect(out.summary).not.toContain("Ngozi");
    expect(out.summary).toContain("The person sees each day");
    const issued = calls[0]!.args as { input: Record<string, unknown> };
    expect(issued.input[PIN_KEY]).toBe(fillPlanPin(plan));
  });

  it("refuses a range too wide for a card with the narrowing message", async () => {
    fill.planFillApprove.mockResolvedValue(planOf(Array.from({ length: 31 }, () => noClockOut())));
    const { store, calls } = fakeStore();
    const out = await proposeCard(ctx("owner"), findCapability(CAP)!, {}, store);
    expect(out).toEqual({
      ok: false,
      refusal:
        "That covers more days than a card can show (30 rows at most). Ask again for one site, one team or fewer dates.",
    });
    expect(calls).toEqual([]);
  });

  async function confirmWith(planAtConfirm: FillPlan, pin: string) {
    const input = { [PIN_KEY]: pin };
    const { store, calls } = fakeStore({
      take: async () => ({
        ok: true,
        capability: CAP,
        input,
        inputSha256: sha256Hex(canonicalJson(input)),
      }),
    });
    fill.planFillApprove.mockResolvedValue(planAtConfirm);
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => ({
      data:
        fn === "add_timesheet_correction"
          ? { line_id: args.p_line_id, worked_minutes: args.p_minutes, ot_minutes: 0 }
          : { line_id: args.p_line_id },
      error: null,
    }));
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in"]) chain[m] = () => chain;
    chain.maybeSingle = async () => ({ data: null, error: null });
    const supabase = { rpc, from: () => chain };
    const run = vi.fn(async (spec: unknown, stored: unknown) => {
      const s = spec as typeof fillApproveSpec;
      return runMutation(
        { supabase: supabase as never, userId: USER, organisationId: ORG, role: "ops_manager" },
        s,
        stored,
      );
    });
    const out = await confirmCard(
      { userId: USER, organisationId: ORG, role: "ops_manager" },
      `${CARD}.${"s".repeat(43)}`,
      { store, run },
    );
    return { out, rpc, calls };
  }

  it("Confirm writes every correction, then every approval, through the screens' own specs", async () => {
    const filled = noClockOut();
    const clean = day();
    const plan = planOf([filled, clean]);
    const { out, rpc } = await confirmWith(plan, fillPlanPin(plan));
    expect(out).toMatchObject({
      ok: true,
      message: expect.stringContaining("1 day filled and 2 days approved"),
    });
    expect(rpc.mock.calls.map(([fn, args]) => [fn, args.p_line_id])).toEqual([
      ["add_timesheet_correction", filled.id],
      ["approve_timesheet_line", filled.id],
      ["approve_timesheet_line", clean.id],
    ]);
    expect(rpc.mock.calls[0]![1]).toMatchObject({
      p_kind: "set_minutes",
      p_minutes: 720,
      p_ot_minutes: 0,
      p_reason: "Filled to rostered hours via Lira on request of Ada Obi",
    });
  });

  it("Confirm refuses and writes nothing when the days changed since the card was made", async () => {
    const d = noClockOut();
    const before = planOf([d]);
    const now = planOf([{ ...d, outPunch: { id: uuid(), geofence: "inside", source: "self" } }]);
    const { out, rpc, calls } = await confirmWith(now, fillPlanPin(before));
    expect(out).toEqual({
      ok: false,
      message: "Those timesheet days changed since the card was made. Ask Lira again.",
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(calls.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "refused" } });
  });

  it("stops at the first refusal and says what was saved", async () => {
    const a = noClockOut();
    const b = noClockOut();
    const plan = planOf([a, b]);
    let n = 0;
    const supabase = {
      rpc: vi.fn(async () => {
        n += 1;
        return n === 2
          ? { data: null, error: { code: "MLTS2", message: "This day is already decided." } }
          : { data: { worked_minutes: 720 }, error: null };
      }),
      from: () => {
        const chain: Record<string, unknown> = {};
        for (const m of ["select", "eq"]) chain[m] = () => chain;
        chain.maybeSingle = async () => ({ data: null, error: null });
        return chain;
      },
    };
    await expect(
      writeFillApprove(
        {
          supabase: supabase as unknown as MutationContext["supabase"],
          userId: USER,
          organisationId: ORG,
          role: "hr",
        },
        plan,
      ),
    ).rejects.toThrow(
      "Stopped after 1 of 2 fills and 0 of 2 approvals: This day is already decided. The days done are saved; open Timesheets for the rest.",
    );
    expect(supabase.rpc).toHaveBeenCalledTimes(2);
  });
});

describe("the card config", () => {
  it("shows every field the model may set and pins its plan", () => {
    const config = LIRA_CARDS[CAP]!;
    expect(Object.keys(config.fields).sort()).toEqual(["client", "from", "site", "team", "to"]);
    expect(config.plan).toBeDefined();
    expect(config.spec).toBe(fillApproveSpec);
  });
});
