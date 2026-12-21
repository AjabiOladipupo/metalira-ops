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
}

export const EMPTY_GAP: PeopleGap = { count: 0, names: [], more: 0 };

/** How many names a card lists; the rest are "and N more". */
export const GAP_NAMES_SHOWN = 3;

/** A gap from a count and the named people a readiness check returned (names cut to the card's limit). */
export function peopleGap(
  count: number,
  list: { people: readonly { name: string }[] } | undefined,
  showNames: boolean,
): PeopleGap {
  if (count <= 0) return EMPTY_GAP;
  const names = showNames
    ? (list?.people ?? []).slice(0, Math.min(GAP_NAMES_SHOWN, count)).map((p) => p.name)
    : [];
  return { count, names, more: showNames ? Math.max(0, count - names.length) : 0 };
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
 * A second approver exists: at least two different people, one who can prepare a run and one who
 * can approve it (the person who prepared a run never approves it, rule 10). One owner alone is
 * not enough; an owner and HR, or an owner and a confirmed Finance user, is.
 */
export function hasSecondApprover(members: readonly PayrollMember[]): boolean {
  const preparers = members.filter(canPrepareRun);
  const approvers = members.filter(canApproveRun);
  return preparers.some((p) => approvers.some((a) => a.userId !== p.userId));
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
