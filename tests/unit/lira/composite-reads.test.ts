/**
 * Lira's composite reads (docs/LIRA.md stage 2, slice L2.3): the brief, approvals waiting, the
 * cash pipeline, billing and invoice readiness, the collections call list and coverage against
 * contract. Every section is checked against the role and module rules of the read it reuses;
 * money passes through from those reads untouched; no contact details or personal numbers come out
 * (names and staff IDs may, slice L2.R).
 */
import { describe, expect, it, vi } from "vitest";

import { ageingBuckets } from "@/lib/billing/ageing";
import { callList } from "@/lib/billing/call-list";
import { invoiceReadiness } from "@/lib/billing/invoice-readiness";
import type { UnbilledInputs, UnbilledQueue } from "@/lib/billing/unbilled";
import { ALL_MODULES_ON, type BusinessType, type Modules } from "@/lib/modules";
import { buildRosterWeek } from "@/lib/roster";
import { coverageByDay, siteCoverage } from "@/lib/roster-coverage";
import type { ManagerRole } from "@/lib/roles";
import { paymentsInMonth } from "@/server/business/collections/payments-data";
import { findCapability } from "@/server/capabilities/registry";
import type { Capability, ReadContext } from "@/server/capabilities/types";
import type { MutationContext } from "@/server/identity/mutate";
import { approvalsWaiting } from "@/server/lira/reads/approvals";
import {
  BRIEF_LIST_CAP,
  BRIEF_SECTIONS,
  BRIEF_TOTAL_CAP,
  liraBrief,
} from "@/server/lira/reads/brief";
import { collectionsCallList } from "@/server/lira/reads/call-list";
import { cashPipeline } from "@/server/lira/reads/cash";
import { withViewer } from "@/server/lira/reads/context";
import { coverageVsContract } from "@/server/lira/reads/coverage";
import { countPendingRequests, namePendingRequests } from "@/server/lira/reads/data";
import { COMPOSITE_READS } from "@/server/lira/reads/names";
import { billingReadiness, invoicesReadiness } from "@/server/lira/reads/readiness";
import { LIRA_LINKS } from "@/server/lira/links";
import { cleanResult, MAX_RESULT_CHARS } from "@/server/lira/clean";
import {
  MAX_NAME_CHARS,
  MAX_STAFF_ID_CHARS,
  SUMMARY_LIST_CAP,
  type NamedList,
  type PersonRef,
} from "@/lib/payroll/checks";
import {
  createLiraToolbox,
  linksIn,
  liraCapabilities,
  runLiraRead,
  toolNameFor,
  type LiraToolContext,
} from "@/server/lira/tools";

// The first test loads the whole capability registry.
vi.setConfig({ testTimeout: 60_000 });

const supabase = { marker: "the user's own client" } as unknown as MutationContext["supabase"];
const USER = "00000000-0000-4000-8000-000000000001";
const ORG = "00000000-0000-4000-8000-0000000000aa";
const ALL_OFF: Modules = { shifts: false, people: false, payroll: false };

function readCtx(
  role: ManagerRole,
  modules: Modules = ALL_MODULES_ON,
  businessType: BusinessType = "workforce",
): ReadContext {
  return { supabase, organisationId: ORG, viewer: { userId: USER, role, modules, businessType } };
}

/**
 * The registry, with each read answering from `results` (an Error throws) and every call
 * recorded. Roles, inputs and module rules stay the registry's own.
 */
function fakeRegistry(results: Record<string, unknown>) {
  const calls: { name: string; input: unknown }[] = [];
  const toldWho: string[] = [];
  const lookup = (name: string): Capability | undefined => {
    const c = findCapability(name);
    if (!c || c.kind !== "read") return c;
    return {
      ...c,
      read: async (ctx: ReadContext, input: unknown) => {
        calls.push({ name, input });
        if (ctx.viewer !== undefined) toldWho.push(name);
        const r = results[name];
        if (r instanceof Error) throw r;
        if (r === undefined) throw new Error(`no fixture for ${name}`);
        return r;
      },
    };
  };
  return { lookup, calls, toldWho, called: () => calls.map((c) => c.name) };
}

const NO_FLAGS = {
  outside: 0,
  near: 0,
  no_location: 0,
  no_shift: 0,
  late: 0,
  early_out: 0,
  no_selfie: 0,
  clock_drift: 0,
  delayed: 0,
  late_sync: 0,
  time_unverified: 0,
  double_in: 0,
  out_without_in: 0,
  no_geofence: 0,
};

