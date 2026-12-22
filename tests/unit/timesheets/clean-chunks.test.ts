/** Slice 13.10: "Approve N clean" past 500 days, and which days may hide approved leave. */
import { describe, expect, it, vi } from "vitest";

import {
  cleanInChunks,
  cleanRunText,
  cleanStoppedText,
  cleanUnconfirmedText,
} from "@/lib/timesheets/clean-chunks";
import { mayHideLeave } from "@/server/workforce/attendance-reasons";
import { approveCleanSchema } from "@/server/workforce/timesheet-approval";
import type { ReviewDay } from "@/server/workforce/timesheet-review-data";

vi.mock("server-only", () => ({}));

const ids = Array.from(
  { length: 1201 },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
);

describe("approving more clean days than one request takes", () => {
  it("sends every day once, in requests the server accepts", async () => {
    const sent: string[][] = [];
    const run = await cleanInChunks(ids, async (chunk) => {
      expect(approveCleanSchema.safeParse({ lineIds: chunk.join(",") }).success).toBe(true);
      sent.push(chunk);
      return { approved: chunk.slice(1), refused: chunk.slice(0, 1) };
    });
    expect(sent.map((c) => c.length)).toEqual([500, 500, 201]);
    expect(sent.flat()).toEqual(ids);
    expect(run).toMatchObject({ notDone: 0, error: null });
    expect(cleanRunText({ approved: run.approved.length, refused: run.refused.length })).toBe(
      "1,198 days approved · 3 left for you to decide",
    );
  });

  it("stops at a refused request, keeps what went and says how many didn't", async () => {
    let calls = 0;
    const run = await cleanInChunks(ids, async (chunk) => {
      calls += 1;
      return calls === 2 ? { error: "Try again." } : { approved: chunk, refused: [] };
    });
    expect(calls).toBe(2);
    expect(run.approved).toHaveLength(500);
    expect(run.notDone).toBe(701);
    expect(run.unconfirmed).toBe(0);
    expect(
      cleanStoppedText({ approved: run.approved.length, notDone: run.notDone, error: run.error! }),
    ).toBe("500 days approved, then it stopped. 701 days not approved: Try again.");
    expect(cleanStoppedText({ approved: 0, notDone: 1201, error: "Try again." })).toBe(
      "Try again.",
    );
  });
});

describe("a request whose answer never comes back", () => {
  const lostAt = (n: number) => {
    let calls = 0;
    return cleanInChunks(ids, async (chunk) => {
      calls += 1;
      if (calls === n) throw new Error("network");
      return { approved: chunk, refused: [] };
    });
  };

  it("counts only confirmed days, and stops without calling the rest refused", async () => {
    const run = await lostAt(2);
    expect(run.approved).toHaveLength(500);
    expect(run).toMatchObject({ unconfirmed: 500, notDone: 201, error: null });
    expect(cleanUnconfirmedText({ ...run, approved: run.approved.length })).toBe(
      "500 days approved. We couldn't confirm the last 500 days. Reload to check. 201 days not sent.",
    );
  });

  it("says the same when it is the first or the last request", async () => {
    const last = await lostAt(3);
    expect(cleanUnconfirmedText({ ...last, approved: last.approved.length })).toBe(
      "1,000 days approved. We couldn't confirm the last 201 days. Reload to check.",
    );
    const first = await lostAt(1);
    expect(first.approved).toEqual([]);
    expect(cleanUnconfirmedText({ approved: 0, unconfirmed: 1, notDone: 0 })).toBe(
      "We couldn't confirm the last 1 day. Reload to check.",
    );
  });
});

describe("days that may hide approved leave", () => {
  const day = (over: Partial<ReviewDay>) =>
    ({ status: "pending", corrections: 0, lastDecision: null, ...over }) as ReviewDay;
  it("is every day the refresh keeps: decided, disputed, reopened or corrected", () => {
    expect(mayHideLeave(day({}), true)).toBe(false);
    expect(mayHideLeave(day({ lastDecision: "reopened" }), true)).toBe(true);
    expect(mayHideLeave(day({ status: "disputed", lastDecision: "disputed" }), true)).toBe(true);
    expect(mayHideLeave(day({ status: "approved" }), true)).toBe(true);
    expect(mayHideLeave(day({ status: "rejected" }), true)).toBe(true);
    expect(mayHideLeave(day({ corrections: 1 }), true)).toBe(true);
    expect(mayHideLeave(day({}), false)).toBe(true);
  });
});
