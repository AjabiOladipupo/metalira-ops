/**
 * Slice 7.6: Lira's business analysis (docs/PHASE_7.md "What 7.6 built"). The reads over 7.5's
 * margins say "Not shown" for what the role can't see (never ₦0), judge losers on the deepest
 * margin the role sees, and work every figure out on the server. The two cards find names as the
 * person, never take an id, never issue below zero and never edit or reverse a cost.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import type { Month } from "@/lib/revenue/costs";
import { findCapability } from "@/server/capabilities/registry";
import type { ReadContext } from "@/server/capabilities/types";
import type { MutationContext } from "@/server/identity/mutate";
import { LIRA_READ_AREAS } from "@/server/lira/areas";
import { LIRA_CARDS, LIRA_MONEY_CARDS } from "@/server/lira/cards";
import { cleanResult } from "@/server/lira/clean";
import { LIRA_LINKS } from "@/server/lira/links";
import { PAY_AWARE_READS } from "@/server/lira/reads/names";
import {
  NOT_SHOWN,
  revenueLosersRead,
  revenueMarginsRead,
  revenueTrendRead,
  type RevenueReadDeps,
} from "@/server/lira/reads/revenue";
import { stockLowRead, type StockLowDeps } from "@/server/lira/reads/stock";
import { findCardSite, liraNairaToKobo } from "@/server/lira/revenue-cards";
import type { MarginsSeen } from "@/server/revenue/margins";

import { APAPA, GATE, NAMES, YARD, sampleMargins, seenFor } from "./revenue-fixture";

const supabase = { marker: "the user's own client" } as unknown as MutationContext["supabase"];
const USER = "00000000-0000-4000-8000-000000000001";
const ORG = "00000000-0000-4000-8000-0000000000aa";

function readCtx(role: ManagerRole | null): ReadContext {
  return role === null
    ? { supabase, organisationId: ORG }
    : {
        supabase,
        organisationId: ORG,
        viewer: { userId: USER, role, modules: ALL_MODULES_ON, businessType: "workforce" },
      };
}

/** 7.5's loader replaced by the sample company, as the role's `marginsSeen` would read it. */
const seenAsked: MarginsSeen[] = [];
const deps: RevenueReadDeps = {
  today: async () => "2026-12-01",
  load: async (_ctx, from: Month, to: Month, seen) => {
    seenAsked.push(seen);
    return sampleMargins(seen, from, to);
  },
};

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;

describe("revenue reads are registered for Lira", () => {
  it("are agent reads for the Revenue page's readers, told who is asking, in the Revenue area", () => {
    for (const name of ["revenue.margins", "revenue.trend", "revenue.losers"]) {
      const cap = findCapability(name)!;
      expect(cap.agent, name).toBe(true);
      expect(cap.kind, name).toBe("read");
      expect([...cap.roles].sort(), name).toEqual(
        ["admin", "finance", "ops_manager", "owner", "super_admin"].sort(),
      );
      expect(PAY_AWARE_READS.has(name), name).toBe(true);
      expect(LIRA_READ_AREAS[name], name).toEqual(["revenue"]);
      expect(LIRA_LINKS[name], name).toEqual({ href: "/app/revenue", label: "Revenue" });
    }
    const low = findCapability("stock.low")!;
    expect(low.agent).toBe(true);
    expect(LIRA_READ_AREAS["stock.low"]).toEqual(["stores"]);
    expect(LIRA_LINKS["stock.low"]).toEqual({ href: "/app/stores", label: "Stores" });
  });

  it("offers the two cards as named money cards, and never the screen's movement or reversal", () => {
    expect(LIRA_MONEY_CARDS.has("costs.log")).toBe(true);
    expect(LIRA_MONEY_CARDS.has("stock.issue")).toBe(true);
    expect(Object.keys(LIRA_CARDS)).toEqual(expect.arrayContaining(["costs.log", "stock.issue"]));
    for (const name of ["costs.reverse", "stores.record_movement", "stores.post_count"]) {
      expect(findCapability(name)!.agent, name).toBe(false);
      expect(LIRA_CARDS[name], name).toBeUndefined();
    }
    // The issue card's action is Lira's own, refusing on its own; the form stays on the screen.
    expect(findCapability("stock.issue")!.action).toEqual({
      module: "src/server/lira/revenue-actions.ts",
      export: "liraIssueStockAction",
    });
  });
});

