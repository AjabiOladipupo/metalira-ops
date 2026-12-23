// Slice 11.7: "Get ready to bill" and "Get ready for payroll": when each applies, every state of
// every item, role filtering (a step the person can't open is left out), Simple and Full links,
// names only where passed, and when the card goes.
import { describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { canAccessHref } from "@/lib/nav";
import {
  BILL_CHECKLIST_ROLES,
  PAYROLL_CHECKLIST_ROLES,
  billChecklistApplies,
  buildBillChecklist,
  buildPayrollChecklist,
  payrollChecklistApplies,
  type BillFacts,
  type PayrollFacts,
} from "@/lib/setup/later-checklists";
import { EMPTY_GAP, peopleGap } from "@/lib/setup/readiness";
import type { ManagerRole } from "@/lib/roles";

const openAll = () => true;

const billFacts = (over: Partial<BillFacts> = {}): BillFacts => ({
  clients: true,
  invoiceDrafted: false,
  invoicePosted: false,
  vat: {
    registered: false,
    registeredFrom: null,
    rateInForce: true,
    smallBusinessConfirmed: null,
  },
  nextInvoiceNumber: "INV-0001",
  bank: { inForce: false, verification: "none" },
  blockers: null,
  ...over,
});

const bill = (
  facts: Partial<BillFacts> = {},
  opts: {
    sendsInvoices?: boolean;
    appMode?: "simple" | "full";
    canOpen?: (href: string) => boolean;
    answers?: null;
  } = {},
) =>
  buildBillChecklist({
    answers: opts.answers === null ? null : { sendsInvoices: opts.sendsInvoices ?? true },
    facts: billFacts(facts),
    appMode: opts.appMode ?? "full",
    canOpen: opts.canOpen ?? openAll,
  });

const states = (c: ReturnType<typeof bill>) =>
  Object.fromEntries((c?.items ?? []).map((i) => [i.key, i.done]));

describe("Get ready to bill: when it applies", () => {
  it("needs a client, no posted invoice and an answer that sends invoices", () => {
    expect(bill()).not.toBeNull();
    expect(bill({ clients: false })).toBeNull();
    expect(bill({ invoicePosted: true })).toBeNull();
    expect(bill({}, { sendsInvoices: false })).toBeNull();
  });

  it("a company that never answered the first-day questions keeps its setup", () => {
    expect(bill({}, { answers: null })).toBeNull();
    expect(billChecklistApplies(null, { clients: true, invoicePosted: false })).toBe(false);
  });

  it("a draft alone doesn't close it: only a posted invoice does", () => {
    const list = bill({ invoiceDrafted: true });
    expect(list).not.toBeNull();
    expect(states(list).draft).toBe(true);
    expect(states(list).post).toBe(false);
  });
});

describe("Get ready to bill: the items", () => {
  it("starts with VAT and numbering ticked and the bank account, draft and post open", () => {
    const list = bill()!;
    expect(list.items.map((i) => i.key)).toEqual(["vat", "numbering", "bank", "draft", "post"]);
    expect(states(list)).toEqual({
      vat: true,
      numbering: true,
      bank: false,
      draft: false,
      post: false,
    });
    expect(list.done).toBe(2);
    expect(list.total).toBe(5);
    expect(list.next.key).toBe("bank");
  });

  it("registered for VAT with no VAT rate in force leaves the VAT step open, saying why", () => {
    const list = bill({
      vat: {
        registered: true,
        registeredFrom: null,
        rateInForce: false,
        smallBusinessConfirmed: null,
      },
    })!;
    const vat = list.items.find((i) => i.key === "vat")!;
    expect(vat.done).toBe(false);
    expect(vat.detail).toBe("VAT registered, but no VAT rate is in force today.");
    expect(list.next.key).toBe("vat");
  });

  it("shows the next invoice number as a note", () => {
    const n = bill()!.items.find((i) => i.key === "numbering")!;
    expect(n.note).toBe("Your next invoice is INV-0001.");
    expect(n.done).toBe(true);
  });

  it("with the account in force, adds the verification step with the 9.5 state", () => {
    const cases = [
      ["none", "Needs verification", false],
      ["pending", "Waiting for a second person", false],
      ["on_hold", "Approved, on hold for 7 days", false],
      ["rejected", "Rejected", false],
      ["verified", "Verified", true],
    ] as const;
    for (const [verification, note, done] of cases) {
      const list = bill({ bank: { inForce: true, verification } })!;
      expect(list.items.map((i) => i.key)).toContain("verify");
      expect(states(list).bank).toBe(true);
      const verify = list.items.find((i) => i.key === "verify")!;
      expect(verify.note).toBe(note);
      expect(verify.done).toBe(done);
    }
  });

  it("with no account in force there is nothing to verify yet", () => {
    expect(bill()!.items.map((i) => i.key)).not.toContain("verify");
  });

  it("the draft step carries what holds the next invoice back", () => {
    const list = bill({
      blockers: {
        invoicesReady: 0,
        clientsBlocked: 1,
        noBillingContact: 1,
        noRate: 0,
        outsideContractDates: 0,
        toCorrect: 0,
        daysNotApproved: 0,
      },
    })!;
    expect(list.items.find((i) => i.key === "draft")!.detail).toBe(
      "Held back: no billing contact for 1 client.",
    );
  });

  it("the whole card ends when the last open step is done, but never before a post", () => {
    // Every step done except "post": still showing.
    const nearly = bill({
      bank: { inForce: true, verification: "verified" },
      invoiceDrafted: true,
    })!;
    expect(nearly.done).toBe(nearly.total - 1);
    expect(nearly.next.key).toBe("post");
  });

  it("each item opens its real screen", () => {
    const list = bill({ bank: { inForce: true, verification: "none" } })!;
    const hrefs = Object.fromEntries(list.items.map((i) => [i.key, i.href]));
    expect(hrefs).toEqual({
      vat: "/app/settings/billing",
      numbering: "/app/settings/company",
      bank: "/app/settings/bank-account",
      verify: "/app/settings/bank-account/verification",
      draft: "/app/unbilled",
      post: "/app/invoices",
    });
  });

  it("in Simple mode the draft step opens Invoices, where Ready to bill is a tab", () => {
    const simple = bill({}, { appMode: "simple" })!;
    expect(simple.items.find((i) => i.key === "draft")!.href).toBe("/app/invoices");
    const full = bill({}, { appMode: "full" })!;
    expect(full.items.find((i) => i.key === "draft")!.href).toBe("/app/unbilled");
  });

  it("leaves out a part that wasn't read (null) instead of guessing a tick", () => {
    const list = bill({ vat: null, bank: null, nextInvoiceNumber: null })!;
    expect(list.items.map((i) => i.key)).toEqual(["draft", "post"]);
  });

  it("never shows a Revenue, Costs or Stores step", () => {
    const hrefs = bill({ bank: { inForce: true, verification: "none" } })!.items.map((i) => i.href);
    expect(hrefs.join(" ")).not.toMatch(/revenue|costs|stores/);
  });
});

describe("Get ready to bill: role filtering", () => {
  const roles: ManagerRole[] = ["owner", "super_admin", "admin", "finance", "hr", "ops_manager"];
  const forRole = (role: ManagerRole) => {
    const access = accessFromRole(role);
    return bill(
      { bank: { inForce: true, verification: "none" } },
      { canOpen: (href) => canAccessHref(access, href) },
    );
  };

  it("owner, super admin, admin and Finance get every step they can open", () => {
    for (const role of BILL_CHECKLIST_ROLES) {
      const keys = forRole(role)!.items.map((i) => i.key);
      expect(keys, role).toEqual(expect.arrayContaining(["vat", "bank", "draft", "post"]));
    }
  });

  it("Finance, who can't open company settings, changes the invoice numbers from Billing", () => {
    const n = forRole("finance")!.items.find((i) => i.key === "numbering")!;
    expect(n.href).toBe("/app/settings/billing");
    const o = forRole("owner")!.items.find((i) => i.key === "numbering")!;
    expect(o.href).toBe("/app/settings/company");
  });

  it("every item a role gets is one it can open", () => {
    for (const role of roles) {
      const access = accessFromRole(role);
      for (const item of forRole(role)?.items ?? []) {
        // A step with no link is a request to someone else, with nothing to open.
        if (item.href) expect(canAccessHref(access, item.href), `${role} ${item.key}`).toBe(true);
      }
    }
  });

  it("a role that can open none of the steps gets no card", () => {
    expect(bill({}, { canOpen: () => false })).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------

const CANT: PayrollFacts["team"] = {
  ready: false,
  gap: "add_person",
  preparerMakesFile: false,
  approverKeepsOffTax: false,
};
const CAN: PayrollFacts["team"] = {
  ready: true,
  gap: null,
  preparerMakesFile: true,
  approverKeepsOffTax: false,
};

const payrollFacts = (over: Partial<PayrollFacts> = {}): PayrollFacts => ({
  workers: true,
  anyPayRate: true,
  runReleased: false,
  runPrepared: false,
  today: "2026-12-21",
  nextPayDate: "2026-12-25",
  payHolidays: [],
  payCycleStartDay: 20,
  payDay: 25,
  people: {
    workers: 4,
    missingPayRate: peopleGap(2, { people: [{ name: "Ada Obi" }, { name: "Bola Musa" }] }, true),
    missingBankDetails: peopleGap(1, { people: [{ name: "Chi Eze" }] }, true),
    missingRsaPin: EMPTY_GAP,
  },
  team: CANT,
  ...over,
});

const payroll = (
  facts: Partial<PayrollFacts> = {},
  opts: {
    payrollOn?: boolean;
    answers?: null;
    canOpen?: (href: string) => boolean;
  } = {},
) =>
  buildPayrollChecklist({
    answers:
      opts.answers === null
        ? null
        : { industry: "security", staffBand: "11_50", sendsInvoices: true, runsPayroll: true },
    modules: { payroll: opts.payrollOn ?? true },
    facts: payrollFacts(facts),
    canOpen: opts.canOpen ?? openAll,
  });

describe("Get ready for payroll: when it applies", () => {
  it("needs Payroll on, people, and no released regular run", () => {
    expect(payroll()).not.toBeNull();
    expect(payroll({}, { payrollOn: false })).toBeNull();
    expect(payroll({ workers: false })).toBeNull();
    expect(payroll({ runReleased: true })).toBeNull();
  });

  it("appears with pay set even when the pay day is far off", () => {
    expect(payroll({ anyPayRate: true, nextPayDate: "2027-03-01" })).not.toBeNull();
  });

  it("appears with a pay day within 30 days even when no pay is set", () => {
    expect(payroll({ anyPayRate: false, nextPayDate: "2027-01-20" })).not.toBeNull();
  });

  it("waits while no pay is set and the pay day is more than 30 days away", () => {
    expect(payroll({ anyPayRate: false, nextPayDate: "2027-01-21" })).toBeNull();
    expect(
      payrollChecklistApplies(
        { industry: "other", staffBand: "none", sendsInvoices: false, runsPayroll: true },
        { payroll: true },
        {
          workers: true,
          anyPayRate: false,
          runReleased: false,
          today: "2026-12-21",
          nextPayDate: "2027-01-21",
        },
      ),
    ).toBe(false);
  });

  it("a company that never answered the first-day questions keeps its setup", () => {
    expect(payroll({}, { answers: null })).toBeNull();
  });
});

describe("Get ready for payroll: the items", () => {
  it("lists the pay day, the three people gaps, a second approver and the first run", () => {
    const list = payroll()!;
    expect(list.items.map((i) => i.key)).toEqual([
      "pay_day",
      "pay_rates",
      "bank_details",
      "rsa_pins",
      "approver",
      "run",
    ]);
    expect(states(list as never)).toEqual({
      pay_day: true,
      pay_rates: false,
      bank_details: false,
      rsa_pins: true,
      approver: false,
      run: false,
    });
    // The RSA PIN step is advisory: shown, never counted.
    expect(list.done).toBe(1);
    expect(list.total).toBe(5);
    expect(list.next.key).toBe("pay_rates");
  });

  it("the RSA PIN step is advisory: shown with its gap but never holds the card open", () => {
    const noPins = {
      workers: 4,
      missingPayRate: EMPTY_GAP,
      missingBankDetails: EMPTY_GAP,
      missingRsaPin: peopleGap(2, { people: [{ name: "Ada Obi" }, { name: "Bola Musa" }] }, true),
    };
    // Everything that counts is done: the card goes even with PINs missing.
    expect(payroll({ people: noPins, team: CAN, runPrepared: true })).toBeNull();
    // While the card is open the step still shows the gap, with names, but isn't counted.
    const open = payroll({ people: noPins, team: CAN })!;
    const pin = open.items.find((i) => i.key === "rsa_pins")!;
    expect(pin.advisory).toBe(true);
    expect(pin.done).toBe(false);
    expect(pin.note).toBe("Ada Obi, Bola Musa");
    expect(pin.detail).toBe(
      "2 people have no RSA PIN yet. Needed for the pension schedule. A run can still pay someone without one.",
    );
    expect(open.total).toBe(open.items.length - 1);
    expect(open.done).toBe(open.items.filter((i) => i.done && !i.advisory).length);
    expect(open.next.key).toBe("run");
    // It is never the next step, whatever order it sits in.
    expect(payroll({ people: noPins })!.next.key).not.toBe("rsa_pins");
  });

  it("shows the pay cycle as a note on the pay day step", () => {
    expect(payroll()!.items[0]!.note).toBe("Pay cycle 20th to 19th, paid on the 25th");
  });

  it("names who is missing a pay rate or bank details, with a count and no amount or number", () => {
    const list = payroll()!;
    const rates = list.items.find((i) => i.key === "pay_rates")!;
    expect(rates.detail).toBe(
      "2 people have no pay rate yet. Each person needs one before a run can pay them.",
    );
    expect(rates.note).toBe("Ada Obi, Bola Musa");
    const bank = list.items.find((i) => i.key === "bank_details")!;
    expect(bank.detail).toContain("1 person has no bank details yet.");
    expect(bank.note).toBe("Chi Eze");
    const text = JSON.stringify(list);
    expect(text).not.toMatch(/₦|\d{6,}/);
  });

  it("shows only counts when the role may not see names", () => {
    const list = payroll({
      people: {
        workers: 4,
        missingPayRate: peopleGap(2, { people: [{ name: "Ada Obi" }] }, false),
        missingBankDetails: EMPTY_GAP,
        missingRsaPin: EMPTY_GAP,
      },
    })!;
    const rates = list.items.find((i) => i.key === "pay_rates")!;
    expect(rates.detail).toContain("2 people have no pay rate yet.");
    expect(rates.note).toBeUndefined();
    expect(JSON.stringify(list)).not.toContain("Ada Obi");
  });

  it("ticks each gap when nobody is missing it, and the approver when one exists", () => {
    const list = payroll({
      people: {
        workers: 4,
        missingPayRate: EMPTY_GAP,
        missingBankDetails: EMPTY_GAP,
        missingRsaPin: EMPTY_GAP,
      },
      team: CAN,
    })!;
    expect(states(list as never)).toEqual({
      pay_day: true,
      pay_rates: true,
      bank_details: true,
      rsa_pins: true,
      approver: true,
      run: false,
    });
    expect(list.next.key).toBe("run");
  });

  it("the card goes when every step is done, but a prepared run alone doesn't close the rest", () => {
    const done = payroll({
      people: {
        workers: 4,
        missingPayRate: EMPTY_GAP,
        missingBankDetails: EMPTY_GAP,
        missingRsaPin: EMPTY_GAP,
      },
      team: CAN,
      runPrepared: true,
    });
    expect(done).toBeNull();
    const notDone = payroll({ runPrepared: true })!;
    expect(notDone.items.find((i) => i.key === "run")!.done).toBe(true);
    expect(notDone.next.key).toBe("pay_rates");
  });

  it("each item opens its real screen", () => {
    const hrefs = Object.fromEntries(payroll()!.items.map((i) => [i.key, i.href]));
    expect(hrefs).toEqual({
      pay_day: "/app/settings/company",
      pay_rates: "/app/people",
      bank_details: "/app/people",
      rsa_pins: "/app/people",
      approver: "/app/settings/team",
      run: "/app/payroll",
    });
  });
});

describe("Get ready for payroll: role filtering", () => {
  const forRole = (role: ManagerRole) => {
    const access = accessFromRole(role);
    return payroll({}, { canOpen: (href) => canAccessHref(access, href) });
  };

  it("an owner sees every step", () => {
    expect(forRole("owner")!.items).toHaveLength(6);
  });

  it("HR, who can't open company settings, doesn't see the pay day step", () => {
    const keys = forRole("hr")!.items.map((i) => i.key);
    expect(keys).not.toContain("pay_day");
    expect(keys).toEqual(
      expect.arrayContaining(["pay_rates", "bank_details", "rsa_pins", "approver", "run"]),
    );
  });

  it("HR can't open Team, so the second approver is a request with no link, ticked from the same fact", () => {
    const open = forRole("hr")!.items.find((i) => i.key === "approver")!;
    expect(open.title).toBe("Ask an owner to add a Finance person or a second owner");
    expect(open.href).toBeUndefined();
    expect(open.done).toBe(false);
    const access = accessFromRole("hr");
    const ticked = payroll(
      { team: CAN },
      { canOpen: (href) => canAccessHref(access, href) },
    )!.items.find((i) => i.key === "approver")!;
    expect(ticked.done).toBe(true);
    // With the step open, HR's card can't be finished by everything else alone.
    const everythingElse = payroll(
      {
        people: {
          workers: 4,
          missingPayRate: EMPTY_GAP,
          missingBankDetails: EMPTY_GAP,
          missingRsaPin: EMPTY_GAP,
        },
        runPrepared: true,
        team: CANT,
      },
      { canOpen: (href) => canAccessHref(access, href) },
    );
    expect(everythingElse).not.toBeNull();
    expect(everythingElse!.next.key).toBe("approver");
    // Names nobody: the step says nothing about who the approvers are.
    expect(JSON.stringify(open)).not.toMatch(/Ada|Bola|Chi/);
  });

  it("only the roles that prepare a run are in the card's role list", () => {
    expect([...PAYROLL_CHECKLIST_ROLES]).toEqual(["owner", "super_admin", "hr"]);
  });

  it("every item a role gets is one it can open", () => {
    for (const role of ["owner", "super_admin", "hr", "admin", "finance"] as ManagerRole[]) {
      const access = accessFromRole(role);
      for (const item of forRole(role)?.items ?? []) {
        // A step with no link is a request to someone else, with nothing to open.
        if (item.href) expect(canAccessHref(access, item.href), `${role} ${item.key}`).toBe(true);
      }
    }
  });

  it("a role that can open none of the steps gets no card", () => {
    expect(payroll({}, { canOpen: () => false })).toBeNull();
  });
});

describe("Get ready for payroll: who can finish a run (slice 13.1)", () => {
  const approver = (team: PayrollFacts["team"]) =>
    payroll({ team })!.items.find((i) => i.key === "approver")!;

  it("says what to add, by what is missing", () => {
    expect(approver(CANT)).toMatchObject({
      title: "Add a Finance person or a second owner",
      detail:
        "Whoever prepares a run, or makes its bank file, can't release it. Add a Finance person or a second owner.",
      href: "/app/settings/team",
      done: false,
    });
    expect(approver({ ...CANT, gap: "confirm_finance" }).title).toBe("Confirm your Finance person");
    expect(approver({ ...CANT, gap: "show_payroll" }).title).toBe(
      "Show Payroll to your Finance person",
    );
  });

  it("once it can, says who does what", () => {
    expect(approver(CAN).note).toBe(
      "One person prepares the run and makes the bank file. The other approves and releases it.",
    );
    expect(approver({ ...CAN, preparerMakesFile: false }).note).toMatch(/^Someone other than/);
  });

  it("warns the approver off tax records when no Finance person can approve instead", () => {
    expect(approver({ ...CAN, approverKeepsOffTax: true }).note).toMatch(
      /The person who approves must not enter or check workers' rent, reliefs, opening balances or NHF numbers\. A Finance person who only approves avoids this\.$/,
    );
    expect(approver(CAN).note).not.toMatch(/reliefs/);
  });
});

describe("Get ready for payroll: links to the person and the last safe day (slice 13.1)", () => {
  const people = (over: Partial<PayrollFacts["people"]> = {}): PayrollFacts["people"] => ({
    workers: 4,
    missingPayRate: peopleGap(1, { people: [{ id: "w-1", name: "Ada Obi" }] }, true),
    missingBankDetails: peopleGap(
      4,
      {
        people: [
          { id: "w-2", name: "Bola Musa" },
          { id: "w-3", name: "Chi Eze" },
          { id: "w-4", name: "Dayo Ade" },
          { id: "w-5", name: "Efe Oba" },
        ],
      },
      true,
    ),
    missingRsaPin: peopleGap(1, { people: [{ id: "w-6", name: "Gbenga Ola" }] }, true),
    ...over,
  });
  const item = (key: string, facts: Partial<PayrollFacts> = {}) =>
    payroll({ people: people(), ...facts })!.items.find((i) => i.key === key)!;

  it("opens each person at the section that fixes the gap", () => {
    expect(item("pay_rates").people).toEqual({
      links: [{ label: "Ada Obi", href: "/app/people/w-1?tab=pay#pay" }],
      more: 0,
    });
    expect(item("bank_details").people).toEqual({
      links: [
        { label: "Bola Musa", href: "/app/people/w-2?tab=pay#bank" },
        { label: "Chi Eze", href: "/app/people/w-3?tab=pay#bank" },
        { label: "Dayo Ade", href: "/app/people/w-4?tab=pay#bank" },
      ],
      more: 1,
    });
    expect(item("rsa_pins").people!.links[0]!.href).toBe("/app/people/w-6/edit#tax");
    // The plain screen stays on the item: Lira reads that one, never a worker's id.
    expect(item("pay_rates").href).toBe("/app/people");
  });

  it("no links and no names for a role that can't see them", () => {
    const hidden = peopleGap(1, { people: [{ id: "w-1", name: "Ada Obi" }] }, false);
    expect(item("pay_rates", { people: people({ missingPayRate: hidden }) }).people).toBe(
      undefined,
    );
  });

  it("shows the last safe day, and what is waiting or on hold", () => {
    const early = item("bank_details", {
      today: "2026-12-18",
      people: people({ bankChanges: { waiting: 2, onHold: 1 } }),
    });
    expect(early.hint).toBe(
      "2 have details waiting for a second person to approve. 1 is approved and waiting out the 72 hours. Last safe day to approve bank details for the 25 Dec 2026 pay day: 21 Dec 2026. A second person approves, then they wait 72 hours. Make the bank file on pay day, or approve at least 4 days before you make it.",
    );
    expect(early.alt).toEqual({
      label: "Approve bank details",
      href: "/app/people/approvals",
    });
    expect(item("bank_details", { today: "2026-12-24" }).hint).toContain("was 21 Dec 2026");
    expect(item("bank_details").alt).toBeUndefined();
  });

  it("says nothing about the day once everyone has details", () => {
    expect(
      item("bank_details", { people: people({ missingBankDetails: EMPTY_GAP }) }).hint,
    ).toBeUndefined();
  });
});
