import { VERIFICATION_STATUS_LABEL, type VerificationStatus } from "@/lib/bank-verification";
import type { InvoiceReadiness } from "@/lib/billing/invoice-readiness";
import { payCycleText } from "@/lib/home/today";

/**
 * The readiness facts behind Home's "Get ready to bill" and "Get ready for payroll" cards (slice
 * 11.7, docs/PHASE_11.md "11.7"): what an invoice and a first payroll run need, as pure functions
 * over facts a server loader has read under the person's own RLS (src/server/setup/readiness.ts).
 * No I/O, no pay figure, no bank or personal number: counts, names the caller chose to pass, and
 * words. Lira's `billing.readiness` wording for the VAT status lives here so the card and Lira say
 * the same thing, and slice 11.9's `setup.progress` reuses these functions.
 */

// ---------------------------------------------------------------------------
// VAT status (the same rule and words as Lira's `billing.readiness`)
// ---------------------------------------------------------------------------

export interface VatFacts {
  registered: boolean;
  registeredFrom: string | null;
  /** A VAT rate is in force today. */
  rateInForce: boolean;
  /** The latest small-business declaration meets every condition; null: none recorded. */
  smallBusinessConfirmed: boolean | null;
}

/**
 * Registered or not are both a status; the gap is registered with no VAT rate in force. "Not VAT
 * registered" counts as ready (owner, 3 Dec 2026, AC.2): the small-business line follows the
 * declaration.
 */
export function vatStatusReady(v: VatFacts): boolean {
  return !v.registered || v.rateInForce;
}

export function vatStatusDetail(v: VatFacts): string {
  if (v.registered) {
    return v.rateInForce
      ? `VAT registered${v.registeredFrom ? ` from ${v.registeredFrom}` : ""}; a VAT rate is in force.`
      : "VAT registered, but no VAT rate is in force today.";
  }
  // AC.2: still ready (owner, 3 Dec 2026); the footer follows the declaration.
  if (v.smallBusinessConfirmed === true) {
    return 'Not VAT registered: invoices carry no VAT and print "VAT Exempt – Small Business (NTA 2025)".';
  }
  if (v.smallBusinessConfirmed === false) {
    return "Not VAT registered, but the small-business declaration doesn't meet every condition: the company appears to need VAT registration. Speak to the accountant.";
  }
  return "Not VAT registered: invoices carry no VAT. Confirm the small-business conditions in Settings, or register for VAT.";
}

// ---------------------------------------------------------------------------
// The bank account clients pay into
// ---------------------------------------------------------------------------

export interface BankFacts {
  /** A company bank account is in force. Never its number or bank. */
  inForce: boolean;
  /** The account's latest verification (slice 9.5), or "none": "Needs verification". */
  verification: VerificationStatus | "none";
}

export function bankVerified(b: BankFacts): boolean {
  return b.inForce && b.verification === "verified";
}

/** The words Settings shows for the account's verification ("Needs verification", ...). */
export function bankVerificationLabel(status: VerificationStatus | "none"): string {
  return VERIFICATION_STATUS_LABEL[status];
}

// ---------------------------------------------------------------------------
// What blocks the next invoice (src/lib/billing/invoice-readiness.ts)
// ---------------------------------------------------------------------------

/** Counts of clients by what stops their next invoice draft. No amounts, no names. */
export interface InvoiceBlockers {
  /** Invoices the Unbilled screen can draft now. */
  invoicesReady: number;
  clientsBlocked: number;
  noBillingContact: number;
  noRate: number;
  outsideContractDates: number;
  toCorrect: number;
  daysNotApproved: number;
}