describe("revenue.margins", () => {
  it("gives the owner every figure and margin for a month, by site, the biggest first", async () => {
    const out = await revenueMarginsRead(readCtx("owner"), { month: "2026-11" }, deps);
    expect(out.month).toBe("November 2026");
    expect(out.total).toEqual({
      revenue: "₦7,700,000.00",
      labour: "₦5,950,000.00",
      directCosts: "₦750,000.00",
      materials: "₦320,000.00",
      overheadShare: "₦800,000.00",
      labourMargin: "₦1,750,000.00",
      contributionMargin: "₦680,000.00",
      trueMargin: "-₦120,000.00",
    });
    expect(out.rows.map((r) => r.name)).toEqual([
      "Tin Can Gate (Harbour Freight)",
      "Apapa Warehouse 1 (Greenfield Foods)",
      "Tin Can Yard (Harbour Freight)",
    ]);
    expect(out.notes).toEqual([]);
  });

  it("says Not shown for an operations manager's hidden labour, with the page's reason", async () => {
    const out = await revenueMarginsRead(readCtx("ops_manager"), { month: "2026-11" }, deps);
    const yard = out.rows.find((r) => r.name.startsWith("Tin Can Yard"))!;
    expect(yard.labour).toBe(NOT_SHOWN);
    expect(yard.labourMargin).toBe(NOT_SHOWN);
    expect(yard.labourNotShownBecause).toEqual(["Fewer than 3 people: not shown"]);
    const gate = out.rows.find((r) => r.name.startsWith("Tin Can Gate"))!;
    expect(gate.labour).toBe("₦3,200,000.00");
    expect(gate.overheadShare).toBe(NOT_SHOWN);
    expect(out.total.labour).toBe(NOT_SHOWN);
    expect(out.notes[0]).toContain("Labour shows only as a site's total of 3 or more people");
  });

  it("never turns a hidden figure into ₦0, and without a viewer shows nothing (fail closed)", async () => {
    const admin = await revenueMarginsRead(
      readCtx("admin"),
      { month: "2026-11", by: "client" },
      deps,
    );
    for (const row of [admin.total, ...admin.rows]) {
      expect(row.labour).toBe(NOT_SHOWN);
      expect(row.labourMargin).toBe(NOT_SHOWN);
      expect(row.trueMargin).toBe(NOT_SHOWN);
    }
    expect(JSON.stringify(admin)).not.toContain("₦0.00");
    expect(admin.notes).toContain(
      "Pay is not shown to your role, so labour, overhead and the margins after them are not shown.",
    );
    seenAsked.length = 0;
    const none = await revenueMarginsRead(readCtx(null), {}, deps);
    expect(seenAsked).toEqual([{ revenue: false, labour: "none", costs: false, materials: false }]);
    expect(none.total.revenue).toBe(NOT_SHOWN);
  });

  it("reads this month by default and refuses a month that hasn't started", async () => {
    const out = await revenueMarginsRead(readCtx("owner"), {}, deps);
    expect(out.month).toBe("December 2026");
    expect(out.monthNotOver).toBe(true);
    await expect(revenueMarginsRead(readCtx("owner"), { month: "2027-01" }, deps)).rejects.toThrow(
      "January 2027 hasn't started yet",
    );
  });

  it("names contracts with their client and leaves no digits a filter would hide", async () => {
    const out = await revenueMarginsRead(
      readCtx("finance"),
      { month: "2026-11", by: "contract" },
      deps,
    );
    expect(out.rows.map((r) => r.name).sort()).toEqual([
      "Night guarding (Harbour Freight)",
      "Warehouse cleaning (Greenfield Foods)",
    ]);
    expect(cleanResult(out)).toEqual(json(out));
  });
});

