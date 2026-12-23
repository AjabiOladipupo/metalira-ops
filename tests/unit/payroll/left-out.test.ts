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

  it("late leave to check by hand, and a leaver's, say what to do (12.8c)", () => {
    const detail = {
      request_id: ID,
      period_start: "2026-09-20",
      period_end: "2026-10-19",
      from: "2026-10-05",
      to: "2026-10-09",
      older: true,
      corrected: false,
    };
    const older = describeAnomaly("leave_by_hand", detail, "Musa Ibrahim");
    expect(older.title).toBe("Late leave to check · Musa Ibrahim");
    expect(older.body).toContain("doesn't take this one back by itself");
    const both = describeAnomaly(
      "leave_by_hand",
      {
        ...detail,
        older: false,
        corrected: true,
        correction_kobo: "5000000",
        correction_runs: ["2026-10-20/2026-11-19"],
      },
      "Musa Ibrahim",
    );
    expect(both.body).toContain(
      "takes it back by itself, and someone also added a deduction of ₦50,000.00",
    );
    expect(both.body).toContain("on the run for 20 Oct to 19 Nov 2026");
    const pending = (extra: Record<string, unknown>) =>
      describeAnomaly(
        "leave_correction_pending",
        { arrears: 1, refunds: 0, ...extra },
        "Musa Ibrahim",
      ).body;
    expect(pending({ final_pay: true })).toContain("settle it outside payroll");
    expect(pending({ final_pay: true })).not.toContain("correction run");
    expect(pending({})).toContain("Settle it with a correction run");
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
        excluded: false,
        since_last: true,
        missed: [],
        gap: [],
        owed_days: 0,
        old_days: 0,
        settled: [],
        outside: null,
        ...over,
      },
    ])[0]!;

  const missedCycle = (over: Record<string, unknown> = {}) => ({
    run_id: ID,
    start: "2026-10-20",
    end: "2026-11-19",
    days: 2,
    can_run: true,
    ...over,
  });

  it("names who is paid here again, who said so and what a missed-worker run still pays", () => {
    const missed = [missedCycle()];
    const person = back({ missed, owed_days: 1 });
    expect(broughtBackRows([person])).toEqual([
      {
        label: "Paid here again: Musa Ibrahim (PR-1)",
        after:
          "Never moved after all. From 20 Oct 2026, set by Hauwa Bello. This run pays 1 day still owed from earlier pay cycles they were paid here in. An approved run left them out of 20 Oct to 19 Nov 2026, with 2 days approved. A regular run never pays that cycle. If it's owed here, pay it on a missed-worker run. If it was paid outside, mark it settled there.",
      },
    ]);
    expect(broughtBackSentence([person])).toBe(
      " 1 person paid outside Metalira before: check each one; 1 still has a missed cycle to pay or settle.",
    );
    // Someone here only for the PAYE warning isn't news on every run.
    expect(
      broughtBackRows([
        back({ since_last: false, gap: [{ start: "2026-10-20", end: "2026-11-19" }] }),
      ]),
    ).toEqual([]);
    const text = describeAnomaly(
      "paid_here_again",
      { since: "2026-10-20", missed: ["2026-10-20/2026-11-19/2"] },
      "Musa Ibrahim",
    );
    expect(text.body).toContain("20 Oct to 19 Nov 2026, with 2 days approved");
    expect(text.body).toContain("on every run until then");
    const late = describeAnomaly(
      "paid_here_again",
      { since: "2026-10-20", missed: ["2026-10-20/2026-11-19/2/late"], old_days: 1, settled: 1 },
      "Musa Ibrahim",
    );
    expect(late.body).toContain("A missed-worker run can't pay it any more");
    expect(late.body).toContain("1 day owed here is more than 400 days old");
    expect(late.body).toContain("marked as settled outside");
  });

  it("says a cycle too late for a missed-worker run is paid as a one-off, then settled", () => {
    const text = broughtBackRows([
      back({
        missed: [
          missedCycle(),
          missedCycle({ start: "2026-08-20", end: "2026-09-19", can_run: false }),
        ],
      }),
    ])[0]!.after;
    expect(text).toContain("If it's owed here, pay 20 Oct to 19 Nov 2026 on a missed-worker run.");
    expect(text).toContain(
      "A missed-worker run can't pay 20 Aug to 19 Sep 2026 any more: pay it as a one-off payment in a cycle they're paid here in, then mark it settled on their page.",
    );
  });

  it("keeps naming someone stopped again with a cycle still open, and says what was settled", () => {
    const [row] = broughtBackRows([
      back({
        excluded: true,
        since_last: false,
        missed: [missedCycle()],
        owed_days: 2,
        settled: [
          {
            undone: false,
            days: 3,
            start: null,
            end: null,
            reason: "Paid in cash",
            set_by: "Hauwa Bello",
          },
          {
            undone: true,
            days: null,
            start: "2026-08-20",
            end: "2026-09-19",
            reason: "Mistake",
            set_by: null,
          },
        ],
      }),
    ]);
    expect(row!.label).toBe("Still to settle: Musa Ibrahim (PR-1)");
    expect(row!.after).toContain("Not paid here from 20 Oct 2026");
    // The run pays nothing for someone it leaves out.
    expect(row!.after).not.toContain("This run pays");
    expect(row!.after).toContain(
      "Marked settled outside: 3 days owed here, by Hauwa Bello (Paid in cash).",
    );
    expect(row!.after).toContain(
      "No longer marked settled: the pay cycle 20 Aug to 19 Sep 2026, by a manager (Mistake).",
    );
  });

  it("tells whoever approves a missed-worker run that the approved run left them out, and why", () => {
    const outside = {
      start: "2026-10-20",
      end: "2026-11-19",
      reason: "Paid by the head office",
      set_at: "2026-11-18T10:00:00Z",
      set_by: "Hauwa Bello",
    };
    const [row] = broughtBackRows([back({ outside })]);
    expect(row!.label).toBe("Was paid outside in this cycle: Musa Ibrahim (PR-1)");
    const says =
      "The approved run for 20 Oct to 19 Nov 2026 left them out as paid outside Metalira: Paid by the head office. Set by Hauwa Bello on 18 Nov 2026. Check they weren't already paid.";
    expect(row!.after).toContain(says);
    expect(
      describeAnomaly(
        "was_paid_outside",
        {
          cycle: ["2026-10-20/2026-11-19"],
          reason: outside.reason,
          set_on: "2026-11-18",
          set_by: outside.set_by,
        },
        "Musa",
      ).body,
    ).toBe(says);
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
        missed: [missedCycle({ days: 0 })],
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
