/**
 * Slice 6.0: the VAT template and wording equal docs/RULES_NIGERIA.md (the doc is read here, as
 * tests/unit/payroll/rule-set.test.ts reads it), the WHT defaults follow the accountant's answers,
 * and the invoice's VAT treatment resolves from the company's registration and the contract.
 * The database's private.vat_rate_template() is compared with VAT_RATE_V1 in
 * tests/rls/billing-engine.test.ts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { DEFAULT_WHT_BPS } from "@/lib/rate-cards";
import {
  EXEMPT_WORDING,
  SMALL_BUSINESS_FOOTER,
  SMALL_BUSINESS_FOOTER_V1,
  VAT_RATE_V1,
  ZERO_RATED_WORDING,
  formatVatRate,
  isVatRegisteredOn,
  printedSmallBusinessFooter,
  resolveVatTreatment,
  showsVatLine,
  vatRateInForce,
  vatWording,
} from "@/lib/billing/vat";

const doc = readFileSync(path.join(process.cwd(), "docs", "RULES_NIGERIA.md"), "utf8").replace(
  /\r\n/g,
  "\n",
);

function section(heading: string): string {
  const start = doc.indexOf(heading);
  expect(start, heading).toBeGreaterThan(-1);
  const rest = doc.slice(start + heading.length);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
}

describe("VAT_RATE_V1 equals docs/RULES_NIGERIA.md", () => {
  it("7.5% from 1 Jan 2026", () => {
    expect(section("## Invoicing")).toContain("VAT 7.5% on taxable services");
    const accountant = section("## Accountant's answers on VAT, WHT and records");
    expect(accountant).toContain("**Rate.** 7.5% from 1 Jan 2026");
    expect(VAT_RATE_V1).toEqual({
      rateBps: 750,
      effectiveFrom: "2026-01-01",
      sourceLabel: "RULES_NIGERIA.md",
    });
    expect(formatVatRate(VAT_RATE_V1.rateBps)).toBe("7.5%");
  });

  it("prints the accountant's wording for exempt, zero-rated and small-business invoices", () => {
    const accountant = section("## Accountant's answers on VAT, WHT and records");
    expect(accountant).toContain(`Print "${EXEMPT_WORDING}"`);
    expect(accountant).toContain(`Print "${ZERO_RATED_WORDING}"`);
    // The 1 Dec 2026 footer, still printed by invoices posted before AC.2.
    expect(accountant).toContain(`"${SMALL_BUSINESS_FOOTER_V1}"`);
    expect(vatWording("exempt")).toBe(EXEMPT_WORDING);
    expect(vatWording("zero_rated")).toBe(ZERO_RATED_WORDING);
    // AC.2: a not_registered invoice's footer depends on the declaration, kept on the invoice.
    expect(vatWording("not_registered")).toBeNull();
    expect(vatWording("standard")).toBeNull();
  });

  it("prints the accountant's follow-up small-business wording (4 Dec 2026, AC.2)", () => {
    const followUp = section("## Accountant's follow-up answers (4 Dec 2026)");
    expect(SMALL_BUSINESS_FOOTER).toBe("VAT Exempt – Small Business (NTA 2025)");
    expect(followUp).toContain(`"${SMALL_BUSINESS_FOOTER}"`);
    expect(followUp).toContain("annual gross turnover is ₦100m or less");
    expect(followUp).toContain("total fixed assets are ₦250m or less");
    expect(followUp).toContain("professional service providers are never exempt");
    expect(followUp).toContain("**Confirmed by the accountant (4 Dec 2026)**");
  });

  it("keeps what a posted invoice printed: null is the 1 Dec footer, empty prints nothing", () => {
    expect(printedSmallBusinessFooter(null)).toBe(SMALL_BUSINESS_FOOTER_V1);
    expect(printedSmallBusinessFooter("")).toBeNull();
    expect(printedSmallBusinessFooter(SMALL_BUSINESS_FOOTER)).toBe(SMALL_BUSINESS_FOOTER);
  });

  it("starts recruitment fees at 5% WHT and reimbursed costs at 0%", () => {
    const accountant = section("## Accountant's answers on VAT, WHT and records");
    expect(accountant).toContain("5% only on a pure recruitment or placement fee");
    expect(accountant).toContain("reimbursed out-of-pocket costs 0%");
    expect(DEFAULT_WHT_BPS.recruitment_fee).toBe(500);
    expect(DEFAULT_WHT_BPS.reimbursed_cost).toBe(0);
    expect(DEFAULT_WHT_BPS.services).toBe(200);
    expect(DEFAULT_WHT_BPS.management_fee).toBe(500);
  });
});

describe("the invoice's VAT treatment", () => {
  const registered = { registered: true, registeredFrom: "2026-03-01" };

  it("follows the company's registration on the issue date", () => {
    expect(isVatRegisteredOn(registered, "2026-02-28")).toBe(false);
    expect(isVatRegisteredOn(registered, "2026-03-01")).toBe(true);
    expect(isVatRegisteredOn({ registered: true, registeredFrom: null }, "2020-01-01")).toBe(true);
    expect(isVatRegisteredOn({ registered: false, registeredFrom: null }, "2026-10-31")).toBe(
      false,
    );
  });

  it("not registered beats the contract; exempt and zero-rated beat the contract's VAT box", () => {
    const base = { registration: registered, issueDate: "2026-10-31", contractVatApplies: true };
    expect(resolveVatTreatment({ ...base, contractTreatment: "standard" })).toBe("standard");
    expect(resolveVatTreatment({ ...base, contractTreatment: "exempt" })).toBe("exempt");
    expect(resolveVatTreatment({ ...base, contractTreatment: "zero_rated" })).toBe("zero_rated");
    expect(
      resolveVatTreatment({ ...base, contractTreatment: "standard", contractVatApplies: false }),
    ).toBe("not_charged");
    expect(
      resolveVatTreatment({ ...base, issueDate: "2026-02-01", contractTreatment: "exempt" }),
    ).toBe("not_registered");
  });

  it("shows a VAT line only for standard and zero-rated invoices", () => {
    expect(showsVatLine("standard")).toBe(true);
    expect(showsVatLine("zero_rated")).toBe(true);
    expect(showsVatLine("exempt")).toBe(false);
    expect(showsVatLine("not_registered")).toBe(false);
  });

  it("finds the rate in force on a date", () => {
    const versions = [
      { id: "a", rateBps: 750, effectiveFrom: "2026-01-01", effectiveTo: "2027-03-31" },
      { id: "b", rateBps: 1000, effectiveFrom: "2027-04-01", effectiveTo: null },
    ];
    expect(vatRateInForce(versions, "2026-10-31")?.rateBps).toBe(750);
    expect(vatRateInForce(versions, "2027-04-01")?.rateBps).toBe(1000);
    expect(vatRateInForce(versions, "2025-12-31")).toBeNull();
    expect([formatVatRate(0), formatVatRate(1000), formatVatRate(1225)]).toEqual([
      "0%",
      "10%",
      "12.25%",
    ]);
  });
});
