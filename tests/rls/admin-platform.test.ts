/**
 * Slice AP.4, the admin portal's platform tools, against the real database (migration
 * 20261213130000_admin_platform; docs/ADMIN_PORTAL.md "What AP.4 built"):
 * - capabilities: announcements (owner, support), feature switches and maintenance (owner), the
 *   system health read and the export (any admin); customers, aal1 and Lira refused;
 * - job runs written by the secret key only, finished once, counts-only summaries, pruned at 90
 *   days;
 * - announcements: plain text, at most 5, visible only to managers of the targeted companies,
 *   withdrawn once;
 * - feature off-switches enforced at each choke point (MLFK1), per company with the own-company
 *   refusal and the company's audit row as "Metalira support", and for every company (inside a
 *   rolled-back transaction, so other files never see it);
 * - the maintenance switch, readable signed out;
 * - the export's log and its 10 an hour.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_CAPABILITIES, ADMIN_ROLES, adminCan } from "@/lib/admin/roles";
import { PLATFORM_FEATURES } from "@/lib/admin/features";
import { JOB_NAMES } from "@/lib/admin/jobs";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  liveClaims,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let db: pg.Client;
let ownerA: TenantUser; // an owner admin who also owns a customer company (MLPAC)
let ownerB: TestUser;
let support: TestUser;
let billing: TestUser;
let readOnly: TestUser;
let customer: TenantUser;
let other: TenantUser;
let loner: TestUser; // signed in, no company

type Level = "aal2" | "aal1";

async function claimsFor(user: { id: string }, level: Level): Promise<string> {
  return liveClaims(db, {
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
}

/** One statement as `user`, committed. */
async function as<T extends pg.QueryResultRow = Record<string, unknown>>(
  user: { id: string },
  sql: string,
  params: unknown[] = [],
  level: Level = "aal2",
  extra?: () => Promise<unknown>,
): Promise<pg.QueryResult<T>> {
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      await claimsFor(user, level),
    ]);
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

/** The error code of `sql` run as the table owner (triggers fire), inside an open transaction. */
async function nestedCode(sql: string, params: unknown[] = []): Promise<string> {
  await db.query("savepoint s");
  try {
    await db.query(sql, params);
    return "none";
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  } finally {
    await db.query("rollback to savepoint s");
  }
}

/** The same in its own transaction, always rolled back. */
async function ownerCode(sql: string, params: unknown[] = []): Promise<string> {
  await db.query("begin");
  try {
    return await nestedCode(sql, params);
  } finally {
    await db.query("rollback");
  }
}

/** Each choke point's write for a company: the code it raises (rolled back either way). */
async function chokes(orgId: string, userId: string): Promise<Record<string, string>> {
  await db.query("begin");
  try {
    return {
      lira: await nestedCode(
        "insert into public.lira_usage (organisation_id, user_id, audience) values ($1, $2, 'manager')",
        [orgId, userId],
      ),
      worker_lira: await nestedCode(
        "insert into public.lira_usage (organisation_id, user_id, audience) values ($1, $2, 'worker')",
        [orgId, userId],
      ),
      lira_card: await nestedCode(
        `insert into private.lira_cards (organisation_id, user_id, capability, input, input_sha256,
           token_sha256, expires_at, audience)
         values ($1, $2, 'x.y', '{}', repeat('a', 64), repeat('b', 64), now() + interval '5 minutes', 'manager')`,
        [orgId, userId],
      ),
      client_emails: await nestedCode(
        "insert into public.invoice_sends (organisation_id, kind, status) values ($1, 'invoice', 'pending')",
        [orgId],
      ),
      payment_reminders: await nestedCode(
        "insert into public.invoice_sends (organisation_id, kind, status) values ($1, 'reminder', 'pending')",
        [orgId],
      ),
      imports: await nestedCode(
        "insert into public.import_batches (organisation_id, file_name, file_format, file_path) values ($1, 'a.csv', 'csv', 'x')",
        [orgId],
      ),
      self_onboarding: await nestedCode(
        `insert into public.onboarding_invites (organisation_id, email, role, token_hash, created_by)
         values ($1, 'new@example.test', 'guard', repeat('c', 64), $2)`,
        [orgId, userId],
      ),
    };
  } finally {
    await db.query("rollback");
  }
}

