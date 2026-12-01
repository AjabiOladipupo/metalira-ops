/**
 * Slice 6.1: the unbilled queue (src/lib/billing/unbilled.ts) and the engine adapter it prices
 * with until 6.0 merges (src/lib/billing/engine-contract.ts). The accept line in numbers: with
 * the golden October shifts approved, "Up to 31 October" gives Coastline ₦597,500, Marina
 * ₦418,000 and Greenfield ₦396,000 before VAT, and Greenfield's night shifts with no rate line
 * are held out, not priced.
 */
import { describe, expect, it } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
import {
  billingPeriods,
  invoiceTotals,
  priceFixedPeriod,
  priceWorkUnits,
  prorateMonth,
  type EngineRateCard,
  type PricedLine,
} from "@/lib/billing/engine-contract";
import {
  buildUnbilledQueue,
  defaultUpTo,
  estimatePending,
  periodChoices,
  type UnbilledInputs,
} from "@/lib/billing/unbilled";
import { parseNairaToKobo } from "@/lib/money";

import { goldenInputs, IDS } from "./golden-unbilled";

const kobo = (naira: number) => parseNairaToKobo(String(naira));

describe("unbilled queue: the golden October work (6.1 accept line)", () => {
  const queue = buildUnbilledQueue(goldenInputs(), { upTo: "2026-10-31", billToToday: false });
  const byName = (name: string) => queue.clients.find((c) => c.clientName === name)!;

  it("prices each client at its rate card, before VAT, to the kobo", () => {
    const expected: Record<string, string> = {
      Coastline: "Coastline Logistics",
      Marina: "Marina Towers",
      Greenfield: "Greenfield Estates",
    };
    for (const invoice of golden.invoices) {
      const client = byName(expected[invoice.client]!);
      expect(client.subtotalKobo, invoice.client).toBe(kobo(invoice.subtotal));
      expect(client.vatKobo, invoice.client).toBe(kobo(invoice.vat));
      expect(client.totalKobo, invoice.client).toBe(kobo(invoice.total));
      expect(client.invoiceCount, invoice.client).toBe(1);
    }
    expect(queue.subtotalKobo).toBe(kobo(597_500 + 418_000 + 396_000));
    expect(queue.invoiceCount).toBe(3);
  });

  it("splits Coastline into day, night and night overtime lines (the plan's worked check)", () => {
    const draft = byName("Coastline Logistics").contracts[0]!.drafts[0]!;
    const lines = Object.fromEntries(
      draft.lines.map((l) => [`${l.unit}:${l.unitRateKobo}`, l] as const),
    );
    expect(lines["shift:1250000"]?.amountKobo).toBe(27_500_000n);
    expect(lines["shift:1250000"]?.quantity).toBe("22");
    expect(lines["shift:1500000"]?.amountKobo).toBe(30_000_000n);
    expect(lines["overtime_hour:187500"]?.amountKobo).toBe(2_250_000n);
    expect(lines["overtime_hour:187500"]?.quantity).toBe("12 h");
    expect(draft.totals.expectedWhtKobo).toBe(1_195_000n);
    expect(draft.totals.expectedReceipts).toEqual([
      { pattern: "full", amountKobo: 64_231_250n },
      { pattern: "less_wht", amountKobo: 63_036_250n },
    ]);
    expect(draft.lines.find((l) => l.unit === "shift")?.description).toBe(
      "Guard · Day shifts, 1–31 Oct 2026 · Apapa Warehouse 3",
    );
    expect(draft.lines.find((l) => l.unit === "shift")?.sourceSummary).toBe("22 approved shifts");
  });

  it("bills hours by the minute, rounded once per line", () => {
    const line = byName("Marina Towers").contracts[0]!.drafts[0]!.lines[0]!;
    expect(line.unit).toBe("hour");
    expect(line.quantity).toBe("152 h");
    expect(line.amountKobo).toBe(41_800_000n);
  });

  it("holds out units with no rate line and lists them, never priced", () => {
    const greenfield = byName("Greenfield Estates").contracts[0]!;
    expect(greenfield.heldOut).toHaveLength(1);
    expect(greenfield.heldOut[0]).toMatchObject({
      reason: "no_rate_line",
      label: "Guard · Night",
      unit: "shift",
      count: 2,
      dates: ["2026-10-14", "2026-10-15"],
    });
    const priced = greenfield.drafts.flatMap((d) => d.lines.flatMap((l) => l.sources));
    for (const id of greenfield.heldOut[0]!.workUnitIds) {
      expect(priced.some((s) => s.kind === "work_unit" && s.workUnitId === id)).toBe(false);
    }
    expect(queue.heldOutCount).toBe(2);
  });

  it("ages a card from the end of its oldest period", () => {
    expect(byName("Coastline Logistics").ageDays).toBe(12);
  });
});

