/** Slice 4.3c: client documents leave out the sending company's limited managers before a claim. */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  LIMITED_RECIPIENT_MESSAGE,
  loadRecipients,
  noContactMessage,
} from "@/server/business/invoicing/invoice-sends";
import { sendClientEmail } from "@/server/email/send";

const ORG = "00000000-0000-4000-8000-000000000001";
const OTHER_ORG = "00000000-0000-4000-8000-000000000002";

/** Limited managers by company. */
const limited: Record<string, string[]> = {
  [ORG]: ["boss@example.test", "cc@example.test"],
  [OTHER_ORG]: ["elsewhere@example.test"],
};
vi.mock("server-only", () => ({}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async (_name: string, args: { p_email: string; p_organisation_id?: string }) => ({
      data: (args.p_organisation_id
        ? (limited[args.p_organisation_id] ?? [])
        : Object.values(limited).flat()
      ).includes(args.p_email),
      error: null,
    }),
  }),
}));

function ctx(emails: string[], cc: string | null) {
  const rows = emails.map((email, i) => ({
    id: `00000000-0000-4000-9000-00000000000${i}`,
    email,
    role: "billing",
  }));
  const from = (table: string) => {
    const result =
      table === "client_contacts"
        ? { data: rows, error: null }
        : { data: { invoice_email: cc }, error: null };
    const chain: Record<string, unknown> = {
      then: (resolve: (v: unknown) => unknown) => resolve(result),
      maybeSingle: async () => result,
    };
    for (const name of ["select", "eq", "in", "order"]) chain[name] = () => chain;
    return chain;
  };
  return { supabase: { from }, organisationId: ORG } as unknown as Parameters<
    typeof loadRecipients
  >[0];
}

const load = (emails: string[], cc: string | null = null) =>
  loadRecipients(ctx(emails, cc), "client");

beforeEach(() => vi.unstubAllEnvs());

describe("client document recipients", () => {
  it("drops one limited manager and keeps the others", async () => {
    const r = await load(["boss@example.test", "accounts@example.test"]);
    expect(r.contacts.map((c) => c.email)).toEqual(["accounts@example.test"]);
    expect(r.limitedLeftOut).toBe(true);
  });

  it("says why when everyone is left out", async () => {
    const r = await load(["boss@example.test"]);
    expect(r.contacts).toEqual([]);
    expect(noContactMessage(r)).toBe(LIMITED_RECIPIENT_MESSAGE);
  });

  it("drops a limited copy address", async () => {
    const r = await load(["accounts@example.test"], "cc@example.test");
    expect(r.ccInvoiceEmail).toBeNull();
    expect(r.contacts).toHaveLength(1);
  });

  it("keeps an address limited only at another company", async () => {
    const r = await load(["elsewhere@example.test"]);
    expect(r.contacts).toHaveLength(1);
    expect(r.limitedLeftOut).toBe(false);
  });

  it("refuses the whole send if a limited manager is still addressed", async () => {
    await expect(
      sendClientEmail({
        to: ["accounts@example.test", "boss@example.test"],
        organisationId: ORG,
        companyName: "Company",
        subject: "Invoice",
        react: createElement("p"),
      }),
    ).rejects.toMatchObject({ code: "branch_limit" });
  });
});
