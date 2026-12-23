/**
 * Freelancer pack FP.3 against the real database: the solo path to change the company bank
 * account (migration 20261203130000; owner decisions of 2 Dec 2026). Only an owner who is the
 * company's only approver, signed in within 5 minutes, may confirm their own change; it waits 7
 * days; the emailed cancel link works once, without signing in, and signs the owner out; a
 * second approver joining during the hold sends it back to normal two-person approval.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/types/db";

import { makeLookup } from "./helpers/bank-lookup";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  insertMembershipAsOwner,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";
import { searchable } from "./helpers/searchable";

let admin: Client;
let db: pg.Client;

const enc = () => `\\x${randomBytes(48).toString("hex")}`;

interface Solo {
  owner: TenantUser;
  admin: TestUser;
  firstId: string;
}

async function request(orgId: string, by: Client, last4: string) {
  const { data: who } = await by.auth.getUser();
  const lookup = await makeLookup(admin, {
    orgId,
    userId: who.user!.id,
    purpose: "company_bank",
    last4,
  });
  const { data, error } = await by.rpc("request_org_bank_account", {
    p_organisation_id: orgId,
    p_id: randomUUID(),
    p_bank_name: "GTBank",
    p_account_name: "Solo Test Ltd",
    p_bank_account_enc: enc(),
    p_bank_account_last4: last4,
    p_bank_code: lookup.bankCode,
    p_bank_lookup_id: lookup.id,
    p_bank_account_digest: lookup.digest,
    p_name_check: "match",
  });
  expect(error).toBeNull();
  return data![0]!;
}

/** The session id in a client's access token. */
async function sessionId(client: Client): Promise<string> {
  const { data } = await client.auth.getSession();
  const token = data.session!.access_token;
  const payload = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as {
    session_id: string;
  };
  return payload.session_id;
}

/** Sets when the client's session started (signing in again starts a new one). */
async function sessionStarted(client: Client, minutesAgo: number) {
  await db.query(
    `update auth.sessions set created_at = now() - make_interval(mins => $2) where id = $1`,
    [await sessionId(client), minutesAgo],
  );
}

/**
 * Rewrites how the client's session was signed in (its amr claim: method and when), then
 * refreshes the token so the new access token carries it. The session itself stays.
 */
async function signedInBy(client: Client, method: string, minutesAgo: number) {
  await db.query(
    `update auth.mfa_amr_claims
     set authentication_method = $2,
       created_at = now() - make_interval(mins => $3),
       updated_at = now() - make_interval(mins => $3)
     where session_id = $1`,
    [await sessionId(client), method, minutesAgo],
  );
  const { error } = await client.auth.refreshSession();
  expect(error).toBeNull();
}

/**
 * Test users get a trusted password "now" (helpers/supabase.ts). A real owner chose theirs long
 * ago; a password chosen in the last 14 days closes the solo path (security review H1).
 */
async function passwordChosenLongAgo(userId: string) {
  await db.query(
    `update auth.users
     set email_confirmed_at = now() - interval '31 days',
       raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
         || jsonb_build_object('password_set_at', to_char((now() - interval '30 days') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
     where id = $1`,
    [userId],
  );
}

/**
 * The first account was added during setup, weeks ago. Without this it takes effect "now", later
 * than a backdated solo hold ends, and would stay the one in force.
 */
