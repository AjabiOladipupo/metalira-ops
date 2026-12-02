/**
 * Slice 6.0: document numbers and the narration number finder (docs/PHASE_6.md decision 1 and
 * "Choices made in this plan").
 */
import { describe, expect, it } from "vitest";

import {
  findInvoiceNumbers,
  formatDocumentNumber,
  formatInvoiceNumber,
  narrationNamesOnly,
  normaliseNarration,
  parseDocumentNumber,
} from "@/lib/billing/numbers";

describe("formatDocumentNumber", () => {
  it("prints the prefix and at least four digits", () => {
    expect(formatInvoiceNumber(1)).toBe("INV-0001");
    expect(formatInvoiceNumber(412)).toBe("INV-0412");
    expect(formatInvoiceNumber(9999)).toBe("INV-9999");
    expect(formatInvoiceNumber(10000)).toBe("INV-10000");
    expect(formatDocumentNumber("credit_note", 1)).toBe("CN-0001");
    expect(formatDocumentNumber("receipt", 27)).toBe("RCT-0027");
    expect(() => formatInvoiceNumber(0)).toThrow();
    expect(() => formatInvoiceNumber(1.5)).toThrow();
  });

  it("parses what it prints, forgiving case and the dash", () => {
    expect(parseDocumentNumber("INV-0412")).toEqual({ kind: "invoice", value: 412 });
    expect(parseDocumentNumber(" inv 412 ")).toEqual({ kind: "invoice", value: 412 });
    expect(parseDocumentNumber("RCT-10000")).toEqual({ kind: "receipt", value: 10000 });
    expect(parseDocumentNumber("CN/0003")).toEqual({ kind: "credit_note", value: 3 });
    expect(parseDocumentNumber("INV-0000")).toBeNull();
    expect(parseDocumentNumber("INVOICE 412")).toBeNull();
  });
});

describe("the narration number finder", () => {
  it.each([
    ["INV-0412", [412]],
    ["INV0412", [412]],
    ["INV 412", [412]],
    ["INV-412", [412]],
    ["inv/0412", [412]],
    ["TRF FRM COASTLINE LOGISTICS INV 0412 OCT", [412]],
    ["Payment for INV--0412", [412]],
  ])("%s names INV-0412", (narration, expected) => {
    expect(findInvoiceNumbers(narration)).toEqual(expected);
    expect(narrationNamesOnly(narration, 412)).toBe(true);
  });

  it("never matches part of a longer number or word", () => {
    expect(findInvoiceNumbers("INV-04125")).toEqual([4125]);
    expect(narrationNamesOnly("INV-04125", 412)).toBe(false);
    expect(findInvoiceNumbers("XINV0412")).toEqual([]);
    expect(findInvoiceNumbers("INVOICE 0412")).toEqual([]);
    expect(findInvoiceNumbers("REF 0412")).toEqual([]);
  });

  it("lists every number once; two numbers is not an exact match for either", () => {
    expect(findInvoiceNumbers("INV-0412 and INV 413, INV0412")).toEqual([412, 413]);
    expect(narrationNamesOnly("INV-0412 INV-0413", 412)).toBe(false);
  });

  it("reads a list after one INV as several numbers (slice 6.5)", () => {
    expect(findInvoiceNumbers("INV 0412/0413")).toEqual([412, 413]);
    expect(findInvoiceNumbers("inv-0412 / 0413")).toEqual([412, 413]);
    expect(findInvoiceNumbers("INV-0412, 0413")).toEqual([412, 413]);
    expect(findInvoiceNumbers("INV0412 & INV0413")).toEqual([412, 413]);
    expect(findInvoiceNumbers("INV 0412 AND 0413")).toEqual([412, 413]);
    expect(findInvoiceNumbers("INV 0412+0413 OCT")).toEqual([412, 413]);
    expect(narrationNamesOnly("INV 0412/0413", 412)).toBe(false);
    // A number after a plain space is not part of the list; the slash before INV is no list.
    expect(findInvoiceNumbers("INV 0412 30 OCT")).toEqual([412]);
    // 3 to 9 digits after a plain space continue the list (money review L4).
    expect(findInvoiceNumbers("INV 0412 0413")).toEqual([412, 413]);
    // No-break and fullwidth characters read as the plain ones (money review H1).
    expect(findInvoiceNumbers("INV-0412, 0413")).toEqual([412, 413]);
    expect(findInvoiceNumbers("INV 0413 INV-0412")).toEqual([413, 412]);
    expect(findInvoiceNumbers("INV-0412，0413")).toEqual([412, 413]);
    expect(findInvoiceNumbers("INV 0412")).toEqual([412]);
    expect(findInvoiceNumbers("TRF/COASTLINE LOGISTICS NIG LTD/INV-0412")).toEqual([412]);
    expect(findInvoiceNumbers("GREENFIELD ESTATES LTD INV 0414 OCT")).toEqual([414]);
    expect(findInvoiceNumbers("INV/0412/04125")).toEqual([412, 4125]);
  });

  it("normalises case, spaces, slashes and dashes", () => {
    expect(normaliseNarration("  inv/0412 -- Coastline   Ltd ")).toBe("INV 0412 COASTLINE LTD");
  });
});
