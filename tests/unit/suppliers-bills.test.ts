import { describe, expect, it } from "vitest";

import {
  billRateBps,
  billProblemText,
  possibleRepeats,
  sameSupplierName,
  vatCanBeClaimed,
  type BillLike,
} from "@/lib/suppliers/bills";

const bill = (id: string, over: Partial<BillLike> = {}): BillLike => ({
  id,
  supplierId: "s1",
  invoiceNumber: "INV-001",
  invoiceDate: "2026-12-01",
  totalKobo: 1_075_00n,
  status: "waiting",
  ...over,
});

describe("supplier bill tax", () => {
  it("doubles without a tax number, up to 20%", () => {
    expect(billRateBps("professional", false, false)).toBe(2000);
    expect(billRateBps("rent", true, false)).toBe(2000);
    expect(billRateBps("goods_supplied", true, false)).toBe(400);
  });
  it("takes 10% on royalties, interest and directors' fees, resident or not", () => {
    expect(billRateBps("royalty_interest_fees", true, true)).toBe(1000);
    expect(billRateBps("royalty_interest_fees", false, true)).toBe(1000);
    expect(billRateBps("royalty_interest_fees", false, false)).toBe(2000);
  });
  it("takes nothing on a foreign supplier's goods, with or without a number", () => {
    expect(billRateBps("goods_supplied", false, true)).toBe(0);
    expect(billRateBps("goods_supplied", false, false)).toBe(0);
    expect(billRateBps("not_listed", true, true)).toBeNull();
  });
});

describe("claiming VAT", () => {
  const registered = { vatRegistered: true, vatRegisteredFrom: "2026-03-01" };
  it("needs registration by the invoice date, and 2026 or later", () => {
    expect(vatCanBeClaimed(registered, "2026-03-01")).toBe(true);
    expect(vatCanBeClaimed(registered, "2026-02-28")).toBe(false);
    expect(vatCanBeClaimed({ vatRegistered: true, vatRegisteredFrom: null }, "2025-12-31")).toBe(
      false,
    );
    expect(vatCanBeClaimed({ vatRegistered: false, vatRegisteredFrom: null }, "2026-05-01")).toBe(
      false,
    );
  });
});

describe("possible repeats", () => {
  it("matches one-word names that are the same once normalised", () => {
    expect(sameSupplierName("Dangote", " DANGOTE. ")).toBe(true);
    expect(sameSupplierName("Dangote", "Dangote Cement")).toBe(false);
    expect(sameSupplierName("...", "!!!")).toBe(false);
  });
  it("finds the same number however it is written, or the same total and date", () => {
    const found = possibleRepeats(bill("a"), [
      bill("a"),
      bill("b", { invoiceNumber: "inv 001", totalKobo: 5n }),
      bill("c", { invoiceNumber: "X" }),
      bill("d", { supplierId: "s2" }),
      bill("e", { status: "cancelled" }),
      bill("f", { invoiceNumber: "Y", invoiceDate: "2026-11-01" }),
    ]);
    expect(found.map((r) => [r.bill.id, r.why])).toEqual([
      ["b", "number"],
      ["c", "amount"],
    ]);
  });
  it("counts a stopped bill only when something of it was paid", () => {
    const found = possibleRepeats(bill("a"), [
      bill("b", { status: "cancelled", paidKobo: 100n }),
      bill("c", { status: "rejected", paidKobo: 0n }),
    ]);
    expect(found.map((r) => r.bill.id)).toEqual(["b"]);
  });
  it("says nothing about a cancelled bill", () => {
    expect(possibleRepeats(bill("a", { status: "cancelled" }), [bill("b")])).toEqual([]);
  });
});

describe("part-paid bills (slice 6.3b)", () => {
  const base = {
    amountKobo: 1_000_000n,
    vatKobo: 75_000n,
    payeeResident: true,
    paidKobo: 0n,
    paidTaxKobo: 0n,
    paidVatKobo: 0n,
  };

  it("asks to enter an unpaid bill again, but only the unpaid part of a part-paid one", () => {
    expect(billProblemText("rate", base)).toContain("enter it again");
    // Half paid: 512,500 to the supplier with 25,000 tax kept and 37,500 VAT.
    const half = { ...base, paidKobo: 512_500n, paidTaxKobo: 25_000n, paidVatKobo: 37_500n };
    const text = billProblemText("rate", half);
    expect(text).toContain("record only the unpaid part: ₦5,000.00 before VAT, and ₦375.00 VAT.");
    expect(text).not.toContain("enter it again");
    // A non-resident's VAT was never in the payment.
    const abroad = { ...half, payeeResident: false, paidKobo: 475_000n };
    expect(billProblemText("supplier", abroad)).toContain("₦5,000.00 before VAT");
  });
});
