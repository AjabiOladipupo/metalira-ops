/**
 * Slice AP.5, the admin portal's support desk, against the real database (migration
 * 20261214090000_admin_support_desk; docs/ADMIN_PORTAL.md "What AP.5 built"):
 * - capabilities: owner and support admins; billing, read-only, customers, aal1 and Lira refused;
 *   a company the admin belongs to (MLPAC); nothing callable signed out; the link issue is the
 *   secret key's only;
 * - the lookup: exact keys (no pay, bank, ID numbers, phone, selfies or locations), exact match in
 *   the chosen company only, logged in both logs, 60 an hour (MLPX4), malformed input (MLPX5);
 * - each fix does only its effect and writes both logs: invites sent again (and issued once),
 *   a password link, 9.0's sign-in lock lifted, a worker's PIN lock lifted, a login signed out
 *   everywhere (only its own sessions); platform admins' logins (MLPX6) and people sharing a
 *   company with the admin (MLPAC) refused; the limits (MLPXA);
 * - the company problems panel: counts and status only.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  SUPPORT_FIXES_PER_HOUR,
  SUPPORT_INVITE_KEYS,
  SUPPORT_LOOKUPS_PER_HOUR,
  SUPPORT_MANAGER_KEYS,
  SUPPORT_PROBLEM_KEYS,
  SUPPORT_RESULT_KEYS,
  SUPPORT_STUCK_KEYS,
  SUPPORT_WORKER_KEYS,
} from "@/lib/admin/support";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let db: pg.Client;
let ownerA: TenantUser; // an owner admin who also owns a customer company (MLPAC)
let support: TestUser;
let billing: TestUser;
let readOnly: TestUser;
let customer: TenantUser; // the customer company's owner
let other: TenantUser; // another customer company
let manager: TestUser; // an HR login in the customer company
let workerLogin: TestUser; // a worker's app login in the customer company
let workerId: string;
let inviteId: string; // a pending manager invite

type Level = "aal2" | "aal1";

async function as<T extends pg.QueryResultRow = Record<string, unknown>>(
  user: { id: string },
  sql: string,
  params: unknown[] = [],
  level: Level = "aal2",
  extra?: () => Promise<unknown>,
): Promise<pg.QueryResult<T>> {
  await db.query("begin");
  try {
    const claims = await liveClaims(db, {
      sub: user.id,
      role: "authenticated",
      aal: level,
      amr:
        level === "aal2"
          ? [
              { method: "totp", timestamp: 2 },
              { method: "password", timestamp: 1 },
            ]
          : [{ method: "password", timestamp: 1 }],
    });
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    if (extra) await extra();
    await db.query("set local role authenticated");
    const result = await db.query<T>(sql, params);
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function code(user: { id: string }, sql: string, params: unknown[] = [], level?: Level) {
  try {
    await as(user, sql, params, level);
    return "none";
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

async function makeAdmin(userId: string, role: string): Promise<void> {
  await db.query(
    "insert into private.platform_admins (user_id, role, since) values ($1, $2, now() - interval '1 minute')",
    [userId, role],
  );
}

type Person = Record<string, unknown> & {
  found: boolean;
  manager: Record<string, unknown> | null;
  invite: Record<string, unknown> | null;
  worker: Record<string, unknown> | null;
};

async function find(admin: { id: string }, orgId: string, query: string): Promise<Person> {
  const { rows } = await as<{ r: Person }>(
    admin,
    "select public.platform_admin_support_find($1, $2) as r",
    [orgId, query],
  );
  return rows[0]!.r;
}

async function companyRows(orgId: string, action: string) {
  const { rows } = await db.query<{
    actor_id: string | null;
    channel: string;
    reason: string | null;
    entity: string;
    entity_id: string | null;
    after: Record<string, unknown> | null;
  }>(
    `select actor_id, channel, reason, entity, entity_id, after from public.audit_log
     where organisation_id = $1 and action = $2 order by at`,
    [orgId, action],
  );
  return rows;
}

async function platformRows(orgId: string, action: string) {
  const { rows } = await db.query<{
    actor_user_id: string | null;
    target_user_id: string | null;
    target: string | null;
    reason: string | null;
    after: Record<string, unknown> | null;
  }>(
    `select actor_user_id, target_user_id, target, reason, after from private.platform_admin_actions
     where subject_organisation_id = $1 and action = $2 order by id`,
    [orgId, action],
  );
  return rows;
}

/** A fresh support admin (each limit test starts from nothing). */
async function freshSupport(label: string): Promise<TestUser> {
  const user = await createTestUser(`ap5-${label}`);
  await makeAdmin(user.id, "support");
  admins.push(user.id);
  return user;
}

