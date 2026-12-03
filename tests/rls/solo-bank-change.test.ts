/**
 * Freelancer pack FP.3 against the real database: the solo path to change the company bank
 * account (migration 20261202110000; owner decisions of 2 Dec 2026). Only an owner who is the
 * company's only approver, signed in within 5 minutes, may confirm their own change; it waits 7
 * days; the emailed cancel link works once, without signing in, and signs the owner out; a
 * second approver joining during the hold sends it back to normal two-person approval.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeLookup } from "./helpers/bank-lookup";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembershipAsOwner,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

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
  await db.query(
    "update public.memberships set created_at = now() - interval '8 days' where organisation_id = $1",
    [owner.orgId],
  );
  const adminUser = await createTestUser(`solo-${label}-admin`);
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: owner.orgId, user_id: adminUser.id, role: "admin" });
  expect(error).toBeNull();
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
    expect(JSON.stringify(logged[0])).not.toContain("2222");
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
    await admin
      .from("memberships")
      .insert({ organisation_id: withFinance.owner.orgId, user_id: finance.id, role: "finance" });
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
    await db.query("update public.memberships set created_at = now() where organisation_id = $1", [
      c.owner.orgId,
    ]);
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
      db.query("update private.solo_bank_cancel_tokens set used_at = null where id = $1", [link.id]),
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
    const { error: joinError } = await admin
      .from("memberships")
      .insert({ organisation_id: c.owner.orgId, user_id: finance.id, role: "finance" });
    expect(joinError).toBeNull();

    expect(await row(req.id)).toMatchObject({
      status: "pending",
      solo_change: false,
      decided_at: null,
      applies_after: null,
    });
    expect(await audits(c.owner.orgId, "billing.bank_account_solo_change_reverted")).toHaveLength(1);

    // The link no longer cancels anything; the owner can't confirm alone again.
    const { error: linkError } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: link.id,
      p_token_hash: link.hashHex,
    });
    expect(linkError?.code).toBe("MLOS7");
    await sessionStarted(c.owner.client, 0);
    expect((await confirm(c, req.id)).error?.code).toBe("MLOB1");

    // The new finance user approves it: the normal 72-hour hold.
    const { data, error } = await finance.client.rpc("decide_org_bank_account", {
      p_organisation_id: c.owner.orgId,
      p_id: req.id,
      p_decision: "approve",
    });
    expect(error).toBeNull();
    expect(data?.[0]?.status).toBe("approved");
    const stored = await row(req.id);
    expect(stored).toMatchObject({ solo_change: false, approved_by: finance.id });
    expect(stored.applies_after!.getTime() - stored.decided_at!.getTime()).toBe(72 * 3_600_000);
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
