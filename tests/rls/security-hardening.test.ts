/**
 * Slice 9.0: the whole-app security review's fixes (docs/PHASE_9.md "What 9.0 built"), against the
 * real database:
 * - M3: a token whose session was revoked reads and writes nothing; a token with no session_id
 *   (claims forged by hand) is not trusted; the Auth server refuses it too (getSession's getUser).
 * - M2: the password sign-in attempt counter: 10 failures lock an email for 15 minutes, 30 from
 *   one address refuse it, attempts are reserved atomically so parallel ones count (re-review
 *   M-1), a success clears the email's count, every lock is audited in each company, owners are
 *   emailed at most once a login a day and 5 times a company a day (L-1), and nothing here is
 *   reachable by members. A refreshed token (same session) stays trusted.
 * - L1: a custom role that hides Settings can't change company settings over the Data API.
 * - L4: the cancel link's page views and cancels are counted per address and per link.
 * - L6: every append-only or history table refuses TRUNCATE, the secret key holds no TRUNCATE.
 * - L7: no private function is executable by anon.
 */
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { lookupSoloCancel } from "@/server/billing/solo-bank-change";
import {
  beginPasswordSignIn,
  clearPasswordFailures,
  notifyPasswordLock,
  passwordEmailKey,
  passwordIpKey,
  recordPasswordFailure,
} from "@/server/identity/password-sign-in-limit";
import type { Database } from "@/types/db";

import {
  adminClient,
  anonClient,
  type Client,
  createTenantUser,
  createTestUser,
  liveClaims,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const ALL_AREAS = [
  "roster",
  "attendance",
  "timesheets",
  "people",
  "team",
  "leave",
  "payroll",
  "clients",
  "projects",
  "unbilled",
  "invoices",
  "collections",
  "revenue",
  "costs",
  "stores",
  "settings",
];

let admin: Client;
let db: pg.Client;

beforeAll(async () => {
  const env = loadLocalEnv();
  // The server modules under test (the password counter, the cancel link) read these.
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  process.env.PII_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

/** A client that sends exactly this access token, never refreshing it. */
function tokenClient(token: string): Client {
  const { apiUrl, publishableKey } = loadLocalEnv();
  return createClient<Database>(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

async function accessToken(user: TestUser): Promise<string> {
  const { data } = await user.client.auth.getSession();
  return data.session!.access_token;
}

function sessionIdOf(token: string): string {
  const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as {
    session_id: string;
  };
  return claims.session_id;
}

async function addWorker(orgId: string, staffId: string): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: staffId,
      first_name: "Ada",
      last_name: "Okafor",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

describe("M3: a revoked session is not trusted", () => {
  let owner: TenantUser;

  beforeAll(async () => {
    owner = await createTenantUser("sh-revoke", `Revoked Session Ltd ${randomUUID().slice(0, 6)}`);
    await addWorker(owner.orgId, "RV-0001");
  });

  it("the same JWT reads workers and calls payroll until its session row is deleted", async () => {
    const token = await accessToken(owner);
    const live = tokenClient(token);
    const before = await live.from("workers").select("id").eq("organisation_id", owner.orgId);
    expect(before.error).toBeNull();
    expect(before.data).toHaveLength(1);

    await db.query("delete from auth.sessions where id = $1", [sessionIdOf(token)]);

    const after = await live.from("workers").select("id").eq("organisation_id", owner.orgId);
    expect(after.data ?? []).toEqual([]);
    const run = await live.rpc("create_payroll_run", {
      p_organisation_id: owner.orgId,
      p_period_start: "2026-09-20",
    });
    expect(run.error?.code).toBe("42501");
    const { rows } = await db.query(
      "select 1 from public.payroll_runs where organisation_id = $1",
      [owner.orgId],
    );
    expect(rows).toHaveLength(0);
  });

  it("a refreshed token (same session, new JWT) stays trusted", async () => {
    const user = await createTenantUser("sh-refresh", `Refresh Ltd ${randomUUID().slice(0, 6)}`);
    await addWorker(user.orgId, "RF-0001");
    const before = await accessToken(user);
    const refreshed = await user.client.auth.refreshSession();
    expect(refreshed.error).toBeNull();
    const after = refreshed.data.session!.access_token;
    expect(after).not.toBe(before);
    expect(sessionIdOf(after)).toBe(sessionIdOf(before));
    const read = await tokenClient(after)
      .from("workers")
      .select("id")
      .eq("organisation_id", user.orgId);
    expect(read.error).toBeNull();
    expect(read.data).toHaveLength(1);
  });

  it("the Auth server refuses the revoked token too, so getSession() finds nobody", async () => {
    const user = await createTestUser("sh-revoke-auth");
    const token = await accessToken(user);
    expect((await user.client.auth.getUser(token)).error).toBeNull();
    await db.query("delete from auth.sessions where id = $1", [sessionIdOf(token)]);
    const { data, error } = await user.client.auth.getUser(token);
    expect(error).not.toBeNull();
    expect(data.user).toBeNull();
  });

  it("claims with no session_id, or a session of someone else, are not trusted", async () => {
    const other = await createTestUser("sh-revoke-other");
    const trusted = async (claims: Record<string, unknown>) => {
      await db.query("begin");
      try {
        await db.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify(claims),
        ]);
        const { rows } = await db.query<{ ok: boolean }>("select private.session_trusted() as ok");
        return rows[0]!.ok;
      } finally {
        await db.query("rollback");
      }
    };
    const base = { sub: owner.id, role: "authenticated", amr: [{ method: "otp" }] };
    expect(await trusted(base)).toBe(false);
    expect(await trusted({ ...base, session_id: "not-a-uuid" })).toBe(false);
    const otherToken = await accessToken(other);
    expect(await trusted({ ...base, session_id: sessionIdOf(otherToken) })).toBe(false);
    // The same claims with a live session of their own are trusted; no user (the secret key) too.
    await db.query("begin");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, base),
      ]);
      const { rows } = await db.query<{ ok: boolean }>("select private.session_trusted() as ok");
      expect(rows[0]!.ok).toBe(true);
    } finally {
      await db.query("rollback");
    }
    expect(await trusted({ role: "service_role" })).toBe(true);
  });
});