describe("grouping per contract and period", () => {
  it("makes one draft per contract per ended period, and leaves a running period out", () => {
    const inputs = goldenInputs();
    // A November day on Coastline: November hasn't ended on 12 Nov.
    inputs.units.push({
      ...inputs.units[0]!,
      id: "00000000-0000-4000-8000-000000009001",
      workDate: "2026-11-03",
    });
    // A September day on Coastline: its own draft.
    inputs.units.push({
      ...inputs.units[0]!,
      id: "00000000-0000-4000-8000-000000009002",
      workDate: "2026-09-30",
    });
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-11-12", billToToday: false });
    const coastline = queue.clients.find((c) => c.clientId === IDS.coastline)!;
    const periods = coastline.contracts[0]!.drafts.map((d) => d.periodLabel);
    expect(periods).toEqual(["1–30 Sep 2026", "1–31 Oct 2026"]);
    expect(coastline.invoiceCount).toBe(2);

    const early = buildUnbilledQueue(inputs, { upTo: "2026-11-12", billToToday: true });
    const withNov = early.clients.find((c) => c.clientId === IDS.coastline)!;
    expect(withNov.contracts[0]!.drafts.map((d) => d.periodLabel)).toEqual([
      "1–30 Sep 2026",
      "1–31 Oct 2026",
      "1–12 Nov 2026",
    ]);
  });

  it("keeps a client whose only work is held out, with nothing to draft", () => {
    const inputs = goldenInputs();
    inputs.units = inputs.units.filter((u) => u.contractId !== IDS.gContract || u.band === "Night");
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    const greenfield = queue.clients.find((c) => c.clientId === IDS.greenfield)!;
    expect(greenfield.invoiceCount).toBe(0);
    expect(greenfield.subtotalKobo).toBe(0n);
    expect(greenfield.contracts[0]!.heldOut[0]?.count).toBe(2);
  });

  it("filters nothing it shouldn't: an empty read is an empty queue", () => {
    const inputs: UnbilledInputs = { ...goldenInputs(), units: [], pending: [] };
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    expect(queue.clients).toEqual([]);
    expect(queue.totalKobo).toBe(0n);
  });

  it("charges no VAT on a contract without it", () => {
    const inputs = goldenInputs();
    inputs.contracts = inputs.contracts.map((c) => ({ ...c, vatApplies: false }));
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    expect(queue.vatKobo).toBe(0n);
    expect(queue.totalKobo).toBe(queue.subtotalKobo);
  });

  it("prices recorded jobs at the job rate × quantity", () => {
    const inputs = goldenInputs();
    const contractId = "00000000-0000-4000-8000-000000000099";
    inputs.contracts.push({
      ...inputs.contracts[0]!,
      id: contractId,
      clientId: "00000000-0000-4000-8000-000000000098",
      clientName: "Hubspace NG",
      type: "per_job",
      billingFrequency: "on_completion",
      sites: [{ id: IDS.cSite, name: "Yaba Tech Hub" }],
    });
    inputs.rateCards.push({
      id: "00000000-0000-4000-8000-000000000097",
      contractId,
      effectiveFrom: "2026-09-01",
      effectiveTo: null,
      lines: [
        {
          id: "00000000-0000-4000-8000-000000000096",
          role: "Deep clean",
          band: "standard",
          unit: "job",
          rateKobo: 21_600_000n,
          otRateKobo: null,
          serviceType: "services",
          whtRateBps: 200,
        },
      ],
    });
    for (const [n, quantity] of [
      [1, 4],
      [2, 2],
    ] as const) {
      inputs.units.push({
        id: `00000000-0000-4000-8000-00000000800${n}`,
        contractId,
        siteId: IDS.cSite,
        kind: "job",
        workDate: `2026-11-0${n}`,
        unit: "job",
        quantityMinutes: 0,
        otMinutes: 0,
        quantity,
        role: "deep  CLEAN",
        band: "Standard",
      });
    }
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-11-12", billToToday: false });
    const hub = queue.clients.find((c) => c.clientName === "Hubspace NG")!;
    const line = hub.contracts[0]!.drafts[0]!.lines[0]!;
    expect(line.quantity).toBe("6");
    expect(line.amountKobo).toBe(129_600_000n);
    expect(line.sourceSummary).toBe("2 recorded jobs");
  });
});

