import { formatDate } from "@/lib/dates";
import { RUN_STEPS, type RunStatusName, type RunStepId } from "@/lib/payroll/run-format";
import {
  canApproveRun,
  canMakeBankFile,
  canPrepareRun,
  payrollTeamFix,
  payrollTeamFixFor,
  runFinishableText,
  seesTeamGap,
  type PayrollMember,
  type PayrollTeamGap,
  type RunFinishable,
} from "@/lib/setup/readiness";

/**
 * Slice 13.2 (docs/PHASE_13.md): whose turn a payroll run is, what they do next, by when, and
 * which of its steps are finished. Pure. It only explains: every approval, bank file and release
 * is still decided by the database.
 *
 * Whoever isn't this person is named by role ("Finance", "another owner", "someone else in
 * Finance"), and for approving and releasing from every member with that role, confirmed or not. Who
 * should make the bank file is the exception: it goes by who can really release after them, so a
 * file nobody can release isn't made, and a careful reader may infer from it that a colleague can't
 * release yet. It never says who or why.
 */

export const RUN_STAGES = [
  { id: "check", label: "Check" },
  { id: "approve", label: "Approve" },
  { id: "pay", label: "Pay" },
  { id: "payslips", label: "Payslips" },
] as const;
export type RunStageId = (typeof RUN_STAGES)[number]["id"];

/** The steps under Check, in their order. */
export const CHECK_STEPS = RUN_STEPS.filter((s) => s.id !== "submit" && s.id !== "pay");

export function stageOf(step: RunStepId): RunStageId {
  return step === "submit" ? "approve" : step === "pay" ? "pay" : "check";
}

export interface RunTurnFacts {
  runId: string;
  kind: "regular" | "off_cycle" | "reversal";
  status: RunStatusName;
  discarded: boolean;
  /** The run has been worked out at least once. */
  calculated: boolean;
  needsRecalculation: boolean;
  /**
   * The last approval check since it was worked out found its inputs changed (a timesheet day, a
   * pay rate, leave, who clocks in): the database refuses to approve it until it is recalculated.
   */
  outOfDate: boolean;
  /**
   * When that check was made, as shown. The change may have been undone since: only checking again
   * says whether it still stands, so the screen never says more than what the check found.
   */
  checkedAt: string | null;
  /** Finance's reason when the run was returned and hasn't been worked out again since. */
  returned: string | null;
  /** Problems still open: ones to fix, and ones to check. */
  mustFix: number;
  toCheck: number;
  /** Of `toCheck`, how many are timesheet days still open. */
  openDays: number;
  /** A reversal of this approved run waits for approval. */
  reversalWaitingId: string | null;
  /** The bank file in force: who made it, and whether anyone has downloaded it. */
  file: { madeBy: string; downloaded: boolean } | null;
  /** A released run's supplementary file waiting to be confirmed, as `file`. */
  supplement: { madeBy: string; downloaded: boolean } | null;
  /** When the run was last worked out, as shown ("19 Nov 2026, 14:05"). */
  calculatedAt: string | null;
  /** People a released run hasn't paid yet (left out of its bank file). */
  unpaid: number;
  /** A released run's payslips without a PDF. */
  payslipsToMake: number;
  /** `payroll_run_finishable`; null when it wasn't asked or couldn't be read. */
  finishable: RunFinishable | null;
  /** What this company's team lacks (`payrollTeam`): put right before anything about one run. */
  teamGap: PayrollTeamGap | null;
  /**
   * Who is working on the run, read off the run itself: whose turn a draft is, and what to tell
   * the viewer about their own part. Who may decide comes from `barred`, never from this.
   */
  workedOn: ReadonlySet<string>;
  /**
   * Who the run's next step can't wait for (`payroll_run_deciders`): on a run in review and one
   * being released, whoever changed it or made the file; before a file is made, whoever would
   * leave nobody to release it. The database gives no reason.
   */
  barred: ReadonlySet<string>;
  members: readonly PayrollMember[];
  viewerId: string;
  payDate: string;
  /** Pay day, or the last working day before it (`bankFileDay`). */
  fileDay: string;
  today: string;
}

export type RunTurnWho = "you" | "others" | "nobody" | "done";

export interface RunTurn {
  who: RunTurnWho;
  /** "Your turn: approve this run", "Waiting for Finance to approve". */
  title: string;
  detail: string | null;
  /** "By 23 October 2026 …", or null when nothing is due. */
  by: string | null;
  /** The step the run opens at. */
  step: RunStepId;
  /** The one thing to do next, for the person whose turn it is. */
  action: { label: string; href: string } | null;
}

