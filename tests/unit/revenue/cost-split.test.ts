/** Slice 3.11: cost splits share labour cost by basis points without gaining or losing a kobo. */
import { describe, expect, it } from "vitest";

import {
  applyCostSplits,
  formatBps,
  percentToBps,
  type CostSplitPart,
  type CostSplitVersion,
} from "@/lib/revenue/cost-split";
import { labourParts, type LabourLineInput } from "@/lib/revenue/margins";
import { costSplitSchema } from "@/server/revenue/cost-splits";

const part = (kind: "grant" | "overhead", id: string | null, bps: number): CostSplitPart => ({
  kind,
  id,
  bps,
  bucket: kind === "overhead" ? "office" : "unallocated",
  siteId: null,
  contractId: null,
});

const line = (over: Partial<LabourLineInput> = {}): LabourLineInput => ({
  workerId: "w1",
  month: "2027-01-01",
  bucket: "site",
  siteId: "s1",
  contractId: "c1",
  periodStart: "2027-01-01",
  approvedMinutes: 600,
  costKobo: 100_001n,
  basis: "actual",
  runId: "r1",
  ...over,
});

const version = (
  v: number,
  effectiveFrom: string,
  parts: CostSplitPart[],
  workerId = "w1",
): CostSplitVersion => ({ workerId, version: v, effectiveFrom, parts });

const sixtyForty = [part("grant", "a", 6000), part("grant", "b", 4000)];

describe("applyCostSplits", () => {
  it("returns the same list when nothing is split", () => {
    const lines = [line()];
    expect(applyCostSplits(lines, [])).toBe(lines);
  });

  it("leaves other people and earlier months exactly as they were", () => {
    const lines = [line(), line({ workerId: "w2" })];
    expect(applyCostSplits(lines, [version(1, "2027-02-01", sixtyForty)])).toEqual(lines);
  });

  it("shares a month's cost across its lines once, adding up to the kobo", () => {
    const lines = [line(), line({ siteId: "s2", costKobo: 1n, approvedMinutes: 1 })];
    const out = applyCostSplits(lines, [version(1, "2027-01-01", sixtyForty)]);
    expect(out.map((l) => [l.costTag, l.costKobo, l.siteId, l.bucket])).toEqual([
      ["grant|a", 60_001n, null, "unallocated"],
      ["grant|b", 40_001n, null, "unallocated"],
    ]);
    expect(out.reduce((n, l) => n + l.approvedMinutes, 0)).toBe(601);
  });

  it("keeps two runs in one month apart and gives each line its own key", () => {
    const out = applyCostSplits(
      [line(), line({ runId: "r2", costKobo: 3n })],
      [version(1, "2026-12-01", sixtyForty)],
    );
    expect(out.map((l) => l.costKobo)).toEqual([60_001n, 40_000n, 2n, 1n]);
    const keys = labourParts(out).map((p) => p.ref.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("follows the newest version from the month, and an empty one ends the split", () => {
    const versions = [version(1, "2027-01-01", sixtyForty), version(2, "2027-02-01", [])];
    expect(applyCostSplits([line()], versions)).toHaveLength(2);
    const later = line({ month: "2027-02-01" });
    expect(applyCostSplits([later], versions)).toEqual([later]);
  });
});

describe("percentages", () => {
  it("reads and writes basis points", () => {
    expect(percentToBps("60")).toBe(6000);
    expect(percentToBps("33.33%")).toBe(3333);
    expect(percentToBps("0.5")).toBe(50);
    for (const bad of ["0", "100.01", "-1", "1.234", "", "a"]) expect(percentToBps(bad)).toBeNull();
    expect([formatBps(6000), formatBps(3333), formatBps(50)]).toEqual(["60%", "33.33%", "0.5%"]);
  });

  const workerId = "7b8a1c1e-0000-4000-8000-000000000001";
  const form = (over: Record<string, string>) =>
    costSplitSchema.safeParse({ workerId, fromMonth: "2027-01", reason: "Funder", ...over });

  it("takes lines that add up to 100%, and refuses others", () => {
    const ok = form({ target0: "overhead|", percent0: "100", target1: "", percent1: "" });
    expect(ok.data?.parts).toEqual([{ kind: "overhead", id: null, bps: 10_000 }]);
    expect(form({ target0: "overhead|", percent0: "60" }).error?.issues[0]?.message).toBe(
      "The percentages add up to 60%. They must add up to 100%.",
    );
  });

  it("ends a split with no lines", () => {
    expect(form({ end: "true", target0: "overhead|", percent0: "50" }).data?.parts).toEqual([]);
  });
});