const admins: string[] = [];
const REASON = "Customer asked by email";

beforeAll(async () => {
  db = await pgClient();
  ownerA = await createTenantUser("ap5-owner-a", `AP5 Admin Own Co ${randomUUID().slice(0, 6)}`);
  support = await createTestUser("ap5-support");
  billing = await createTestUser("ap5-billing");
  readOnly = await createTestUser("ap5-readonly");
  await makeAdmin(ownerA.id, "owner");
  await makeAdmin(support.id, "support");
  await makeAdmin(billing.id, "billing");
  await makeAdmin(readOnly.id, "read_only");
  admins.push(ownerA.id, support.id, billing.id, readOnly.id);

  customer = await createTenantUser("ap5-customer", `AP5 Customer ${randomUUID().slice(0, 6)}`);
  other = await createTenantUser("ap5-other", `AP5 Other ${randomUUID().slice(0, 6)}`);
  manager = await createTestUser("ap5-manager", "Halima Bello");
  const hr = await insertMembership(adminClient(), {
    organisation_id: customer.orgId,
    user_id: manager.id,
    role: "hr",
  });
  if (hr.error) throw new Error(hr.error.message);

  const { rows: w } = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type,
       start_date, email, phone)
     values ($1, 'AP5-W1', 'Ngozi', 'Eze', 'permanent', '2025-01-06', 'ngozi.ap5@example.test',
       '08031234567')
     returning id`,
    [customer.orgId],
  );
  workerId = w[0]!.id;
  // An invite printed by the owner, then the worker's login (as the invite's acceptance makes it).
  const printed = await customer.client.rpc("create_worker_invites", {
    p_organisation_id: customer.orgId,
    p_worker_ids: [workerId],
    p_sent_via: "print",
  });
  if (printed.error) throw new Error(printed.error.message);
  workerLogin = await createTestUser("ap5-worker-login");
  await db.query(
    `update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"login":"worker"}'
     where id = $1`,
    [workerLogin.id],
  );
  await db.query(
    `insert into public.worker_credentials (organisation_id, worker_id, auth_user_id, privacy_notice_accepted_at)
     values ($1, $2, $3, now())`,
    [customer.orgId, workerId, workerLogin.id],
  );
  await db.query(
    `insert into public.memberships (organisation_id, user_id, role, worker_id)
     values ($1, $2, 'worker', $3)`,
    [customer.orgId, workerLogin.id, workerId],
  );
  const { rows: inv } = await db.query<{ id: string }>(
    `insert into public.membership_invites (organisation_id, email, role, token_hash, created_by)
     values ($1, $2, 'line_manager', $4, $3) returning id`,
    [
      customer.orgId,
      `ap5-pending-${randomUUID().slice(0, 8)}@example.test`,
      customer.id,
      randomBytes(32).toString("hex"),
    ],
  );
  inviteId = inv[0]!.id;
});

afterAll(async () => {
  if (db) {
    await db.query(
      `update private.platform_admins set removed_at = now(), removed_reason = 'removed'
       where removed_at is null and user_id = any($1::uuid[])`,
      [admins],
    );
    await db.end();
  }
});

describe("capabilities", () => {
  it("owner and support admins only; customers, aal1 and Lira refused", async () => {
    const sql = "select public.platform_admin_support_find($1, $2)";
    const args = [customer.orgId, manager.email];
    expect(await code(billing, sql, args)).toBe("MLPA1");
    expect(await code(readOnly, sql, args)).toBe("MLPA1");
    expect(await code(customer, sql, args)).toBe("MLPA1");
    expect(await code(support, sql, args, "aal1")).toBe("MLPA1");
    await expect(
      as(support, sql, args, "aal2", () =>
        db.query("select set_config('metalira.audit_channel', 'lira', true)"),
      ),
    ).rejects.toMatchObject({ code: "MLPA0" });
    const problems = "select public.platform_admin_support_problems($1)";
    expect(await code(readOnly, problems, [customer.orgId])).toBe("MLPA1");
    expect(await code(billing, problems, [customer.orgId])).toBe("MLPA1");
    expect(await code(ownerA, problems, [customer.orgId])).toBe("none");
  });

  it("refuses the admin's own company (MLPAC) for lookups, fixes and problems", async () => {
    expect(
      await code(ownerA, "select public.platform_admin_support_find($1, $2)", [
        ownerA.orgId,
        ownerA.email,
      ]),
    ).toBe("MLPAC");
    expect(
      await code(ownerA, "select public.platform_admin_support_problems($1)", [ownerA.orgId]),
    ).toBe("MLPAC");
    expect(
      await code(ownerA, "select public.platform_admin_support_sign_out($1, $2, $3)", [
        ownerA.orgId,
        ownerA.id,
        REASON,
      ]),
    ).toBe("MLPAC");
  });

  it("nothing is callable signed out; the link issue is the secret key's only", async () => {
    const { rows } = await db.query<{ f: string }>(
      `select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and has_function_privilege('anon', p.oid, 'execute')
         and (p.proname like 'platform_%support%')`,
    );
    expect(rows.map((r) => r.f)).toEqual([]);
    const anon = anonClient();
    expect(
      (
        await anon.rpc("platform_admin_support_find", {
          p_organisation_id: customer.orgId,
          p_query: "x",
        })
      ).error,
    ).not.toBeNull();
    expect(
      await code(support, "select public.platform_support_invite_issue($1, $2)", [
        randomUUID(),
        "a".repeat(64),
      ]),
    ).toBe("42501");
    const { rows: grants } = await db.query<{ ok: boolean }>(
      "select has_function_privilege('authenticated', 'private.platform_support_invite_issue(uuid, text)', 'execute') as ok",
    );
    expect(grants[0]!.ok).toBe(false);
  });
});

describe("the lookup", () => {
  it("finds a manager by exact email: name, email, roles and status only", async () => {
    const r = await find(support, customer.orgId, manager.email.toUpperCase());
    expect(Object.keys(r).sort()).toEqual([...SUPPORT_RESULT_KEYS].sort());
    expect(r).toMatchObject({
      found: true,
      by: "email",
      name: "Halima Bello",
      email: manager.email,
    });
    expect(Object.keys(r.manager!).sort()).toEqual([...SUPPORT_MANAGER_KEYS].sort());
    expect(r.manager).toMatchObject({
      user_id: manager.id,
      roles: ["hr"],
      custom_role: null,
      areas: null,
      sign_in_locked_until: null,
      failed_sign_ins_15m: 0,
    });
    expect(["signed_up", "never_signed_in"]).toContain(r.manager!.status);
    expect(r.invite).toBeNull();
    expect(r.worker).toBeNull();
  });

  it("finds a worker by staff ID; never their phone, pay, bank or location", async () => {
    await db.query(
      `insert into public.worker_consents (organisation_id, worker_id, kind, notice_version, channel)
       values ($1, $2, 'app_notice', '2.0', 'worker_app')`,
      [customer.orgId, workerId],
    );
    const r = await find(support, customer.orgId, "ap5-w1");
    expect(r).toMatchObject({
      found: true,
      by: "staff_id",
      name: "Ngozi Eze",
      email: "ngozi.ap5@example.test",
    });
    expect(r.manager).toBeNull();
    expect(Object.keys(r.worker!).sort()).toEqual([...SUPPORT_WORKER_KEYS].sort());
    expect(r.worker).toMatchObject({
      worker_id: workerId,
      staff_id: "AP5-W1",
      status: "active",
      login_user_id: workerLogin.id,
      pin_held: false,
      lockouts_7d: 0,
      recent_flags: [],
    });
    expect((r.worker!.notices as { kind: string; version: string }[])[0]).toMatchObject({
      kind: "app_notice",
      version: "2.0",
    });
    const text = JSON.stringify(r);
    expect(text).not.toContain("08031234567");
    for (const word of ["phone", "bank", "nin", "bvn", "rsa", "selfie", "location", "pay"]) {
      expect(text.toLowerCase(), word).not.toMatch(new RegExp(`"${word}[a-z_]*":`));
    }
  });

  it("finds a pending manager invite by email, and nothing in another company", async () => {
    const { rows } = await db.query<{ email: string }>(
      "select email from public.membership_invites where id = $1",
      [inviteId],
    );
    const r = await find(support, customer.orgId, rows[0]!.email);
    expect(r.found).toBe(true);
    expect(Object.keys(r.invite!).sort()).toEqual([...SUPPORT_INVITE_KEYS].sort());
    expect(r.invite).toMatchObject({ invite_id: inviteId, role: "line_manager", can_resend: true });
    const elsewhere = await find(support, other.orgId, manager.email);
    expect(elsewhere).toMatchObject({ found: false, manager: null, worker: null, invite: null });
    const noPrefix = await find(support, customer.orgId, manager.email.slice(1));
    expect(noPrefix.found).toBe(false);
  });

  it("logs every lookup in both logs, the company's without the admin", async () => {
    const before = (await companyRows(customer.orgId, "metalira_support.person_looked_up")).length;
    await find(support, customer.orgId, manager.email);
    const rows = await companyRows(customer.orgId, "metalira_support.person_looked_up");
    expect(rows.length).toBe(before + 1);
    expect(rows.at(-1)).toMatchObject({
      actor_id: null,
      channel: "metalira_support",
      reason: "Metalira support",
      entity: "profiles",
      entity_id: manager.id,
    });
    const log = await platformRows(customer.orgId, "support.person_looked_up");
    expect(log.at(-1)).toMatchObject({ actor_user_id: support.id, target_user_id: manager.id });
  });

  it("refuses malformed input (MLPX5) and stops at 60 lookups an hour (MLPX4)", async () => {
    const sql = "select public.platform_admin_support_find($1, $2)";
    expect(await code(support, sql, [customer.orgId, "a%"])).toBe("MLPX5");
    expect(await code(support, sql, [customer.orgId, "@example.test"])).toBe("MLPX5");
    const busy = await freshSupport("busy");
    await db.query(
      `insert into private.platform_admin_actions (actor_user_id, action, subject_organisation_id)
       select $1, 'support.person_looked_up', $2 from generate_series(1, $3::int)`,
      [busy.id, other.orgId, SUPPORT_LOOKUPS_PER_HOUR - 1],
    );
    expect(await code(busy, sql, [customer.orgId, manager.email])).toBe("none");
    expect(await code(busy, sql, [customer.orgId, manager.email])).toBe("MLPX4");
  });
});

describe("fixes", () => {
  it("lifts a worker's PIN lock and nothing else; a hold or no lock is refused", async () => {
    const sql = "select public.platform_admin_support_unlock_pin($1, $2, $3)";
    expect(await code(support, sql, [customer.orgId, workerId, REASON])).toBe("MLPX8");
    await db.query(
      `update public.worker_credentials set failed_attempts = 5, locked_until = now() + interval '10 minutes'
       where worker_id = $1`,
      [workerId],
    );
    const before = await db.query(
      "select to_jsonb(c) - array['failed_attempts', 'locked_until', 'updated_at'] as j from public.worker_credentials c where worker_id = $1",
      [workerId],
    );
    expect(await code(support, sql, [customer.orgId, workerId, "x"])).toBe("MLPAJ");
    expect(await code(support, sql, [customer.orgId, workerId, REASON])).toBe("none");
    const after = await db.query(
      "select failed_attempts, locked_until, to_jsonb(c) - array['failed_attempts', 'locked_until', 'updated_at'] as j from public.worker_credentials c where worker_id = $1",
      [workerId],
    );
    expect(after.rows[0]).toMatchObject({ failed_attempts: 0, locked_until: null });
    expect(after.rows[0]!.j).toEqual(before.rows[0]!.j);
    expect(
      (await companyRows(customer.orgId, "metalira_support.worker_sign_in_unlocked")).at(-1),
    ).toMatchObject({
      actor_id: null,
      channel: "metalira_support",
      entity_id: workerId,
    });
    expect((await platformRows(customer.orgId, "support.pin_unlocked")).at(-1)).toMatchObject({
      actor_user_id: support.id,
      reason: REASON,
    });
    await db.query(
      `update public.worker_credentials set locked_until = now() + interval '10 minutes', held_at = now()
       where worker_id = $1`,
      [workerId],
    );
    expect(await code(support, sql, [customer.orgId, workerId, REASON])).toBe("MLPX9");
    await db.query(
      "update public.worker_credentials set locked_until = null, held_at = null where worker_id = $1",
      [workerId],
    );
  });

  it("lifts 9.0's sign-in lock for that address only; the network address's count stays", async () => {
    const sql = "select public.platform_admin_support_unlock_sign_in($1, $2, $3)";
    expect(await code(support, sql, [customer.orgId, manager.id, REASON])).toBe("MLPX8");
    const ipKey = `ip:${"e".repeat(64)}`;
    const otherKey = `email:${"f".repeat(64)}`;
    await db.query(
      `insert into private.password_sign_in_locks (key, locked_until)
       values (private.platform_support_sign_in_key($1), now() + interval '10 minutes'),
              ($2, now() + interval '10 minutes')`,
      [manager.email, otherKey],
    );
    await db.query(
      `insert into private.password_sign_in_attempts (attempt_id, key, outcome)
       select gen_random_uuid(), private.platform_support_sign_in_key($1), 'failed' from generate_series(1, 10)
       union all select gen_random_uuid(), $2, 'failed'
       union all select gen_random_uuid(), $3, 'failed'`,
      [manager.email, ipKey, otherKey],
    );
    const locked = await find(support, customer.orgId, manager.email);
    expect(locked.manager!.sign_in_locked_until).not.toBeNull();
    expect(locked.manager!.failed_sign_ins_15m).toBe(10);
    expect(await code(support, sql, [customer.orgId, manager.id, REASON])).toBe("none");
    const { rows } = await db.query<{ key: string; live: boolean }>(
      `select l.key, l.locked_until > now() as live from private.password_sign_in_locks l
       where l.key in (private.platform_support_sign_in_key($1), $2)`,
      [manager.email, otherKey],
    );
    expect(rows.find((r) => r.key === otherKey)!.live).toBe(true);
    expect(rows.filter((r) => r.key !== otherKey).every((r) => !r.live)).toBe(true);
    const { rows: left } = await db.query<{ key: string; n: number }>(
      `select key, count(*)::int as n from private.password_sign_in_attempts
       where key in (private.platform_support_sign_in_key($1), $2, $3) group by key`,
      [manager.email, ipKey, otherKey],
    );
    expect(Object.fromEntries(left.map((r) => [r.key, r.n]))).toEqual({
      [ipKey]: 1,
      [otherKey]: 1,
    });
    expect(
      (await companyRows(customer.orgId, "metalira_support.sign_in_unlocked")).at(-1),
    ).toMatchObject({
      actor_id: null,
      entity_id: manager.id,
    });
    await db.query("delete from private.password_sign_in_locks where key = $1", [otherKey]);
    await db.query("delete from private.password_sign_in_attempts where key in ($1, $2)", [
      ipKey,
      otherKey,
    ]);
  });

  it("signs one login out everywhere and nobody else", async () => {
    for (const id of [manager.id, manager.id, customer.id]) {
      await db.query(
        "insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), $1, now(), now())",
        [id],
      );
    }
    const count = async (id: string) =>
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from auth.sessions where user_id = $1",
          [id],
        )
      ).rows[0]!.n;
    const ownerSessions = await count(customer.id);
    const { rows } = await as<{ n: number }>(
      support,
      "select public.platform_admin_support_sign_out($1, $2, $3) as n",
      [customer.orgId, manager.id, REASON],
    );
    expect(rows[0]!.n).toBeGreaterThanOrEqual(2);
    expect(await count(manager.id)).toBe(0);
    expect(await count(customer.id)).toBe(ownerSessions);
    expect(
      (await companyRows(customer.orgId, "metalira_support.signed_out_everywhere")).at(-1),
    ).toMatchObject({
      actor_id: null,
      channel: "metalira_support",
    });
    // A worker's app login too.
    expect(
      await code(support, "select public.platform_admin_support_sign_out($1, $2, $3)", [
        customer.orgId,
        workerLogin.id,
        REASON,
      ]),
    ).toBe("none");
    // Someone outside the company: refused.
    expect(
      await code(support, "select public.platform_admin_support_sign_out($1, $2, $3)", [
        customer.orgId,
        other.id,
        REASON,
      ]),
    ).toBe("MLPX6");
  });

  it("refuses a platform admin's login and anyone sharing a company with the admin", async () => {
    // A read-only admin who is also a member of the customer company.
    await insertMembership(adminClient(), {
      organisation_id: customer.orgId,
      user_id: readOnly.id,
      role: "line_manager",
    });
    const out = "select public.platform_admin_support_sign_out($1, $2, $3)";
    expect(await code(support, out, [customer.orgId, readOnly.id, REASON])).toBe("MLPX6");
    expect(
      await code(support, "select public.platform_admin_support_reset_link($1, $2, $3)", [
        customer.orgId,
        readOnly.id,
        REASON,
      ]),
    ).toBe("MLPX6");
    // ownerA's own company shares a member with the customer company: refused for ownerA.
    const both = await createTestUser("ap5-both");
    await insertMembership(adminClient(), {
      organisation_id: customer.orgId,
      user_id: both.id,
      role: "line_manager",
    });
    await insertMembership(adminClient(), {
      organisation_id: ownerA.orgId,
      user_id: both.id,
      role: "line_manager",
    });
    expect(await code(ownerA, out, [customer.orgId, both.id, REASON])).toBe("MLPAC");
    expect(await code(support, out, [customer.orgId, both.id, REASON])).toBe("none");
  });

  it("sends a password link to manager logins only, 3 a login a day", async () => {
    const sql = "select public.platform_admin_support_reset_link($1, $2, $3) as r";
    const target = await createTestUser("ap5-reset");
    await insertMembership(adminClient(), {
      organisation_id: customer.orgId,
      user_id: target.id,
      role: "line_manager",
    });
    expect(
      await code(support, "select public.platform_admin_support_reset_link($1, $2, $3)", [
        customer.orgId,
        workerLogin.id,
        REASON,
      ]),
    ).toBe("MLPX6");
    for (let i = 0; i < 3; i += 1) {
      const { rows } = await as<{ r: { email: string } }>(support, sql, [
        customer.orgId,
        target.id,
        REASON,
      ]);
      expect(rows[0]!.r).toEqual({ email: target.email });
    }
    expect(await code(support, sql, [customer.orgId, target.id, REASON])).toBe("MLPXA");
    const log = await platformRows(customer.orgId, "support.password_link_sent");
    expect(log.filter((r) => r.target_user_id === target.id)).toHaveLength(3);
    expect(
      (await companyRows(customer.orgId, "metalira_support.password_link_sent")).filter(
        (r) => r.entity_id === target.id,
      ),
    ).toHaveLength(3);
  });

  it("sends a manager invite again; the server issues its link once", async () => {
    const { rows: before } = await db.query<{ token_hash: string }>(
      "select token_hash from public.membership_invites where id = $1",
      [inviteId],
    );
    const { rows } = await as<{ r: { link_id: string; invite_id: string } }>(
      support,
      "select public.platform_admin_support_resend_manager_invite($1, $2, $3) as r",
      [customer.orgId, inviteId, REASON],
    );
    const { link_id: linkId } = rows[0]!.r;
    // The old link works until the server issues the new one.
    const { rows: still } = await db.query<{ token_hash: string }>(
      "select token_hash from public.membership_invites where id = $1",
      [inviteId],
    );
    expect(still[0]!.token_hash).toBe(before[0]!.token_hash);
    const hash = randomBytes(32).toString("hex");
    const issued = await adminClient().rpc("platform_support_invite_issue", {
      p_link_id: linkId,
      p_token_hash: hash,
    });
    expect(issued.error).toBeNull();
    expect(issued.data).toMatchObject({
      kind: "manager",
      invite_id: inviteId,
      role: "line_manager",
    });
    const { rows: now } = await db.query<{ token_hash: string }>(
      "select token_hash from public.membership_invites where id = $1",
      [inviteId],
    );
    expect(now[0]!.token_hash).toBe(hash);
    const again = await adminClient().rpc("platform_support_invite_issue", {
      p_link_id: linkId,
      p_token_hash: randomBytes(32).toString("hex"),
    });
    expect(again.error?.code).toBe("MLPAF");
    expect(
      (await companyRows(customer.orgId, "metalira_support.invite_resent")).at(-1),
    ).toMatchObject({
      actor_id: null,
      entity_id: inviteId,
    });
    // An owner invite (here AP.3's provisioned one) isn't support's to send.
    const { rows: own } = await db.query<{ id: string }>(
      `insert into public.membership_invites (organisation_id, email, role, token_hash, created_by, provisioned)
       values ($1, $2, 'owner', $3, null, true) returning id`,
      [
        other.orgId,
        `ap5-owner-${randomUUID().slice(0, 8)}@example.test`,
        randomBytes(32).toString("hex"),
      ],
    );
    expect(
      await code(
        support,
        "select public.platform_admin_support_resend_manager_invite($1, $2, $3)",
        [other.orgId, own[0]!.id, REASON],
      ),
    ).toBe("MLPX7");
    // Another company's invite: not found in this one.
    expect(
      await code(
        support,
        "select public.platform_admin_support_resend_manager_invite($1, $2, $3)",
        [customer.orgId, own[0]!.id, REASON],
      ),
    ).toBe("MLPX7");
  });

  it("sends a worker invite again once a day; the new invite replaces the open one", async () => {
    const fresh = await db.query<{ id: string }>(
      `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type,
         start_date, email)
       values ($1, 'AP5-W2', 'Tunde', 'Ade', 'permanent', '2025-01-06', 'tunde.ap5@example.test')
       returning id`,
      [customer.orgId],
    );
    const id = fresh.rows[0]!.id;
    const sql = "select public.platform_admin_support_resend_worker_invite($1, $2, $3) as r";
    // Never invited: nothing to send again.
    expect(await code(support, sql, [customer.orgId, id, REASON])).toBe("MLPX7");
    await customer.client.rpc("create_worker_invites", {
      p_organisation_id: customer.orgId,
      p_worker_ids: [id],
      p_sent_via: "print",
    });
    const { rows } = await as<{ r: { link_id: string; invite_id: string } }>(support, sql, [
      customer.orgId,
      id,
      REASON,
    ]);
    expect(await code(support, sql, [customer.orgId, id, REASON])).toBe("MLPXA");
    const issued = await adminClient().rpc("platform_support_invite_issue", {
      p_link_id: rows[0]!.r.link_id,
      p_token_hash: randomBytes(32).toString("hex"),
    });
    expect(issued.error).toBeNull();
    expect(issued.data).toMatchObject({
      kind: "worker",
      staff_id: "AP5-W2",
      email: "tunde.ap5@example.test",
    });
    const { rows: invites } = await db.query<{
      id: string;
      open: boolean;
      created_by: string | null;
    }>(
      `select id, revoked_at is null and used_at is null as open, created_by from public.worker_invites
       where worker_id = $1 order by created_at`,
      [id],
    );
    expect(invites.filter((i) => i.open).map((i) => i.id)).toEqual([rows[0]!.r.invite_id]);
    expect(invites.find((i) => i.id === rows[0]!.r.invite_id)!.created_by).toBeNull();
    // A worker who has a PIN already: refused.
    expect(await code(support, sql, [customer.orgId, workerId, REASON])).toBe("MLPX7");
  });

  it("stops at 30 fixes an admin an hour (MLPXA)", async () => {
    const busy = await freshSupport("fixes");
    await db.query(
      `insert into private.platform_admin_actions (actor_user_id, action, subject_organisation_id)
       select $1, 'support.signed_out', $2 from generate_series(1, $3::int)`,
      [busy.id, other.orgId, SUPPORT_FIXES_PER_HOUR],
    );
    expect(
      await code(busy, "select public.platform_admin_support_sign_out($1, $2, $3)", [
        customer.orgId,
        manager.id,
        REASON,
      ]),
    ).toBe("MLPXA");
  });
});

describe("company problems", () => {
  it("counts and status only, with the exact keys", async () => {
    const { rows } = await as<{ r: Record<string, unknown> }>(
      support,
      "select public.platform_admin_support_problems($1) as r",
      [customer.orgId],
    );
    const r = rows[0]!.r;
    expect(Object.keys(r).sort()).toEqual([...SUPPORT_PROBLEM_KEYS].sort());
    expect(Object.keys(r.stuck as object).sort()).toEqual([...SUPPORT_STUCK_KEYS].sort());
    for (const value of Object.values(r.stuck as Record<string, Record<string, unknown>>)) {
      expect(Object.keys(value).sort()).toEqual(["count", "oldest"]);
    }
    expect(
      await code(support, "select public.platform_admin_support_problems($1)", [randomUUID()]),
    ).toBe("MLPAI");
  });
});
