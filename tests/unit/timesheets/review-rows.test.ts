/** Slice 13.10: the timesheet days are read whole, a week at a time and past 1,000 rows. */
import { describe, expect, it, vi } from "vitest";

import { loadReviewRows } from "@/server/workforce/timesheet-review-data";

vi.mock("server-only", () => ({}));

type Args = { p_from: string; p_to: string };

/** A database holding `perDay` lines on every date; one answer holds 1,000. */
function client(perDay: number, fails = false) {
  const asked: { from: string; to: string; start: number }[] = [];
  const rpc = (_name: string, args: Args) => {
    const days = (Date.parse(args.p_to) - Date.parse(args.p_from)) / 86_400_000 + 1;
    const query = {
      order: () => query,
      range: async (start: number, end: number) => {
        asked.push({ from: args.p_from, to: args.p_to, start });
        if (fails) return { data: null, error: { code: "42501" } };
        const total = days * perDay;
        const size = Math.max(0, Math.min(total, end + 1, start + 1000) - start);
        return {
          data: Array.from({ length: size }, (_, i) => ({
            line_id: `${args.p_from}-${start + i}`,
          })),
          error: null,
        };
      },
    };
    return query;
  };
  return { asked, supabase: { rpc } as never };
}

const PERIOD = { start: "2026-11-20", end: "2026-12-19" };

describe("reading the timesheet days", () => {
  it("covers every date of the period once", async () => {
    const { asked, supabase } = client(2);
    expect(await loadReviewRows(supabase, "org", PERIOD)).toHaveLength(60);
    expect(asked).toEqual([
      { from: "2026-11-20", to: "2026-11-26", start: 0 },
      { from: "2026-11-27", to: "2026-12-03", start: 0 },
      { from: "2026-12-04", to: "2026-12-10", start: 0 },
      { from: "2026-12-11", to: "2026-12-17", start: 0 },
      { from: "2026-12-18", to: "2026-12-19", start: 0 },
    ]);
  });

  it("reads a busy week page by page, and an exactly full one to its end", async () => {
    const busy = client(300);
    const rows = await loadReviewRows(busy.supabase, "org", PERIOD);
    expect(new Set(rows.map((r) => r.line_id)).size).toBe(9000);
    const full = client(1000);
    const day = { start: PERIOD.start, end: PERIOD.start };
    expect(await loadReviewRows(full.supabase, "org", day)).toHaveLength(1000);
    expect(full.asked.map((a) => a.start)).toEqual([0, 1000]);
  });

  it("never gives part of an answer when a read is refused", async () => {
    await expect(loadReviewRows(client(1, true).supabase, "org", PERIOD)).rejects.toThrow("42501");
  });
});