/** One result per read the brief, the cash pipeline and readiness reuse. */
const READS: Record<string, unknown> = {
  "team.board_summary": {
    reportees: 6,
    onSite: 3,
    late: 1,
    noShow: 1,
    onLeaveToday: 1,
    offToday: 0,
    minutesThisWeek: 4800,
    leaveToDecide: 2,
    timesheetDaysOpen: 4,
    openQueries: 1,
    overdueQueries: 0,
    openShifts: 3,
    people: {
      late: { people: [{ name: "Ade Bello", staffId: "MLT-0001" }], more: 0 },
      noShow: { people: [{ name: "Bisi Okoro", staffId: "MLT-0002" }], more: 0 },
      leaveToDecide: {
        people: [
          { name: "Chidi Eze", staffId: "MLT-0003" },
          { name: "Dayo Adeyemi", staffId: "MLT-0004" },
        ],
        more: 0,
      },
      timesheetDaysOpen: {
        people: [{ name: "Efe Musa", staffId: "MLT-0005", days: 4 }],
        more: 0,
      },
    },
  },
  "attendance.today_summary": {
    day: "2026-12-03",
    clockIns: 42,
    clockOuts: 10,
    workers: 42,
    byFlag: { ...NO_FLAGS, late: 3, outside: 1, no_selfie: 2 },
  },
  "roster.summary": { weekStart: "2026-11-30", required: 140, covered: 132, open: 8, sites: [] },
  "timesheets.summary": {
    periodStart: "2026-11-24",
    periodEnd: "2026-12-23",
    days: 400,
    workers: 40,
    pending: 37,
    approved: 360,
    rejected: 0,
    disputed: 3,
    flagged: 5,
    needsReview: 2,
    clean: 30,
    noClockOut: 1,
    noShow: 1,
    late: 6,
    workedMinutes: 100,
    otMinutes: 0,
    people: {
      openDays: {
        people: [{ name: "Efe Musa", staffId: "MLT-0005", pending: 2, disputed: 2 }],
        more: 7,
      },
    },
  },
  "leave.summary": {
    onLeaveToday: 2,
    waitingForLineManager: 1,
    waitingForHr: 2,
    startingIn14Days: 4,
    waitingForYou: 2,
    people: {
      onLeaveToday: { people: [{ name: "Funmi Ojo", staffId: "MLT-0006" }], more: 1 },
      waitingForYou: {
        people: [
          { name: "Chidi Eze", staffId: "MLT-0003" },
          { name: "Dayo Adeyemi", staffId: "MLT-0004" },
        ],
        more: 0,
      },
    },
  },
  "payroll.run_summary": {
    runs: 3,
    offCycleOpen: { runs: 0, workers: 0, netKobo: "0" },
    latest: {
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      payDate: "2026-11-28",
      status: "review",
      workers: 40,
      anomaliesOpen: 2,
      netKobo: "1234500000",
      grossKobo: "1500000000",
    },
  },
  "unbilled.summary": {
    upTo: "2026-11-30",
    invoicesToCreate: 4,
    subtotalKobo: "800000000",
    vatKobo: "60000000",
    totalKobo: "860000000",
    heldOutWorkUnits: 3,
    pendingDays: 12,
    pendingEstimateKobo: "90000000",
    clients: [],
  },
  "invoices.summary": {
    drafts: 2,
    draftTotalKobo: "315000000",
    postedThisMonth: 1,
    postedThisMonthKobo: "120000000",
    overdue: 3,
    overdueKobo: "275000000",
    paid: 9,
    outstandingKobo: "545000000",
    latestNumber: "INV-0042",
  },
  "ageing.summary": {
    today: "2026-12-03",
    outstandingInvoices: 5,
    outstandingKobo: "545000000",
    overdueInvoices: 3,
    overdueKobo: "275000000",
    buckets: {
      not_due: { label: "Not due", invoices: 2, totalKobo: "270000000", oldest: [] },
      d1_30: { label: "1–30 days", invoices: 2, totalKobo: "175000000", oldest: [] },
      d31_60: { label: "31–60 days", invoices: 1, totalKobo: "100000000", oldest: [] },
      d61_90: { label: "61–90 days", invoices: 0, totalKobo: "0", oldest: [] },
      over_90: { label: "Over 90 days", invoices: 0, totalKobo: "0", oldest: [] },
    },
    clientsOverdue: [],
  },
  "payments.summary": {
    openInvoices: 5,
    outstandingKobo: "545000000",
    overdueInvoices: 3,
    overdueKobo: "275000000",
    paidInvoices: 9,
    whtVariances: 0,
    paymentsConfirmed: 20,
    paymentsConfirmedAutomatically: 15,
    paymentsKobo: "2400000000",
    cameIn: {
      month: "2026-12",
      paymentsConfirmed: 2,
      paymentsConfirmedAutomatically: 1,
      paymentsKobo: "185000000",
    },
    waitingByLevel: { exact: 1, high: 2, medium: 0, low: 0 },
  },
  "billing.settings_summary": {
    vatRegistered: true,
    vatRegisteredFrom: "2025-01-01",
    vatInForce: { rateBps: 750, effectiveFrom: "2020-02-01" },
    vatScheduled: [],
    nextNumbers: {},
    remindersEnabled: true,
    accountantConfirmed: false,
    hasTin: true,
  },
  "clients.list": [
    { id: "c1", name: "Coastline Logistics", status: "active", primaryBillingEmail: "a@x.ng" },
    { id: "c2", name: "Marina Towers", status: "active", primaryBillingEmail: null },
    { id: "c3", name: "Old Client", status: "archived", primaryBillingEmail: null },
  ],
  "billing.readiness": { ready: false, itemsToFix: 2, items: [], links: [] },
};

/** Every key in a value, deep. */
function keys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => keys(v, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      keys(v, out);
    }
  }
  return out;
}

const PERSONAL_KEY =
  /(^|_)(name|first_?name|last_?name|full_?name|worker|email|phone|nin|bvn|account|account_?number|last4|rsa_?pin|address|primary_?billing_?email)$/i;

describe("registry entries (L2.3)", () => {
  it("are manager reads Lira may use, each with a screen link", () => {
    const tools = new Set(liraCapabilities().map((c) => c.name));
    for (const name of COMPOSITE_READS) {
      const c = findCapability(name);
      expect(c?.kind, name).toBe("read");
      expect(c?.agent, name).toBe(true);
      expect(c?.audience, name).toBe("manager");
      expect(tools.has(name), name).toBe(true);
      expect(LIRA_LINKS[name]?.href, name).toMatch(/^\/app(\/|$)/);
    }
  });

  it("offer coverage only with Shifts on, and the money reads to every company", () => {
    const toolbox = createLiraToolbox({
      supabase,
      userId: USER,
      organisationId: ORG,
      role: "owner",
      modules: ALL_OFF,
      businessType: "services",
    });
    const names = Object.keys(toolbox.tools);
    expect(names).not.toContain(toolNameFor("coverage.vs_contract"));
    for (const n of ["lira.brief", "billing.cash_pipeline", "collections.call_list"]) {
      expect(names, n).toContain(toolNameFor(n));
    }
  });

  it("refuse to run without knowing who asks", () => {
    expect(() => withViewer({ supabase, organisationId: ORG })).toThrow(/who is asking/);
  });
});

