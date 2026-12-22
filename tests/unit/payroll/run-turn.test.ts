/**
 * Slice 13.2: whose turn a run is, what is finished on it and which step it opens at, for every
 * run status, kind and the team shapes of slice 13.1. Finishable answers come from a small copy of
 * `payroll_run_finishable`'s and `payroll_run_deciders`' rules; the database twin is `tests/rls/run-turn.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { SUPER_ADMIN_PACKS } from "@/lib/access";
import { skippedText } from "@/lib/payroll/run-compare";
import { RUN_STEPS, type RunStatusName } from "@/lib/payroll/run-format";
import {
  dueText,
  openStep,
  rolePhrase,
  runProgress,
  runTurn,
  stageOf,
  type RunTurnFacts,
} from "@/lib/payroll/run-turn";
import {
  canApproveRun,
  canMakeBankFile,
  canPrepareRun,
  payrollTeam,
  payrollTeamFix,
  payrollTeamFixFor,
  seesTeamGap,
  type PayrollMember,
  type RunFinishable,
} from "@/lib/setup/readiness";

const member = (
  userId: string,
  packs: string[],
  more: Partial<PayrollMember> = {},
): PayrollMember => ({ userId, packs, confirmed: true, payrollShown: true, ...more });

const owner = member("owner", ["owner"]);
const owner2 = member("owner2", ["owner"]);
const hr = member("hr", ["hr"]);
const finance = member("finance", ["finance"]);
const finance2 = member("finance2", ["finance"]);
const unconfirmed = member("waiting", ["finance"], { confirmed: false });
const hiding = member("hiding", ["finance"], { payrollShown: false });
const superAdmin = member("super", [...SUPER_ADMIN_PACKS]);
const both = member("both", ["hr", "finance"]);

/** 13.1's teams (tests/rls/payroll-team.test.ts). */
const TEAMS: Record<string, PayrollMember[]> = {
  "one owner": [owner],
  "owner and HR": [owner, hr],
  "two owners": [owner, owner2],
  "owner and Finance": [owner, finance],
  "owner, HR and Finance": [owner, hr, finance],
  "owner and unconfirmed Finance": [owner, unconfirmed],
  "owner, HR and unconfirmed Finance": [owner, hr, unconfirmed],
  "owner and Finance hiding Payroll": [owner, hiding],
  "owner and super admin": [owner, superAdmin],
  "owner and a role holding HR and Finance": [owner, both],
};

/** Someone approves who didn't touch it, someone makes the file, and another one releases. */
function finishableOf(
  members: readonly PayrollMember[],
  touched: ReadonlySet<string>,
  maker: string | null,
): RunFinishable {
  const deciders = members.filter((m) => canApproveRun(m) && !touched.has(m.userId));
  if (deciders.length === 0) return "no_approver";
  const makers = maker
    ? members.filter((m) => m.userId === maker)
    : members.filter(canMakeBankFile);
  return makers.some((k) => deciders.some((d) => d.userId !== k.userId)) ? "yes" : "no_releaser";
}

/** `payroll_run_deciders`' rule: who the run's next step can't wait for. */
function barredOf(
  members: readonly PayrollMember[],
  touched: ReadonlySet<string>,
  status: RunStatusName,
  maker: string | null,
): Set<string> {
  const bars = (m: PayrollMember) => {
    if (status === "draft" || status === "review") return touched.has(m.userId);
    if (maker !== null) return touched.has(m.userId) || m.userId === maker;
    return !members.some(
      (y) => y.userId !== m.userId && canApproveRun(y) && !touched.has(y.userId),
    );
  };
  return new Set(members.filter((m) => canMakeBankFile(m) && bars(m)).map((m) => m.userId));
}

/** The facts of a run: `touchers` did its work, `records` hold something it was worked out from. */
type Given = Partial<RunTurnFacts> & {
  touchers?: ReadonlySet<string>;
  records?: ReadonlySet<string>;
};

