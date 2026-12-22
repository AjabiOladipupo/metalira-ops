import type { AppMode } from "@/lib/app-mode";
import type { Modules } from "@/lib/modules";
import { PAY_EDITORS } from "@/lib/pay-access";
import type { ManagerRole } from "@/lib/roles";

import { invoicesFromMetalira, type SetupAnswers } from "./answers";
import type { StarterGuide } from "./starter-kits";
import {
  bankVerificationLabel,
  bankVerified,
  blockersText,
  daysBetweenDates,
  gapNamesText,
  PAYROLL_NEAR_DAYS,
  payDayText,
  vatStatusDetail,
  vatStatusReady,
  type BankFacts,
  type InvoiceBlockers,
  type PayrollPeopleFacts,
  type VatFacts,
} from "./readiness";

/**
 * Home's two later checklists (slice 11.7, docs/PHASE_11.md "11.7"): "Get ready to bill" and "Get
 * ready for payroll". They appear when a company first needs them, under the setup checklist, and
 * go when they are done or when the person hides them. Pure assembly, no I/O: every tick comes from
 * facts a server loader read under the person's own RLS (src/server/setup/later-checklists.ts),
 * never from a click, and an item the person's role can't open is left out so nothing nobody could
 * tick holds the card open.
 *
 * Two steps are facts with a default value, not choices a person makes (the invoice numbers start
 * at 1 and the pay cycle has a pay day from the day the company was made): they show their value
 * and a link to change it, and are ticked, like "Company details" on the setup checklist.
 */

export type LaterChecklistKey = "bill" | "payroll";

/** Who sees "Get ready to bill": the people who set up billing. */
export const BILL_CHECKLIST_ROLES = [
  "owner",
  "super_admin",
  "admin",
  "finance",
] as const satisfies readonly ManagerRole[];

/** Who sees "Get ready for payroll": the people who prepare a run (owner, super admin, HR). */
export const PAYROLL_CHECKLIST_ROLES = PAY_EDITORS;

/** One step on a Home checklist card; the setup checklist's items fit it too. */
export interface CardItem {
  key: string;
  title: string;
  /** One plain sentence under the title, shown until the step is done. */
  detail: string;
  /** A line shown even when done: a verification state, a value, the people behind a gap. */
  note?: string;
  /** The real form or screen the item opens; absent for a step the person can only ask someone else to do. */
  href?: string;
  done: boolean;
  /**
   * Shown with its note but not counted: it never holds the card open and is left out of "N of M
   * done" (a step that doesn't stop a run, such as an RSA PIN).
   */
  advisory?: boolean;
  /** A second way in, shown as a small link. */
  alt?: { label: string; href: string };
}

export interface CardChecklist {
  items: CardItem[];
  done: number;
  total: number;
  /** The first item not done yet. */
  next: CardItem;
  /**
   * The industry's example setup guide (slice 11.6): only the first-day setup card has one; the
   * later cards leave it out. The shared card component reads it from either kind of checklist.
   */
  guide?: StarterGuide | null;
  /** What a first-day answer left off, and its switch (slice 12.1): only the setup card has one. */
  wayBack?: { text: string; label: string; href: string } | null;
}

/**
 * The card's counts and next step come from the steps that count: an advisory step is shown (with
 * its note) but a card whose every counting step is done goes, even while an advisory one is open.
 */
export function assembleChecklist(items: CardItem[]): CardChecklist | null {
  const counted = items.filter((i) => !i.advisory);
  const next = counted.find((i) => !i.done);
  if (!next) return null;
  return { items, done: counted.filter((i) => i.done).length, total: counted.length, next };
}

// ---------------------------------------------------------------------------
// Get ready to bill
// ---------------------------------------------------------------------------

export type BillItemKey = "vat" | "numbering" | "bank" | "verify" | "draft" | "post";

export interface BillFacts {
  /** The company has a client. */
  clients: boolean;
  /** An invoice exists, draft or posted. */
  invoiceDrafted: boolean;
  /** An invoice has been posted. */
  invoicePosted: boolean;
  /** Null: the person can't read the billing settings. */
  vat: VatFacts | null;
  /** "INV-0001": what the next invoice is called; null when not read. */
  nextInvoiceNumber: string | null;
  /** Null: the person can't read the company bank account. */
  bank: BankFacts | null;
  /** What stops the next draft; null when not read. */
  blockers: InvoiceBlockers | null;
}