async function firstAccountLongAgo(id: string) {
  await db.query("begin");
  try {
    await db.query(
      "alter table public.organisation_bank_accounts disable trigger organisation_bank_accounts_before_update",
    );
    await db.query(
      `update public.organisation_bank_accounts
       set decided_at = now() - interval '20 days', applies_after = now() - interval '20 days',
         activated_at = now() - interval '20 days'
       where id = $1 and status = 'active'`,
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

/**
 * A one-owner company with an admin, an account in force (the first one, added during setup),
 * setup finished, and the owner a member for 8 days.
 */
async function soloCompany(label: string): Promise<Solo> {
  const owner = await createTenantUser(`solo-${label}`, `Solo ${label} Ltd`);
  const first = await request(owner.orgId, owner.client, "1111");
  expect(first).toMatchObject({ status: "active", single_approver: true });
  await db.query("update public.organisations set setup_completed_at = now() where id = $1", [
    owner.orgId,
  ]);
  await joined(owner.orgId, null, 8);
  const adminUser = await createTestUser(`solo-${label}-admin`);
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: adminUser.id,
    role: "admin",
  });
  expect(error).toBeNull();
  await passwordChosenLongAgo(owner.id);
  await firstAccountLongAgo(first.id);
  await sessionStarted(owner.client, 0);
  return { owner, admin: adminUser, firstId: first.id };
}

function confirm(c: Solo, id: string, by: Client = c.owner.client) {
  return by.rpc("confirm_solo_org_bank_account", { p_organisation_id: c.owner.orgId, p_id: id });
}

async function row(id: string) {
  const { rows } = await db.query<{
    status: string;
    solo_change: boolean;
    approved_by: string | null;
    cancelled_by: string | null;
    decided_at: Date | null;
    applies_after: Date | null;
  }>(
    `select status, solo_change, approved_by, cancelled_by, decided_at, applies_after
     from public.organisation_bank_accounts where id = $1`,
    [id],
  );
  return rows[0]!;
}

async function audits(orgId: string, action: string) {
  const { rows } = await db.query<{ after: Record<string, unknown> }>(
    "select after from public.audit_log where organisation_id = $1 and action = $2",
    [orgId, action],
  );
  return rows;
}

async function inForceLast4(orgId: string): Promise<string | null> {
  const { rows } = await db.query<{ bank_account_last4: string }>(
    "select bank_account_last4 from private.org_bank_account_in_force($1, now())",
    [orgId],
  );
  return rows[0]?.bank_account_last4 ?? null;
}

/** Moves a solo change's confirmation `hours` into the past, keeping its 7-day hold. */
async function backdate(id: string, hours: number) {
  await db.query("begin");
  try {
    await db.query(
      "alter table public.organisation_bank_accounts disable trigger organisation_bank_accounts_before_update",
    );
    await db.query(
      `update public.organisation_bank_accounts
       set decided_at = now() - make_interval(hours => $2),
         applies_after = now() - make_interval(hours => $2) + interval '7 days'
       where id = $1 and status = 'approved'`,
      [id, hours],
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

/**
 * The server marks a held change's email (with the cancel link) as sent, while its hold runs.
 * Until then the change is not in force (security review M2, second pass).
 */
async function markNotified(id: string) {
  const { error } = await admin
    .from("organisation_bank_accounts")
    .update({ approved_notified_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "approved");
  expect(error).toBeNull();
}

/** Sets when a member joined (memberships.created_at), `days` ago. */
async function joined(orgId: string, userId: string | null, days: number) {
  // approver_since is kept by an ENABLE ALWAYS trigger (security re-review M-A): a member who was
  // an owner or finance user from the start became one when they joined.
  await db.query("begin");
  try {
    await db.query("alter table public.memberships disable trigger memberships_set_approver_since");
    await db.query(
      `update public.memberships
       set created_at = now() - make_interval(days => $3),
         approver_since = case when role::text in ('owner', 'finance')
           then now() - make_interval(days => $3) end
       where organisation_id = $1 and ($2::uuid is null or user_id = $2::uuid)`,
      [orgId, userId, days],
    );
    await db.query(
      "alter table public.memberships enable always trigger memberships_set_approver_since",
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

function decide(by: Client, orgId: string, id: string) {
  return by.rpc("decide_org_bank_account", {
    p_organisation_id: orgId,
    p_id: id,
    p_decision: "approve",
  });
}

/** A cancel link as the server records it: id, secret, and the hash stored. */
async function issueLink(accountId: string, userId: string) {
  const id = randomUUID();
  const secret = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(secret).digest();
  const { data, error } = await admin.rpc("issue_solo_bank_cancel_token", {
    p_account_id: accountId,
    p_user_id: userId,
    p_token_id: id,
    p_token_hash: `\\x${hash.toString("hex")}`,
  });
  expect(error).toBeNull();
  expect(data).toBe(id);
  return { id, hashHex: `\\x${hash.toString("hex")}` };
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db.end();
});

describe("confirming alone", () => {
  it("lets the only owner confirm after a fresh sign-in: 7-day hold, no approver, audited", async () => {
    const c = await soloCompany("ok");
    const req = await request(c.owner.orgId, c.owner.client, "2222");
    expect(req.status).toBe("pending");
    const { data, error } = await confirm(c, req.id);
    expect(error).toBeNull();
    expect(data?.[0]?.status).toBe("approved");
    const stored = await row(req.id);
    expect(stored).toMatchObject({ status: "approved", solo_change: true, approved_by: null });
    expect(stored.applies_after!.getTime() - stored.decided_at!.getTime()).toBe(7 * 86_400_000);
    const logged = await audits(c.owner.orgId, "billing.bank_account_solo_change");
    expect(logged).toHaveLength(1);
    // The account's last 4, looked for in everything but the ids and times, which hold it by chance.
    expect(searchable(logged[0])).not.toContain("2222");
  });

  it("refuses a sign-in older than 5 minutes", async () => {
    const c = await soloCompany("stale");
    const req = await request(c.owner.orgId, c.owner.client, "2222");
    await sessionStarted(c.owner.client, 10);
    const { error } = await confirm(c, req.id);
    expect(error?.code).toBe("MLOS1");
    expect((await row(req.id)).status).toBe("pending");
  });

  it("refuses a company with a second owner or a finance user (two-person rule)", async () => {
    const withFinance = await soloCompany("fin");
    const finance = await createTestUser("solo-fin-finance");
    await insertMembership(admin, {
      organisation_id: withFinance.owner.orgId,
      user_id: finance.id,
      role: "finance",
    });
    const a = await request(withFinance.owner.orgId, withFinance.owner.client, "2222");
    expect((await confirm(withFinance, a.id)).error?.code).toBe("MLOB1");

    const withOwner = await soloCompany("own2");
    const second = await createTestUser("solo-own2-second");
    await insertMembershipAsOwner(withOwner.owner.orgId, second.id, "owner");
    const b = await request(withOwner.owner.orgId, withOwner.owner.client, "2222");
    expect((await confirm(withOwner, b.id)).error?.code).toBe("MLOB1");
    // Nor through the ordinary approve.
    const { error } = await withOwner.owner.client.rpc("decide_org_bank_account", {
      p_organisation_id: withOwner.owner.orgId,
      p_id: b.id,
      p_decision: "approve",
    });
    expect(error?.code).toBe("MLOB1");
    expect((await row(b.id)).status).toBe("pending");
  });

  it("refuses anyone but the owner", async () => {
    const c = await soloCompany("nonowner");
    await sessionStarted(c.admin.client, 0);
    const mine = await request(c.owner.orgId, c.admin.client, "2222");
    const { error } = await confirm(c, mine.id, c.admin.client);
    expect(error?.code).toBe("42501");
    expect((await row(mine.id)).status).toBe("pending");
    // The secret key has no session at all.
    const { error: keyError } = await confirm(c, mine.id, admin);
    expect(keyError).not.toBeNull();
    expect((await row(mine.id)).status).toBe("pending");
  });

  it("refuses a membership younger than 7 days, and the first account's path stays its own", async () => {
    const c = await soloCompany("new");
    await joined(c.owner.orgId, null, 0);
    const req = await request(c.owner.orgId, c.owner.client, "2222");
    expect((await confirm(c, req.id)).error?.code).toBe("MLOS2");
  });

  it("can't be written by hand into the audit log", async () => {
    const c = await soloCompany("audit");
    const { error } = await c.owner.client.rpc("log_audit", {
      p_organisation_id: c.owner.orgId,
      p_action: "billing.bank_account_solo_change",
      p_entity: "organisation_bank_accounts",
    });
    expect(error?.code).toBe("42501");
  });
});

describe("the 7-day hold", () => {
  it("keeps the old account in force for 7 days, then applies it, and allows one in 30 days", async () => {
    const c = await soloCompany("hold");
    const req = await request(c.owner.orgId, c.owner.client, "3333");
    expect((await confirm(c, req.id)).error).toBeNull();
    expect(await inForceLast4(c.owner.orgId)).toBe("1111");
    await markNotified(req.id);

    // 6 days 23 hours later: still on hold.
    await backdate(req.id, 7 * 24 - 1);
    await db.query("select private.apply_due_org_bank_accounts($1)", [c.owner.orgId]);
    expect((await row(req.id)).status).toBe("approved");
    expect(await inForceLast4(c.owner.orgId)).toBe("1111");
    // Moving it to active by hand is refused during the hold.
    await expect(
      db.query("update public.organisation_bank_accounts set status = 'active' where id = $1", [
        req.id,
      ]),
    ).rejects.toMatchObject({ code: "MLOB3" });

    // 7 days and an hour later: in use, and the first account retired.
    await backdate(req.id, 7 * 24 + 1);
    expect(await inForceLast4(c.owner.orgId)).toBe("3333");
    await db.query("select private.apply_due_org_bank_accounts($1)", [c.owner.orgId]);
    expect((await row(req.id)).status).toBe("active");
    expect((await row(c.firstId)).status).toBe("retired");
    expect(await audits(c.owner.orgId, "billing.bank_account_solo_change_applied")).toHaveLength(1);

    // Another solo change within 30 days is refused.
    await sessionStarted(c.owner.client, 0);
    const next = await request(c.owner.orgId, c.owner.client, "4444");
    expect((await confirm(c, next.id)).error?.code).toBe("MLOS2");
  });
});

describe("the cancel link", () => {
  it("cancels once, without signing in, and signs the owner out everywhere", async () => {
    const c = await soloCompany("cancel");
    const req = await request(c.owner.orgId, c.owner.client, "5555");
    expect((await confirm(c, req.id)).error).toBeNull();
    const link = await issueLink(req.id, c.owner.id);

    // Signed-in users can't issue, read or use links.
    const { error: asUser } = await c.owner.client.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: link.hashHex,
    });
    expect(asUser).not.toBeNull();
    const { error: lookupAsUser } = await c.owner.client.rpc("solo_bank_cancel_token_lookup", {
      p_token_id: link.id,
    });
    expect(lookupAsUser).not.toBeNull();

    // A wrong secret does nothing.
    const wrong = `\\x${createHash("sha256").update("not the secret").digest("hex")}`;
    const { error: wrongError } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: wrong,
    });
    expect(wrongError?.code).toBe("MLOS6");
    expect((await row(req.id)).status).toBe("approved");

    const { rows: before } = await db.query(
      "select count(*)::int as n from auth.sessions where user_id = $1",
      [c.owner.id],
    );
    expect(before[0].n).toBeGreaterThan(0);

    const { data, error } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: link.hashHex,
    });
    expect(error).toBeNull();
    expect(data).toBe(req.id);
    expect(await row(req.id)).toMatchObject({ status: "cancelled", cancelled_by: c.owner.id });
    expect(await inForceLast4(c.owner.orgId)).toBe("1111");
    const logged = await audits(c.owner.orgId, "billing.bank_account_solo_change_cancelled");
    expect(logged).toHaveLength(1);
    expect(logged[0]!.after).toMatchObject({ channel: "email_link" });
    const { rows: after } = await db.query(
      "select count(*)::int as n from auth.sessions where user_id = $1",
      [c.owner.id],
    );
    expect(after[0].n).toBe(0);

    // Used once.
    const { error: again } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: link.hashHex,
    });
    expect(again?.code).toBe("MLOS6");

    // The token row keeps only the hash and is never changed again or deleted.
    await expect(
      db.query("update private.solo_bank_cancel_tokens set used_at = null where id = $1", [
        link.id,
      ]),
    ).rejects.toMatchObject({ code: "MLOS6" });
    await expect(
      db.query("delete from private.solo_bank_cancel_tokens where id = $1", [link.id]),
    ).rejects.toMatchObject({ code: "MLOS6" });
  });

  it("is refused once the hold has ended, and the secret key can't cancel without a link", async () => {
    const c = await soloCompany("late");
    const req = await request(c.owner.orgId, c.owner.client, "6666");
    expect((await confirm(c, req.id)).error).toBeNull();
    const link = await issueLink(req.id, c.owner.id);
    const { error: noLink } = await admin
      .from("organisation_bank_accounts")
      .update({ status: "cancelled" })
      .eq("id", req.id);
    expect(noLink?.code).toBe("42501");

    await backdate(req.id, 7 * 24 + 1);
    const { error } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: link.hashHex,
    });
    expect(error?.code).toBe("MLOS7");
    expect((await row(req.id)).status).toBe("approved");
  });
});

