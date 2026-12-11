/**
 * Slice MC.3 against the real database (migration 20261206130000_sole_owner_clock_link.sql): a
 * company's only owner links their own manager login to their own employee record in one step.
 * - Works for the only owner, with a password sign-in in the last 5 minutes (FP.3's check), on
 *   the record whose email is their sign-in email: the link is accepted at once, the membership
 *   gets the record, a `manager_clock_link.sole_owner_self_link` audit row is written and the
 *   owners' notice says the owner linked their own login.
 * - Refused: without a fresh password sign-in (MLMCH); after a password reset or emailed link in
 *   the last 14 days (MLMCI); with two owners (MLMCG); for an admin or super admin (MLMC1); for a
 *   record with another email (MLMC2); for an ended record (MLMC5); a record that is new (MLMCB);
 *   through Lira (MLMCD); a second time (MLMC4).
 * - MC.1 stays: an owner still can't start a link to their own login or unlink it (MLMC6).
 * Review fixes (5 Dec 2026):
 * - FP.3's other solo closures: an approver who left in 30 days (MLMCJ), a cancel by link in 30
 *   days (MLMCK), an owner for less than 7 days (MLMCL); two records with the email (MLMCM).
 * - The organisation row lock: a second owner added at the same moment waits or is counted.
 * - More MC.1 refusals: a PIN login, an open invite, another login on the record (MLMC3); another
 *   company's record (MLMC7); the secret key (42501); a stale password or a deleted session (MLMCH).
 * - Once linked: own pay rates, adjustments and the record's pay columns refused (MLPOW, also for a
 *   linked HR manager), the own-pay tick on approval (MLPOA), own day and leave refused.
 * - The audit row, the result and the owners' notice count pay items the owner made themselves.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import type { Database } from "@/types/db";

import { seedSubmittedRun } from "./helpers/payout";
import { SHA } from "./helpers/payroll";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  insertMembershipAsOwner,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  liveClaims,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let counter = 0;

/** Runs one statement as the table owner, with only the `always` triggers firing. */
async function asTableOwner(sql: string, params: unknown[]): Promise<void> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function addWorker(
  orgId: string,
  extra: Partial<Database["public"]["Tables"]["workers"]["Insert"]> = {},
  fresh = false,
): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `SO-${String(counter).padStart(4, "0")}-${randomUUID().slice(0, 4)}`,
      first_name: "Ada",
      last_name: `Owner ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...extra,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  // MC.1 re-review L-C: a record added in the last 7 days can't be linked; age its insert row.
  if (!fresh) {
    await asTableOwner(
      `update public.audit_log set at = now() - interval '8 days'
       where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
      [data!.id],
    );
  }
  return data!.id;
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

/** Sets when the client's session started (as tests/rls/solo-bank-change.test.ts). */
async function sessionStarted(client: Client, minutesAgo: number) {
  await db.query(
    `update auth.sessions set created_at = now() - make_interval(mins => $2) where id = $1`,
    [await sessionId(client), minutesAgo],
  );
}

/**
 * Test users get a trusted password "now"; a password chosen in the last 14 days closes FP.3's
 * solo path, and this one too. A real owner chose theirs long ago.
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
 * Rewrites how the client's session was signed in (its amr claim: method and when), then
 * refreshes the token (as tests/rls/solo-bank-change.test.ts).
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

/** A password typed just now, in a session started now. */
async function freshSignIn(client: Client) {
  await signedInBy(client, "password", 0);
  await sessionStarted(client, 0);
}

/**
 * Sets when a member joined, `days` ago (as tests/rls/solo-bank-change.test.ts): an owner for
 * less than 7 days can't take the one-step link (review fix L3, MLMCL).
 */
