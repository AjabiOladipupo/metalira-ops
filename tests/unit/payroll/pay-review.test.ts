import { describe, expect, it } from "vitest";

import { percentToBps, percentWords } from "@/lib/pay-review";
import { proposePayReviewSchema } from "@/server/payroll/pay-reviews";

const worker = "11111111-1111-4111-8111-111111111111";
const change = (method: string, value: string) =>
  proposePayReviewSchema.safeParse({
    title: "Raise",
    change: { effectiveFrom: "2027-01-01", method, value },
    workerIds: [worker],
  });

describe("pay review input", () => {
  it("reads a percent as basis points, from 0.01 to 100", () => {
    expect(percentToBps("8")).toBe(800);
    expect(percentToBps("8.3")).toBe(830);
    expect(percentToBps("8.33 %")).toBe(833);
    expect(percentToBps("100")).toBe(10000);
    for (const bad of ["0", "100.01", "-5", "1.234", "ten", ""]) {
      expect(percentToBps(bad)).toBeNull();
    }
    expect([percentWords(800), percentWords(830), percentWords(805)]).toEqual([
      "8%",
      "8.3%",
      "8.05%",
    ]);
  });

  it("reads an amount as kobo and refuses nothing, less than nothing or too much", () => {
    const ok = change("amount", "15,000.50");
    expect(ok.success && ok.data.change.amountKobo).toBe(1_500_050);
    for (const bad of ["0", "-1", "100000000.01", "abc"]) {
      expect(change("amount", bad).success).toBe(false);
    }
  });
});
