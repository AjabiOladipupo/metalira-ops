import { describe, expect, it } from "vitest";

import { describeAnomaly } from "@/lib/payroll/anomaly-text";
import {
  broughtBackRows,
  broughtBackSchema,
  broughtBackSentence,
  excludedWorkerIds,
  exclusionOn,
  leftOutDaysText,
  leftOutHeading,
  leftOutNeedsWarning,
  leftOutRows,
  leftOutSchema,
  leftOutSentence,
  owedHereText,
  runPeopleCardRows,
} from "@/lib/payroll/left-out";

const ID = "3f0c9a52-7a1b-4a55-9b1e-0f6f4d1c2a10";
const row = (over: Record<string, unknown> = {}) => ({
  worker_id: ID,
  name: "Musa Ibrahim",
  staff_id: "PR-1",
  since: "2026-12-20",
  reason: "Paid by the head office",
  set_at: "2026-12-21T10:00:00Z",
  approved_days: 0,
  open_days: 0,
  leave_days: 0,
  earlier_days: 0,
  ...over,
});
const people = (...rows: ReturnType<typeof row>[]) => leftOutSchema.parse(rows);

describe("people not paid here (slice 12.4)", () => {
  it("says how many, and nothing when nobody is left out", () => {
    expect(leftOutHeading(1)).toBe("1 person not paid here");
    expect(leftOutHeading(2)).toBe("2 people not paid here");
    expect(leftOutSentence([])).toBe("");
    expect(leftOutRows([])).toEqual([]);
  });

  it("names each person with the reason and what they have", () => {
    const [plain, owed] = people(
      row(),
      row({ name: "Ada Obi", staff_id: "PR-2", approved_days: 3, leave_days: 1, earlier_days: 2 }),
    );
    expect(leftOutRows([plain!, owed!])).toEqual([
      {
        label: "Not paid here: Musa Ibrahim (PR-1)",
        after: "Paid by the head office. From 20 Dec 2026",
      },
      {
        label: "Not paid here: Ada Obi (PR-2)",
        after:
          "Paid by the head office. From 20 Dec 2026. 3 days approved, 1 day of approved leave. 2 days from earlier pay cycles are still owed here: paid on the first run after they're paid here again. Don't pay them outside.",
      },
    ]);
    expect(leftOutNeedsWarning(plain!)).toBe(false);
    expect(leftOutNeedsWarning(owed!)).toBe(true);
    // Open days are said, but only approved ones need settling.
    const [open] = people(row({ open_days: 1 }));
    expect(leftOutDaysText(open!)).toBe("1 day still open");
    expect(leftOutNeedsWarning(open!)).toBe(false);
  });

  it("counts the rest past the cap, never dropping anyone silently", () => {
    const rows = leftOutRows(people(...Array.from({ length: 4 }, () => row())), 3);
    expect(rows).toHaveLength(4);
    expect(rows.at(-1)).toEqual({ label: "More not paid here", after: "1" });
  });

  it("reads the version in force for a cycle: the newest from that day or before", () => {
    const v = (version: number, excluded: boolean, effectiveFrom: string) => ({
      workerId: ID,
      version,
      excluded,
      effectiveFrom,
    });
    const out = v(1, true, "2026-10-20");
    const back = v(2, false, "2026-12-20");
    expect(exclusionOn([out, back], "2026-09-20")).toBeNull();
    expect(exclusionOn([out, back], "2026-11-20")).toBe(out);
    expect(exclusionOn([back, out], "2026-12-20")).toBe(back);
    // A later word about an earlier date overrides what was said for after it.
    const again = v(3, false, "2026-10-20");
    expect(exclusionOn([out, back, again], "2026-11-20")).toBe(again);
    expect([...excludedWorkerIds([out, back], "2026-11-20")]).toEqual([ID]);
    expect([...excludedWorkerIds([out, back], "2026-12-20")]).toEqual([]);
  });

  it("the warning names the person and what to do", () => {
    const text = describeAnomaly(
      "not_paid_here_has_days",
      { approved_days: 2, leave_days: 0, earlier_days: 0 },
      "Musa Ibrahim",
    );
    expect(text.title).toBe("Not paid here, but has days or leave · Musa Ibrahim");
    expect(text.body).toContain("they have 2 days approved");
    expect(text.body).toContain("This run pays none of that");
    expect(text.body).not.toContain("still owed here");
    // Only earlier days: nothing to pay outside, and it says so.
    const owed = describeAnomaly(
      "not_paid_here_has_days",
      { approved_days: 0, leave_days: 0, earlier_days: 2 },
      "Musa Ibrahim",
    );
    expect(owed.body).toContain(owedHereText(2));
    expect(owed.body).not.toContain("pay it yourself");
  });

  const back = (over: Record<string, unknown> = {}) =>
    broughtBackSchema.parse([
      {
        worker_id: ID,
        name: "Musa Ibrahim",
        staff_id: "PR-1",
        since: "2026-10-20",
        reason: "Never moved after all",
        set_at: "2026-12-21T10:00:00Z",
        set_by: "Hauwa Bello",
        since_last: true,
        missed: [],
        gap: [],
        owed_days: 0,
        ...over,
      },
    ])[0]!;

  it("names who is paid here again, who said so and what a missed-worker run still pays", () => {
    const missed = [{ start: "2026-10-20", end: "2026-11-19", days: 2 }];
    const person = back({ missed, owed_days: 1 });
    expect(broughtBackRows([person])).toEqual([
      {
        label: "Paid here again: Musa Ibrahim (PR-1)",
        after:
          "Never moved after all. From 20 Oct 2026, set by Hauwa Bello. This run pays 1 day still owed from earlier pay cycles they were paid here in. An approved run left them out of 20 Oct to 19 Nov 2026, with 2 days approved. This run doesn't pay that cycle: only a missed-worker run does. Pay it there only if it wasn't paid outside.",
      },
    ]);
    expect(broughtBackSentence([person])).toBe(
      " 1 person paid here again after being paid outside Metalira; 1 still has a missed cycle to pay.",
    );
    // Someone here only for the PAYE warning isn't news on every run.
    expect(broughtBackRows([back({ since_last: false, gap: [missed[0]] })])).toEqual([]);
    const text = describeAnomaly(
      "paid_here_again",
      { since: "2026-10-20", missed: ["2026-10-20/2026-11-19/2"] },
      "Musa Ibrahim",
    );
    expect(text.body).toContain("20 Oct to 19 Nov 2026, with 2 days approved");
    expect(text.body).toContain("on every run until one does");
  });

  it("says plainly that a mid-year gap can't be recorded, and never offers the opening balance", () => {
    const text = describeAnomaly("paye_gap_outside", { gap: ["2026-09-20/2026-10-19"] }, "Musa");
    expect(text.body).toContain("20 Sep to 19 Oct 2026");
    expect(text.body).toContain("can't be recorded here yet");
    expect(text.body).toContain("your accountant");
    expect(text.body).not.toContain("opening balance");
  });

  it("fits a Lira card however many people and however long the reasons", () => {
    const many = people(
      ...Array.from({ length: 60 }, (_, i) =>
        row({ name: `Worker Number ${i}`, reason: "x".repeat(300), approved_days: 2 }),
      ),
    );
    const again = Array.from({ length: 40 }, () =>
      back({
        reason: "y".repeat(300),
        missed: [{ start: "2026-10-20", end: "2026-11-19", days: 0 }],
      }),
    );
    const rows = runPeopleCardRows(many, again);
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.after.length).toBeLessThanOrEqual(200);
      expect(r.label.length).toBeLessThanOrEqual(200);
      expect(r.after).toMatch(/ and \d+ more$/);
      expect(r.after).not.toMatch(/xxx|yyy/);
    }
    expect(rows[0]!.after).toContain("Worker Number 0 (2 days)");
    const shown = rows[0]!.after.split(", ").length;
    expect(rows[0]!.after).toContain(` and ${60 - shown} more`);
    expect(runPeopleCardRows([], [])).toEqual([]);
  });
});