describe("the pending-days estimate (never stored)", () => {
  it("values pending days at today's rate card and counts the ones with no rate", () => {
    const inputs = goldenInputs();
    inputs.pending = [
      // 3 Coastline nights (₦15,000 each) with 1 h overtime on one (₦1,875).
      ...[1, 2, 3].map((d) => ({
        contractId: IDS.cContract,
        siteId: IDS.cSite,
        role: "Guard",
        band: "Night",
        unit: "shift" as const,
        workDate: `2026-10-2${d}`,
        workedMinutes: 720,
        otMinutes: d === 1 ? 60 : 0,
      })),
      // 90 Marina minutes (₦4,125).
      {
        contractId: IDS.mContract,
        siteId: IDS.mSite,
        role: "Cleaner",
        band: "standard",
        unit: "hour" as const,
        workDate: "2026-10-22",
        workedMinutes: 90,
        otMinutes: 0,
      },
      // A Greenfield night: no rate.
      {
        contractId: IDS.gContract,
        siteId: IDS.gSite,
        role: "Guard",
        band: "Night",
        unit: "shift" as const,
        workDate: "2026-10-22",
        workedMinutes: 720,
        otMinutes: 0,
      },
    ];
    const estimate = estimatePending(inputs);
    expect(estimate).toEqual({
      days: 5,
      estimateKobo: 4_500_000n + 187_500n + 412_500n,
      unpricedDays: 1,
    });
    // The queue's own totals don't include it.
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    expect(queue.subtotalKobo).toBe(kobo(597_500 + 418_000 + 396_000));
    expect(queue.pending.estimateKobo).toBe(estimate.estimateKobo);
  });
});