describe("a second approver joining during the hold", () => {
  it("sends the change back to normal two-person approval", async () => {
    const c = await soloCompany("join");
    const req = await request(c.owner.orgId, c.owner.client, "7777");
    expect((await confirm(c, req.id)).error).toBeNull();
    const link = await issueLink(req.id, c.owner.id);

    const finance = await createTestUser("solo-join-finance");
    const { error: joinError } = await insertMembership(admin, {
      organisation_id: c.owner.orgId,
      user_id: finance.id,
      role: "finance",
    });
    expect(joinError).toBeNull();

    expect(await row(req.id)).toMatchObject({
      status: "pending",
      solo_change: false,
      decided_at: null,
      applies_after: null,
    });
    expect(await audits(c.owner.orgId, "billing.bank_account_solo_change_reverted")).toHaveLength(
      1,
    );

    // The link no longer cancels anything; the owner can't confirm alone again.
    const { error: linkError } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: link.hashHex,
    });
    expect(linkError?.code).toBe("MLOS7");
    await sessionStarted(c.owner.client, 0);
    expect((await confirm(c, req.id)).error?.code).toBe("MLOB1");

    // The finance user, who just joined, approves it: two-person approval, and because they are
    // new it waits 7 days with the cancel link (owner decision of 3 Dec 2026), not 72 hours.
    const { data, error } = await finance.client.rpc("decide_org_bank_account", {
      p_organisation_id: c.owner.orgId,
      p_id: req.id,
      p_decision: "approve",
    });
    expect(error).toBeNull();
    expect(data?.[0]?.status).toBe("approved");
    const stored = await row(req.id);
    expect(stored).toMatchObject({ solo_change: false, approved_by: finance.id });
    expect(stored.applies_after!.getTime() - stored.decided_at!.getTime()).toBe(7 * 24 * 3_600_000);
  });

  it("can't be undone by hand while the company still has one approver", async () => {
    const c = await soloCompany("norevert");
    const req = await request(c.owner.orgId, c.owner.client, "8888");
    expect((await confirm(c, req.id)).error).toBeNull();
    await expect(
      db.query("update public.organisation_bank_accounts set status = 'pending' where id = $1", [
        req.id,
      ]),
    ).rejects.toMatchObject({ code: "MLOB4" });
  });
});

