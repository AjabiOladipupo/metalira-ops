import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: { to: string; holdId: string; index: number }[] = [];
vi.mock("@/server/email/company-hold", () => ({
  sendCompanyHoldEmail: vi.fn(async (input: { to: string; holdId: string; index: number }) => {
    sent.push(input);
    return { status: "sent", id: "x" };
  }),
}));

const { notifyOwnersOfHold } = await import("@/server/admin/company-notices");

/** Slice AP.3 review L8: one email an address, keyed by the hold, never the moment. */
describe("owner notices for a hold", () => {
  beforeEach(() => {
    sent.length = 0;
  });

  it("sends once an address, with the hold's id in each", async () => {
    const holdId = "0d3c9f6e-6c4b-4f53-9d2e-0f3a5b1c2d4e";
    const n = await notifyOwnersOfHold(
      "6f1c1c1e-4f2a-4d55-9d8e-0b9f2b1c0a11",
      "Acme Guards",
      "banned",
      holdId,
      [
        { email: "Owner@Example.test", name: "A" },
        { email: "owner@example.test", name: "A again" },
        { email: "second@example.test", name: null },
      ],
    );
    expect(n).toBe(2);
    expect(sent.map((s) => s.to)).toEqual(["owner@example.test", "second@example.test"]);
    expect(sent.every((s) => s.holdId === holdId)).toBe(true);
    expect(sent.map((s) => s.index)).toEqual([0, 1]);
  });
});
