/** Slice 2.2b: links and answer notices share one count of the platform's emails a day (100 on the free plan). */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: () => ({}) }));
vi.mock("@/server/people/offer-files", () => ({ finishAcceptedOffer: async () => undefined }));

import { offerPlatformCap } from "@/server/people/offer-notices";

describe("the day's emails about offers", () => {
  it("are 40 for both kinds together unless a paid plan raises them", () => {
    expect([offerPlatformCap("link", undefined), offerPlatformCap("answer", undefined)]).toEqual([
      25, 15,
    ]);
    expect([offerPlatformCap("link", "400"), offerPlatformCap("answer", "400")]).toEqual([
      250, 150,
    ]);
  });

  it("never add up to more than the total, whatever is set", () => {
    for (const raw of ["2", "7", "41", "99999", "0", "-5", "1.5", "lots", ""]) {
      const total = offerPlatformCap("link", raw) + offerPlatformCap("answer", raw);
      expect(offerPlatformCap("answer", raw)).toBeGreaterThan(0);
      expect(total).toBe({ "2": 2, "7": 7, "41": 41, "99999": 5000 }[raw] ?? 40);
    }
  });
});