describe("M2: password sign-in attempts", () => {
  const address = () => `203.0.113.${1 + Math.floor(Math.random() * 254)}-${randomUUID()}`;

  /** One failed sign-in as the action makes it: begin, then fail. The lock id, or null. */
  async function fail(email: string, ip = address()): Promise<string | null> {
    const attempt = await beginPasswordSignIn(email, ip);
    expect(attempt).not.toBeNull();
    return recordPasswordFailure(attempt!);
  }

  async function addMember(orgId: string, userId: string, role: Role) {
    await db.query(
      "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, $3::public.membership_role)",
      [orgId, userId, role],
    );
  }

  it("10 failures for one email lock it for 15 minutes, once, whatever the address", async () => {
    const email = `nobody-${randomUUID()}@example.test`;
    const locks: (string | null)[] = [];
    for (let i = 0; i < 10; i += 1) locks.push(await fail(email));
    expect(locks.slice(0, 9).every((l) => l === null)).toBe(true);
    expect(locks[9]).toMatch(/^[0-9a-f-]{36}$/);
    // Locked from any address.
    expect(await beginPasswordSignIn(email, address())).toBeNull();
    // The lock ends after 15 minutes (and the failures with it).
    await db.query(
      "update private.password_sign_in_locks set locked_until = now() - interval '1 second' where key = $1",
      [passwordEmailKey(email)],
    );
    await db.query(
      "update private.password_sign_in_attempts set at = now() - interval '16 minutes' where key = $1",
      [passwordEmailKey(email)],
    );
    expect(await beginPasswordSignIn(email, address())).not.toBeNull();
  });

  it("20 attempts sent at once for one email let at most 10 through (re-review M-1)", async () => {
    const email = `race-${randomUUID()}@example.test`;
    const results = await Promise.all(
      Array.from({ length: 20 }, async () => {
        const attempt = await beginPasswordSignIn(email, address());
        if (attempt) await recordPasswordFailure(attempt);
        return attempt;
      }),
    );
    const through = results.filter((a) => a !== null);
    expect(through.length).toBeLessThanOrEqual(10);
    expect(through.length).toBeGreaterThan(0);
    expect(await beginPasswordSignIn(email, address())).toBeNull();
  });

  it("attempts still being checked count against the cap", async () => {
    const email = `pending-${randomUUID()}@example.test`;
    for (let i = 0; i < 10; i += 1) {
      expect(await beginPasswordSignIn(email, address())).not.toBeNull();
    }
    expect(await beginPasswordSignIn(email, address())).toBeNull();
  });

  it("only failures stay counted, and a success clears the email's count", async () => {
    const email = `clear-${randomUUID()}@example.test`;
    for (let i = 0; i < 9; i += 1) expect(await fail(email)).toBeNull();
    const ok = await beginPasswordSignIn(email, address());
    await clearPasswordFailures(ok!);
    const { rows } = await db.query(
      "select 1 from private.password_sign_in_attempts where key = $1",
      [passwordEmailKey(email)],
    );
    expect(rows).toHaveLength(0);
    for (let i = 0; i < 9; i += 1) expect(await fail(email)).toBeNull();
    expect(await fail(email)).not.toBeNull();
  });

  it("30 attempts from one address refuse it for any email; a success there doesn't count", async () => {
    const ip = address();
    const good = await beginPasswordSignIn(`good-${randomUUID()}@example.test`, ip);
    await clearPasswordFailures(good!);
    for (let i = 0; i < 29; i += 1) await fail(`spray-${randomUUID()}@example.test`, ip);
    const last = await beginPasswordSignIn(`fresh-${randomUUID()}@example.test`, ip);
    expect(last).not.toBeNull();
    await recordPasswordFailure(last!);
    expect(await beginPasswordSignIn(`fresh-${randomUUID()}@example.test`, ip)).toBeNull();
    expect(
      await beginPasswordSignIn(`fresh-${randomUUID()}@example.test`, address()),
    ).not.toBeNull();
    await db.query(
      "update private.password_sign_in_attempts set at = now() - interval '16 minutes' where key = $1",
      [passwordIpKey(ip)],
    );
    expect(await beginPasswordSignIn(`fresh-${randomUUID()}@example.test`, ip)).not.toBeNull();
  });

  it("refuses without an address, and stores only hashes", async () => {
    const email = `hash-${randomUUID()}@example.test`;
    expect(await beginPasswordSignIn(email, null)).toBeNull();
    await fail(email, "198.51.100.7");
    const { rows } = await db.query<{ key: string }>(
      "select key from private.password_sign_in_attempts where key = any($1)",
      [[passwordEmailKey(email), passwordIpKey("198.51.100.7")]],
    );
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      expect(row.key).not.toContain("hash-");
      expect(row.key).not.toContain("198.51");
    }
  });

  it("the clean-ups delete by age through an index (re-review L-4)", async () => {
    const { rows } = await db.query<{ t: string }>(
      `select c.relname as t from pg_index i
       join pg_class c on c.oid = i.indrelid
       join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'private'
       join pg_attribute a on a.attrelid = c.oid and a.attnum = i.indkey[0]
       where i.indnatts = 1 and a.attname in ('at', 'locked_until')
         and c.relname in ('password_sign_in_attempts', 'solo_cancel_link_attempts',
           'password_lock_emails', 'password_sign_in_locks')`,
    );
    expect(rows.map((r) => r.t).sort()).toEqual([
      "password_lock_emails",
      "password_sign_in_attempts",
      "password_sign_in_locks",
      "solo_cancel_link_attempts",
    ]);
  });

  it("the lock notice audits each of the login's companies and names their owners, once", async () => {
    const owner = await createTenantUser(
      "sh-lock-owner",
      `Lock Notice Ltd ${randomUUID().slice(0, 6)}`,
    );
    const other = await createTenantUser(
      "sh-lock-other",
      `Lock Other Ltd ${randomUUID().slice(0, 6)}`,
    );
    const manager = await createTestUser("sh-lock-manager");
    await addMember(owner.orgId, manager.id, "admin");
    await addMember(other.orgId, manager.id, "finance");
    let lockId: string | null = null;
    for (let i = 0; i < 10; i += 1) lockId = await fail(manager.email);
    expect(lockId).not.toBeNull();

    // The email must hash to the lock's key.
    const wrong = await admin.rpc("password_sign_in_lock_notice", {
      p_lock_id: lockId!,
      p_email: "someone-else@example.test",
    });
    expect(wrong.error?.code).toBe("22023");

    const send = vi.fn().mockResolvedValue({ status: "sent", id: "x" });
    expect(await notifyPasswordLock(lockId!, manager.email.toUpperCase(), { send })).toBe(2);
    const recipients = send.mock.calls.map((c) => (c[0] as { recipientId: string }).recipientId);
    expect(recipients.sort()).toEqual([owner.id, other.id].sort());
    for (const [call] of send.mock.calls) {
      expect(JSON.stringify(call)).not.toContain(manager.email);
      expect(call).toMatchObject({ lockId, failures: 10, minutes: 15 });
    }
    const audited = async () =>
      (
        await db.query<{
          organisation_id: string;
          actor_id: string | null;
          after: Record<string, unknown>;
        }>(
          `select organisation_id, actor_id, after from public.audit_log
           where action = 'identity.password_sign_in_locked' and entity_id = $1`,
          [manager.id],
        )
      ).rows;
    const rows = await audited();
    expect(rows.map((r) => r.organisation_id).sort()).toEqual([owner.orgId, other.orgId].sort());
    for (const row of rows) {
      expect(row.actor_id).toBeNull();
      expect(JSON.stringify(row.after)).not.toMatch(/@|ip|address/i);
    }
    // Once per lock.
    expect(await notifyPasswordLock(lockId!, manager.email, { send })).toBe(0);
    // The owner reads it in the audit log.
    const seen = await owner.client
      .from("audit_log")
      .select("action")
      .eq("organisation_id", owner.orgId)
      .eq("action", "identity.password_sign_in_locked");
    expect(seen.data).toHaveLength(1);

    // Re-review L-1: a second lock of the same login within 24 hours is audited again, but the
    // owners aren't emailed again.
    await db.query(
      "update private.password_sign_in_locks set locked_until = now() - interval '1 second' where key = $1",
      [passwordEmailKey(manager.email)],
    );
    await db.query(
      "update private.password_sign_in_attempts set at = now() - interval '16 minutes' where key = $1",
      [passwordEmailKey(manager.email)],
    );
    let second: string | null = null;
    for (let i = 0; i < 10; i += 1) second = await fail(manager.email);
    expect(second).not.toBeNull();
    send.mockClear();
    expect(await notifyPasswordLock(second!, manager.email, { send })).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(await audited()).toHaveLength(4);
  });

  it("a company's owners get at most 5 lock emails a day; every lock is still audited (re-review L-1)", async () => {
    const owner = await createTenantUser("sh-lock-cap", `Lock Cap Ltd ${randomUUID().slice(0, 6)}`);
    const send = vi.fn().mockResolvedValue({ status: "sent", id: "x" });
    let emailed = 0;
    const managers: string[] = [];
    for (let m = 0; m < 6; m += 1) {
      const manager = await createTestUser(`sh-lock-cap-${m}`);
      managers.push(manager.id);
      await addMember(owner.orgId, manager.id, "ops_manager");
      let lockId: string | null = null;
      for (let i = 0; i < 10; i += 1) lockId = await fail(manager.email);
      emailed += await notifyPasswordLock(lockId!, manager.email, { send });
    }
    expect(emailed).toBe(5);
    const { rows } = await db.query(
      `select 1 from public.audit_log
       where organisation_id = $1 and action = 'identity.password_sign_in_locked'`,
      [owner.orgId],
    );
    expect(rows).toHaveLength(6);
  });

  it("an address with no account is locked like any other, with no notice", async () => {
    const email = `ghost-${randomUUID()}@example.test`;
    let lockId: string | null = null;
    for (let i = 0; i < 10; i += 1) lockId = await fail(email);
    const send = vi.fn();
    expect(await notifyPasswordLock(lockId!, email, { send })).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("members and anon can't reach the counter or its tables", async () => {
    const user = await createTestUser("sh-lock-member");
    for (const client of [user.client, anonClient()]) {
      const begun = await client.rpc("password_sign_in_begin", {
        p_email_key: passwordEmailKey("a@example.test"),
        p_ip_key: passwordIpKey("local"),
      });
      expect(begun.error).not.toBeNull();
      const failed = await client.rpc("password_sign_in_failed", { p_attempt_id: randomUUID() });
      expect(failed.error).not.toBeNull();
      const cleared = await client.rpc("password_sign_in_succeeded", {
        p_attempt_id: randomUUID(),
      });
      expect(cleared.error).not.toBeNull();
    }
    const { rows } = await db.query<{ t: string; role: string; ok: boolean }>(
      `select t, r as role, has_table_privilege(r, t, 'select') as ok
       from unnest(array['private.password_sign_in_attempts', 'private.password_sign_in_locks',
         'private.password_lock_emails']) t,
            unnest(array['anon', 'authenticated', 'service_role']) r`,
    );
    expect(rows.filter((r) => r.ok)).toEqual([]);
  });
});

describe("L1: company settings follow the Settings area", () => {
  let owner: TenantUser;
  let hidden: TestUser;
  let shown: TestUser;
  let builtIn: TestUser;

  async function join(user: TestUser, role: Role, customRoleId?: string) {
    const { data: token, error } = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: user.email,
      p_role: role,
      ...(customRoleId ? { p_custom_role_id: customRoleId } : {}),
    });
    expect(error).toBeNull();
    const accepted = await user.client.rpc("accept_membership_invite", { p_token: token! });
    expect(accepted.error).toBeNull();
  }

  async function role(name: string, areas: string[]): Promise<string> {
    const { data, error } = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: name,
      p_packs: ["admin"],
      p_areas: areas,
    });
    expect(error).toBeNull();
    return data!;
  }

  beforeAll(async () => {
    owner = await createTenantUser("sh-l1-owner", `Settings Area Ltd ${randomUUID().slice(0, 6)}`);
    hidden = await createTestUser("sh-l1-hidden");
    shown = await createTestUser("sh-l1-shown");
    builtIn = await createTestUser("sh-l1-admin");
    await join(
      hidden,
      "custom",
      await role(
        "No settings",
        ALL_AREAS.filter((a) => a !== "settings"),
      ),
    );
    await join(shown, "custom", await role("With settings", ALL_AREAS));
    await join(builtIn, "admin");
  });

  const payDay = async (orgId: string) =>
    (
      await db.query<{ pay_day: number; phone: string | null }>(
        "select pay_day, phone from public.organisations where id = $1",
        [orgId],
      )
    ).rows[0]!;

  it("a role that hides Settings can't change any company setting over the Data API", async () => {
    const before = await payDay(owner.orgId);
    for (const patch of [{ pay_day: 5 }, { phone: "08001112222" }, { name: "Renamed" }]) {
      const { error } = await hidden.client
        .from("organisations")
        .update(patch)
        .eq("id", owner.orgId);
      expect(error?.code, JSON.stringify(patch)).toBe("MLAR1");
    }
    expect(await payDay(owner.orgId)).toEqual(before);
  });

  it("a role that shows Settings, a built-in admin and the owner can", async () => {
    for (const [user, day] of [
      [shown, 6],
      [builtIn, 7],
      [owner, 8],
    ] as const) {
      const { data, error } = await user.client
        .from("organisations")
        .update({ pay_day: day })
        .eq("id", owner.orgId)
        .select("pay_day");
      expect(error).toBeNull();
      expect(data).toEqual([{ pay_day: day }]);
    }
  });

  it("the guard's column list is exactly what members may update", async () => {
    const { rows } = await db.query<{ granted: string[]; guarded: string[] }>(
      `select
         (select array_agg(column_name::text order by column_name::text)
          from information_schema.column_privileges
          where table_schema = 'public' and table_name = 'organisations'
            and grantee = 'authenticated' and privilege_type = 'UPDATE') as granted,
         (select array_agg(k order by k)
          from jsonb_object_keys(private.organisations_member_columns(
            (select to_jsonb(o) from public.organisations o limit 1))) k) as guarded`,
    );
    expect(rows[0]!.granted).toHaveLength(25);
    expect(rows[0]!.guarded).toEqual(rows[0]!.granted);
  });
});