async function joined(orgId: string, userId: string | null, days: number) {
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

interface Sole {
  owner: TenantUser;
  worker: string;
}

/**
 * A one-owner company whose owner has an employee record with their own email. The owner joined
 * 30 days ago unless `newOwner`.
 */
async function soleOwner(label: string, record = true, newOwner = false): Promise<Sole> {
  const owner = await createTenantUser(`mc3-${label}`, `Sole ${label} Ltd`);
  await passwordChosenLongAgo(owner.id);
  if (!newOwner) await joined(owner.orgId, owner.id, 30);
  const worker = record ? await addWorker(owner.orgId, { email: owner.email }) : "";
  await sessionStarted(owner.client, 0);
  return { owner, worker };
}

async function addMember(user: TestUser, orgId: string, role: string): Promise<string> {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
  const { rows } = await db.query<{ id: string }>(
    "select id from public.memberships where organisation_id = $1 and user_id = $2",
    [orgId, user.id],
  );
  return rows[0]!.id;
}

/** Ages a record's insert audit row, so it isn't "new" (MLMCB). */
async function settle(workerId: string): Promise<void> {
  await asTableOwner(
    `update public.audit_log set at = now() - interval '8 days'
     where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
    [workerId],
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const link = (client: Client, orgId: string, workerId: string) =>
  client.rpc("link_own_clock_record_sole_owner", {
    p_organisation_id: orgId,
    p_worker_id: workerId,
  });

const option = async (client: Client, orgId: string) => {
  const { data, error } = await client.rpc("sole_owner_clock_link_option", {
    p_organisation_id: orgId,
  });
  expect(error).toBeNull();
  return data as { state: string; worker_id?: string; worker_name?: string } | null;
};

async function workerIdOf(orgId: string, userId: string): Promise<string | null> {
  const { rows } = await db.query<{ worker_id: string | null }>(
    "select worker_id from public.memberships where organisation_id = $1 and user_id = $2",
    [orgId, userId],
  );
  return rows[0]?.worker_id ?? null;
}

/** Runs `sql` as `userId` signed in, in a transaction that is rolled back. */
async function asMember(userId: string, sql: string, params: unknown[], lira = false) {
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      await liveClaims(db, { sub: userId, role: "authenticated", amr: [{ method: "otp" }] }),
    ]);
    if (lira) await db.query("select set_config('metalira.audit_channel', 'lira', true)");
    return await db.query(sql, params);
  } finally {
    await db.query("rollback");
  }
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

describe("the sole owner links their own record (slice MC.3)", () => {
  it("links it in one step with a fresh password sign-in, audited and noticed", async () => {
    const { owner, worker } = await soleOwner("ok");
    const before = await option(owner.client, owner.orgId);
    expect(before).toMatchObject({ state: "available", worker_id: worker });

    const { data, error } = await link(owner.client, owner.orgId, worker);
    expect(error).toBeNull();
    const linkId = (data as { link_id: string }).link_id;
    expect(data).toMatchObject({ organisation_id: owner.orgId, worker_id: worker });

    expect(await workerIdOf(owner.orgId, owner.id)).toBe(worker);
    const { rows: links } = await db.query<{
      status: string;
      requested_by: string;
      manager_user_id: string;
      accepted_at: Date | null;
    }>(
      "select status, requested_by, manager_user_id, accepted_at from public.manager_clock_links where id = $1",
      [linkId],
    );
    expect(links[0]).toMatchObject({
      status: "accepted",
      requested_by: owner.id,
      manager_user_id: owner.id,
    });
    expect(links[0]!.accepted_at).not.toBeNull();

    // The clock-in paths take the link (MC.1's check), and the record is the owner's own.
    const { rows: may } = await db.query<{ linked: boolean }>(
      `select private.membership_clock_linked(m.id) as linked
       from public.memberships m where m.organisation_id = $1 and m.user_id = $2`,
      [owner.orgId, owner.id],
    );
    expect(may[0]!.linked).toBe(true);

    const { rows: audit } = await db.query<{ actor_id: string; after: Record<string, unknown> }>(
      `select actor_id, after from public.audit_log
       where organisation_id = $1 and action = 'manager_clock_link.sole_owner_self_link'
         and entity_id = $2`,
      [owner.orgId, linkId],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor_id).toBe(owner.id);
    expect(audit[0]!.after).toMatchObject({ worker_id: worker, solo_self_link: true, owners: 1 });

    const notice = await admin.rpc("manager_clock_link_owner_notice", { p_link_id: linkId });
    expect(notice.error).toBeNull();
    expect(notice.data).toMatchObject({
      manager_role: "owner",
      self_linked: true,
      manager_user_id: owner.id,
      owner_user_ids: [owner.id],
      own_pay_rates: 0,
      own_open_adjustments: 0,
    });

    expect(await option(owner.client, owner.orgId)).toEqual({ state: "linked" });
    // Twice: refused (MLMC4).
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMC4");
    // MC.1 stays: never unlinking one's own login (MLMC6).
    const unlink = await owner.client.rpc("unlink_manager_clock_link", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
    });
    expect(unlink.error?.code).toBe("MLMC6");
  });

  it("refuses without a password sign-in in the last 5 minutes (MLMCH)", async () => {
    const { owner, worker } = await soleOwner("stale");
    await sessionStarted(owner.client, 10);
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMCH");
    expect(await workerIdOf(owner.orgId, owner.id)).toBeNull();
  });

  it("refuses after a password reset or emailed sign-in link in the last 14 days (MLMCI)", async () => {
    const { owner, worker } = await soleOwner("recovered");
    await db.query(
      "update auth.users set recovery_sent_at = now() - interval '2 days' where id = $1",
      [owner.id],
    );
    expect(await option(owner.client, owner.orgId)).toMatchObject({ state: "recent_recovery" });
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMCI");
    expect(await workerIdOf(owner.orgId, owner.id)).toBeNull();
  });

  it("refuses with two owners, who use MC.1's path (MLMCG)", async () => {
    const { owner, worker } = await soleOwner("two");
    const second = await createTestUser("mc3-second-owner", "Second Owner");
    await insertMembershipAsOwner(owner.orgId, second.id, "owner");
    expect(await option(owner.client, owner.orgId)).toEqual({ state: "other_owners" });
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMCG");
    // The normal path still works: the second owner starts it, MC.1 as before.
    const started = await second.client.rpc("start_manager_clock_link", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
    });
    expect(started.error).toBeNull();
  });

  it("refuses an admin and a super admin, and shows them nothing", async () => {
    const { owner, worker } = await soleOwner("roles");
    for (const role of ["admin", "super_admin"] as const) {
      const user = await createTestUser(`mc3-${role}`, `Sole ${role}`);
      if (role === "admin") {
        const { error } = await insertMembership(admin, {
          organisation_id: owner.orgId,
          user_id: user.id,
          role,
        });
        expect(error).toBeNull();
      } else {
        await insertMembershipAsOwner(owner.orgId, user.id, role);
      }
      const ownRecord = await addWorker(owner.orgId, { email: user.email });
      expect(await option(user.client, owner.orgId)).toBeNull();
      expect((await link(user.client, owner.orgId, ownRecord)).error?.code).toBe("MLMC1");
      expect((await link(user.client, owner.orgId, worker)).error?.code).toBe("MLMC1");
    }
  });

  it("refuses a record with another email (MLMC2)", async () => {
    const { owner } = await soleOwner("other-email", false);
    const someone = await addWorker(owner.orgId, { email: `someone-${randomUUID()}@example.test` });
    expect(await option(owner.client, owner.orgId)).toEqual({ state: "no_record" });
    expect((await link(owner.client, owner.orgId, someone)).error?.code).toBe("MLMC2");
  });

  it("refuses an ended record (MLMC5)", async () => {
    const { owner, worker } = await soleOwner("ended");
    await asTableOwner(
      "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
      [worker],
    );
    expect(await option(owner.client, owner.orgId)).toMatchObject({ state: "ended" });
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMC5");
  });

  it("refuses a record added in the last 7 days (MLMCB)", async () => {
    const { owner } = await soleOwner("new-record", false);
    const fresh = await addWorker(owner.orgId, { email: owner.email }, true);
    expect(await option(owner.client, owner.orgId)).toMatchObject({ state: "record_new" });
    expect((await link(owner.client, owner.orgId, fresh)).error?.code).toBe("MLMCB");
  });

  it("refuses a link asked for through Lira (MLMCD)", async () => {
    const { owner, worker } = await soleOwner("lira");
    await expect(
      asMember(
        owner.id,
        "select public.link_own_clock_record_sole_owner($1, $2)",
        [owner.orgId, worker],
        true,
      ),
    ).rejects.toMatchObject({ code: "MLMCD" });
  });

  it("keeps MC.1's rule that nobody starts a link to their own login (MLMC6)", async () => {
    const { owner, worker } = await soleOwner("start-own");
    const started = await owner.client.rpc("start_manager_clock_link", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
    });
    expect(started.error?.code).toBe("MLMC6");
  });

  it("never answers for another company", async () => {
    const { owner } = await soleOwner("elsewhere-owner");
    const other = await soleOwner("elsewhere-other");
    expect(await option(owner.client, other.owner.orgId)).toBeNull();
    expect((await link(owner.client, other.owner.orgId, other.worker)).error?.code).toBe("MLMC1");
  });
});

describe("FP.3's other solo closures and the records (review fixes L1, L3)", () => {
  it("refuses an owner for less than 7 days (MLMCL), then links once they are not", async () => {
    const { owner, worker } = await soleOwner("too-new", true, true);
    expect(await option(owner.client, owner.orgId)).toMatchObject({
      state: "owner_too_new",
      worker_id: worker,
    });
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMCL");
    await joined(owner.orgId, owner.id, 8);
    await freshSignIn(owner.client);
    expect((await link(owner.client, owner.orgId, worker)).error).toBeNull();
  });

  it("refuses for 30 days after an owner, super admin or finance user left (MLMCJ)", async () => {
    const { owner, worker } = await soleOwner("left");
    await asTableOwner(
      `insert into private.company_bank_approver_departures
         (organisation_id, user_id, old_role, new_role, approvers_left, departed_at)
       values ($1, $2, 'finance', 'admin', 1, now() - interval '29 days')`,
      [owner.orgId, randomUUID()],
    );
    expect(await option(owner.client, owner.orgId)).toMatchObject({ state: "approver_left" });
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMCJ");
    expect(await workerIdOf(owner.orgId, owner.id)).toBeNull();
  });

  it("refuses for 30 days after a change cancelled from an emailed link (MLMCK)", async () => {
    const { owner, worker } = await soleOwner("cancelled");
    // As the table owner with foreign keys off: only the used cancel link matters here.
    await asTableOwner(
      `insert into private.solo_bank_cancel_tokens
         (id, organisation_id, account_id, user_id, token_hash, expires_at, used_at)
       values (gen_random_uuid(), $1, gen_random_uuid(), $2, decode(repeat('ab', 32), 'hex'),
         now() + interval '6 days', now() - interval '1 day')`,
      [owner.orgId, owner.id],
    );
    expect(await option(owner.client, owner.orgId)).toMatchObject({ state: "cancelled_by_link" });
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMCK");
    expect(await workerIdOf(owner.orgId, owner.id)).toBeNull();
  });

  it("refuses when two current records use the owner's email (MLMCM)", async () => {
    const { owner, worker } = await soleOwner("twins");
    await addWorker(owner.orgId, { email: owner.email });
    expect(await option(owner.client, owner.orgId)).toEqual({ state: "several" });
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMCM");
    expect(await workerIdOf(owner.orgId, owner.id)).toBeNull();
  });
});

describe("every MC.1 refusal still applies (review fix L4)", () => {
  it("refuses a record with a PIN login of its own (MLMC3)", async () => {
    const { owner, worker } = await soleOwner("pin");
    const pinUser = await createTestUser("mc3-pin-login", "Pin Login");
    await asTableOwner(
      `insert into public.worker_credentials
         (organisation_id, worker_id, auth_user_id, privacy_notice_accepted_at)
       values ($1, $2, $3, now())`,
      [owner.orgId, worker, pinUser.id],
    );
    expect(await option(owner.client, owner.orgId)).toMatchObject({ state: "has_login" });
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMC3");
  });

  it("refuses a record with an open worker-app invite (MLMC3)", async () => {
    const { owner, worker } = await soleOwner("invite");
    const invite = await owner.client.rpc("create_worker_invites", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [worker],
      p_sent_via: "print",
    });
    expect(invite.error).toBeNull();
    expect(await option(owner.client, owner.orgId)).toMatchObject({ state: "has_login" });
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMC3");
  });

  it("refuses a record another login already holds (MLMC3)", async () => {
    const { owner, worker } = await soleOwner("held");
    const holder = await createTestUser("mc3-held-login", "Held Login");
    await asTableOwner(
      `insert into public.memberships (organisation_id, user_id, role, worker_id)
       values ($1, $2, 'worker'::public.membership_role, $3)`,
      [owner.orgId, holder.id, worker],
    );
    expect(await option(owner.client, owner.orgId)).toMatchObject({ state: "has_login" });
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMC3");
  });

  it("refuses another company's record named with the owner's company (MLMC7)", async () => {
    const { owner } = await soleOwner("mc7");
    const other = await soleOwner("mc7-other");
    expect((await link(owner.client, owner.orgId, other.worker)).error?.code).toBe("MLMC7");
    expect(await workerIdOf(owner.orgId, owner.id)).toBeNull();
  });

  it("never runs with the secret key (42501)", async () => {
    const { owner, worker } = await soleOwner("secret");
    const { error } = await admin.rpc("link_own_clock_record_sole_owner", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
    });
    expect(error?.code).toBe("42501");
    expect(await workerIdOf(owner.orgId, owner.id)).toBeNull();
  });

  it("refuses a password typed more than 5 minutes ago, and a session that ended (MLMCH)", async () => {
    const { owner, worker } = await soleOwner("amr");
    await signedInBy(owner.client, "password", 10);
    await sessionStarted(owner.client, 0);
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("MLMCH");

    await freshSignIn(owner.client);
    await db.query("delete from auth.sessions where id = $1", [await sessionId(owner.client)]);
    // Slice 9.0 (M3): a session that ended is no longer trusted at all, so the owner's role
    // check refuses it (42501) before the fresh-password check (MLMCH) is reached.
    expect((await link(owner.client, owner.orgId, worker)).error?.code).toBe("42501");
    expect(await workerIdOf(owner.orgId, owner.id)).toBeNull();
  });
});

describe("a second owner added at the same moment (security M1, money L3)", () => {
  it("waits on the company's row and counts the new owner (MLMCG)", async () => {
    const { owner, worker } = await soleOwner("race");
    const second = await createTestUser("mc3-race-second", "Race Second");
    const other = await pgClient();
    try {
      // The owner insert's trigger (memberships_solo_bank_revert) locks the company's row.
      await other.query("begin");
      await other.query(
        `insert into public.memberships (organisation_id, user_id, role)
         values ($1, $2, 'owner'::public.membership_role)`,
        [owner.orgId, second.id],
      );
      // A query builder runs only when awaited or then-ed: start it now.
      const pending = link(owner.client, owner.orgId, worker).then((result) => result);
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i += 1) {
        await sleep(100);
        const { rows } = await db.query<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity
           where wait_event_type = 'Lock' and query ilike '%link_own_clock_record_sole_owner%'`,
        );
        waiting = rows[0]!.n > 0;
      }
      expect(waiting).toBe(true);
      await other.query("commit");
      expect((await pending).error?.code).toBe("MLMCG");
    } finally {
      await other.end();
    }
    expect(await workerIdOf(owner.orgId, owner.id)).toBeNull();
  });
});

