/**
 * FP.5 review pins (5 Dec 2026): who and which parts of the app each deposit change needs.
 * - Security M1: a deposit for a statement credit reads Collections and drafts an invoice, so its
 *   spec names both areas, and only owner, super admin and Finance make one.
 * - The other deposit changes live in Invoices, for the invoice drafters.
 * - The credit note line that gives a deduction back reads "Deposit deduction reversed" (L6).
 * - Lira's "Refresh a draft invoice" card refuses deposit drafts and drafts with deductions
 *   (security review L4); they stay on the screen.
 */
import { describe, expect, it } from "vitest";

import { creditNoteLineDescription } from "@/lib/billing/credit-notes";
import {
  addDeductionSpec,
  createDepositSpec,
  DEPOSIT_FROM_CREDIT_ROLES,
  depositFromCreditSpec,
  removeDeductionSpec,
} from "@/server/business/invoicing/deposits";
import { INVOICE_DRAFTERS } from "@/server/business/invoicing/invoices";
import { specAreas } from "@/server/identity/mutate";
import { liraRefreshRefusal } from "@/server/lira/cards";

describe("deposit specs", () => {
  it("needs Collections and Invoices for a deposit from a statement credit (security M1)", () => {
    expect([...specAreas(depositFromCreditSpec.area)].sort()).toEqual(["collections", "invoices"]);
    expect([...DEPOSIT_FROM_CREDIT_ROLES].sort()).toEqual(["finance", "owner", "super_admin"]);
    expect(depositFromCreditSpec.roles).toBe(DEPOSIT_FROM_CREDIT_ROLES);
  });

  it("keeps the other deposit changes in Invoices, for the invoice drafters", () => {
    for (const spec of [createDepositSpec, addDeductionSpec, removeDeductionSpec]) {
      expect(specAreas(spec.area)).toEqual(["invoices"]);
      expect(spec.roles).toBe(INVOICE_DRAFTERS);
    }
  });
});

describe("credit note line text (review L6)", () => {
  it("names a deduction given back as reversed", () => {
    expect(
      creditNoteLineDescription({
        description: "Less: deposit, INV-0412",
        kind: "deposit_deduction",
      }),
    ).toBe("Deposit deduction reversed, INV-0412");
    expect(creditNoteLineDescription({ description: "Guard day shifts", kind: "work" })).toBe(
      "Guard day shifts",
    );
    expect(creditNoteLineDescription(null)).toBe("Invoice line");
  });
});

describe("Lira's refresh card (security review L4)", () => {
  it("refuses a deposit draft and a draft that deducts a deposit; a plain draft goes through", () => {
    expect(liraRefreshRefusal({ deposit: { amountKobo: 1n }, deductions: [] })).toMatch(
      /deposit invoice's draft/,
    );
    expect(liraRefreshRefusal({ deposit: null, deductions: [{}] })).toMatch(/deducts a deposit/);
    expect(liraRefreshRefusal({ deposit: null, deductions: [] })).toBeNull();
  });
});
