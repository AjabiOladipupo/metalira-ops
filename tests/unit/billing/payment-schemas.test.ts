/**
 * Slice 6.5: the payment forms' schemas accept what the forms send (missing rows and fields are
 * empty, not errors) and read naira into kobo exactly.
 */
import { describe, expect, it } from "vitest";

import {
  applyCreditSchema,
  confirmPaymentSchema,
  keepAsCreditSchema,
} from "@/server/business/collections/payments";

const ID = "0b0e6a1c-1f6e-4c1e-9d8f-1a2b3c4d5e6f";

describe("payment schemas", () => {
  it("reads Accept's one row with WHT, leaving the other rows out", () => {
    const r = confirmPaymentSchema.parse({
      lineId: ID,
      invoice1: ID,
      amount1: "417780.00",
      wht1: "7920.00",
      intent: "save",
    });
    expect(r).toEqual({
      lineId: ID,
      clientId: null,
      creditKeptKobo: 0n,
      reason: null,
      allocations: [
        { invoiceId: ID, amountKobo: 41_778_000n, whtKobo: 792_000n, vatWithheldKobo: 0n },
      ],
    });
  });

  it("needs an invoice or credit kept, and refuses an amount that isn't naira", () => {
    expect(confirmPaymentSchema.safeParse({ lineId: ID }).success).toBe(false);
    expect(
      confirmPaymentSchema.safeParse({ lineId: ID, invoice1: ID, amount1: "1.234" }).success,
    ).toBe(false);
    expect(confirmPaymentSchema.safeParse({ lineId: ID, creditKept: "50,000" }).success).toBe(true);
  });

  it("keeps account numbers out of reasons", () => {
    expect(
      keepAsCreditSchema.safeParse({ lineId: ID, clientId: ID, reason: "From 0123 4544 10" })
        .success,
    ).toBe(false);
    expect(applyCreditSchema.parse({ clientId: ID, invoiceId: ID, amount: "10,000" }).amount).toBe(
      1_000_000n,
    );
  });
});