type Pack = "finance" | "owner" | "super_admin" | "hr";

const PREPARE_ORDER: readonly Pack[] = ["hr", "owner", "super_admin"];
const DECIDE_ORDER: readonly Pack[] = ["finance", "owner", "super_admin"];

const PLAIN: Record<Pack, string> = {
  finance: "Finance",
  owner: "an owner",
  super_admin: "a super admin",
  hr: "HR",
};
const SAME: Record<Pack, string> = {
  finance: "someone else in Finance",
  owner: "another owner",
  super_admin: "another super admin",
  hr: "someone else in HR",
};

/**
 * The role a person is known by here. An owner or super admin first: a super admin's packs hold HR
 * and Finance too, and nobody should be sent to look for them in Finance.
 */
function mainPack(m: PayrollMember, order: readonly Pack[]): Pack | null {
  const top = (["owner", "super_admin"] as const).find((p) => m.packs.includes(p));
  return top ?? order.find((p) => m.packs.includes(p)) ?? null;
}

/** "Finance or another owner": the others' roles, never a name. */
export function rolePhrase(
  others: readonly PayrollMember[],
  viewer: PayrollMember | null,
  order: readonly Pack[],
): string | null {
  const roles = new Set<Pack>();
  for (const m of others) {
    const pack = mainPack(m, order);
    if (pack) roles.add(pack);
  }
  const own = viewer ? mainPack(viewer, order) : null;
  const words = order.filter((p) => roles.has(p)).map((p) => (own === p ? SAME[p] : PLAIN[p]));
  if (words.length === 0) return null;
  return words.length === 1
    ? words[0]!
    : `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

/** When a run not released yet has to be done by. */
export function dueText(f: Pick<RunTurnFacts, "payDate" | "fileDay" | "today">): string {
  const pay = formatDate(f.payDate);
  if (f.today > f.payDate) return `Pay day was ${pay}.`;
  if (f.today === f.payDate) return "Today is pay day.";
  if (f.fileDay === f.payDate) return `By ${pay}, pay day.`;
  if (f.today > f.fileDay) {
    return `As soon as you can: pay day is ${pay}, and ${formatDate(f.fileDay)} was the last working day before it.`;
  }
  return `By ${f.today === f.fileDay ? "today" : formatDate(f.fileDay)}, the last working day before pay day (${pay}).`;
}

/** Whoever may approve the run by role, confirmed or not. */
const decides = (m: PayrollMember) => canApproveRun({ ...m, confirmed: true });

const people = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function runTurn(f: RunTurnFacts): RunTurn {
  const base = `/app/payroll/${f.runId}`;
  const at = (step: RunStepId, query = "") => `${base}?step=${step}${query}`;
  const viewer = f.members.find((m) => m.userId === f.viewerId) ?? null;
  const others = f.members.filter((m) => m.userId !== f.viewerId);
  const by = dueText(f);
  const done = (title: string, step: RunStepId, detail: string | null = null): RunTurn => ({
    who: "done",
    title,
    detail,
    by: null,
    step,
    action: null,
  });

  if (f.discarded) return done("Discarded", "period", "Nothing on this run is paid.");
  if (f.status === "reversed") {
    return done("Reversed", "period", "Nobody is paid from this run. Its period is open again.");
  }
  const reversal = f.kind === "reversal";
  if (reversal && f.status === "draft") {
    return done("The reversal was declined", "submit", "The run it named stays as it was.");
  }
  if (reversal && f.status !== "review") {
    return done("The reversal is finished", "submit", "It pays nothing, so there is no bank file.");
  }

  if (f.status === "draft") return draftTurn();

  if (f.status === "review") {
    const what = reversal ? "reversal" : "run";
    const due = reversal ? null : by;
    if (viewer && canApproveRun(viewer) && !f.barred.has(f.viewerId)) {
      if (f.outOfDate && !reversal) {
        return {
          who: "you",
          title: "Your turn: check this run again",
          detail: `${lastChecked()}. Checking again shows whether it still has. If it has, return the run to be recalculated.`,
          by: due,
          step: "submit",
          action: { label: "Check it again", href: at("submit") },
        };
      }
      return {
        who: "you",
        title: `Your turn: approve or return this ${what}`,
        detail: reversal
          ? "Read why it was asked for, then approve or decline it."
          : "Check it against the last run and the problems HR looked at.",
        by: due,
        step: "submit",
        action: {
          label: reversal ? "Decide the reversal" : "Check and approve",
          href: at("submit"),
        },
      };
    }
    return waiting(
      others.filter((m) => decides(m) && !f.barred.has(m.userId)),
      DECIDE_ORDER,
      (who) =>
        f.outOfDate && !reversal
          ? `Waiting for ${who} to check it again`
          : `Waiting for ${who} to approve`,
      (viewer && decides(viewer) ? whyNotViewer(what) : null) ??
        (f.outOfDate && !reversal ? `${lastChecked()}.` : null),
      "submit",
      due,
    );
  }

  if (f.status === "approved") {
    if (f.reversalWaitingId) {
      return {
        who: "others",
        title: "On hold: a reversal is waiting for approval",
        detail: "This run can't be released until the reversal is decided.",
        by,
        step: "pay",
        action: {
          label: "Open the reversal",
          href: `/app/payroll/${f.reversalWaitingId}?step=submit`,
        },
      };
    }
    const blocked = stuckText(true);
    if (blocked) {
      return { who: "nobody", title: STUCK, detail: blocked, by, step: "pay", action: null };
    }
    if (!f.file) return makeFileTurn();
    if (!f.file.downloaded) {
      if (viewer && canMakeBankFile(viewer)) {
        return {
          who: "you",
          title: "Your turn: download the bank file and upload it to your bank",
          detail: "Then someone who didn't prepare the run or make the file releases it.",
          by,
          step: "pay",
          action: { label: "Open the bank file", href: at("pay") },
        };
      }
      return waiting(
        others.filter(canMakeBankFile),
        DECIDE_ORDER,
        (who) => `Waiting for ${who} to upload the bank file`,
        null,
        "pay",
        by,
      );
    }
    const maker = f.file.madeBy;
    if (viewer && canApproveRun(viewer) && !f.barred.has(f.viewerId)) {
      return {
        who: "you",
        title: "Your turn: release this run",
        detail: "Once the bank file is at your bank, confirm it here.",
        by,
        step: "pay",
        action: { label: "Release the run", href: at("pay") },
      };
    }
    return waiting(
      others.filter((m) => decides(m) && !f.barred.has(m.userId)),
      DECIDE_ORDER,
      (who) => `Waiting for ${who} to release`,
      viewer && maker === f.viewerId && decides(viewer)
        ? "You made the bank file, so someone else releases the run."
        : viewer && decides(viewer)
          ? whyNotViewer("run")
          : null,
      "pay",
      by,
    );
  }

  // Released.
  const pays = viewer !== null && canMakeBankFile(viewer);
  if (f.supplement) return supplementTurn(f.supplement);
  if (f.unpaid > 0) {
    const n = people(f.unpaid, "person", "people");
    const detail = "Everyone else is paid. This run is released.";
    // Nobody can make a file and leave someone else to confirm it.
    if (!(pays && !f.barred.has(f.viewerId)) && safeMakers().length === 0) {
      return nobodyConfirms(
        pays
          ? "Add a second person, or pay them yourself and mark them paid outside the file."
          : "Add a second person.",
        pays,
      );
    }
    if (viewerMakesNext()) {
      return {
        who: "you",
        title: `Your turn: pay ${n} left out of the bank file`,
        detail,
        by: null,
        step: "pay",
        action: { label: "See who is left", href: at("pay") },
      };
    }
    return waiting(
      safeMakers(),
      DECIDE_ORDER,
      (who) => `Waiting for ${who} to pay ${n} left out of the bank file`,
      pays ? "If you make the supplementary file, nobody is left to confirm it." : detail,
      "pay",
      null,
    );
  }
  if (f.payslipsToMake > 0) {
    const n = people(f.payslipsToMake, "payslip PDF", "payslip PDFs");
    return {
      who: pays ? "you" : "others",
      title: pays
        ? `Your turn: make ${n}`
        : `Waiting for ${rolePhrase(others.filter(canMakeBankFile), viewer, DECIDE_ORDER) ?? "Finance"} to make ${n}`,
      detail: "Everyone is paid. This run is released.",
      by: null,
      step: "pay",
      action: pays ? { label: "Open payslips", href: `${base}/payslips` } : null,
    };
  }
  return done("This run is finished", "pay", "Everyone is paid and the payslips are out.");

  function lastChecked(): string {
    return `When last checked${f.checkedAt ? `, on ${f.checkedAt}` : ""}, something it was worked out from had changed`;
  }

  function nobodyConfirms(detail: string, pays: boolean): RunTurn {
    return {
      who: "nobody",
      title: "Nobody is left to confirm a supplementary file",
      detail,
      by: null,
      step: "pay",
      action: pays ? { label: "See who is left", href: at("pay") } : null,
    };
  }

  /** Why nobody can finish it, by the database's own answer; the team's gap is said first. */
  function stuckText(isApproved: boolean): string | null {
    const text = runFinishableText(f.finishable, isApproved);
    if (!text || !f.teamGap) return text;
    return payrollTeamFixFor(f.teamGap, seesTeamGap(viewer?.packs ?? []));
  }

  function whyNotViewer(what: string): string | null {
    if (f.workedOn.has(f.viewerId)) {
      return `You prepared or changed this ${what}, so someone else decides it.`;
    }
    return f.barred.has(f.viewerId)
      ? `You entered or checked something this ${what} was worked out from (tax records, an agreement, pay settings or who is paid), so someone else decides it.`
      : null;
  }

  /** The others who can make the next file and still leave someone to release or confirm it. */
  function safeMakers(): PayrollMember[] {
    const makers = others.filter(canMakeBankFile);
    return makers.filter((m) => !f.barred.has(m.userId));
  }

  function viewerMakesNext(): boolean {
    if (!viewer || !canMakeBankFile(viewer)) return false;
    return !f.barred.has(f.viewerId) || safeMakers().length === 0;
  }

  function waiting(
    who: readonly PayrollMember[],
    order: readonly Pack[],
    title: (who: string) => string,
    detail: string | null,
    step: RunStepId,
    due: string | null,
  ): RunTurn {
    const blocked = f.status === "review" && !reversal ? stuckText(false) : null;
    const phrase = rolePhrase(who, viewer, order);
    if (blocked || phrase === null) {
      return {
        who: "nobody",
        title: STUCK,
        detail: blocked ?? payrollTeamFix("add_person"),
        by: due,
        step,
        action: null,
      };
    }
    return { who: "others", title: title(phrase), detail, by: due, step, action: null };
  }

  function draftTurn(): RunTurn {
    const task = draftTask(f);
    const step = task.step;
    // Whoever is already on it carries on. Someone who could also prepare is told what touching
    // the run would cost, because it may be their approval the run needs.
    const onIt = f.members.filter((m) => canPrepareRun(m) && f.workedOn.has(m.userId));
    const viewerPrepares = viewer !== null && canPrepareRun(viewer);
    if (viewerPrepares && (f.workedOn.has(f.viewerId) || onIt.length === 0)) {
      return {
        who: "you",
        title: `Your turn: ${task.title}`,
        detail: task.detail,
        by,
        step,
        action: { label: task.button, href: at(step, task.query) },
      };
    }
    const who =
      rolePhrase(onIt.length > 0 ? onIt : others.filter(canPrepareRun), viewer, PREPARE_ORDER) ??
      "HR";
    return {
      who: "others",
      title: `Waiting for ${who} to finish checking`,
      detail:
        viewer && decides(viewer) && viewerPrepares && !f.barred.has(f.viewerId)
          ? "If you change this draft yourself, you can't approve it."
          : null,
      by,
      step,
      action: null,
    };
  }

  /** A supplementary file waiting: download it, upload it, then someone else confirms it. */
  function supplementTurn(file: { madeBy: string; downloaded: boolean }): RunTurn {
    if (!file.downloaded) {
      // The people on a waiting file can't be marked paid outside it (MLPM7), so that isn't offered.
      if (!f.members.some((m) => canApproveRun(m) && !f.barred.has(m.userId))) {
        return nobodyConfirms("Add a second person before this one goes to your bank.", false);
      }
      if (pays) {
        return {
          who: "you",
          title: "Your turn: download the supplementary file and upload it to your bank",
          detail: "Then someone who didn't prepare the run or make the file confirms it.",
          by: null,
          step: "pay",
          action: { label: "Open the supplementary file", href: at("pay") },
        };
      }
      return waiting(
        others.filter(canMakeBankFile),
        DECIDE_ORDER,
        (who) => `Waiting for ${who} to upload the supplementary file`,
        null,
        "pay",
        null,
      );
    }
    if (viewer && canApproveRun(viewer) && !f.barred.has(f.viewerId)) {
      return {
        who: "you",
        title: "Your turn: confirm the supplementary file went to the bank",
        detail: "Once it is at your bank, confirm it here.",
        by: null,
        step: "pay",
        action: { label: "Confirm the file", href: at("pay") },
      };
    }
    return waiting(
      others.filter((m) => decides(m) && !f.barred.has(m.userId)),
      DECIDE_ORDER,
      (who) => `Waiting for ${who} to confirm the supplementary file`,
      file.madeBy === f.viewerId
        ? "You made this file, so someone else confirms it. If it is already at your bank, don't make another."
        : viewer && decides(viewer)
          ? whyNotViewer("run")
          : null,
      "pay",
      null,
    );
  }

  function makeFileTurn(): RunTurn {
    // Someone is asked to make the file only if another person is then left to release the run:
    // really able to, so an unconfirmed Finance person doesn't count (see the note at the top).
    if (viewerMakesNext()) {
      return {
        who: "you",
        title: "Your turn: make the bank file",
        detail: "Whoever makes the file can't release the run.",
        by,
        step: "pay",
        action: { label: "Make the bank file", href: at("pay") },
      };
    }
    return waiting(
      safeMakers(),
      DECIDE_ORDER,
      (who) => `Waiting for ${who} to make the bank file`,
      viewer && canMakeBankFile(viewer)
        ? "If you make the file, nobody is left to release the run."
        : null,
      "pay",
      by,
    );
  }
}

const STUCK = "Nobody can finish this run as it is";

interface DraftTask {
  step: RunStepId;
  query?: string;
  title: string;
  detail: string | null;
  button: string;
}

function draftTask(f: RunTurnFacts): DraftTask {
  const why = f.returned ? `It was returned: “${f.returned}”` : null;
  if (!f.calculated || f.needsRecalculation || f.outOfDate) {
    return {
      step: "period",
      title: "recalculate this run",
      detail: why ?? "Something changed since it was last worked out.",
      button: "Recalculate",
    };
  }
  if (f.mustFix > 0) {
    return {
      step: "anomalies",
      query: "&sev=blocking",
      title: `fix ${people(f.mustFix, "problem", "problems")}`,
      detail: why ?? "Each one opens the person and the part to put right. Then recalculate.",
      button: "Fix the problems",
    };
  }
  if (f.toCheck > 0) {
    return {
      step: "anomalies",
      title: `check ${people(f.toCheck, "thing", "things")}`,
      detail: why ?? "Look at each one, then mark it as checked.",
      button: "Check them",
    };
  }
  if (why) {
    return {
      step: "period",
      title: "put this run right",
      detail: `${why}. Make the change, recalculate if pay changed, then submit it again.`,
      button: "See what was said",
    };
  }
  return {
    step: "submit",
    title: "submit it for approval",
    detail: `Nothing is left to fix, as last worked out on ${f.calculatedAt ?? "an earlier day"}. A different person approves it.`,
    button: "Go to submit",
  };
}

/** A tick means the step is finished, never that someone has been to it. */
export type StepState = "done" | "todo" | "not_needed";

export interface RunProgress {
  stages: Record<RunStageId, StepState>;
  steps: Record<RunStepId, StepState>;
}

export function runProgress(
  f: Pick<
    RunTurnFacts,
    | "kind"
    | "status"
    | "discarded"
    | "calculated"
    | "needsRecalculation"
    | "outOfDate"
    | "returned"
    | "mustFix"
    | "toCheck"
    | "openDays"
    | "unpaid"
    | "payslipsToMake"
  >,
): RunProgress {
  const is = (finished: boolean): StepState => (finished ? "done" : "todo");
  const reversal = f.kind === "reversal";
  // A reversal is made whole by the database, so there is nothing to check on it.
  const submitted = reversal || (f.status !== "draft" && !(f.status === "review" && f.outOfDate));
  const approved = f.status === "approved" || f.status === "released" || f.status === "reversed";
  const fresh = f.calculated && !f.needsRecalculation && !f.outOfDate;
  const off = f.discarded || (reversal && f.status === "draft");
  const pays = !off && !reversal && f.status !== "reversed";
  const released = f.status === "released";
  const step = (finished: boolean): StepState => (off ? "not_needed" : is(finished));
  const pay: StepState = pays ? is(released && f.unpaid === 0) : "not_needed";
  return {
    stages: {
      check: step(submitted),
      approve: step(approved),
      pay,
      payslips: pays ? is(released && f.payslipsToMake === 0) : "not_needed",
    },
    steps: {
      period: step(submitted || (fresh && f.returned === null)),
      timesheets: step(submitted || (fresh && f.openDays === 0)),
      // Nothing marks these as looked at, so they are finished only with the whole check.
      earnings: step(submitted),
      anomalies: step(submitted || (fresh && f.mustFix === 0 && f.toCheck === 0)),
      "gross-to-net": step(submitted),
      submit: step(approved),
      pay,
    },
  };
}

/** The step a run's page shows: the one asked for in the link, else the one whose turn it is. */
export function openStep(asked: string | undefined, turn: Pick<RunTurn, "step">): RunStepId {
  return RUN_STEPS.find((s) => s.id === asked)?.id ?? turn.step;
}