async function makeAdmin(userId: string, role: string): Promise<void> {
  await db.query(
    "insert into private.platform_admins (user_id, role, since) values ($1, $2, now() - interval '1 minute')",
    [userId, role],
  );
}

const REASON = "Abuse reported by the customer";

beforeAll(async () => {
  db = await pgClient();
  ownerA = await createTenantUser("ap4-owner-a", `AP4 Admin Own Co ${randomUUID().slice(0, 6)}`);
  ownerB = await createTestUser("ap4-owner-b");
  support = await createTestUser("ap4-support");
  billing = await createTestUser("ap4-billing");
  readOnly = await createTestUser("ap4-readonly");
  customer = await createTenantUser("ap4-customer", `AP4 Customer ${randomUUID().slice(0, 6)}`);
  other = await createTenantUser("ap4-other", `AP4 Other ${randomUUID().slice(0, 6)}`);
  loner = await createTestUser("ap4-loner");
  await makeAdmin(ownerA.id, "owner");
  await makeAdmin(ownerB.id, "owner");
  await makeAdmin(support.id, "support");
  await makeAdmin(billing.id, "billing");
  await makeAdmin(readOnly.id, "read_only");
});

afterAll(async () => {
  if (db) {
    await db.query(
      `update private.platform_admins set removed_at = now(), removed_reason = 'removed'
       where removed_at is null and user_id = any($1::uuid[])`,
      [[ownerA, ownerB, support, billing, readOnly].filter(Boolean).map((u) => u.id)],
    );
    await db.end();
  }
});

describe("capabilities", () => {
  it("the role table equals src/lib/admin/roles.ts for the new capabilities", async () => {
    for (const role of ADMIN_ROLES) {
      for (const cap of ADMIN_CAPABILITIES) {
        const { rows } = await db.query<{ ok: boolean }>(
          "select private.platform_admin_role_can($1, $2) as ok",
          [role, cap],
        );
        expect(rows[0]!.ok, `${role} ${cap}`).toBe(adminCan(role, cap));
      }
    }
  });

  it("each function is its capability's; customers, aal1 and Lira are refused", async () => {
    const post =
      "select public.platform_admin_announcement_post('Planned update', 'Back by noon.', 'info', 'all', null, null, now() + interval '1 day')";
    expect(await code(billing, post)).toBe("MLPA1");
    expect(await code(readOnly, post)).toBe("MLPA1");
    expect(await code(customer, post)).toBe("MLPA1");
    expect(await code(support, post, [], "aal1")).toBe("MLPA1");
    const feature = "select public.platform_admin_set_feature($1, 'imports', true, $2)";
    expect(await code(support, feature, [customer.orgId, REASON])).toBe("MLPA1");
    expect(await code(billing, feature, [customer.orgId, REASON])).toBe("MLPA1");
    const maintenance = "select public.platform_admin_set_maintenance(false)";
    expect(await code(support, maintenance)).toBe("MLPA1");
    expect(await code(customer, "select public.platform_admin_system_health()")).toBe("MLPA1");
    expect(await code(readOnly, "select public.platform_admin_system_health()")).toBe("none");
    expect(await code(customer, "select public.platform_admin_customers_export_begin('{}')")).toBe(
      "MLPA1",
    );
    await expect(
      as(ownerB, feature, [customer.orgId, REASON], "aal2", () =>
        db.query("select set_config('metalira.audit_channel', 'lira', true)"),
      ),
    ).rejects.toMatchObject({ code: "MLPA0" });
    // Signed out: nothing; the maintenance switch is read by the server with the secret key.
    const anon = anonClient();
    expect((await anon.rpc("platform_admin_system_health")).error).not.toBeNull();
    expect((await anon.rpc("my_announcements")).error).not.toBeNull();
    expect((await anon.rpc("platform_job_run_start", { p_job: "billing" })).error).not.toBeNull();
    expect((await anon.rpc("platform_maintenance_state")).error).not.toBeNull();
    expect(await code(customer, "select * from public.platform_maintenance_state()")).toBe("42501");
    const state = await adminClient().rpc("platform_maintenance_state");
    expect(state.error).toBeNull();
    expect(Object.keys(state.data![0]!).sort()).toEqual(["active", "ends_at", "message"]);
  });

  it("no new private function is executable signed out", async () => {
    const { rows } = await db.query<{ f: string }>(
      `select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and has_function_privilege('anon', p.oid, 'execute')
         and (p.proname like 'platform_%' or p.proname in ('my_announcements', 'my_paused_features', 'feature_killed'))`,
    );
    expect(rows.map((r) => r.f)).toEqual([]);
  });
});

