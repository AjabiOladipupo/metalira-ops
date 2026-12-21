import { formatNaira, type Kobo } from "@/lib/money";

import { refusalNote, type CorrectionExplainer } from "./explainer";

/**
 * Slice 11.13: the three lines for the payroll screens where a run is reversed, declined,
 * returned or corrected. Pure. Every amount is one the run page already shows (the run's own
 * totals, or `negatedTotals` of them for a reversal); nothing is worked out here but the sign
 * text.
 */

const naira = (k: Kobo) => formatNaira(k);
/** A negative amount for a positive one; zero stays "₦0.00", never "-₦0.00". */
const negNaira = (k: Kobo) => (k === 0n ? naira(0n) : `-${naira(k)}`);
const people = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface ReverseRunFacts {
  /** "October 2026" (runMonth of the period end). */
  month: string;
  /** "20 Sep to 19 Oct 2026" (the period, as the page prints it). */
  period: string;
  /** The approved run's net pay (positive). */
  netKobo: Kobo;
  workerCount: number;
  /** The bank file a reversal would void was downloaded. */
  fileDownloaded: boolean;
}

/** "Reverse this run" on an approved run that isn't released. */
export function reverseRunExplainer(f: ReverseRunFacts): CorrectionExplainer {
  const slips = people(f.workerCount, "payslip", "payslips");
  // The person who asks can't also approve (rule 10, MLRV4); said on the ask screen in these words.
  const notes = ["Whoever asks can't also approve it."];
  if (f.fileDownloaded) notes.push(refusalNote("MLRV5"));
  return {
    happened: `The ${f.month} payroll is approved but not released: ${naira(f.netKobo)} net to ${people(f.workerCount, "worker", "workers")}.`,
    changes: [
      `Asking for a reversal pays and moves nothing yet. It adds a reversal run that copies ${slips} as negatives (net ${negNaira(f.netKobo)}), and a second person in Finance must approve it.`,
      `Once approved, ${f.month} is marked Reversed and its payslips stay on record. Its bank file and statutory remittances are voided, its adjustments carry into the next run, and ${f.period} opens again for a new run.`,
    ],
    next: "Write the reason, choose Preview the reversal, then Ask for the reversal.",
    notes,
  };
}

export interface ApproveReversalFacts {
  month: string;
  /** Who asked for the reversal. */
  requester: string;
  /** Their reason, when the request has one. */
  reason: string | null;
  /** The reversal run's net as stored (positive); the run page prints it negated. */
  netKobo: Kobo;
  workerCount: number;
  fileDownloaded: boolean;
  /** The reversal holds the viewer's own pay (MC.1). */
  ownPay: boolean;
  /**
   * The viewer asked for, or otherwise touched, the reversal run (the page's own check of
   * `private.payroll_run_touchers`): the database refuses their approval (MLRV4, rule 10).
   */
  viewerTouched: boolean;
}

/** The second person's screen: approve the reversal, or decline it. */
export function approveReversalExplainer(f: ApproveReversalFacts): CorrectionExplainer {
  const notes: string[] = [];
  if (f.viewerTouched) notes.push(refusalNote("MLRV4"));
  if (f.fileDownloaded) notes.push(refusalNote("MLRV5"));
  if (f.ownPay) notes.push(refusalNote("MLPOA"));
  return {
    happened: `${f.requester} asked to reverse the ${f.month} payroll${f.reason ? `: "${f.reason}"` : ""}. The reversal is waiting for a decision: net ${negNaira(f.netKobo)} across ${people(f.workerCount, "payslip", "payslips")}.`,
    changes: [
      `Approving takes ${naira(f.netKobo)} off ${f.month} in one step. Its payslips stay on record, its bank file and statutory remittances are voided, its timesheet days and leave become payable again, and its adjustments carry into the next run. A remittance already paid stays on record for a refund or an offset.`,
      "Declining changes nothing: the run stays approved and nothing is voided.",
    ],
    next: f.viewerTouched
      ? "A different person approves this. An owner, a super admin or someone in Finance other than you."
      : "Choose Check and approve, then Confirm and reverse the run. To decline, open Decline instead and give a reason.",
    notes,
  };
}

export interface ReturnRunFacts {
  month: string;
  /** The run's net pay (positive). */
  netKobo: Kobo;
  workerCount: number;
  /** Who prepared it: the person who is told by email. */
  preparer: string;
  /** When it was submitted, as the page prints it, or null. */
  submittedOn: string | null;
}

/** "Return to HR" on a run waiting for approval. */
export function returnRunExplainer(f: ReturnRunFacts): CorrectionExplainer {
  return {
    happened: `The ${f.month} payroll is waiting for approval: ${naira(f.netKobo)} net to ${people(f.workerCount, "worker", "workers")}, prepared by ${f.preparer}${f.submittedOn ? `, submitted ${f.submittedOn}` : ""}.`,
    changes: [
      `Returning sends the run back to HR as a draft with your reason, and ${f.preparer} is told by email.`,
      "Nothing is posted or paid. HR changes what is wrong and submits it again, and a different person approves it then.",
    ],
    next: "Write the reason, choose Return to HR, then Confirm and return.",
  };
}

export interface CorrectPayslipFacts {
  /** How many released payslips of earlier periods the draft may correct. */
  count: number;
  /** The newest of them, for the example in the first line. */
  newest: { workerName: string; month: string; netKobo: Kobo } | null;
}

/** "Correct a released payslip" in a draft run. */
export function correctPayslipExplainer(f: CorrectPayslipFacts): CorrectionExplainer {
  const newest = f.newest
    ? ` For example, you can correct ${f.newest.workerName}'s ${f.newest.month} payslip (net ${naira(f.newest.netKobo)}).`
    : "";
  return {
    happened: `${people(f.count, "released payslip", "released payslips")} from earlier periods can be corrected in this draft.${newest}`,
    changes: [
      "A correction adds the difference you enter (an earning or a deduction) to this draft run, naming the payslip it corrects. The worker's next payslip pays or takes back that difference.",
      "The released payslip stays exactly as it was: the money has gone, and it never changes.",
    ],
    next: "Choose the payslip, the kind, the item, the amount and the reason, then Preview.",
  };
}
