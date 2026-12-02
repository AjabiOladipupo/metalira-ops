/**
 * Slice 6.2: the invoice forms' schemas accept what the screens and the server path send:
 * unticked checkboxes are left out of a form, and amounts are naira text parsed to kobo.
 */
import { describe, expect, it } from "vitest";

import {
  addManualLineSchema,
  createDraftsSchema,
  percentToBps,
  postInvoiceSchema,
} from "@/server/business/invoicing/invoices";

const ID = "00000000-0000-4000-8000-000000000001";
const SHA = "a".repeat(64);

describe("invoice form schemas", () => {
  it("drafts without the Bill to today box, and needs a reason with it", () => {
    const ok = createDraftsSchema.safeParse({ upTo: "2026-10-31", clientIds: `${ID},${ID}` });
    expect(ok.success && ok.data.billToToday).toBe(false);
    expect(ok.success && ok.data.reason).toBeNull();
    expect(
      createDraftsSchema.safeParse({ upTo: "2026-12-02", billToToday: "on", clientIds: ID })
        .success,
    ).toBe(false);
    expect(
      createDraftsSchema.safeParse({
        upTo: "2026-12-02",
        billToToday: "on",
        reason: "Client asked for a mid-month invoice",
        clientIds: ID,
      }).success,
    ).toBe(true);
  });

  it("adds a manual line with every box unticked, in kobo", () => {
    const r = addManualLineSchema.safeParse({
      invoiceId: ID,
      expectedSha: SHA,
      description: "Window cleaning",
      quantity: "3",
      unitRate: "3,333.33",
      serviceType: "services",
      reason: "Client asked by email",
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.unitRate).toBe(333_333n);
      expect(r.data.disbursement).toBe(false);
      expect(r.data.whtRate).toBeNull();
    }
  });

  it("refuses a disbursement without all 4 conditions, and a post without the draft's hash", () => {
    const r = addManualLineSchema.safeParse({
      invoiceId: ID,
      expectedSha: SHA,
      description: "Courier",
      quantity: "1",
      unitRate: "5,000",
      serviceType: "reimbursed_cost",
      reason: "Paid for the client",
      disbursement: "on",
      atCost: "on",
    });
    expect(r.success).toBe(false);
    expect(postInvoiceSchema.safeParse({ invoiceId: ID, issueDate: "2026-12-02" }).success).toBe(
      false,
    );
  });

  it("reads WHT as a percentage", () => {
    expect(percentToBps("2")).toBe(200);
    expect(percentToBps("2.5%")).toBe(250);
    expect(percentToBps("20")).toBe(2000);
    expect(percentToBps("21")).toBeNull();
    expect(percentToBps("x")).toBeNull();
  });
});
