/**
 * Lira's timesheet fill-and-approve card (slice L2.7; owner's answers of 3 Dec 2026, docs/LIRA.md
 * "Timesheet fill-and-approve"):
 * - which pending days are filled (a missing punch, or short of the rostered shift), which are
 *   approved as clean (decision 44, strict), and which stay for a person, with why;
 * - a no-show is never filled, overtime is never added, a person's own day and a day in a posted
 *   pay period are never touched, crew days are never clean;
 * - the card shows every day with before and after hours, the hours billed per client and the
 *   totals; the model gets counts only; more than 30 rows refuses with "narrow it";
 * - Confirm does one day at a time, each in one database call (lira_fill_approve_day: fill and
 *   approve, or nothing), sends each day what the card showed of it, stops at the first refusal,
 *   tells a worker only once their day is filled and approved, and refuses when the days changed
 *   since the card was made (review of PR #129, 3 Dec 2026).
 * The database side (posted days, a day changed since the card, roles, another company's day,
 * the screens' functions refusing) is in tests/rls/lira-roster-timesheets.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const fill = vi.hoisted(() => ({ planFillApprove: vi.fn() }));
const notify = vi.hoisted(() => ({ notifyWorker: vi.fn(async () => ({})) }));
vi.mock("@/server/workforce/notify", () => ({ notifyWorker: notify.notifyWorker }));
vi.mock("@/server/workforce/timesheet-fill", async (original) => ({
  ...(await original<typeof import("@/server/workforce/timesheet-fill")>()),
  planFillApprove: fill.planFillApprove,
}));

import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import {
  classifyFillDay,
  fillPinText,
  leftText,
  pinnedDayOf,
  selectFillDays,
  type FillDay,
} from "@/lib/timesheets/fill";
import { TIMESHEET_EXCEPTIONS } from "@/lib/timesheets/minutes";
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
import { TIMESHEET_CORRECTORS } from "@/server/workforce/timesheets";
import {
  FILL_APPROVERS,
  adjustDaySchema,
  adjustPlanPin,
  adjustPreviewOf,
  adjustReason,
  planAdjustDay,
  writeAdjustDay,
  type AdjustPlan,
  fillApproveSchema,
  fillApproveSpec,
  fillPlanPin,
  fillPreviewOf,
  fillDaySpec,
  fillReasons,
  writeFillApprove,
  type FillPlan,
} from "@/server/workforce/timesheet-fill";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-0000000000cc";
const CAP = "timesheets.fill_and_approve";
const COASTLINE = "00000000-0000-4000-8000-0000000000c1";
const GREENFIELD = "00000000-0000-4000-8000-0000000000c2";
const SHIFT_A = "00000000-0000-4000-8000-0000000000c3";
const POST_A = "00000000-0000-4000-8000-0000000000c4";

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
    shiftAssignmentId: SHIFT_A,
    postId: POST_A,
    siteId: null,
    siteName: "Apapa Warehouse 3",
    office: false,
    clientId: COASTLINE,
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
  it("leaves a day with half-day leave for a person", () => {
    expect(classifyFillDay({ ...noClockOut(), halfLeave: true })).toEqual({
      kind: "left",
      reason: "half_leave",
    });
  });

  it("fills a clock-in with no clock-out to the rostered minutes", () => {
    expect(classifyFillDay(noClockOut())).toEqual({ kind: "fill", afterMinutes: 720 });
  });

  it("never fills or approves a clock-out with no clock-in: a no-show (owner, 3 Dec 2026)", () => {
    const outOnly = day({
      workedMinutes: 0,
      exceptions: ["no_show", "out_without_in"],
      inPunch: null,
    });
    expect(classifyFillDay(outOnly)).toEqual({ kind: "left", reason: "no_show" });
    // Whatever its flags say, no clock-in is never filled or approved.
    for (const exceptions of [[], ["out_without_in"], ["no_show"], ["early_out"]]) {
      expect(classifyFillDay(day({ inPunch: null, exceptions })), exceptions.join()).toEqual({
        kind: "left",
        reason: "no_show",
      });
    }
    const s = selectFillDays([outOnly]);
    expect(s.fills).toEqual([]);
    expect(s.cleans).toEqual([]);
    expect(s.approved.days).toBe(0);
    expect(leftText(s.left)).toBe("no clock-in (no-show) 1");
  });

  it("still fills a clock-in with no clock-out", () => {
    expect(classifyFillDay(noClockOut())).toEqual({ kind: "fill", afterMinutes: 720 });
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
      day({
        workedMinutes: 600,
        exceptions: ["early_out"],
        clientId: GREENFIELD,
        clientName: "Greenfield Foods",
      }),
      noClockOut({
        clientId: GREENFIELD,
        clientName: "Greenfield Foods",
        contractType: "fixed_monthly",
      }),
    ]);
    expect(s.billing).toEqual([
      {
        clientId: COASTLINE,
        clientName: "Coastline Logistics",
        billedDays: 2,
        billedMinutes: 1440,
        addedMinutes: 1440,
        byUnit: { shift: 1, hour: 1 },
        notBilledDays: 0,
      },
      {
        clientId: GREENFIELD,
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

  it("pins what decides billing: contract type, the post's unit, client and site (review 4)", () => {
    const d = noClockOut({ siteId: "00000000-0000-4000-8000-0000000000d1" });
    const a = fillPinText(selectFillDays([d]));
    for (const change of [
      { contractType: "fixed_monthly" },
      { postUnit: "hour" },
      { clientId: GREENFIELD },
      { siteId: "00000000-0000-4000-8000-0000000000d2" },
      { shiftAssignmentId: "00000000-0000-4000-8000-0000000000d3" },
      { postId: "00000000-0000-4000-8000-0000000000d4" },
    ] satisfies Partial<FillDay>[]) {
      expect(fillPinText(selectFillDays([{ ...d, ...change }])), JSON.stringify(change)).not.toBe(
        a,
      );
    }
    const row = JSON.parse(a)[0];
    expect(row).toMatchObject({
      contractType: "manned_post",
      postUnit: "shift",
      clientId: COASTLINE,
      siteId: "00000000-0000-4000-8000-0000000000d1",
    });
  });

  it("keeps two clients with the same name as two billing rows, by id (review 5)", () => {
    const s = selectFillDays([
      noClockOut({ clientId: COASTLINE, clientName: "Apapa Foods" }),
      noClockOut({ clientId: GREENFIELD, clientName: "Apapa Foods" }),
      noClockOut({ clientId: GREENFIELD, clientName: "Apapa Foods" }),
    ]);
    expect(s.billing.map((b) => [b.clientId, b.clientName, b.billedDays])).toEqual([
      [COASTLINE, "Apapa Foods", 1],
      [GREENFIELD, "Apapa Foods", 2],
    ]);
    const rows = fillPreviewOf(planOf(s.fills.map((f) => f.day))).changes.filter((c) =>
      c.label.startsWith("Filled hours billed"),
    );
    expect(rows.map((r) => r.label)).toEqual([
      "Filled hours billed: Apapa Foods",
      "Filled hours billed: Apapa Foods",
    ]);
    // A day with no client is its own row.
    expect(
      selectFillDays([noClockOut({ clientId: null, clientName: null })]).billing[0],
    ).toMatchObject({ clientId: null, clientName: "No client" });
  });
});

describe("the clean-day check order (review 6, fill.ts classifyFillDay)", () => {
  // The only flags a filled day may carry. Adding one here is a decision, not a refactor.
  const FILLABLE = ["late", "early_out", "no_clock_out"];
  const others = [
    ...TIMESHEET_EXCEPTIONS.filter((e) => !FILLABLE.includes(e)),
    "a_flag_added_later",
  ];

  it("never makes a day with any other flag clean or filled", () => {
    const shapes: [string, (over: Partial<FillDay>) => FillDay][] = [
      ["complete", (over) => day(over)],
      ["short", (over) => day({ workedMinutes: 600, ...over })],
      ["no clock-out", (over) => noClockOut(over)],
      ["no clock-in", (over) => day({ workedMinutes: 0, inPunch: null, ...over })],
    ];
    for (const flag of others) {
      for (const [shape, make] of shapes) {
        for (const extra of [[], ["late"], ["no_clock_out"], ["early_out", "out_without_in"]]) {
          const d = make({ exceptions: [...extra, flag] });
          const outcome = classifyFillDay(d);
          expect(outcome.kind, `${flag} on a ${shape} day with ${extra.join(",")}`).toBe("left");
        }
      }
    }
  });

  it("fills only days whose every flag is a fillable one", () => {
    for (const flag of FILLABLE) {
      expect(classifyFillDay(day({ workedMinutes: 600, exceptions: [flag] })).kind, flag).toBe(
        "fill",
      );
    }
  });

  it("approves as clean only a day with no flag at all", () => {
    for (const flag of [...FILLABLE, ...others]) {
      expect(classifyFillDay(day({ exceptions: [flag] })).kind, flag).not.toBe("clean");
    }
    expect(classifyFillDay(day()).kind).toBe("clean");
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

describe("office days (slice HO.2): filled and approved like any day, never billed", () => {
  const officeDay = (over: Partial<FillDay> = {}) =>
    noClockOut({
      office: true,
      siteName: "Head office",
      clientId: null,
      clientName: null,
      contractType: null,
      ...over,
    });

  it("fills an office day but never makes it a billing row", () => {
    const s = selectFillDays([officeDay(), officeDay(), noClockOut()]);
    expect(s.filled.days).toBe(3);
    expect(s.officeFilled).toBe(2);
    expect(s.billing).toEqual([
      {
        clientId: COASTLINE,
        clientName: "Coastline Logistics",
        billedDays: 1,
        billedMinutes: 720,
        addedMinutes: 720,
        byUnit: { shift: 1 },
        notBilledDays: 0,
      },
    ]);
  });

  it("says only how many office days were filled, never billed", () => {
    const preview = fillPreviewOf(planOf([officeDay({ workerName: "Ngozi Eze" })]));
    const rows = preview.changes.map((c) => [c.label, c.before ?? "", c.after].join(" | "));
    expect(rows).toContain("Office days filled |  | 1, never billed");
    expect(rows.some((r) => r.startsWith("Filled hours billed"))).toBe(false);
  });

  it("pins whether a day is at an office", () => {
    const one = noClockOut();
    expect(fillPlanPin(planOf([one]))).not.toBe(fillPlanPin(planOf([{ ...one, office: true }])));
  });
});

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
      "Reason on each correction |  | Filled to rota hours via Lira on request of Ada Obi",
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
      "Fills 1 day to their rota hours (12 h added, no overtime), then approves 2 days (1 filled, 1 clean), 20 Nov 2026 to 21 Nov 2026. 1 day left for a person on the Timesheets screen: your own days 1.",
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
    expect(preview.summary).toContain("1 day need a person: no clock-in (no-show) 1.");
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
      "Filled to rota hours via Lira on request of Ada Obi",
    );
    expect(fillReasons("").reason).toBe("Filled to rota hours via Lira on request of the manager");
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
    expect(findCapability(CAP)!.roles).toEqual(["owner", "super_admin", "hr", "ops_manager"]);
    expect(FILL_APPROVERS).toEqual(["owner", "super_admin", "hr", "ops_manager"]);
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
    const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => ({
      data: dayResult(args),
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

  it("Confirm does one day at a time, each fill and approval in one database call", async () => {
    const filled = noClockOut();
    const clean = day();
    const plan = planOf([filled, clean]);
    const { out, rpc } = await confirmWith(plan, fillPlanPin(plan));
    expect(out).toMatchObject({
      ok: true,
      message: expect.stringContaining("1 day filled and 2 days approved"),
    });
    expect(rpc.mock.calls.map(([fn, args]) => [fn, args.p_line_id, args.p_kind])).toEqual([
      ["lira_fill_approve_day", filled.id, "fill"],
      ["lira_fill_approve_day", clean.id, "clean"],
    ]);
    expect(rpc.mock.calls[0]![1]).toEqual({
      p_organisation_id: ORG,
      p_line_id: filled.id,
      p_kind: "fill",
      p_minutes: 720,
      p_pinned: {
        status: "pending",
        scheduled_minutes: 720,
        worked_minutes: 0,
        ot_minutes: 0,
        needs_review: false,
        exceptions: ["no_clock_out"],
        in_punch_id: filled.inPunch!.id,
        out_punch_id: null,
        shift_assignment_id: SHIFT_A,
        post_id: POST_A,
      },
      p_reason: "Filled to rota hours via Lira on request of Ada Obi",
      p_approve_reason: "Approved via Lira on request of Ada Obi",
    });
    // A clean day is approved as it is: its own minutes.
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_kind: "clean", p_minutes: 720 });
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
});

/** What lira_fill_approve_day answers for a day that was saved. */
function dayResult(args: Record<string, unknown>) {
  return {
    line_id: args.p_line_id,
    worker_id: `worker-of-${String(args.p_line_id)}`,
    work_date: "2026-11-20",
    kind: args.p_kind,
    filled: args.p_kind === "fill",
    worked_minutes: args.p_minutes,
    ot_minutes: 0,
  };
}