export function summariseBlockers(readiness: InvoiceReadiness): InvoiceBlockers {
  const rows = readiness.clients;
  return {
    invoicesReady: rows.reduce((n, c) => n + c.invoicesReady, 0),
    clientsBlocked: readiness.clientsBlocked,
    noBillingContact: rows.filter((c) => c.noBillingContact === true).length,
    noRate: rows.filter((c) => c.unitsWithoutRate > 0 || c.periodsWithoutRate > 0).length,
    outsideContractDates: rows.filter((c) => c.unitsOutsideContractDates > 0).length,
    toCorrect: rows.filter((c) => c.unitsToCorrect > 0).length,
    daysNotApproved: rows.filter((c) => c.timesheetDaysNotApproved > 0).length,
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One plain sentence for the "Draft your first invoice" step, from what blocks it. */
export function blockersText(b: InvoiceBlockers | null): string {
  const base = "Pick work that is ready to bill, check the draft, then post it.";
  if (!b) return base;
  const stops: string[] = [];
  if (b.noBillingContact > 0) {
    stops.push(`no billing contact for ${plural(b.noBillingContact, "client", "clients")}`);
  }
  if (b.noRate > 0) stops.push(`no rate for ${plural(b.noRate, "client", "clients")}`);
  if (b.outsideContractDates > 0) {
    stops.push(
      `work outside the contract dates for ${plural(b.outsideContractDates, "client", "clients")}`,
    );
  }
  if (b.toCorrect > 0) {
    stops.push(`timesheets to correct for ${plural(b.toCorrect, "client", "clients")}`);
  }
  if (b.daysNotApproved > 0) {
    stops.push(
      `timesheet days waiting for approval for ${plural(b.daysNotApproved, "client", "clients")}`,
    );
  }
  const ready =
    b.invoicesReady > 0
      ? `${plural(b.invoicesReady, "invoice is", "invoices are")} ready to draft. `
      : "";
  if (stops.length === 0) return ready ? `${ready}Check each draft, then post it.` : base;
  return `${ready}Held back: ${stops.join(", ")}.`;
}

// ---------------------------------------------------------------------------
// Payroll
// ---------------------------------------------------------------------------

/** A gap among the coming run's people: how many, and (when the person may see them) who. */
export interface PeopleGap {
  count: number;
  /** Names, only for a role that may see them on screen; empty otherwise. At most a few. */
  names: string[];
  /** People beyond `names` and the count. */
  more: number;
  /**
   * The same people as `names`, in the same order, by worker id, so the card can open each one's
   * page. For Home's links only: never passed to Lira (`setup.progress` doesn't read it).
   */
  ids?: string[];
}

export const EMPTY_GAP: PeopleGap = { count: 0, names: [], more: 0 };

/** How many names a card lists; the rest are "and N more". */
export const GAP_NAMES_SHOWN = 3;

/** A gap from a count and the named people a readiness check returned (names cut to the card's limit). */
export function peopleGap(
  count: number,
  /** `id` opens the person's page (Home's links); left out where nothing links. */
  list: { people: readonly { name: string; id?: string }[] } | undefined,
  showNames: boolean,
): PeopleGap {
  if (count <= 0) return EMPTY_GAP;
  const people = showNames ? (list?.people ?? []).slice(0, Math.min(GAP_NAMES_SHOWN, count)) : [];
  const names = people.map((p) => p.name);
  const ids = people.flatMap((p) => (p.id ? [p.id] : []));
  return {
    count,
    names,
    more: showNames ? Math.max(0, count - names.length) : 0,
    ...(ids.length > 0 && ids.length === names.length ? { ids } : {}),
  };
}

/** "Ada Obi, Bola Musa, Chi Eze and 2 more"; empty when there are no names to show. */
export function gapNamesText(gap: PeopleGap): string {
  if (gap.names.length === 0) return "";
  const head = gap.names.join(", ");
  return gap.more > 0 ? `${head} and ${gap.more} more` : head;
}

export interface PayrollPeopleFacts {
  /** People in the coming run. */
  workers: number;
  missingPayRate: PeopleGap;
  missingBankDetails: PeopleGap;
  missingRsaPin: PeopleGap;
  /**
   * Of the people with no bank details, those whose details are entered and on their way. Left out
   * when it wasn't read.
   */
  bankChanges?: { waiting: number; onHold: number };
}

/** A member of the company, as far as payroll approval goes. */
export interface PayrollMember {
  userId: string;
  packs: readonly string[];
  /** `payroll_approver_confirmed_at` is set (an owner confirmed HR or Finance a super admin gave). */
  confirmed: boolean;
  /** Their role shows Payroll (a custom role may hide it). */
  payrollShown: boolean;
}

const PREPARER_PACKS = ["owner", "super_admin", "hr"] as const;

/** Who may prepare a run (owner, super admin, HR) and may approve one (owner, super admin, Finance). */
export function canPrepareRun(m: PayrollMember): boolean {
  return m.payrollShown && PREPARER_PACKS.some((p) => m.packs.includes(p));
}

/**
 * Owners and super admins never wait; Finance counts once confirmed (MLCR6, the same standing as
 * `approvalStanding` on Home).
 */
export function canApproveRun(m: PayrollMember): boolean {
  if (!m.payrollShown) return false;
  if (m.packs.includes("owner") || m.packs.includes("super_admin")) return true;
  return m.packs.includes("finance") && m.confirmed;
}

/**
 * Who may make and download the bank file (`private.require_payout_maker`): owner, super admin or
 * Finance with Payroll shown. Confirmation is not asked for here, only to approve and release.
 */
export function canMakeBankFile(m: PayrollMember): boolean {
  return (
    m.payrollShown && ["owner", "super_admin", "finance"].some((pack) => m.packs.includes(pack))
  );
}

/** What stops a team finishing a run, in the order it is easiest to put right. */
export type PayrollTeamGap =
  /** Finance is there, but an owner hasn't confirmed the access a super admin gave (MLCR6). */
  | "confirm_finance"
  /** The person is there, but their custom role hides Payroll. */
  | "show_payroll"
  /** Finance is there, but both of those are missing. */
  | "confirm_and_show"
  /** Not enough people. */
  | "add_person";

export interface PayrollTeam {
  /** One run can go all the way: prepared, approved, its bank file made, and released. */
  ready: boolean;
  gap: PayrollTeamGap | null;
  /**
   * The only way through is for whoever prepares the run to make the bank file too, so the other
   * person is free to release it (an owner and Finance, or two owners).
   */
  preparerMakesFile: boolean;
  /**
   * Everyone who could release a run could also record workers' tax records, and whoever did so
   * for someone in the run, this year or since an approved run last used the rent, can neither
   * approve nor release it (review M1). True only while the team is ready: a Finance person who doesn't prepare payroll avoids it.
   */
  approverKeepsOffTax: boolean;
}

/**
 * The people a run needs, by the release rules in the database (`payroll_run_touchers`, MLBF8;
 * the bank file's maker, MLBFA; MLCR6 and hidden Payroll): one person prepares; someone else, who
 * has touched nothing on the run, approves and releases; and the bank file is made by anyone who
 * may make it except the person releasing. The approver isn't a toucher, so one person may both
 * approve and release. The same shape as `private.runs_without_approver`, for a run not started: who
 * has changed a run's workers' tax records is known only once the run is saved, so a saved run asks
 * the database (`payroll_run_finishable`) and `approverKeepsOffTax` warns before.
 */
function finishers(members: readonly PayrollMember[]): { ready: boolean; separate: boolean } {
  let ready = false;
  for (const preparer of members.filter(canPrepareRun)) {
    for (const releaser of members.filter(canApproveRun)) {
      if (releaser.userId === preparer.userId) continue;
      for (const maker of members.filter(canMakeBankFile)) {
        if (maker.userId === releaser.userId) continue;
        ready = true;
        if (maker.userId !== preparer.userId) return { ready, separate: true };
      }
    }
  }
  return { ready, separate: false };
}

/** Whether this company's people can take a payroll run all the way to release, and if not, why. */
export function payrollTeam(members: readonly PayrollMember[]): PayrollTeam {
  const now = finishers(members);
  if (now.ready) {
    return {
      ready: true,
      gap: null,
      preparerMakesFile: !now.separate,
      approverKeepsOffTax: members.filter(canApproveRun).every(canPrepareRun),
    };
  }
  const passesIf = (change: Partial<PayrollMember>) =>
    finishers(members.map((m) => ({ ...m, ...change }))).ready;
  const gap: PayrollTeamGap = passesIf({ confirmed: true })
    ? "confirm_finance"
    : passesIf({ payrollShown: true })
      ? "show_payroll"
      : passesIf({ confirmed: true, payrollShown: true })
        ? "confirm_and_show"
        : "add_person";
  return { ready: false, gap, preparerMakesFile: false, approverKeepsOffTax: false };
}

/** What to do about a team that can't finish a run: one sentence, no names. */
export function payrollTeamFix(gap: PayrollTeamGap): string {
  switch (gap) {
    case "confirm_finance":
      return "An owner needs to confirm the Finance person in Settings > Team, or add a second owner.";
    case "show_payroll":
      return "Show Payroll on the Finance person's role in Settings > Team, or add a second owner.";
    case "confirm_and_show":
      return "Show Payroll on the Finance person's role and have an owner confirm them, both in Settings > Team, or add a second owner.";
    case "add_person":
      return "Add a Finance person or a second owner.";
  }
}

/** Whether someone is told exactly what the team lacks: those who can put a confirmation right. */
export function seesTeamGap(packs: readonly string[]): boolean {
  return packs.includes("owner") || packs.includes("super_admin");
}

/**
 * `payrollTeamFix` for the person reading it. A missing confirmation or a role hiding Payroll is
 * named only to owners and super admins; everyone else learns only that the team can't finish.
 */
export function payrollTeamFixFor(gap: PayrollTeamGap, seesGap: boolean): string {
  return seesGap || gap === "add_person"
    ? payrollTeamFix(gap)
    : "Your team can't take a run to release yet.";
}

/** Why it takes a second person, in the words every screen uses. */
export const PAYROLL_TEAM_RULE =
  "Whoever prepares a run, or makes its bank file, can't release it.";

/** For a team where everyone who approves could also record tax records (`approverKeepsOffTax`). */
export const APPROVER_TAX_NOTE =
  "The person who approves must not enter or check workers' rent, reliefs, opening balances or NHF numbers. A Finance person who only approves avoids this.";

/** `payroll_run_finishable`: whether the people left can still approve and release a saved run. */
export type RunFinishable = "yes" | "no_approver" | "no_releaser";

/** What to do about a saved run nobody can finish, or null. Names nobody. */
export function runFinishableText(answer: RunFinishable | null, approved: boolean): string | null {
  if (answer === "no_approver") {
    return `Everyone who could ${approved ? "release" : "approve"} this run has changed it or its workers' tax records. Add a Finance person.`;
  }
  if (answer === "no_releaser") {
    return "The only person who could release this run made its bank file. Someone else can make the file again, or add a Finance person.";
  }
  return null;
}

/** How this team gets a run out, once it can: who has to do what. */
export function payrollTeamHow(team: PayrollTeam): string {
  return team.preparerMakesFile
    ? "One person prepares the run and makes the bank file. The other approves and releases it."
    : "Someone other than the person who prepares the run, or makes its bank file, approves and releases it.";
}

/** "Pay cycle 20th to 19th, paid on the 25th", for the pay day step. */
export function payDayText(startDay: number, payDay: number): string {
  const text = payCycleText(startDay, payDay);
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetweenDates(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The next pay day counts as "near" within this many days (Claude default, 22 Dec 2026). */
export const PAYROLL_NEAR_DAYS = 30;
