import { describe, expect, it } from "vitest";

import {
  TooManyRowsError,
  compareByTime,
  readAllPages,
  timestampMicros,
} from "@/server/supabase/read-all";

/** Ids "r00000" … in key order, as `id` orders in Postgres. */
function rows(n: number) {
  return Array.from({ length: n }, (_, i) => ({ id: `r${String(i).padStart(5, "0")}` }));
}

/**
 * A fake keyset page function over `all`, answering at most `cap` rows a request (the server's
 * max_rows), whatever limit it is asked for. It records each request.
 */
function fakePages(all: { id: string }[], options: { cap?: number; failOn?: number } = {}) {
  const calls: { after: string | null; limit: number }[] = [];
  const page = (after: string | null, limit: number) => {
    calls.push({ after, limit });
    if (options.failOn === calls.length) {
      return Promise.resolve({ data: null, error: { code: "57014" } });
    }
    const rest = all.filter((r) => after === null || r.id > after);
    return Promise.resolve({
      data: rest.slice(0, Math.min(limit, options.cap ?? Infinity)),
      error: null,
    });
  };
  return { page, calls };
}

describe("readAllPages (slice 6.10)", () => {
  it("reads nothing from an empty result in one request", async () => {
    const { page, calls } = fakePages([]);
    expect(await readAllPages(page, (r) => r.id)).toEqual({ data: [], error: null });
    expect(calls).toHaveLength(1);
  });

  it("reads exactly 1,000 rows and stops on the empty page after them", async () => {
    const all = rows(1000);
    const { page, calls } = fakePages(all);
    const got = await readAllPages(page, (r) => r.id);
    expect(got.data).toEqual(all);
    expect(calls.map((c) => c.after)).toEqual([null, "r00999"]);
  });

  it("reads 2,500 rows in three full pages, each after the last key", async () => {
    const all = rows(2500);
    const { page, calls } = fakePages(all);
    const got = await readAllPages(page, (r) => r.id);
    expect(got.data).toEqual(all);
    expect(calls.map((c) => c.after)).toEqual([null, "r00999", "r01999", "r02499"]);
  });

  it("keeps reading when the server answers fewer rows than asked (max_rows below 1,000)", async () => {
    const all = rows(1234);
    const { page, calls } = fakePages(all, { cap: 300 });
    const got = await readAllPages(page, (r) => r.id);
    expect(got.data).toEqual(all);
    expect(calls).toHaveLength(6); // 300 × 4, 34, then empty
  });

  it("never skips a row when an earlier row leaves the result between pages", async () => {
    const all = rows(1500);
    const { page } = fakePages(all);
    let first = true;
    const got = await readAllPages(
      (after, limit) => {
        if (!first) all.splice(0, 10); // ten rows of page 1 stop matching (paid off)
        first = false;
        return page(after, limit);
      },
      (r) => r.id,
    );
    expect(got.data.map((r) => r.id)).toEqual(rows(1500).map((r) => r.id));
  });

  it("returns the error and the rows read so far when page 2 fails", async () => {
    const { page } = fakePages(rows(2500), { failOn: 2 });
    const got = await readAllPages(page, (r) => r.id);
    expect(got.error).toEqual({ code: "57014" });
    expect(got.data).toHaveLength(1000);
  });

  it("returns a read of exactly maxRows, and refuses one row more", async () => {
    const exact = fakePages(rows(3000));
    expect((await readAllPages(exact.page, (r) => r.id, { maxRows: 3000 })).data).toHaveLength(
      3000,
    );
    const over = fakePages(rows(3001));
    await expect(readAllPages(over.page, (r) => r.id, { maxRows: 3000 })).rejects.toBeInstanceOf(
      TooManyRowsError,
    );
  });

  it("refuses a page function that doesn't move past the last key", async () => {
    const all = rows(5);
    await expect(
      readAllPages(
        () => Promise.resolve({ data: all, error: null }),
        (r) => r.id,
        { pageSize: 5 },
      ),
    ).rejects.toThrow(/didn't move past the last key/);
  });
});

describe("timestampMicros and compareByTime", () => {
  it("keeps microseconds and reads Postgres offsets", () => {
    expect(timestampMicros("2026-12-03T10:00:00.123456+00:00")).toBe(
      BigInt(Date.parse("2026-12-03T10:00:00Z")) * 1000n + 123456n,
    );
    expect(timestampMicros("2026-12-03T11:00:00.5+01")).toBe(
      BigInt(Date.parse("2026-12-03T10:00:00Z")) * 1000n + 500000n,
    );
    expect(timestampMicros("2026-12-03 10:00:00+00")).toBe(
      BigInt(Date.parse("2026-12-03T10:00:00Z")) * 1000n,
    );
  });

  it("orders rows in the same millisecond by their microseconds, then by key", () => {
    const a = { at: "2026-12-03T10:00:00.123001+00:00", key: "b" };
    const b = { at: "2026-12-03T10:00:00.123002+00:00", key: "a" };
    const c = { at: "2026-12-03T10:00:00.123002+00:00", key: "c" };
    expect([c, b, a].sort(compareByTime)).toEqual([a, b, c]);
  });
});