/** A client whose nth call (1-based) to lira_fill_approve_day is refused with `error`. */
function refusingDb(refuseAt: number, error: { code: string; message: string }) {
  let n = 0;
  const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => {
    n += 1;
    return n === refuseAt ? { data: null, error } : { data: dayResult(args), error: null };
  });
  return {
    rpc,
    ctx: {
      supabase: { rpc } as unknown as MutationContext["supabase"],
      userId: USER,
      organisationId: ORG,
      role: "hr" as const,
    },
  };
}

describe("writing the days (review 1 to 3)", () => {
  beforeEach(() => notify.notifyWorker.mockClear());

  it("stops at the first refused day, says how many were done, and leaves the rest untouched", async () => {
    const a = noClockOut({ workDate: "2026-11-20" });
    const b = noClockOut({ workDate: "2026-11-21" });
    const c = day({ workDate: "2026-11-22" });
    const { rpc, ctx } = refusingDb(2, {
      code: "MLTF1",
      message: "This day changed since the card was made. Ask Lira again.",
    });
    await expect(writeFillApprove(ctx, planOf([a, b, c]))).rejects.toThrow(
      "Stopped after 1 of 3 days (1 filled, 0 clean): This day changed since the card was made. Ask Lira again. The days done are saved; the rest are untouched. Open Timesheets for them.",
    );
    expect(rpc.mock.calls.map(([, args]) => args.p_line_id)).toEqual([a.id, b.id]);
  });

  it("tells a worker their hours were corrected only once their day is filled and approved", async () => {
    const a = noClockOut({ workDate: "2026-11-20" });
    const b = noClockOut({ workDate: "2026-11-21" });
    const c = day({ workDate: "2026-11-22" });
    const { ctx } = refusingDb(2, {
      code: "MLTA3",
      message: "This shift hasn't finished yet. Approve it once it ends.",
    });
    await expect(writeFillApprove(ctx, planOf([a, b, c]))).rejects.toThrow("Stopped after 1 of 3");
    // a: filled and approved, told. b: refused, nothing saved, not told. c: never reached.
    expect(notify.notifyWorker).toHaveBeenCalledTimes(1);
    expect(notify.notifyWorker).toHaveBeenCalledWith(
      ORG,
      `worker-of-${a.id}`,
      expect.objectContaining({
        kind: "timesheet_adjusted",
        body: expect.stringContaining("Now 12 h worked. Reason: Filled to rota hours via Lira"),
      }),
    );
  });

  it("doesn't tell the worker of a clean day (nothing was corrected)", async () => {
    const { ctx } = refusingDb(0, { code: "", message: "" });
    await expect(writeFillApprove(ctx, planOf([day()]))).resolves.toEqual({
      filled: 0,
      approved: 1,
    });
    expect(notify.notifyWorker).not.toHaveBeenCalled();
  });

  it("stops on a day in a posted pay period, refused by the database at write time", async () => {
    const { rpc, ctx } = refusingDb(1, {
      code: "MLTF2",
      message: "This day is in a posted pay period. It can't be filled or approved.",
    });
    await expect(writeFillApprove(ctx, planOf([noClockOut(), day()]))).rejects.toThrow(
      "Stopped after 0 of 2 days (0 filled, 0 clean): This day is in a posted pay period. It can't be filled or approved.",
    );
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(notify.notifyWorker).not.toHaveBeenCalled();
  });

  it("sends each day exactly what the card showed of it, flags sorted", () => {
    const d = day({
      workedMinutes: 600,
      exceptions: ["late", "early_out"],
      needsReview: false,
    });
    expect(pinnedDayOf(d)).toEqual({
      status: "pending",
      scheduled_minutes: 720,
      worked_minutes: 600,
      ot_minutes: 0,
      needs_review: false,
      exceptions: ["early_out", "late"],
      in_punch_id: d.inPunch!.id,
      out_punch_id: d.outPunch!.id,
      shift_assignment_id: SHIFT_A,
      post_id: POST_A,
    });
  });

  it("is a change for owner, hr and ops_manager only, through mutate's checks", async () => {
    const d = noClockOut();
    const input = {
      lineId: d.id,
      kind: "fill",
      minutes: 720,
      pinned: pinnedDayOf(d),
      reason: "Filled to rota hours via Lira on request of Ada Obi",
      approveReason: "Approved via Lira on request of Ada Obi",
    };
    for (const role of ["admin", "finance", "line_manager"] as const) {
      const { rpc, ctx } = refusingDb(0, { code: "", message: "" });
      await expect(runMutation({ ...ctx, role }, fillDaySpec, input), role).rejects.toThrow(
        "Your role can't make this change.",
      );
      expect(rpc).not.toHaveBeenCalled();
    }
    const { ctx } = refusingDb(0, { code: "", message: "" });
    await expect(
      runMutation(ctx, fillDaySpec, { ...input, pinned: { ...input.pinned, in_punch_id: "x" } }),
    ).rejects.toThrow("Check the highlighted fields.");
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

// ---------------------------------------------------------------------------
// The adjust-day card (owner's decision of 3 Dec 2026)
// ---------------------------------------------------------------------------

const ADJ = "timesheets.adjust_day";
const MUSA = "00000000-0000-4000-8000-0000000000e1";
const LINE = "00000000-0000-4000-8000-0000000000e2";
const OUT_PUNCH = "00000000-0000-4000-8000-0000000000e3";
const SITE = "00000000-0000-4000-8000-0000000000e4";

interface FakeDb {
  workers?: Record<string, unknown>[];
  memberships?: Record<string, unknown>[];
  review?: Record<string, unknown>[];
  posted?: string[];
  reviewError?: { code: string; message: string };
  dayRpc?: (args: Record<string, unknown>) => { data: unknown; error: unknown };
}

/** A no-show on 20 Nov 2026: a clock-out at the site and no clock-in, rostered 12 h. */
function noShowRow(over: Record<string, unknown> = {}) {
  return {
    line_id: LINE,
    worker_id: MUSA,
    worker_name: "Musa Bello",
    staff_id: "EMP-1",
    work_date: "2026-11-20",
    status: "pending",
    shift_assignment_id: "00000000-0000-4000-8000-0000000000e5",
    site_id: SITE,
    site_name: "Apapa Warehouse 1",
    post_unit: "shift",
    contract_type: "manned_post",
    scheduled_minutes: 720,
    worked_minutes: 0,
    ot_minutes: 0,
    exceptions: ["no_show", "out_without_in"],
    needs_review: false,
    running: false,
    can_decide: true,
    in_punch_id: null,
    out_punch_id: OUT_PUNCH,
    out_geofence: "inside",
    out_source: "self",
    ...over,
  };
}

function fakeDb(db: FakeDb = {}) {
  const tables: Record<string, Record<string, unknown>[]> = {
    organisations: [{ timezone: "Africa/Lagos", pay_cycle_start_day: 20 }],
    workers: db.workers ?? [
      { id: MUSA, first_name: "Musa", last_name: "Bello", staff_id: "EMP-1" },
      {
        id: "00000000-0000-4000-8000-0000000000e9",
        first_name: "Bisi",
        last_name: "Ade",
        staff_id: "EMP-7",
      },
    ],
    memberships: db.memberships ?? [{ worker_id: null }],
    profiles: [{ full_name: "Ada Obi" }],
    sites: [{ id: SITE, client_id: GREENFIELD }],
    clients: [{ id: GREENFIELD, name: "Greenfield Foods" }],
    timesheet_lines: [{ id: LINE, post_id: "00000000-0000-4000-8000-0000000000e6" }],
  };
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "refresh_timesheet_lines") return { data: {}, error: null };
    if (fn === "timesheet_review_days") {
      return db.reviewError
        ? { data: null, error: db.reviewError }
        : { data: db.review ?? [noShowRow()], error: null };
    }
    if (fn === "lira_timesheet_posted_days") return { data: db.posted ?? [], error: null };
    if (fn === "half_leave_days") return { data: [], error: null };
    if (fn === "lira_fill_approve_day") {
      return (
        db.dayRpc?.(args) ?? {
          data: {
            line_id: args.p_line_id,
            worker_id: MUSA,
            work_date: "2026-11-20",
            kind: args.p_kind,
            filled: true,
            approved: args.p_kind === "adjust_approve",
            worked_minutes: args.p_minutes,
            ot_minutes: 0,
          },
          error: null,
        }
      );
    }
    return { data: null, error: { code: "XX000", message: `unexpected ${fn}` } };
  });
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "limit", "order", "range"]) chain[m] = () => chain;
    // The next page of a read by id: these few rows are all on the first.
    chain.gt = () => ((rows = []), chain);
    chain.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
    chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null });
    return chain;
  };
  return { supabase: { rpc, from } as unknown as MutationContext["supabase"], rpc };
}

