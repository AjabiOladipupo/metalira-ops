/**
 * Role parity Finance, money and security review M1 (4 Dec 2026): the daily job never emails a
 * receipt that was recorded as off (issued while the company didn't email receipts), even after
 * the company switches receipt emails on. The secret-key client is mocked: the job reads its page
 * of receipts, and any further read or call would be the start of a send.
 * The database side (claim_receipt_email records the off row and treats it as done) is in
 * tests/rls/collections-done-when.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "a0000000-0000-4000-8000-000000000001";
const R_OFF = "c0000000-0000-4000-8000-000000000001";
const R_NONE = "c0000000-0000-4000-8000-000000000002";

const calls: { from: string[]; rpc: string[]; args: Record<string, unknown>[] } = {
  from: [],
  rpc: [],
  args: [],
};
const page = {
  rows: [] as Record<string, unknown>[],
  /** Slice 9.4 (re-review L-C): the company's subscription status, as the job reads it. */
  status: "active" as "active" | "read_only",
};

function chain(result: () => { data: unknown; error: unknown }) {
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq", "gte", "order", "in", "limit", "neq", "is"]) {
    builder[m] = () => builder;
  }
  builder.range = async () => result();
  builder.maybeSingle = async () => result();
  builder.single = async () => result();
  builder.then = (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
    Promise.resolve(result()).then(ok, fail);
  return builder;
}

vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      calls.from.push(table);
      return chain(() =>
        table === "receipts"
          ? { data: page.rows, error: null }
          : table === "company_subscriptions"
            ? { data: { status: page.status }, error: null }
            : { data: null, error: { code: "XX000", message: "not in this test" } },
      );
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.rpc.push(name);
      calls.args.push(args);
      if (name === "record_receipt_off_read_only") return { data: true, error: null };
      return { data: null, error: { code: "XX000", message: "not in this test" } };
    },
  }),
}));

const { retryReceipts } = await import("@/server/business/collections/receipts");

const receipt = (id: string, sends: { status: string }[], emails = true) => ({
  id,
  organisation_id: ORG,
  receipt_cancellations: [],
  receipt_documents: [{ id: "d0000000-0000-4000-8000-000000000001" }],
  receipt_lines: [{ id: "e0000000-0000-4000-8000-000000000001" }],
  invoice_sends: sends.map((s) => ({ ...s, created_at: "2026-12-04T09:00:00Z" })),
  organisations: { auto_email_receipts: emails },
});

beforeEach(() => {
  page.status = "active";
  calls.from.length = 0;
  calls.rpc.length = 0;
  calls.args.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("retryReceipts and receipts recorded as off", () => {
  it("skips a receipt recorded as off after emailing is switched on: nothing is read or sent", async () => {
    page.rows = [receipt(R_OFF, [{ status: "off" }])];
    expect(await retryReceipts(new Date("2026-12-05T08:00:00Z"))).toEqual({
      checked: 1,
      delivered: 0,
    });
    expect(calls.from).toEqual(["receipts"]);
    expect(calls.rpc).toEqual([]);
  });

  it("still tries a receipt with no send at all (positive control)", async () => {
    page.rows = [receipt(R_NONE, [])];
    expect(await retryReceipts(new Date("2026-12-05T08:00:00Z"))).toEqual({
      checked: 1,
      delivered: 0,
    });
    // Delivery started: only deliverReceipt reads the receipt's documents.
    expect(calls.from).toContain("receipt_documents");
  });

  it("records a receipt as off while the subscription is read-only, and delivers nothing (slice 9.4, L9)", async () => {
    page.status = "read_only";
    page.rows = [receipt(R_NONE, [])];
    expect(await retryReceipts(new Date("2026-12-05T08:00:00Z"))).toEqual({
      checked: 1,
      delivered: 0,
    });
    // Slice AP.3: the server's read-only check also reads a suspension (company_hold_of).
    expect(calls.rpc).toEqual(["company_hold_of", "record_receipt_off_read_only"]);
    expect(calls.args[1]).toEqual({ p_organisation_id: ORG, p_receipt_id: R_NONE });
    expect(calls.from).toEqual(["receipts", "company_subscriptions"]);
    expect(calls.from).not.toContain("receipt_documents");
  });

  it("treats sent and not configured as done, and a failed or capped send as not done", async () => {
    for (const [status, done] of [
      ["sent", true],
      ["not_configured", true],
      ["off", true],
      ["failed", false],
      ["refused_cap", false],
    ] as const) {
      calls.from.length = 0;
      page.rows = [receipt(R_OFF, [{ status }])];
      await retryReceipts(new Date("2026-12-05T08:00:00Z"));
      expect(calls.from.length > 1, status).toBe(!done);
    }
  });
});

describe("retryReceipts while emailing is off (migration review L1 and L2)", () => {
  const at = new Date("2026-12-05T08:00:00Z");

  it("records a paying receipt with no send as off: the claim with no contact, nothing sent", async () => {
    page.rows = [receipt(R_NONE, [], false)];
    expect(await retryReceipts(at)).toEqual({ checked: 1, delivered: 0 });
    expect(calls.rpc).toEqual(["claim_receipt_email"]);
    expect(calls.args[0]).toMatchObject({
      p_organisation_id: ORG,
      p_receipt_id: R_NONE,
      p_contact_ids: [],
      p_cc_invoice_email: false,
      p_actor: null,
    });
    // Nothing else is read: no PDF, no contacts, no email.
    expect(calls.from).toEqual(["receipts"]);
  });

  it("records one whose only sends failed or were capped as off too", async () => {
    page.rows = [receipt(R_NONE, [{ status: "failed" }, { status: "refused_cap" }], false)];
    await retryReceipts(at);
    expect(calls.rpc).toEqual(["claim_receipt_email"]);
  });

  it("leaves alone a receipt already done (sent, not set up, off, or pending of any age)", async () => {
    for (const status of ["sent", "not_configured", "off", "pending"]) {
      calls.rpc.length = 0;
      page.rows = [receipt(R_OFF, [{ status }], false)];
      await retryReceipts(at);
      expect(calls.rpc, status).toEqual([]);
    }
  });

  it("never records a receipt that pays no invoice", async () => {
    page.rows = [{ ...receipt(R_NONE, [], false), receipt_lines: [] }];
    await retryReceipts(at);
    expect(calls.rpc).toEqual([]);
  });
});