function facts({ touchers = new Set(["hr"]), records, ...over }: Given = {}): RunTurnFacts {
  const members = over.members ?? TEAMS["owner, HR and Finance"]!;
  const touched = new Set([...touchers, ...(records ?? [])]);
  const file = (over.status === "released" ? over.supplement : over.file) ?? null;
  return {
    runId: "run",
    kind: "regular",
    status: "draft",
    discarded: false,
    calculated: true,
    needsRecalculation: false,
    outOfDate: false,
    checkedAt: null,
    returned: null,
    mustFix: 0,
    toCheck: 0,
    openDays: 0,
    reversalWaitingId: null,
    file: null,
    unpaid: 0,
    payslipsToMake: 0,
    finishable: finishableOf(members, touched, over.file?.madeBy ?? null),
    teamGap: payrollTeam(members).gap,
    workedOn: touchers,
    barred: barredOf(members, touched, over.status ?? "draft", file?.madeBy ?? null),
    supplement: null,
    calculatedAt: "19 Oct 2026, 14:05",
    members,
    viewerId: "hr",
    payDate: "2026-10-25",
    fileDay: "2026-10-23",
    today: "2026-10-20",
    ...over,
  };
}
const turn = (over: Given = {}) => runTurn(facts(over));

describe("a draft", () => {
  it.each([
    [{ calculated: false }, "recalculate this run", "period"],
    [{ needsRecalculation: true, mustFix: 3 }, "recalculate this run", "period"],
    [{ outOfDate: true, toCheck: 1 }, "recalculate this run", "period"],
    [{ mustFix: 2, toCheck: 4 }, "fix 2 problems", "anomalies"],
    [{ mustFix: 1 }, "fix 1 problem", "anomalies"],
    [{ toCheck: 4 }, "check 4 things", "anomalies"],
    [{ toCheck: 1 }, "check 1 thing", "anomalies"],
    [{}, "submit it for approval", "submit"],
  ] as const)("%o opens at the step that needs the preparer", (over, title, step) => {
    const t = turn(over);
    expect(t).toMatchObject({ who: "you", title: `Your turn: ${title}`, step });
    expect(t.action?.href.startsWith(`/app/payroll/run?step=${step}`)).toBe(true);
    expect(t.by).toBe("By 23 Oct 2026, the last working day before pay day (25 Oct 2026).");
  });

  it("says why it was returned until the run is put right", () => {
    const returned = "Musa's overtime is missing";
    expect(turn({ returned })).toMatchObject({ who: "you", step: "period" });
    for (const over of [
      { returned },
      { returned, needsRecalculation: true },
      { returned, mustFix: 1 },
    ]) {
      expect(turn(over).detail).toContain(returned);
    }
  });

  it("belongs to whoever is on it; another preparer is told what changing it costs", () => {
    const seen = turn({ viewerId: "owner" });
    expect(seen).toMatchObject({
      who: "others",
      title: "Waiting for HR to finish checking",
      action: null,
    });
    expect(seen.detail).toBe("If you change this draft yourself, you can't approve it.");
    expect(turn({ viewerId: "finance" })).toMatchObject({ who: "others", detail: null });
    // The one who prepared it has left: anyone who may prepare carries on.
    expect(turn({ viewerId: "owner", touchers: new Set(["gone"]) }).who).toBe("you");
  });
});

