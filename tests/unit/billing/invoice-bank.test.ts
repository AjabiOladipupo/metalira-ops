/**
 * Slice 6.3: the invoice's bank account (money review L1). The PDF and email print only the
 * account post_invoice chose, read through org_bank_account_as_of at the posting moment, and
 * refuse when the account in force then isn't the invoice's, when the number doesn't decrypt, or
 * when its last 4 digits aren't the ones screens and emails show. The decrypted buffer is zeroed
 * on release.
 */
import { randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { companyBankContext } from "@/server/billing/company-bank";
import { encryptPiiForDb } from "@/server/crypto/pii";
import { loadInvoiceBank } from "@/server/business/invoicing/invoice-documents";

const ORG = "6f1c2a9e-4b7d-4c1e-9a3b-2d5e8f0a1b2c";
const INVOICE = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

beforeAll(() => {
  vi.stubEnv("PII_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
});
afterAll(() => {
  vi.unstubAllEnvs();
});

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: ACCOUNT,
    bank_name: "GTBank",
    account_name: "Adebayo Facility Services Ltd",
    bank_account_enc: encryptPiiForDb("0123454410", companyBankContext(ORG, ACCOUNT)),
    bank_account_last4: "4410",
    in_force_from: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/** A stand-in for the secret-key client: just the two calls loadInvoiceBank makes. */
function stub(account: Record<string, unknown> | null) {
  const rpc = vi.fn(async (name: string) => {
    if (name === "invoice_document_bank_at") {
      return { data: "2026-10-31T22:59:59.999+00:00", error: null };
    }
    return { data: account ? [account] : [], error: null };
  });
  return { rpc } as unknown as Parameters<typeof loadInvoiceBank>[0];
}

const invoice = { id: INVOICE, bankAccountId: ACCOUNT };

describe("loadInvoiceBank", () => {
  it("decrypts the invoice's account and zeroes it on release", async () => {
    const bank = await loadInvoiceBank(stub(row()), ORG, invoice);
    expect(bank.bankName).toBe("GTBank");
    expect(bank.accountNumber()).toBe("0123454410");
    bank.release();
    expect(() => bank.accountNumber()).toThrow();
  });

  it("refuses when the account in force at posting isn't the invoice's", async () => {
    await expect(loadInvoiceBank(stub(row({ id: OTHER })), ORG, invoice)).rejects.toMatchObject({
      reason: "bank_unreadable",
    });
    await expect(loadInvoiceBank(stub(null), ORG, invoice)).rejects.toMatchObject({
      reason: "bank_unreadable",
    });
  });

  it("refuses a number that doesn't decrypt for this row", async () => {
    const elsewhere = encryptPiiForDb("0123454410", companyBankContext(ORG, OTHER));
    await expect(
      loadInvoiceBank(stub(row({ bank_account_enc: elsewhere })), ORG, invoice),
    ).rejects.toMatchObject({ reason: "bank_unreadable" });
  });

  it("refuses a last-4 mismatch", async () => {
    await expect(
      loadInvoiceBank(stub(row({ bank_account_last4: "9999" })), ORG, invoice),
    ).rejects.toMatchObject({ reason: "bank_unreadable" });
  });
});
