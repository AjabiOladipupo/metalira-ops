/**
 * FP.5: deposits and the final invoice (src/lib/billing/deposits.ts, drafts, totals and credit
 * notes; docs/RULES_NIGERIA.md "Accountant's answers (4 Dec 2026)" answers 4 to 8).
 * - A deposit invoice has one line, "Advance Deposit for <service>", VAT on it and WHT on its
 *   amount before VAT (answers 5 and 8).
 * - A final invoice deducting the whole deposit charges, with the deposit, exactly the gross
 *   sum's VAT and WHT to the kobo; its own VAT is on the balance (answer 4), within a kobo of
 *   rounding where the kobo goes to keep the pair exact.
 * - Partial deductions, over-deductions, a different VAT, an unregistered company (no VAT on
 *   either invoice) and the money-received search (answer 7).
 * - Credit notes: a deposit is credited only up to what no final invoice deducts, and a
 *   deduction is given back only in full by a note that clears the final invoice (answer 6).
 * The golden fixtures are used as they are (never changed).
 */
import { describe, expect, it } from "vitest";

import { composeCreditNote, type CreditableInvoice } from "@/lib/billing/credit-notes";
import {
  deductionFigures,
  depositAmount,
  depositDescription,
  depositFromReceived,
  DepositError,
  finalInvoiceSummary,
  preVatFromGross,
  type DepositFacts,
} from "@/lib/billing/deposits";
import {
  computeDraft,
  draftCanonicalText,
  draftPayload,
  type DepositRecord,
  type DraftInputs,
  type ManualLineRecord,
} from "@/lib/billing/drafts";
import { applyBps, type Kobo } from "@/lib/money";

import { goldenInputs, IDS } from "./golden-unbilled";

const OCTOBER = { from: "2026-10-01", to: "2026-10-31" };
const ISSUE = "2026-10-31";
const DEPOSIT_DAY = { from: "2026-09-15", to: "2026-09-15" };

function draftInputs(over: Partial<DraftInputs> = {}): DraftInputs {
  const golden = goldenInputs();
  return {
    ...golden,
    vat: { ...golden.vat, registered: true, registeredFrom: "2026-01-01" },
    vatRateFound: true,
    vatReference: null,
    posting: {
      hasTin: true,
      supplierName: "Adebayo Facility Services Ltd",
      billingContacts: 1,
      opsContacts: 0,
      termsDays: 30,
      bankKnown: true,
      bankName: "GTBank",
      bankLast4: "4410",
      latestIssueDate: null,
      nextNumber: 412,
    },
    ...over,
  };
}

function record(amountKobo: Kobo, over: Partial<DepositRecord> = {}): DepositRecord {
  return {
    service: "Facility management, October 2026",
    amountKobo,
    serviceType: "services",
    whtRateBps: 200,
    baseKobo: null,
    percentBps: null,
    paidOn: null,
    statementLineId: null,
    ...over,
  };
}

function depositDraft(amountKobo: Kobo, inputs = draftInputs(), over: Partial<DepositRecord> = {}) {
  return computeDraft(inputs, {
    contractId: IDS.cContract,
    period: DEPOSIT_DAY,
    issueDate: DEPOSIT_DAY.to,
    deposit: record(amountKobo, over),
  });
}

/** The posted deposit as private.deposit_facts gives it, nothing used yet. */
function factsOf(
  d: ReturnType<typeof depositDraft>,
  used: Partial<DepositFacts> = {},
): DepositFacts {
  const line = d.lines[0]!;
  return {
    invoiceId: "dddddddd-0000-4000-8000-000000000001",
    number: "INV-0400",
    contractId: IDS.cContract,
    issueDate: DEPOSIT_DAY.to,
    service: "Facility management, October 2026",
    amountKobo: line.amountKobo,
    whtRateBps: line.whtRateBps,
    whtKobo: line.expectedWhtKobo,
    vatKobo: d.totals.vatKobo,
    serviceType: line.serviceType,
    vatTreatment: d.vatTreatment,
    vatRateBps: draftInputs().vat.rateBps,
    availableKobo: line.amountKobo,
    vatLeftKobo: d.totals.vatKobo,
    whtLeftKobo: line.expectedWhtKobo,
    clientDeductsWht: draftInputs().contracts.find((c) => c.id === IDS.cContract)!.clientTax
      .deductsWht,
    clientWithholdsVat: draftInputs().contracts.find((c) => c.id === IDS.cContract)!.clientTax
      .withholdsVat,
    // Paid in full (review M2): every part of it may be deducted.
    paidKobo: line.amountKobo,
    deductibleKobo: line.amountKobo,
    ...used,
  };
}