describe("waiting for approval", () => {
  const review = (over: Given) => turn({ status: "review", ...over });
  it("is the approver's turn, and names roles to everyone else", () => {
    expect(review({ viewerId: "finance" })).toMatchObject({
      who: "you",
      title: "Your turn: approve or return this run",
      step: "submit",
      action: { label: "Check and approve", href: "/app/payroll/run?step=submit" },
    });
    expect(review({ viewerId: "hr" })).toMatchObject({
      who: "others",
      title: "Waiting for Finance or an owner to approve",
      action: null,
    });
  });

  it("tells an approver who changed the run, or its tax records, that someone else decides", () => {
    const own = review({ viewerId: "owner", touchers: new Set(["owner"]) });
    expect(own).toMatchObject({ who: "others", title: "Waiting for Finance to approve" });
    expect(own.detail).toContain("You prepared or changed this run");
    const tax = review({ viewerId: "owner", records: new Set(["owner"]) });
    expect(tax.who).toBe("others");
    expect(tax.detail).toContain("tax records");
  });

  it("says someone else in Finance, or another owner, never who isn't confirmed", () => {
    const team = [owner, hr, finance, finance2];
    expect(
      review({ members: team, viewerId: "finance", touchers: new Set(["hr", "finance"]) }).title,
    ).toBe("Waiting for someone else in Finance or an owner to approve");
    // An unconfirmed Finance person changes nothing in what the others read.
    const waiting = review({ members: [owner, hr, unconfirmed], viewerId: "hr" });
    const confirmed = review({
      members: [owner, hr, { ...unconfirmed, confirmed: true }],
      viewerId: "hr",
    });
    expect(waiting).toEqual(confirmed);
    expect(review({ members: [owner, hr, unconfirmed], viewerId: "waiting" })).toMatchObject({
      who: "others",
      title: "Waiting for an owner to approve",
      detail: null,
    });
  });

  it("says nobody can finish it, with the fix only for those who can give it", () => {
    const members = TEAMS["owner and unconfirmed Finance"]!;
    const touchers = new Set(["owner"]);
    const boss = review({ members, touchers, viewerId: "owner" });
    expect(boss).toMatchObject({ who: "nobody", action: null });
    expect(boss.detail).toContain("An owner needs to confirm");
    const waiting = review({ members, touchers, viewerId: "waiting" });
    expect(waiting.who).toBe("nobody");
    expect(waiting.detail).not.toMatch(/confirm/i);
  });
});

describe("approved", () => {
  const approved = (over: Given) => turn({ status: "approved", ...over });
  it("the file is made by someone who leaves a releaser", () => {
    expect(approved({ viewerId: "finance" })).toMatchObject({
      who: "you",
      title: "Your turn: make the bank file",
      step: "pay",
    });
    expect(approved({ viewerId: "hr" }).title).toBe(
      "Waiting for Finance or an owner to make the bank file",
    );
    // Two owners: the one who prepared makes the file, so the other can release.
    const two = { members: TEAMS["two owners"]!, touchers: new Set(["owner"]) };
    expect(approved({ ...two, viewerId: "owner" }).who).toBe("you");
    const other = approved({ ...two, viewerId: "owner2" });
    expect(other).toMatchObject({
      who: "others",
      title: "Waiting for another owner to make the bank file",
    });
    expect(other.detail).toBe("If you make the file, nobody is left to release the run.");
  });

  it("then it is uploaded, then released by someone else", () => {
    const made = { madeBy: "finance", downloaded: false };
    expect(approved({ file: made, viewerId: "finance" }).title).toContain("download the bank file");
    const file = { madeBy: "finance", downloaded: true };
    expect(approved({ file, viewerId: "owner" })).toMatchObject({
      who: "you",
      title: "Your turn: release this run",
      step: "pay",
    });
    expect(approved({ file, viewerId: "finance" })).toMatchObject({
      who: "others",
      title: "Waiting for an owner to release",
      detail: "You made the bank file, so someone else releases the run.",
    });
  });

  it("waits for a reversal, and says when nobody is left to release", () => {
    expect(approved({ reversalWaitingId: "rev", viewerId: "owner" })).toMatchObject({
      who: "others",
      action: { href: "/app/payroll/rev?step=submit" },
    });
    expect(approved({ finishable: "no_releaser", viewerId: "owner" }).who).toBe("nobody");
  });
});