describe("L4: limits on the cancel link", () => {
  it("counts page views per address: 60 an hour, then the page asks to try later", async () => {
    const ip = `192.0.2.${1 + Math.floor(Math.random() * 254)}-${randomUUID()}`;
    for (let i = 0; i < 60; i += 1) {
      expect((await lookupSoloCancel("not-a-token", ip)).state).toBe("invalid");
    }
    expect((await lookupSoloCancel("not-a-token", ip)).state).toBe("limited");
    expect((await lookupSoloCancel("not-a-token", `${ip}-b`)).state).toBe("invalid");
  });

  it("counts cancels per link (10 an hour) and per address (30 an hour), server only", async () => {
    const key = (p: string) => `${p}:${randomUUID().replace(/-/g, "")}${"0".repeat(32)}`;
    const token = key("token");
    for (let i = 0; i < 10; i += 1) {
      const { data } = await admin.rpc("solo_cancel_link_attempt_allowed", {
        p_keys: [token, key("ip")],
      });
      expect(data).toBe(true);
    }
    const over = await admin.rpc("solo_cancel_link_attempt_allowed", {
      p_keys: [token, key("ip")],
    });
    expect(over.data).toBe(false);
    const user = await createTestUser("sh-l4-member");
    const member = await user.client.rpc("solo_cancel_link_attempt_allowed", { p_keys: [token] });
    expect(member.error).not.toBeNull();
  });
});

