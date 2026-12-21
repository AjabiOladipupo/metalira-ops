/**
 * Slice 11.11, security review of PR #257 (M2): applying a link that holds a bank account. The
 * server needs the reviewer's own check of the account name with the bank first, passes the lookup
 * and its result to the database, shows a refusal from the check as one plain sentence, and lets
 * the reviewer leave the bank account out. The database's own refusals (the person who asked for
 * the details never applies the bank account or approves the change) are in
 * tests/rls/self-details-links.test.ts.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encryptPiiForDb, last4 } from "@/server/crypto/pii";
import { MutationError } from "@/server/identity/mutate";

const takeCheckedName = vi.fn();
const loadWorkerNames = vi.fn();

vi.mock("@/server/billing/bank-lookup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/billing/bank-lookup")>()),
  takeCheckedName: (...args: unknown[]) => takeCheckedName(...args),
  loadWorkerNames: (...args: unknown[]) => loadWorkerNames(...args),
}));

const { bankAccountDigest } = await import("@/server/billing/bank-lookup");
const { CHECK_BANK_FIRST, applyDetailsSpec } = await import("@/server/people/detail-links");
const { detailLinkApplySchema } = await import("@/server/people/detail-links-schemas");

const ORG = randomUUID();
const LINK = randomUUID();
const WORKER = randomUUID();
const NUMBER = "0123456789";
const LOOKUP = randomUUID();

function fakeSupabase(link: Record<string, unknown>) {
  const rpc = vi.fn().mockResolvedValue({
    data: [{ applied_worker_id: WORKER, bank_pending: true }],
    error: null,
  });
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: link, error: null }),
  };
  return { rpc, supabase: { from: () => chain, rpc } };
}

function bankLink() {
  return {
    id: LINK,
    worker_id: WORKER,
    status: "submitted",
    nin_enc: null,
    nin_last4: null,
    rsa_pin_enc: null,
    rsa_pin_last4: null,
    bank_code: "058",
    bank_account_enc: encryptPiiForDb(NUMBER, {
      organisationId: ORG,
      table: "worker_detail_links",
      column: "bank_account_enc",
      rowId: LINK,
    }),
    bank_account_last4: last4(NUMBER),
    bank_account_digest: bankAccountDigest(ORG, "058", NUMBER),
  };
}

function run(supabase: unknown, input: Record<string, unknown>) {
  return applyDetailsSpec.run({
    supabase: supabase as never,
    userId: randomUUID(),
    organisationId: ORG,
    role: "owner",
    data: detailLinkApplySchema.parse({ linkId: LINK, ...input }),
  });
}

beforeEach(() => {
  vi.stubEnv("PII_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  takeCheckedName.mockReset();
  loadWorkerNames.mockReset();
  loadWorkerNames.mockResolvedValue({ kind: "person", firstName: "Ada", lastName: "Okafor" });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("applying a bank account from a link", () => {
  it("needs the reviewer's check with the bank first, and calls nothing without it", async () => {
    const { supabase, rpc } = fakeSupabase(bankLink());
    await expect(run(supabase, {})).rejects.toMatchObject({
      code: "invalid",
      message: CHECK_BANK_FIRST,
    });
    expect(takeCheckedName).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes the lookup and its result to the database, for the worker's row", async () => {
    takeCheckedName.mockResolvedValue({
      bankCode: "058",
      bankName: "GTBank (Guaranty Trust Bank)",
      accountName: "OKAFOR ADA",
      digest: bankAccountDigest(ORG, "058", NUMBER),
      nameCheck: "near",
      reason: "She uses her married name",
    });
    const { supabase, rpc } = fakeSupabase(bankLink());
    const applied = await run(supabase, {
      bankLookupId: LOOKUP,
      nameCheckReason: "She uses her married name",
    });
    expect(applied).toMatchObject({ workerId: WORKER, bankPending: true, bankLeftOut: false });
    // The check was made for this employee, bank and number, against the employee's name.
    expect(takeCheckedName).toHaveBeenCalledWith(
      supabase,
      expect.objectContaining({
        organisationId: ORG,
        lookupId: LOOKUP,
        purpose: "worker_bank",
        workerId: WORKER,
        bankCode: "058",
        accountNumber: NUMBER,
        expected: { kind: "person", firstName: "Ada", lastName: "Okafor" },
        reason: "She uses her married name",
      }),
    );
    const args = rpc.mock.calls[0]![1] as Record<string, unknown>;
    expect(args).toMatchObject({
      p_organisation_id: ORG,
      p_link_id: LINK,
      p_bank_lookup_id: LOOKUP,
      p_name_check: "near",
      p_name_check_reason: "She uses her married name",
      p_skip_bank: false,
      p_bank_account_digest: bankAccountDigest(ORG, "058", NUMBER),
    });
    // The number goes back encrypted for the worker's row, never in the clear.
    expect(typeof args.p_bank_account_enc).toBe("string");
    expect(JSON.stringify(args)).not.toContain(NUMBER);
  });

  it("says a refusal from the check as one plain sentence, without field errors", async () => {
    takeCheckedName.mockRejectedValue(
      new MutationError("invalid", "The bank says this account belongs to Someone Else.", {
        bankAccountNumber: "The bank says this account belongs to Someone Else.",
      }),
    );
    const { supabase, rpc } = fakeSupabase(bankLink());
    const refused = await run(supabase, { bankLookupId: LOOKUP }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(MutationError);
    expect(refused).toMatchObject({
      code: "invalid",
      message: "The bank says this account belongs to Someone Else.",
      fieldErrors: {},
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("applies everything else without the bank account when asked, and needs no check", async () => {
    const { supabase, rpc } = fakeSupabase(bankLink());
    rpc.mockResolvedValue({
      data: [{ applied_worker_id: WORKER, bank_pending: false }],
      error: null,
    });
    const applied = await run(supabase, { skipBank: "true" });
    expect(applied).toMatchObject({ bankPending: false, bankLeftOut: true });
    expect(takeCheckedName).not.toHaveBeenCalled();
    const args = rpc.mock.calls[0]![1] as Record<string, unknown>;
    expect(args.p_skip_bank).toBe(true);
    expect(args.p_bank_account_enc).toBeUndefined();
    expect(args.p_bank_lookup_id).toBeUndefined();
  });

  it("asks for no check when the link holds no bank account", async () => {
    const link = {
      ...bankLink(),
      bank_code: null,
      bank_account_enc: null,
      bank_account_last4: null,
    };
    const { supabase, rpc } = fakeSupabase(link);
    rpc.mockResolvedValue({
      data: [{ applied_worker_id: WORKER, bank_pending: false }],
      error: null,
    });
    const applied = await run(supabase, {});
    expect(applied).toMatchObject({ bankPending: false, bankLeftOut: false });
    expect(takeCheckedName).not.toHaveBeenCalled();
  });

  it("refuses a number that isn't the one the reviewer saw", async () => {
    const link = { ...bankLink(), bank_account_last4: "0000" };
    const { supabase, rpc } = fakeSupabase(link);
    await expect(run(supabase, { bankLookupId: LOOKUP })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});