function finalDraft(
  facts: DepositFacts[],
  deductions: { depositInvoiceId: string; amountKobo: Kobo }[],
  manual: ManualLineRecord[] = [],
  inputs = draftInputs(),
) {
  return computeDraft(
    { ...inputs, deposits: facts },
    {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
      manualLines: manual,
      deductions,
    },
  );
}

describe("the deposit invoice (answers 5 and 8)", () => {
  it("has one line, Advance Deposit for the service, VAT on it and WHT on its amount before VAT", () => {
    const d = depositDraft(29_875_000n);
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]).toMatchObject({
      kind: "deposit",
      description: "Advance Deposit for Facility management, October 2026",
      amountKobo: 29_875_000n,
      expectedWhtKobo: 597_500n,
    });
    expect(d.totals.vatKobo).toBe(2_240_625n);
    expect(d.totals.totalKobo).toBe(32_115_625n);
    expect(d.totals.expectedWhtKobo).toBe(597_500n);
    // No work on a deposit: nothing from October's Work Units.
    expect(d.heldOut).toEqual([]);
    expect(depositDescription("  Site  survey ")).toBe("Advance Deposit for Site survey");
  });

  it("works a percentage out once, half up", () => {
    expect(depositAmount({ kind: "percent", baseKobo: 59_750_000n, percentBps: 5000 })).toBe(
      29_875_000n,
    );
    // 33.33% of ₦1,000.01 = 33,330.33 kobo: 33,330.
    expect(depositAmount({ kind: "percent", baseKobo: 100_001n, percentBps: 3333 })).toBe(33_330n);
    // 12.5% of 7 kobo = 0.875: 1 kobo.
    expect(depositAmount({ kind: "percent", baseKobo: 7n, percentBps: 1250 })).toBe(1n);
    expect(() => depositAmount({ kind: "percent", baseKobo: 1n, percentBps: 1 })).toThrow(
      DepositError,
    );
    expect(() => depositAmount({ kind: "amount", amountKobo: 0n })).toThrow(DepositError);
    expect(() => depositAmount({ kind: "percent", baseKobo: 100n, percentBps: 10_001 })).toThrow(
      DepositError,
    );
  });

  it("puts its header and line in the payload, and its own figures in the hash", () => {
    const d = depositDraft(29_875_000n, draftInputs(), {
      baseKobo: 59_750_000n,
      percentBps: 5000,
    });
    const p = draftPayload(d, draftInputs(), "a".repeat(64), null) as unknown as Record<
      string,
      unknown
    > & { lines: Record<string, unknown>[] };
    expect(p).toMatchObject({
      kind: "deposit",
      deposit_service: "Facility management, October 2026",
      deposit_base_kobo: "59750000",
      deposit_percent_bps: "5000",
      deposit_paid_on: null,
    });
    expect(p.lines[0]).toMatchObject({ kind: "deposit", amount_kobo: "29875000" });
    const other = depositDraft(29_875_001n);
    expect(draftCanonicalText(other.canonical)).not.toBe(draftCanonicalText(d.canonical));
  });

  it("leaves a regular draft's hash as it was (no deposit keys)", () => {
    const d = computeDraft(draftInputs(), {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    const text = draftCanonicalText(d.canonical);
    expect(text).not.toContain("deposit");
    expect(text).not.toContain("deductions");
    expect(d.deposit).toBeNull();
    expect(d.deductions).toEqual([]);
  });
});

