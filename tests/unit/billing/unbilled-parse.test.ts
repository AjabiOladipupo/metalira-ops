/**
 * Slice 6.1: the unbilled read's JSON is parsed strictly (src/server/business/invoicing/unbilled.ts):
 * amounts are text of whole kobo read as `bigint`, never through a number, and anything else is
 * refused rather than priced.
 */
import { describe, expect, it } from "vitest";

import { parseUnbilledInputs } from "@/server/business/invoicing/unbilled";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function raw(rateKobo: unknown, currency = "NGN") {
  return {
    today: "2026-11-12",
    vat_registered: true,
    vat_registered_from: null,
    vat_rate_bps: 750,
    contracts: [],
    rate_cards: [
      {
        id: id(1),
        contract_id: id(2),
        effective_from: "2026-09-01",
        effective_to: null,
        lines: [
          {
            id: id(3),
            role: "Guard",
            band: "Day",
            unit: "shift",
            rate_kobo: rateKobo,
            ot_rate_kobo: null,
            currency,
            service_type: "services",
            wht_rate_bps: 200,
          },
        ],
      },
    ],
    units: [],
    pending: [],
  };
}

describe("parseUnbilledInputs", () => {
  it("reads whole-kobo text as bigint", () => {
    const parsed = parseUnbilledInputs(raw("1250000"));
    expect(parsed.rateCards[0]!.lines[0]!.rateKobo).toBe(1_250_000n);
  });

  it("refuses fractions, signs, numbers, over-long text and other currencies", () => {
    for (const bad of ["12500.50", "-1", "1e6", " 1", "1234567890123456", 1250000]) {
      expect(() => parseUnbilledInputs(raw(bad)), String(bad)).toThrow();
    }
    expect(() => parseUnbilledInputs(raw("1250000", "USD"))).toThrow();
  });
});