describe("revenue.losers", () => {
  it("names the sites and clients losing money last month and why, deepest first", async () => {
    const out = await revenueLosersRead(readCtx("owner"), {}, deps);
    expect(out.month).toBe("November 2026");
    expect(out.sites.losingMoney.map((l) => [l.name, l.margin, l.judgedOn, l.why])).toEqual([
      [
        "Apapa Warehouse 1 (Greenfield Foods)",
        "-₦350,000.00",
        "true margin",
        ["Direct costs (₦450,000.00) and materials (₦250,000.00) take it below zero"],
      ],
      [
        "Tin Can Yard (Harbour Freight)",
        "-₦320,000.00",
        "true margin",
        ["Labour (₦1,350,000.00) is more than revenue (₦1,200,000.00)"],
      ],
    ]);
    expect(out.sites.judged).toBe(3);
    expect(out.clients.losingMoney.map((l) => l.name)).toEqual(["Greenfield Foods"]);
    expect(out.sites.notJudged).toEqual([]);
  });

  it("judges an operations manager on the margins they see, never on hidden labour", async () => {
    const out = await revenueLosersRead(readCtx("ops_manager"), { month: "2026-11" }, deps);
    expect(out.sites.losingMoney.map((l) => [l.name, l.judgedOn, l.margin])).toEqual([
      ["Apapa Warehouse 1 (Greenfield Foods)", "contribution margin", "-₦100,000.00"],
    ]);
    expect(out.sites.notJudged).toEqual([
      {
        why: "Labour not shown: Fewer than 3 people: not shown",
        count: 1,
        names: ["Tin Can Yard (Harbour Freight)"],
      },
    ]);
  });

  it("judges nothing for a role that sees no pay, and says so", async () => {
    const out = await revenueLosersRead(readCtx("admin"), { month: "2026-11" }, deps);
    expect(out.sites.losingMoney).toEqual([]);
    expect(out.sites.judged).toBe(0);
    expect(out.sites.notJudged).toEqual([
      {
        why: "Labour not shown",
        count: 3,
        names: [
          "Tin Can Gate (Harbour Freight)",
          "Tin Can Yard (Harbour Freight)",
          "Apapa Warehouse 1 (Greenfield Foods)",
        ],
      },
    ]);
  });

  it("never judges an office", async () => {
    const result = sampleMargins(seenFor("owner"), "2026-11-01", "2026-11-01");
    const office = [...NAMES.sites].find(([, s]) => s.office)![0];
    result.parts.push({ ...result.parts[0]!, siteId: office, contractId: null, clientId: null });
    const out = await revenueLosersRead(
      readCtx("owner"),
      { month: "2026-11" },
      { ...deps, load: async () => result },
    );
    expect(JSON.stringify(out.sites)).not.toContain("Head office");
  });
});

describe("revenue.trend", () => {
  it("gives six months for one client and the change worked out on the server", async () => {
    const out = await revenueTrendRead(
      readCtx("finance"),
      { month: "2026-11", client: "harbour freight" },
      deps,
    );
    expect(out.scope).toBe("Harbour Freight");
    expect(out.months.map((m) => [m.month, m.revenue])).toEqual([
      ["June 2026", "₦4,700,000.00"],
      ["July 2026", "₦4,900,000.00"],
      ["August 2026", "₦5,100,000.00"],
      ["September 2026", "₦5,300,000.00"],
      ["October 2026", "₦5,500,000.00"],
      ["November 2026", "₦5,700,000.00"],
    ]);
    expect(out.change?.revenue).toBe("up ₦1,000,000.00");
  });

  it("finds one site by name and asks which when a name fits several", async () => {
    const out = await revenueTrendRead(readCtx("owner"), { site: "Tin Can Yard" }, deps);
    expect(out.scope).toBe("Tin Can Yard (Harbour Freight)");
    expect(out.to).toBe("December 2026");
    const twins = sampleMargins(seenFor("owner"), "2026-07-01", "2026-12-01");
    twins.names = {
      ...twins.names,
      sites: new Map([
        [
          GATE,
          {
            name: "Apapa Warehouse 1",
            clientId: twins.names.sites.get(GATE)!.clientId,
            office: false,
          },
        ],
        [APAPA, twins.names.sites.get(APAPA)!],
        [YARD, twins.names.sites.get(YARD)!],
      ]),
    };
    await expect(
      revenueTrendRead(
        readCtx("owner"),
        { site: "Apapa Warehouse 1" },
        { ...deps, load: async () => twins },
      ),
    ).rejects.toThrow(
      "More than one site matches Apapa Warehouse 1: Apapa Warehouse 1 (Harbour Freight), Apapa Warehouse 1 (Greenfield Foods). Which one?",
    );
  });
});

