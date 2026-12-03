/**
 * Slice HO.2 (money review L2): every office is read, past one page, so no office day ever
 * reads as billable on Timesheets.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { loadOfficeSiteIds } from "@/server/workforce/timesheet-review-data";
import type { Database } from "@/types/db";

function sites(total: number) {
  const all = Array.from({ length: total }, (_, i) => ({ id: `office-${i}` }));
  const ranges: [number, number][] = [];
  const query = {
    select: () => query,
    eq: () => query,
    order: () => query,
    range: async (from: number, to: number) => {
      ranges.push([from, to]);
      return { data: all.slice(from, to + 1), error: null };
    },
  };
  return { client: { from: () => query } as unknown as SupabaseClient<Database>, ranges };
}

describe("loadOfficeSiteIds", () => {
  it("reads every page of offices", async () => {
    const { client, ranges } = sites(1003);
    const ids = await loadOfficeSiteIds(client, "org");
    expect(ids.size).toBe(1003);
    expect(ids.has("office-1002")).toBe(true);
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it("stops after one short page", async () => {
    const { client, ranges } = sites(2);
    expect([...(await loadOfficeSiteIds(client, "org"))]).toEqual(["office-0", "office-1"]);
    expect(ranges).toHaveLength(1);
  });
});
