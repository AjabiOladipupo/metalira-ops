/**
 * Money checks for Lira's composite reads (L2.3 money review): the month `payments.summary`
 * reads is never one still to come and comes from the company's own calendar day, and the
 * unbilled queue Lira's invoice readiness uses is the very queue the Unbilled screen shows.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { monthUpTo } from "@/server/business/collections/payments-data";
import { findCapability } from "@/server/capabilities/registry";
import type { ReadContext } from "@/server/capabilities/types";
import {
  loadUnbilledInputsAndQueue,
  loadUnbilledQueue,
} from "@/server/business/invoicing/unbilled";
import type { Database } from "@/types/db";

const loadPaymentsSummary = vi.hoisted(() => vi.fn(async () => ({ stub: true })));

vi.mock("@/server/business/contracts-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/business/contracts-data")>()),
  // The company's own calendar day, not Lagos's.
  organisationToday: async () => "2026-12-03",
}));
vi.mock("@/server/business/collections/payments-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/business/collections/payments-data")>()),
  loadPaymentsSummary,
}));

// The registry loads every capability.
vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-000000000001";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("monthUpTo", () => {
  it("keeps a past or current month and clamps a month still to come", () => {
    expect(monthUpTo("2026-10", "2026-12-03")).toBe("2026-10");
    expect(monthUpTo("2026-12", "2026-12-03")).toBe("2026-12");
    expect(monthUpTo("2027-01", "2026-12-03")).toBe("2026-12");
    expect(monthUpTo(undefined, "2026-12-03")).toBe("2026-12");
  });
});

describe("payments.summary month", () => {
  const read = (input: unknown) => {
    const capability = findCapability("payments.summary");
    const ctx = { supabase: {} as never, organisationId: ORG } satisfies ReadContext;
    return capability!.read!(ctx, input);
  };

  it("clamps a future month to this month in the company's calendar", async () => {
    loadPaymentsSummary.mockClear();
    await read({ month: "2027-03" });
    expect(loadPaymentsSummary).toHaveBeenCalledWith(
      expect.anything(),
      ORG,
      "2026-12-03",
      "2026-12",
    );
  });

  it("reads this month when none is asked, and a past month as asked", async () => {
    loadPaymentsSummary.mockClear();
    await read({});
    await read({ month: "2026-09" });
    expect(loadPaymentsSummary.mock.calls.map((c) => (c as unknown[])[3])).toEqual([
      "2026-12",
      "2026-09",
    ]);
  });
});

describe("loadUnbilledQueue", () => {
  it("is the queue loadUnbilledInputsAndQueue gives", async () => {
    const raw = {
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
              rate_kobo: "1250000",
              ot_rate_kobo: null,
              currency: "NGN",
              service_type: "services",
              wht_rate_bps: 200,
            },
          ],
        },
      ],
      units: [],
      pending: [],
    };
    const supabase = {
      // Slice 7.4: the queue also reads the rebillable costs (none here). Slice 8.5: and the
      // approved milestones (none here).
      rpc: async (name: string) =>
        name === "rebillable_cost_inputs"
          ? { data: { up_to: "2026-11-30", items: [], terms: [] }, error: null }
          : name === "billable_milestone_inputs"
            ? { data: { up_to: "2026-11-30", items: [] }, error: null }
            : { data: raw, error: null },
    } as unknown as SupabaseClient<Database>;
    const options = { upTo: "2026-11-30", billToToday: false };
    expect(await loadUnbilledQueue(supabase, ORG, options)).toEqual(
      (await loadUnbilledInputsAndQueue(supabase, ORG, options)).queue,
    );
  });
});