describe("engine adapter (stands in for 6.0 until it merges)", () => {
  it("gives monthly, weekly, fortnightly and on-completion periods, clamped to go-live and end", () => {
    const base = { goLiveDate: "2026-10-14", endDate: null };
    expect(billingPeriods({ ...base, billingFrequency: "monthly" }, "2026-11-30")).toEqual([
      { from: "2026-10-14", to: "2026-10-31" },
      { from: "2026-11-01", to: "2026-11-30" },
    ]);
    // 14 Oct 2026 is a Wednesday; weeks run Monday to Sunday.
    expect(billingPeriods({ ...base, billingFrequency: "weekly" }, "2026-10-27")).toEqual([
      { from: "2026-10-14", to: "2026-10-18" },
      { from: "2026-10-19", to: "2026-10-25" },
    ]);
    expect(billingPeriods({ ...base, billingFrequency: "fortnightly" }, "2026-11-10")).toEqual([
      { from: "2026-10-14", to: "2026-10-27" },
      { from: "2026-10-28", to: "2026-11-10" },
    ]);
    expect(billingPeriods({ ...base, billingFrequency: "on_completion" }, "2026-11-10")).toEqual([
      { from: "2026-10-14", to: "2026-11-10" },
    ]);
    expect(
      billingPeriods(
        { goLiveDate: "2026-10-14", endDate: "2026-11-20", billingFrequency: "monthly" },
        "2026-11-25",
      ),
    ).toEqual([
      { from: "2026-10-14", to: "2026-10-31" },
      { from: "2026-11-01", to: "2026-11-20" },
    ]);
  });

  it("prorates a fixed month by calendar days and splits at a rate change", () => {
    expect(prorateMonth(30_000_000n, 18, 31)).toBe(17_419_355n);
    expect(prorateMonth(30_000_000n, 31, 31)).toBe(30_000_000n);
    const cards: EngineRateCard[] = [
      {
        id: "a",
        effectiveFrom: "2026-10-14",
        effectiveTo: "2026-10-19",
        lines: [
          {
            id: "la",
            role: "Facility management",
            band: "standard",
            unit: "month",
            rateKobo: 31_000_000n,
            otRateKobo: null,
            serviceType: "services",
            whtRateBps: 200,
          },
        ],
      },
      {
        id: "b",
        effectiveFrom: "2026-10-20",
        effectiveTo: null,
        lines: [
          {
            id: "lb",
            role: "Facility management",
            band: "standard",
            unit: "month",
            rateKobo: 62_000_000n,
            otRateKobo: null,
            serviceType: "services",
            whtRateBps: 200,
          },
        ],
      },
    ];
    const priced = priceFixedPeriod(
      { id: "c", goLiveDate: "2026-10-14", endDate: null },
      cards,
      { from: "2026-10-14", to: "2026-10-31" },
      "Head site",
    );
    // 6 days at ₦310,000 a month and 12 days at ₦620,000, of 31.
    expect(priced.lines.map((l) => l.amountKobo)).toEqual([6_000_000n, 24_000_000n]);
    expect(priced.gaps).toEqual([]);
  });

  it("bills no overtime without an overtime rate, and flags it", () => {
    const card: EngineRateCard = {
      id: "card",
      effectiveFrom: "2026-01-01",
      effectiveTo: null,
      lines: [
        {
          id: "line",
          role: "Guard",
          band: "standard",
          unit: "shift",
          rateKobo: 1_000_000n,
          otRateKobo: null,
          serviceType: "services",
          whtRateBps: 200,
        },
      ],
    };
    const result = priceWorkUnits(
      [
        {
          id: "u1",
          siteId: "s",
          kind: "shift_post",
          workDate: "2026-10-02",
          unit: "shift",
          quantityMinutes: 480,
          otMinutes: 90,
          quantity: null,
          role: "Guard",
          band: "standard",
        },
      ],
      [card],
      { endDate: null },
      { from: "2026-10-01", to: "2026-10-31" },
      () => "Site",
    );
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]!.amountKobo).toBe(1_000_000n);
    expect(result.heldOut).toEqual([{ workUnitId: "u1", reason: "no_ot_rate" }]);
  });

  it("rounds VAT once per invoice and WHT once per line", () => {
    const line = (amount: bigint, bps: number): PricedLine => ({
      description: "x",
      sourceSummary: "x",
      rateLineId: null,
      rateCardId: null,
      unit: "shift",
      quantity: "1",
      unitRateKobo: amount,
      amountKobo: amount,
      vatable: true,
      serviceType: "services",
      whtRateBps: bps,
      expectedWhtKobo: (amount * BigInt(bps) + 5_000n) / 10_000n,
      sources: [],
    });
    // ₦900,000 at 2% and ₦100,000 at 5% = ₦23,000 WHT (the facility-management split).
    const totals = invoiceTotals(
      [line(90_000_000n, 200), line(10_000_000n, 500)],
      { applies: true, rateBps: 750 },
      { deductsWht: "expected", withholdsVat: true },
    );
    expect(totals.expectedWhtKobo).toBe(2_300_000n);
    expect(totals.vatKobo).toBe(7_500_000n);
    expect(totals.expectedReceipts.map((r) => r.pattern)).toEqual([
      "full",
      "less_wht",
      "less_wht_and_vat",
    ]);
    const none = invoiceTotals(
      [line(90_000_000n, 200)],
      { applies: true, rateBps: 750 },
      { deductsWht: "not_deducted", withholdsVat: false },
    );
    expect(none.expectedWhtKobo).toBe(0n);
    expect(none.expectedReceipts).toHaveLength(1);
  });
});

describe("period picker", () => {
  it("offers month ends and mid-months that have passed, newest first", () => {
    expect(periodChoices("2026-11-12", 4)).toEqual([
      { value: "2026-10-31", label: "Up to 31 October" },
      { value: "2026-10-15", label: "Up to 15 October" },
      { value: "2026-09-30", label: "Up to 30 September" },
      { value: "2026-09-15", label: "Up to 15 September" },
    ]);
    expect(periodChoices("2026-11-20", 2)).toEqual([
      { value: "2026-11-15", label: "Up to 15 November" },
      { value: "2026-10-31", label: "Up to 31 October" },
    ]);
    expect(defaultUpTo("2026-11-12")).toBe("2026-10-31");
    expect(defaultUpTo("2027-01-05")).toBe("2026-12-31");
  });
});