const adjustInput = (over: Record<string, unknown> = {}) => ({
  worker: "Musa Bello",
  date: "2026-11-20",
  reason: "Was on post, phone battery was flat",
  ...over,
});

const readCtx = (supabase: MutationContext["supabase"]) => ({
  supabase,
  organisationId: ORG,
  userId: USER,
});

async function planned(db: FakeDb = {}, over: Record<string, unknown> = {}) {
  const { supabase } = fakeDb(db);
  return planAdjustDay(readCtx(supabase), adjustDaySchema.parse(adjustInput(over)));
}

describe("the adjust-day card: input and who (owner, 3 Dec 2026)", () => {
  it("takes the worker's name or staff ID, a date and the person's reason; approve is off unless asked", () => {
    expect(adjustDaySchema.parse(adjustInput())).toEqual({
      worker: "Musa Bello",
      date: "2026-11-20",
      reason: "Was on post, phone battery was flat",
      approve: false,
    });
    expect(adjustDaySchema.parse(adjustInput({ approve: "true" })).approve).toBe(true);
    expect(adjustDaySchema.parse(adjustInput({ approve: "on" })).approve).toBe(true);
    expect(adjustDaySchema.parse(adjustInput({ approve: "" })).approve).toBe(false);
    expect(adjustDaySchema.safeParse(adjustInput({ reason: "" })).success).toBe(false);
    expect(adjustDaySchema.safeParse(adjustInput({ reason: "see www.example.com" })).success).toBe(
      false,
    );
    expect(adjustDaySchema.safeParse(adjustInput({ date: "20/11/2026" })).success).toBe(false);
    expect(adjustReason("Was on post,  phone flat")).toBe("Was on post, phone flat (via Lira)");
  });

  it("is for whoever may correct a day on the screen, line managers included", () => {
    expect(findCapability(ADJ)!.roles).toEqual([...TIMESHEET_CORRECTORS]);
    expect(findCapability(ADJ)!.agent).toBe(true);
    const { store } = fakeStore();
    for (const role of TIMESHEET_CORRECTORS) {
      expect(Object.keys(createProposeTools(ctx(role), store).tools), role).toContain(
        "propose__timesheets__adjust_day",
      );
    }
  });

  it("refuses ids or any other key on the card", async () => {
    const { store } = fakeStore();
    const out = await proposeCard(
      ctx("line_manager"),
      findCapability(ADJ)!,
      { ...adjustInput(), lineId: LINE },
      store,
    );
    expect(out).toMatchObject({ ok: false });
  });
});