export interface BillInput {
  /** Null for a company that never answered the first-day questions (it keeps its setup). */
  answers: Pick<SetupAnswers, "sendsInvoices" | "hasClients"> | null;
  facts: BillFacts;
  appMode: AppMode;
  /** Whether this person may open a screen (the pages' own check, `canAccessHref`). */
  canOpen: (href: string) => boolean;
}

/**
 * Whether the bill checklist is for this company now: it sends invoices from Metalira, has a client
 * and hasn't posted an invoice yet. The loader asks this first so a company that doesn't need the
 * card never pays for its larger reads.
 */
export function billChecklistApplies(
  answers: BillInput["answers"],
  facts: Pick<BillFacts, "clients" | "invoicePosted">,
): boolean {
  // Only asked while Clients and billing is on (the loader checks the areas first).
  return (
    answers !== null && invoicesFromMetalira(answers, true) && facts.clients && !facts.invoicePosted
  );
}

/**
 * "Get ready to bill": VAT status, invoice numbering, the bank account clients pay into and its
 * verification (slice 9.5), then the first invoice. In Simple mode the invoice steps open Invoices
 * (Ready to bill is a tab there, slice 11.8); in Full they open Ready to bill.
 */
export function buildBillChecklist(input: BillInput): CardChecklist | null {
  const items = billChecklistItems(input);
  return items ? assembleChecklist(items) : null;
}

/**
 * The bill checklist's steps with their ticks, or null when the checklist doesn't apply to this
 * company. Unlike {@link buildBillChecklist} it keeps a list whose every step is done (slice 11.9:
 * Lira says "that part is done" rather than nothing).
 */
export function billChecklistItems(input: BillInput): CardItem[] | null {
  const { facts, canOpen } = input;
  if (!billChecklistApplies(input.answers, facts)) return null;

  const items: CardItem[] = [];
  const add = (item: CardItem) => {
    if (item.href !== undefined && canOpen(item.href)) items.push(item);
  };

  if (facts.vat) {
    add({
      key: "vat",
      title: "Set your VAT status",
      detail: vatStatusDetail(facts.vat),
      href: "/app/settings/billing",
      done: vatStatusReady(facts.vat),
    });
  }
  if (facts.nextInvoiceNumber !== null) {
    add({
      key: "numbering",
      title: "Check your invoice numbers",
      detail: "Choose where invoice numbers start, until the first invoice is posted.",
      note: `Your next invoice is ${facts.nextInvoiceNumber}.`,
      href: canOpen("/app/settings/company") ? "/app/settings/company" : "/app/settings/billing",
      // A value from the first day, never a click: ticked, with a way to change it.
      done: true,
    });
  }
  if (facts.bank) {
    add({
      key: "bank",
      title: "Add the bank account clients pay into",
      detail: "Invoices show this account. Clients pay into it by transfer.",
      href: "/app/settings/bank-account",
      done: facts.bank.inForce,
    });
    if (facts.bank.inForce) {
      add({
        key: "verify",
        title: "Verify the bank account",
        detail: "Until it is verified, your invoices say Metalira doesn't check bank details.",
        note: bankVerificationLabel(facts.bank.verification),
        href: "/app/settings/bank-account/verification",
        done: bankVerified(facts.bank),
      });
    }
  }
  const invoicesHref = input.appMode === "simple" ? "/app/invoices" : "/app/unbilled";
  add({
    key: "draft",
    title: "Draft your first invoice",
    detail: blockersText(facts.blockers),
    href: invoicesHref,
    done: facts.invoiceDrafted,
  });
  add({
    key: "post",
    title: "Post your first invoice",
    detail: "Posting gives the invoice its number and locks it. Credit it if something is wrong.",
    href: "/app/invoices",
    done: facts.invoicePosted,
  });
  return items;
}

// ---------------------------------------------------------------------------
// Get ready for payroll
// ---------------------------------------------------------------------------

export type PayrollItemKey =
  "pay_day" | "pay_rates" | "bank_details" | "rsa_pins" | "approver" | "run";

export interface PayrollFacts {
  /** The company has people. */
  workers: boolean;
  /** Some person has a pay rate. */
  anyPayRate: boolean;
  /** A regular run has been released (or released and reversed). */
  runReleased: boolean;
  /** A regular run has been prepared (any period, not discarded). */
  runPrepared: boolean;
  today: string;
  /** The next pay day (YYYY-MM-DD). */
  nextPayDate: string;
  payCycleStartDay: number;
  payDay: number;
  /** The coming run's people and what each is missing. */
  people: PayrollPeopleFacts;
  /** Someone other than the preparer can approve a run. */
  secondApprover: boolean;
}

