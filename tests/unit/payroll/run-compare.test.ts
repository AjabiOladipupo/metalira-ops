/** Slice 13.2: this run against the last released one, to the kobo, from the golden October run. */
import { describe, expect, it } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
import { nairaToKobo } from "../lira/finance-fixture";
import { compareRuns } from "@/lib/payroll/run-compare";

const october = new Map(golden.workers.map((w) => [w.name, nairaToKobo(w.net)]));
const total = (m: ReadonlyMap<string, bigint>) => [...m.values()].reduce((a, b) => a + b, 0n);

describe("compareRuns", () => {
  it("accounts for the whole difference: joined, gone and changed", () => {
    // November: Grace left, Ngozi joined, Musa worked overtime and Tunde lost a day.
    const november = new Map(october);
    november.delete("Grace Edet");
    november.set("Ngozi Eze", 7_707_050n);
    november.set("Musa Ibrahim", october.get("Musa Ibrahim")! + 1_250_075n);
    november.set("Tunde Bakare", october.get("Tunde Bakare")! - 700_001n);
    const c = compareRuns(
      { net: october, netTotalKobo: nairaToKobo(golden.totals.net) },
      { net: november, netTotalKobo: total(november) },
    );
    expect(c.beforeKobo).toBe(74_525_000n);
    expect(c.afterKobo).toBe(76_342_124n);
    expect(c.changeKobo).toBe(1_817_124n);
    expect(c.joined).toEqual([{ workerId: "Ngozi Eze", netKobo: 7_707_050n }]);
    expect(c.gone).toEqual([{ workerId: "Grace Edet", netKobo: 6_440_000n }]);
    expect(c.changed.map((x) => [x.workerId, x.changeKobo])).toEqual([
      ["Musa Ibrahim", 1_250_075n],
      ["Tunde Bakare", -700_001n],
    ]);
    expect([c.peopleBefore, c.peopleAfter, c.unchanged]).toEqual([6, 6, 3]);
    expect(c.joinedKobo - c.goneKobo + c.changedKobo).toBe(c.changeKobo);
  });

  it("the same run twice is no change", () => {
    const side = { net: october, netTotalKobo: total(october) };
    expect(compareRuns(side, side)).toMatchObject({
      changeKobo: 0n,
      joined: [],
      gone: [],
      changed: [],
      unchanged: 6,
    });
  });

  it("a net of ₦0 is still on the run", () => {
    const c = compareRuns(
      { net: new Map([["a", 0n]]), netTotalKobo: 0n },
      { net: new Map([["a", 5n]]), netTotalKobo: 5n },
    );
    expect(c).toMatchObject({ joined: [], changed: [{ workerId: "a", changeKobo: 5n }] });
  });

  it("refuses payslips that don't add up to the run, rather than show a wrong figure", () => {
    const side = { net: october, netTotalKobo: total(october) };
    expect(() => compareRuns(side, { ...side, netTotalKobo: total(october) + 1n })).toThrow();
    expect(() => compareRuns({ ...side, netTotalKobo: 0n }, side)).toThrow();
  });
});
