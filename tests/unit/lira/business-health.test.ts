/**
 * Lira's L2.10 reads (docs/LIRA.md "L2.10 More reads"): contracts ending soon (12), the client
 * health card (13), overtime leak (24), WHT tracking and short payments (26) and work not logged
 * (32). The money and matching calculations are pure and tested here against the October golden
 * fixture (fixtures/october-2026-golden.json: Coastline's night overtime, Greenfield's ₦7,920
 * WHT); the reads are tested with their loaders replaced, so each role and module rule is the
 * registry's own.
 */
import { NO_HAND } from "@/lib/billing/hand-payments";
import { describe, expect, it, vi } from "vitest";

import { ageingBuckets } from "@/lib/billing/ageing";
import { clientCreditNotes, clientOverdue } from "@/lib/billing/client-health";
import {
  classifyLeakUnit,
  LEAK_REASON_LABELS,
  overtimeLeak,
  type LeakContract,
  type LeakSources,
  type LeakUnit,
} from "@/lib/billing/overtime-leak";
import { priceWork } from "@/lib/billing/pricing";
import { settle } from "@/lib/billing/settlement";
import { whtAwaitedByClient } from "@/lib/billing/wht-awaited";
import { contractsEndingSoon } from "@/lib/contracts-ending";
import { applyBps } from "@/lib/money";
import { ALL_MODULES_ON, type BusinessType, type Modules } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { workUnlogged, type UnloggedContract, type UnloggedLine } from "@/lib/work-unlogged";
import type { InvoiceBalance } from "@/server/business/collections/payments-data";
import { findCapability } from "@/server/capabilities/registry";
import type { Capability, ReadContext } from "@/server/capabilities/types";
import type { MutationContext } from "@/server/identity/mutate";
import { LIRA_READ_AREAS } from "@/server/lira/areas";
import { cleanResult } from "@/server/lira/clean";
import { LIRA_LINKS } from "@/server/lira/links";
import { matchClient } from "@/server/lira/reads/client-match";
import { clientHealth } from "@/server/lira/reads/client-health";
import {
  contractsEndingRead,
  explainBalance,
  paymentsShortExplain,
  whtSummaryRead,
} from "@/server/lira/reads/money-reads";
import { COMPOSITE_READS } from "@/server/lira/reads/names";
import {
  billingOvertimeLeak,
  leakPeriod,
  type OvertimeLeakDeps,
} from "@/server/lira/reads/overtime-leak";
import { workUnloggedRead } from "@/server/lira/reads/unlogged";
import {
  liraCapabilitiesFor,
  liraToolAvailability,
  runLiraRead,
  type LiraToolContext,
} from "@/server/lira/tools";

import golden from "../../../fixtures/october-2026-golden.json";
import { coastlineCard, coastlineUnits, greenfieldCard, kobo } from "../billing/golden-work";

vi.setConfig({ testTimeout: 60_000 });

const supabase = { marker: "the user's own client" } as unknown as MutationContext["supabase"];
const USER = "00000000-0000-4000-8000-000000000001";
const ORG = "00000000-0000-4000-8000-0000000000aa";
const NEW_READS = [
  "contracts.ending_soon",
  "clients.health",
  "billing.overtime_leak",
  "wht.summary",
  "payments.short_explain",
  "work.unlogged",
] as const;

function readCtx(
  role: ManagerRole,
  modules: Modules = ALL_MODULES_ON,
  businessType: BusinessType = "workforce",
): ReadContext {
  return { supabase, organisationId: ORG, viewer: { userId: USER, role, modules, businessType } };
}

// ---------------------------------------------------------------------------
// Registry, links, areas and modules
// ---------------------------------------------------------------------------

