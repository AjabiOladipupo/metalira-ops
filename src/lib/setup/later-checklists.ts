import type { AppMode } from "@/lib/app-mode";
import type { Modules } from "@/lib/modules";
import { bankCutoffText } from "@/lib/payroll/bank-cutoff";
import { PAY_EDITORS } from "@/lib/pay-access";
import type { ManagerRole } from "@/lib/roles";
import { workerFixHref, type WorkerFix } from "@/lib/worker-fix-link";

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
  PAYROLL_TEAM_RULE,
  payrollTeamFix,
  payrollTeamHow,
  APPROVER_TAX_NOTE,
  vatStatusDetail,
  vatStatusReady,
  type BankFacts,
  type InvoiceBlockers,
  type PayrollPeopleFacts,
  type PayrollTeam,
  type PayrollTeamGap,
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
  /**
   * The people behind a gap, each opening their own page at the section that fixes it (slice
   * 13.1); shown in place of `note`, and the step's button opens the first. Home only: the hrefs
   * hold worker ids, so Lira's `setup.progress` never reads this.
   */
  people?: { links: { label: string; href: string }[]; more: number };
  /** A line shown under the step until it is done (the last safe day for bank details). */
  hint?: string;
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
  /** The setup checklist's "choose your own words" link (slice 12.5). */
  words?: { href: string } | null;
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
  /** The company's holidays in the days before it; read only while bank details are missing. */
  payHolidays: readonly string[];
  payCycleStartDay: number;
  payDay: number;
  /** The coming run's people and what each is missing. */
  people: PayrollPeopleFacts;
  /** Whether the company's people can take a run all the way to release (slice 13.1). */
  team: PayrollTeam;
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

/** The approver step's title: what to do while the team can't finish a run, then what is in place. */
const APPROVER_TITLES: Record<PayrollTeamGap | "ready", string> = {
  add_person: "Add a Finance person or a second owner",
  confirm_finance: "Confirm your Finance person",
  show_payroll: "Show Payroll to your Finance person",
  confirm_and_show: "Confirm your Finance person and show them Payroll",
  ready: "A second person to approve and release payroll",
};

/** The same step for someone who can't open Team (HR). */
const APPROVER_ASKS: Record<PayrollTeamGap | "ready", string> = {
  add_person: "Ask an owner to add a Finance person or a second owner",
  confirm_finance: "Ask an owner to confirm your Finance person",
  show_payroll: "Ask an owner to show Payroll to your Finance person",
  confirm_and_show: "Ask an owner to confirm your Finance person and show them Payroll",
  ready: "A second person to approve and release payroll",
};

/** Bank details entered but not in force yet, and the last day to approve them for this pay day. */
function bankDetailsHint(facts: PayrollFacts): string {
  const { waiting, onHold } = facts.people.bankChanges ?? { waiting: 0, onHold: 0 };
  const lines: string[] = [];
  if (waiting > 0) {
    lines.push(
      `${waiting} ${waiting === 1 ? "has" : "have"} details waiting for a second person to approve.`,
    );
  }
  if (onHold > 0) {
    lines.push(`${onHold} ${onHold === 1 ? "is" : "are"} approved and waiting out the 72 hours.`);
  }
  lines.push(bankCutoffText(facts.today, facts.nextPayDate, facts.payHolidays));
  return lines.join(" ");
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
    fix: WorkerFix,
    more: Pick<CardItem, "advisory" | "hint" | "alt"> = {},
  ) => {
    const names = gapNamesText(gap);
    const links = (gap.ids ?? []).map((id, i) => ({
      label: gap.names[i]!,
      href: workerFixHref(id, fix),
    }));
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
      ...(gap.count > 0 && links.length > 0 ? { people: { links, more: gap.more } } : {}),
      ...more,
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
    "pay",
  );
  gapItem(
    "bank_details",
    "Add bank details for everyone",
    "no bank details yet",
    "Payroll pays by bank file, so each person needs an account.",
    facts.people.missingBankDetails,
    "bank",
    facts.people.missingBankDetails.count > 0
      ? {
          hint: bankDetailsHint(facts),
          ...((facts.people.bankChanges?.waiting ?? 0) > 0 && canOpen("/app/people/approvals")
            ? { alt: { label: "Approve bank details", href: "/app/people/approvals" } }
            : {}),
        }
      : {},
  );
  gapItem(
    "rsa_pins",
    "Add an RSA PIN for everyone",
    "no RSA PIN yet",
    "Needed before payslips can be sent to the bank file; a worker without a PIN may stay open.",
    facts.people.missingRsaPin,
    "tax",
    // A missing RSA PIN doesn't stop a run (the readiness check says so): shown, never required.
    { advisory: true },
  );
  const { team } = facts;
  const approver = {
    key: "approver" satisfies PayrollItemKey,
    detail: `${PAYROLL_TEAM_RULE}${team.gap ? ` ${payrollTeamFix(team.gap)}` : ""}`,
    done: team.ready,
    // Said once the team can finish a run: with two people, who makes the bank file matters.
    ...(team.ready
      ? {
          note: team.approverKeepsOffTax
            ? `${payrollTeamHow(team)} ${APPROVER_TAX_NOTE}`
            : payrollTeamHow(team),
        }
      : {}),
  };
  if (canOpen("/app/settings/team")) {
    add({ ...approver, title: APPROVER_TITLES[team.gap ?? "ready"], href: "/app/settings/team" });
  } else if (canOpen("/app/payroll")) {
    // HR can't open Team: show the step as a request with no link, ticked from the same fact (no
    // names), so the card can't finish while nobody else could approve and release a run.
    items.push({ ...approver, title: APPROVER_ASKS[team.gap ?? "ready"] });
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