describe("stock.low", () => {
  const STORE = "00000000-0000-4000-8000-00000000b001";
  const OLD = "00000000-0000-4000-8000-00000000b002";
  const stockDeps: StockLowDeps = {
    stores: async () => [
      { id: STORE, name: "Apapa store", siteId: APAPA, keeperMembershipId: null, status: "active" },
      { id: OLD, name: "Old store", siteId: APAPA, keeperMembershipId: null, status: "archived" },
    ],
    items: async () => [
      {
        id: "i1",
        name: "Bleach",
        unit: "litre",
        isEquipment: false,
        reorderLevelMilli: 5000n,
        categoryId: null,
        status: "active",
      },
      {
        id: "i2",
        name: "Mop head",
        unit: "piece",
        isEquipment: false,
        reorderLevelMilli: 4000n,
        categoryId: null,
        status: "active",
      },
      {
        id: "i3",
        name: "Gloves",
        unit: "pair",
        isEquipment: false,
        reorderLevelMilli: 0n,
        categoryId: null,
        status: "active",
      },
    ],
    onHand: async () => [
      {
        storeId: STORE,
        itemId: "i1",
        qtyMilli: 2500n,
        valueKobo: 200000n,
        lastMovedOn: "2026-11-20",
      },
      { storeId: STORE, itemId: "i2", qtyMilli: 0n, valueKobo: 0n, lastMovedOn: "2026-11-21" },
      { storeId: STORE, itemId: "i3", qtyMilli: 0n, valueKobo: 0n, lastMovedOn: "2026-11-21" },
      { storeId: OLD, itemId: "i1", qtyMilli: 0n, valueKobo: 0n, lastMovedOn: "2026-10-01" },
    ],
  };

  it("lists items at or below their level in active stores, out of stock first, no values", async () => {
    const out = await stockLowRead(readCtx("line_manager"), stockDeps);
    expect(out).toEqual({
      lowItems: 2,
      outOfStock: 1,
      rows: [
        {
          store: "Apapa store",
          item: "Mop head",
          onHand: "0 pcs",
          reorderLevel: "4 pcs",
          outOfStock: true,
        },
        {
          store: "Apapa store",
          item: "Bleach",
          onHand: "2.5 L",
          reorderLevel: "5 L",
          outOfStock: false,
        },
      ],
      more: 0,
    });
    expect(JSON.stringify(out)).not.toContain("₦");
  });
});