describe("security review H1: a fresh PASSWORD sign-in, no recent recovery", () => {
  it("refuses a password typed more than 5 minutes ago, even in a session started now", async () => {
    const c = await soloCompany("amr-stale");
    const req = await request(c.owner.orgId, c.owner.client, "2222");
    await signedInBy(c.owner.client, "password", 10);
    await sessionStarted(c.owner.client, 0);
    expect((await confirm(c, req.id)).error?.code).toBe("MLOS1");
    expect((await row(req.id)).status).toBe("pending");
  });

  it("refuses a session opened from an emailed link, however recent", async () => {
    const c = await soloCompany("amr-otp");
    const req = await request(c.owner.orgId, c.owner.client, "2222");
    await signedInBy(c.owner.client, "otp", 0);
    await sessionStarted(c.owner.client, 0);
    expect((await confirm(c, req.id)).error?.code).toBe("MLOS1");
    expect((await row(req.id)).status).toBe("pending");
  });

  it("closes the path for 14 days after a recovery link or a password chosen from one", async () => {
    const c = await soloCompany("recovery");
    const req = await request(c.owner.orgId, c.owner.client, "2222");
    await db.query(
      "update auth.users set recovery_sent_at = now() - interval '2 days' where id = $1",
      [c.owner.id],
    );
    const first = await confirm(c, req.id);
    expect(first.error?.code).toBe("MLOS2");
    expect(first.error?.message).toMatch(/last 14 days/);
    const { data: status } = await c.owner.client.rpc("solo_bank_change_status", {
      p_organisation_id: c.owner.orgId,
    });
    expect(status).toBe("recent_recovery");

    await db.query(
      "update auth.users set recovery_sent_at = now() - interval '15 days' where id = $1",
      [c.owner.id],
    );
    await db.query(
      `update auth.users
       set raw_app_meta_data = raw_app_meta_data
         || jsonb_build_object('password_set_at', to_char((now() - interval '1 day') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
       where id = $1`,
      [c.owner.id],
    );
    expect((await confirm(c, req.id)).error?.code).toBe("MLOS2");

    await passwordChosenLongAgo(c.owner.id);
    expect((await confirm(c, req.id)).error).toBeNull();
  });
});

