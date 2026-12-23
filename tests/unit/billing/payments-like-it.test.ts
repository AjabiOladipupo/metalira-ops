import { describe, expect, it } from "vitest";

import { paymentsLikeIt } from "@/server/business/collections/hand-payments";

/** 250 bank payments of one amount, a day apart, answered as the API would: ordered, then cut. */
function supabaseWith(dates: string[]) {
  const rows = dates.map((value_date, i) => ({
    id: `p${i}`,
    source: "statement",
    method: null,
    value_date,
    seen: true,
  }));
  return {
    from: (table: string) => {
      let ascending = true;
      let limit = Infinity;
      const query: Record<string, unknown> = {
        order: (_column: string, options?: { ascending?: boolean }) => {
          ascending = options?.ascending ?? true;
          return query;
        },
        limit: (n: number) => {
          limit = n;
          return query;
        },
        then: (resolve: (v: unknown) => void) => {
          const sorted = rows.toSorted(
            (a, b) => a.value_date.localeCompare(b.value_date) * (ascending ? 1 : -1),
          );
          resolve({ data: table === "payment_facts" ? sorted.slice(0, limit) : [], error: null });
        },
      };
      for (const m of ["select", "eq", "in", "overrideTypes"]) query[m] = () => query;
      return query;
    },
  };
}

describe("paymentsLikeIt", () => {
  it("still finds the latest payment of a client with hundreds of the same amount", async () => {
    const day = (i: number) => new Date(Date.UTC(2026, 11, 23) - i * 86_400_000);
    const dates = Array.from({ length: 250 }, (_, i) => day(i).toISOString().slice(0, 10));
    const found = await paymentsLikeIt(
      { supabase: supabaseWith(dates), organisationId: "org" } as never,
      { clientId: "c", paidOn: "2026-12-23", amountKobo: 100n, invoiceIds: ["i"] },
    );
    // Today and the 27 days before.
    expect(found).toHaveLength(28);
    expect(found[0]!.text).toContain("23 Dec 2026");
  });
});
