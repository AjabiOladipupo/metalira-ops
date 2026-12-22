// Slice 11.7: the shared readiness facts behind "Get ready to bill" and "Get ready for payroll":
// VAT words (the same as Lira's billing.readiness), bank state, what blocks the next invoice, the
// people gaps (names only when asked) and the second-approver rule.
import { describe, expect, it } from "vitest";

import type { ClientReadiness, InvoiceReadiness } from "@/lib/billing/invoice-readiness";
import {
  blockersText,
  bankVerified,
  bankVerificationLabel,
  daysBetweenDates,
  gapNamesText,
  payrollTeam,
  payrollTeamFix,
  runFinishableText,
  payDayText,
  peopleGap,
  summariseBlockers,
  vatStatusDetail,
  vatStatusReady,
  type PayrollMember,
  type VatFacts,
} from "@/lib/setup/readiness";

const vat = (over: Partial<VatFacts> = {}): VatFacts => ({
  registered: false,
  registeredFrom: null,
  rateInForce: true,
  smallBusinessConfirmed: null,
  ...over,
});

describe("VAT status", () => {
  it("not registered counts as ready, with or without a declaration", () => {
    for (const smallBusinessConfirmed of [true, false, null]) {
      expect(vatStatusReady(vat({ smallBusinessConfirmed }))).toBe(true);
    }
  });

  it("registered is ready only with a VAT rate in force", () => {
    expect(vatStatusReady(vat({ registered: true, rateInForce: true }))).toBe(true);
    expect(vatStatusReady(vat({ registered: true, rateInForce: false }))).toBe(false);
  });

  it("says what each state means, in the words Lira uses", () => {
    expect(vatStatusDetail(vat({ registered: true, registeredFrom: "2026-01-01" }))).toBe(
      "VAT registered from 2026-01-01; a VAT rate is in force.",
    );
    expect(vatStatusDetail(vat({ registered: true }))).toBe(
      "VAT registered; a VAT rate is in force.",
    );
    expect(vatStatusDetail(vat({ registered: true, rateInForce: false }))).toBe(
      "VAT registered, but no VAT rate is in force today.",
    );
    expect(vatStatusDetail(vat({ smallBusinessConfirmed: true }))).toContain(
      "VAT Exempt – Small Business (NTA 2025)",
    );
    expect(vatStatusDetail(vat({ smallBusinessConfirmed: false }))).toContain(
      "doesn't meet every condition",
    );
    expect(vatStatusDetail(vat())).toContain("Confirm the small-business conditions");
  });
});

describe("the bank account", () => {
  it("is verified only with an account in force and a verified status", () => {
    expect(bankVerified({ inForce: true, verification: "verified" })).toBe(true);
    expect(bankVerified({ inForce: true, verification: "none" })).toBe(false);
    expect(bankVerified({ inForce: true, verification: "pending" })).toBe(false);
    expect(bankVerified({ inForce: true, verification: "on_hold" })).toBe(false);
    expect(bankVerified({ inForce: false, verification: "verified" })).toBe(false);
  });

  it("uses Settings' own words for the state", () => {
    expect(bankVerificationLabel("none")).toBe("Needs verification");
    expect(bankVerificationLabel("pending")).toBe("Waiting for a second person");
    expect(bankVerificationLabel("verified")).toBe("Verified");
  });
});

function client(over: Partial<ClientReadiness> = {}): ClientReadiness {
  return {
    client: "Client",
    invoicesReady: 0,
    ready: true,
    noBillingContact: false,
    unitsWithoutRate: 0,
    periodsWithoutRate: 0,
    unitsOutsideContractDates: 0,
    unitsToCorrect: 0,
    timesheetDaysNotApproved: 0,
    contractsNotChargingVat: 0,
    ...over,
  };
}

function readiness(clients: ClientReadiness[]): InvoiceReadiness {
  return {
    upTo: "2026-12-31",
    clients,
    clientsBlocked: clients.filter((c) => !c.ready).length,
    more: 0,
  };
}