describe("finished, reversed and discarded runs", () => {
  it("a released run is finished once everyone is paid and every payslip is made", () => {
    expect(turn({ status: "released" })).toMatchObject({ who: "done", step: "pay", by: null });
    expect(
      turn({ status: "released", unpaid: 2, payslipsToMake: 1, viewerId: "finance" }).title,
    ).toBe("Your turn: pay 2 people left out of the bank file");
    expect(turn({ status: "released", unpaid: 1, viewerId: "hr" }).title).toBe(
      "Waiting for Finance or an owner to pay 1 person left out of the bank file",
    );
    expect(turn({ status: "released", payslipsToMake: 1, viewerId: "finance" })).toMatchObject({
      title: "Your turn: make 1 payslip PDF",
      action: { href: "/app/payroll/run/payslips" },
    });
  });
  it("nothing is asked of anyone on the rest", () => {
    expect(turn({ discarded: true })).toMatchObject({ who: "done", step: "period" });
    expect(turn({ status: "reversed" })).toMatchObject({ who: "done", step: "period" });
    for (const status of ["draft", "approved"] as const) {
      expect(turn({ kind: "reversal", status })).toMatchObject({ who: "done", step: "submit" });
    }
    expect(turn({ kind: "reversal", status: "review", viewerId: "finance" })).toMatchObject({
      who: "you",
      by: null,
      action: { label: "Decide the reversal" },
    });
  });
});

describe("every team, whoever prepared it", () => {
  for (const [name, members] of Object.entries(TEAMS)) {
    for (const preparer of members.filter(canPrepareRun)) {
      it(`${name}, prepared by ${preparer.userId}: someone is asked exactly while it can go on`, () => {
        const touchers = new Set([preparer.userId]);
        const stages: Partial<RunTurnFacts>[] = [
          { status: "draft" },
          { status: "review" },
          { status: "approved" },
          ...members.filter(canMakeBankFile).flatMap((m) => [
            { status: "approved" as const, file: { madeBy: m.userId, downloaded: false } },
            { status: "approved" as const, file: { madeBy: m.userId, downloaded: true } },
          ]),
        ];
        for (const stage of stages) {
          const answer = finishableOf(members, touchers, stage.file?.madeBy ?? null);
          const seen = members.map((m) => ({
            m,
            t: runTurn(facts({ ...stage, members, touchers, viewerId: m.userId })),
          }));
          const asked = seen.filter((x) => x.t.who === "you");
          const label = `${JSON.stringify(stage)} ${answer}`;
          if (stage.status === "draft") {
            expect(
              asked.map((x) => x.m.userId),
              label,
            ).toEqual([preparer.userId]);
            continue;
          }
          if (answer === "yes") expect(asked.length, label).toBeGreaterThan(0);
          for (const { m, t } of asked) {
            // Never told to do what the database would refuse.
            if (
              stage.status === "review" ||
              (stage.file?.downloaded && t.title.includes("release"))
            ) {
              expect(canApproveRun(m) && !touchers.has(m.userId), label).toBe(true);
              expect(m.userId, label).not.toBe(stage.file?.madeBy);
            } else expect(canMakeBankFile(m), label).toBe(true);
          }
          for (const { t } of seen) {
            expect(`${t.title} ${t.detail ?? ""}`, label).not.toMatch(
              /unconfirmed|isn't confirmed/i,
            );
            if (t.who !== "you") expect(t.action, label).toBeNull();
          }
        }
      });
    }
  }
});

