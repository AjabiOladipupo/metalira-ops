/**
 * Slice 6.6: what a receipt says (src/lib/billing/receipt-document.ts), shared by the PDF, the
 * email and the screens. A full payment says "paid in full"; a part payment says what is still
 * due; a net-of-WHT payment names the WHT the client deducted; credit kept and money not yet
 * allocated are said; the account prints masked, never in full.
 */
import { describe, expect, it } from "vitest";

import {
  receiptDocumentView,
  receiptFileName,
  receiptForLine,
  receiptMethod,
  type ReceiptDocumentInput,
} from "@/lib/billing/receipt-document";

const base: ReceiptDocumentInput = {
  number: "RCT-0001",
  issuedOn: "2026-11-02",
  valueDate: "2026-10-30",
  amountKobo: 64_231_250n,
  allocatedKobo: 64_231_250n,
  creditKeptKobo: 0n,
  supplier: {
    legalName: "Adebayo Facility Services Ltd",
    tradingName: null,
    rcNumber: "1234567",
    tin: "12345678-0001",
    address: "12 Admiralty Way, Lekki Phase 1, Lagos",
  },
  receivedFrom: "Coastline Logistics Nigeria Ltd",
  bankName: "GTBank",
  accountLast4: "4410",
  lines: [
    {
      invoiceNumber: "INV-0412",
      amountKobo: 64_231_250n,
      whtKobo: 0n,
      vatWithheldKobo: 0n,
      outstandingAfterKobo: 0n,
    },
  ],
};

describe("receiptDocumentView", () => {
  it("says INV-0412 is paid in full, with the amount, the date and the masked account", () => {
    const v = receiptDocumentView(base);
    expect(v.title).toBe("Receipt");
    expect(v.numberLine).toBe("RCT-0001 · 2 Nov 2026");
    expect(v.amount).toBe("₦642,312.50");
    expect(v.receivedFrom).toBe("Coastline Logistics Nigeria Ltd");
    expect(v.receivedLine).toBe("Received 30 Oct 2026");
    expect(v.forLine).toBe("For INV-0412, paid in full");
    expect(v.method).toBe("Bank transfer to GTBank ••••4410");
    expect(v.supplierIds).toBe("RC 1234567 · TIN 12345678-0001");
    expect(v.rows).toEqual([{ label: "INV-0412", value: "₦642,312.50", notes: ["Paid in full"] }]);
    expect(v.creditLine).toBeNull();
    expect(v.unallocatedLine).toBeNull();
  });

  it("says what a part payment leaves due (INV-0413: ₦200,000 of ₦449,350)", () => {
    const v = receiptDocumentView({
      ...base,
      number: "RCT-0002",
      amountKobo: 20_000_000n,
      allocatedKobo: 20_000_000n,
      receivedFrom: "Marina Holdings Ltd",
      lines: [
        {
          invoiceNumber: "INV-0413",
          amountKobo: 20_000_000n,
          whtKobo: 0n,
          vatWithheldKobo: 0n,
          outstandingAfterKobo: 24_935_000n,
        },
      ],
    });
    expect(v.forLine).toBe("Part payment of INV-0413; ₦249,350.00 still due");
    expect(v.rows[0]!.notes).toEqual(["₦249,350.00 still due"]);
  });

  it("names the WHT a net-of-WHT payment had deducted (INV-0414: ₦417,780 + ₦7,920 WHT)", () => {
    const v = receiptDocumentView({
      ...base,
      amountKobo: 41_778_000n,
      allocatedKobo: 41_778_000n,
      receivedFrom: "Greenfield Estates Ltd",
      lines: [
        {
          invoiceNumber: "INV-0414",
          amountKobo: 41_778_000n,
          whtKobo: 792_000n,
          vatWithheldKobo: 0n,
          outstandingAfterKobo: 0n,
        },
      ],
    });
    expect(v.amount).toBe("₦417,780.00");
    expect(v.forLine).toBe("For INV-0414, paid in full (with ₦7,920.00 WHT deducted)");
    expect(v.rows[0]!.notes).toEqual(["₦7,920.00 WHT deducted", "Paid in full"]);
  });

  it("names VAT withheld and WHT together, and a part payment after both", () => {
    const line = {
      invoiceNumber: "INV-0500",
      amountKobo: 50_000_000n,
      whtKobo: 1_000_000n,
      vatWithheldKobo: 3_750_000n,
      outstandingAfterKobo: 100n,
    };
    expect(receiptForLine({ lines: [line], creditKeptKobo: 0n })).toBe(
      "Part payment of INV-0500 (with ₦10,000.00 WHT deducted and ₦37,500.00 VAT withheld); ₦1.00 still due",
    );
  });

  it("lists several invoices in number order, then credit kept", () => {
    const v = receiptDocumentView({
      ...base,
      amountKobo: 100_000_000n,
      allocatedKobo: 95_000_000n,
      creditKeptKobo: 5_000_000n,
      lines: [
        {
          invoiceNumber: "INV-0412",
          amountKobo: 60_000_000n,
          whtKobo: 0n,
          vatWithheldKobo: 0n,
          outstandingAfterKobo: 0n,
        },
        {
          invoiceNumber: "INV-0415",
          amountKobo: 35_000_000n,
          whtKobo: 0n,
          vatWithheldKobo: 0n,
          outstandingAfterKobo: 0n,
        },
      ],
    });
    expect(v.forLine).toBe(
      "For INV-0412, paid in full. For INV-0415, paid in full. ₦50,000.00 kept as credit",
    );
    expect(v.creditLine).toBe("₦50,000.00 kept as credit for your next invoice.");
    expect(v.rows.map((r) => r.label)).toEqual(["INV-0412", "INV-0415"]);
  });

  it("says a payment kept wholly as credit, and money not yet allocated", () => {
    expect(
      receiptDocumentView({ ...base, allocatedKobo: 0n, creditKeptKobo: 64_231_250n, lines: [] })
        .forLine,
    ).toBe("Kept as credit: ₦642,312.50");
    const v = receiptDocumentView({
      ...base,
      allocatedKobo: 60_000_000n,
      lines: [{ ...base.lines[0]!, amountKobo: 60_000_000n, outstandingAfterKobo: 4_231_250n }],
    });
    expect(v.unallocatedLine).toBe("₦42,312.50 received but not yet allocated.");
    expect(receiptDocumentView({ ...base, allocatedKobo: 0n, lines: [] }).forLine).toBe(
      "Not yet allocated to an invoice",
    );
  });

  it("prints the trading name only when it differs", () => {
    expect(
      receiptDocumentView({
        ...base,
        supplier: { ...base.supplier, tradingName: "Adebayo FS" },
      }).supplierTradingName,
    ).toBe("Adebayo FS");
    expect(
      receiptDocumentView({
        ...base,
        supplier: { ...base.supplier, tradingName: base.supplier.legalName },
      }).supplierTradingName,
    ).toBeNull();
  });
});

