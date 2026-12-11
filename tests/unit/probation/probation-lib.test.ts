/**
 * Slice L2.18: probation dates and presets (src/lib/probation.ts).
 * - End dates: the day before the same date N months later, or that month's last day when the
 *   date doesn't exist (month ends, leap years). The database's private.probation_end_date works
 *   it out the same way (tests/rls/probation.test.ts compares them).
 * - The preset table equals docs/RULES_NIGERIA.md: preset A only (3 months, no extension).
 * - The state never says "confirmed" without a person's decision.
 * - Reminder recipients: HR, else owners; never the employee.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  PROBATION_PRESETS,
  PROBATION_REMINDER_DAYS,
  probationCountdown,
  probationEndDate,
  probationState,
  writtenStatementDue,
} from "@/lib/probation";
import { pickProbationRecipients } from "@/server/people/probation-recipients";

describe("probationEndDate", () => {
  it.each([
    ["2026-01-01", 3, "2026-03-31"],
    ["2026-01-15", 3, "2026-04-14"],
    ["2026-12-04", 3, "2027-03-03"],
    // Month ends: the target date doesn't exist, so the month's last day.
    ["2026-11-30", 3, "2027-02-28"],
    ["2026-01-31", 3, "2026-04-30"],
    ["2026-12-31", 3, "2027-03-30"],
    ["2026-03-31", 3, "2026-06-30"],
    // Leap years.
    ["2027-11-30", 3, "2028-02-29"],
    ["2027-11-29", 3, "2028-02-28"],
    ["2028-02-29", 3, "2028-05-28"],
    ["2027-12-01", 3, "2028-02-29"],
    ["2026-12-01", 3, "2027-02-28"],
    // Across a year end, and other lengths.
    ["2026-10-01", 3, "2026-12-31"],
    ["2026-05-31", 1, "2026-06-30"],
    ["2026-01-29", 1, "2026-02-28"],
    ["2026-06-15", 12, "2027-06-14"],
  ])("%s + %i months ends %s", (start, months, end) => {
    expect(probationEndDate(start, months)).toBe(end);
  });

  it("refuses a date that isn't ISO or a length below 1", () => {
    expect(() => probationEndDate("4/12/2026", 3)).toThrow(RangeError);
    expect(() => probationEndDate("2026-12-04", 0)).toThrow(RangeError);
  });

  it("gives the s.7 written statement's date as 3 months from the start", () => {
    expect(writtenStatementDue("2026-11-30")).toBe("2027-02-28");
  });
});

describe("the presets equal docs/RULES_NIGERIA.md", () => {
  const docs = readFileSync(path.join(process.cwd(), "docs/RULES_NIGERIA.md"), "utf8");
  const section = docs.slice(docs.indexOf("## Probation presets"));

  it("keeps preset A only, as the owner decided", () => {
    expect(section).toContain(
      "keep preset A (3 months, no extension); presets B and C are dropped",
    );
    const row = section.split("\n").find((line) => line.startsWith('| A, "3 months"'));
    expect(row).toBeDefined();
    const cells = row!.split("|").map((c) => c.trim());
    expect(cells[2]).toBe("3 months from the start date");
    expect(cells[3]).toBe("None");
    const kept = PROBATION_PRESETS.filter((p) => p.letter !== null);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ letter: "A", months: 3, extensionAllowed: false });
    // No preset allows an extension (B and C dropped).
    expect(PROBATION_PRESETS.every((p) => p.extensionAllowed === false)).toBe(true);
  });

  it("reminds 14 days before the end date, as the docs say", () => {
    expect(section).toContain("A reminder goes to HR 14 days before the end date");
    expect(PROBATION_REMINDER_DAYS).toBe(14);
  });
});

describe("probationState", () => {
  const today = "2026-12-04";
  const base = { endsOn: "2027-03-03", decision: null, workerActive: true } as const;

  it("is on probation, then due within 14 days, then overdue: never confirmed on its own", () => {
    expect(probationState(base, today)).toBe("on_probation");
    expect(probationState({ ...base, endsOn: "2026-12-18" }, today)).toBe("due");
    expect(probationState({ ...base, endsOn: "2026-12-19" }, today)).toBe("on_probation");
    expect(probationState({ ...base, endsOn: "2026-12-04" }, today)).toBe("due");
    expect(probationState({ ...base, endsOn: "2026-12-03" }, today)).toBe("overdue");
    expect(probationState({ ...base, endsOn: "2026-01-01" }, today)).toBe("overdue");
  });

  it("follows a person's decision, and says when someone left another way", () => {
    expect(probationState({ ...base, decision: "confirmed" }, today)).toBe("confirmed");
    expect(probationState({ ...base, decision: "ended", workerActive: false }, today)).toBe(
      "ended",
    );
    expect(probationState({ ...base, workerActive: false }, today)).toBe("left");
  });

  it("counts down in plain words", () => {
    expect(probationCountdown("2026-12-04", today)).toBe("Ends today");
    expect(probationCountdown("2026-12-05", today)).toBe("Ends tomorrow");
    expect(probationCountdown("2026-12-14", today)).toBe("Ends in 10 days");
    expect(probationCountdown("2026-12-03", today)).toBe("Ended yesterday");
    expect(probationCountdown("2026-11-30", today)).toBe("Ended 4 days ago");
  });
});

describe("reminder recipients", () => {
  const owner = { userId: "u-owner", packs: ["owner"], workerId: null };
  const hr = { userId: "u-hr", packs: ["hr"], workerId: "w-hr" };
  const superAdmin = {
    userId: "u-super",
    packs: ["super_admin", "admin", "hr", "finance"],
    workerId: null,
  };

  it("emails HR first, never the employee themselves", () => {
    expect(pickProbationRecipients([owner, hr, superAdmin], "w-1")).toEqual(["u-hr"]);
    // HR's own probation goes to the owners and super admins.
    expect(pickProbationRecipients([owner, hr, superAdmin], "w-hr")).toEqual([
      "u-owner",
      "u-super",
    ]);
  });

  it("falls back to owners and super admins, at most 5", () => {
    const owners = Array.from({ length: 7 }, (_, i) => ({
      userId: `o${i}`,
      packs: ["owner"],
      workerId: null,
    }));
    expect(pickProbationRecipients(owners, "w-1")).toHaveLength(5);
  });
});