describe("a tick means finished", () => {
  const base = facts();
  const STATUSES: RunStatusName[] = ["draft", "review", "approved", "released", "reversed"];
  it("for every status and kind", () => {
    const table = (kind: RunTurnFacts["kind"]) =>
      Object.fromEntries(
        STATUSES.map((status) => [
          status,
          Object.values(runProgress({ ...base, kind, status }).stages).join(" "),
        ]),
      );
    const run = {
      draft: "todo todo todo todo",
      review: "done todo todo todo",
      approved: "done done todo todo",
      released: "done done done done",
      reversed: "done done not_needed not_needed",
    };
    expect(table("regular")).toEqual(run);
    expect(table("off_cycle")).toEqual(run);
    expect(table("reversal")).toMatchObject({
      draft: "not_needed not_needed not_needed not_needed",
      review: "done todo not_needed not_needed",
      approved: "done done not_needed not_needed",
    });
    expect(
      Object.values(runProgress({ ...base, discarded: true }).stages).every(
        (s) => s === "not_needed",
      ),
    ).toBe(true);
  });

  it("on a draft, only what is really finished", () => {
    const steps = (over: Given) => {
      const s = runProgress({ ...base, ...over }).steps;
      return RUN_STEPS.filter((x) => s[x.id] === "done").map((x) => x.id);
    };
    expect(steps({})).toEqual(["period", "timesheets", "anomalies"]);
    expect(steps({ toCheck: 1, openDays: 1 })).toEqual(["period"]);
    expect(steps({ mustFix: 1 })).toEqual(["period", "timesheets"]);
    expect(steps({ calculated: false })).toEqual([]);
    expect(steps({ needsRecalculation: true })).toEqual([]);
    expect(steps({ returned: "Wrong rate" })).toEqual(["timesheets", "anomalies"]);
  });

  it("a released run isn't finished while someone is unpaid or a payslip isn't made", () => {
    const p = runProgress({ ...base, status: "released", unpaid: 1, payslipsToMake: 1 });
    expect(p.stages).toMatchObject({ pay: "todo", payslips: "todo", approve: "done" });
  });
});

it("old links open their own step, anything else the one whose turn it is", () => {
  for (const s of RUN_STEPS) expect(openStep(s.id, { step: "submit" })).toBe(s.id);
  expect(openStep(undefined, { step: "submit" })).toBe("submit");
  expect(openStep("nonsense", { step: "pay" })).toBe("pay");
  expect(RUN_STEPS.map((s) => stageOf(s.id))).toEqual([
    "check",
    "check",
    "check",
    "check",
    "check",
    "approve",
    "pay",
  ]);
});

it("words the deadline from pay day and the last working day before it", () => {
  const f = { payDate: "2026-10-25", fileDay: "2026-10-23" };
  expect(dueText({ ...f, today: "2026-10-23" })).toMatch(/^By today, the last working day/);
  expect(dueText({ ...f, today: "2026-10-24" })).toMatch(/^As soon as you can/);
  expect(dueText({ ...f, today: "2026-10-25" })).toBe("Today is pay day.");
  expect(dueText({ ...f, today: "2026-10-26" })).toBe("Pay day was 25 Oct 2026.");
  expect(dueText({ ...f, fileDay: "2026-10-25", today: "2026-10-20" })).toBe(
    "By 25 Oct 2026, pay day.",
  );
});

it("names a person who holds several roles once", () => {
  expect(rolePhrase([both, finance], null, ["finance", "owner"])).toBe("Finance");
  expect(rolePhrase([], null, ["finance"])).toBeNull();
});

