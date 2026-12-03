/**
 * Slice 6.1: the unbilled queue (src/lib/billing/unbilled.ts), priced by the slice 6.0 engine. The accept line in numbers: with
 * the golden October shifts approved, "Up to 31 October" gives Coastline ₦597,500, Marina
 * ₦418,000 and Greenfield ₦396,000 before VAT, and Greenfield's night shifts with no rate line
 * are held out, not priced.
 */
import { describe, expect, it } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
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
    expect(line.quantity).toBe("9,120 min");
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
          currency: "NGN",
          otMultiplierBps: null,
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
      // 3 Coastline nights (₦15,000 each) with 1 h overtime between them (₦1,875).
      {
        contractId: IDS.cContract,
        siteId: IDS.cSite,
        role: "Guard",
        band: "Night",
        unit: "shift",
        days: 3,
        daysWithMinutes: 3,
        workedMinutes: 2160,
        otMinutes: 60,
      },
      // 90 Marina minutes (₦4,125).
      {
        contractId: IDS.mContract,
        siteId: IDS.mSite,
        role: "Cleaner",
        band: "standard",
        unit: "hour",
        days: 1,
        daysWithMinutes: 1,
        workedMinutes: 90,
        otMinutes: 0,
      },
      // A Greenfield night: no rate.
      {
        contractId: IDS.gContract,
        siteId: IDS.gSite,
        role: "Guard",
        band: "Night",
        unit: "shift",
        days: 1,
        daysWithMinutes: 1,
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

describe("money review fixes", () => {
  it("lists work before go-live or after the contract's end as held out, never drops it", () => {
    const inputs = goldenInputs();
    inputs.contracts = inputs.contracts.map((c) =>
      c.id === IDS.mContract ? { ...c, goLiveDate: "2026-10-05", endDate: "2026-10-28" } : c,
    );
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    const marina = queue.clients.find((c) => c.clientId === IDS.marina)!.contracts[0]!;
    const reasons = Object.fromEntries(marina.heldOut.map((g) => [g.reason, g.count]));
    // Marina's 19 days run 1 to 19 Oct: 4 before go-live; none after the 28th.
    expect(reasons).toEqual({ before_go_live: 4 });
    expect(marina.drafts[0]!.lines[0]!.amountKobo).toBe((15n * 480n * 275_000n) / 60n);
    // Greenfield's 33 days wrap to 1 and 2 Oct; after an end on 1 Oct, 31 of them are held out.
    const ended = goldenInputs();
    ended.contracts = ended.contracts.map((c) =>
      c.id === IDS.gContract ? { ...c, endDate: "2026-10-01" } : c,
    );
    const g = buildUnbilledQueue(ended, { upTo: "2026-10-31", billToToday: false }).clients.find(
      (c) => c.clientId === IDS.greenfield,
    )!.contracts[0]!;
    expect(
      g.heldOut.find((h) => h.reason === "after_contract_end" && h.label === "Guard · Day")?.count,
    ).toBe(31);
  });

  it("splits a rate change inside the period into lines with their own dates", () => {
    const inputs = goldenInputs();
    const card = inputs.rateCards.find((c) => c.id === IDS.gCard)!;
    inputs.rateCards = [
      ...inputs.rateCards.filter((c) => c.id !== IDS.gCard),
      { ...card, effectiveTo: "2026-10-15" },
      {
        ...card,
        id: "00000000-0000-4000-8000-000000000777",
        effectiveFrom: "2026-10-16",
        effectiveTo: null,
        lines: card.lines.map((l) => ({
          ...l,
          id: "00000000-0000-4000-8000-000000000778",
          rateKobo: 1_300_000n,
        })),
      },
    ];
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    const lines = queue.clients.find((c) => c.clientId === IDS.greenfield)!.contracts[0]!.drafts[0]!
      .lines;
    expect(lines.map((l) => l.description)).toEqual([
      "Guard · Day shifts, 1–15 Oct 2026 · Lekki Gate B",
      "Guard · Day shifts, 16–31 Oct 2026 · Lekki Gate B",
    ]);
    // Days 1-15 plus the 2 wrapped (1, 2 Oct) at ₦12,000; days 16-31 at ₦13,000.
    expect(lines.map((l) => l.amountKobo)).toEqual([17n * 1_200_000n, 16n * 1_300_000n]);
  });

  it("ages work billed on completion from the oldest work, not the chosen day", () => {
    const inputs = goldenInputs();
    inputs.contracts = inputs.contracts.map((c) =>
      c.id === IDS.cContract ? { ...c, billingFrequency: "on_completion" as const } : c,
    );
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-11-12", billToToday: false });
    expect(queue.clients.find((c) => c.clientId === IDS.coastline)!.ageDays).toBe(42);
  });

  it("skips fixed-monthly days already billed", () => {
    const inputs = goldenInputs();
    const contractId = "00000000-0000-4000-8000-000000000555";
    inputs.contracts.push({
      ...inputs.contracts[0]!,
      id: contractId,
      clientId: "00000000-0000-4000-8000-000000000556",
      clientName: "Facility Co",
      type: "fixed_monthly",
      goLiveDate: "2026-10-01",
      billedRanges: [{ from: "2026-10-01", to: "2026-10-15" }],
    });
    inputs.rateCards.push({
      id: "00000000-0000-4000-8000-000000000557",
      contractId,
      effectiveFrom: "2026-10-01",
      effectiveTo: null,
      lines: [
        {
          id: "00000000-0000-4000-8000-000000000558",
          role: "Facility management",
          band: "standard",
          unit: "month",
          rateKobo: 31_000_000n,
          otRateKobo: null,
          currency: "NGN",
          otMultiplierBps: null,
          serviceType: "services",
          whtRateBps: 200,
        },
      ],
    });
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    const lines = queue.clients.find((c) => c.clientName === "Facility Co")!.contracts[0]!
      .drafts[0]!.lines;
    expect(lines).toHaveLength(1);
    expect(lines[0]!.sources).toEqual([
      { kind: "fixed_period", contractId, from: "2026-10-16", to: "2026-10-31" },
    ]);
    expect(lines[0]!.amountKobo).toBe(16_000_000n);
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

describe("money re-review fixes (engine switch)", () => {
  it("holds out a day over 24 hours instead of failing the queue", () => {
    const inputs = goldenInputs();
    const bad = { ...inputs.units[0]!, id: "00000000-0000-4000-8000-000000009101" };
    bad.quantityMinutes = 900;
    bad.otMinutes = 600;
    inputs.units.push(bad);
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    const coastline = queue.clients.find((c) => c.clientId === IDS.coastline)!;
    expect(coastline.subtotalKobo).toBe(kobo(597_500));
    expect(coastline.contracts[0]!.heldOut).toEqual([
      expect.objectContaining({ reason: "minutes_over_a_day", count: 1 }),
    ]);
  });

  it("bills an overtime-only day as its overtime, never a whole shift", () => {
    const inputs = goldenInputs();
    inputs.units.push({
      ...inputs.units[0]!,
      id: "00000000-0000-4000-8000-000000009102",
      band: "Night",
      quantityMinutes: 0,
      otMinutes: 60,
    });
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    // ₦597,500 + 1 h overtime at ₦1,875; no extra night shift.
    expect(queue.clients.find((c) => c.clientId === IDS.coastline)!.subtotalKobo).toBe(
      kobo(599_375),
    );
  });

  it("holds out an overtime-only day on a line with no overtime rate", () => {
    const inputs = goldenInputs();
    inputs.units.push({
      ...inputs.units[0]!,
      id: "00000000-0000-4000-8000-000000009103",
      quantityMinutes: 0,
      otMinutes: 60,
    });
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    const coastline = queue.clients.find((c) => c.clientId === IDS.coastline)!;
    expect(coastline.subtotalKobo).toBe(kobo(597_500));
    expect(coastline.contracts[0]!.heldOut).toEqual([
      expect.objectContaining({ reason: "overtime_only_no_rate", count: 1 }),
    ]);
  });

  it("holds out a shift with no normal and no overtime minutes (slice 6.10)", () => {
    const inputs = goldenInputs();
    inputs.units.push({
      ...inputs.units[0]!,
      id: "00000000-0000-4000-8000-000000009104",
      quantityMinutes: 0,
      otMinutes: 0,
    });
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    const coastline = queue.clients.find((c) => c.clientId === IDS.coastline)!;
    expect(coastline.subtotalKobo).toBe(kobo(597_500));
    expect(coastline.contracts[0]!.heldOut).toEqual([
      expect.objectContaining({ reason: "no_minutes", count: 1 }),
    ]);
  });

  it("lists fixed-monthly days whose rate card has no month line", () => {
    const inputs = goldenInputs();
    const contractId = "00000000-0000-4000-8000-000000000655";
    inputs.contracts.push({
      ...inputs.contracts[0]!,
      id: contractId,
      clientId: "00000000-0000-4000-8000-000000000656",
      clientName: "Visits Only Co",
      type: "fixed_monthly",
      goLiveDate: "2026-10-01",
    });
    inputs.rateCards.push({
      id: "00000000-0000-4000-8000-000000000657",
      contractId,
      effectiveFrom: "2026-10-01",
      effectiveTo: null,
      lines: [
        {
          id: "00000000-0000-4000-8000-000000000658",
          role: "Patrol",
          band: "standard",
          unit: "visit",
          rateKobo: 500_000n,
          currency: "NGN",
          otRateKobo: null,
          otMultiplierBps: null,
          serviceType: "services",
          whtRateBps: 200,
        },
      ],
    });
    const queue = buildUnbilledQueue(inputs, { upTo: "2026-10-31", billToToday: false });
    const contract = queue.clients.find((c) => c.clientName === "Visits Only Co")!.contracts[0]!;
    expect(contract.drafts).toEqual([]);
    expect(contract.rateGaps).toEqual([{ from: "2026-10-01", to: "2026-10-31" }]);
  });
});