const NO_TRUNCATE = [
  "attendance_settings",
  "bank_detail_changes",
  "billing_write_offs",
  "certificate_files",
  "certificate_reminders",
  "certificate_types",
  "checklist_template_tasks",
  "checklist_templates",
  "contract_changes",
  "contract_documents",
  "document_types",
  "equipment_items",
  "equipment_kinds",
  "inbox_items",
  "incident_kinds",
  "id_card_events",
  "id_card_notices",
  "id_card_settings",
  "id_cards",
  "incident_notes",
  "incident_photos",
  "incidents",
  "leave_day_answers",
  "job_offer_answers",
  "job_offer_contents",
  "job_offers",
  "letter_contents",
  "letter_links",
  "letter_signatures",
  "letter_template_versions",
  "letter_templates",
  "letters",
  "offboarding_policies",
  "office_pay_rules",
  "patrol_schedules",
  "person_field_values",
  "person_fields",
  "policy_sends",
  "posts",
  "probation_decisions",
  "probation_policies",
  "profile_photo_notices",
  "profile_photos",
  "rate_card_lines",
  "rate_cards",
  "roster_requirements",
  "rota_pay_exceptions",
  "rotation_patterns",
  "shift_assignments",
  "shifts",
  "staff_id_corrections",
  "two_step_rules",
  "worker_certificates",
  "worker_change_requests",
  "worker_checklist_events",
  "worker_checklist_tasks",
  "worker_checklists",
  "worker_consents",
  "worker_document_files",
  "worker_document_requests",
  "worker_documents",
  "worker_offboardings",
  "worker_pay_exclusions",
  "worker_pay_settlements",
  "worker_probations",
  "worker_rotations",
];