describe("the inputs changed after it was worked out (an approval refused, 12.9's included)", () => {
  const inReview = {
    status: "review",
    outOfDate: true,
    checkedAt: "20 Oct 2026, 09:12",
  } as const;

  it("asks the approver to check it again, says no more than the check found, and still opens at Approve", () => {
    const t = turn({ ...inReview, viewerId: "finance" });
    expect(t).toMatchObject({
      who: "you",
      title: "Your turn: check this run again",
      step: "submit",
    });
    expect(t.detail).toBe(
      "When last checked, on 20 Oct 2026, 09:12, something it was worked out from had changed. Checking again shows whether it still has. If it has, return the run to be recalculated.",
    );
  });

  it("tells HR it waits to be checked again, not for approval", () => {
    expect(turn({ ...inReview, viewerId: "hr" })).toMatchObject({
      who: "others",
      title: "Waiting for Finance or an owner to check it again",
      detail:
        "When last checked, on 20 Oct 2026, 09:12, something it was worked out from had changed.",
    });
  });

  it("doesn't tick Check while it is out of date, and does once it is approved", () => {
    expect(runProgress(facts(inReview)).stages.check).toBe("todo");
    expect(runProgress(facts({ status: "approved", outOfDate: true })).stages.check).toBe("done");
  });

  it("once returned, HR recalculates before anything else", () => {
    const t = turn({ outOfDate: true, returned: "Who clocks in changed" });
    expect(t.title).toBe("Your turn: recalculate this run");
    expect(t.detail).toContain("Who clocks in changed");
    expect(runProgress(facts({ outOfDate: true })).steps.period).toBe("todo");
  });

  it("never touches a reversal", () => {
    const t = turn({ ...inReview, kind: "reversal", viewerId: "finance" });
    expect(t.title).toBe("Your turn: approve or return this reversal");
  });
});

describe("records only the database sees (a rent proof, who is paid, an agreement)", () => {
  it("HR prepared, an owner checked a proof: the owner makes the file, so Finance can release", () => {
    const over = {
      status: "approved",
      records: new Set(["owner"]),
      members: [owner, hr, finance],
    } as const;
    expect(turn({ ...over, viewerId: "finance" })).toMatchObject({
      who: "others",
      title: "Waiting for an owner to make the bank file",
    });
    expect(turn({ ...over, viewerId: "owner" }).who).toBe("you");
    const file = { madeBy: "owner", downloaded: true };
    expect(turn({ ...over, file, viewerId: "hr" }).title).toBe("Waiting for Finance to release");
  });

  it("the others get neutral wording; only the person concerned is told why", () => {
    const over = { status: "review", records: new Set(["owner"]) } as const;
    expect(turn({ ...over, viewerId: "hr" })).toMatchObject({
      title: "Waiting for Finance to approve",
      detail: null,
    });
    expect(turn({ ...over, viewerId: "owner" }).detail).toContain("You entered or checked");
  });
});

describe("an unconfirmed Finance person on an approved run", () => {
  const over = {
    status: "approved",
    members: [owner, owner2, unconfirmed],
    touchers: new Set(["owner"]),
  } as const;

  it("the file goes to someone who leaves a real releaser, and nothing says why", () => {
    const second = turn({ ...over, viewerId: "owner2" });
    expect(second.title).toBe("Waiting for Finance or another owner to make the bank file");
    expect(turn({ ...over, viewerId: "waiting" }).who).toBe("you");
    for (const t of [second, turn({ ...over, viewerId: "owner" })]) {
      expect(JSON.stringify(t)).not.toMatch(/confirm/i);
    }
  });

  it("releasing waits on it by role, confirmed or not", () => {
    const file = { madeBy: "owner", downloaded: true };
    expect(turn({ ...over, file, viewerId: "owner" }).title).toBe(
      "Waiting for Finance or another owner to release",
    );
  });
});