describe("the adjust-day card: the plan", () => {
  it("finds the named day, a no-show, and plans it to the rostered minutes", async () => {
    const plan = await planned();
    expect(plan.day).toMatchObject({
      id: LINE,
      workerId: MUSA,
      inPunch: null,
      scheduledMinutes: 720,
      clientId: GREENFIELD,
      siteId: SITE,
      shiftAssignmentId: "00000000-0000-4000-8000-0000000000e5",
      postId: "00000000-0000-4000-8000-0000000000e6",
    });
    expect(plan.reason).toBe("Was on post, phone battery was flat (via Lira)");
    expect(plan.approve).toBe(false);
    // By staff ID too.
    expect((await planned({}, { worker: "emp-1" })).day.id).toBe(LINE);
  });

  it("never the person's own day", async () => {
    await expect(planned({ memberships: [{ worker_id: MUSA }] })).rejects.toThrow(
      "You can't adjust your own timesheet.",
    );
  });

  it("never a day in a posted pay period", async () => {
    await expect(planned({ posted: ["2026-11-20"] })).rejects.toThrow("posted pay period");
  });

  it("refuses a day already decided, running, without a shift, or with overtime", async () => {
    await expect(planned({ review: [noShowRow({ status: "approved" })] })).rejects.toThrow(
      "already decided",
    );
    await expect(planned({ review: [noShowRow({ running: true })] })).rejects.toThrow(
      "hasn't finished",
    );
    await expect(
      planned({ review: [noShowRow({ shift_assignment_id: null, scheduled_minutes: 0 })] }),
    ).rejects.toThrow("no shift on the rota");
    await expect(planned({ review: [noShowRow({ ot_minutes: 30 })] })).rejects.toThrow(
      "has overtime",
    );
  });

  it("approves too only for someone who may decide the day", async () => {
    await expect(
      planned({ review: [noShowRow({ can_decide: false })] }, { approve: true }),
    ).rejects.toThrow("You can't approve");
    expect((await planned({}, { approve: true })).approve).toBe(true);
  });

  it("refuses an unknown or ambiguous name, and a day that isn't there", async () => {
    await expect(planned({}, { worker: "Tunde Bakare" })).rejects.toThrow(
      'No employee is called "Tunde Bakare".',
    );
    await expect(
      planned({
        workers: [
          { id: MUSA, first_name: "Musa", last_name: "Bello", staff_id: "EMP-1" },
          { id: uuid(), first_name: "Musa", last_name: "Bello", staff_id: "EMP-2" },
        ],
      }),
    ).rejects.toThrow("Say their staff ID.");
    await expect(planned({ review: [] })).rejects.toThrow("There is no timesheet day");
  });
});