describe("L6: append-only and history tables refuse TRUNCATE", () => {
  it.each(NO_TRUNCATE)("%s refuses truncate, the table owner included", async (table) => {
    await expect(db.query(`truncate public.${table} cascade`)).rejects.toMatchObject({
      code: "MLTRN",
    });
  });

  it("the secret key, members and anon hold no TRUNCATE on them", async () => {
    const { rows } = await db.query<{ t: string; r: string }>(
      `select t, r from unnest($1::text[]) t, unnest(array['service_role', 'authenticated', 'anon']) r
       where has_table_privilege(r, 'public.' || t, 'truncate')`,
      [NO_TRUNCATE],
    );
    expect(rows).toEqual([]);
  });

  it("every table whose rows are never deleted has a truncate guard", async () => {
    // A table with a row trigger on DELETE whose function always refuses (its body raises on
    // DELETE before anything else) and no truncate trigger would be a gap.
    const { rows } = await db.query<{ t: string }>(
      `select distinct c.relname as t
       from pg_trigger g
       join pg_class c on c.oid = g.tgrelid
       join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
       join pg_proc p on p.oid = g.tgfoid
       where not g.tgisinternal and g.tgtype & 8 = 8
         and (
           p.prosrc ~* '^\\s*begin\\s+raise exception'
           or p.prosrc ~* 'if tg_op = ''DELETE'' then\\s+raise exception'
         )
         and not exists (
           select 1 from pg_trigger x
           where x.tgrelid = c.oid and x.tgtype & 32 = 32 and not x.tgisinternal
         )`,
    );
    expect(rows.map((r) => r.t)).toEqual([]);
  });
});

describe("L7: private functions", () => {
  it("anon can execute none of them", async () => {
    const { rows } = await db.query<{ f: string }>(
      `select p.oid::regprocedure::text as f
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and has_function_privilege('anon', p.oid, 'execute')`,
    );
    expect(rows).toEqual([]);
  });

  it("tax_adviser_valid still works for members, through tax_rules_valid", async () => {
    const { rows } = await db.query<{ ok: boolean }>(
      "select has_function_privilege('authenticated', 'private.tax_adviser_valid(jsonb)', 'execute') as ok",
    );
    expect(rows[0]!.ok).toBe(true);
  });
});