describe("what blocks the next invoice", () => {
  it("counts clients by what holds each back", () => {
    const b = summariseBlockers(
      readiness([
        client({ invoicesReady: 2 }),
        client({ ready: false, noBillingContact: true, unitsWithoutRate: 3 }),
        client({ ready: false, periodsWithoutRate: 1, timesheetDaysNotApproved: 4 }),
        client({ ready: false, unitsToCorrect: 1, unitsOutsideContractDates: 2 }),
      ]),
    );
    expect(b).toEqual({
      invoicesReady: 2,
      clientsBlocked: 3,
      noBillingContact: 1,
      noRate: 2,
      outsideContractDates: 1,
      toCorrect: 1,
      daysNotApproved: 1,
    });
  });

  it("an unknown billing contact is not counted as missing", () => {
    const b = summariseBlockers(readiness([client({ ready: true, noBillingContact: null })]));
    expect(b.noBillingContact).toBe(0);
  });

  it("writes one plain sentence, with no amount and no name", () => {
    expect(blockersText(null)).toBe(
      "Pick work that is ready to bill, check the draft, then post it.",
    );
    expect(
      blockersText({
        invoicesReady: 0,
        clientsBlocked: 0,
        noBillingContact: 0,
        noRate: 0,
        outsideContractDates: 0,
        toCorrect: 0,
        daysNotApproved: 0,
      }),
    ).toBe("Pick work that is ready to bill, check the draft, then post it.");
    expect(
      blockersText({
        invoicesReady: 1,
        clientsBlocked: 0,
        noBillingContact: 0,
        noRate: 0,
        outsideContractDates: 0,
        toCorrect: 0,
        daysNotApproved: 0,
      }),
    ).toBe("1 invoice is ready to draft. Check each draft, then post it.");
    expect(
      blockersText({
        invoicesReady: 2,
        clientsBlocked: 2,
        noBillingContact: 1,
        noRate: 2,
        outsideContractDates: 0,
        toCorrect: 0,
        daysNotApproved: 1,
      }),
    ).toBe(
      "2 invoices are ready to draft. Held back: no billing contact for 1 client, no rate for 2 clients, timesheet days waiting for approval for 1 client.",
    );
  });
});

describe("people gaps", () => {
  const list = {
    people: ["Ada Obi", "Bola Musa", "Chi Eze", "Dayo Ade", "Efe Ojo"].map((name) => ({ name })),
  };

  it("has nothing for a count of zero", () => {
    expect(peopleGap(0, list, true)).toEqual({ count: 0, names: [], more: 0 });
  });

  it("names the first three and counts the rest, for a role that sees names", () => {
    const gap = peopleGap(5, list, true);
    expect(gap).toEqual({ count: 5, names: ["Ada Obi", "Bola Musa", "Chi Eze"], more: 2 });
    expect(gapNamesText(gap)).toBe("Ada Obi, Bola Musa, Chi Eze and 2 more");
  });

  it("gives the count and no name for a role that may not see names", () => {
    const gap = peopleGap(5, list, false);
    expect(gap).toEqual({ count: 5, names: [], more: 0 });
    expect(gapNamesText(gap)).toBe("");
  });

  it("lists every name when there are three or fewer", () => {
    expect(gapNamesText(peopleGap(2, list, true))).toBe("Ada Obi, Bola Musa");
  });

  it("falls back to the count when the check returned no list", () => {
    expect(peopleGap(4, undefined, true)).toEqual({ count: 4, names: [], more: 4 });
  });
});

const member = (
  userId: string,
  packs: string[],
  over: Partial<PayrollMember> = {},
): PayrollMember => ({
  userId,
  packs,
  confirmed: false,
  payrollShown: true,
  ...over,
});

