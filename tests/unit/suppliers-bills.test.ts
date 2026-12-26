import { describe, expect, it } from "vitest";

import {
  billRateBps,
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
  it("says nothing about a cancelled bill", () => {
    expect(possibleRepeats(bill("a", { status: "cancelled" }), [bill("b")])).toEqual([]);
  });
});