/** A pending timesheet day for `workerId` (triggers off). */
async function pendingDay(orgId: string, workerId: string): Promise<string> {
  const sheet = randomUUID();
  const line = randomUUID();
  await asTableOwner(
    `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
     values ($1, $2, $3, '2026-11-20', '2026-12-19')`,
    [sheet, orgId, workerId],
  );
  await asTableOwner(
    `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
       shift_assignment_id, shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes,
       status, exceptions)
     values ($1, $2, $3, $4, '2026-11-22', gen_random_uuid(), gen_random_uuid(),
       gen_random_uuid(), 480, 470, 0, 'pending', '{}')`,
    [line, orgId, sheet, workerId],
  );
  return line;
}

/** A one-day annual leave request for `workerId` on a working day ahead, or null at a year end. */
async function leaveRequest(owner: TenantUser, workerId: string): Promise<string | null> {
  const preset = await owner.client.rpc("apply_leave_preset", {
    p_organisation_id: owner.orgId,
    p_preset: "B",
  });
  expect(preset.error).toBeNull();
  const type = await admin
    .from("leave_types")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("code", "annual")
    .single();
  const { rows: t } = await db.query<{ today: string }>(
    "select private.org_today($1)::text as today",
    [owner.orgId],
  );
  const today = t[0]!.today;
  // The Monday after next: a working day in the default week.
  const d = new Date(`${today}T00:00:00Z`);
  const dow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + 15 - dow);
  const day = d.toISOString().slice(0, 10);
  if (day.slice(0, 4) !== today.slice(0, 4)) return null;
  const { rows } = await db.query<{ id: string }>(
    `insert into public.leave_requests
       (organisation_id, worker_id, leave_type_id, leave_year, start_date, end_date, days, reason)
     values ($1, $2, $3, $4, $5, $5, 1, 'Family visit')
     returning id`,
    [owner.orgId, workerId, type.data!.id, Number(day.slice(0, 4)), day],
  );
  return rows[0]!.id;
}