/** The release rules in the database, proved in tests/rls/payroll-team.test.ts. */
describe("who can take a run to release", () => {
  const owner = member("a", ["owner"]);
  const owner2 = member("b", ["owner"]);
  const hr = member("h", ["hr"]);
  const finance = member("f", ["finance"], { confirmed: true });
  const unconfirmed = member("f", ["finance"]);
  const add = {
    ready: false,
    gap: "add_person",
    preparerMakesFile: false,
    approverKeepsOffTax: false,
  };

  it("one owner, or an owner and HR, can't", () => {
    expect(payrollTeam([owner])).toEqual(add);
    // HR prepares and the owner approves, but nobody is left to make the file or to release it.
    expect(payrollTeam([owner, hr])).toEqual(add);
    expect(payrollTeam([owner, hr, member("h2", ["hr"])])).toEqual(add);
  });

  it("two owners, or an owner and Finance, can when the preparer makes the file", () => {
    const both = { ready: true, gap: null, preparerMakesFile: true, approverKeepsOffTax: true };
    expect(payrollTeam([owner, owner2])).toEqual(both);
    expect(payrollTeam([owner, finance])).toEqual({ ...both, approverKeepsOffTax: false });
    expect(payrollTeam([owner, member("s", ["super_admin", "hr", "finance"])])).toEqual(both);
  });

  it("an owner, HR and Finance can, with the file made by someone else", () => {
    expect(payrollTeam([owner, hr, finance])).toEqual({
      ready: true,
      gap: null,
      preparerMakesFile: false,
      approverKeepsOffTax: false,
    });
  });

  it("Finance waiting for an owner's confirmation can't release, and says so", () => {
    expect(payrollTeam([owner, unconfirmed])).toMatchObject({
      ready: false,
      gap: "confirm_finance",
    });
    // With HR to prepare, the unconfirmed Finance person may still make the file.
    expect(payrollTeam([owner, hr, unconfirmed])).toMatchObject({
      ready: true,
      approverKeepsOffTax: true,
    });
  });

  it("warns only while everyone who can release could also record tax records (review M1)", () => {
    const both = member("c", ["hr", "finance"], { confirmed: true });
    expect(payrollTeam([owner, both]).approverKeepsOffTax).toBe(true);
    expect(payrollTeam([owner, both, finance]).approverKeepsOffTax).toBe(false);
    expect(payrollTeam([owner, both, unconfirmed]).approverKeepsOffTax).toBe(true);
  });

  it("Finance both unconfirmed and hiding Payroll needs both steps", () => {
    const team = payrollTeam([owner, { ...unconfirmed, payrollShown: false }]);
    expect(team).toMatchObject({ ready: false, gap: "confirm_and_show" });
    expect(payrollTeamFix(team.gap!)).toBe(
      "Show Payroll on the Finance person's role and have an owner confirm them, both in Settings > Team, or add a second owner.",
    );
  });

  it("words a saved run nobody can finish, by its status", () => {
    expect(runFinishableText("no_approver", false)).toBe(
      "Everyone who could approve this run has changed it or its workers' tax records. Add a Finance person.",
    );
    expect(runFinishableText("no_approver", true)).toMatch(/^Everyone who could release this run/);
    expect(runFinishableText("no_releaser", true)).toMatch(/made its bank file/);
    expect(runFinishableText("yes", false)).toBeNull();
    expect(runFinishableText(null, false)).toBeNull();
  });

  it("a role that hides Payroll counts for nothing, and says so", () => {
    expect(payrollTeam([owner, { ...finance, payrollShown: false }])).toMatchObject({
      ready: false,
      gap: "show_payroll",
    });
  });

  it("roles outside payroll, or nobody, can't", () => {
    expect(payrollTeam([])).toEqual(add);
    expect(payrollTeam([owner, member("o", ["ops_manager"]), member("ad", ["admin"])])).toEqual(
      add,
    );
  });

  it("says what to do in one sentence", () => {
    expect(payrollTeamFix("add_person")).toBe("Add a Finance person or a second owner.");
    expect(payrollTeamFix("confirm_finance")).toMatch(/^An owner needs to confirm/);
    expect(payrollTeamFix("show_payroll")).toMatch(/^Show Payroll/);
  });
});

describe("dates", () => {
  it("words the pay cycle from the company's own days", () => {
    expect(payDayText(20, 25)).toBe("Pay cycle 20th to 19th, paid on the 25th");
    expect(payDayText(1, 28)).toBe("Pay cycle 1st to the end of the month, paid on the 28th");
  });

  it("counts whole days between two dates", () => {
    expect(daysBetweenDates("2026-12-21", "2026-12-25")).toBe(4);
    expect(daysBetweenDates("2026-12-21", "2027-01-20")).toBe(30);
    expect(daysBetweenDates("2026-12-21", "2026-12-21")).toBe(0);
  });
});