describe("a supplementary file for people left out", () => {
  const released = (over: Given) => turn({ status: "released", unpaid: 1, ...over });
  it("is downloaded and uploaded first, then confirmed by someone else", () => {
    const waiting = { madeBy: "finance", downloaded: false };
    expect(released({ supplement: waiting, viewerId: "finance" }).title).toContain("download");
    expect(released({ supplement: waiting, viewerId: "hr" }).title).toBe(
      "Waiting for Finance or an owner to upload the supplementary file",
    );
    const sent = { madeBy: "finance", downloaded: true };
    expect(released({ supplement: sent, viewerId: "owner" })).toMatchObject({
      who: "you",
      title: "Your turn: confirm the supplementary file went to the bank",
    });
    const maker = released({ supplement: sent, viewerId: "finance" });
    expect(maker).toMatchObject({
      who: "others",
      title: "Waiting for an owner to confirm the supplementary file",
      action: null,
    });
    // Never nudged into replacing a file that may already be at the bank.
    expect(maker.detail).toContain("don't make another");
  });

  it("nobody left to confirm it is said, not blamed on the maker", () => {
    const sent = { madeBy: "finance", downloaded: true };
    const over = { supplement: sent, records: new Set(["owner"]) };
    expect(released({ ...over, viewerId: "finance" })).toMatchObject({
      who: "nobody",
      action: null,
    });
  });

  it("one not made yet goes to someone who leaves a person to confirm it", () => {
    const over = { records: new Set(["owner"]) };
    expect(released({ ...over, viewerId: "finance" }).title).toBe(
      "Waiting for an owner to pay 1 person left out of the bank file",
    );
    expect(released({ ...over, viewerId: "owner" }).who).toBe("you");
  });

  it("asks nobody to make or upload one that nobody is left to confirm", () => {
    const over = { records: new Set(["owner", "finance"]) };
    for (const viewerId of ["owner", "finance"]) {
      expect(released({ ...over, viewerId })).toMatchObject({
        who: "nobody",
        title: "Nobody is left to confirm a supplementary file",
        detail: "Add a second person, or pay them yourself and mark them paid outside the file.",
      });
    }
    expect(released({ ...over, viewerId: "hr" })).toMatchObject({
      who: "nobody",
      detail: "Add a second person.",
      action: null,
    });
    // Once a file waits, the people on it can't be marked paid outside it (MLPM7).
    const waiting = { madeBy: "finance", downloaded: false };
    for (const viewerId of ["owner", "finance", "hr"]) {
      expect(released({ ...over, supplement: waiting, viewerId })).toMatchObject({
        who: "nobody",
        title: "Nobody is left to confirm a supplementary file",
        detail: "Add a second person before this one goes to your bank.",
        action: null,
      });
    }
  });
});

it("a super admin, whose packs hold HR and Finance too, is called a super admin", () => {
  const members = [owner, superAdmin, finance];
  const touchers = new Set(["owner"]);
  expect(turn({ status: "review", members, touchers, viewerId: "owner" }).title).toBe(
    "Waiting for Finance or a super admin to approve",
  );
  expect(
    turn({ status: "review", members, touchers: new Set(["super"]), viewerId: "super" }).title,
  ).toBe("Waiting for Finance or an owner to approve");
  expect(turn({ members, touchers: new Set(["super"]), viewerId: "owner" }).title).toBe(
    "Waiting for a super admin to finish checking",
  );
});

it("a finished check says when it was worked out", () => {
  expect(turn().detail).toContain("as last worked out on 19 Oct 2026, 14:05");
});

it("says which approved runs the comparison skipped", () => {
  expect(skippedText(["2026-11-19"])).toBe(
    "November 2026 is approved but not released, so it isn't used here.",
  );
  expect(skippedText(["2026-10-19", "2026-11-19"])).toBe(
    "October 2026 and November 2026 are approved but not released, so they aren't used here.",
  );
});

it("names a confirmation or a hidden Payroll only to owners and super admins", () => {
  for (const gap of ["confirm_finance", "show_payroll", "confirm_and_show"] as const) {
    expect(payrollTeamFixFor(gap, false)).toBe("Your team can't take a run to release yet.");
    expect(payrollTeamFixFor(gap, true)).toBe(payrollTeamFix(gap));
  }
  expect(payrollTeamFixFor("add_person", false)).toBe(payrollTeamFix("add_person"));
  expect(seesTeamGap(["hr", "finance", "admin"])).toBe(false);
  expect(seesTeamGap(SUPER_ADMIN_PACKS)).toBe(true);
});