describe("receipt helpers", () => {
  it("masks the account and names the file", () => {
    expect(receiptMethod("Access Bank", "0042")).toBe("Bank transfer to Access Bank ••••0042");
    expect(receiptFileName("RCT-0001")).toBe("RCT-0001.pdf");
    expect(receiptFileName("RCT-10000")).toBe("RCT-10000.pdf");
  });
});

describe("replacement and cancelled receipts (slice 6.10)", () => {
  it("words a replacement's balances as at its issue date, not as paid in full by it", () => {
    const v = receiptDocumentView({
      ...base,
      number: "RCT-0002",
      issuedOn: "2026-11-05",
      replacesNumber: "RCT-0001",
      lines: [
        { ...base.lines[0]!, amountKobo: 40_000_000n, outstandingAfterKobo: 0n },
        {
          invoiceNumber: "INV-0413",
          amountKobo: 24_231_250n,
          whtKobo: 0n,
          vatWithheldKobo: 0n,
          outstandingAfterKobo: 1_000_000n,
        },
      ],
    });
    expect(v.forLine).toBe(
      "Towards INV-0412; invoice balance on 5 Nov 2026: nil. Towards INV-0413; invoice balance on 5 Nov 2026: ₦10,000.00",
    );
    expect(v.rows.map((r) => r.notes)).toEqual([
      ["Invoice balance on 5 Nov 2026: nil"],
      ["Invoice balance on 5 Nov 2026: ₦10,000.00"],
    ]);
    expect(v.replacesLine).toBe(
      "Replaces RCT-0001, which is cancelled. It shows what this payment pays as at 5 Nov 2026.",
    );
    expect(v.forLine).not.toMatch(/paid in full/);
  });

  it("marks a cancelled receipt's copy, and says nothing for one that stands", () => {
    expect(receiptDocumentView({ ...base, cancelledOn: "2026-11-04" }).cancelledLine).toBe(
      "Cancelled on 4 Nov 2026. This receipt no longer stands.",
    );
    const standing = receiptDocumentView(base);
    expect(standing.cancelledLine).toBeNull();
    expect(standing.replacesLine).toBeNull();
    expect(receiptFileName("RCT-0001-cancelled")).toBe("RCT-0001-cancelled.pdf");
  });
});