describe("the dispatcher and composite reads", () => {
  function toolCtx(role: ManagerRole): LiraToolContext {
    return {
      supabase,
      userId: USER,
      organisationId: ORG,
      role,
      modules: ALL_MODULES_ON,
      businessType: "workforce",
    };
  }

  it("tells only a composite read who is asking, from the session", async () => {
    const read = vi.fn(async () => ({ sections: [] }));
    await runLiraRead(toolCtx("hr"), { ...findCapability("lira.brief")!, read }, {});
    expect(read).toHaveBeenCalledWith(
      {
        supabase,
        organisationId: ORG,
        viewer: {
          userId: USER,
          role: "hr",
          // CR.5: the session's packs and areas ride with the viewer.
          access: expect.objectContaining({ kind: "hr", areas: null }),
          modules: ALL_MODULES_ON,
          businessType: "workforce",
        },
      },
      {},
    );
    const plain = vi.fn(async () => ({}));
    await runLiraRead(toolCtx("hr"), { ...findCapability("leave.summary")!, read: plain }, {});
    expect(plain).toHaveBeenCalledWith({ supabase, organisationId: ORG }, {});
  });

  it("refuses a role outside the composite read's own roles", async () => {
    const read = vi.fn(async () => ({}));
    const out = await runLiraRead(
      toolCtx("line_manager"),
      { ...findCapability("billing.cash_pipeline")!, read },
      {},
    );
    expect(out.ok).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it("adds the section links a composite read returns, only those the role may open", async () => {
    const toolbox = createLiraToolbox(toolCtx("finance"), async () => ({
      ok: true,
      data: {
        links: [
          { href: "/app/invoices", label: "Invoices" },
          // Finance may open Roster since HO.2 (their team at offices); never Live attendance.
          { href: "/app/attendance", label: "Live attendance" },
          { href: "https://evil.example", label: "Click" },
        ],
      },
    }));
    const t = toolbox.tools[toolNameFor("lira.brief")] as unknown as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await t.execute({}, { toolCallId: "x", messages: [] });
    expect(toolbox.links()).toEqual([
      { href: "/app", label: "Home" },
      { href: "/app/invoices", label: "Invoices" },
    ]);
  });

  it("keeps only internal, short links from a result", () => {
    expect(
      linksIn({
        links: [
          { href: "/app/timesheets", label: "Timesheets" },
          { href: "/app/../x", label: "x" },
          { href: "//evil.example/app", label: "x" },
          { href: "/app/leave", label: "x".repeat(61) },
          { href: "/app/leave" },
          "junk",
        ],
      }),
    ).toEqual([{ href: "/app/timesheets", label: "Timesheets" }]);
    expect(linksIn(null)).toEqual([]);
    expect(linksIn({ links: "no" })).toEqual([]);
  });
});

describe("lira.brief (decision 7)", () => {
  it("gives an owner every part, counts only, with links for what needs attention", async () => {
    const reg = fakeRegistry(READS);
    const brief = await liraBrief(readCtx("owner"), { lookup: reg.lookup, today: "2026-12-03" });
    // payroll.run_summary is owner, hr, finance; team.board_summary every manager.
    expect(brief.sections.map((s) => s.key)).toEqual([
      "team",
      "attendance",
      "roster",
      "timesheets",
      "leave",
      "payroll",
      "unbilled",
      "invoices",
      "collections",
      "settings",
    ]);
    expect(brief.needingAttention).toBe(10);
    // The reads it reuses are never told who is asking: only composite reads are.
    expect(reg.calls.length).toBeGreaterThan(0);
    expect(reg.toldWho.filter((n) => !COMPOSITE_READS.has(n))).toEqual([]);
    const collections = brief.sections.find((s) => s.key === "collections");
    expect(collections).toMatchObject({
      counts: { paymentsWaitingToMatch: 3, overdueInvoices: 3 },
    });
    expect(brief.links.map((l) => l.href)).toContain("/app/timesheets");
    // No money in the brief, and no personal numbers or contact details: names and staff IDs
    // only, behind the team, leave and timesheet counts (owner, 3 Dec 2026).
    const json = JSON.stringify(brief);
    expect(json).not.toMatch(/kobo|₦/i);
    expect(keys(brief).filter((k) => PERSONAL_KEY.test(k) && k !== "name")).toEqual([]);
    const named = brief.sections.filter((s) => "people" in s && s.people).map((s) => s.key);
    expect(named).toEqual(["team", "timesheets", "leave"]);
    expect(brief.sections.find((s) => s.key === "team")).toMatchObject({
      people: { late: { people: [{ name: "Ade Bello", staffId: "MLT-0001" }], more: 0 } },
    });
    expect(brief.sections.find((s) => s.key === "timesheets")).toMatchObject({
      people: { openDays: { more: 7 } },
    });
  });

  it("shows a line manager only the parts their role can read", async () => {
    const reg = fakeRegistry(READS);
    const brief = await liraBrief(readCtx("line_manager"), { lookup: reg.lookup });
    // Slice HO.2: a line manager reads the roster of their team's offices.
    expect(brief.sections.map((s) => s.key)).toEqual([
      "team",
      "attendance",
      "roster",
      "timesheets",
      "leave",
    ]);
    // Reads the role can't run are never called.
    for (const hidden of [
      "payroll.run_summary",
      "unbilled.summary",
      "invoices.summary",
      "payments.summary",
      "billing.readiness",
    ]) {
      expect(reg.called(), hidden).not.toContain(hidden);
    }
    for (const link of brief.links) {
      expect([
        "/app/team",
        "/app/attendance",
        "/app/roster",
        "/app/timesheets",
        "/app/leave",
      ]).toContain(link.href);
    }
  });

  it("leaves out parts that are switched off", async () => {
    const reg = fakeRegistry(READS);
    const brief = await liraBrief(readCtx("owner", ALL_OFF, "services"), { lookup: reg.lookup });
    expect(brief.sections.map((s) => s.key)).toEqual([
      "unbilled",
      "invoices",
      "collections",
      "settings",
    ]);
    expect(reg.called()).not.toContain("team.board_summary");
    expect(reg.called()).not.toContain("payroll.run_summary");
  });

  it("says a part couldn't be read without its details, and skips an empty team", async () => {
    const reg = fakeRegistry({
      ...READS,
      "invoices.summary": new Error("relation invoices: Ngozi 0123456789"),
      "team.board_summary": { ...(READS["team.board_summary"] as object), reportees: 0 },
    });
    const brief = await liraBrief(readCtx("owner"), { lookup: reg.lookup });
    expect(brief.sections.find((s) => s.key === "invoices")).toEqual({
      key: "invoices",
      label: "Invoices",
      unavailable: true,
    });
    expect(brief.sections.some((s) => s.key === "team")).toBe(false);
    expect(JSON.stringify(brief)).not.toContain("Ngozi");
  });

  it("caps names at 5 a list and 30 in all, counting everyone left out", async () => {
    const many = (prefix: string, n: number, more = 0): NamedList => ({
      people: Array.from({ length: n }, (_, i) => ({
        name: `${prefix} ${i}`,
        staffId: `S-${i}`,
      })),
      more,
    });
    const team = READS["team.board_summary"] as Record<string, unknown>;
    const reg = fakeRegistry({
      ...READS,
      "team.board_summary": {
        ...team,
        people: {
          late: many("Late", 10, 4),
          noShow: many("Absent", 10),
          leaveToDecide: many("Leave", 10),
          timesheetDaysOpen: many("Days", 10),
        },
      },
      "timesheets.summary": {
        ...(READS["timesheets.summary"] as object),
        people: { openDays: many("Open", 10, 30) },
      },
      "leave.summary": {
        ...(READS["leave.summary"] as object),
        people: { onLeaveToday: many("Away", 10), waitingForYou: many("Wait", 10, 2) },
      },
    });
    const brief = await liraBrief(readCtx("owner"), { lookup: reg.lookup });
    const lists = brief.sections.flatMap((s) =>
      "people" in s && s.people ? Object.entries(s.people) : [],
    );
    expect(lists).toHaveLength(7);
    let total = 0;
    for (const [, list] of lists) {
      expect(list.people.length).toBeLessThanOrEqual(BRIEF_LIST_CAP);
      total += list.people.length;
    }
    expect(total).toBe(BRIEF_TOTAL_CAP);
    const byKey = Object.fromEntries(lists);
    expect(byKey.late).toMatchObject({ more: 4 + 5 });
    expect(byKey.late!.people).toHaveLength(5);
    expect(byKey.openDays).toMatchObject({ more: 30 + 5 });
    // The budget is spent by then: the last list names nobody and counts all of them.
    expect(byKey.waitingForYou).toEqual({ people: [], more: 12 });
  });

  it("worst case: every list full of the longest names still fits Lira's result size", async () => {
    const long = (i: number): PersonRef => ({
      name: `${"Oluwaseun".repeat(9)}${i}`.slice(0, MAX_NAME_CHARS),
      staffId: `STAFF-${String(i).padStart(40, "0")}`.slice(0, MAX_STAFF_ID_CHARS),
    });
    const full = <T extends object>(extra: T): NamedList<PersonRef & T> => ({
      people: Array.from({ length: SUMMARY_LIST_CAP }, (_, i) => ({ ...long(i), ...extra })),
      more: 9999,
    });
    const teamPeople = {
      late: full({}),
      noShow: full({}),
      leaveToDecide: full({}),
      timesheetDaysOpen: full({ days: 31 }),
    };
    const timesheetPeople = { openDays: full({ pending: 31, disputed: 31 }) };
    const leavePeople = { onLeaveToday: full({}), waitingForYou: full({}) };
    // Each summary read on its own fits too.
    for (const people of [teamPeople, timesheetPeople, leavePeople]) {
      const json = JSON.stringify(
        cleanResult({ ...(READS["team.board_summary"] as object), people }),
      );
      expect(json.length).toBeLessThan(MAX_RESULT_CHARS);
    }
    const reg = fakeRegistry({
      ...READS,
      "team.board_summary": { ...(READS["team.board_summary"] as object), people: teamPeople },
      "timesheets.summary": { ...(READS["timesheets.summary"] as object), people: timesheetPeople },
      "leave.summary": { ...(READS["leave.summary"] as object), people: leavePeople },
    });
    const brief = await liraBrief(readCtx("owner"), { lookup: reg.lookup });
    const cleaned = cleanResult(brief) as Record<string, unknown>;
    expect(cleaned.partial).toBeUndefined();
    const json = JSON.stringify(cleaned);
    expect(json.length).toBeLessThan(MAX_RESULT_CHARS);
    expect(json).toMatch(/Oluwaseun/);
  });

  it("names a read for every section that exists in the registry", () => {
    for (const s of BRIEF_SECTIONS) expect(findCapability(s.read)?.kind, s.read).toBe("read");
  });
});

describe("lira.approvals_waiting (decision 8)", () => {
  function deps(counts: Partial<Record<string, number | Error>> = {}) {
    const reg = fakeRegistry(READS);
    const asked: { kind: string; userId: string }[] = [];
    return {
      reg,
      asked,
      deps: {
        lookup: reg.lookup,
        countRequests: async (_s: unknown, _o: string, userId: string, kind: string) => {
          asked.push({ kind, userId });
          const v = counts[kind] ?? 1;
          if (v instanceof Error) throw v;
          return v;
        },
        countPayRuns: async (_s: unknown, _o: string, userId: string) => {
          asked.push({ kind: "pay_run", userId });
          const v = counts.pay_run ?? 1;
          if (v instanceof Error) throw v;
          return v;
        },
      },
    };
  }

  it("gives an owner every kind of decision, never their own requests", async () => {
    const d = deps();
    const out = await approvalsWaiting(readCtx("owner"), d.deps as never);
    expect(out.items.map((i) => i.key).sort()).toEqual(
      [
        "bankDetailChanges",
        "companyBankAccount",
        "leave",
        "ownerChanges",
        "payRuns",
        "staffIdCorrections",
        "timesheetDays",
      ].sort(),
    );
    expect(out.items.find((i) => i.key === "timesheetDays")).toMatchObject({
      count: 40,
      // Open days the person can read, their own included: never "to approve".
      label: "Timesheet days open",
    });
    expect(out.items.find((i) => i.key === "leave")?.count).toBe(2);
    // Every count is asked as this person, so their own requests are left out.
    expect(d.asked.every((a) => a.userId === USER)).toBe(true);
    expect(out.total).toBe(40 + 2 + 1 + 4);
    expect(out.note).toMatch(/never approves/);
  });

  it("gives finance pay runs and bank decisions, not staff IDs, owners, leave or timesheets", async () => {
    const d = deps();
    const out = await approvalsWaiting(readCtx("finance"), d.deps as never);
    expect(out.items.map((i) => i.key).sort()).toEqual(
      ["bankDetailChanges", "companyBankAccount", "payRuns"].sort(),
    );
    expect(d.asked.map((a) => a.kind)).not.toContain("staff_id");
    expect(d.asked.map((a) => a.kind)).not.toContain("owner_change");
  });

  it("gives a line manager their timesheets and leave only", async () => {
    const d = deps();
    const out = await approvalsWaiting(readCtx("line_manager"), d.deps as never);
    expect(out.items.map((i) => i.key).sort()).toEqual(["leave", "timesheetDays"]);
    expect(d.asked).toEqual([]);
  });

  it("gives an admin no owner changes or pay runs (only owners and finance decide those)", async () => {
    const d = deps();
    const out = await approvalsWaiting(readCtx("admin"), d.deps as never);
    const got = out.items.map((i) => i.key);
    expect(got).not.toContain("ownerChanges");
    expect(got).not.toContain("payRuns");
    expect(got).not.toContain("bankDetailChanges");
    expect(got).toContain("staffIdCorrections");
  });

  it("leaves out pay runs and People approvals when those parts are off", async () => {
    const d = deps();
    const out = await approvalsWaiting(readCtx("owner", ALL_OFF, "services"), d.deps as never);
    expect(out.items.map((i) => i.key).sort()).toEqual(["companyBankAccount", "ownerChanges"]);
  });

  it("marks a count it couldn't read, without its details", async () => {
    const d = deps({ company_bank: new Error("secret 0123456789") });
    const out = await approvalsWaiting(readCtx("finance"), d.deps as never);
    expect(out.items.find((i) => i.key === "companyBankAccount")).toEqual({
      key: "companyBankAccount",
      label: "Company bank account change",
      count: null,
      unavailable: true,
    });
    expect(JSON.stringify(out)).not.toContain("0123456789");
  });

  it("names whose bank-detail change or staff ID correction waits (L2.R), never the account", async () => {
    const d = deps({ bank_detail_change: 32, staff_id: 1, company_bank: 1 });
    const named: string[] = [];
    const out = await approvalsWaiting(readCtx("owner"), {
      ...d.deps,
      nameRequests: async (_s: unknown, _o: string, userId: string, kind: string) => {
        expect(userId).toBe(USER);
        named.push(kind);
        return kind === "staff_id"
          ? [{ name: "Ade Bello", staffId: "MLT-0001" }]
          : Array.from({ length: 30 }, (_, i) => ({ name: `Worker ${i}`, staffId: `MLT-${i}` }));
      },
    } as never);
    expect(named.sort()).toEqual(["bank_detail_change", "staff_id"]);
    expect(out.items.find((i) => i.key === "staffIdCorrections")).toMatchObject({
      count: 1,
      people: [{ name: "Ade Bello", staffId: "MLT-0001" }],
      more: 0,
    });
    const bank = out.items.find((i) => i.key === "bankDetailChanges");
    expect(bank?.people).toHaveLength(30);
    expect(bank?.more).toBe(2);
    // The company account and owner changes are not about a worker: counts only.
    expect(out.items.find((i) => i.key === "companyBankAccount")?.people).toBeUndefined();
    expect(JSON.stringify(cleanResult(out))).not.toMatch(/\[hidden\]|account_?number|last4/i);
  });

  it("keeps the count when names can't be read, and asks for none when nothing waits", async () => {
    const d = deps({ bank_detail_change: 0, staff_id: 2 });
    const named: string[] = [];
    const out = await approvalsWaiting(readCtx("owner"), {
      ...d.deps,
      nameRequests: async (_s: unknown, _o: string, _u: string, kind: string) => {
        named.push(kind);
        throw new Error("secret 0123456789");
      },
    } as never);
    expect(named).toEqual(["staff_id"]);
    expect(out.items.find((i) => i.key === "staffIdCorrections")).toEqual({
      key: "staffIdCorrections",
      label: "Staff ID corrections",
      count: 2,
    });
    expect(JSON.stringify(out)).not.toContain("0123456789");
  });

  it("links only to screens with something waiting that the role may open", async () => {
    const d = deps({ bank_detail_change: 0, company_bank: 2, pay_run: 0 });
    const out = await approvalsWaiting(readCtx("finance"), d.deps as never);
    expect(out.links).toEqual([
      { href: "/app/settings/bank-account", label: "Company bank account" },
    ]);
  });
});

describe("billing.cash_pipeline (decisions 9 and 40)", () => {
  it("gives an owner the stages in money order with the reused reads' own totals", async () => {
    const reg = fakeRegistry(READS);
    const out = await cashPipeline(readCtx("owner"), {}, { lookup: reg.lookup });
    expect(out.stages.map((s) => s.key)).toEqual([
      "unbilled",
      "drafts",
      "unpaid",
      "matches",
      "came_in",
    ]);
    // Totals are passed through exactly, never re-added.
    expect(out.stages[0]).toMatchObject({ totalKobo: "860000000", invoicesToCreate: 4 });
    expect(out.stages[1]).toMatchObject({ drafts: 2, totalKobo: "315000000" });
    expect(out.stages[2]).toMatchObject({ totalKobo: "545000000", overdueKobo: "275000000" });
    expect(out.stages[3]).toMatchObject({ waiting: 3 });
    expect(out.stages[4]).toMatchObject({ month: "2026-12", payments: 2, totalKobo: "185000000" });
    // No month asked: payments.summary picks this month in the company's own calendar day.
    expect(reg.calls.find((c) => c.name === "payments.summary")?.input).toEqual({});
  });

  it("passes a chosen month to payments.summary and refuses a malformed one", async () => {
    const reg = fakeRegistry(READS);
    await cashPipeline(readCtx("finance"), { month: "2026-10" }, { lookup: reg.lookup });
    expect(reg.calls.find((c) => c.name === "payments.summary")?.input).toEqual({
      month: "2026-10",
    });
    await expect(
      cashPipeline(readCtx("finance"), { month: "2026-13" }, { lookup: reg.lookup }),
    ).rejects.toThrow();
  });

  it("never gives a bare 0 for work whose price isn't agreed (slice 13.7)", async () => {
    const waiting = [
      { client: "Coastline Logistics", sites: ["Apapa Warehouse 3"], calendarDaysWaiting: 31 },
      { client: "Marina Towers", sites: ["Marina Tower A"], approvedDaysWaiting: 4 },
    ];
    const reads = {
      ...READS,
      "unbilled.summary": {
        ...(READS["unbilled.summary"] as object),
        invoicesToCreate: 0,
        heldOutWorkUnits: 0,
        totalKobo: "0",
        noRateAgreedYet: waiting,
      },
    };
    const lookup = fakeRegistry(reads).lookup;
    const out = await cashPipeline(readCtx("owner"), {}, { lookup });
    expect(out.stages[0]).toMatchObject({ key: "unbilled", noRateAgreedYet: waiting });
    const brief = await liraBrief(readCtx("owner"), { lookup, today: "2026-12-03" });
    expect(brief.sections.find((s) => s.key === "unbilled")).toMatchObject({
      needsAttention: true,
      counts: { invoicesToCreate: 0, clientsWithNoRateAgreedYet: 2, daysWithNoRateAgreedYet: 35 },
    });
    // With none waiting, neither says a word about it.
    const usual = fakeRegistry(READS).lookup;
    const before = [
      await cashPipeline(readCtx("owner"), {}, { lookup: usual }),
      await liraBrief(readCtx("owner"), { lookup: usual, today: "2026-12-03" }),
    ];
    expect(JSON.stringify(before)).not.toMatch(/NoRate/i);
  });

  it("shows an ops manager unbilled work and drafts only", async () => {
    const reg = fakeRegistry(READS);
    const out = await cashPipeline(readCtx("ops_manager"), {}, { lookup: reg.lookup });
    expect(out.stages.map((s) => s.key)).toEqual(["unbilled", "drafts"]);
    expect(reg.called()).not.toContain("ageing.summary");
    expect(reg.called()).not.toContain("payments.summary");
    expect(out.links.map((l) => l.href)).toEqual(["/app/unbilled", "/app/invoices"]);
  });
});

describe("paymentsInMonth (decision 40)", () => {
  const rows = [
    { confirmation: "auto", amount_kobo: "100000", value_date: "2026-12-01" },
    { confirmation: "person", amount_kobo: "250050", value_date: "2026-12-31" },
    { confirmation: "auto", amount_kobo: "999999", value_date: "2026-11-30" },
    { confirmation: "auto", amount_kobo: "5", value_date: "2027-01-01" },
  ];
  it("counts and sums only the payments dated in the month, in kobo", () => {
    expect(paymentsInMonth(rows, "2026-12")).toEqual({
      month: "2026-12",
      paymentsConfirmed: 2,
      paymentsConfirmedAutomatically: 1,
      paymentsKobo: "350050",
    });
    expect(paymentsInMonth(rows, "2026-10")).toEqual({
      month: "2026-10",
      paymentsConfirmed: 0,
      paymentsConfirmedAutomatically: 0,
      paymentsKobo: "0",
    });
  });
  it("keeps whole kobo beyond a float's precision", () => {
    const big = [
      { confirmation: "auto", amount_kobo: "90071992547409930", value_date: "2026-12-02" },
    ];
    expect(paymentsInMonth([...big, ...big], "2026-12").paymentsKobo).toBe("180143985094819860");
  });
  it("refuses a malformed month", () => {
    expect(() => paymentsInMonth(rows, "2026-13")).toThrow(RangeError);
    expect(() => paymentsInMonth(rows, "Dec")).toThrow(RangeError);
  });
  it("is the month input payments.summary accepts", () => {
    const input = findCapability("payments.summary")!.input!;
    expect(input.safeParse({ month: "2026-12" }).success).toBe(true);
    expect(input.safeParse({}).success).toBe(true);
    expect(input.safeParse({ month: "2026-12-01" }).success).toBe(false);
  });
});

describe("billing.readiness (decision 10)", () => {
  it("says yes or no for each item, and only whether a bank account is set", async () => {
    const reg = fakeRegistry(READS);
    const bankInForce = vi.fn(async () => false);
    const out = await billingReadiness(readCtx("owner"), { lookup: reg.lookup, bankInForce });
    expect(Object.fromEntries(out.items.map((i) => [i.key, i.ok]))).toEqual({
      companyTin: true,
      bankAccount: false,
      billingContacts: false,
      vatStatus: true,
      accountant: false,
    });
    expect(out.itemsToFix).toBe(3);
    expect(out.ready).toBe(false);
    expect(out.items.find((i) => i.key === "billingContacts")?.detail).toBe(
      "1 active client has no billing contact.",
    );
    // Never a billing email, an account number or a bank name.
    const json = JSON.stringify(out);
    expect(json).not.toContain("a@x.ng");
    expect(json).not.toMatch(/\d{10}/);
    expect(out.links.map((l) => l.href)).toEqual([
      "/app/settings/bank-account",
      "/app/clients",
      "/app/settings/billing",
    ]);
  });

  it("is ready when everything is set, and a VAT registration needs a rate in force", async () => {
    const reg = fakeRegistry({
      ...READS,
      "billing.settings_summary": {
        ...(READS["billing.settings_summary"] as object),
        accountantConfirmed: true,
      },
      "clients.list": [{ id: "c1", status: "active", primaryBillingEmail: "a@x.ng" }],
    });
    const ok = await billingReadiness(readCtx("finance"), {
      lookup: reg.lookup,
      bankInForce: async () => true,
    });
    expect(ok.ready).toBe(true);
    expect(ok.itemsToFix).toBe(0);
    // Finance can't open Settings > Company details, so the TIN item has no link for them.
    expect(ok.items.find((i) => i.key === "companyTin")?.fix).toBeNull();

    const noRate = fakeRegistry({
      ...READS,
      "billing.settings_summary": {
        ...(READS["billing.settings_summary"] as object),
        vatInForce: null,
      },
    });
    const out = await billingReadiness(readCtx("owner"), {
      lookup: noRate.lookup,
      bankInForce: async () => true,
    });
    expect(out.items.find((i) => i.key === "vatStatus")?.ok).toBe(false);
  });

  it("marks an item it couldn't read as unknown, not as fixed", async () => {
    const reg = fakeRegistry(READS);
    const out = await billingReadiness(readCtx("owner"), {
      lookup: reg.lookup,
      bankInForce: async () => {
        throw new Error("boom");
      },
    });
    expect(out.items.find((i) => i.key === "bankAccount")?.ok).toBeNull();
    expect(out.ready).toBe(false);
  });
});

describe("invoices.readiness (decision 20)", () => {
  const contract = (id: string, clientId: string, clientName: string, vatApplies = true) => ({
    id,
    clientId,
    clientName,
    vatApplies,
    vatTreatment: "standard" as const,
  });
  const inputs = {
    today: "2026-12-03",
    vat: { registered: true, registeredFrom: "2025-01-01", rateBps: 750 },
    contracts: [
      contract("k1", "c1", "Coastline Logistics"),
      contract("k2", "c2", "Marina Towers", false),
      contract("k3", "c3", "Lekki Mall"),
    ],
    pending: [
      {
        contractId: "k3",
        siteId: "s",
        role: "Guard",
        band: "Day",
        unit: "shift",
        days: 4,
        daysWithMinutes: 4,
        workedMinutes: 0,
        otMinutes: 0,
      },
    ],
  } as unknown as Pick<UnbilledInputs, "contracts" | "pending" | "vat" | "today">;
  const group = (reason: string, n: number) => ({
    reason,
    label: "Guard · Night",
    unit: "shift",
    dates: [],
    count: n,
    workUnitIds: Array.from({ length: n }, (_, i) => `u${reason}${i}`),
  });
  const queue = {
    upTo: "2026-11-30",
    clients: [
      {
        clientId: "c1",
        clientName: "Coastline Logistics",
        invoiceCount: 1,
        contracts: [{ heldOut: [], rateGaps: [] }],
      },
      {
        clientId: "c2",
        clientName: "Marina Towers",
        invoiceCount: 1,
        contracts: [
          {
            heldOut: [
              group("no_rate_line", 3),
              group("before_go_live", 2),
              group("minutes_over_a_day", 1),
            ],
            rateGaps: [{ from: "2026-11-01", to: "2026-11-30" }],
          },
        ],
      },
    ],
  } as unknown as Pick<UnbilledQueue, "upTo" | "clients">;

  it("lists each client's blockers, blocked clients first", () => {
    const out = invoiceReadiness(inputs, queue, (id) => id !== "c2");
    expect(out.clients.map((c) => [c.client, c.ready])).toEqual([
      ["Lekki Mall", false],
      ["Marina Towers", false],
      ["Coastline Logistics", true],
    ]);
    expect(out.clients[1]).toMatchObject({
      noBillingContact: true,
      unitsWithoutRate: 3,
      periodsWithoutRate: 1,
      unitsOutsideContractDates: 2,
      unitsToCorrect: 1,
      contractsNotChargingVat: 1,
    });
    expect(out.clients[0]).toMatchObject({ timesheetDaysNotApproved: 4, invoicesReady: 0 });
    expect(out.clientsBlocked).toBe(2);
  });

  it("says a billing contact is unknown when the role can't read contacts", () => {
    const out = invoiceReadiness(inputs, queue, null);
    expect(out.clients.every((c) => c.noBillingContact === null)).toBe(true);
    expect(out.clients.find((c) => c.client === "Coastline Logistics")?.ready).toBe(true);
  });

  it("cuts a long list and counts the rest", () => {
    expect(invoiceReadiness(inputs, queue, null, 1)).toMatchObject({ more: 2 });
  });

  it("reads the queue the Unbilled screen builds, for its roles", async () => {
    const reg = fakeRegistry(READS);
    const load = vi.fn(async () => ({ inputs, queue }) as never);
    const out = await invoicesReadiness(readCtx("ops_manager"), {
      lookup: reg.lookup,
      load,
      today: async () => "2026-12-03",
    });
    expect(load).toHaveBeenCalledWith(supabase, ORG, { upTo: "2026-11-30", billToToday: false });
    expect(out.billingContactsKnown).toBe(true);
    expect(out.links.map((l) => l.href)).toEqual([
      "/app/unbilled",
      "/app/clients",
      "/app/timesheets",
    ]);
    expect(keys(out).filter((k) => PERSONAL_KEY.test(k))).toEqual([]);
    await expect(
      invoicesReadiness(readCtx("hr"), { lookup: reg.lookup, load, today: async () => "x" }),
    ).rejects.toThrow(/can't see work not yet billed/);
  });
});

describe("collections.call_list (decision 22)", () => {
  const ageing = ageingBuckets(
    [
      { invoiceId: "i1", clientId: "a", outstandingKobo: 300_000_00n, dueDate: "2026-11-20" },
      { invoiceId: "i2", clientId: "b", outstandingKobo: 375_000_00n, dueDate: "2026-10-22" },
      { invoiceId: "i3", clientId: "c", outstandingKobo: 300_000_00n, dueDate: "2026-09-01" },
      { invoiceId: "i4", clientId: "a", outstandingKobo: 50_000_00n, dueDate: "2026-12-30" },
      { invoiceId: "i5", clientId: "d", outstandingKobo: 10_000_00n, dueDate: "2026-12-30" },
    ],
    "2026-12-02",
  );
  const names: Record<string, string> = { a: "Kola Ventures", b: "Tasty Bites", c: "Ade Farms" };
  const numbers: Record<string, string> = { i1: "AO-0017", i2: "AO-0014", i3: "AO-0009" };

  it("orders clients by overdue owed, then by how late, with the engine's own totals", () => {
    const out = callList(
      ageing,
      (id) => names[id] ?? "Client",
      (id) => numbers[id] ?? null,
    );
    expect(out.clients.map((c) => c.client)).toEqual(["Tasty Bites", "Ade Farms", "Kola Ventures"]);
    expect(out.clients[2]).toEqual({
      client: "Kola Ventures",
      overdueInvoices: 1,
      overdueKobo: "30000000",
      outstandingInvoices: 2,
      outstandingKobo: "35000000",
      oldestDaysPastDue: 12,
      oldestInvoice: "AO-0017",
      remindersPaused: false,
    });
    // A client with nothing overdue isn't on the list.
    expect(out.more).toBe(0);
    expect(out.clients).toHaveLength(3);
  });

  it("lists clients whose reminders are paused last, whatever they owe", () => {
    const out = callList(
      ageing,
      (id) => names[id] ?? "Client",
      () => null,
      {
        paused: (id) => id === "b",
      },
    );
    expect(out.clients.map((c) => [c.client, c.remindersPaused])).toEqual([
      ["Ade Farms", false],
      ["Kola Ventures", false],
      ["Tasty Bites", true],
    ]);
  });

  it("cuts the list and counts the rest", () => {
    expect(
      callList(
        ageing,
        () => "C",
        () => null,
        { limit: 1 },
      ),
    ).toMatchObject({ more: 2 });
  });

  it("gives the model no contact details, and only for the ageing readers", async () => {
    const reg = fakeRegistry(READS);
    const out = await collectionsCallList(readCtx("finance"), {
      lookup: reg.lookup,
      today: async () => "2026-12-02",
      ageing: async () => ({ ageing, balances: new Map() }) as never,
      names: async () => new Map(Object.entries(names)),
      pauses: async (_s, _o, options) => {
        // Finance reads pauses, as on the Ageing screen.
        expect(options.readable).toBe(true);
        const state = (paused: boolean) => ({ paused, reason: null, since: null, actorId: null });
        return {
          client: (id: string) => state(id === "b"),
          invoice: () => state(false),
          readable: true,
        };
      },
    });
    expect(out.clients).toHaveLength(3);
    expect(out.clients.at(-1)).toMatchObject({ client: "Tasty Bites", remindersPaused: true });
    // Paused yes or no only: never the reason or who paused it.
    expect(JSON.stringify(out)).not.toMatch(/reason|actorId|since/);
    expect(out.links).toEqual([{ href: "/app/collections/ageing", label: "Ageing" }]);
    expect(keys(out).filter((k) => PERSONAL_KEY.test(k))).toEqual([]);
    await expect(
      collectionsCallList(readCtx("ops_manager"), { lookup: reg.lookup }),
    ).rejects.toThrow(/can't see what clients owe/);
  });
});

describe("coverage.vs_contract (decision 27)", () => {
  const at = (date: string, h: number) => `${date}T${String(h).padStart(2, "0")}:00:00+01:00`;
  const req = (postId: string, date: string, n: number) => ({
    postId,
    postName: postId,
    siteId: "s1",
    date,
    startsAt: at(date, 6),
    endsAt: at(date, 18),
    requiredCount: n,
  });
  const who = (postId: string, date: string, i: number) => ({
    id: `${postId}${date}${i}`,
    shiftId: "x",
    postId,
    date,
    workerId: `w${i}`,
    workerName: "",
    staffId: "",
    startsAt: at(date, 6),
    endsAt: at(date, 18),
    mapped: true,
  });
  const week = buildRosterWeek({
    weekStart: "2026-11-30",
    timeZone: "Africa/Lagos",
    required: [
      req("Gate", "2026-11-30", 2),
      req("Gate", "2026-12-01", 2),
      req("Lobby", "2026-12-01", 1),
    ],
    // Three on the gate on Monday: the extra person covers nothing else.
    assignments: [
      who("Gate", "2026-11-30", 1),
      who("Gate", "2026-11-30", 2),
      who("Gate", "2026-11-30", 3),
      who("Gate", "2026-12-01", 1),
    ],
  });

  it("counts each day's required, covered and open places like the roster does", () => {
    expect(coverageByDay(week)).toEqual([
      { date: "2026-11-30", required: 2, covered: 2, open: 0 },
      { date: "2026-12-01", required: 3, covered: 1, open: 2 },
    ]);
    expect(week.totals).toEqual({ required: 5, covered: 3, open: 2 });
  });

  it("lists sites by open places with only the days that have gaps", () => {
    const full = buildRosterWeek({
      weekStart: "2026-11-30",
      timeZone: "Africa/Lagos",
      required: [req("Gate", "2026-11-30", 1)],
      assignments: [who("Gate", "2026-11-30", 1)],
    });
    const out = siteCoverage("2026-11-30", [
      { siteName: "Apapa Warehouse 1", week: full },
      { siteName: "Marina Tower", week },
    ]);
    expect(out).toMatchObject({ required: 6, covered: 4, open: 2, more: 0 });
    expect(out.sites.map((s) => [s.site, s.posts, s.open, s.gaps.length])).toEqual([
      ["Marina Tower", 2, 2, 1],
      ["Apapa Warehouse 1", 1, 0, 0],
    ]);
  });

  it("runs for the roster's roles, with Shifts on", async () => {
    const reg = fakeRegistry(READS);
    const weeks = vi.fn(async () => ({
      weekStart: "2026-11-30",
      sites: [
        {
          siteId: "s1",
          siteName: "Marina Tower",
          kind: "client" as const,
          scope: "all" as const,
          week,
        },
        // Slice HO.2: an office's roster is never coverage against a contract.
        {
          siteId: "o1",
          siteName: "Head office",
          kind: "office" as const,
          scope: "all" as const,
          week,
        },
      ],
    }));
    const out = await coverageVsContract(
      readCtx("ops_manager"),
      { weekStart: "2026-12-02" },
      { lookup: reg.lookup, today: async () => "2026-12-03", weeks },
    );
    expect(weeks).toHaveBeenCalledWith(supabase, ORG, "2026-12-03", "2026-12-02");
    expect(out.open).toBe(2);
    expect(out.sites.map((s) => s.site)).toEqual(["Marina Tower"]);
    expect(out.links).toEqual([{ href: "/app/roster", label: "Rota" }]);
    expect(keys(out).filter((k) => PERSONAL_KEY.test(k))).toEqual([]);
    // Since HO.2 every manager role may read the roster (finance for a team they line-manage;
    // the database lists only the sites they roster), so the refusal left is Shifts off.
    await expect(
      coverageVsContract(readCtx("owner", ALL_OFF), {}, { lookup: reg.lookup, weeks }),
    ).rejects.toThrow(/can't see the rota/);
  });
});

describe("approvals names never carry the request's own values (security review L3)", () => {
  const W1 = "00000000-0000-4000-8000-0000000000b1";
  const W2 = "00000000-0000-4000-8000-0000000000b2";
  /**
   * A client that returns every column of each row, whatever was selected, so a read that passed
   * rows through would leak the new account, its last 4 digits or the new staff ID.
   */
  function leakyClient() {
    const rows: Record<string, Record<string, unknown>[]> = {
      memberships: [{ worker_id: null, user_id: USER }],
      bank_detail_changes: [
        {
          worker_id: W1,
          status: "pending",
          requested_by: "someone-else",
          bank_account_enc: "\\x0011223344",
          bank_account_last4: "4410",
          bank_account_digest: "deadbeef",
          account_name: "Ngozi Eze Savings",
          bank_name: "Example Bank",
          decision_note: "new account 0123454410",
        },
      ],
      staff_id_corrections: [
        {
          worker_id: W2,
          status: "pending",
          requested_by: "someone-else",
          old_staff_id: "MLT-0057",
          new_staff_id: "MLT-NEW-9999",
          reason: "typo in MLT-NEW-9999",
        },
      ],
      workers: [
        {
          id: W1,
          first_name: "Ngozi",
          last_name: "Eze",
          staff_id: "MLT-0042",
          bank_account_last4: "7788",
          phone: "08031234567",
          email: "ngozi@example.com",
        },
        {
          id: W2,
          first_name: "Yusuf",
          last_name: "Ali",
          staff_id: "MLT-0057",
          nin_enc: "12345678901",
        },
      ],
    };
    const from = (table: string) => {
      let head = false;
      const b: Record<string, unknown> = {
        select: (_c: string, o?: { head?: boolean }) => ((head = !!o?.head), b),
        eq: () => b,
        neq: () => b,
        not: () => b,
        in: () => b,
        order: () => b,
        limit: () => b,
        then: (res: (v: unknown) => unknown) =>
          Promise.resolve(
            head
              ? { data: null, count: (rows[table] ?? []).length, error: null }
              : { data: rows[table] ?? [], error: null },
          ).then(res),
      };
      return b;
    };
    return { from } as unknown as MutationContext["supabase"];
  }

  it("names whose request it is and nothing else", async () => {
    const client = leakyClient();
    expect(await namePendingRequests(client, ORG, USER, "bank_detail_change")).toEqual([
      { name: "Ngozi Eze", staffId: "MLT-0042" },
    ]);
    expect(await namePendingRequests(client, ORG, USER, "staff_id")).toEqual([
      { name: "Yusuf Ali", staffId: "MLT-0057" },
    ]);
  });

  it("keeps the new account, its digits and the new staff ID out of approvals_waiting", async () => {
    const reg = fakeRegistry(READS);
    const out = await approvalsWaiting(
      { supabase: leakyClient(), organisationId: ORG, viewer: readCtx("owner").viewer! },
      {
        lookup: reg.lookup,
        countRequests: countPendingRequests,
        nameRequests: namePendingRequests,
        countPayRuns: async () => 0,
      },
    );
    const bank = out.items.find((i) => i.key === "bankDetailChanges");
    expect(bank).toMatchObject({ count: 1, people: [{ name: "Ngozi Eze", staffId: "MLT-0042" }] });
    const json = JSON.stringify(cleanResult(out));
    expect(json).not.toMatch(
      /4410|7788|deadbeef|0011223344|Savings|Example Bank|0123454410|MLT-NEW-9999|typo|08031234567|example\.com|12345678901|\[hidden\]/,
    );
  });
});