describe("the final invoice (answers 4 and 5)", () => {
  it("50% deposit + final = the gross sum's VAT, WHT and total, to the kobo", () => {
    const dep = depositDraft(29_875_000n);
    const facts = factsOf(dep);
    const fin = finalDraft(
      [facts],
      [{ depositInvoiceId: facts.invoiceId, amountKobo: 29_875_000n }],
    );
    const gross = computeDraft(draftInputs(), {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    expect(fin.totals.subtotalKobo).toBe(29_875_000n);
    expect(fin.totals.vatKobo).toBe(2_240_625n);
    expect(dep.totals.vatKobo + fin.totals.vatKobo).toBe(gross.totals.vatKobo);
    expect(dep.totals.expectedWhtKobo + fin.totals.expectedWhtKobo).toBe(
      gross.totals.expectedWhtKobo,
    );
    expect(dep.totals.totalKobo + fin.totals.totalKobo).toBe(gross.totals.totalKobo);
    const line = fin.lines.at(-1)!;
    expect(line).toMatchObject({
      kind: "deposit_deduction",
      description: "Less: deposit, INV-0400",
      amountKobo: -29_875_000n,
      expectedWhtKobo: -597_500n,
    });
    expect(finalInvoiceSummary(fin.lines)).toEqual({
      grossKobo: 59_750_000n,
      deposits: [{ number: "INV-0400", amountKobo: 29_875_000n, vatKobo: 2_240_625n }],
      depositsKobo: 29_875_000n,
      depositsVatKobo: 2_240_625n,
      balanceKobo: 29_875_000n,
    });
  });

  it("keeps the pair exact at a rounding edge, a kobo off VAT on the balance alone", () => {
    // A 6 kobo deposit: VAT 0.45 → 0. Gross 20 kobo: VAT 1.5 → 2. VAT on the 14 kobo balance
    // alone would be 1.05 → 1; the final charges 2 so that 0 + 2 = the gross sum's 2.
    const tiny = draftInputs({ units: [] });
    const dep = depositDraft(6n, tiny);
    expect(dep.totals.vatKobo).toBe(0n);
    const facts = factsOf(dep);
    const manual: ManualLineRecord = {
      description: "Survey",
      quantity: 1,
      unitRateKobo: 20n,
      serviceType: "services",
      whtRateBps: 200,
      reason: "Agreed scope",
      disbursement: false,
    };
    const fin = finalDraft(
      [facts],
      [{ depositInvoiceId: facts.invoiceId, amountKobo: 6n }],
      [manual],
      tiny,
    );
    expect(fin.totals.subtotalKobo).toBe(14n);
    expect(fin.totals.vatKobo).toBe(2n);
    expect(applyBps(14n, 750)).toBe(1n);
    expect(dep.totals.vatKobo + fin.totals.vatKobo).toBe(applyBps(20n, 750));
    // WHT: 0.12 → 0 on the deposit, 0.4 → 0 on the gross, so 0 on the final.
    expect(dep.totals.expectedWhtKobo + fin.totals.expectedWhtKobo).toBe(applyBps(20n, 200));
  });

  it("deducts part of a deposit at its own rates, never more than it has left", () => {
    const facts = factsOf(depositDraft(29_875_000n));
    expect(deductionFigures(facts, 10_000_000n)).toEqual({
      vatKobo: -750_000n,
      whtKobo: -200_000n,
    });
    // What is left after that part: the rest takes exactly the VAT and WHT left.
    const rest = {
      ...facts,
      availableKobo: 19_875_000n,
      vatLeftKobo: 1_490_625n,
      whtLeftKobo: 397_500n,
    };
    expect(deductionFigures(rest, 19_875_000n)).toEqual({
      vatKobo: -1_490_625n,
      whtKobo: -397_500n,
    });
    expect(() => deductionFigures(rest, 19_875_001n)).toThrow(DepositError);
    expect(() => deductionFigures(rest, 0n)).toThrow(DepositError);
    // A part whose VAT rounds past what is left takes only what is left.
    const odd = { ...facts, availableKobo: 3n, vatLeftKobo: 0n, whtLeftKobo: 0n };
    expect(deductionFigures(odd, 2n)).toEqual({ vatKobo: 0n, whtKobo: 0n });
  });

  it("refuses a deduction bigger than the invoice, on another contract, with other VAT, or twice", () => {
    const facts = factsOf(depositDraft(29_875_000n));
    const big = { ...facts, amountKobo: 70_000_000n, availableKobo: 70_000_000n };
    expect(() =>
      finalDraft([big], [{ depositInvoiceId: big.invoiceId, amountKobo: 70_000_000n }]),
    ).toThrow(DepositError);
    const elsewhere = { ...facts, contractId: IDS.mContract };
    expect(() =>
      finalDraft([elsewhere], [{ depositInvoiceId: facts.invoiceId, amountKobo: 1n }]),
    ).toThrow(/own contract/);
    const otherRate = { ...facts, vatRateBps: 1000 };
    expect(() =>
      finalDraft([otherRate], [{ depositInvoiceId: facts.invoiceId, amountKobo: 1n }]),
    ).toThrow(/different VAT/);
    const used = { ...facts, availableKobo: 0n, vatLeftKobo: 0n, whtLeftKobo: 0n };
    expect(() =>
      finalDraft([used], [{ depositInvoiceId: facts.invoiceId, amountKobo: 1n }]),
    ).toThrow(/Nothing is left/);
    expect(() =>
      finalDraft(
        [facts],
        [
          { depositInvoiceId: facts.invoiceId, amountKobo: 1n },
          { depositInvoiceId: facts.invoiceId, amountKobo: 1n },
        ],
      ),
    ).toThrow(/once/);
    expect(() => finalDraft([], [{ depositInvoiceId: facts.invoiceId, amountKobo: 1n }])).toThrow(
      DepositError,
    );
  });

  it("puts the deduction's deposit and VAT share in the payload and the hash", () => {
    const facts = factsOf(depositDraft(29_875_000n));
    const fin = finalDraft(
      [facts],
      [{ depositInvoiceId: facts.invoiceId, amountKobo: 10_000_000n }],
    );
    const p = draftPayload(fin, draftInputs(), "a".repeat(64), null) as unknown as {
      kind: string;
      lines: Record<string, unknown>[];
    };
    expect(p.kind).toBe("regular");
    expect(p.lines.at(-1)).toMatchObject({
      kind: "deposit_deduction",
      amount_kobo: "-10000000",
      unit_rate_kobo: "-10000000",
      expected_wht_kobo: "-200000",
      deposit_invoice_id: facts.invoiceId,
      deduction_vat_kobo: "-750000",
    });
    // Another invoice using the deposit meanwhile changes what is left: the draft goes stale.
    const after = finalDraft(
      [{ ...facts, availableKobo: 20_000_000n, vatLeftKobo: 1_500_000n, whtLeftKobo: 400_000n }],
      [{ depositInvoiceId: facts.invoiceId, amountKobo: 10_000_000n }],
    );
    expect(draftCanonicalText(after.canonical)).not.toBe(draftCanonicalText(fin.canonical));
  });

  it("shows no VAT on either invoice for a company that isn't VAT registered", () => {
    const golden = goldenInputs();
    const unregistered = draftInputs({ vat: { ...golden.vat, registered: false } });
    const dep = depositDraft(29_875_000n, unregistered);
    expect(dep.vatTreatment).toBe("not_registered");
    expect(dep.totals.vatKobo).toBe(0n);
    const facts = factsOf(dep);
    const fin = finalDraft(
      [facts],
      [{ depositInvoiceId: facts.invoiceId, amountKobo: 10_000_000n }],
      [],
      unregistered,
    );
    expect(fin.totals.vatKobo).toBe(0n);
    expect(fin.totals.subtotalKobo).toBe(49_750_000n);
    expect(fin.totals.expectedWhtKobo).toBe(1_195_000n - 200_000n);
  });
});

describe("a deposit paid by transfer (answer 7)", () => {
  it("finds the deposit before VAT from the money received", () => {
    expect(preVatFromGross(10_750_000n, 750)).toBe(10_000_000n);
    // ₦100.00 received: the largest amount whose total with VAT is at most 10,000 kobo.
    const a = preVatFromGross(10_000n, 750);
    expect(a + applyBps(a, 750)).toBeLessThanOrEqual(10_000n);
    expect(a + 1n + applyBps(a + 1n, 750)).toBeGreaterThan(10_000n);
    expect(() => preVatFromGross(0n, 750)).toThrow(DepositError);
  });

  it("searches the client's expected receipt, net of WHT and VAT withheld", () => {
    const lessWht = (a: Kobo) => a + applyBps(a, 750) - applyBps(a, 500);
    expect(depositFromReceived(10_250_000n, lessWht)).toEqual({
      amountKobo: 10_000_000n,
      exact: true,
    });
    const lessBoth = (a: Kobo) => a - applyBps(a, 500);
    expect(depositFromReceived(9_500_000n, lessBoth)).toEqual({
      amountKobo: 10_000_000n,
      exact: true,
    });
    // ₦1.00 with VAT: 93 + 7 = 100 kobo exactly.
    const full = (a: Kobo) => a + applyBps(a, 750);
    expect(depositFromReceived(100n, full)).toEqual({ amountKobo: 93n, exact: true });
    // Otherwise the largest amount that fits; the kobo over stay as the client's credit.
    const r = depositFromReceived(1_001n, full);
    expect(full(r.amountKobo)).toBeLessThanOrEqual(1_001n);
    expect(full(r.amountKobo + 1n)).toBeGreaterThan(1_001n);
    expect(() => depositFromReceived(0n, full)).toThrow(DepositError);
  });
});

describe("credit notes (answer 6)", () => {
  const deposit: CreditableInvoice = {
    vatTreatment: "standard",
    vatRateBps: 750,
    vatKobo: 2_240_625n,
    expectedWhtKobo: 597_500n,
    clientDeductsWht: "expected",
    clientWithholdsVat: false,
    creditedVatKobo: 0n,
    creditedWhtKobo: 0n,
    depositAvailableKobo: 19_875_000n,
    lines: [
      {
        id: "11111111-0000-4000-8000-000000000001",
        position: 1,
        kind: "deposit",
        description: "Advance Deposit for Facility management",
        amountKobo: 29_875_000n,
        expectedWhtKobo: 597_500n,
        whtRateBps: 200,
        vatable: true,
        creditedKobo: 0n,
        creditedWhtKobo: 0n,
      },
    ],
  };

  it("credits a deposit only up to what no final invoice deducts", () => {
    const ok = composeCreditNote(deposit, [
      { lineId: deposit.lines[0]!.id, amountKobo: 19_875_000n, billAgain: false },
    ]);
    expect(ok.subtotalKobo).toBe(-19_875_000n);
    expect(ok.vatKobo).toBe(-1_490_625n);
    expect(() =>
      composeCreditNote(deposit, [
        { lineId: deposit.lines[0]!.id, amountKobo: 19_875_001n, billAgain: false },
      ]),
    ).toThrow();
  });

  const final: CreditableInvoice = {
    vatTreatment: "standard",
    vatRateBps: 750,
    vatKobo: 2_240_625n,
    expectedWhtKobo: 597_500n,
    clientDeductsWht: "expected",
    clientWithholdsVat: false,
    creditedVatKobo: 0n,
    creditedWhtKobo: 0n,
    lines: [
      {
        id: "22222222-0000-4000-8000-000000000001",
        position: 1,
        kind: "work",
        description: "Guarding",
        amountKobo: 59_750_000n,
        expectedWhtKobo: 1_195_000n,
        whtRateBps: 200,
        vatable: true,
        creditedKobo: 0n,
        creditedWhtKobo: 0n,
      },
      {
        id: "22222222-0000-4000-8000-000000000002",
        position: 2,
        kind: "deposit_deduction",
        description: "Less: deposit, INV-0400",
        amountKobo: -29_875_000n,
        expectedWhtKobo: -597_500n,
        whtRateBps: 200,
        vatable: true,
        creditedKobo: 0n,
        creditedWhtKobo: 0n,
      },
    ],
  };

  it("gives a deduction back only in full, with the rest of the final invoice", () => {
    const whole = composeCreditNote(final, [
      { lineId: final.lines[0]!.id, billAgain: false },
      { lineId: final.lines[1]!.id, billAgain: false },
    ]);
    expect(whole.clearsInvoice).toBe(true);
    expect(whole.subtotalKobo).toBe(-29_875_000n);
    expect(whole.vatKobo).toBe(-2_240_625n);
    expect(whole.expectedWhtKobo).toBe(-597_500n);
    expect(whole.lines[1]!.amountKobo).toBe(29_875_000n);
    // The deduction alone, or part of the work alone below the deduction, is refused.
    expect(() =>
      composeCreditNote(final, [{ lineId: final.lines[1]!.id, billAgain: false }]),
    ).toThrow();
    expect(() =>
      composeCreditNote(final, [
        { lineId: final.lines[0]!.id, amountKobo: 40_000_000n, billAgain: false },
      ]),
    ).toThrow();
    expect(() =>
      composeCreditNote(final, [
        { lineId: final.lines[0]!.id, billAgain: false },
        { lineId: final.lines[1]!.id, billAgain: true },
      ]),
    ).toThrow();
  });

  it("still credits part of the work while the balance stays above the deduction", () => {
    const part = composeCreditNote(final, [
      { lineId: final.lines[0]!.id, amountKobo: 10_000_000n, billAgain: false },
    ]);
    expect(part.subtotalKobo).toBe(-10_000_000n);
    expect(part.vatKobo).toBe(-750_000n);
  });
});
