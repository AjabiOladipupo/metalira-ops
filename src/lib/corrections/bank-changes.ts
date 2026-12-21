import type { CorrectionExplainer } from "./explainer";

/**
 * Slice 11.13: the three lines above "Withdraw request" (the person who raised a bank-detail
 * change takes it back before anyone decides) and "Stop" (an approver cancels an approved change
 * during its hold). Pure; it changes no rule: the two-person rule (CLAUDE.md rule 10) and the
 * holds are the database's, and a changed account is never used until its hold ends.
 *
 * Accounts are passed already masked ("GTBank ••••4410"); no full number ever comes here.
 */

interface Common {
  /** The account the request would move to, masked. */
  newAccount: string;
  /** The account in use now, masked, or null when none is on file. */
  currentAccount: string | null;
}

export interface WorkerBankChangeFacts extends Common {
  workerName: string;
  /** Who approved it (for a stop), and when it takes effect, as the page prints them. */
  approvedBy?: string | null;
  takesEffectOn?: string | null;
}

const NONE_ON_FILE = "no account on file";

/** The requester withdraws a worker's pending change. */
export function withdrawWorkerBankChangeExplainer(f: WorkerBankChangeFacts): CorrectionExplainer {
  const keeps = f.currentAccount
    ? `${f.workerName}'s payouts keep using ${f.currentAccount}`
    : `${f.workerName} still has ${NONE_ON_FILE}`;
  return {
    happened: `Your request to move ${f.workerName}'s pay to ${f.newAccount} is waiting for someone else to approve it. Nothing has changed yet.`,
    changes: [
      `Withdrawing it closes the request. ${keeps}, as now. Nothing is paid to ${f.newAccount}.`,
      "The request stays in the history as Withdrawn. To change the account later, raise a new request, which needs a second approver again.",
    ],
    next: "Choose Withdraw request.",
  };
}

/** An approver stops a worker's approved change while it is on hold. */
export function stopWorkerBankChangeExplainer(f: WorkerBankChangeFacts): CorrectionExplainer {
  const keeps = f.currentAccount
    ? `payouts keep using ${f.currentAccount}`
    : `${f.workerName} still has ${NONE_ON_FILE}`;
  return {
    happened: `${f.approvedBy ?? "A second person"} approved moving ${f.workerName}'s pay to ${f.newAccount}. It is on hold${f.takesEffectOn ? ` until ${f.takesEffectOn}` : ""}; until then payouts use ${f.currentAccount ?? NONE_ON_FILE}.`,
    changes: [
      `Stopping it cancels the change: ${keeps}, and ${f.newAccount} is never used.`,
      "The request stays in the history as Stopped, with your note. A new request needs a second approver again.",
    ],
    next: "Add a note if you like, then choose Stop. Stop it only if nobody asked for the change.",
  };
}

export type CompanyBankChangeFacts = Common & {
  approvedBy?: string | null;
  takesEffectOn?: string | null;
};

/** The requester withdraws the company's pending bank-account change. */
export function withdrawCompanyBankChangeExplainer(f: CompanyBankChangeFacts): CorrectionExplainer {
  return {
    happened: `Your request to change where clients pay to ${f.newAccount} is waiting for approval. Nothing has changed yet.`,
    changes: [
      f.currentAccount
        ? `Withdrawing it closes the request. Invoices keep asking clients to pay into ${f.currentAccount}, as now.`
        : "Withdrawing it closes the request. There is still no account for invoices to show.",
      "The request stays in the history as Withdrawn. A new request needs approval again.",
    ],
    next: "Choose Withdraw request.",
  };
}

/** An approver stops the company's approved bank-account change during its hold. */
export function stopCompanyBankChangeExplainer(f: CompanyBankChangeFacts): CorrectionExplainer {
  return {
    happened: `${f.approvedBy ?? "An approver"} approved changing where clients pay to ${f.newAccount}. It is on hold${f.takesEffectOn ? ` until ${f.takesEffectOn}` : ""}; until then invoices show ${f.currentAccount ?? "no account"}.`,
    changes: [
      f.currentAccount
        ? `Stopping it cancels the change: invoices keep asking clients to pay into ${f.currentAccount}, and ${f.newAccount} is never shown.`
        : `Stopping it cancels the change: ${f.newAccount} is never shown on an invoice.`,
      "The request stays in the history as Stopped, with your note. A new request needs approval again.",
    ],
    next: "Add a note if you like, then choose Stop. Stop it only if nobody at your company asked for the change.",
  };
}