describe("security review H2: an approver removed or demoted", () => {
  it("closes the solo path for 30 days and lists the person for the email, once", async () => {
    const c = await soloCompany("left");
    const finance = await createTestUser("solo-left-finance");
    await insertMembership(admin, {
      organisation_id: c.owner.orgId,
      user_id: finance.id,
      role: "finance",
    });
    // Demoted to admin: the owner is the only approver again, but not at once.
    await db.query(
      "update public.memberships set role = 'admin' where organisation_id = $1 and user_id = $2",
      [c.owner.orgId, finance.id],
    );
    const req = await request(c.owner.orgId, c.owner.client, "2222");
    const refused = await confirm(c, req.id);
    expect(refused.error?.code).toBe("MLOS2");
    expect(refused.error?.message).toMatch(/30 days/);

    // The email sweep sees it (secret key only), with the user and "demoted".
    const { data: due, error } = await admin.rpc("company_bank_approver_departures_due", {
      p_organisation_id: c.owner.orgId,
    });
    expect(error).toBeNull();
    expect(due).toHaveLength(1);
    expect(due![0]).toMatchObject({ user_id: finance.id, old_role: "finance", new_role: "admin" });
    const { error: asUser } = await c.owner.client.rpc("company_bank_approver_departures_due", {
      p_organisation_id: c.owner.orgId,
    });
    expect(asUser).not.toBeNull();
    const { error: markError } = await admin.rpc("mark_company_bank_approver_departure_notified", {
      p_id: due![0]!.id,
    });
    expect(markError).toBeNull();
    const { data: after } = await admin.rpc("company_bank_approver_departures_due", {
      p_organisation_id: c.owner.orgId,
    });
    expect(after).toHaveLength(0);

    // Removing them is recorded too; history can't be removed.
    await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
      c.owner.orgId,
      finance.id,
    ]);
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from private.company_bank_approver_departures where organisation_id = $1",
      [c.owner.orgId],
    );
    // Demoted finance -> admin is one; deleting the admin isn't an approver leaving.
    expect(rows[0]!.n).toBe(1);
    await expect(
      db.query("delete from private.company_bank_approver_departures where organisation_id = $1", [
        c.owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLOS8" });

    // 31 days later the path opens again.
    await db.query("begin");
    try {
      await db.query(
        "alter table private.company_bank_approver_departures disable trigger company_bank_approver_departures_guard",
      );
      await db.query(
        "update private.company_bank_approver_departures set departed_at = now() - interval '31 days' where organisation_id = $1",
        [c.owner.orgId],
      );
      await db.query(
        "alter table private.company_bank_approver_departures enable always trigger company_bank_approver_departures_guard",
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    expect((await confirm(c, req.id)).error).toBeNull();
  });

  it("records a finance user removed from the company", async () => {
    const c = await soloCompany("removed");
    const finance = await createTestUser("solo-removed-finance");
    await insertMembership(admin, {
      organisation_id: c.owner.orgId,
      user_id: finance.id,
      role: "finance",
    });
    await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
      c.owner.orgId,
      finance.id,
    ]);
    const { data: due } = await admin.rpc("company_bank_approver_departures_due", {
      p_organisation_id: c.owner.orgId,
    });
    expect(due).toHaveLength(1);
    expect(due![0]).toMatchObject({ user_id: finance.id, old_role: "finance", new_role: null });
    const req = await request(c.owner.orgId, c.owner.client, "2222");
    expect((await confirm(c, req.id)).error?.code).toBe("MLOS2");
  });
});

describe("security review mediums", () => {
  it("a deleted session loses access to the bank account at once", async () => {
    const c = await soloCompany("dead");
    const req = await request(c.owner.orgId, c.owner.client, "5555");
    expect((await confirm(c, req.id)).error).toBeNull();
    const link = await issueLink(req.id, c.owner.id);
    const { error } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: link.hashHex,
    });
    expect(error).toBeNull();
    // The owner's access token is still unexpired, but its session is gone.
    const lookup = await makeLookup(admin, {
      orgId: c.owner.orgId,
      userId: c.owner.id,
      purpose: "company_bank",
      last4: "6666",
    }).catch(() => null);
    const { error: requestError } = await c.owner.client.rpc("request_org_bank_account", {
      p_organisation_id: c.owner.orgId,
      p_id: randomUUID(),
      p_bank_name: "GTBank",
      p_account_name: "Solo Test Ltd",
      p_bank_account_enc: enc(),
      p_bank_account_last4: "6666",
      p_bank_code: lookup?.bankCode ?? "058",
      p_bank_lookup_id: lookup?.id ?? randomUUID(),
      p_bank_account_digest: lookup?.digest ?? "x",
      p_name_check: "match",
    });
    expect(requestError?.code).toBe("42501");
    expect(requestError?.message).toMatch(/Sign in again/);
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.organisation_bank_accounts where organisation_id = $1 and bank_account_last4 = '6666'",
      [c.owner.orgId],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("a cancel link works only for the hold it was sent for", async () => {
    const c = await soloCompany("hold-link");
    const req = await request(c.owner.orgId, c.owner.client, "2222");
    expect((await confirm(c, req.id)).error).toBeNull();
    const link = await issueLink(req.id, c.owner.id);
    // The hold moves (as when a change is sent back and confirmed again): the old link is dead.
    await backdate(req.id, 1);
    const { error } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: link.hashHex,
    });
    expect(error?.code).toBe("MLOS6");
    expect((await row(req.id)).status).toBe("approved");
    // A link for the current hold is a new one, and it works.
    const fresh = await issueLink(req.id, c.owner.id);
    expect(fresh.id).not.toBe(link.id);
    const { error: freshError } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: fresh.id,
      p_token_hash: fresh.hashHex,
    });
    expect(freshError).toBeNull();
    expect((await row(req.id)).status).toBe("cancelled");
  });

  it("counts password re-entries: 5 in 15 minutes, secret key only", async () => {
    const key = `solo-reauth:${randomBytes(16).toString("hex")}`;
    const answers: (boolean | null)[] = [];
    for (let i = 0; i < 6; i += 1) {
      const { data, error } = await admin.rpc("solo_reauth_allowed", { p_key: key });
      expect(error).toBeNull();
      answers.push(data);
    }
    expect(answers).toEqual([true, true, true, true, true, false]);
    const c = await soloCompany("reauth");
    const { error } = await c.owner.client.rpc("solo_reauth_allowed", { p_key: key });
    expect(error).not.toBeNull();
  });
});

