/** Slice 13.10: "Approve N clean" and "Approve selected" in parts of 100 days, and which days may hide approved leave. */
import { describe, expect, it, vi } from "vitest";

import {
  cleanInChunks,
  cleanRunText,
  cleanStoppedText,
  partDoneText,
} from "@/lib/timesheets/clean-chunks";
import { mayHideLeave } from "@/server/workforce/attendance-reasons";
import { approveCleanInParts, approveCleanSchema } from "@/server/workforce/timesheet-approval";
import type { ReviewDay } from "@/server/workforce/timesheet-review-data";

vi.mock("server-only", () => ({}));

const ids = Array.from(
  { length: 1201 },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
);

describe("approving clean days in parts of 100", () => {
  it("sends every day once, in requests the server accepts, and says which is the last", async () => {
    const sent: string[][] = [];
    const lasts: boolean[] = [];
    const progress: number[] = [];
    const run = await cleanInChunks(
      ids,
      async (part, last) => {
        expect(
          approveCleanSchema.safeParse({ lineIds: part.join(","), runId: ids[0] }).success,
        ).toBe(true);
        sent.push(part);
        lasts.push(last);
        return { approved: part.slice(1), refused: part.slice(0, 1) };
      },
      (days) => progress.push(days),
    );
    expect(sent.map((c) => c.length)).toEqual([...Array<number>(12).fill(100), 1]);
    expect(sent.flat()).toEqual(ids);
    expect(lasts).toEqual([...Array<boolean>(12).fill(false), true]);
    expect(progress.at(-1)).toBe(1201);
    expect(cleanStoppedText(run, ids.length)).toBeNull();
    expect(cleanRunText({ approved: run.approved.length, refused: run.refused.length })).toBe(
      "1,188 days approved · 13 left for you to decide",
    );
  });

  const stopAt = (n: number, failure: { error: string; again: boolean } | null) => {
    let calls = 0;
    return cleanInChunks(ids.slice(0, 500), async (part) => {
      calls += 1;
      if (calls < n) return { approved: part, refused: [] };
      if (!failure) throw new Error("network");
      return failure;
    });
  };

  it("stops at a part that fails, keeps what went and asks for another press", async () => {
    const run = await stopAt(4, { error: "That was not saved.", again: true });
    expect(run.approved).toHaveLength(300);
    expect(cleanStoppedText(run, 500)).toBe("300 of 500 days approved. Press again to finish.");
    const none = await stopAt(1, { error: "That was not saved.", again: true });
    expect(cleanStoppedText(none, 500)).toBe("That was not saved.");
  });

  it("says why when another press wouldn't help", async () => {
    const run = await stopAt(2, { error: "Your role can't decide timesheets.", again: false });
    expect(cleanStoppedText(run, 500)).toBe(
      "100 of 500 days approved, then it stopped: Your role can't decide timesheets.",
    );
  });

  it("never claims the days of a part whose answer was lost", async () => {
    expect(cleanStoppedText(await stopAt(4, null), 500)).toBe(
      "At least 300 of 500 days approved. Press again to finish.",
    );
    expect(cleanStoppedText(await stopAt(1, null), 500)).toBe(
      "We couldn't confirm that. Press again to finish.",
    );
  });
});

describe("Approve selected, in the same parts", () => {
  const answer = (part: string[]) => ({
    dryRun: false,
    approved: part.map((lineId) => ({ lineId }) as never),
    refused: [],
  });

  it("goes in order, and comes back whole", async () => {
    const parts: string[][] = [];
    const { result, notDone, failure } = await approveCleanInParts(
      ids.slice(0, 250),
      false,
      async (part) => {
        parts.push(part);
        return answer(part);
      },
    );
    expect(parts.map((p) => p.length)).toEqual([100, 100, 50]);
    expect(result.approved).toHaveLength(250);
    expect([notDone, failure]).toEqual([[], null]);
  });

  it("stops at a part that fails: the parts before it stand, and the rest come back", async () => {
    let calls = 0;
    const { result, notDone, failure } = await approveCleanInParts(ids, false, async (part) => {
      calls += 1;
      if (calls === 3) throw new Error("57014");
      return answer(part);
    });
    expect(calls).toBe(3);
    expect(result.approved).toHaveLength(200);
    expect(notDone).toEqual(ids.slice(200));
    expect(failure).toBeInstanceOf(Error);
    expect(partDoneText(200, 1201, "approved")).toBe(
      "200 of 1,201 days approved. Press again to finish.",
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
