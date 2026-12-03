/**
 * Slice HO.2 (money review L1): the 7-day required-shifts summary counts client shifts only;
 * office shifts (no contract, never billed) are counted apart.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { loadRequiredShiftsSummary } from "@/server/business/activation-data";
import type { Database } from "@/types/db";

const row = (post: string, contract: string | null, count: number) => ({
  requirement_id: `r-${post}`,
  post_id: post,
  site_id: contract ? "client-site" : "office",
  contract_id: contract,
  post_name: post,
  role: "Guard",
  band: "Day",
  shift_date: "2026-12-07",
  starts_at: "2026-12-07T07:00:00Z",
  ends_at: "2026-12-07T19:00:00Z",
  required_count: count,
});

function client(rows: unknown[]) {
  return {
    rpc: async () => ({ data: rows, error: null }),
  } as unknown as SupabaseClient<Database>;
}

describe("loadRequiredShiftsSummary", () => {
  it("leaves office shifts out of the client counts and counts them apart", async () => {
    const summary = await loadRequiredShiftsSummary(
      client([row("gate", "c1", 2), row("gate-2", "c2", 1), row("front-desk", null, 3)]),
      "org",
      "2026-12-07",
    );
    expect(summary).toEqual({
      from: "2026-12-07",
      to: "2026-12-13",
      shifts: 2,
      personShifts: 3,
      posts: 2,
      contracts: 2,
      officeShifts: 1,
    });
  });
});