function adjustPlanOf(over: Partial<AdjustPlan> = {}): AdjustPlan {
  return {
    day: day({
      id: LINE,
      workerId: MUSA,
      workedMinutes: 0,
      exceptions: ["no_show", "out_without_in"],
      inPunch: null,
      outPunch: { id: OUT_PUNCH, geofence: "inside", source: "self" },
      siteId: SITE,
    }),
    approve: false,
    reason: "Was on post, phone battery was flat (via Lira)",
    approveReason: "Approved via Lira on request of Ada Obi",
    ...over,
  };
}

describe("the adjust-day card: what the person sees and the pin", () => {
  it("shows the day before and after, the reason, and whether it is approved too", () => {
    const rows = (p: AdjustPlan) =>
      adjustPreviewOf(p).changes.map((c) => [c.label, c.before ?? "", c.after].join(" | "));
    expect(rows(adjustPlanOf())).toEqual([
      "Musa Bello (EMP-101), 20 Nov 2026, Apapa Warehouse 3 | 0 min, no clock-in, pending | 12 h, adjusted, pending",
      "Reason on the correction |  | Was on post, phone battery was flat (via Lira)",
      "Also approves the day |  | No: approve it on the Timesheets screen",
      "Worker told |  | The usual hours-corrected message, as from the screen",
    ]);
    expect(rows(adjustPlanOf({ approve: true }))).toContain(
      "Also approves the day |  | Yes, as you asked",
    );
    expect(adjustPreviewOf(adjustPlanOf()).summary).not.toContain("Musa");
  });

  it("pins the day, its billing inputs, the reason and approve", () => {
    const a = adjustPlanPin(adjustPlanOf());
    expect(adjustPlanPin(adjustPlanOf())).toBe(a);
    const base = adjustPlanOf();
    for (const changed of [
      adjustPlanOf({ approve: true }),
      adjustPlanOf({ reason: "Other reason (via Lira)" }),
      adjustPlanOf({ day: { ...base.day, workedMinutes: 30 } }),
      adjustPlanOf({
        day: { ...base.day, inPunch: { id: uuid(), geofence: "inside", source: "self" } },
      }),
      adjustPlanOf({ day: { ...base.day, contractType: "fixed_monthly" } }),
      adjustPlanOf({ day: { ...base.day, shiftAssignmentId: uuid() } }),
      adjustPlanOf({ day: { ...base.day, postId: uuid() } }),
      adjustPlanOf({
        day: { ...base.day, clientId: COASTLINE === base.day.clientId ? GREENFIELD : COASTLINE },
      }),
    ]) {
      expect(adjustPlanPin(changed)).not.toBe(a);
    }
  });
});

