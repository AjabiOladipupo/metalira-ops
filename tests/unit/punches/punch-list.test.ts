// Slice 11.3: the Clock screen's punch list says where each punch is.
import { describe, expect, it } from "vitest";

import { PUNCH_LIST_MAX, punchListRows } from "@/lib/punches/punch-list";

const T = Date.parse("2026-12-21T06:00:00Z");
const min = 60_000;

describe("punchListRows", () => {
  it("marks a queued or sending punch as saved on the phone and a refused one as refused", () => {
    const rows = punchListRows(
      [
        { id: "a", kind: "in", at: T, status: "queued" },
        { id: "b", kind: "out", at: T + min, status: "sending" },
        { id: "c", kind: "in", at: T + 2 * min, status: "failed_permanent" },
      ],
      null,
    );
    expect(rows.map((r) => [r.key, r.state])).toEqual([
      ["c", "refused"],
      ["b", "saved"],
      ["a", "saved"],
    ]);
  });

  it("lists the server's last punch as sent, below newer punches still on the phone", () => {
    const rows = punchListRows([{ id: "a", kind: "out", at: T + 10 * min, status: "queued" }], {
      kind: "in",
      recordedAt: new Date(T).toISOString(),
    });
    expect(rows.map((r) => [r.kind, r.state])).toEqual([
      ["out", "saved"],
      ["in", "sent"],
    ]);
  });

  it("shows only the server's punch when nothing is waiting on the phone", () => {
    const rows = punchListRows([], { kind: "in", recordedAt: new Date(T).toISOString() });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "in", at: T, state: "sent" });
  });

  it("is empty with nothing on the phone and no server punch", () => {
    expect(punchListRows([], null)).toEqual([]);
  });

  it("ignores a server time it cannot read, and keeps to the newest few", () => {
    expect(punchListRows([], { kind: "in", recordedAt: "not a time" })).toEqual([]);
    const many = Array.from({ length: PUNCH_LIST_MAX + 3 }, (_, i) => ({
      id: `p${i}`,
      kind: "in" as const,
      at: T + i * min,
      status: "queued" as const,
    }));
    const rows = punchListRows(many, null);
    expect(rows).toHaveLength(PUNCH_LIST_MAX);
    expect(rows[0]!.key).toBe(`p${PUNCH_LIST_MAX + 2}`);
  });
});