describe("the reminder about 24 hours before the hold ends (owner decision, 3 Dec 2026)", () => {
  it("is due within 36 hours of the end, once per hold, and only to the server", async () => {
    const c = await soloCompany("remind");
    const req = await request(c.owner.orgId, c.owner.client, "2222");
    expect((await confirm(c, req.id)).error).toBeNull();
    const due = async () => {
      const { data, error } = await admin.rpc("solo_bank_reminders_due", {
        p_organisation_id: c.owner.orgId,
      });
      expect(error).toBeNull();
      return data ?? [];
    };
    // Just confirmed: 7 days to go, nothing due.
    expect(await due()).toHaveLength(0);

    // 20 hours to go.
    await backdate(req.id, 7 * 24 - 20);
    const rows = await due();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ account_id: req.id, bank_account_last4: "2222" });
    const { data: marked, error } = await admin.rpc("mark_solo_bank_reminder_sent", {
      p_account_id: req.id,
      p_hold_ends_at: rows[0]!.applies_after,
    });
    expect(error).toBeNull();
    expect(marked).toBe(true);
    expect(await due()).toHaveLength(0);
    // Marking again changes nothing.
    await admin.rpc("mark_solo_bank_reminder_sent", {
      p_account_id: req.id,
      p_hold_ends_at: rows[0]!.applies_after,
    });
    const { rows: stored } = await db.query<{ n: number }>(
      "select count(*)::int as n from private.solo_bank_reminders where account_id = $1",
      [req.id],
    );
    expect(stored[0]!.n).toBe(1);

    // Signed-in users can't read or mark reminders.
    const { error: asUser } = await c.owner.client.rpc("solo_bank_reminders_due", {
      p_organisation_id: c.owner.orgId,
    });
    expect(asUser).not.toBeNull();

    // Once the hold has ended there is nothing to remind.
    await backdate(req.id, 7 * 24 + 1);
    expect(await due()).toHaveLength(0);
  });
});

