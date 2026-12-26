/** Slice 5.1b: what a review is waiting for, and when it is late. */
import { describe, expect, it } from "vitest";

import { reviewState } from "@/lib/reviews";

const round = { selfDueOn: "2027-01-10", dueOn: "2027-01-20" };
const open = { status: "open", selfSubmittedAt: null, closedWithoutSignature: false } as const;

describe("reviewState", () => {
  it("is late for the self-review after its own date, and for the rest after the last", () => {
    expect(reviewState(open, round, "2027-01-10").late).toBe(false);
    expect(reviewState(open, round, "2027-01-11").late).toBe(true);
    const sent = { ...open, selfSubmittedAt: "2027-01-05T10:00:00Z" };
    expect(reviewState(sent, round, "2027-01-20").late).toBe(false);
    expect(reviewState(sent, round, "2027-01-21")).toEqual({
      words: "Self-review sent, waiting for manager",
      late: true,
    });
  });

  it("is late while unsigned, never once signed or cancelled", () => {
    expect(reviewState({ ...open, status: "shared" }, round, "2027-02-01").late).toBe(true);
    expect(reviewState({ ...open, status: "signed" }, round, "2027-02-01").late).toBe(false);
    expect(reviewState({ ...open, status: "cancelled" }, round, "2027-02-01").late).toBe(false);
    expect(
      reviewState({ ...open, status: "signed", closedWithoutSignature: true }, round, "2027-02-01")
        .words,
    ).toBe("Closed without signature");
  });
});
