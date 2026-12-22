/**
 * Slice 12.10: the run's "Leave days with no shift". Who sees how each day counts, who can answer,
 * what the form sends, and what an approver reads.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/server/payroll/run-actions", () => {
  const action = async () => null;
  return {
    acknowledgeAnomaliesAction: action,
    addAdjustmentAction: action,
    answerLeaveDaysAction: action,
    approveRunAction: action,
    carryInstalmentAction: action,
    createOffCycleRunAction: action,
    createRunAction: action,
    discardOffCycleRunAction: action,
    discardRegularRunAction: action,
    recalculateRunAction: action,
    removeAdjustmentAction: action,
    returnRunAction: action,
    submitRunAction: action,
  };
});

import { LeaveDaysPanel } from "@/app/app/payroll/_components/leave-days-panel";
import { leaveDayLines, type LeaveDay } from "@/lib/leave/no-shift-text";
import { leaveDaysSchema, type LeaveDaysPerson } from "@/server/payroll/leave-days";

const ID = "0d6b7c1a-6f0b-4a55-9d3a-0d7f6d1c2b3a";

const person = (over: Partial<LeaveDaysPerson> = {}): LeaveDaysPerson => ({
  workerId: ID,
  name: "Musa Bello",
  staffId: "ML-001",
  requestId: ID,
  typeName: "Unpaid leave",
  payPercent: 0,
  startDate: "2026-10-06",
  endDate: "2026-10-08",
  own: false,
  days: ["2026-10-06", "2026-10-07", "2026-10-08"].map((date) => ({
    date,
    how: "unclear" as const,
    working: false,
    applies: true,
    canAnswer: true,
    part: false,
    holiday: false,
  })),
  answers: [],
  effectKobo: null,
  ...over,
});

const show = (p: LeaveDaysPerson, canAnswer = true) =>
  renderToStaticMarkup(
    <LeaveDaysPanel
      people={[p]}
      asked={new Set([ID])}
      runId={ID}
      canAnswer={canAnswer}
      linkPeople
    />,
  );

describe("leave days with no shift on a run", () => {
  it("shows nothing when nobody has such days", () => {
    expect(
      renderToStaticMarkup(
        <LeaveDaysPanel people={[]} asked={new Set()} runId={ID} canAnswer linkPeople />,
      ),
    ).toBe("");
  });

  it("asks with nothing ticked, so no day is a working day by accident", () => {
    const html = show(person());
    expect(html).toContain("Say which were working days");
    expect(html).toContain('name="days" value="2026-10-06,2026-10-07,2026-10-08"');
    expect(html).toContain('name="working" value=""');
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).toContain("3 days nobody has answered for: 6 to 8 Oct 2026");
  });

  it("says a public holiday counts in the cycle only, and offers no answer in a cycle they joined in", () => {
    const [first, ...rest] = person().days;
    const holiday = show(person({ days: [{ ...first!, holiday: true }, ...rest] }));
    expect(holiday).toContain("public holiday: never taken as leave");
    const part = show(
      person({ days: person().days.map((d) => ({ ...d, canAnswer: false, part: true })) }),
    );
    expect(part).not.toContain("<form");
    expect(part).not.toContain("nobody has answered");
    expect(part).toContain("3 days of a paid cycle they joined or left in: 6 to 8 Oct 2026");
    expect(part).toContain("add an earning adjustment");
  });

  it("gives no form to the approver, or on one's own leave", () => {
    expect(show(person(), false)).not.toContain("<form");
    const own = show(person({ own: true }));
    expect(own).not.toContain("<form");
    expect(own).toContain("nobody changes their own pay");
  });

  it("tells the approver who answered, why and what it changes", () => {
    const html = show(
      person({
        days: [
          {
            date: "2026-10-06",
            how: "answer",
            working: true,
            applies: true,
            canAnswer: false,
            part: false,
            holiday: false,
          },
          {
            date: "2026-10-07",
            how: "answer",
            working: false,
            applies: true,
            canAnswer: false,
            part: false,
            holiday: false,
          },
        ],
        answers: [
          {
            at: "2026-10-19T09:00:00Z",
            by: "Ada Obi",
            reason: "Supervisor's plan",
            days: ["2026-10-06", "2026-10-07"],
            working: ["2026-10-06"],
          },
        ],
        effectKobo: -1_000_000n as LeaveDaysPerson["effectKobo"],
      }),
      false,
    );
    expect(html).toContain("take off ₦10,000");
    expect(html).toContain("Ada Obi");
    expect(html).toContain("working days 6 Oct 2026. Supervisor&#x27;s plan");
  });

  it("says in one line how the days were worked out", () => {
    const day = (date: string, over: Partial<LeaveDay>): LeaveDay => ({
      ...{ date, how: "weekly", working: true, applies: true },
      ...over,
    });
    expect(
      leaveDayLines([
        day("2026-10-06", {}),
        day("2026-10-07", {}),
        day("2026-10-08", { working: false }),
      ]),
    ).toEqual([
      "2 working days, from their usual week on the rota: 6 to 7 Oct 2026",
      "1 day off: 8 Oct 2026",
    ]);
    // Before the rule starts, a day it would decide is still open.
    expect(leaveDayLines([day("2026-10-06", { applies: false })])).toEqual([
      "1 day nobody has answered for: 6 Oct 2026",
    ]);
  });

  it("takes only days of the list, and a plain reason", () => {
    const ok = (v: Record<string, unknown>) =>
      leaveDaysSchema.safeParse({
        ...{ runId: ID, requestId: ID, days: "2026-10-06,2026-10-07", working: "2026-10-06" },
        reason: "Supervisor's plan",
        ...v,
      }).success;
    expect(ok({})).toBe(true);
    expect(ok({ working: "" })).toBe(true);
    expect(ok({ working: "2026-10-08" })).toBe(false);
    expect(ok({ days: "" })).toBe(false);
    expect(ok({ days: "soon" })).toBe(false);
    expect(ok({ reason: "" })).toBe(false);
  });
});