describe("the L2.10 reads in the registry", () => {
  it("are agent reads with a screen and areas, and change nothing", () => {
    for (const name of NEW_READS) {
      const c = findCapability(name);
      expect(c, name).toBeDefined();
      expect(c!.kind, name).toBe("read");
      expect(c!.agent, name).toBe(true);
      expect(c!.changes, name).toBe("none");
      expect(c!.action, name).toBeNull();
      expect(LIRA_LINKS[name], name).toBeDefined();
      expect(LIRA_READ_AREAS[name]?.length, name).toBeGreaterThan(0);
    }
  });

  it("keeps each read to the roles that read its source on screen", () => {
    const roles = (n: string) => [...findCapability(n)!.roles].sort();
    expect(roles("contracts.ending_soon")).toEqual(
      ["admin", "finance", "ops_manager", "owner", "super_admin"].sort(),
    );
    expect(roles("billing.overtime_leak")).toEqual(
      ["admin", "finance", "ops_manager", "owner", "super_admin"].sort(),
    );
    expect(roles("wht.summary")).toEqual(["admin", "finance", "owner", "super_admin"].sort());
    expect(roles("payments.short_explain")).toEqual(
      ["admin", "finance", "owner", "super_admin"].sort(),
    );
    expect(roles("work.unlogged")).toEqual(["admin", "ops_manager", "owner", "super_admin"].sort());
    for (const name of NEW_READS) {
      for (const r of ["hr", "line_manager"] as const) {
        expect(findCapability(name)!.roles, `${name} ${r}`).not.toContain(r);
      }
    }
  });

  it("tells only the health card, work not logged and the overtime leak who is asking", () => {
    expect(COMPOSITE_READS.has("clients.health")).toBe(true);
    expect(COMPOSITE_READS.has("work.unlogged")).toBe(true);
    // The leak only to say when the role can't read credit notes (owner's decision, 4 Dec 2026).
    expect(COMPOSITE_READS.has("billing.overtime_leak")).toBe(true);
    for (const n of ["contracts.ending_soon", "wht.summary", "payments.short_explain"]) {
      expect(COMPOSITE_READS.has(n), n).toBe(false);
    }
  });

  it("offers the overtime leak only with Shifts on", () => {
    const leak = findCapability("billing.overtime_leak")!;
    expect(liraToolAvailability(leak, { modules: ALL_MODULES_ON, businessType: "workforce" })).toBe(
      "offered",
    );
    expect(
      liraToolAvailability(leak, {
        modules: { ...ALL_MODULES_ON, shifts: false },
        businessType: "services",
      }),
    ).toBe("switched_off");
    const services = liraCapabilitiesFor({
      modules: { shifts: false, people: false, payroll: false },
      businessType: "services",
    }).map((c) => c.name);
    expect(services).not.toContain("billing.overtime_leak");
    for (const n of ["contracts.ending_soon", "clients.health", "wht.summary", "work.unlogged"]) {
      expect(services, n).toContain(n);
    }
  });

  it("refuses a role outside the read's roles before reading anything", async () => {
    const read = vi.fn();
    const ctx: LiraToolContext = {
      supabase,
      organisationId: ORG,
      userId: USER,
      role: "hr",
      modules: ALL_MODULES_ON,
      businessType: "workforce",
    };
    for (const name of NEW_READS) {
      const c = { ...findCapability(name)!, read } as Capability;
      const out = await runLiraRead(ctx, c, name === "clients.health" ? { client: "x" } : {});
      expect(out.ok, name).toBe(false);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses the composite reads without a viewer", async () => {
    await expect(clientHealth({ supabase, organisationId: ORG }, { client: "x" })).rejects.toThrow(
      /who is asking/,
    );
    await expect(workUnloggedRead({ supabase, organisationId: ORG }, {})).rejects.toThrow(
      /who is asking/,
    );
  });
});

// ---------------------------------------------------------------------------
// contracts.ending_soon (12)
// ---------------------------------------------------------------------------

describe("contracts ending soon", () => {
  const rows = [
    {
      id: "c1",
      clientId: "k1",
      reference: "CT-1",
      name: "Apapa guarding",
      status: "active" as const,
      endDate: "2026-12-31",
    },
    {
      id: "c2",
      clientId: "k2",
      reference: "CT-2",
      name: "Lekki cleaning",
      status: "active" as const,
      endDate: "2027-01-31",
    },
    {
      id: "c3",
      clientId: "k1",
      reference: "CT-3",
      name: "Rolling",
      status: "active" as const,
      endDate: null,
    },
    {
      id: "c4",
      clientId: "k2",
      reference: "CT-4",
      name: "Draft",
      status: "draft" as const,
      endDate: "2026-12-20",
    },
    {
      id: "c5",
      clientId: "k2",
      reference: "CT-5",
      name: "Ended",
      status: "ended" as const,
      endDate: "2026-12-02",
    },
    {
      id: "c6",
      clientId: "k3",
      reference: "CT-6",
      name: "Too late",
      status: "active" as const,
      endDate: "2027-03-01",
    },
    {
      id: "c7",
      clientId: "k3",
      reference: "CT-7",
      name: "Today",
      status: "active" as const,
      endDate: "2026-12-04",
    },
  ];
  const names = (id: string) => ({ k1: "Coastline", k2: "Marina", k3: "Greenfield" })[id] ?? "?";

  it("lists live contracts ending in the window, soonest first, with days left", () => {
    const r = contractsEndingSoon(rows, names, "2026-12-04", 60);
    expect(r.until).toBe("2027-02-02");
    expect(r.contracts.map((c) => [c.reference, c.client, c.daysLeft])).toEqual([
      ["CT-7", "Greenfield", 0],
      ["CT-1", "Coastline", 27],
      ["CT-2", "Marina", 58],
    ]);
    expect(r.count).toBe(3);
  });

  it("filters by client, caps the list and refuses a window past 180 days", () => {
    expect(contractsEndingSoon(rows, names, "2026-12-04", 180, { clientId: "k3" }).count).toBe(2);
    expect(contractsEndingSoon(rows, names, "2026-12-04", 60, { limit: 1 }).more).toBe(2);
    expect(() => contractsEndingSoon(rows, names, "2026-12-04", 181)).toThrow(RangeError);
    expect(() => contractsEndingSoon(rows, names, "2026-12-04", 0)).toThrow(RangeError);
  });

  it("reads with the person's own client and the company's today", async () => {
    const contracts = vi.fn(async (client: unknown) => {
      expect(client).toBe(supabase);
      return rows.map((r) => ({
        ...r,
        type: "manned_post",
        startDate: "2026-01-01",
        siteCount: 1,
        versions: [],
      })) as never;
    });
    const r = await contractsEndingRead(
      { supabase, organisationId: ORG },
      { days: 30 },
      {
        today: async () => "2026-12-04",
        contracts,
        names: async () =>
          new Map([
            ["k1", "Coastline"],
            ["k3", "Greenfield"],
          ]),
      },
    );
    expect(r.contracts.map((c) => c.reference)).toEqual(["CT-7", "CT-1"]);
    expect(contracts).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Overtime leak (24): minutes and the engine's naira value
// ---------------------------------------------------------------------------

/** Coastline's October nights and days (the golden fixture) as Work Units with overtime. */
function coastlineLeakUnits(): LeakUnit[] {
  const nights = coastlineUnits()
    .filter((u) => u.otMinutes > 0)
    .map((u) => ({
      id: u.id,
      contractId: "ctr-coastline",
      contractType: "manned_post" as const,
      siteId: u.siteId,
      siteName: u.siteName,
      clientName: "Coastline Logistics",
      workDate: u.workDate,
      role: u.role,
      band: u.band,
      unit: "shift" as const,
      otMinutes: u.otMinutes,
    }));
  // Three day shifts that ran 30 minutes over: the Day line has no overtime rate.
  const days = [1, 2, 3].map((i) => ({
    ...nights[0]!,
    id: `wu-c-day-ot-${i}`,
    band: "Day",
    workDate: `2026-10-0${i}`,
    otMinutes: 30,
  }));
  return [...nights, ...days];
}

const COASTLINE: LeakContract = { id: "ctr-coastline", endDate: null, rateCards: [coastlineCard] };
const contracts = new Map([[COASTLINE.id, COASTLINE]]);
const NONE: LeakSources = { overtimeStands: false, normalStands: false, creditedBillAgain: false };
const OCT = { from: "2026-10-01", to: "2026-10-31" };
const INV_0412 = golden.invoices.find((i) => i.number === "INV-0412")!;

describe("overtime leak", () => {
  it("prices unbilled night overtime as INV-0412's overtime line: 12 h, ₦22,500", () => {
    const leak = overtimeLeak(coastlineLeakUnits(), () => NONE, contracts, OCT);
    const engine = priceWork(
      coastlineUnits().filter((u) => u.otMinutes > 0),
      [coastlineCard],
      { id: "ctr-coastline", endDate: null },
      OCT,
    ).lines.find((l) => l.unit === "overtime_hour")!;
    expect(engine.amountKobo).toBe(kobo(22500));
    expect(leak.byReason).toEqual([
      { reason: "no_ot_rate", label: expect.any(String), units: 3, minutes: 90, valueKobo: null },
      {
        reason: "not_invoiced",
        label: expect.any(String),
        units: 12,
        minutes: 720,
        valueKobo: engine.amountKobo.toString(),
      },
    ]);
    expect(leak.paidMinutes).toBe(810);
    expect(leak.billedMinutes).toBe(0);
    expect(leak.unbilledMinutes).toBe(810);
    expect(leak.pricedValueKobo).toBe("2250000");
    expect(leak.unpricedMinutes).toBe(90);
    expect(leak.rows).toHaveLength(1);
    expect(leak.rows[0]).toMatchObject({ site: "Apapa Warehouse 3", month: "2026-10" });
    // The same engine prices the whole of Coastline's October as INV-0412's subtotal.
    const all = priceWork(
      coastlineUnits(),
      [coastlineCard],
      { id: "ctr-coastline", endDate: null },
      OCT,
    );
    expect(all.lines.reduce((sum, l) => sum + l.amountKobo, 0n)).toBe(kobo(INV_0412.subtotal));
  });

  it("counts INV-0412's overtime credited in full without bill again as leaked: 720 min, ₦22,500", () => {
    // Owner's decision, 4 Dec 2026 ("Count as leaked").
    const credited = (id: string): LeakSources =>
      id.startsWith("wu-c-night")
        ? {
            overtimeStands: true,
            normalStands: true,
            creditedBillAgain: false,
            overtimeCredit: {
              lineId: "line-ot",
              creditedKobo: kobo(22500),
              lineAmountKobo: kobo(22500),
              lineMinutes: 720,
            },
          }
        : { overtimeStands: false, normalStands: true, creditedBillAgain: false };
    const leak = overtimeLeak(coastlineLeakUnits(), credited, contracts, OCT);
    expect(leak.byReason).toEqual([
      {
        reason: "no_ot_rate",
        label: "No overtime rate or rate line",
        units: 3,
        minutes: 90,
        valueKobo: null,
      },
      {
        reason: "credited_not_rebilled",
        label: "Credited without bill again",
        units: 12,
        minutes: 720,
        valueKobo: kobo(22500).toString(),
      },
    ]);
    expect(leak.billedMinutes).toBe(0);
    expect(leak.unbilledMinutes).toBe(810);
    expect(leak.pricedValueKobo).toBe(kobo(22500).toString());
  });

  it("moves only the credited share of a partly credited overtime line", () => {
    // ₦5,625 of INV-0412's ₦22,500 overtime line credited without bill again: a quarter, 180 min.
    const credited = (id: string): LeakSources =>
      id.startsWith("wu-c-night")
        ? {
            overtimeStands: true,
            normalStands: true,
            creditedBillAgain: false,
            overtimeCredit: {
              lineId: "line-ot",
              creditedKobo: kobo(5625),
              lineAmountKobo: kobo(22500),
              lineMinutes: 720,
            },
          }
        : { overtimeStands: true, normalStands: true, creditedBillAgain: false };
    const leak = overtimeLeak(coastlineLeakUnits(), credited, contracts, OCT);
    expect(leak.byReason).toEqual([
      {
        reason: "credited_not_rebilled",
        label: "Credited without bill again",
        units: 0,
        minutes: 180,
        valueKobo: kobo(5625).toString(),
      },
    ]);
    expect(leak.paidMinutes).toBe(810);
    expect(leak.billedMinutes).toBe(630);
    expect(leak.unbilledMinutes).toBe(180);
    expect(leak.rows[0]).toMatchObject({ billedMinutes: 630, unbilledMinutes: 180 });
  });

  it("counts invoiced overtime as billed, and a day line with no overtime rate as no_ot_rate", () => {
    const sources = (id: string): LeakSources =>
      id.startsWith("wu-c-night")
        ? { overtimeStands: true, normalStands: true, creditedBillAgain: false }
        : { overtimeStands: false, normalStands: true, creditedBillAgain: false };
    const leak = overtimeLeak(coastlineLeakUnits(), sources, contracts, OCT);
    expect(leak.billedMinutes).toBe(720);
    expect(leak.unbilledMinutes).toBe(90);
    expect(leak.byReason.map((r) => r.reason)).toEqual(["no_ot_rate"]);
    expect(leak.pricedValueKobo).toBe("0");
  });

  it("gives credit-with-bill-again and invoiced-without-overtime their own reasons", () => {
    const [night] = coastlineLeakUnits();
    expect(classifyLeakUnit(night!, { ...NONE, creditedBillAgain: true }, COASTLINE)).toBe(
      "credited_bill_again",
    );
    expect(classifyLeakUnit(night!, { ...NONE, normalStands: true }, COASTLINE)).toBe(
      "invoiced_without_overtime",
    );
    expect(classifyLeakUnit(night!, NONE, COASTLINE)).toBe("not_invoiced");
    expect(classifyLeakUnit(night!, { ...NONE, overtimeStands: true }, COASTLINE)).toBe("billed");
    expect(classifyLeakUnit({ ...night!, contractType: "fixed_monthly" }, NONE, COASTLINE)).toBe(
      "fixed_fee_contract",
    );
    expect(classifyLeakUnit(night!, NONE, undefined)).toBe("no_ot_rate");
    // No post: no rate line, the same label as no overtime rate.
    expect(classifyLeakUnit({ ...night!, role: "", band: "" }, NONE, COASTLINE)).toBe("no_ot_rate");
    // Worked after the contract's end: its own reason.
    expect(classifyLeakUnit(night!, NONE, { ...COASTLINE, endDate: "2026-09-30" })).toBe(
      "after_contract_end",
    );
    expect(LEAK_REASON_LABELS.no_ot_rate).toBe("No overtime rate or rate line");
  });

  it("prices one hour of overtime at the rate in force on the work date (rule 3 versions)", () => {
    const raised = {
      ...coastlineCard,
      id: "rc-coastline-2",
      effectiveFrom: "2026-10-16",
      // A new version has its own line ids, as in the database.
      lines: coastlineCard.lines.map((l) => ({
        ...l,
        id: `${l.id}-v2`,
        otRateKobo: l.otRateKobo ? kobo(2000) : null,
      })),
    };
    const contract: LeakContract = {
      id: "ctr-coastline",
      endDate: null,
      rateCards: [{ ...coastlineCard, effectiveTo: "2026-10-15" }, raised],
    };
    const units = coastlineLeakUnits().filter((u) => u.band === "Night");
    const leak = overtimeLeak(units, () => NONE, new Map([[contract.id, contract]]), OCT);
    // Nights 6 to 15 Oct (10 h at ₦1,875) and 16 to 17 Oct (2 h at ₦2,000).
    expect(leak.pricedValueKobo).toBe((kobo(18750) + kobo(4000)).toString());
  });

  it("keeps only the period's days and leaves units with no overtime out", () => {
    const units = coastlineLeakUnits().map((u, i) => (i === 0 ? { ...u, otMinutes: 0 } : u));
    const leak = overtimeLeak(units, () => NONE, contracts, {
      from: "2026-10-10",
      to: "2026-10-31",
    });
    expect(leak.paidMinutes).toBe(8 * 60);
  });

  it("reads one month or the last months, never a future month", () => {
    expect(leakPeriod("2026-12-04", {})).toEqual({ from: "2026-10-01", to: "2026-12-04" });
    expect(leakPeriod("2026-12-04", { months: 1 })).toEqual({
      from: "2026-12-01",
      to: "2026-12-04",
    });
    expect(leakPeriod("2026-12-04", { month: "2026-11" })).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(leakPeriod("2027-01-10", { months: 3 })).toEqual({
      from: "2026-11-01",
      to: "2027-01-10",
    });
    expect(() => leakPeriod("2026-12-04", { month: "2027-01" })).toThrow();
  });

  it("joins Work Units, posts and invoice sources from the person's own client", async () => {
    const units = coastlineLeakUnits();
    const r = await billingOvertimeLeak(
      { supabase, organisationId: ORG },
      { month: "2026-10" },
      {
        today: async () => "2026-12-04",
        inputs: async () =>
          ({
            today: "2026-12-04",
            vat: { registered: true, registeredFrom: null, rateBps: 750 },
            contracts: [
              {
                id: "ctr-coastline",
                clientId: "k1",
                clientName: "Coastline Logistics",
                endDate: null,
                sites: [{ id: "site-apapa", name: "Apapa Warehouse 3" }],
              },
            ],
            rateCards: [{ ...coastlineCard, contractId: "ctr-coastline" }],
            units: [],
            pending: [],
          }) as never,
        units: async () =>
          units.map((u) => ({
            id: u.id,
            contract_id: u.contractId,
            contract_type: "manned_post",
            site_id: u.siteId,
            post_id: u.band === "Day" ? "post-day" : "post-night",
            kind: "shift_post",
            unit: "shift",
            work_date: u.workDate,
            ot_minutes: u.otMinutes,
          })),
        posts: async () => [
          { id: "post-day", role: "Guard", band: "Day" },
          { id: "post-night", role: "Guard", band: "Night" },
        ],
        // Night 1 was invoiced with its overtime; night 2 was credited with bill again.
        sources: async () => [
          {
            id: "s1",
            work_unit_id: "wu-c-night-1",
            invoice_id: "inv-1",
            line_id: "line-s1",
            part: "overtime",
            ot_minutes: 60,
            stands: true,
          },
          {
            id: "s2",
            work_unit_id: "wu-c-night-2",
            invoice_id: "inv-2",
            line_id: "line-s2",
            part: "overtime",
            ot_minutes: 60,
            stands: false,
          },
          {
            id: "s3",
            work_unit_id: "wu-c-night-3",
            invoice_id: "inv-3",
            line_id: "line-s3",
            part: "overtime",
            ot_minutes: 60,
            stands: false,
          },
        ],
        // inv-3 was a draft that was discarded: not a credit.
        postedInvoices: async () => new Set(["inv-2"]),
        // Nothing credited without bill again.
        creditLines: async () => [],
      },
    );
    expect(r.creditsChecked).toBe(true);
    expect(r.billedMinutes).toBe(60);
    expect(r.byReason.map((b) => [b.reason, b.minutes])).toEqual([
      ["no_ot_rate", 90],
      ["credited_bill_again", 60],
      ["not_invoiced", 600],
    ]);
    expect(r.byReason.find((b) => b.reason === "credited_bill_again")!.valueKobo).toBe(
      kobo(1875).toString(),
    );
    // The model sees naira text, no worker names.
    const cleaned = JSON.stringify(cleanResult(r));
    expect(cleaned).toContain("₦");
    expect(cleaned).not.toMatch(/worker/i);
  });

  it("reads credits without bill again on standing overtime lines, for credit readers only", async () => {
    const units = coastlineLeakUnits().filter((u) => u.band === "Night");
    const deps = (creditLines: NonNullable<OvertimeLeakDeps["creditLines"]>) => ({
      today: async () => "2026-12-04",
      inputs: async () =>
        ({
          today: "2026-12-04",
          vat: { registered: true, registeredFrom: null, rateBps: 750 },
          contracts: [
            {
              id: "ctr-coastline",
              clientId: "k1",
              clientName: "Coastline Logistics",
              endDate: null,
              sites: [{ id: "site-apapa", name: "Apapa Warehouse 3" }],
            },
          ],
          rateCards: [{ ...coastlineCard, contractId: "ctr-coastline" }],
          units: [],
          pending: [],
        }) as never,
      units: async () =>
        units.map((u) => ({
          id: u.id,
          contract_id: u.contractId,
          contract_type: "manned_post",
          site_id: u.siteId,
          post_id: "post-night",
          kind: "shift_post",
          unit: "shift",
          work_date: u.workDate,
          ot_minutes: u.otMinutes,
        })),
      posts: async () => [{ id: "post-night", role: "Guard", band: "Night" }],
      // INV-0412's overtime line bills all 12 nights.
      sources: async () =>
        units.map((u, i) => ({
          id: `s${i}`,
          work_unit_id: u.id,
          invoice_id: "inv-0412",
          line_id: "line-ot",
          part: "overtime",
          ot_minutes: u.otMinutes,
          stands: true,
        })),
      postedInvoices: async () => new Set(["inv-0412"]),
      creditLines,
      lineAmounts: async () => [{ id: "line-ot", amount_kobo: "2250000" }],
      lineSources: async () =>
        units.map((u, i) => ({
          id: `s${i}`,
          work_unit_id: u.id,
          invoice_id: "inv-0412",
          line_id: "line-ot",
          part: "overtime",
          ot_minutes: u.otMinutes,
          stands: true,
        })),
    });
    // Credited in full by one credit note without bill again (credit note lines are negative).
    const full = vi.fn(async () => [
      { id: "cn1", invoice_line_id: "line-ot", amount_kobo: "-2250000" },
    ]);
    const owner = await billingOvertimeLeak(readCtx("owner"), { month: "2026-10" }, deps(full));
    expect(full).toHaveBeenCalledWith(supabase, ORG, ["line-ot"]);
    expect(owner.creditsChecked).toBe(true);
    expect(owner.byReason).toEqual([
      {
        reason: "credited_not_rebilled",
        label: "Credited without bill again",
        units: 12,
        minutes: 720,
        valueKobo: "2250000",
      },
    ]);
    expect(owner.billedMinutes).toBe(0);

    // An ops manager can't read credit notes: not checked, and the result says so.
    const none = vi.fn(
      async (): Promise<{ id: string; invoice_line_id: string; amount_kobo: string }[]> => [],
    );
    const ops = await billingOvertimeLeak(readCtx("ops_manager"), { month: "2026-10" }, deps(none));
    expect(none).not.toHaveBeenCalled();
    expect(ops.creditsChecked).toBe(false);
    expect(ops.billedMinutes).toBe(720);
    expect(ops.note).toMatch(/can't see credit notes/);
  });
});

// ---------------------------------------------------------------------------
// WHT (26): awaited by client, and why an invoice was paid short
// ---------------------------------------------------------------------------

const INV_0414 = golden.invoices.find((i) => i.number === "INV-0414")!;

function greenfieldBalance(): InvoiceBalance {
  const total = kobo(INV_0414.total);
  // Greenfield's WHT: the rate card's 2% of INV-0414's subtotal (₦396,000), ₦7,920.
  const wht = applyBps(kobo(INV_0414.subtotal), greenfieldCard.lines[0]!.whtRateBps!);
  const input = {
    totalKobo: total,
    paidKobo: total - wht,
    whtRecordedKobo: wht,
    vatWithheldKobo: 0n,
    creditedKobo: 0n,
    releasedKobo: 0n,
    expectedWhtKobo: wht,
    clientDeductsWht: "expected" as const,
    dueDate: "2026-11-30",
  };
  return {
    invoiceId: "inv-0414",
    byHand: NO_HAND,
    clientId: "k-green",
    number: "INV-0414",
    numberValue: 414,
    issueDate: "2026-11-01",
    dueDate: "2026-11-30",
    totalKobo: total,
    expectedWhtKobo: wht,
    expectedVatWithheldKobo: 0n,
    clientDeductsWht: "expected",
    clientWithholdsVat: false,
    paidKobo: total - wht,
    cashPaidKobo: total - wht,
    whtRecordedKobo: wht,
    vatWithheldKobo: 0n,
    creditedKobo: 0n,
    releasedKobo: 0n,
    outstandingKobo: 0n,
    settlement: settle(input, "2026-12-04"),
  };
}

describe("WHT awaited by client", () => {
  const rows = [
    {
      clientId: "k-green",
      clientName: "Greenfield Foods",
      invoiceNumber: "INV-0414",
      date: "2026-11-20",
      whtKobo: kobo(7920),
      state: "awaited" as const,
    },
    {
      clientId: "k-coast",
      clientName: "Coastline Logistics",
      invoiceNumber: "INV-0412",
      date: "2026-11-25",
      whtKobo: kobo(11950),
      state: "received" as const,
    },
    {
      clientId: "k-marina",
      clientName: "Marina Towers",
      invoiceNumber: "INV-0413",
      date: "2026-11-28",
      whtKobo: kobo(1000),
      state: "awaited" as const,
    },
    {
      clientId: "k-marina",
      clientName: "Marina Towers",
      invoiceNumber: "INV-0420",
      date: "2026-11-10",
      whtKobo: kobo(2500.5),
      state: "awaited" as const,
    },
  ];

  it("groups awaited WHT by client, longest waiting first, to the kobo", () => {
    const r = whtAwaitedByClient(rows, "2026-12-04");
    expect(
      r.clients.map((c) => [
        c.client,
        c.allocations,
        c.awaitedKobo,
        c.oldestDaysWaiting,
        c.oldestInvoice,
      ]),
    ).toEqual([
      ["Marina Towers", 2, kobo(3500.5).toString(), 24, "INV-0420"],
      ["Greenfield Foods", 1, kobo(7920).toString(), 14, "INV-0414"],
    ]);
    expect(r.allocations).toBe(3);
    expect(r.awaitedKobo).toBe(kobo(11420.5).toString());
  });

  it("passes the tracker's own totals through", async () => {
    const r = await whtSummaryRead(
      { supabase, organisationId: ORG },
      {
        today: async () => "2026-12-04",
        tracker: async () =>
          ({
            rows,
            notes: [],
            byMonth: [],
            totals: {
              deductedKobo: kobo(23370.5),
              receivedKobo: kobo(11950),
              awaitedKobo: kobo(11420.5),
              awaitedCount: 3,
            },
          }) as never,
        vatProofs: async () =>
          ({
            rows: [],
            proofs: [],
            totals: {
              withheldKobo: kobo(29700),
              receivedKobo: 0n,
              awaitedKobo: kobo(29700),
              awaitedCount: 1,
            },
          }) as never,
      },
    );
    // AC.1: payments with VAT withheld still awaiting the client's proof.
    expect(r.vatProof).toEqual({
      awaitedPayments: 1,
      awaitedKobo: kobo(29700).toString(),
      withheldKobo: kobo(29700).toString(),
    });
    expect(r.deductedKobo).toBe(kobo(23370.5).toString());
    expect(r.receivedKobo).toBe(kobo(11950).toString());
    expect(r.awaitedKobo).toBe(kobo(11420.5).toString());
  });
});

describe("payments.short_explain", () => {
  it("gives Greenfield's INV-0414 exactly as its balance (₦7,920 WHT kept, nothing owed)", () => {
    const b = greenfieldBalance();
    const e = explainBalance(b, "Greenfield Foods");
    // Every figure equals the invoice page's (`invoice.balance`), to the kobo.
    expect(e.totalKobo).toBe(b.totalKobo.toString());
    expect(e.paidKobo).toBe(b.paidKobo.toString());
    expect(e.whtKeptKobo).toBe(b.whtRecordedKobo.toString());
    expect(e.vatWithheldKobo).toBe(b.vatWithheldKobo.toString());
    expect(e.creditedKobo).toBe(b.creditedKobo.toString());
    expect(e.releasedKobo).toBe(b.releasedKobo.toString());
    expect(e.outstandingKobo).toBe(b.outstandingKobo.toString());
    expect(e.whtKeptKobo).toBe("792000");
    expect(e.status).toBe("Paid");
    expect(e.reasons).toEqual(["wht_kept"]);
    const cleaned = cleanResult(e) as Record<string, unknown>;
    expect(cleaned.whtKept).toBe("₦7,920.00");
  });

  it("finds the invoice by its number, or the client's short invoices by name", async () => {
    const deps = {
      today: async () => "2026-12-04",
      names: async () =>
        new Map([
          ["k-green", "Greenfield Foods"],
          ["k-coast", "Coastline Logistics"],
        ]),
      findInvoice: vi.fn(async (_s: unknown, _o: string, n: string) =>
        n === "INV-0414" ? "inv-0414" : null,
      ),
      balances: vi.fn(async () => [greenfieldBalance()]),
    };
    const byNumber = await paymentsShortExplain(
      { supabase, organisationId: ORG },
      { invoice: "inv-0414" },
      deps,
    );
    expect(byNumber.invoices[0]!.invoice).toBe("INV-0414");
    expect(deps.findInvoice).toHaveBeenCalledWith(supabase, ORG, "INV-0414");
    const byClient = await paymentsShortExplain(
      { supabase, organisationId: ORG },
      { client: "greenfield" },
      deps,
    );
    expect(byClient.invoices.map((i) => i.client)).toEqual(["Greenfield Foods"]);
    await expect(
      paymentsShortExplain({ supabase, organisationId: ORG }, { invoice: "INV-9999" }, deps),
    ).rejects.toThrow(/No posted invoice INV-9999/);
    await expect(
      paymentsShortExplain({ supabase, organisationId: ORG }, { invoice: "INV 0414; drop" }, deps),
    ).rejects.toThrow(/as it is printed/);
  });
});

// ---------------------------------------------------------------------------
// Client health (13)
// ---------------------------------------------------------------------------

describe("client health", () => {
  it("passes the ageing engine's per-client overdue through", () => {
    const ageing = ageingBuckets(
      [
        { invoiceId: "a", clientId: "k1", outstandingKobo: kobo(1000), dueDate: "2026-11-01" },
        { invoiceId: "b", clientId: "k1", outstandingKobo: kobo(500), dueDate: "2026-12-20" },
        { invoiceId: "c", clientId: "k2", outstandingKobo: kobo(9), dueDate: "2026-10-01" },
      ],
      "2026-12-04",
    );
    expect(clientOverdue(ageing, "k1")).toEqual({
      overdueInvoices: 1,
      overdueKobo: kobo(1000).toString(),
      outstandingInvoices: 2,
      outstandingKobo: kobo(1500).toString(),
      oldestDaysOverdue: 33,
    });
    expect(clientOverdue(ageing, "k3").overdueKobo).toBe("0");
  });

  it("totals the client's recent credit notes as a positive figure", () => {
    const r = clientCreditNotes(
      [
        { number: "CN-0001", issueDate: "2026-11-20", totalKobo: -kobo(295625) },
        { number: "CN-0002", issueDate: "2026-12-01", totalKobo: -kobo(100) },
        { number: "CN-0000", issueDate: "2026-10-01", totalKobo: -kobo(5) },
      ],
      "2026-11-04",
    );
    expect(r).toEqual({
      since: "2026-11-04",
      creditNotes: 2,
      creditedKobo: kobo(295725).toString(),
      numbers: ["CN-0002", "CN-0001"],
    });
  });

  // L2.20 money review L1: FP.5's ₦0 reversal notes credit nothing and are not counted.
  it("leaves ₦0 credit notes out of the count, the total and the numbers", () => {
    const r = clientCreditNotes(
      [
        { number: "CN-0003", issueDate: "2026-12-02", totalKobo: 0n },
        { number: "CN-0001", issueDate: "2026-11-20", totalKobo: -kobo(295625) },
        { number: "CN-0004", issueDate: "2026-12-03", totalKobo: -0n },
      ],
      "2026-11-04",
    );
    expect(r).toEqual({
      since: "2026-11-04",
      creditNotes: 1,
      creditedKobo: kobo(295625).toString(),
      numbers: ["CN-0001"],
    });
    expect(
      clientCreditNotes(
        [{ number: "CN-0005", issueDate: "2026-12-01", totalKobo: 0n }],
        "2026-11-04",
      ),
    ).toEqual({
      since: "2026-11-04",
      creditNotes: 0,
      creditedKobo: "0",
      numbers: [],
    });
  });

  // L2.20 re-review: a ₦0 note among six real ones never takes one of the 5 numbers shown.
  it("shows 5 real note numbers when a ₦0 note is the newest", () => {
    const real = Array.from({ length: 6 }, (_, i) => ({
      number: `CN-010${i}`,
      issueDate: `2026-11-2${i}`,
      totalKobo: -kobo(1000 * (i + 1)),
    }));
    const r = clientCreditNotes(
      [...real, { number: "CN-0199", issueDate: "2026-12-03", totalKobo: 0n }],
      "2026-11-04",
    );
    expect(r).toEqual({
      since: "2026-11-04",
      creditNotes: 6,
      creditedKobo: kobo(21000).toString(),
      numbers: ["CN-0105", "CN-0104", "CN-0103", "CN-0102", "CN-0101"],
    });
  });

  const DEPS = {
    today: async () => "2026-12-04",
    clients: async () => [
      { id: "k1", name: "Coastline Logistics" },
      { id: "k2", name: "Coastline Foods" },
      { id: "k3", name: "Marina Towers" },
    ],
    siteIds: async () => ["s1"],
    weeks: async () => ({ weekStart: "2026-11-30", sites: [] }),
    disputes: vi.fn(async () => ({ disputedDays: 3, stillDisputed: 1 })),
    creditNotes: vi.fn(async () => []),
    ageing: vi.fn(async () => ({ ageing: ageingBuckets([], "2026-12-04"), balances: new Map() })),
    contracts: vi.fn(async () => [
      {
        id: "c1",
        clientId: "k3",
        reference: "CT-1",
        name: "Guarding",
        type: "manned_post",
        status: "active",
        startDate: "2026-01-01",
        endDate: "2027-01-31",
        siteCount: 1,
        versions: [],
      },
    ]) as never,
  };

  it("shows each part only to a role that reads its source", async () => {
    const owner = await clientHealth(readCtx("owner"), { client: "Marina Towers" }, DEPS);
    expect(owner.client).toBe("Marina Towers");
    for (const part of [
      "coverage",
      "timesheetDisputes",
      "creditNotes",
      "overdue",
      "contracts",
    ] as const) {
      expect(owner[part].status, part).toBe("ok");
    }
    expect(owner.contracts).toEqual({
      status: "ok",
      data: { live: 1, nextEnd: expect.objectContaining({ reference: "CT-1", daysLeft: 58 }) },
    });
    expect(owner.timesheetDisputes).toEqual({
      status: "ok",
      data: { since: "2026-11-05", disputedDays: 3, stillDisputed: 1 },
    });

    // Finance: no roster, no company-wide timesheets.
    const finance = await clientHealth(readCtx("finance"), { client: "Marina Towers" }, DEPS);
    expect(finance.coverage.status).toBe("hidden");
    expect(finance.timesheetDisputes.status).toBe("hidden");
    expect(finance.creditNotes.status).toBe("ok");
    expect(finance.overdue.status).toBe("ok");

    // Ops manager: no credit notes or ageing (Collections).
    const ops = await clientHealth(readCtx("ops_manager"), { client: "Marina Towers" }, DEPS);
    expect(ops.coverage.status).toBe("ok");
    expect(ops.timesheetDisputes.status).toBe("ok");
    expect(ops.creditNotes.status).toBe("hidden");
    expect(ops.overdue.status).toBe("hidden");
  });

  it("leaves out the coverage and timesheet parts when their part of the app is off", async () => {
    const r = await clientHealth(
      readCtx("owner", { shifts: false, people: false, payroll: false }, "services"),
      { client: "Marina" },
      DEPS,
    );
    expect(r.coverage.status).toBe("hidden");
    expect(r.timesheetDisputes.status).toBe("hidden");
    expect(r.overdue.status).toBe("ok");
  });

  it("asks which client when a name matches several, and refuses HR", async () => {
    await expect(clientHealth(readCtx("owner"), { client: "Coastline" }, DEPS)).rejects.toThrow(
      /Coastline Foods, Coastline Logistics/,
    );
    await expect(clientHealth(readCtx("owner"), { client: "Nobody" }, DEPS)).rejects.toThrow(
      /No client called Nobody/,
    );
    await expect(clientHealth(readCtx("hr"), { client: "Marina" }, DEPS)).rejects.toThrow(
      /can't see clients/,
    );
  });

  it("matches names ignoring case and punctuation, then a unique part", () => {
    const clients = [
      { id: "1", name: "Coastline Logistics Ltd." },
      { id: "2", name: "Kemi Foods" },
    ];
    expect(matchClient("coastline logistics ltd", clients)).toEqual({
      status: "found",
      id: "1",
      name: "Coastline Logistics Ltd.",
    });
    expect(matchClient("kemi", clients)).toMatchObject({ status: "found", id: "2" });
    expect(matchClient("ke", clients)).toEqual({ status: "none" });
    expect(matchClient("", clients)).toEqual({ status: "none" });
  });

  it("takes the name exactly as typed first, before look-alikes that fold to the same key", () => {
    const clients = [
      { id: "1", name: "A.B.C Ltd" },
      { id: "2", name: "ABC Ltd" },
    ];
    expect(matchClient("  abc ltd ", clients)).toEqual({
      status: "found",
      id: "2",
      name: "ABC Ltd",
    });
    expect(matchClient("A.B.C LTD", clients)).toEqual({
      status: "found",
      id: "1",
      name: "A.B.C Ltd",
    });
    // Typed another way, both fold to the same key: Lira asks which.
    expect(matchClient("a b c ltd", clients)).toMatchObject({ status: "several" });
  });
});

// ---------------------------------------------------------------------------
// Work done but not logged (32)
// ---------------------------------------------------------------------------

describe("work not logged", () => {
  const contractsList: UnloggedContract[] = [
    {
      id: "pj",
      clientName: "Kemi Foods",
      type: "per_job",
      from: "2026-11-01",
      to: null,
      siteIds: ["s-kemi"],
    },
    {
      id: "pv",
      clientName: "Lekki Mall",
      type: "per_visit",
      from: "2026-11-01",
      to: null,
      siteIds: ["s-lekki"],
    },
    {
      id: "mp",
      clientName: "Lekki Mall",
      type: "manned_post",
      from: "2026-11-01",
      to: null,
      siteIds: ["s-lekki"],
    },
  ];
  const line = (o: Partial<UnloggedLine>): UnloggedLine => ({
    workerId: "w1",
    workDate: "2026-11-30",
    siteId: "s-kemi",
    postContractId: null,
    status: "pending",
    punched: true,
    clockedIn: true,
    ...o,
  });
  const site = (id: string) => ({ "s-kemi": "Kemi Ikeja", "s-lekki": "Lekki Phase 1" })[id] ?? "?";

  it("counts per_job clock-in days with no recorded job, and per_visit days pending past 3 days", () => {
    const r = workUnlogged({
      today: "2026-12-04",
      lines: [
        line({}),
        line({ workerId: "w2" }),
        line({ workDate: "2026-11-29" }),
        // A job is recorded on 28 Nov.
        line({ workDate: "2026-11-28" }),
        // Rejected days and days outside the contract's life don't count.
        line({ workDate: "2026-11-27", status: "rejected" }),
        line({ workDate: "2026-10-20" }),
        // Visits: pending 4 days ago counts, 2 days ago doesn't, approved doesn't, manned_post doesn't.
        line({ siteId: "s-lekki", postContractId: "pv", workDate: "2026-11-30" }),
        line({ siteId: "s-lekki", postContractId: "pv", workDate: "2026-12-02" }),
        line({
          siteId: "s-lekki",
          postContractId: "pv",
          workDate: "2026-11-25",
          status: "approved",
        }),
        line({ siteId: "s-lekki", postContractId: "mp", workDate: "2026-11-20" }),
      ],
      contracts: contractsList,
      siteName: site,
      jobDays: new Set(["pj|2026-11-28"]),
      checkVisits: true,
    });
    expect(r.rows).toEqual([
      {
        client: "Kemi Foods",
        site: "Kemi Ikeja",
        jobDaysNotLogged: 2,
        workerDays: 3,
        visitDaysPending: 0,
        oldestDate: "2026-11-29",
      },
      {
        client: "Lekki Mall",
        site: "Lekki Phase 1",
        jobDaysNotLogged: 0,
        workerDays: 0,
        visitDaysPending: 1,
        oldestDate: "2026-11-30",
      },
    ]);
    expect([r.jobDaysNotLogged, r.workerDays, r.visitDaysPending]).toEqual([2, 3, 1]);
    expect(r.pendingBefore).toBe("2026-12-01");
  });

  it("looks back exactly N days, today included, and counts visit days only while the contract is live", () => {
    const r = workUnlogged({
      today: "2026-12-04",
      days: 30,
      lines: [
        // 30 days with today: 5 Nov to 4 Dec. 4 Nov is the 31st day back.
        line({ workDate: "2026-11-04" }),
        line({ workDate: "2026-11-05" }),
        // A visit day after the per_visit contract ended doesn't count; one before does.
        line({ siteId: "s-lekki", postContractId: "pv", workDate: "2026-11-28" }),
        line({ siteId: "s-lekki", postContractId: "pv", workDate: "2026-11-20" }),
      ],
      contracts: contractsList.map((c) => (c.id === "pv" ? { ...c, to: "2026-11-25" } : c)),
      siteName: site,
      jobDays: new Set(),
      checkVisits: true,
    });
    expect([r.jobDaysNotLogged, r.workerDays, r.visitDaysPending]).toEqual([1, 1, 1]);
    expect(r.rows.find((x) => x.client === "Kemi Foods")?.oldestDate).toBe("2026-11-05");
    expect(r.rows.find((x) => x.client === "Lekki Mall")?.oldestDate).toBe("2026-11-20");
  });

  it("skips visit days for a company that doesn't run Shifts", () => {
    const r = workUnlogged({
      today: "2026-12-04",
      lines: [line({ siteId: "s-lekki", postContractId: "pv", workDate: "2026-11-30" })],
      contracts: contractsList,
      siteName: site,
      jobDays: new Set(),
      checkVisits: false,
    });
    expect(r.visitDaysPending).toBe(0);
    expect(r.visitsChecked).toBe(false);
  });

  it("reads per the viewer's company and counts only names of clients and sites", async () => {
    const deps = {
      today: async () => "2026-12-04",
      contracts: async () => [
        {
          id: "pj",
          client_id: "k",
          type: "per_job",
          status: "active",
          start_date: "2026-11-01",
          go_live_date: "2026-11-01",
          end_date: null,
          contract_sites: [{ site_id: "s-kemi" }],
        },
      ],
      names: async () => new Map([["k", "Kemi Foods"]]),
      lines: vi.fn(async () => [{ ...line({}), postId: null }]),
      postContracts: async () => new Map<string, string | null>(),
      jobs: async () => new Set<string>(),
      siteNames: async () => new Map([["s-kemi", "Kemi Ikeja"]]),
    };
    const r = await workUnloggedRead(
      readCtx("owner", { shifts: false, people: true, payroll: false }, "services"),
      {},
      deps,
    );
    expect(r.jobDaysNotLogged).toBe(1);
    expect(r.visitsChecked).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/w1/);
  });
});
