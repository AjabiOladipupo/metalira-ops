/**
 * Slice 9.5, review fix M5, against the real database: what an invoice prints about the company
 * bank account is worked out once inside post_invoice (under its bank lock) and stored on the
 * invoice (rule 5): unverified, withheld (verification required from a date the database holds),
 * or verified with its verification and date. A posted invoice reads the same afterwards, whatever
 * the date setting or the verification do next.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { loadPostedInvoice } from "@/server/business/invoicing/invoice-documents";
import { runMutation } from "@/server/identity/mutate";

import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let finance: TestUser;
let seed: GoldenUnbilled;
let today: string;

const ctx = () => ({
  supabase: finance.client,
  userId: finance.id,
  organisationId: owner.orgId,
  role: "finance" as const,
});

async function post(key: "coastline" | "marina" | "greenfield"): Promise<string> {
  await runMutation(ctx(), createDraftsSpec, { upTo: "2026-10-31", clientIds: seed[key].clientId });
  const { rows } = await db.query<{ id: string; sha: string }>(
    `select id::text, inputs_sha256 as sha from public.invoices
     where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'
     order by created_at desc limit 1`,
    [owner.orgId, seed[key].contractId],
  );
  const draft = rows[0]!;
  await runMutation(ctx(), postInvoiceSpec, {
    invoiceId: draft.id,
    expectedSha: draft.sha,
    issueDate: today,
  });
  return draft.id;
}

async function stored(id: string) {
  const { rows } = await db.query<{
    bank_trust: string | null;
    bank_verification_id: string | null;
    bank_name_checked: boolean | null;
  }>(
    "select bank_trust, bank_verification_id::text, bank_name_checked from public.invoices where id = $1",
    [id],
  );
  return rows[0]!;
}

async function setRequiredFrom(sql: string) {
  await db.query(`select private.set_bank_verification_required_from(${sql})`);
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("bv-post-owner", "Verify Posting Org");
  finance = await createTestUser("bv-post-fin");
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: finance.id,
    role: "finance",
  });
  expect(error).toBeNull();
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  today = rows[0]!.d;
});

afterAll(async () => {
  // A platform setting: never leave it set for the other suites.
  await setRequiredFrom("null").catch(() => undefined);
  await db?.end();
});

describe("the trust an invoice prints is fixed at posting (M5)", () => {
  let unverified: string;
  let withheld: string;

  it("unverified while nothing is required; withheld once the date has come", async () => {
    unverified = await post("coastline");
    expect(await stored(unverified)).toEqual({
      bank_trust: "unverified",
      bank_verification_id: null,
      bank_name_checked: null,
    });
    await setRequiredFrom("current_date - 1");
    try {
      withheld = await post("marina");
    } finally {
      await setRequiredFrom("null");
    }
    expect((await stored(withheld)).bank_trust).toBe("withheld");
    // The setting is gone, and the stored values stand.
    expect((await stored(withheld)).bank_trust).toBe("withheld");
    expect((await stored(unverified)).bank_trust).toBe("unverified");
  });

  it("renders from what was stored, the same after the setting changes (rule 5)", async () => {
    const before = await loadPostedInvoice(admin, owner.orgId, withheld);
    expect(before.document.bankTrust).toEqual({ kind: "withheld" });
    await setRequiredFrom("current_date + 100");
    try {
      const after = await loadPostedInvoice(admin, owner.orgId, withheld);
      expect(after.document.bankTrust).toEqual(before.document.bankTrust);
      const older = await loadPostedInvoice(admin, owner.orgId, unverified);
      expect(older.document.bankTrust).toEqual({ kind: "unverified" });
    } finally {
      await setRequiredFrom("null");
    }
    // A bad stored value counts as unset (L5).
    await db.query(
      "insert into private.settings (key, value) values ('bank_verification_required_from', 'soon') on conflict (key) do update set value = excluded.value",
    );
    try {
      const { rows } = await db.query<{ d: string | null }>(
        "select private.bank_verification_required_from()::text as d",
      );
      expect(rows[0]!.d).toBeNull();
    } finally {
      await setRequiredFrom("null");
    }
  });

  it("a verified account is stored with its verification, and stays so", async () => {
    const { rows: acct } = await db.query<{ id: string }>(
      `select id::text from public.organisation_bank_accounts
       where organisation_id = $1 and status = 'active' limit 1`,
      [owner.orgId],
    );
    const verificationId = randomUUID();
    await db.query(
      `insert into public.bank_verifications (id, organisation_id, account_id, version, business_type,
         document_name, bank_name, account_name, account_last4, lookup_status, lookup_source,
         lookup_account_name, compared_account_name, document_match, submitted_by)
       values ($1, $2, $3, 1, 'registered', 'Adebayo Facility Services Ltd', 'GTBank',
         'Adebayo Facility Services Ltd', '4410', 'checked', 'bank', 'ADEBAYO FACILITY SERVICES LIMITED',
         'ADEBAYO FACILITY SERVICES LIMITED', 'match', $4)`,
      [verificationId, owner.orgId, acct[0]!.id, finance.id],
    );
    await db.query(
      `insert into public.bank_verification_decisions (organisation_id, verification_id, decision, decided_by)
       values ($1, $2, 'approved', $3)`,
      [owner.orgId, verificationId, owner.id],
    );
    const verified = await post("greenfield");
    expect(await stored(verified)).toEqual({
      bank_trust: "verified",
      bank_verification_id: verificationId,
      bank_name_checked: true,
    });
    const doc = await loadPostedInvoice(admin, owner.orgId, verified);
    expect(doc.document.bankTrust).toMatchObject({
      kind: "verified",
      businessType: "registered",
      bankNameChecked: true,
    });
    // Posted before the verification: still unverified.
    expect((await stored(unverified)).bank_trust).toBe("unverified");
  });
});