describe("a new member (owner decision, 3 Dec 2026; reviews L1 and M3)", () => {
  async function withFinance(label: string, financeDays: number) {
    const c = await soloCompany(label);
    const finance = await createTestUser(`solo-${label}-fin`);
    const { error } = await insertMembership(admin, {
      organisation_id: c.owner.orgId,
      user_id: finance.id,
      role: "finance",
    });
    expect(error).toBeNull();
    await joined(c.owner.orgId, finance.id, financeDays);
    return { c, finance };
  }

  async function holdOf(id: string) {
    const { rows } = await db.query<{ hours: number; nah: boolean; solo: boolean }>(
      `select (extract(epoch from applies_after - decided_at) / 3600)::int as hours,
         new_approver_hold as nah, solo_change as solo
       from public.organisation_bank_accounts where id = $1`,
      [id],
    );
    return rows[0]!;
  }

  it("an approver who joined 6 days ago gives the change a 7-day hold", async () => {
    const { c, finance } = await withFinance("nah-6", 6);
    const req = await request(c.owner.orgId, c.owner.client, "2626");
    const { error } = await decide(finance.client, c.owner.orgId, req.id);
    expect(error).toBeNull();
    expect(await holdOf(req.id)).toEqual({ hours: 168, nah: true, solo: false });
    expect(await audits(c.owner.orgId, "billing.bank_account_new_approver_hold")).toHaveLength(1);

    // It is reminded about a day before, like a solo change.
    await backdate(req.id, 7 * 24 - 20);
    const { data: due } = await admin.rpc("solo_bank_reminders_due", {
      p_organisation_id: c.owner.orgId,
    });
    expect(due?.[0]).toMatchObject({ account_id: req.id, new_approver_hold: true });

    // Every owner gets a cancel link; it cancels the change without signing in.
    const link = await issueLink(req.id, c.owner.id);
    const { error: cancelError } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: link.hashHex,
    });
    expect(cancelError).toBeNull();
    expect((await row(req.id)).status).toBe("cancelled");
    expect(
      await audits(c.owner.orgId, "billing.bank_account_new_approver_hold_cancelled"),
    ).toHaveLength(1);

    // Nobody writes these events by hand.
    const { error: byHand } = await finance.client.rpc("log_audit", {
      p_organisation_id: c.owner.orgId,
      p_action: "billing.bank_account_new_approver_hold",
      p_entity: "organisation_bank_accounts",
    });
    expect(byHand?.code).toBe("42501");
  });

  it("an approver who joined 8 days ago keeps the 72-hour hold", async () => {
    const { c, finance } = await withFinance("nah-8", 8);
    const req = await request(c.owner.orgId, c.owner.client, "2828");
    const { error } = await decide(finance.client, c.owner.orgId, req.id);
    expect(error).toBeNull();
    expect(await holdOf(req.id)).toEqual({ hours: 72, nah: false, solo: false });
  });

  it("an admin requester who joined 6 days ago gives the change a 7-day hold", async () => {
    const { c, finance } = await withFinance("nah-admin", 8);
    await joined(c.owner.orgId, c.admin.id, 6);
    const req = await request(c.owner.orgId, c.admin.client, "3636");
    const { error } = await decide(finance.client, c.owner.orgId, req.id);
    expect(error).toBeNull();
    expect(await holdOf(req.id)).toEqual({ hours: 168, nah: true, solo: false });
  });

  it("a member of 30 days promoted to finance today is a new approver (security re-review M-A)", async () => {
    const c = await soloCompany("nah-promoted");
    const promoted = await createTestUser("solo-nah-promoted-sup");
    const { error: insertError } = await insertMembership(admin, {
      organisation_id: c.owner.orgId,
      user_id: promoted.id,
      role: "admin",
    });
    expect(insertError).toBeNull();
    await joined(c.owner.orgId, promoted.id, 30);
    // Promoted today: approver_since is now, set by the trigger.
    await db.query(
      "update public.memberships set role = 'finance' where organisation_id = $1 and user_id = $2",
      [c.owner.orgId, promoted.id],
    );
    // Nobody can backdate it directly: the trigger keeps it.
    await db.query(
      `update public.memberships set approver_since = now() - interval '30 days'
       where organisation_id = $1 and user_id = $2`,
      [c.owner.orgId, promoted.id],
    );
    const { rows } = await db.query<{ joined_days: number; approver_recent: boolean }>(
      `select extract(day from now() - created_at)::int as joined_days,
         approver_since > now() - interval '1 hour' as approver_recent
       from public.memberships where organisation_id = $1 and user_id = $2`,
      [c.owner.orgId, promoted.id],
    );
    expect(rows[0]).toEqual({ joined_days: 30, approver_recent: true });

    const req = await request(c.owner.orgId, c.owner.client, "3030");
    const { error } = await decide(promoted.client, c.owner.orgId, req.id);
    expect(error).toBeNull();
    expect(await holdOf(req.id)).toEqual({ hours: 168, nah: true, solo: false });
  });

  it("a requester who joined 6 days ago, approved by the long-standing owner, too", async () => {
    const { c, finance } = await withFinance("nah-req", 6);
    const req = await request(c.owner.orgId, finance.client, "4646");
    const { error } = await decide(c.owner.client, c.owner.orgId, req.id);
    expect(error).toBeNull();
    expect(await holdOf(req.id)).toEqual({ hours: 168, nah: true, solo: false });
  });
});

describe("held changes take effect only once their email went (security review M2)", () => {
  it("stays out of force without the email, and can then only be stopped", async () => {
    const c = await soloCompany("unsent");
    const req = await request(c.owner.orgId, c.owner.client, "5151");
    expect((await confirm(c, req.id)).error).toBeNull();
    await backdate(req.id, 7 * 24 + 1);
    expect(await inForceLast4(c.owner.orgId)).toBe("1111");
    await db.query("select private.apply_due_org_bank_accounts($1)", [c.owner.orgId]);
    expect((await row(req.id)).status).toBe("approved");
    await expect(
      db.query("update public.organisation_bank_accounts set status = 'active' where id = $1", [
        req.id,
      ]),
    ).rejects.toMatchObject({ code: "MLOB3" });
    // Marking it now, after the hold, is refused: it can't come into force late.
    const { error: late } = await admin
      .from("organisation_bank_accounts")
      .update({ approved_notified_at: new Date().toISOString() })
      .eq("id", req.id);
    expect(late?.code).toBe("MLOB4");
    // The owner stops it in the app.
    await sessionStarted(c.owner.client, 0);
    const { error: stopError } = await c.owner.client.rpc("decide_org_bank_account", {
      p_organisation_id: c.owner.orgId,
      p_id: req.id,
      p_decision: "stop",
    });
    expect(stopError).toBeNull();
    expect((await row(req.id)).status).toBe("cancelled");
    expect(await inForceLast4(c.owner.orgId)).toBe("1111");
  });
});

describe("a late email leaves no time to cancel (security re-review L-2)", () => {
  it("counts the email only with at least 24 hours of the hold left", async () => {
    const c = await soloCompany("late-email");
    const req = await request(c.owner.orgId, c.owner.client, "2323");
    expect((await confirm(c, req.id)).error).toBeNull();
    // 23 hours left: too late to count; the change stays out of force.
    await backdate(req.id, 7 * 24 - 23);
    const { error: late } = await admin
      .from("organisation_bank_accounts")
      .update({ approved_notified_at: new Date().toISOString() })
      .eq("id", req.id);
    expect(late?.code).toBe("MLOB4");
    const { rows } = await db.query<{ sent: boolean }>(
      "select approved_notified_at is not null as sent from public.organisation_bank_accounts where id = $1",
      [req.id],
    );
    expect(rows[0]!.sent).toBe(false);
    expect(await inForceLast4(c.owner.orgId)).toBe("1111");
    // 25 hours left: it counts.
    await backdate(req.id, 7 * 24 - 25);
    await markNotified(req.id);
  });
});

