/**
 * Role parity Finance (docs/LIRA.md "What role parity Finance built"): each card's prepare step
 * (names, numbers and amounts to ids, refusals), its preview from the golden figures
 * (fixtures/october-2026-golden.json) and the refusals its plan makes. The card path itself
 * (role, area, schema, stored card, pin at Confirm) is tested in cards.test.ts; the database
 * checks each change again when the screen's own spec runs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  FIN,
  GOLDEN,
  REMINDERS_ON,
  RUN_REF,
  balance0414,
  draft0414,
  financeDataMock,
  nairaToKobo,
  payment,
  proposal,
} from "./finance-fixture";

type Mock = ReturnType<typeof financeDataMock>;
const state = vi.hoisted(() => ({ data: {} as Record<string, (...a: never[]) => unknown> }));
vi.mock("@/server/capabilities/finance-card-data", async (original) => {
  const real = await original<typeof import("@/server/capabilities/finance-card-data")>();
  const names = [
    "loadClientList",
    "loadClientDrafts",
    "organisationTodayOf",
    "loadWaitingCreditRefs",
    "loadProposal",
    "loadPostedByNumber",
    "loadBalances",
    "loadPaymentsToAllocate",
    "loadRegularRuns",
    "loadWorkerAdjustments",
    "planPostCard",
    "planConfirmCard",
    "planAllocateCard",
    "planAdjustmentCard",
    "planRemoveAdjustmentCard",
    "planRecalcCard",
    "planPublishCard",
    "planPauseCard",
  ];
  return {
    ...real,
    ...Object.fromEntries(names.map((n) => [n, (...args: never[]) => state.data[n]!(...args)])),
  };
});
const index = vi.hoisted(() => ({ loadIndex: vi.fn() }));
vi.mock("@/server/lira/onboarding-cards", async (original) => ({
  ...(await original<typeof import("@/server/lira/onboarding-cards")>()),
  loadIndex: index.loadIndex,
}));

import { accessFromRole } from "@/lib/access";
import { formatNaira } from "@/lib/money";
import { balanceChanges } from "@/server/business/collections/payments";
import {
  describeAdjustment,
  describeAllocate,
  describeConfirm,
  describePost,
  describePublish,
  describeRecalc,
  describeRemoveAdjustment,
  postReminders,
} from "@/server/capabilities/finance-card-previews";
import {
  EMAILS_RECEIPTS,
  WHT_ON_SCREEN,
  removalProblem,
  sameSuggestion,
} from "@/server/capabilities/finance-card-data";
import { findCapability } from "@/server/capabilities/registry";
import { LIRA_MONEY_CARDS, isCardCapability, type CardConfig } from "@/server/lira/cards";
import { FINANCE_CARDS, amountOf, invoiceNumbersOf, runFor } from "@/server/lira/finance-cards";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const ctx = { supabase: {}, organisationId: ORG, userId: "u1", role: "finance" } as never;
const BISI = "00000000-0000-4000-8000-0000000000b1";
const INDEX = {
  people: [
    { id: BISI, name: "Bisi Ade", staffId: "CS-0001", status: "active" },
    {
      id: "00000000-0000-4000-8000-0000000000b2",
      name: "Tunde Bakare",
      staffId: "CS-0002",
      status: "active",
    },
  ],
  departments: [],
  managers: [],
  sites: [],
  projects: [],
};

const card = (name: string): CardConfig => FINANCE_CARDS[name]!;
const prepare = (name: string, raw: Record<string, unknown>) => card(name).prepare!(ctx, raw);
const set = <K extends keyof Mock>(name: K, fn: Mock[K]) => {
  state.data[name] = fn as never;
};

beforeEach(() => {
  vi.clearAllMocks();
  state.data = financeDataMock() as never;
  index.loadIndex.mockResolvedValue(INDEX);
});

describe("role parity Finance: the cards", () => {
  it("are manager cards on the screen's own specs; the money ones are named", () => {
    expect(Object.keys(FINANCE_CARDS).sort()).toEqual([
      "invoices.post",
      "payments.allocate",
      "payments.confirm",
      "payroll.add_adjustment",
      "payroll.publish_payslips",
      "payroll.recalculate_run",
      "payroll.remove_adjustment",
      "reminders.pause",
      "reminders.resume",
    ]);
    for (const [name, config] of Object.entries(FINANCE_CARDS)) {
      const c = findCapability(name)!;
      expect(isCardCapability(c), name).toBe(true);
      expect(c.input, name).toBe(config.spec.schema);
      expect(c.kind === "money", name).toBe(LIRA_MONEY_CARDS.has(name));
      // One plan gives the preview, the pin and the write.
      expect(config.plan, name).toBeDefined();
    }
    for (const name of ["payroll.publish_payslips", "reminders.pause", "reminders.resume"]) {
      expect(findCapability(name)!.kind, name).toBe("write");
    }
  });

  it("keep the screen's roles: Finance posts, records payments and publishes; HR adjusts", () => {
    for (const name of [
      "invoices.post",
      "payments.confirm",
      "payments.allocate",
      "payroll.publish_payslips",
    ]) {
      expect(findCapability(name)!.roles, name).toContain("finance");
    }
    // Finding (role parity Finance): on screen only the run's preparers (owner, super admin, HR)
    // add or remove adjustments and recalculate; the cards keep exactly those roles.
    for (const name of [
      "payroll.add_adjustment",
      "payroll.remove_adjustment",
      "payroll.recalculate_run",
    ]) {
      expect(findCapability(name)!.roles, name).not.toContain("finance");
      expect(findCapability(name)!.roles, name).toContain("hr");
    }
  });

  it("never take an id from the model", () => {
    const ids: Record<string, string[]> = {
      "invoices.post": ["invoiceId", "expectedSha"],
      "payments.confirm": ["lineId", "clientId", "invoice1", "amount1", "wht1", "creditKept"],
      "payments.allocate": ["paymentId", "invoice1", "amount1", "wht1", "vat1"],
      "payroll.add_adjustment": ["runId", "workerId"],
      "payroll.remove_adjustment": ["adjustmentId"],
      "payroll.recalculate_run": ["runId"],
      "payroll.publish_payslips": ["runId"],
      "reminders.pause": ["clientId", "invoiceId"],
      "reminders.resume": ["clientId", "invoiceId"],
    };
    for (const [name, keys] of Object.entries(ids)) {
      for (const k of keys) {
        expect(card(name).refuse?.[k], `${name}: ${k}`).toBeTruthy();
        expect(Object.hasOwn(card(name).fields, k), `${name}: ${k}`).toBe(false);
      }
    }
  });

  it("are never the email, approval, release, bank file or bank-detail actions", () => {
    for (const name of [
      "invoices.post_and_send",
      "invoices.send",
      "credit_notes.send",
      "receipts.send",
      "payroll.approve_run",
      "payroll.return_run",
      "payroll.reverse_run",
      "payroll.release_run",
      "payroll.make_bank_file",
      "payout_matches.mark_paid_outside_file",
      "payments.keep_as_credit",
      "payments.reverse_allocation",
      "payments.apply_credit",
      "company_bank.request",
      "company_bank.withdraw",
      "bank_changes.decide",
    ]) {
      const c = findCapability(name);
      expect(c, name).toBeDefined();
      expect(c!.agent, name).toBe(false);
    }
  });
});

describe("what the person says", () => {
  it("reads amounts and invoice numbers the way a person writes them", () => {
    expect(amountOf("417,780")).toBe(FIN.credit);
    expect(amountOf("₦417,780.00")).toBe(FIN.credit);
    expect(amountOf("0")).toBeNull();
    expect(amountOf("lots")).toBeNull();
    expect(invoiceNumbersOf("INV-0414, inv 412 and INV/0413")).toEqual([
      "INV-0414",
      "INV-0412",
      "INV-0413",
    ]);
    expect(invoiceNumbersOf("INV-0414, the big one")).toContain("isn't an invoice number");
  });

  it("finds the pay run by the month it ends or its first day, else the only draft", async () => {
    expect(await runFor(ctx, "", "draft")).toEqual({ runId: FIN.run });
    expect(await runFor(ctx, "2026-12", "draft")).toEqual({ runId: FIN.run });
    expect(await runFor(ctx, "2026-11-20", "draft")).toEqual({ runId: FIN.run });
    expect(await runFor(ctx, "2027-01", "draft")).toContain("no draft regular pay run");
    expect(await runFor(ctx, "December", "draft")).toContain("YYYY-MM");
    set("loadRegularRuns", async () => [
      { id: FIN.run, periodStart: "2026-11-20", periodEnd: "2026-12-19" },
      { id: FIN.released, periodStart: "2026-10-20", periodEnd: "2026-11-19" },
    ]);
    expect(await runFor(ctx, "", "draft")).toContain("Say which pay period");
  });
});

describe("post an invoice", () => {
  it("finds the client's one draft and pins its stored hash; the issue date defaults to today", async () => {
    expect(await prepare("invoices.post", { client: "greenfield" })).toEqual({
      invoiceId: FIN.draft,
      expectedSha: FIN.draftSha,
      issueDate: FIN.today,
    });
    expect(
      await prepare("invoices.post", { client: "Greenfield Foods", issueDate: "2026-12-01" }),
    ).toMatchObject({ issueDate: "2026-12-01" });
  });

  it("refuses an unknown client, no draft, or several drafts without the month", async () => {
    expect(await prepare("invoices.post", { client: "Marina" })).toBe(
      "No client called Marina was found.",
    );
    set("loadClientDrafts", async () => []);
    expect(await prepare("invoices.post", { client: "Greenfield" })).toContain("has no draft");
    const two = [
      {
        id: FIN.draft,
        periodFrom: "2026-10-01",
        periodTo: "2026-10-31",
        inputsSha256: FIN.draftSha,
      },
      {
        id: FIN.invoice,
        periodFrom: "2026-11-01",
        periodTo: "2026-11-30",
        inputsSha256: "e".repeat(64),
      },
    ];
    set("loadClientDrafts", async () => two);
    expect(await prepare("invoices.post", { client: "Greenfield" })).toContain(
      "has 2 draft invoices",
    );
    expect(
      await prepare("invoices.post", { client: "Greenfield", period: "2026-11" }),
    ).toMatchObject({
      invoiceId: FIN.invoice,
      expectedSha: "e".repeat(64),
    });
    expect(await prepare("invoices.post", { client: "Greenfield", period: "Nov" })).toContain(
      "YYYY-MM",
    );
  });

  it("shows the golden INV-0414: lines, subtotal, VAT, WHT, total, due date and the account", () => {
    const shown = describePost({
      clientName: "Greenfield Foods",
      number: "INV-0414",
      issueDate: FIN.today,
      today: FIN.today,
      periodFrom: "2026-11-01",
      periodTo: "2026-11-30",
      draft: draft0414(),
      bank: { name: "Moniepoint", last4: "4321" },
      bankKnown: true,
      reminders: REMINDERS_ON,
    });
    const rows = Object.fromEntries(shown.changes.map((c) => [c.label, c.after]));
    expect(rows.Subtotal).toBe("₦396,000.00");
    expect(rows.Total).toBe("₦425,700.00");
    expect(rows["WHT the client may deduct"]).toBe("₦7,920.00");
    expect(Object.values(rows)).toContain("₦29,700.00");
    expect(rows["Pay into"]).toBe("Moniepoint account ending 4321");
    expect(rows.Due).toBe("3 Jan 2027");
    expect(rows["Sent to the client"]).toBe("Not sent now. Send it from the invoice yourself");
    // Due 3 Jan 2027 on 30-day terms: the company's first reminder goes 3 days before (M2).
    expect(rows["Payment reminders"]).toBe("On: first reminder around 31 Dec 2026");
    expect(shown.summary).toContain("Posts INV-0414 to Greenfield Foods today: ₦425,700.00");
    expect(shown.summary).toContain(
      "Not sent now. Your company's payment reminders will email the client, the first around 31 Dec 2026.",
    );
    expect(shown.summary).not.toContain("Nothing is emailed");
    // Never an account number: the bank and the last 4 digits only.
    expect(JSON.stringify(shown)).not.toMatch(/\d{10}/);
  });

  it("refuses with no bank account in force, or more lines than a card shows", () => {
    const base = {
      clientName: "Greenfield Foods",
      number: "INV-0414",
      issueDate: FIN.today,
      today: FIN.today,
      periodFrom: "2026-11-01",
      periodTo: "2026-11-30",
      bank: null,
      reminders: REMINDERS_ON,
    };
    expect(() => describePost({ ...base, draft: draft0414(), bankKnown: false })).toThrow(
      "no company bank account in force",
    );
    const many = {
      ...draft0414(),
      lines: Array.from({ length: 16 }, (_, i) => ({ description: `Line ${i}`, amountKobo: 100n })),
    } as never;
    expect(() => describePost({ ...base, draft: many, bankKnown: true })).toThrow("16 lines");
    // The largest card that is offered fits the card's 30 rows, every optional row included.
    const most = {
      ...draft0414(),
      lines: Array.from({ length: 15 }, (_, i) => ({ description: `Line ${i}`, amountKobo: 100n })),
      totals: { ...draft0414().totals, expectedVatWithheldKobo: 1n },
      heldOut: [{ workUnitIds: ["a"] }],
    } as never;
    const shown = describePost({ ...base, draft: most, bankKnown: true });
    expect(shown.changes.length).toBeLessThanOrEqual(30);
    expect(shown.changes.at(-1)?.label).toBe("Payment reminders");
  });

  it("says whether automatic payment reminders will email the client (review M2)", () => {
    const due = { dueDate: "2027-01-03", termsDays: 30 };
    expect(postReminders(REMINDERS_ON, due, FIN.today)).toEqual({
      row: "On: first reminder around 31 Dec 2026",
      sentence:
        "Your company's payment reminders will email the client, the first around 31 Dec 2026.",
    });
    // Short terms skip the early reminder: the first is a day past due.
    expect(
      postReminders(REMINDERS_ON, { dueDate: "2026-12-10", termsDays: 7 }, FIN.today).row,
    ).toBe("On: first reminder around 11 Dec 2026");
    // A back-dated invoice already past its first step goes with the next daily run.
    expect(
      postReminders(REMINDERS_ON, { dueDate: "2026-11-01", termsDays: 0 }, FIN.today).row,
    ).toBe("On: first reminder with the next daily run");
    expect(postReminders({ state: "paused" }, due, FIN.today)).toEqual({
      row: "Paused for this client",
      sentence: "Payment reminders are paused for this client.",
    });
    expect(postReminders({ state: "off" }, due, FIN.today).row).toBe("Off for your company");
    expect(
      postReminders(
        { state: "on", policy: { ...REMINDERS_ON.policy, enabled: false } },
        due,
        FIN.today,
      ).row,
    ).toBe("Off for your company");
  });
});

describe("record a client payment from a statement credit", () => {
  it("fills the form from Collections' suggestion, kobo for kobo", async () => {
    expect(await prepare("payments.confirm", { amount: "417,780", invoices: "INV-0414" })).toEqual({
      lineId: FIN.line,
      clientId: FIN.client,
      creditKept: "0.00",
      invoice1: FIN.invoice,
      amount1: "417780.00",
      wht1: "7920.00",
      vat1: "0.00",
    });
  });

  it("refuses other invoices than suggested, no suggestion, an unknown or ambiguous credit", async () => {
    expect(
      await prepare("payments.confirm", { amount: "417780", invoices: "INV-0414, INV-0412" }),
    ).toContain("only as the Money in page suggests it");
    expect(await prepare("payments.confirm", { amount: "417780", invoices: "INV-0412" })).toContain(
      "only as the Money in page suggests it",
    );
    expect(await prepare("payments.confirm", { amount: "1,000", invoices: "INV-0414" })).toContain(
      "No bank credit of ₦1,000.00",
    );
    set("loadWaitingCreditRefs", async () => [
      { id: FIN.line, valueDate: "2026-12-02", amountKobo: FIN.credit },
      { id: FIN.payment, valueDate: "2026-12-03", amountKobo: FIN.credit },
    ]);
    expect(await prepare("payments.confirm", { amount: "417780", invoices: "INV-0414" })).toContain(
      "Say the date",
    );
    expect(
      await prepare("payments.confirm", {
        amount: "417780",
        date: "2026-12-02",
        invoices: "INV-0414",
      }),
    ).toMatchObject({ lineId: FIN.line });
    set("loadProposal", async () => proposal({ allocations: null }));
    expect(
      await prepare("payments.confirm", {
        amount: "417780",
        date: "2026-12-02",
        invoices: "INV-0414",
      }),
    ).toContain("no invoice suggestion");
  });

  it("shows each invoice's balance before and after, from the golden figures", () => {
    const shown = describeConfirm({
      clientName: "Greenfield Foods",
      credit: { valueDate: "2026-12-02", amountKobo: FIN.credit },
      level: "exact",
      allocations: proposal().allocations!,
      creditKeptKobo: 0n,
      balances: new Map([[FIN.invoice, balance0414()]]),
      today: FIN.today,
    });
    const inv = shown.changes.find((c) => c.label === "INV-0414")!;
    expect(inv.before).toContain("₦425,700.00 due");
    expect(inv.after).toContain("₦0.00 due");
    expect(inv.after).toContain("₦7,920.00 WHT recorded");
    expect(shown.summary).toContain(
      "Records the ₦417,780.00 credit of 2 Dec 2026 as Greenfield Foods' payment of INV-0414, with ₦7,920.00 WHT recorded.",
    );
    // Offered only while receipt emails are off, and the receipt is recorded as off (M1).
    expect(shown.changes.at(-1)).toEqual({
      label: "Receipt",
      after:
        "Numbered and made as a PDF. Not emailed, now or later: your company's receipt emails are off",
    });
  });

  it("refuses a suggestion that doesn't add up to the credit, or more than an invoice owes", () => {
    expect(() =>
      describeConfirm({
        clientName: "Greenfield Foods",
        credit: { valueDate: "2026-12-02", amountKobo: FIN.credit + 1n },
        level: "exact",
        allocations: proposal().allocations!,
        creditKeptKobo: 0n,
        balances: new Map([[FIN.invoice, balance0414()]]),
        today: FIN.today,
      }),
    ).toThrow("Decide it on Money in");
    expect(() =>
      balanceChanges(
        [{ invoiceId: FIN.invoice, amountKobo: FIN.total, whtKobo: 1n, vatWithheldKobo: 0n }],
        new Map([[FIN.invoice, balance0414()]]),
        FIN.today,
        1n,
      ),
    ).toThrow("more than INV-0414 still owes");
  });

  it("compares the stored input with the suggestion kobo for kobo", () => {
    const p = proposal();
    const data = { clientId: FIN.client, creditKeptKobo: 0n, allocations: p.allocations! };
    expect(sameSuggestion(p, data)).toBe(true);
    expect(
      sameSuggestion(p, {
        ...data,
        allocations: [{ ...p.allocations![0]!, whtKobo: FIN.wht - 1n }],
      }),
    ).toBe(false);
    expect(sameSuggestion(p, { ...data, creditKeptKobo: 1n })).toBe(false);
    expect(sameSuggestion(p, { ...data, clientId: null })).toBe(false);
  });

  it("is refused when the company emails receipts to clients (Lira sends no client email)", async () => {
    const real = await vi.importActual<typeof import("@/server/capabilities/finance-card-data")>(
      "@/server/capabilities/finance-card-data",
    );
    const supabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { auto_email_receipts: true }, error: null }),
          }),
        }),
      }),
    };
    await expect(
      real.planConfirmCard({ supabase, organisationId: ORG } as never, {
        lineId: FIN.line,
        clientId: FIN.client,
        creditKeptKobo: 0n,
        allocations: proposal().allocations!,
      }),
    ).rejects.toThrow(EMAILS_RECEIPTS);
  });
});

describe("allocate a payment to a posted invoice", () => {
  it("allocates the lesser of what is left and what the invoice owes, cash only", async () => {
    expect(
      await prepare("payments.allocate", { client: "Greenfield", invoice: "INV-0414" }),
    ).toEqual({
      paymentId: FIN.payment,
      creditKept: "0",
      invoice1: FIN.invoice,
      amount1: "100000.00",
      wht1: "0",
      vat1: "0",
    });
    set("loadBalances", async () => ({
      today: FIN.today,
      balances: [balance0414({ paidKobo: FIN.total - nairaToKobo(30000) })],
    }));
    expect(
      await prepare("payments.allocate", { client: "Greenfield", invoice: "INV-0414" }),
    ).toMatchObject({ amount1: "30000.00" });
    expect(
      await prepare("payments.allocate", {
        client: "Greenfield",
        invoice: "INV-0414",
        amount: "40000",
      }),
    ).toContain("owes ₦30,000.00");
  });

  it("refuses more than is left, an invoice of another client, or several payments", async () => {
    expect(
      await prepare("payments.allocate", {
        client: "Greenfield",
        invoice: "INV-0414",
        amount: "200,000",
      }),
    ).toContain("Only ₦100,000.00 is left");
    set("loadPostedByNumber", async () => [
      { id: FIN.invoice, number: "INV-0414", clientId: "00000000-0000-4000-8000-0000000000c9" },
    ]);
    expect(
      await prepare("payments.allocate", { client: "Greenfield", invoice: "INV-0414" }),
    ).toContain("isn't a posted invoice of Greenfield Foods");
    set("loadPaymentsToAllocate", async () => [
      payment(),
      payment({ id: FIN.line, valueDate: "2026-11-29" }),
    ]);
    expect(
      await prepare("payments.allocate", { client: "Greenfield", invoice: "INV-0414" }),
    ).toContain("2 payments with money left");
  });

  it("shows the money left on the payment and the invoice's balance before and after", () => {
    const shown = describeAllocate({
      clientName: "Greenfield Foods",
      payment: payment(),
      allocation: {
        invoiceId: FIN.invoice,
        amountKobo: nairaToKobo(60000),
        whtKobo: 0n,
        vatWithheldKobo: 0n,
      },
      balances: new Map([
        [
          FIN.invoice,
          balance0414({ paidKobo: FIN.credit - nairaToKobo(100000), whtRecordedKobo: FIN.wht }),
        ],
      ]),
      today: FIN.today,
    });
    expect(shown.changes[1]).toEqual({
      label: "Payment left to allocate",
      before: "₦100,000.00",
      after: "₦40,000.00",
    });
    const inv = shown.changes.find((c) => c.label === "INV-0414")!;
    expect(inv.before).toContain("₦100,000.00 due");
    expect(inv.after).toContain("₦40,000.00 due");
  });

  it("refuses WHT or VAT withheld and more than one invoice before reading anything", async () => {
    const real = await vi.importActual<typeof import("@/server/capabilities/finance-card-data")>(
      "@/server/capabilities/finance-card-data",
    );
    const noDb = { supabase: null, organisationId: ORG } as never;
    const one = { invoiceId: FIN.invoice, amountKobo: 100n, whtKobo: 0n, vatWithheldKobo: 0n };
    await expect(
      real.planAllocateCard(noDb, {
        paymentId: FIN.payment,
        creditKeptKobo: 0n,
        allocations: [{ ...one, whtKobo: 1n }],
      }),
    ).rejects.toThrow(WHT_ON_SCREEN);
    await expect(
      real.planAllocateCard(noDb, {
        paymentId: FIN.payment,
        creditKeptKobo: 0n,
        allocations: [one, one],
      }),
    ).rejects.toThrow("one invoice at a time");
  });
});

describe("payroll: the regular draft", () => {
  it("adds an item for a worker found by name, with the screen's checkbox values", async () => {
    expect(
      await prepare("payroll.add_adjustment", {
        worker: "bisi ade",
        kind: "earning",
        label: "Night allowance",
        amount: "₦5,000",
        instalments: "3",
        pensionable: "on",
        regular: "on",
        reason: "Covered extra nights",
      }),
    ).toEqual({
      runId: FIN.run,
      workerId: BISI,
      kind: "earning",
      label: "Night allowance",
      amount: "5,000",
      instalments: "3",
      pensionable: "on",
      regular: "on",
      deductionBasis: "",
      reason: "Covered extra nights",
    });
    expect(
      await prepare("payroll.add_adjustment", {
        worker: "Bisi Ade",
        kind: "deduction",
        label: "Loan",
        amount: "1000",
      }),
    ).toContain("Say why");
    expect(
      await prepare("payroll.add_adjustment", {
        worker: "Nobody Here",
        kind: "deduction",
        label: "Loan",
        amount: "1000",
        reason: "x",
      }),
    ).toEqual(expect.any(String));
  });

  it("removes one item by its name; never a final-pay item or a correction", async () => {
    expect(
      await prepare("payroll.remove_adjustment", {
        worker: "Bisi Ade",
        item: "TRANSPORT",
        reason: "Paid in cash",
      }),
    ).toEqual({ adjustmentId: FIN.adjustment, reason: "Paid in cash" });
    expect(
      await prepare("payroll.remove_adjustment", {
        worker: "Bisi Ade",
        item: "Bonus",
        reason: "x",
      }),
    ).toContain("no item called Bonus");
    expect(removalProblem({ finalPayItemId: "x", correctsPayslipId: null })).toContain("final-pay");
    expect(removalProblem({ finalPayItemId: null, correctsPayslipId: "x" })).toContain(
      "earlier payslip",
    );
    expect(removalProblem({ finalPayItemId: null, correctsPayslipId: null })).toBeNull();
  });

  it("shows net pay before and after on the card, and never tells the model", () => {
    const shown = describeAdjustment({
      run: RUN_REF,
      worker: { name: "Musa Ibrahim", staffId: "CS-0009" },
      kind: "earning",
      label: "Night allowance",
      amountKobo: nairaToKobo(5000),
      instalments: 1,
      pensionable: true,
      regular: false,
      reason: "Covered extra nights",
      netBefore: nairaToKobo(104740),
      netAfter: nairaToKobo(109740),
    });
    expect(shown.changes.at(-1)).toEqual({
      label: "Net pay",
      before: "₦104,740.00",
      after: "₦109,740.00",
    });
    const forModel = card("payroll.add_adjustment").forModel!({}, shown, { role: "hr" });
    expect(forModel).not.toContain("104,740");
    expect(forModel).not.toContain("109,740");
    expect(forModel).toContain("Night allowance");
    // Built from the card's named rows, never from the summary (security review L2).
    expect(forModel).toBe(
      `Adds an earning (Night allowance: ₦5,000.00) to the pay of Musa Ibrahim (CS-0009) on ${shown.changes[0]!.after}. The run is worked out again; the card shows the result.`,
    );
    const removed = describeRemoveAdjustment({
      run: RUN_REF,
      worker: { name: "Musa Ibrahim", staffId: "CS-0009" },
      kind: "deduction",
      label: "Uniform",
      amountKobo: nairaToKobo(2000),
      reason: "Charged twice",
      netBefore: nairaToKobo(104740),
      netAfter: nairaToKobo(106740),
    });
    const saidRemoved = card("payroll.remove_adjustment").forModel!({}, removed, { role: "hr" });
    expect(saidRemoved).toContain("Removes a deduction (Uniform: ₦2,000.00)");
    expect(saidRemoved).not.toMatch(/104,740|106,740/);
    expect(() =>
      describeAdjustment({
        run: RUN_REF,
        worker: { name: "Musa Ibrahim", staffId: null },
        kind: "earning",
        label: "x",
        amountKobo: 1n,
        instalments: 1,
        pensionable: false,
        regular: false,
        reason: "x",
        netBefore: null,
        netAfter: null,
      }),
    ).toThrow("can't be worked out");
  });

  it("recalculates with the golden October totals shown", () => {
    const t = GOLDEN.totals;
    const shown = describeRecalc({
      run: RUN_REF,
      before: null,
      after: {
        workerCount: 8,
        grossKobo: nairaToKobo(t.gross!),
        payeKobo: nairaToKobo(t.paye!),
        pensionEmployeeKobo: nairaToKobo(t.pension_employee!),
        netKobo: nairaToKobo(t.net!),
        employerCostKobo: nairaToKobo(t.employer_cost!),
      } as never,
      inputsChanged: true,
      anomalies: 1,
      blocking: 0,
    });
    const rows = Object.fromEntries(shown.changes.map((c) => [c.label, c.after]));
    expect(rows["Gross pay"]).toBe("₦870,000.00");
    expect(rows.PAYE).toBe("₦55,150.00");
    expect(rows["Net pay"]).toBe(formatNaira(nairaToKobo(745250)));
    expect(rows["Employer cost"]).toBe("₦974,400.00");
    expect(rows.Problems).toBe("0 to fix, 1 to check");
    // The model hears pay totals only for someone who sees pay on screen (security review L3).
    const forModel = card("payroll.recalculate_run").forModel!;
    expect(forModel({}, shown, { role: "hr" })).toBe(shown.summary);
    expect(forModel({}, shown, { role: "owner" })).toBe(shown.summary);
    const blind = forModel({}, shown, {
      role: "hr",
      access: { ...accessFromRole("hr"), areas: new Set(["people"]) } as never,
    });
    expect(blind).not.toContain("₦");
    expect(blind).toContain("for 8 workers");
    expect(blind).toContain("problems: 0 to fix, 1 to check");
    expect(blind).toContain("The totals before and after are on the card.");
  });
});

describe("publish payslips", () => {
  it("finds the latest released run and refuses a run not released", async () => {
    expect(await prepare("payroll.publish_payslips", {})).toEqual({ runId: FIN.released });
    expect(await prepare("payroll.publish_payslips", { period: "2026-11" })).toEqual({
      runId: FIN.released,
    });
    const run = {
      ...RUN_REF,
      status: "approved",
      payDate: "2026-12-28",
    };
    expect(() => describePublish({ run, payslips: 8, made: 0 })).toThrow(
      "once the run is released",
    );
    const shown = describePublish({ run: { ...run, status: "released" }, payslips: 8, made: 5 });
    expect(shown.changes[1]).toEqual({ label: "Payslip PDFs", before: "5 of 8", after: "8 of 8" });
    expect(shown.summary).toContain("3 PDFs still to make of 8");
  });
});

describe("payment reminders", () => {
  it("pause needs a reason; an invoice must be the client's posted invoice", async () => {
    expect(await prepare("reminders.pause", { client: "Greenfield" })).toContain("Say why");
    expect(
      await prepare("reminders.pause", {
        client: "Greenfield",
        invoice: "INV-0414",
        reason: "Paying on the 10th",
      }),
    ).toEqual({ clientId: FIN.client, invoiceId: FIN.invoice, reason: "Paying on the 10th" });
    expect(await prepare("reminders.resume", { client: "Greenfield" })).toEqual({
      clientId: FIN.client,
    });
    expect(
      await prepare("reminders.resume", { client: "Greenfield", invoice: "INV-0999" }),
    ).toContain("isn't a posted invoice of Greenfield Foods");
  });
});