describe("job runs", () => {
  it("the secret key starts and finishes a run; summaries keep numbers only", async () => {
    const admin = adminClient();
    const start = await admin.rpc("platform_job_run_start", { p_job: "timesheets" });
    expect(start.error).toBeNull();
    const id = start.data!;
    const finish = await admin.rpc("platform_job_run_finish", {
      p_id: id,
      p_ok: true,
      p_http_status: 200,
      p_summary: {
        companies: 3,
        complete: true,
        note: "a text never kept",
        "bad key": 1,
        nested: { x: 1 },
      } as never,
    });
    expect(finish.error).toBeNull();
    const { rows } = await db.query(
      "select ok, http_status, summary, finished_at is not null as done from private.platform_job_runs where id = $1",
      [id],
    );
    expect(rows[0]).toMatchObject({
      ok: true,
      http_status: 200,
      summary: { companies: 3, complete: true },
      done: true,
    });
    // Finished once; never deleted.
    expect(
      await ownerCode("update private.platform_job_runs set ok = false where id = $1", [id]),
    ).toBe("MLPAE");
    expect(await ownerCode("delete from private.platform_job_runs where id = $1", [id])).toBe(
      "MLPAE",
    );
    expect(await ownerCode("truncate private.platform_job_runs")).not.toBe("none");
    // An unknown job; a signed-in user can't call it.
    expect((await admin.rpc("platform_job_run_start", { p_job: "nope" })).error?.code).toBe(
      "22023",
    );
    expect(await code(ownerB, "select public.platform_job_run_start('billing')")).toBe("42501");
  });

  it("runs older than 90 days are pruned by the next start", async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into private.platform_job_runs (job, started_at) values ('leave-year', now() - interval '91 days')
       returning id`,
    );
    const old = rows[0]!.id;
    await adminClient().rpc("platform_job_run_start", { p_job: "leave-year" });
    const left = await db.query("select 1 from private.platform_job_runs where id = $1", [old]);
    expect(left.rowCount).toBe(0);
  });

  it("the job list equals src/lib/admin/jobs.ts and the health page reads each", async () => {
    const { rows } = await db.query<{ names: string[] }>(
      "select private.platform_job_names() as names",
    );
    expect(rows[0]!.names).toEqual([...JOB_NAMES]);
    const health = (
      await as<{ h: { jobs: { job: string; last: unknown }[] } }>(
        readOnly,
        "select public.platform_admin_system_health() as h",
      )
    ).rows[0]!.h;
    expect(health.jobs.map((j) => j.job)).toEqual([...JOB_NAMES]);
    expect(health.jobs.find((j) => j.job === "timesheets")!.last).not.toBeNull();
  });
});

describe("announcements", () => {
  const post = (audience: string, ids: string[] | null, title = "Planned update") =>
    `select public.platform_admin_announcement_post('${title}', 'Payroll exports pause from 22:00 to 23:00.', 'warning', '${audience}', ${
      ids ? `array[${ids.map((i) => `'${i}'`).join(",")}]::uuid[]` : "null"
    }, null, now() + interval '2 days') as id`;

  it("is plain text, with real companies and a window of at most 90 days", async () => {
    const bad = [
      "select public.platform_admin_announcement_post('Hi', 'x', 'info', 'all', null, null, now() + interval '1 day')",
      "select public.platform_admin_announcement_post('Read this', 'See https://example.test', 'info', 'all', null, null, now() + interval '1 day')",
      "select public.platform_admin_announcement_post('Read this', '<b>bold</b>', 'info', 'all', null, null, now() + interval '1 day')",
      "select public.platform_admin_announcement_post('Read this', 'Call 08031234567', 'info', 'all', null, null, now() + interval '1 day')",
      "select public.platform_admin_announcement_post('Read this', 'Fine', 'loud', 'all', null, null, now() + interval '1 day')",
      "select public.platform_admin_announcement_post('Read this', 'Fine', 'info', 'all', null, null, now() + interval '91 days')",
      "select public.platform_admin_announcement_post('Read this', 'Fine', 'info', 'all', null, null, now() - interval '1 day')",
      "select public.platform_admin_announcement_post('Read this', 'Fine', 'info', 'companies', null, null, now() + interval '1 day')",
    ];
    for (const sql of bad) expect(await code(support, sql), sql).toBe("MLPAX");
    expect(await code(support, post("companies", [randomUUID()]))).toBe("MLPAI");
  });

  it("only the targeted companies' managers see it; withdrawn once; the log", async () => {
    const id = (await as<{ id: string }>(support, post("companies", [customer.orgId]))).rows[0]!.id;
    const seen = async (u: { id: string }) =>
      (await as<{ id: string }>(u, "select id from public.my_announcements()")).rows.map(
        (r) => r.id,
      );
    expect(await seen(customer)).toContain(id);
    expect(await seen(other)).not.toContain(id);
    expect(await seen(loner)).not.toContain(id);
    // No admin's name or address reaches the customer.
    const row = (await as(customer, "select * from public.my_announcements() where id = $1", [id]))
      .rows[0]!;
    expect(Object.keys(row).sort()).toEqual([
      "body",
      "ends_at",
      "id",
      "level",
      "starts_at",
      "title",
    ]);
    // An admin's list has it; withdraw once.
    expect(await code(ownerB, "select public.platform_admin_announcement_withdraw($1)", [id])).toBe(
      "none",
    );
    expect(await code(ownerB, "select public.platform_admin_announcement_withdraw($1)", [id])).toBe(
      "MLPX3",
    );
    expect(await seen(customer)).not.toContain(id);
    const log = await db.query<{ action: string }>(
      `select action from private.platform_admin_actions
       where action like 'announcement.%' and (after ->> 'id' = $1 or before ->> 'id' = $1) order by id`,
      [id],
    );
    expect(log.rows.map((r) => r.action)).toEqual([
      "announcement.posted",
      "announcement.withdrawn",
    ]);
    // History guards.
    expect(
      await ownerCode("update private.platform_announcements set title = 'Changed' where id = $1", [
        id,
      ]),
    ).toBe("MLPAE");
    expect(await ownerCode("delete from private.platform_announcements where id = $1", [id])).toBe(
      "MLPAE",
    );
  });

  it("every company sees an 'all' one; at most 5 live or scheduled (MLPX1)", async () => {
    const ids: string[] = [];
    try {
      const first = (await as<{ id: string }>(ownerB, post("all", null, "Everyone"))).rows[0]!.id;
      ids.push(first);
      const mine = await as<{ id: string }>(other, "select id from public.my_announcements()");
      expect(mine.rows.map((r) => r.id)).toContain(first);
      const live = await db.query<{ c: number }>(
        "select count(*)::int as c from private.platform_announcements where withdrawn_at is null and ends_at > now()",
      );
      for (let i = live.rows[0]!.c; i < 5; i += 1) {
        ids.push((await as<{ id: string }>(ownerB, post("all", null, `Filler ${i}`))).rows[0]!.id);
      }
      expect(await code(ownerB, post("all", null, "One too many"))).toBe("MLPX1");
    } finally {
      for (const id of ids) {
        await as(ownerB, "select public.platform_admin_announcement_withdraw($1)", [id]);
      }
    }
  });
});

describe("feature off-switches", () => {
  it("the list never names payroll or a data export", async () => {
    const { rows } = await db.query<{ names: string[] }>(
      "select private.platform_feature_names() as names",
    );
    expect(rows[0]!.names).toEqual([...PLATFORM_FEATURES]);
    for (const f of ["payroll", "final_pay", "exports", "data_export"]) {
      expect(
        await code(ownerB, "select public.platform_admin_set_feature($1, $2, true, $3)", [
          customer.orgId,
          f,
          REASON,
        ]),
      ).toBe("MLPAY");
    }
  });

  it("per company: every choke point refuses with MLFK1, the other company is untouched", async () => {
    const before = await chokes(customer.orgId, customer.id);
    for (const [k, v] of Object.entries(before)) expect(v, k).not.toBe("MLFK1");
    for (const f of PLATFORM_FEATURES) {
      expect(
        await code(ownerB, "select public.platform_admin_set_feature($1, $2, true, $3)", [
          customer.orgId,
          f,
          REASON,
        ]),
        f,
      ).toBe("none");
    }
    try {
      const after = await chokes(customer.orgId, customer.id);
      for (const [k, v] of Object.entries(after)) expect(v, k).toBe("MLFK1");
      const untouched = await chokes(other.orgId, other.id);
      for (const [k, v] of Object.entries(untouched)) expect(v, k).not.toBe("MLFK1");
      // The customer's own read, and nobody else's.
      const mine = await as<{ f: string[] }>(
        customer,
        "select public.my_paused_features($1) as f",
        [customer.orgId],
      );
      expect(mine.rows[0]!.f.sort()).toEqual([...PLATFORM_FEATURES].sort());
      const theirs = await as<{ f: string[] }>(other, "select public.my_paused_features($1) as f", [
        customer.orgId,
      ]);
      expect(theirs.rows[0]!.f).toEqual([]);
      // Already so.
      expect(
        await code(ownerB, "select public.platform_admin_set_feature($1, 'lira', true, $2)", [
          customer.orgId,
          REASON,
        ]),
      ).toBe("MLPAY");
      // The admin's read.
      const read = await as<{ feature: string; paused: boolean }>(
        readOnly,
        "select feature, paused from public.platform_admin_feature_kills($1)",
        [customer.orgId],
      );
      expect(read.rows.every((r) => r.paused)).toBe(true);
    } finally {
      for (const f of PLATFORM_FEATURES) {
        await as(ownerB, "select public.platform_admin_set_feature($1, $2, false, $3)", [
          customer.orgId,
          f,
          "Resolved with the customer",
        ]);
      }
    }
    const resumed = await chokes(customer.orgId, customer.id);
    for (const [k, v] of Object.entries(resumed)) expect(v, k).not.toBe("MLFK1");
    // Both logs: the company's as Metalira support (no admin id), the platform's with the reason.
    const audit = await db.query<{ action: string; actor_id: string | null; channel: string }>(
      `select action, actor_id, channel from public.audit_log
       where organisation_id = $1 and action like 'metalira_support.feature_%'`,
      [customer.orgId],
    );
    expect(audit.rows.length).toBe(PLATFORM_FEATURES.length * 2);
    expect(audit.rows.every((r) => r.actor_id === null && r.channel === "metalira_support")).toBe(
      true,
    );
    const log = await db.query<{ reason: string }>(
      `select reason from private.platform_admin_actions
       where subject_organisation_id = $1 and action = 'feature.paused'`,
      [customer.orgId],
    );
    expect(log.rows.length).toBe(PLATFORM_FEATURES.length);
    expect(log.rows[0]!.reason).toBe(REASON);
  });

  it("never on the admin's own company (MLPAC); an unknown company (MLPAI)", async () => {
    expect(
      await code(ownerA, "select public.platform_admin_set_feature($1, 'imports', true, $2)", [
        ownerA.orgId,
        REASON,
      ]),
    ).toBe("MLPAC");
    expect(
      await code(ownerA, "select public.platform_admin_set_feature($1, 'imports', true, $2)", [
        randomUUID(),
        REASON,
      ]),
    ).toBe("MLPAI");
    expect(
      await code(ownerB, "select public.platform_admin_set_feature($1, 'imports', true, 'no')", [
        customer.orgId,
      ]),
    ).toBe("MLPAJ");
  });

  it("for every company: paused everywhere (rolled back, so no other file sees it)", async () => {
    await db.query("begin");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await claimsFor(ownerB, "aal2"),
      ]);
      await db.query("set local role authenticated");
      await db.query("select public.platform_admin_set_feature(null, 'imports', true, $1)", [
        REASON,
      ]);
      await db.query("reset role");
      for (const org of [customer.orgId, other.orgId]) {
        expect(
          await nestedCode(
            "insert into public.import_batches (organisation_id, file_name, file_format, file_path) values ($1, 'a.csv', 'csv', 'x')",
            [org],
          ),
        ).toBe("MLFK1");
      }
      const { rows } = await db.query<{ c: number }>(
        "select count(*)::int as c from public.audit_log where action like 'metalira_support.feature_%' and organisation_id = $1",
        [other.orgId],
      );
      expect(rows[0]!.c).toBe(0);
    } finally {
      await db.query("rollback");
    }
  });

  it("the switches are insert-only", async () => {
    expect(await ownerCode("update private.platform_feature_kills set killed = not killed")).toBe(
      "MLPAE",
    );
    expect(await ownerCode("delete from private.platform_feature_kills")).toBe("MLPAE");
  });
});

describe("maintenance", () => {
  it("owner admins switch it; the server reads it; an end time that passed reads off", async () => {
    const server = adminClient();
    const read = async () => (await server.rpc("platform_maintenance_state")).data![0]!;
    expect(await code(ownerB, "select public.platform_admin_set_maintenance(false)")).toBe(
      (await read()).active ? "none" : "MLPAZ",
    );
    expect(
      await code(
        ownerB,
        "select public.platform_admin_set_maintenance(true, 'See www.example.test')",
      ),
    ).toBe("MLPAZ");
    expect(
      await code(
        ownerB,
        "select public.platform_admin_set_maintenance(true, 'Back soon', now() + interval '8 days')",
      ),
    ).toBe("MLPAZ");
    try {
      expect(
        await code(
          ownerB,
          "select public.platform_admin_set_maintenance(true, 'We are updating the app.', now() + interval '1 hour')",
        ),
      ).toBe("none");
      const on = await read();
      expect(on.active).toBe(true);
      expect(on.message).toBe("We are updating the app.");
      // A message change while on.
      expect(
        await code(ownerB, "select public.platform_admin_set_maintenance(true, 'Nearly done.')"),
      ).toBe("none");
      expect((await read()).message).toBe("Nearly done.");
    } finally {
      await as(ownerB, "select public.platform_admin_set_maintenance(false)");
    }
    expect((await read()).active).toBe(false);
    // An end time that passed reads off, in a rolled-back transaction.
    await db.query("begin");
    try {
      await db.query(
        `insert into private.platform_maintenance (active, message, ends_at, set_by)
         values (true, 'Old window', now() - interval '1 minute', $1)`,
        [ownerB.id],
      );
      const { rows } = await db.query("select * from public.platform_maintenance_state()");
      expect(rows[0]).toMatchObject({ active: false, message: null });
    } finally {
      await db.query("rollback");
    }
    const log = await db.query<{ action: string }>(
      `select action from private.platform_admin_actions where actor_user_id = $1
       and action like 'maintenance.%' order by id`,
      [ownerB.id],
    );
    expect(log.rows.map((r) => r.action).slice(-3)).toEqual([
      "maintenance.on",
      "maintenance.updated",
      "maintenance.off",
    ]);
  });
});

describe("customer list export and system health", () => {
  it("is logged with its filters only, 10 an hour an admin (MLPX2)", async () => {
    const admin = await createTestUser("ap4-exporter");
    await makeAdmin(admin.id, "read_only");
    try {
      for (let i = 0; i < 10; i += 1) {
        expect(
          await code(
            admin,
            `select public.platform_admin_customers_export_begin('{"status":"test","q":"Acme","evil":"x","risk":1}')`,
          ),
        ).toBe("none");
      }
      expect(await code(admin, "select public.platform_admin_customers_export_begin('{}')")).toBe(
        "MLPX2",
      );
      const { rows } = await db.query<{ after: Record<string, string> }>(
        `select after from private.platform_admin_actions where actor_user_id = $1
         and action = 'customers.exported' order by id limit 1`,
        [admin.id],
      );
      expect(rows[0]!.after).toEqual({ status: "test", q: "Acme" });
    } finally {
      await db.query(
        "update private.platform_admins set removed_at = now(), removed_reason = 'removed' where user_id = $1 and removed_at is null",
        [admin.id],
      );
    }
  });

  it("health is counts and company names: no address, no person", async () => {
    const h = (
      await as<{ h: Record<string, unknown> }>(
        support,
        "select public.platform_admin_system_health() as h",
      )
    ).rows[0]!.h;
    expect(Object.keys(h).sort()).toEqual(
      [
        "announcements_live",
        "chat_files",
        "checklists",
        "closures",
        "data_requests",
        "emails",
        "features_paused",
        "jobs",
        "lira",
        "maintenance",
        "now",
        "today",
        "webhooks",
      ].sort(),
    );
    expect(JSON.stringify(h)).not.toMatch(/@/);
  });
});

describe("review fixes (AP.4)", () => {
  async function pause(orgId: string, feature: string, paused: boolean): Promise<void> {
    await as(ownerB, "select public.platform_admin_set_feature($1, $2, $3, $4)", [
      orgId,
      feature,
      paused,
      paused ? REASON : "Resolved with the customer",
    ]);
  }

  it("M1: the contract welcome has no contacts while client emails are paused or the company held", async () => {
    const c = await createTenantUser("ap4-welcome", `AP4 Welcome ${randomUUID().slice(0, 6)}`);
    const client = await db.query<{ id: string }>(
      "insert into public.clients (organisation_id, name) values ($1, 'Harbour Port') returning id",
      [c.orgId],
    );
    const clientId = client.rows[0]!.id;
    const contact = await db.query<{ id: string }>(
      `insert into public.client_contacts (organisation_id, client_id, name, email, role)
       values ($1, $2, 'Bola Ade', 'bola@example.test', 'ops') returning id`,
      [c.orgId, clientId],
    );
    const contactId = contact.rows[0]!.id;
    const contract = await db.query<{ id: string }>(
      `insert into public.contracts (organisation_id, client_id, reference, name, type, start_date)
       values ($1, $2, 'CTR-AP4', 'Guarding', 'manned_post', current_date) returning id`,
      [c.orgId, clientId],
    );
    const contractId = contract.rows[0]!.id;
    const allowed = async () =>
      (
        await as<{ id: string }>(
          c,
          "select * from public.contract_welcome_allowed($1, $2, $3::uuid[]) as id",
          [c.orgId, contractId, [contactId]],
        )
      ).rows.map((r) => r.id);
    expect(await allowed()).toEqual([contactId]);
    await pause(c.orgId, "client_emails", true);
    expect(await allowed()).toEqual([]);
    await pause(c.orgId, "client_emails", false);
    expect(await allowed()).toEqual([contactId]);
    // Suspended: none either.
    const hold = await db.query<{ id: string }>(
      `insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by)
       values ($1, 'suspend', 'Test hold', $2) returning id`,
      [c.orgId, ownerB.id],
    );
    try {
      expect(await allowed()).toEqual([]);
    } finally {
      await db.query(
        `update private.platform_company_holds set lifted_at = now(), lifted_by = $2, lift_reason = 'Test clean-up'
         where id = $1`,
        [hold.rows[0]!.id, ownerB.id],
      );
    }
    expect(await allowed()).toEqual([contactId]);
  });

  it("L1: a receipt while client emails are paused is recorded as off; the server's check", async () => {
    const server = adminClient();
    const check = async () =>
      (
        await server.rpc("feature_paused_for", {
          p_organisation_id: other.orgId,
          p_feature: "client_emails",
        })
      ).data;
    expect(await check()).toBe(false);
    await pause(other.orgId, "client_emails", true);
    try {
      expect(await check()).toBe(true);
    } finally {
      await pause(other.orgId, "client_emails", false);
    }
    expect(await check()).toBe(false);
    expect(await code(other, "select public.feature_paused_for($1, 'lira')", [other.orgId])).toBe(
      "42501",
    );
    const { rows } = await db.query<{ src: string }>(
      "select prosrc as src from pg_proc where oid = 'private.record_receipt_off_read_only(uuid, uuid)'::regprocedure",
    );
    expect(rows[0]!.src).toContain("private.feature_killed(p_organisation_id, 'client_emails')");
  });

  it("L2: resending a self-onboarding invite is refused while self-onboarding is paused", async () => {
    const invite = await db.query<{ id: string }>(
      `insert into public.onboarding_invites (organisation_id, email, role, on_payroll, token_hash, created_by)
       values ($1, $2, 'guard', true, repeat('d', 64), $3) returning id`,
      [other.orgId, `resend-${randomUUID().slice(0, 6)}@example.test`, other.id],
    );
    const id = invite.rows[0]!.id;
    const rotate = () =>
      ownerCode("update public.onboarding_invites set token_hash = repeat('e', 64) where id = $1", [
        id,
      ]);
    expect(await rotate()).toBe("none");
    await pause(other.orgId, "self_onboarding", true);
    try {
      expect(await rotate()).toBe("MLFK1");
      // Other changes (opening, cancelling) still go.
      expect(
        await ownerCode(
          "update public.onboarding_invites set status = 'cancelled', decided_at = now() where id = $1",
          [id],
        ),
      ).toBe("none");
    } finally {
      await pause(other.orgId, "self_onboarding", false);
    }
  });
});