describe("the cards' name finding", () => {
  const sites = [
    {
      id: "a",
      name: "Apapa Warehouse 1",
      clientId: "c1",
      clientName: "Harbour Freight",
      office: false,
      active: true,
    },
    {
      id: "b",
      name: "Apapa Warehouse 1",
      clientId: "c2",
      clientName: "Greenfield Foods",
      office: false,
      active: true,
    },
    { id: "c", name: "Head office", clientId: null, clientName: null, office: true, active: true },
    {
      id: "d",
      name: "Old yard",
      clientId: "c1",
      clientName: "Harbour Freight",
      office: false,
      active: false,
    },
  ];

  it("asks which client's site when two share a name, and finds offices", () => {
    expect(findCardSite(sites, "Apapa Warehouse 1", "")).toBe(
      "2 sites are called Apapa Warehouse 1: Apapa Warehouse 1 (Harbour Freight) and Apapa Warehouse 1 (Greenfield Foods). Ask the person which client's.",
    );
    expect(findCardSite(sites, "apapa warehouse 1", "Greenfield Foods")).toMatchObject({ id: "b" });
    expect(findCardSite(sites, "Head office", "office")).toMatchObject({ id: "c" });
    expect(findCardSite(sites, "Old yard", "")).toBe(
      "No site is called Old yard. Ask the person which site.",
    );
  });

  it("reads naira as the person writes it, never a negative or a word", () => {
    expect(liraNairaToKobo("45,000")).toBe(4_500_000n);
    expect(liraNairaToKobo("₦45,000.50")).toBe(4_500_050n);
    expect(liraNairaToKobo("NGN 1200")).toBe(120_000n);
    expect(liraNairaToKobo("forty")).toBeNull();
  });
});

