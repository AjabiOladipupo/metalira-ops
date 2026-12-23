/**
 * Slice 13.7: work before its rates are agreed (src/lib/billing/waiting-rates.ts). The preview of
 * agreed prices is exactly what Ready to bill shows once they are saved, and until then the queue
 * holds the days with no amount at all.
 */
import { describe, expect, it } from "vitest";

import { buildUnbilledQueue, type UnbilledInputs } from "@/lib/billing/unbilled";
import {
  lessRanges,
  previewAgreedRates,
  pricesNeeded,
  waitingForRates,
  waitingText,
} from "@/lib/billing/waiting-rates";
import { summariseQueue } from "@/server/business/invoicing/unbilled";

import { goldenInputs } from "./golden-unbilled";

const golden = goldenInputs();
const coastline = golden.contracts.find((c) => c.clientName === "Coastline Logistics")!;
const cards = golden.rateCards.filter((r) => r.contractId === coastline.id);
/** Coastline with no rate card, the others as they were. */
const waiting: UnbilledInputs = {
  ...golden,
  rateCards: golden.rateCards.filter((r) => r.contractId !== coastline.id),
};
const options = { upTo: "2026-10-31", billToToday: false };

describe("work with no agreed price", () => {
  it("is counted in days, never priced, and the other clients are untouched", () => {
    const queue = buildUnbilledQueue(waiting, options);
    const mine = queue.clients.find((c) => c.clientId === coastline.clientId)!;
    expect(mine).toMatchObject({ invoiceCount: 0, subtotalKobo: 0n });
    expect(mine.contracts[0]).toMatchObject({ ratesAgreed: false, drafts: [] });
    const [w] = waitingForRates(waiting);
    expect(w).toMatchObject({ contractId: coastline.id, days: 42, monthly: false });
    expect(waitingText(w!)).toMatch(/^42 days since 1 Oct 2026/);
    // What Lira is given: days under their own name, and no ₦0 client beside the priced ones.
    const read = summariseQueue(queue);
    expect(read.noRateAgreedYet).toEqual([
      expect.objectContaining({ client: "Coastline Logistics", approvedDaysWaiting: 42 }),
    ]);
    expect(read.clients.map((c) => c.client)).not.toContain("Coastline Logistics");
    expect(read.clients.every((c) => c.subtotalKobo !== "0" || c.heldOutWorkUnits > 0)).toBe(true);
  });

  it("previews agreed prices to the kobo of the queue they then make", () => {
    const versions = cards.map((c) => ({ effectiveFrom: coastline.goLiveDate, lines: c.lines }));
    const preview = previewAgreedRates({ ...waiting, today: "2026-10-31" }, coastline.id, versions);
    const after = buildUnbilledQueue(golden, options).clients.find(
      (c) => c.clientId === coastline.clientId,
    )!;
    expect(preview.subtotalKobo).toBe(after.subtotalKobo);
    expect(preview.vatKobo).toBe(after.vatKobo);
    expect(preview.drafts.flatMap((d) => d.lines.map((l) => l.amountKobo))).toEqual(
      after.contracts[0]!.drafts.flatMap((d) => d.lines.map((l) => l.amountKobo)),
    );
    expect(preview.gap).toBeNull();
    const late = previewAgreedRates({ ...waiting, today: "2026-10-31" }, coastline.id, [
      { effectiveFrom: "2026-10-11", lines: cards[0]!.lines },
    ]);
    expect(late.gap).toEqual({ from: coastline.goLiveDate, to: "2026-10-10" });
    expect(late.subtotalKobo).toBeLessThan(preview.subtotalKobo);
  });

  it("counts a monthly contract in calendar days, less those written off", () => {
    const monthly: UnbilledInputs = {
      ...waiting,
      today: "2026-10-31",
      contracts: [
        {
          ...coastline,
          type: "fixed_monthly",
          goLiveDate: "2026-10-01",
          billedRanges: [{ from: "2026-10-01", to: "2026-10-10" }],
        },
      ],
    };
    expect(waitingForRates(monthly)[0]).toMatchObject({
      monthly: true,
      days: 21,
      oldest: "2026-10-11",
      ageDays: 20,
    });
  });

  it("asks for each role, band and way of charging once", () => {
    const post = { role: "Guard", band: "Day", unit: "shift" as const };
    expect(
      pricesNeeded([post, { ...post, role: " guard " }, { ...post, unit: "hour" }]),
    ).toHaveLength(2);
    expect(
      lessRanges({ from: "2026-10-01", to: "2026-10-31" }, [
        { from: "2026-10-05", to: "2026-10-06" },
      ]),
    ).toEqual([
      { from: "2026-10-01", to: "2026-10-04" },
      { from: "2026-10-07", to: "2026-10-31" },
    ]);
  });
});