export interface PayrollInput {
  answers: SetupAnswers | null;
  modules: Pick<Modules, "payroll">;
  facts: PayrollFacts;
  canOpen: (href: string) => boolean;
}

export interface PayrollPrecheck {
  workers: boolean;
  anyPayRate: boolean;
  runReleased: boolean;
  today: string;
  nextPayDate: string;
}

/**
 * Whether the payroll checklist is for this company now: Payroll is on, there are people, no
 * regular run has been released, and either someone has pay set or the next pay day is within
 * about 30 days (Claude default: it needs people either way, so a company that turned Payroll on
 * with nobody added yet isn't asked for pay rates). A company that never answered the first-day
 * questions keeps its setup.
 */
export function payrollChecklistApplies(
  answers: PayrollInput["answers"],
  modules: Pick<Modules, "payroll">,
  facts: PayrollPrecheck,
): boolean {
  if (answers === null || !modules.payroll || !facts.workers || facts.runReleased) return false;
  return facts.anyPayRate || daysBetweenDates(facts.today, facts.nextPayDate) <= PAYROLL_NEAR_DAYS;
}

/**
 * "Get ready for payroll": the pay day, a pay rate, bank details and an RSA PIN for everyone (by
 * name for the roles that may see them, never an amount or a number), a second person to approve,
 * then the first run. Ticks come from counts and rows read as the person.
 */
export function buildPayrollChecklist(input: PayrollInput): CardChecklist | null {
  const items = payrollChecklistItems(input);
  return items ? assembleChecklist(items) : null;
}

/** The payroll checklist's steps with their ticks, or null when it doesn't apply (slice 11.9). */
export function payrollChecklistItems(input: PayrollInput): CardItem[] | null {
  const { facts, canOpen } = input;
  if (!payrollChecklistApplies(input.answers, input.modules, facts)) return null;

  const items: CardItem[] = [];
  const add = (item: CardItem) => {
    if (item.href !== undefined && canOpen(item.href)) items.push(item);
  };
  const gapItem = (
    key: PayrollItemKey,
    title: string,
    what: string,
    detail: string,
    gap: PayrollPeopleFacts["missingPayRate"],
    advisory = false,
  ) => {
    const names = gapNamesText(gap);
    add({
      key,
      title,
      detail:
        gap.count > 0
          ? `${gap.count} ${gap.count === 1 ? "person has" : "people have"} ${what}. ${detail}`
          : detail,
      ...(gap.count > 0 && names ? { note: names } : {}),
      href: "/app/people",
      done: gap.count === 0,
      ...(advisory ? { advisory: true } : {}),
    });
  };

  add({
    key: "pay_day",
    title: "Check your pay day",
    detail: "Set the pay cycle and pay day in company settings.",
    note: payDayText(facts.payCycleStartDay, facts.payDay),
    href: "/app/settings/company",
    // A value from the day the company was made, never a click: ticked, with a way to change it.
    done: true,
  });
  gapItem(
    "pay_rates",
    "Set a pay rate for everyone",
    "no pay rate yet",
    "Each person needs one before a run can pay them.",
    facts.people.missingPayRate,
  );
  gapItem(
    "bank_details",
    "Add bank details for everyone",
    "no bank details yet",
    "Payroll pays by bank file, so each person needs an account.",
    facts.people.missingBankDetails,
  );
  gapItem(
    "rsa_pins",
    "Add an RSA PIN for everyone",
    "no RSA PIN yet",
    "Needed before payslips can be sent to the bank file; a worker without a PIN may stay open.",
    facts.people.missingRsaPin,
    // A missing RSA PIN doesn't stop a run (the readiness check says so): shown, never required.
    true,
  );
  if (canOpen("/app/settings/team")) {
    add({
      key: "approver",
      title: "Add a second person to approve payroll",
      detail:
        "The person who prepares a run can't approve it. Add an owner, a super admin or Finance.",
      href: "/app/settings/team",
      done: facts.secondApprover,
    });
  } else if (canOpen("/app/payroll")) {
    // HR can't open Team: show the step as a request with no link, ticked from the same fact (no
    // names), so the card can't finish while nobody else could approve a run.
    items.push({
      key: "approver",
      title: "Ask an owner to add a second approver",
      detail:
        "The person who prepares a run can't approve it. An owner can add an owner, a super admin or Finance.",
      done: facts.secondApprover,
    });
  }
  add({
    key: "run",
    title: "Prepare your first payroll run",
    detail: "Pick the pay period, check the figures, then send it for approval.",
    href: "/app/payroll",
    done: facts.runPrepared,
  });
  return items;
}