describe("recorded revenue replays match the reads", () => {
  const recordings = JSON.parse(
    readFileSync(join(process.cwd(), "fixtures/lira/recordings/revenue.json"), "utf8"),
  ) as Record<
    string,
    { role: ManagerRole; toolResults?: Record<string, unknown>; steps: unknown[] }
  >;
  const READS = {
    "revenue.margins": revenueMarginsRead,
    "revenue.losers": revenueLosersRead,
    "revenue.trend": revenueTrendRead,
  } as const;

  it("records exactly what each read gives the role for the sample company", async () => {
    let checked = 0;
    for (const [id, rec] of Object.entries(recordings)) {
      for (const [name, recorded] of Object.entries(rec.toolResults ?? {})) {
        if (!(name in READS)) continue;
        const call = (rec.steps as { toolCalls?: { tool: string; input: unknown }[] }[])
          .flatMap((s) => s.toolCalls ?? [])
          .find((c) => c.tool === name);
        expect(call, `${id}: ${name} is called`).toBeDefined();
        const read = READS[name as keyof typeof READS];
        const out = await read(readCtx(rec.role), call!.input as never, deps);
        expect(recorded, `${id}: ${name}`).toEqual(json(out));
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(5);
  });
});

describe("the cards' prepare and Confirm checks", () => {
  type Row = Record<string, unknown>;
  const today = lagosToday();
  function db(tables: Record<string, Row[]>) {
    return {
      rpc: async (fn: string) => ({ data: tables[fn] ?? [], error: null }),
      from(table: string) {
        let rows = tables[table] ?? [];
        const b: Record<string, unknown> = {};
        for (const m of ["select", "limit", "order", "in", "not", "lte", "lt"]) b[m] = () => b;
        b.eq = (c: string, v: unknown) => {
          rows = rows.filter((r) => !(c in r) || r[c] === v);
          return b;
        };
        b.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
        b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(res, rej);
        return b;
      },
    } as unknown as MutationContext["supabase"];
  }
  const TABLES: Record<string, Row[]> = {
    organisations: [{ timezone: "Africa/Lagos" }],
    cost_categories: [
      {
        id: "00000000-0000-4000-8000-00000000c071",
        name: "Transport to site",
        kind: "direct",
        status: "active",
      },
      {
        id: "00000000-0000-4000-8000-00000000c074",
        name: "Office rent",
        kind: "overhead",
        status: "active",
      },
    ],
    clients: [{ id: "c2", name: "Greenfield Foods", status: "active" }],
    sites: [
      { id: APAPA, name: "Apapa Warehouse 1", client_id: "c2", kind: "client", status: "active" },
    ],
    contracts: [],
    cost_entries: [],
    stores: [
      {
        id: "s1",
        name: "Apapa store",
        site_id: APAPA,
        keeper_membership_id: null,
        status: "active",
      },
    ],
    items: [{ id: "i1", name: "Bleach", unit: "litre", is_equipment: false, status: "active" }],
    stock_on_hand: [{ store_id: "s1", item_id: "i1", qty_milli: "10000", value_kobo: "800000" }],
  };
  const ctx = {
    supabase: db(TABLES),
    userId: USER,
    organisationId: ORG,
    role: "owner" as const,
    modules: ALL_MODULES_ON,
    businessType: "workforce" as const,
  };
  const prepare = (name: string, raw: Record<string, unknown>) =>
    LIRA_CARDS[name]!.prepare!(ctx as never, raw);

  it("logs a cost today or earlier, on a category that fits what it is for", async () => {
    await expect(
      prepare("costs.log", {
        category: "Transport to site",
        amount: "45,000",
        date: "2999-01-01",
        site: "Apapa Warehouse 1",
      }),
    ).resolves.toBe("A cost is logged once it is spent: today or earlier, never ahead.");
    await expect(
      prepare("costs.log", {
        category: "Office rent",
        amount: "300000",
        site: "Apapa Warehouse 1",
      }),
    ).resolves.toContain("Office rent is an overhead category");
    await expect(
      prepare("costs.log", {
        category: "Transport to site",
        amount: "-5",
        site: "Apapa Warehouse 1",
      }),
    ).resolves.toBe("Say the amount in naira, above ₦0, like 45000.");
    await expect(
      prepare("costs.log", {
        category: "Transport to site",
        amount: "45000",
        site: "Apapa Warehouse 1",
      }),
    ).resolves.toMatchObject({
      amount: "45000.00",
      entryDate: today,
      schedule: "one_off",
      tagKind: "site",
      tagId: APAPA,
      rebillable: "",
      description: "Transport to site",
    });
  });

  it("issues only what the store holds, never with an override", async () => {
    await expect(
      prepare("stock.issue", {
        store: "Apapa store",
        item: "Bleach",
        quantity: "20",
        site: "Apapa Warehouse 1",
      }),
    ).resolves.toContain("Apapa store has 10 L of Bleach on hand, less than 20 L.");
    await expect(
      prepare("stock.issue", {
        store: "Apapa store",
        item: "Bleach",
        quantity: "2.5",
        site: "Apapa Warehouse 1",
      }),
    ).resolves.toEqual({
      storeId: "s1",
      itemId: "i1",
      kind: "issue",
      quantity: "2.5",
      movementDate: today,
      siteId: APAPA,
      override: "",
    });
  });

  it("refuses at Confirm whatever the stored input says: override, another kind, a receipt", async () => {
    const issue = LIRA_CARDS["stock.issue"]!.spec;
    const base = {
      storeId: "s1",
      itemId: "i1",
      kind: "issue",
      quantity: 2500n,
      movementDate: today,
      siteId: APAPA,
      toStoreId: null,
      total: null,
      supplier: null,
      direction: null,
      reason: null,
      override: false,
    };
    const run = (spec: typeof issue, data: unknown) => spec.run({ ...ctx, data } as never);
    await expect(run(issue, { ...base, override: true })).rejects.toThrow("never issues below");
    await expect(run(issue, { ...base, kind: "purchase" })).rejects.toThrow(
      "Lira only issues stock to a site",
    );
    await expect(run(issue, { ...base, siteId: null })).rejects.toThrow(
      "Lira only issues stock to a site",
    );
    const cost = LIRA_CARDS["costs.log"]!.spec;
    const costData = {
      categoryId: "00000000-0000-4000-8000-00000000c071",
      amount: 4_500_000n,
      entryDate: today,
      schedule: "one_off",
      endMonth: null,
      spreadMonths: null,
      tagKind: "site",
      tagId: APAPA,
      rebillable: false,
      description: "Bus hire",
      fileId: null,
    };
    await expect(run(cost, { ...costData, fileId: "f1" })).rejects.toThrow(
      "can't attach a receipt",
    );
    await expect(run(cost, { ...costData, tagKind: "worker" })).rejects.toThrow(
      "doesn't tag a cost to a person",
    );
    await expect(run(cost, { ...costData, entryDate: "2999-01-01" })).rejects.toThrow(
      "today or earlier",
    );
  });
});