const addOwnPayRate = (client: Client, orgId: string, workerId: string, inDays = 30) =>
  client.rpc("add_pay_rate", {
    p_organisation_id: orgId,
    p_worker_id: workerId,
    p_rate: {
      pay_type: "monthly",
      basic_kobo: "6500000",
      housing_kobo: "3600000",
      transport_kobo: "2400000",
      other_allowances_kobo: "0",
      daily_rate_kobo: null,
      hourly_rate_kobo: null,
      effective_from: addDays(lagosToday(), inDays),
    },
  });

describe("once linked, the owner's own pay, days and leave are someone else's (money M1, M2, L1)", () => {
  it("refuses own pay, asks for the own-pay tick and counts what the owner set before", async () => {
    const s = await soleOwner("pay", false);
    const orgId = s.owner.orgId;
    const hr = await createTestUser("mc3-pay-hr", "Pay HR");
    const second = await createTestUser("mc3-pay-admin", "Pay Admin");
    await addMember(hr, orgId, "hr");
    await addMember(second, orgId, "admin");
    // HR prepares and submits the run; the owner's record is in it.
    const run = await seedSubmittedRun(admin, { ...hr, orgId }, { count: 2 });
    const mine = run.workers[0]!.workerId;
    await asTableOwner("update public.workers set email = $1 where id = $2", [s.owner.email, mine]);
    await settle(mine);

    // Before the link the record isn't the owner's yet: their pay rate is allowed, and counted.
    expect((await addOwnPayRate(s.owner.client, orgId, mine)).error).toBeNull();
    expect(await option(s.owner.client, orgId)).toMatchObject({
      state: "available",
      worker_id: mine,
      other_deciders: 1,
    });

    await freshSignIn(s.owner.client);
    const linked = await link(s.owner.client, orgId, mine);
    expect(linked.error).toBeNull();
    expect(linked.data).toMatchObject({ own_pay_rates: 1, own_open_adjustments: 0 });
    const linkId = (linked.data as { link_id: string }).link_id;
    const { rows: audit } = await db.query<{ after: Record<string, unknown> }>(
      `select after from public.audit_log
       where organisation_id = $1 and action = 'manager_clock_link.sole_owner_self_link'`,
      [orgId],
    );
    expect(audit[0]!.after).toMatchObject({ own_pay_rates: 1, own_open_adjustments: 0 });
    const notice = await admin.rpc("manager_clock_link_owner_notice", { p_link_id: linkId });
    expect(notice.data).toMatchObject({ own_pay_rates: 1, manager_user_id: s.owner.id });

    // Own pay rate, adjustment and pay columns: refused (MLPOW).
    // A later date than the rate above, so only the own-pay rule can refuse it.
    expect((await addOwnPayRate(s.owner.client, orgId, mine, 60)).error?.code).toBe("MLPOW");
    const direct = await s.owner.client.from("pay_rates").insert({
      organisation_id: orgId,
      worker_id: mine,
      pay_type: "monthly",
      basic_kobo: 1,
      effective_from: addDays(lagosToday(), 40),
    } as never);
    expect(direct.error).not.toBeNull();
    const adjustment = await s.owner.client.rpc("add_payroll_adjustment", {
      p_organisation_id: orgId,
      p_run_id: randomUUID(),
      p_worker_id: mine,
      p_kind: "earning",
      p_label: "Bonus",
      p_amount_kobo: "100000",
      p_pensionable: false,
      p_taxable: true,
      p_instalments: 1,
      p_reason: "Own bonus",
    });
    expect(adjustment.error?.code).toBe("MLPOW");
    const ownColumns = await s.owner.client
      .from("workers")
      .update({ tax_state: "Ogun" })
      .eq("id", mine)
      .select("id");
    expect(ownColumns.error?.code).toBe("MLPOW");
    // A column pay doesn't read still saves; HR and the secret key may change the pay columns.
    const name = await s.owner.client
      .from("workers")
      .update({ first_name: "Adaeze" })
      .eq("id", mine)
      .select("id");
    expect(name.error).toBeNull();
    const byHr = await hr.client
      .from("workers")
      .update({ tax_state: "Ogun" })
      .eq("id", mine)
      .select("id");
    expect(byHr.error).toBeNull();
    expect(byHr.data).toHaveLength(1);
    const bySecret = await admin.from("workers").update({ tax_state: "Lagos" }).eq("id", mine);
    expect(bySecret.error).toBeNull();

    // A run holding their payslip: approved only with the own-pay tick (MLPOA).
    const has = await s.owner.client.rpc("payroll_run_has_own_pay", {
      p_organisation_id: orgId,
      p_run_id: run.runId,
    });
    expect(has.data).toBe(true);
    const clock = await admin.rpc("payroll_clock");
    const check = await admin.rpc("record_payroll_approval_check", {
      p_organisation_id: orgId,
      p_run_id: run.runId,
      p_actor: s.owner.id,
      p_inputs_sha256: SHA,
      p_read_started_at: clock.data!,
    });
    expect(check.error).toBeNull();
    const plain = await s.owner.client.rpc("approve_payroll_run", {
      p_organisation_id: orgId,
      p_run_id: run.runId,
    });
    expect(plain.error?.code).toBe("MLPOA");
    const ticked = await s.owner.client.rpc("approve_payroll_run_own_pay", {
      p_organisation_id: orgId,
      p_run_id: run.runId,
    });
    expect(ticked.error).toBeNull();

    // Their own day: never theirs to decide.
    const line = await pendingDay(orgId, mine);
    const approve = await s.owner.client.rpc("approve_timesheet_line", {
      p_organisation_id: orgId,
      p_line_id: line,
    });
    expect(approve.error).not.toBeNull();
    await expect(
      asMember(s.owner.id, "select private.timesheet_assert_decider($1, $2)", [orgId, mine]),
    ).rejects.toMatchObject({ code: "MLTA1" });

    // Their own leave: step 1 and step 2 refused; the admin decides step 1.
    const leave = await leaveRequest(s.owner, mine);
    if (leave) {
      const ownStep1 = await s.owner.client.rpc("decide_leave_line_manager", {
        p_organisation_id: orgId,
        p_request_id: leave,
        p_decision: "approved",
      });
      expect(ownStep1.error).not.toBeNull();
      const step1 = await second.client.rpc("decide_leave_line_manager", {
        p_organisation_id: orgId,
        p_request_id: leave,
        p_decision: "approved",
      });
      expect(step1.error).toBeNull();
      const ownStep2 = await s.owner.client.rpc("decide_leave_hr", {
        p_organisation_id: orgId,
        p_request_id: leave,
        p_decision: "approved",
      });
      expect(ownStep2.error?.code).toBe("MLLQ6");
    }
  });

  it("refuses a linked HR manager's own pay columns too (MLPOW)", async () => {
    const s = await soleOwner("hr-columns", false);
    const orgId = s.owner.orgId;
    const hr = await createTestUser("mc3-columns-hr", "Columns HR");
    await addMember(hr, orgId, "hr");
    const record = await addWorker(orgId, { email: hr.email });
    const started = await s.owner.client.rpc("start_manager_clock_link", {
      p_organisation_id: orgId,
      p_worker_id: record,
    });
    expect(started.error).toBeNull();
    const accepted = await hr.client.rpc("accept_manager_clock_link", {
      p_link_id: (started.data as { link_id: string }).link_id,
    });
    expect(accepted.error).toBeNull();

    const own = await hr.client
      .from("workers")
      .update({ tax_state: "Ogun", nhf_opt_in: true })
      .eq("id", record)
      .select("id");
    expect(own.error?.code).toBe("MLPOW");
    const byOwner = await s.owner.client
      .from("workers")
      .update({ tax_state: "Ogun" })
      .eq("id", record)
      .select("id");
    expect(byOwner.error).toBeNull();
    expect(byOwner.data).toHaveLength(1);
  });
});