describe("the adjust-day card: the write", () => {
  beforeEach(() => notify.notifyWorker.mockClear());

  const mctx = (supabase: MutationContext["supabase"], role: ManagerRole = "line_manager") => ({
    supabase,
    userId: USER,
    organisationId: ORG,
    role,
  });

  it("sets the day to its rota minutes in one database call, approving only when asked", async () => {
    const { supabase, rpc } = fakeDb();
    await expect(writeAdjustDay(mctx(supabase), adjustPlanOf())).resolves.toMatchObject({
      filled: true,
      approved: false,
    });
    expect(rpc.mock.calls[0]).toEqual([
      "lira_fill_approve_day",
      {
        p_organisation_id: ORG,
        p_line_id: LINE,
        p_kind: "adjust",
        p_minutes: 720,
        p_pinned: {
          status: "pending",
          scheduled_minutes: 720,
          worked_minutes: 0,
          ot_minutes: 0,
          needs_review: false,
          exceptions: ["no_show", "out_without_in"],
          in_punch_id: null,
          out_punch_id: OUT_PUNCH,
          shift_assignment_id: SHIFT_A,
          post_id: POST_A,
        },
        p_reason: "Was on post, phone battery was flat (via Lira)",
        p_approve_reason: "Approved via Lira on request of Ada Obi",
      },
    ]);
    await writeAdjustDay(mctx(supabase), adjustPlanOf({ approve: true }));
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_kind: "adjust_approve" });
    expect(notify.notifyWorker).toHaveBeenCalledTimes(2);
    expect(notify.notifyWorker).toHaveBeenCalledWith(
      ORG,
      MUSA,
      expect.objectContaining({ kind: "timesheet_adjusted" }),
    );
  });

  it("is refused and tells no one when the day changed since the card", async () => {
    const { supabase } = fakeDb({
      dayRpc: () => ({
        data: null,
        error: {
          code: "MLTF1",
          message: "This day changed since the card was made. Ask Lira again.",
        },
      }),
    });
    await expect(writeAdjustDay(mctx(supabase), adjustPlanOf())).rejects.toThrow(
      "This day changed since the card was made. Ask Lira again.",
    );
    expect(notify.notifyWorker).not.toHaveBeenCalled();
  });

  it("goes card to Confirm as the person, and refuses if the day moved", async () => {
    const { supabase, rpc } = fakeDb();
    const issued: Record<string, unknown>[] = [];
    const { store } = fakeStore({
      issue: async (card) => {
        issued.push((card as { input: Record<string, unknown> }).input);
        return { ok: true, id: CARD };
      },
    });
    const lm = { ...ctx("line_manager"), supabase: supabase as LiraToolContext["supabase"] };
    const out = await proposeCard(lm, findCapability(ADJ)!, adjustInput({ approve: true }), store);
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    expect(out.summary).not.toContain("Musa");
    expect(out.card.changes.map((c) => c.after)).toContain("Yes, as you asked");

    const confirm = async (db: FakeDb) => {
      const now = fakeDb(db);
      const input = issued[0]!;
      const { store: s2 } = fakeStore({
        take: async () => ({
          ok: true,
          capability: ADJ,
          input,
          inputSha256: sha256Hex(canonicalJson(input)),
        }),
      });
      const result = await confirmCard(
        { userId: USER, organisationId: ORG, role: "line_manager" },
        `${CARD}.${"s".repeat(43)}`,
        {
          store: s2,
          run: (spec, stored) =>
            runMutation(mctx(now.supabase), spec as typeof fillApproveSpec, stored),
        },
      );
      return { result, rpc: now.rpc };
    };
    const same = await confirm({});
    expect(same.result).toMatchObject({ ok: true, message: expect.stringContaining("approved") });
    expect(
      same.rpc.mock.calls.filter(([fn]) => fn === "lira_fill_approve_day").map(([, a]) => a.p_kind),
    ).toEqual(["adjust_approve"]);
    // A clock-in synced since the card: refused before anything is written.
    const moved = await confirm({
      review: [noShowRow({ in_punch_id: uuid(), in_geofence: "inside", in_source: "self" })],
    });
    expect(moved.result).toEqual({
      ok: false,
      message: "That timesheet day changed since the card was made. Ask Lira again.",
    });
    expect(moved.rpc.mock.calls.some(([fn]) => fn === "lira_fill_approve_day")).toBe(false);
    expect(rpc).not.toHaveBeenCalledWith("lira_fill_approve_day", expect.anything());
  });
});