describe("the revert reads the clock (money review M1)", () => {
  it("a second approver joining in a transaction begun before the hold ended moves nothing", async () => {
    const c = await soloCompany("revert-clock");
    const req = await request(c.owner.orgId, c.owner.client, "6161");
    expect((await confirm(c, req.id)).error).toBeNull();
    await markNotified(req.id);
    // Everything slow comes first, and the approver's transaction (its now()) begins before the
    // hold's end is set, so it starts before that end however slow the machine is.
    const finance = await createTestUser("solo-revert-clock-fin");
    const tx = await pgClient();
    try {
      await tx.query("begin");
      await tx.query("select now()");
      // The hold ends 2 seconds from now.
      await db.query("begin");
      try {
        await db.query(
          "alter table public.organisation_bank_accounts disable trigger organisation_bank_accounts_before_update",
        );
        await db.query(
          `with t as (select clock_timestamp() + interval '2 seconds' as at)
           update public.organisation_bank_accounts a
           set decided_at = t.at - interval '7 days', applies_after = t.at
           from t
           where a.id = $1`,
          [req.id],
        );
        await db.query(
          "alter table public.organisation_bank_accounts enable always trigger organisation_bank_accounts_before_update",
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
      // The job that puts due accounts in force runs every 5 minutes of the clock. Holding the
      // row keeps it waiting until this transaction ends, so only the join can move the change.
      const held = await tx.query<{ status: string; before_end: boolean }>(
        `select status, now() < applies_after as before_end
         from public.organisation_bank_accounts where id = $1 for update`,
        [req.id],
      );
      expect(held.rows[0]).toEqual({ status: "approved", before_end: true });
      // Past the end of the hold by the clock, though now() is still before it.
      await tx.query(
        `select pg_sleep(greatest(0, extract(epoch from applies_after - clock_timestamp())) + 0.5)
         from public.organisation_bank_accounts where id = $1`,
        [req.id],
      );
      await tx.query(
        "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, 'finance')",
        [c.owner.orgId, finance.id],
      );
      const after = await tx.query<{ status: string; solo_change: boolean; past_end: boolean }>(
        `select status, solo_change, clock_timestamp() > applies_after as past_end
         from public.organisation_bank_accounts where id = $1`,
        [req.id],
      );
      expect(after.rows[0]).toEqual({ status: "approved", solo_change: true, past_end: true });
      await tx.query("commit");
    } finally {
      await tx.end();
    }
    // Never back to waiting: in force, whether or not that job has run since.
    expect(await inForceLast4(c.owner.orgId)).toBe("6161");
  });
});

describe("password changes on any path (security review H1, second pass)", () => {
  it("a password changed outside the app closes the solo path", async () => {
    const c = await soloCompany("pw-change");
    const req = await request(c.owner.orgId, c.owner.client, "7171");
    const password = `${randomBytes(18).toString("base64url")}b2`;
    // With require_current_password on, a session alone can't set a new password.
    const { error: direct } = await c.owner.client.auth.updateUser({ password });
    if (direct) {
      // Refused by Auth; change it as anything else that reaches the stored hash would.
      const { error } = await admin.auth.admin.updateUserById(c.owner.id, { password });
      expect(error).toBeNull();
    }
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from private.password_changes where user_id = $1",
      [c.owner.id],
    );
    expect(rows[0]!.n).toBeGreaterThan(0);

    // Sign in with the new password: a fresh password session, still refused.
    const { apiUrl, publishableKey } = loadLocalEnv();
    const fresh = createClient<Database>(apiUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signIn = await fresh.auth.signInWithPassword({ email: c.owner.email, password });
    expect(signIn.error).toBeNull();
    const { data: status } = await fresh.rpc("solo_bank_change_status", {
      p_organisation_id: c.owner.orgId,
    });
    expect(status).toBe("recent_recovery");
    const { error } = await fresh.rpc("confirm_solo_org_bank_account", {
      p_organisation_id: c.owner.orgId,
      p_id: req.id,
    });
    expect(error?.code).toBe("MLOS2");

    // The history can't be changed.
    await expect(
      db.query("delete from private.password_changes where user_id = $1", [c.owner.id]),
    ).rejects.toMatchObject({ code: "MLOS8" });
  });
});

describe("a cancel by link (security review M1, second pass)", () => {
  it("closes the solo path for 30 days and stops the password counting", async () => {
    const c = await soloCompany("link-close");
    const req = await request(c.owner.orgId, c.owner.client, "8181");
    expect((await confirm(c, req.id)).error).toBeNull();
    const link = await issueLink(req.id, c.owner.id);
    const { error } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: link.hashHex,
    });
    expect(error).toBeNull();
    const { rows } = await db.query<{ blocker: string | null; set_at: string | null }>(
      `select private.solo_bank_change_blocker($1, $2) as blocker,
         (select raw_app_meta_data ->> 'password_set_at' from auth.users where id = $2) as set_at`,
      [c.owner.orgId, c.owner.id],
    );
    expect(rows[0]).toEqual({ blocker: "cancelled_by_link", set_at: null });
  });
});
