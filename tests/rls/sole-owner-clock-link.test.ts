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
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  insertMembershipAsOwner,
  pgClient,
  type Client,
  type TenantUser,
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

interface Sole {
  owner: TenantUser;
  worker: string;
}

/** A one-owner company whose owner has an employee record with their own email. */
async function soleOwner(label: string, record = true): Promise<Sole> {
  const owner = await createTenantUser(`mc3-${label}`, `Sole ${label} Ltd`);
  await passwordChosenLongAgo(owner.id);
  const worker = record ? await addWorker(owner.orgId, { email: owner.email }) : "";
  await sessionStarted(owner.client, 0);
  return { owner, worker };
}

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
      JSON.stringify({ sub: userId, role: "authenticated", amr: [{ method: "otp" }] }),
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
      owner_user_ids: [owner.id],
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
