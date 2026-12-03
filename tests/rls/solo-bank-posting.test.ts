/**
 * Freelancer pack FP.3, money review (second pass) against the real database: which company bank
 * account a posted invoice prints (migration 20261203130000, section 7b).
 * - During a change's hold, post_invoice prints the account in use; once the hold has ended, the
 *   new one. posted_at is the clock moment read under the lock, so the PDF's moment
 *   (invoice_document_bank_at) reads the same account (L4).
 * - A backdated issue date whose account another has replaced since is refused (M3, MLINO), and
 *   the draft says so before posting.
 * - The draft's hash carries the account id, so a draft can't post another account (L2).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import {
  createDraftsSpec,
  postInvoiceSpec,
  STALE_MESSAGE,
} from "@/server/business/invoicing/invoices";
import { MutationError, runMutation } from "@/server/identity/mutate";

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

async function draftOf(contractId: string) {
  const { rows } = await db.query<{ id: string; sha: string }>(
    `select id::text, inputs_sha256 as sha from public.invoices
     where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'
     order by created_at desc limit 1`,
    [owner.orgId, contractId],
  );
  return rows[0]!;
}

/**
 * An account approved by Finance 72 hours before `appliesAfterSql` (a SQL expression), as the
 * normal two-person path leaves it. Inserted directly so the hold can be anywhere in time.
 */
async function approvedAccount(last4: string, appliesAfterSql: string): Promise<string> {
  const id = randomUUID();
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(
      `with t as (select ${appliesAfterSql} as at)
       insert into public.organisation_bank_accounts (
         id, organisation_id, requested_by, bank_name, account_name, bank_account_enc,
         bank_account_last4, single_approver, status, approved_by, decided_at, applies_after,
         approved_notified_at
       )
       select $1, $2, $3, 'Access', 'Adebayo Facility Services Ltd', decode('00', 'hex'), $5,
         false, 'approved', $4, t.at - interval '72 hours', t.at, t.at - interval '71 hours'
       from t`,
      [id, owner.orgId, owner.id, finance.id, last4],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
  return id;
}

/** Moves an approved account's hold to have ended a minute ago. */
async function endHold(id: string) {
  await db.query("begin");
  try {
    await db.query(
      "alter table public.organisation_bank_accounts disable trigger organisation_bank_accounts_before_update",
    );
    await db.query(
      `update public.organisation_bank_accounts
       set decided_at = now() - interval '72 hours 1 minute',
         applies_after = now() - interval '1 minute',
         approved_notified_at = now() - interval '72 hours'
       where id = $1 and status = 'approved'`,
      [id],
    );
    await db.query(
      "alter table public.organisation_bank_accounts enable always trigger organisation_bank_accounts_before_update",
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function postedBank(invoiceId: string) {
  // The moment the PDF reads the account at (secret key only).
  const { data: at, error } = await admin.rpc("invoice_document_bank_at", {
    p_organisation_id: owner.orgId,
    p_invoice_id: invoiceId,
  });
  expect(error).toBeNull();
  const { rows } = await db.query<{ bank: string; doc_bank: string; posted_at_ok: boolean }>(
    `select i.organisation_bank_account_id::text as bank,
       (select a.id::text from private.org_bank_account_in_force(i.organisation_id, $2) a)
         as doc_bank,
       i.posted_at <= clock_timestamp() as posted_at_ok
     from public.invoices i where i.id = $1`,
    [invoiceId, at],
  );
  return rows[0]!;
}

async function refusal(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) return error.message;
    return (error as { code?: string }).code;
  }
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("fp3-post-owner", "FP3 Posting Org");
  finance = await createTestUser("fp3-post-fin");
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: finance.id,
    role: "finance",
  });
  expect(error).toBeNull();
  // Account A (••••4410), in force since 1 Jan 2026.
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  today = rows[0]!.d;
});

afterAll(async () => {
  await db?.end();
});

describe("the account a posted invoice prints", () => {
  let accountB: string;
  let accountC: string;

  it("refuses a backdated issue date whose account was replaced since (M3)", async () => {
    // Account B took effect yesterday; A was in force three days ago.
    accountB = await approvedAccount("2222", "now() - interval '1 day'");
    await db.query("select private.apply_due_org_bank_accounts($1)", [owner.orgId]);

    await runMutation(ctx(), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: seed.coastline.clientId,
    });
    const draft = await draftOf(seed.coastline.contractId);
    const backdated = addDays(today, -3);

    // The server path: the draft's warning blocks posting, with the day to use.
    const message = await refusal(() =>
      runMutation(ctx(), postInvoiceSpec, {
        invoiceId: draft.id,
        expectedSha: draft.sha,
        issueDate: backdated,
      }),
    );
    expect(message).toMatch(/^Your company bank account changed on .+, after this issue date\./);

    // The database refuses it too, whatever the server sends.
    const { error } = await admin.rpc("post_invoice", {
      p_organisation_id: owner.orgId,
      p_actor: finance.id,
      p_invoice_id: draft.id,
      p_issue_date: backdated,
      p_inputs_sha256: draft.sha,
      // Slice 6.10b: the terms the server would send; private.post_invoice refuses first.
      p_terms_days: 30,
    });
    expect(error?.code).toBe("MLINO");
    const { rows } = await db.query<{ lifecycle: string }>(
      "select lifecycle from public.invoices where id = $1",
      [draft.id],
    );
    expect(rows[0]!.lifecycle).toBe("draft");
  });

  it("prints the account in use during another's hold, and its posted_at agrees with the PDF (L4)", async () => {
    // Account C approved, on hold until tomorrow.
    accountC = await approvedAccount("3333", "now() + interval '1 day'");
    const draft = await draftOf(seed.coastline.contractId);
    await runMutation(ctx(), postInvoiceSpec, {
      invoiceId: draft.id,
      expectedSha: draft.sha,
      issueDate: today,
    });
    expect(await postedBank(draft.id)).toEqual({
      bank: accountB,
      doc_bank: accountB,
      posted_at_ok: true,
    });
  });

  it("prints the new account once the hold has ended (L4)", async () => {
    await endHold(accountC);
    await runMutation(ctx(), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: seed.marina.clientId,
    });
    const draft = await draftOf(seed.marina.contractId);
    await runMutation(ctx(), postInvoiceSpec, {
      invoiceId: draft.id,
      expectedSha: draft.sha,
      issueDate: today,
    });
    expect(await postedBank(draft.id)).toEqual({
      bank: accountC,
      doc_bank: accountC,
      posted_at_ok: true,
    });
  });

  it("a draft made before the account changed is stale (L2)", async () => {
    await runMutation(ctx(), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: seed.greenfield.clientId,
    });
    const draft = await draftOf(seed.greenfield.contractId);
    // C's hold has ended: apply it, so another request can be raised.
    await db.query("select private.apply_due_org_bank_accounts($1)", [owner.orgId]);
    // Another account takes effect between the draft and the posting.
    const accountD = await approvedAccount("4444", "now() - interval '1 second'");
    await db.query("select private.apply_due_org_bank_accounts($1)", [owner.orgId]);
    const message = await refusal(() =>
      runMutation(ctx(), postInvoiceSpec, {
        invoiceId: draft.id,
        expectedSha: draft.sha,
        issueDate: today,
      }),
    );
    expect(message).toBe(STALE_MESSAGE);
    const { rows } = await db.query<{ lifecycle: string }>(
      "select lifecycle from public.invoices where id = $1",
      [draft.id],
    );
    expect(rows[0]!.lifecycle).toBe("draft");
    expect(accountD).toBeTruthy();
  });
});
