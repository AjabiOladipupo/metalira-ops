/**
 * Slice AP.3, the admin portal acting on a company, against the real database (migration
 * 20261213120000_admin_customer_actions; docs/ADMIN_PORTAL.md "What AP.3 built"):
 * - capabilities per admin role, Lira refused, and no action on a company the admin belongs to;
 * - provisioning: a company with no owner, its owner invite (token set by the secret key only),
 *   accepted on the usual join path; the daily cap;
 * - modules: added on at once, removed off and locked (the owner can't turn them back on), the
 *   four new switches hide their area for everyone;
 * - suspend (read-only, MLSU1) and ban (no sign-in anywhere, workers included; a second admin
 *   once there are two; 9.2's closure clock), both lifted;
 * - the subscription through 9.4's own paths (trial bounds, plan, discount in basis points, a
 *   credit note to the kobo), payments to review;
 * - labels (the test label leaves a company out of the revenue) and notes;
 * - every action in the platform log and the company's own audit_log as "Metalira support".
 */
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  liveClaims,
  markPasswordTrusted,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";
import { seedGoldenUnbilled } from "./helpers/unbilled";

let db: pg.Client;
let ownerA: TenantUser; // an owner admin who also owns a customer company (MLPAC)
let ownerB: TestUser;
let billing: TestUser;
let support: TestUser;
let readOnly: TestUser;
let customer: TenantUser; // a customer company's owner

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

/** The refusal code a call as `user` raises. */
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

async function closeAdmins(ids: string[]): Promise<void> {
  await db.query(
    `update private.platform_admins set removed_at = now(), removed_reason = 'removed'
     where removed_at is null and user_id = any($1::uuid[])`,
    [ids],
  );
}

const made: string[] = [];

/** A plain company whose owner is a test user (target of the actions). */
async function company(label: string): Promise<TenantUser> {
  const t = await createTenantUser(label, `AP3 ${label} ${randomUUID().slice(0, 6)}`);
  made.push(t.orgId);
  return t;
}

async function org(id: string) {
  const { rows } = await db.query("select * from public.organisations where id = $1", [id]);
  return rows[0] as Record<string, unknown>;
}

async function sub(id: string) {
  const { rows } = await db.query(
    "select * from public.company_subscriptions where organisation_id = $1",
    [id],
  );
  return rows[0] as Record<string, unknown>;
}

/** The company's own audit rows written in this slice's actions. */
async function supportRows(orgId: string) {
  const { rows } = await db.query<{
    action: string;
    actor_id: string | null;
    channel: string;
    reason: string | null;
  }>(
    `select action, actor_id, channel, reason from public.audit_log
     where organisation_id = $1 and channel = 'metalira_support' order by at`,
    [orgId],
  );
  return rows;
}

async function platformLog(orgId: string) {
  const { rows } = await db.query<{ action: string; actor_user_id: string | null; reason: string }>(
    `select action, actor_user_id, reason from private.platform_admin_actions
     where subject_organisation_id = $1 order by id`,
    [orgId],
  );
  return rows;
}

const REASON = "Customer asked by phone";

beforeAll(async () => {
  db = await pgClient();
  ownerA = await createTenantUser("ap3-owner-a", `AP3 Admin Own Co ${randomUUID().slice(0, 6)}`);
  ownerB = await createTestUser("ap3-owner-b");
  billing = await createTestUser("ap3-billing");
  support = await createTestUser("ap3-support");
  readOnly = await createTestUser("ap3-readonly");
  customer = await company("customer");
  await makeAdmin(ownerA.id, "owner");
  await makeAdmin(ownerB.id, "owner");
  await makeAdmin(billing.id, "billing");
  await makeAdmin(support.id, "support");
  await makeAdmin(readOnly.id, "read_only");
});

afterAll(async () => {
  if (db) {
    // Every hold this file left open is lifted, so later files see ordinary companies (a banned
    // company's members count for nothing anywhere).
    await db.query(
      `update private.platform_company_holds set lifted_at = now(), lifted_by = $2,
         lift_reason = 'Test clean-up'
       where lifted_at is null and subject_organisation_id = any($1::uuid[])`,
      [made, ownerB?.id ?? randomUUID()],
    );
    await closeAdmins(
      [ownerA?.id, ownerB?.id, billing?.id, support?.id, readOnly?.id].filter((x): x is string =>
        Boolean(x),
      ),
    );
    await db.end();
  }
});

describe("who may act", () => {
  it("each capability is the role table's; customers, aal1 and Lira are refused", async () => {
    const target = await company("caps");
    const id = target.orgId;
    // support: extend, labels and notes; never billing, modules, suspend or provision
    expect(await code(support, "select public.platform_admin_suspend($1, $2)", [id, REASON])).toBe(
      "MLPA1",
    );
    expect(
      await code(support, "select public.platform_admin_set_discount($1, 100, $2)", [id, REASON]),
    ).toBe("MLPA1");
    expect(
      await code(support, "select public.platform_admin_set_module($1, 'costs', false, $2)", [
        id,
        REASON,
      ]),
    ).toBe("MLPA1");
    // billing: no notes, no ban, no modules
    expect(await code(billing, "select public.platform_admin_add_note($1, 'x')", [id])).toBe(
      "MLPA1",
    );
    expect(await code(billing, "select public.platform_admin_ban($1, $2)", [id, REASON])).toBe(
      "MLPA1",
    );
    // read only: reads, nothing else
    expect(
      await code(readOnly, "select public.platform_admin_extend_trial($1, 5, $2)", [id, REASON]),
    ).toBe("MLPA1");
    expect(
      await code(
        readOnly,
        "select public.platform_admin_provision_company('X Co', 'services', 'Ada Obi', 'x@example.test')",
      ),
    ).toBe("MLPA1");
    // a customer's owner, an aal1 session
    expect(await code(customer, "select public.platform_admin_add_note($1, 'x')", [id])).toBe(
      "MLPA1",
    );
    expect(
      await code(ownerB, "select public.platform_admin_suspend($1, $2)", [id, REASON], "aal1"),
    ).toBe("MLPA1");
    // Lira never
    await expect(
      as(ownerB, "select public.platform_admin_suspend($1, $2)", [id, REASON], "aal2", () =>
        db.query("select set_config('metalira.audit_channel', 'lira', true)"),
      ),
    ).rejects.toMatchObject({ code: "MLPA0" });
    // The anon and service roles can't call the admin functions at all.
    const anon = await anonClient().rpc("platform_admin_suspend", {
      p_organisation_id: id,
      p_reason: REASON,
    });
    expect(anon.error).not.toBeNull();
  });

  it("no action on a company the admin belongs to (MLPAC)", async () => {
    const id = ownerA.orgId;
    for (const [sql, params] of [
      ["select public.platform_admin_suspend($1, $2)", [id, REASON]],
      ["select public.platform_admin_ban($1, $2)", [id, REASON]],
      ["select public.platform_admin_extend_trial($1, 5, $2)", [id, REASON]],
      ["select public.platform_admin_set_module($1, 'costs', false, $2)", [id, REASON]],
      ["select public.platform_admin_add_note($1, 'a note')", [id]],
      ["select public.platform_admin_add_label($1, 'vip')", [id]],
      ["select public.platform_admin_set_discount($1, 100, $2)", [id, REASON]],
    ] as const) {
      expect(await code(ownerA, sql, [...params]), sql).toBe("MLPAC");
    }
    // Another admin may.
    expect(await code(ownerB, "select public.platform_admin_add_note($1, 'Checked')", [id])).toBe(
      "none",
    );
  });

  it("a reason is required: plain text, no personal numbers (MLPAJ)", async () => {
    const id = customer.orgId;
    expect(
      await code(support, "select public.platform_admin_extend_trial($1, 5, 'no')", [id]),
    ).toBe("MLPAJ");
    expect(
      await code(support, "select public.platform_admin_extend_trial($1, 5, $2)", [
        id,
        "Account 0123456789 asked",
      ]),
    ).toBe("MLPAJ");
  });
});

describe("provisioning a company", () => {
  it("makes a company with no owner and an owner invite the secret key issues once", async () => {
    const email = `rls-ap3-new-owner-${randomUUID()}@example.test`;
    const { rows } = await as<{ r: { organisation_id: string; invite_id: string } }>(
      ownerB,
      `select public.platform_admin_provision_company('AP3 New Co Ltd', 'services', 'Ada Obi', $1,
         45, 'operations', 'monthly', null, array['people', 'costs'], true) as r`,
      [email],
    );
    const { organisation_id: orgId, invite_id: inviteId } = rows[0]!.r;
    const o = await org(orgId);
    expect(o.created_by).toBeNull();
    expect(o.business_type).toBe("services");
    expect([o.people_enabled, o.shifts_enabled, o.payroll_enabled]).toEqual([true, false, false]);
    expect([o.costs_enabled, o.projects_enabled, o.revenue_enabled, o.stores_enabled]).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(o.lira_enabled).toBe(false);
    expect(o.modules_locked).toEqual([]);
    const owners = await db.query("select 1 from public.memberships where organisation_id = $1", [
      orgId,
    ]);
    expect(owners.rowCount).toBe(0);
    const s = await sub(orgId);
    expect(
      (new Date(s.trial_ends_on as string).getTime() -
        new Date(s.trial_started_on as string).getTime()) /
        86_400_000,
    ).toBe(45);
    expect(s.chosen_plan_code).toBe("operations");
    expect(s.chosen_by).toBeNull();
    const label = await db.query(
      "select kind from private.platform_company_labels where subject_organisation_id = $1 and removed_at is null",
      [orgId],
    );
    expect(label.rows.map((r) => r.kind)).toEqual(["test"]);
    const invite = await db.query(
      "select role, provisioned, created_by, email from public.membership_invites where id = $1",
      [inviteId],
    );
    expect(invite.rows[0]).toMatchObject({
      role: "owner",
      provisioned: true,
      created_by: null,
      email,
    });

    // The link's token is made outside the database; only the secret key sets its hash, once.
    const token = randomBytes(32).toString("hex");
    const hash = createHash("sha256").update(token).digest("hex");
    expect(
      await code(ownerB, "select * from public.platform_owner_invite_issue($1, $2)", [
        inviteId,
        hash,
      ]),
    ).toBe("42501");
    const issued = await adminClient().rpc("platform_owner_invite_issue", {
      p_invite_id: inviteId,
      p_token_hash: hash,
    });
    expect(issued.error).toBeNull();
    expect(issued.data?.[0]?.email).toBe(email);
    const again = await adminClient().rpc("platform_owner_invite_issue", {
      p_invite_id: inviteId,
      p_token_hash: createHash("sha256").update("other").digest("hex"),
    });
    expect(again.error?.code).toBe("MLPAF");

    // The invited address accepts on the usual join path, as an owner; the lookup says Metalira.
    const lookup = await adminClient().rpc("membership_invite_lookup", { p_token: token });
    expect(lookup.data?.[0]).toMatchObject({ inviter_name: "Metalira", role: "owner" });
    const password = `${randomBytes(18).toString("base64url")}a1`;
    const created = await adminClient().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    expect(created.error).toBeNull();
    await markPasswordTrusted(created.data.user!.id);
    const client = anonClient();
    expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
    const accepted = await client.rpc("accept_membership_invite", { p_token: token });
    expect(accepted.error).toBeNull();
    expect(accepted.data).toBe(orgId);
    const member = await db.query(
      "select role, created_by from public.memberships where organisation_id = $1",
      [orgId],
    );
    expect(member.rows).toEqual([{ role: "owner", created_by: created.data.user!.id }]);

    // A resend is refused once the company has an owner.
    expect(
      await code(ownerB, "select public.platform_admin_owner_invite_resend($1)", [orgId]),
    ).toBe("MLPAT");

    // Both logs, and no admin id in the company's.
    expect((await platformLog(orgId)).map((r) => r.action)).toContain("company.provisioned");
    const own = await supportRows(orgId);
    expect(own.map((r) => r.action)).toContain("metalira_support.company_provisioned");
    expect(own.every((r) => r.actor_id === null)).toBe(true);
    const leaked = await db.query(
      "select count(*)::int as n from public.audit_log where organisation_id = $1 and actor_id = $2",
      [orgId, ownerB.id],
    );
    expect(leaked.rows[0]!.n).toBe(0);
  });

  it("refuses bad input and a worker login, and caps 20 a day", async () => {
    expect(
      await code(
        ownerB,
        "select public.platform_admin_provision_company('Co', 'services', 'Ada', 'a@example.test', 91)",
      ),
    ).toBe("MLPAS");
    expect(
      await code(
        ownerB,
        "select public.platform_admin_provision_company('Co', 'services', 'Ada', 'a@example.test', 30, null, null, null, array['payroll'])",
      ),
    ).toBe("MLPAS");
    const worker = `w-${randomUUID()}@workers.metalira.invalid`;
    expect(
      await code(
        ownerB,
        "select public.platform_admin_provision_company('Co', 'services', 'Ada', $1)",
        [worker],
      ),
    ).toBe("MLPA2");
    // 20 a day an admin (rows written as the table owner stand in for earlier set-ups).
    const counter = await createTestUser("ap3-provision-cap");
    await makeAdmin(counter.id, "owner");
    try {
      await db.query(
        `insert into private.platform_company_provisions (subject_organisation_id, provisioned_by,
           owner_email, owner_name, trial_days, test_account)
         select gen_random_uuid(), $1, 'x@example.test', 'X', 30, true from generate_series(1, 20)`,
        [counter.id],
      );
      expect(
        await code(
          counter,
          "select public.platform_admin_provision_company('Cap Co', 'services', 'Ada Obi', 'cap@example.test')",
        ),
      ).toBe("MLPAL");
    } finally {
      await closeAdmins([counter.id]);
    }
  });
});

describe("modules", () => {
  it("can't switch billing off under a running contract (MLSW1, slice 12.0)", async () => {
    const t = await company("billing-on");
    const contract = randomUUID();
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
         start_date, vat_applies, status)
       values ($1, $2, gen_random_uuid(), 'AP3-1', 'Guarding', 'manned_post', '2026-01-01', false, 'active')`,
      [contract, t.orgId],
    );
    await db.query("commit");
    const off = () =>
      code(ownerB, "select public.platform_admin_set_module($1, 'billing', false, $2)", [
        t.orgId,
        REASON,
      ]);
    expect(await off()).toBe("MLSW1");
    expect((await org(t.orgId)).billing_enabled).toBe(true);
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "update public.contracts set status = 'ended', end_date = current_date where id = $1",
      [contract],
    );
    await db.query("commit");
    // What still waits is told and logged as counts, never naira.
    await seedGoldenUnbilled(t.orgId, { withPending: true });
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "update public.contracts set status = 'ended', end_date = current_date where organisation_id = $1",
      [t.orgId],
    );
    await db.query("commit");
    const waiting = [
      { item: "work", count: 96 },
      { item: "pending_days", count: 1 },
    ];
    const removed = await as<{ r: { waiting: unknown } }>(
      ownerB,
      "select public.platform_admin_set_module($1, 'billing', false, $2) as r",
      [t.orgId, REASON],
    );
    expect(removed.rows[0]!.r.waiting).toEqual(waiting);
    const { rows: logs } = await db.query<{ after: { waiting: unknown } }>(
      `select after from private.platform_admin_actions
         where subject_organisation_id = $1 and action = 'company.module_removed'
       union all
       select after from public.audit_log
         where organisation_id = $1 and action = 'metalira_support.module_removed'`,
      [t.orgId],
    );
    expect(logs.map((l) => l.after.waiting)).toEqual([waiting, waiting]);
    expect(JSON.stringify([removed.rows, logs])).not.toMatch(/kobo/);
    expect((await org(t.orgId)).billing_enabled).toBe(false);
    expect((await org(t.orgId)).modules_locked).toEqual(["billing"]);
  });

  it("removing turns a module off and locks it; adding turns it on again", async () => {
    const t = await company("modules");
    const id = t.orgId;
    // Shifts and Payroll need People.
    expect(
      await code(ownerB, "select public.platform_admin_set_module($1, 'people', false, $2)", [
        id,
        REASON,
      ]),
    ).toBe("MLPAM");
    await as(ownerB, "select public.platform_admin_set_module($1, 'payroll', false, $2)", [
      id,
      REASON,
    ]);
    let o = await org(id);
    expect(o.payroll_enabled).toBe(false);
    expect(o.modules_locked).toEqual(["payroll"]);
    // The company's owner can't turn it back on, but keeps their other switches.
    const refused = await t.client.rpc("set_company_modules", {
      p_organisation_id: id,
      p_shifts_enabled: true,
      p_people_enabled: true,
      p_payroll_enabled: true,
    });
    expect(refused.error?.code).toBe("MLMO5");
    const kept = await t.client.rpc("set_company_modules", {
      p_organisation_id: id,
      p_shifts_enabled: false,
      p_people_enabled: true,
      p_payroll_enabled: false,
    });
    expect(kept.error).toBeNull();
    // Removed twice is refused; adding unlocks and switches on.
    expect(
      await code(ownerB, "select public.platform_admin_set_module($1, 'payroll', false, $2)", [
        id,
        REASON,
      ]),
    ).toBe("MLPAM");
    await as(ownerB, "select public.platform_admin_set_module($1, 'payroll', true, $2)", [
      id,
      REASON,
    ]);
    o = await org(id);
    expect(o.payroll_enabled).toBe(true);
    expect(o.modules_locked).toEqual([]);
    const audit = await supportRows(id);
    expect(audit.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        "metalira_support.module_removed",
        "metalira_support.module_added",
        "organisations.update",
      ]),
    );
    expect(audit.every((r) => r.actor_id === null && r.reason !== REASON)).toBe(true);
  });

  it("the staff file's parts work as Lira: taken away, then given back for the company to turn on (2.1)", async () => {
    const t = await company("staff-part");
    const id = t.orgId;
    const support = (on: boolean) =>
      as(ownerB, "select public.platform_admin_set_module($1, 'documents', $3, $2)", [
        id,
        REASON,
        on,
      ]);
    const turnOn = () =>
      t.client.rpc("set_staff_part", {
        p_organisation_id: id,
        p_part: "documents",
        p_enabled: true,
      });
    // Nothing to add: it is there already, and off.
    expect(
      await code(ownerB, "select public.platform_admin_set_module($1, 'documents', true, $2)", [
        id,
        REASON,
      ]),
    ).toBe("MLPAM");
    expect((await turnOn()).error).toBeNull();
    await support(false);
    expect(await org(id)).toMatchObject({
      documents_enabled: false,
      modules_locked: ["documents"],
    });
    expect((await turnOn()).error?.code).toBe("MLMO5");
    await support(true);
    expect(await org(id)).toMatchObject({ documents_enabled: false, modules_locked: [] });
    expect((await turnOn()).error).toBeNull();
    expect(await org(id)).toMatchObject({ documents_enabled: true, stores_enabled: true });
  });

  it("Lira: removed is off and locked for the owner; added, the owner turns it on", async () => {
    const t = await company("lira");
    const id = t.orgId;
    expect(
      (await t.client.rpc("set_company_lira", { p_organisation_id: id, p_enabled: true })).error,
    ).toBeNull();
    await as(ownerB, "select public.platform_admin_set_module($1, 'lira', false, $2)", [
      id,
      REASON,
    ]);
    expect((await org(id)).lira_enabled).toBe(false);
    const refused = await t.client.rpc("set_company_lira", {
      p_organisation_id: id,
      p_enabled: true,
    });
    expect(refused.error?.code).toBe("MLMO5");
    await as(ownerB, "select public.platform_admin_set_module($1, 'lira', true, $2)", [id, REASON]);
    expect((await org(id)).lira_enabled).toBe(false);
    expect(
      (await t.client.rpc("set_company_lira", { p_organisation_id: id, p_enabled: true })).error,
    ).toBeNull();
  });

  it("the four new switches hide their area for everyone in the company", async () => {
    const t = await company("areas");
    const id = t.orgId;
    const visible = async () =>
      (
        await as<{ n: number }>(
          t,
          "select count(*)::int as n from private.hidden_area_org_ids(array['costs']) x where x = $1",
          [id],
        )
      ).rows[0]!.n === 0;
    expect(await visible()).toBe(true);
    await as(ownerB, "select public.platform_admin_set_module($1, 'costs', false, $2)", [
      id,
      REASON,
    ]);
    expect(await visible()).toBe(false);
    await expect(
      as(t, "select private.assert_area_visible($1, 'costs')", [id]),
    ).rejects.toMatchObject({ code: "MLAR1" });
    // The write guard refuses a costs table for a built-in role too.
    await expect(
      as(t, "select public.save_cost_category($1, null, 'Fuel AP3', 'direct')", [id]),
    ).rejects.toMatchObject({ code: "MLAR1" });
    await as(ownerB, "select public.platform_admin_set_module($1, 'costs', true, $2)", [
      id,
      REASON,
    ]);
    expect(await visible()).toBe(true);
  });
});

describe("suspend", () => {
  it("pauses new work as read-only does, with its own sentence; lifted", async () => {
    const t = await company("suspend");
    const id = t.orgId;
    const r = await as<{ r: { status: string; owners: { email: string }[] } }>(
      ownerB,
      "select public.platform_admin_suspend($1, $2) as r",
      [id, REASON],
    );
    expect(r.rows[0]!.r.status).toBe("applied");
    expect(r.rows[0]!.r.owners.map((o) => o.email)).toEqual([t.email]);
    expect(await code(ownerB, "select public.platform_admin_suspend($1, $2)", [id, REASON])).toBe(
      "MLPAN",
    );
    const hold = await t.client.rpc("my_company_hold", { p_organisation_id: id });
    expect(hold.data).toBe("suspend");
    // Sign-in still works: the owner reads their company.
    const seen = await t.client.from("organisations").select("id").eq("id", id);
    expect(seen.data).toHaveLength(1);
    // A new worker is paused (the 9.4 guard, MLSU1, with the suspension's sentence).
    await expect(
      db.query(
        `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
         values ($1, 'AP3-1', 'Ada', 'Obi', 'permanent', '2026-01-05')`,
        [id],
      ),
    ).rejects.toMatchObject({
      code: "MLSU1",
      message: expect.stringContaining("Metalira support"),
    });
    await as(ownerB, "select public.platform_admin_lift_hold($1, $2)", [id, REASON]);
    await db.query(
      `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
       values ($1, 'AP3-1', 'Ada', 'Obi', 'permanent', '2026-01-05')`,
      [id],
    );
    expect((await t.client.rpc("my_company_hold", { p_organisation_id: id })).data).toBeNull();
    const own = await supportRows(id);
    expect(own.map((x) => x.action)).toEqual(
      expect.arrayContaining([
        "metalira_support.company_suspended",
        "metalira_support.suspension_lifted",
      ]),
    );
    const log = await platformLog(id);
    expect(log.find((x) => x.action === "company.suspended")).toMatchObject({
      actor_user_id: ownerB.id,
      reason: REASON,
    });
  });
});

describe("ban", () => {
  it("needs a second admin, signs everyone out and refuses every session, workers included", async () => {
    const t = await company("ban");
    const id = t.orgId;
    // A worker login in the company.
    const { data: w } = await adminClient()
      .from("workers")
      .insert({
        organisation_id: id,
        staff_id: "AP3-W1",
        first_name: "Ngozi",
        last_name: "Eze",
        employment_type: "permanent",
        start_date: "2025-01-06",
      })
      .select("id")
      .single();
    const invite = await t.client.rpc("create_worker_invites", {
      p_organisation_id: id,
      p_worker_ids: [w!.id],
      p_sent_via: "print",
    });
    expect(invite.error).toBeNull();
    const workerEmail = `w-${w!.id}@workers.metalira.invalid`;
    const login = await adminClient().auth.admin.createUser({
      email: workerEmail,
      email_confirm: true,
      app_metadata: { login: "worker" },
    });
    const workerId = login.data.user!.id;
    const acc = await adminClient().rpc("accept_worker_invite", {
      p_token: invite.data![0]!.token,
      p_auth_user_id: workerId,
      p_pin_hash: `s1$k1$${"A".repeat(22)}$${"B".repeat(43)}`,
    });
    expect(acc.error).toBeNull();

    // More than one admin: it waits; the asker can't confirm; a ban on oneself's company is MLPAC.
    const asked = await as<{ r: { status: string; request_id: string } }>(
      ownerB,
      "select public.platform_admin_ban($1, $2) as r",
      [id, REASON],
    );
    expect(asked.rows[0]!.r.status).toBe("pending");
    const requestId = asked.rows[0]!.r.request_id;
    expect(await code(ownerB, "select public.platform_admin_ban($1, $2)", [id, REASON])).toBe(
      "MLPA8",
    );
    expect(await code(ownerB, "select public.platform_admin_confirm($1)", [requestId])).toBe(
      "MLPAA",
    );
    const listed = await as<{ n: number }>(
      readOnly,
      "select count(*)::int as n from public.platform_admin_ban_requests_list($1) where can_confirm",
      [id],
    );
    expect(listed.rows[0]!.n).toBe(1);
    // The generic list leaves bans out.
    const generic = await as<{ n: number }>(
      readOnly,
      "select count(*)::int as n from public.platform_admin_requests_list() where kind = 'ban'",
    );
    expect(generic.rows[0]!.n).toBe(0);

    const confirmed = await as<{ r: { status: string; kind: string } }>(
      readOnly,
      "select public.platform_admin_confirm($1) as r",
      [requestId],
    );
    expect(confirmed.rows[0]!.r).toMatchObject({ status: "applied", kind: "ban" });

    // Every member's sessions ended.
    const sessions = await db.query(
      "select count(*)::int as n from auth.sessions where user_id = any($1::uuid[])",
      [[t.id, workerId]],
    );
    expect(sessions.rows[0]!.n).toBe(0);
    // A new session (any sign-in) counts for nothing: no company, no rows, no worker record.
    const orgs = await as<{ n: number }>(t, "select count(*)::int as n from public.organisations");
    expect(orgs.rows[0]!.n).toBe(0);
    const trusted = await as<{ t: boolean }>(t, "select private.session_trusted() as t");
    expect(trusted.rows[0]!.t).toBe(false);
    const blocked = await as<{ b: boolean }>(t, "select public.my_login_blocked() as b");
    expect(blocked.rows[0]!.b).toBe(true);
    const workerRows = await as<{ n: number }>(
      { id: workerId },
      "select count(*)::int as n from public.memberships",
    );
    expect(workerRows.rows[0]!.n).toBe(0);
    expect(
      (await as<{ n: number }>({ id: workerId }, "select count(*)::int as n from public.workers"))
        .rows[0]!.n,
    ).toBe(0);
    const byKey = await adminClient().rpc("platform_login_blocked", { p_user_id: workerId });
    expect(byKey.data).toBe(true);

    // 9.2's clock: a closure with no person named, its owner emails marked sent; the subscription
    // is cancelled while it is closed.
    const closure = await db.query(
      "select id, closed_by, reason, deletion_due_on - closed_on as days from public.company_closures where organisation_id = $1 and cancelled_at is null",
      [id],
    );
    expect(closure.rows[0]).toMatchObject({ closed_by: null, reason: "banned" });
    // DR.1: the ban's clock is 12 calendar months (owner, 18 Dec 2026).
    const banDue = await db.query<{ ok: boolean }>(
      "select deletion_due_on = (closed_on + interval '12 months')::date as ok from public.company_closures where id = $1",
      [closure.rows[0]!.id],
    );
    expect(banDue.rows[0]!.ok).toBe(true);
    const notices = await db.query(
      "select kind from private.company_closure_notices where closure_id = $1 order by kind",
      [closure.rows[0]!.id],
    );
    expect(notices.rows.map((r) => r.kind)).toEqual(["closed", "reminder_1", "reminder_14"]);
    expect((await sub(id)).status).toBe("cancelled");

    // Lifted: the ban's closure reopens and sign-in works again.
    await as(ownerB, "select public.platform_admin_lift_hold($1, $2)", [id, REASON]);
    const reopened = await db.query(
      "select cancelled_at, cancelled_by from public.company_closures where id = $1",
      [closure.rows[0]!.id],
    );
    expect(reopened.rows[0]!.cancelled_at).not.toBeNull();
    expect(reopened.rows[0]!.cancelled_by).toBeNull();
    const after = await as<{ n: number }>(t, "select count(*)::int as n from public.organisations");
    expect(after.rows[0]!.n).toBe(1);
    expect((await sub(id)).status).not.toBe("cancelled");

    const own = await supportRows(id);
    expect(own.map((r) => r.action)).toEqual(
      expect.arrayContaining(["metalira_support.company_banned", "metalira_support.ban_lifted"]),
    );
    expect(own.every((r) => r.actor_id === null)).toBe(true);
    expect((await platformLog(id)).map((r) => r.action)).toEqual(
      expect.arrayContaining(["company_request.raised", "company.banned", "company.ban_lifted"]),
    );
  });

  it("the confirming admin must be outside the company (MLPAC)", async () => {
    const asked = await as<{ r: { request_id: string } }>(
      ownerB,
      "select public.platform_admin_ban($1, $2) as r",
      [ownerA.orgId, REASON],
    );
    const requestId = asked.rows[0]!.r.request_id;
    expect(await code(ownerA, "select public.platform_admin_confirm($1)", [requestId])).toBe(
      "MLPAC",
    );
    await as(ownerB, "select public.platform_admin_cancel($1)", [requestId]);
  });

  it("with one active admin it applies at once", async () => {
    const t = await company("ban-solo");
    const solo = await createTestUser("ap3-solo-owner");
    const others = await db.query<{ user_id: string; role: string }>(
      "select user_id, role from private.platform_admins where removed_at is null",
    );
    await closeAdmins(others.rows.map((r) => r.user_id));
    await makeAdmin(solo.id, "owner");
    try {
      const r = await as<{ r: { status: string } }>(
        solo,
        "select public.platform_admin_ban($1, $2) as r",
        [t.orgId, REASON],
      );
      expect(r.rows[0]!.r.status).toBe("applied");
    } finally {
      await closeAdmins([solo.id]);
      for (const row of others.rows) await makeAdmin(row.user_id, row.role);
    }
  });
});

describe("subscription", () => {
  it("extends a trial within its bounds, through the company's own row", async () => {
    const t = await company("trial");
    const before = await sub(t.orgId);
    const end = await as<{ d: string }>(
      support,
      "select public.platform_admin_extend_trial($1, 10, $2)::text as d",
      [t.orgId, REASON],
    );
    const after = await sub(t.orgId);
    const stored = await db.query<{ d: string }>(
      "select trial_ends_on::text as d from public.company_subscriptions where organisation_id = $1",
      [t.orgId],
    );
    expect(end.rows[0]!.d).toBe(stored.rows[0]!.d);
    expect(
      (new Date(after.trial_ends_on as string).getTime() -
        new Date(before.trial_ends_on as string).getTime()) /
        86_400_000,
    ).toBe(10);
    // The owner's own one-time extension is left for them.
    expect(after.trial_extended_at).toBeNull();
    expect(
      await code(support, "select public.platform_admin_extend_trial($1, 91, $2)", [
        t.orgId,
        REASON,
      ]),
    ).toBe("MLPAK");
    expect(
      await code(support, "select public.platform_admin_extend_trial($1, 0, $2)", [
        t.orgId,
        REASON,
      ]),
    ).toBe("MLPAK");
    // Never more than 365 days from the trial's start.
    for (let i = 0; i < 3; i += 1) {
      await as(support, "select public.platform_admin_extend_trial($1, 90, $2)", [t.orgId, REASON]);
    }
    expect(
      await code(support, "select public.platform_admin_extend_trial($1, 90, $2)", [
        t.orgId,
        REASON,
      ]),
    ).toBe("MLPAK");
    // A paying company has no trial to extend.
    const paying = await company("paying");
    await db.query(
      `update public.company_subscriptions set billing_anchor = current_date, period_start = current_date,
         period_end = current_date + 30, status = 'active' where organisation_id = $1`,
      [paying.orgId],
    );
    expect(
      await code(billing, "select public.platform_admin_extend_trial($1, 5, $2)", [
        paying.orgId,
        REASON,
      ]),
    ).toBe("MLPAK");
    const audit = await supportRows(t.orgId);
    expect(audit.map((r) => r.action)).toEqual(
      expect.arrayContaining(["metalira_support.trial_extended", "company_subscriptions.update"]),
    );
  });

  it("sets the next plan and a discount (basis points) through 9.4's columns", async () => {
    const t = await company("plan");
    await as(billing, "select public.platform_admin_set_plan($1, 'workforce', 'annual', 25, $2)", [
      t.orgId,
      REASON,
    ]);
    const s = await sub(t.orgId);
    expect(s).toMatchObject({
      chosen_plan_code: "workforce",
      chosen_cycle: "annual",
      chosen_committed_workers: 25,
      chosen_by: null,
    });
    expect(
      await code(
        billing,
        "select public.platform_admin_set_plan($1, 'workforce', 'monthly', 3, $2)",
        [t.orgId, REASON],
      ),
    ).toBe("MLSUA");
    await as(billing, "select public.platform_admin_set_discount($1, 1250, $2)", [t.orgId, REASON]);
    expect(await sub(t.orgId)).toMatchObject({ discount_bps: 1250, discount_reason: REASON });
    expect(
      await code(billing, "select public.platform_admin_set_discount($1, 10001, $2)", [
        t.orgId,
        REASON,
      ]),
    ).toBe("MLPAV");
    expect(
      await code(billing, "select public.platform_admin_set_discount($1, 1250, $2)", [
        t.orgId,
        REASON,
      ]),
    ).toBe("MLPAV");
  });

  it("issues a credit note on a paid invoice through 9.4's path, to the kobo", async () => {
    const t = await company("credit");
    const number = `MLS-${randomInt(100_000_000, 999_999_999)}`;
    const net = 4_500_000n;
    const vat = (net * 750n + 5000n) / 10000n;
    await db.query(
      `insert into public.subscription_invoices (
         organisation_id, number, kind, plan_code, plan_version_id, cycle, period_start,
         period_end, issue_date, due_date, subtotal_kobo, discount_bps, discount_kobo, net_kobo,
         vat_rate_bps, vat_kobo, total_kobo, seller_vat_registered, buyer_name, provider_env, credited
       ) values ($1, $2, 'subscription', 'workforce',
         (select id from public.subscription_plans where code = 'workforce' order by effective_from limit 1),
         'monthly', current_date, current_date + 30, current_date, current_date, $3, 0, 0, $3, 750,
         $4, $5, true, 'Buyer', 'live', false)`,
      [t.orgId, number, net.toString(), vat.toString(), (net + vat).toString()],
    );
    const checkout = await db.query<{ id: string }>(
      `insert into public.subscription_checkouts (organisation_id, invoice_id, payment_reference,
         amount_kobo, provider_env, created_by)
       select $1, i.id, $3, i.total_kobo, 'live', $4 from public.subscription_invoices i
       where i.number = $2 returning id`,
      [t.orgId, number, `MLSUB-ap3-${randomUUID()}`, t.id],
    );
    await db.query(
      `insert into public.subscription_payments (organisation_id, invoice_id, checkout_id, provider,
         provider_env, transaction_reference, amount_kobo, currency, paid_at, receipt_number)
       select $1, i.id, $3, 'fixture', 'live', $4, i.total_kobo, 'NGN', now(), $5
       from public.subscription_invoices i where i.number = $2`,
      [
        t.orgId,
        number,
        checkout.rows[0]!.id,
        `ap3-${randomUUID()}`,
        `MLR-${randomInt(100_000_000, 999_999_999)}`,
      ],
    );
    expect(
      await code(support, "select public.platform_admin_credit_invoice($1, $2, $3)", [
        t.orgId,
        number,
        REASON,
      ]),
    ).toBe("MLPA1");
    expect(
      await code(billing, "select public.platform_admin_credit_invoice($1, 'MLS-000000001', $2)", [
        t.orgId,
        REASON,
      ]),
    ).toBe("MLPAR");
    const r = await as<{ r: { number: string; refund_due: boolean; total_kobo: string } }>(
      billing,
      "select public.platform_admin_credit_invoice($1, $2, $3) as r",
      [t.orgId, number, REASON],
    );
    expect(r.rows[0]!.r.refund_due).toBe(true);
    expect(BigInt(r.rows[0]!.r.total_kobo)).toBe(net + vat);
    const note = await db.query(
      "select net_kobo::text, vat_kobo::text, total_kobo::text, issued_by from public.subscription_credit_notes where number = $1",
      [r.rows[0]!.r.number],
    );
    expect(note.rows[0]).toEqual({
      net_kobo: net.toString(),
      vat_kobo: vat.toString(),
      total_kobo: (net + vat).toString(),
      issued_by: "Metalira support",
    });
    const ledger = await db.query(
      "select net_kobo::text, vat_kobo::text from private.metalira_sales_ledger where document_number = $1",
      [r.rows[0]!.r.number],
    );
    expect(ledger.rows[0]).toEqual({ net_kobo: (-net).toString(), vat_kobo: (-vat).toString() });
    expect(
      await code(billing, "select public.platform_admin_credit_invoice($1, $2, $3)", [
        t.orgId,
        number,
        REASON,
      ]),
    ).toBe("MLPAR");
  });

  it("marks a payment waiting for review as reviewed; no money moves", async () => {
    const t = await company("review");
    const ref = `ap3r-${randomUUID()}`;
    const { rows } = await db.query<{ id: string }>(
      `insert into private.subscription_unapplied_payments (transaction_reference, outcome,
         buyer_organisation_id, amount_kobo, currency, provider_env)
       values ($1, 'mismatch', $2, 123456, 'NGN', 'live') returning id`,
      [ref, t.orgId],
    );
    const id = rows[0]!.id;
    const listed = await as<{ n: number }>(
      billing,
      "select count(*)::int as n from public.platform_admin_payments_to_review() where id = $1 and amount_kobo = '123456'",
      [id],
    );
    expect(listed.rows[0]!.n).toBe(1);
    expect(
      await code(support, "select public.platform_admin_review_payment($1, $2)", [id, REASON]),
    ).toBe("MLPA1");
    await as(billing, "select public.platform_admin_review_payment($1, $2)", [id, REASON]);
    const left = await db.query(
      "select count(*)::int as n from private.subscription_payments_to_review where id = $1",
      [id],
    );
    expect(left.rows[0]!.n).toBe(0);
    expect(
      await code(billing, "select public.platform_admin_review_payment($1, $2)", [id, REASON]),
    ).toBe("MLPAQ");
  });
});

describe("labels and notes", () => {
  it("labels: fixed and custom (10 at most), removed once; notes insert-only; admin-only", async () => {
    const t = await company("labels");
    const id = t.orgId;
    await as(support, "select public.platform_admin_add_label($1, 'vip')", [id]);
    expect(await code(support, "select public.platform_admin_add_label($1, 'vip')", [id])).toBe(
      "MLPAO",
    );
    expect(
      await code(support, "select public.platform_admin_add_label($1, 'custom', '<b>')", [id]),
    ).toBe("MLPAO");
    for (let i = 0; i < 10; i += 1) {
      await as(support, "select public.platform_admin_add_label($1, 'custom', $2)", [
        id,
        `Group ${i}`,
      ]);
    }
    expect(
      await code(support, "select public.platform_admin_add_label($1, 'custom', 'Group 10')", [id]),
    ).toBe("MLPAO");
    const vip = await db.query<{ id: string }>(
      "select id from private.platform_company_labels where subject_organisation_id = $1 and kind = 'vip'",
      [id],
    );
    await as(support, "select public.platform_admin_remove_label($1, $2)", [id, vip.rows[0]!.id]);
    expect(
      await code(support, "select public.platform_admin_remove_label($1, $2)", [
        id,
        vip.rows[0]!.id,
      ]),
    ).toBe("MLPAO");

    await as(support, "select public.platform_admin_add_note($1, 'Called the owner')", [id]);
    expect(
      await code(support, "select public.platform_admin_add_note($1, 'Account 0123456789')", [id]),
    ).toBe("MLPAP");
    await expect(
      db.query(
        "update private.platform_company_notes set body = 'x' where subject_organisation_id = $1",
        [id],
      ),
    ).rejects.toMatchObject({ code: "MLPAE" });

    // Admin-only: a customer reads none of it, and the company's own log has none of it.
    await expect(
      as(t, "select count(*) from private.platform_company_notes"),
    ).rejects.toMatchObject({ code: "42501" });
    expect((await supportRows(id)).length).toBe(0);
    const page = await as<{ c: { labels: unknown[]; notes: { body: string }[] } }>(
      readOnly,
      "select public.platform_admin_customer($1) as c",
      [id],
    );
    expect(page.rows[0]!.c.labels).toHaveLength(10);
    expect(page.rows[0]!.c.notes.map((n) => n.body)).toEqual(["Called the owner"]);
  });

  it("the test label leaves a company out of the revenue and the figures", async () => {
    const t = await company("test-label");
    const number = `MLS-${randomInt(100_000_000, 999_999_999)}`;
    await db.query(
      `insert into private.metalira_sales_ledger (entry_kind, document_number, invoice_number,
         buyer_organisation_id, buyer_name, on_date, net_kobo, vat_kobo, total_kobo,
         transaction_reference, provider_env, invoice_kind)
       values ('payment', $1, $2, $3, 'Buyer', current_date, 1000000, 75000, 1075000, $4, 'live', 'subscription')`,
      [`MLR-${randomInt(100_000_000, 999_999_999)}`, number, t.orgId, `ap3t-${randomUUID()}`],
    );
    const read = async () => {
      const o = await as<{
        o: { statuses: { total: number }; revenue: { to_date: { net: string } } };
      }>(billing, "select public.platform_admin_overview() as o");
      return o.rows[0]!.o;
    };
    const before = await read();
    // Review L5: owner and billing admins only.
    expect(
      await code(support, "select public.platform_admin_add_label($1, 'test')", [t.orgId]),
    ).toBe("MLPA1");
    await as(billing, "select public.platform_admin_add_label($1, 'test')", [t.orgId]);
    const after = await read();
    expect(BigInt(before.revenue.to_date.net) - BigInt(after.revenue.to_date.net)).toBe(1_000_000n);
    expect(before.statuses.total - after.statuses.total).toBe(1);
    // The list still shows it (filter "test"); the at-risk list never does.
    const listed = await as<{ n: number }>(
      readOnly,
      "select count(*)::int as n from public.platform_admin_customers(null, 'test', null, null, 500) where organisation_id = $1",
      [t.orgId],
    );
    expect(listed.rows[0]!.n).toBe(1);
  });
});

describe("review fixes (AP.3)", () => {
  /** Bans with ownerB as the only active admin (applies at once), then restores the others. */
  async function banAlone(orgId: string): Promise<void> {
    const others = await db.query<{ user_id: string; role: string }>(
      "select user_id, role from private.platform_admins where removed_at is null and user_id <> $1",
      [ownerB.id],
    );
    await closeAdmins(others.rows.map((r) => r.user_id));
    try {
      const r = await as<{ r: { status: string } }>(
        ownerB,
        "select public.platform_admin_ban($1, $2) as r",
        [orgId, REASON],
      );
      expect(r.rows[0]!.r.status).toBe("applied");
    } finally {
      for (const row of others.rows) await makeAdmin(row.user_id, row.role);
    }
  }
  async function body(name: string): Promise<string> {
    const { rows } = await db.query<{ src: string }>(
      `select string_agg(p.prosrc, ' ') as src from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = $1`,
      [name],
    );
    return rows[0]!.src ?? "";
  }

  it("H1: a banned company's invoices, client emails and reminders are paused; its client links closed", async () => {
    const t = await company("h1");
    await as(ownerB, "select public.platform_admin_suspend($1, $2)", [t.orgId, REASON]);
    await as(ownerB, "select public.platform_admin_lift_hold($1, $2)", [t.orgId, REASON]);
    await banAlone(t.orgId);
    // The 9.4 guard (its triggers on invoices, credit notes, pending client emails, payroll runs,
    // workers and roster publishing) refuses while the company is banned, not only suspended.
    await expect(
      db.query(
        `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
         values ($1, 'AP3-H1', 'Ada', 'Obi', 'permanent', '2026-01-05')`,
        [t.orgId],
      ),
    ).rejects.toMatchObject({ code: "MLSU1" });
    expect(await body("subscription_write_guard")).toContain(
      "private.company_hold(new.organisation_id) is not null",
    );
    // The reminder job reads no held company; client and onboarding links refuse a banned one.
    expect(await body("reminder_candidates")).toContain(
      "private.company_hold(i.organisation_id) is null",
    );
    expect(await body("project_review_link_usable")).toContain(
      "private.company_banned(l.organisation_id)",
    );
    expect(await body("self_onboarding_lookup")).toContain(
      "private.company_banned(inv.organisation_id)",
    );
    expect(await body("submit_self_onboarding")).toContain(
      "private.company_banned(inv.organisation_id)",
    );
    const reminders = await adminClient().rpc("reminder_candidates", {
      p_organisation_id: t.orgId,
    });
    expect(reminders.error).toBeNull();
    expect(reminders.data).toEqual([]);
  });

  it("M1: Lira removed stops worker Lira too", async () => {
    const t = await company("m1");
    await as(ownerB, "select public.platform_admin_set_module($1, 'lira', false, $2)", [
      t.orgId,
      REASON,
    ]);
    const refused = await t.client.rpc("set_worker_lira", {
      p_organisation_id: t.orgId,
      p_enabled: true,
      p_daily_cap: 100,
      p_privacy_version: "1.0",
    });
    expect(refused.error?.code).toBe("MLMO5");
    expect(await body("worker_lira_allowed_for")).toContain(
      "private.company_lira_on(p_organisation_id)",
    );
    expect(await body("lira_begin_worker_question")).toContain(
      "private.company_lira_on(p_organisation_id)",
    );
    const on = await db.query<{ on: boolean }>("select private.company_lira_on($1) as on", [
      t.orgId,
    ]);
    expect(on.rows[0]!.on).toBe(false);
  });

  it("L1: the owner's own extension never passes 365 days from the trial's start", async () => {
    const t = await company("l1");
    await db.query(
      `update public.company_subscriptions set trial_started_on = current_date - 360,
         trial_ends_on = current_date + 4 where organisation_id = $1`,
      [t.orgId],
    );
    const ext = await t.client.rpc("extend_subscription_trial", { p_organisation_id: t.orgId });
    expect(ext.error).toBeNull();
    const row = await db.query<{ ok: boolean }>(
      `select trial_ends_on = trial_started_on + 365 as ok from public.company_subscriptions
       where organisation_id = $1`,
      [t.orgId],
    );
    expect(row.rows[0]!.ok).toBe(true);
  });

  it("L3: a ban ends the company's invites; a banned login joins no company", async () => {
    const t = await company("l3");
    const invite = await t.client.rpc("create_membership_invite", {
      p_organisation_id: t.orgId,
      p_email: `rls-ap3-l3-${randomUUID()}@example.test`,
      p_role: "hr",
    });
    expect(invite.error).toBeNull();
    // Another company invites the banned company's owner.
    const elsewhere = await customer.client.rpc("create_membership_invite", {
      p_organisation_id: customer.orgId,
      p_email: t.email,
      p_role: "hr",
    });
    expect(elsewhere.error).toBeNull();
    await banAlone(t.orgId);
    const open = await db.query<{ n: number }>(
      "select count(*)::int as n from public.membership_invites where organisation_id = $1 and accepted_at is null and revoked_at is null",
      [t.orgId],
    );
    expect(open.rows[0]!.n).toBe(0);
    expect(
      await code(t, "select public.accept_membership_invite($1)", [elsewhere.data as string]),
    ).toBe("42501");
  });

  it("L4: a company with every one of a table's areas off hides it; its jobs skip it", async () => {
    const t = await company("l4");
    await as(ownerB, "select public.platform_admin_set_module($1, 'stores', false, $2)", [
      t.orgId,
      REASON,
    ]);
    const hidden = await as<{ n: number }>(
      t,
      "select count(*)::int as n from private.hidden_all_area_org_ids(array['stores']) x where x = $1",
      [t.orgId],
    );
    expect(hidden.rows[0]!.n).toBe(1);
    const mixed = await as<{ n: number }>(
      t,
      "select count(*)::int as n from private.hidden_all_area_org_ids(array['stores', 'people']) x where x = $1",
      [t.orgId],
    );
    expect(mixed.rows[0]!.n).toBe(0);
    expect(await body("low_stock_digest_rows")).toContain(
      "'stores' = any (private.company_areas_off",
    );
    expect(await body("claim_project_task_reminders")).toContain(
      "'projects' = any (private.company_areas_off",
    );
  });

  it("L6: a test account is out of customers lost and the payments to review", async () => {
    const t = await company("l6");
    await as(billing, "select public.platform_admin_add_label($1, 'test')", [t.orgId]);
    const read = async () =>
      (
        await as<{ o: { payments_to_review: number; lost_by_month: { count: number }[] } }>(
          billing,
          "select public.platform_admin_overview() as o",
        )
      ).rows[0]!.o;
    const before = await read();
    await db.query(
      `insert into private.company_departures (closure_id, subject_organisation_id, closed_on, closed_at, reason)
       values (gen_random_uuid(), $1, current_date, now(), 'other')`,
      [t.orgId],
    );
    await db.query(
      `insert into private.subscription_unapplied_payments (transaction_reference, outcome,
         buyer_organisation_id, amount_kobo, currency, provider_env)
       values ($1, 'mismatch', $2, 500, 'NGN', 'live')`,
      [`ap3l6-${randomUUID()}`, t.orgId],
    );
    const after = await read();
    expect(after.payments_to_review).toBe(before.payments_to_review);
    expect(after.lost_by_month.at(-1)!.count).toBe(before.lost_by_month.at(-1)!.count);
  });

  it("L8: 6 suspensions, bans and lifts a company in 24 hours", async () => {
    const t = await company("l8");
    for (let i = 0; i < 3; i += 1) {
      await as(ownerB, "select public.platform_admin_suspend($1, $2)", [t.orgId, REASON]);
      await as(ownerB, "select public.platform_admin_lift_hold($1, $2)", [t.orgId, REASON]);
    }
    expect(
      await code(ownerB, "select public.platform_admin_suspend($1, $2)", [t.orgId, REASON]),
    ).toBe("MLPAW");
  });

  it("L-a: worker Lira needs Lira on for the company, in the switch and the worker app's state", async () => {
    const t = await company("la");
    const off = await t.client.rpc("set_worker_lira", {
      p_organisation_id: t.orgId,
      p_enabled: true,
      p_daily_cap: 100,
      p_privacy_version: "1.0",
    });
    expect(off.error?.code).toBe("MLWL1");
    expect(await body("worker_lira_state")).toContain("private.company_lira_on(p_organisation_id)");
  });

  it("L-b: a role showing only Projects in a company with Projects off sees no Projects or Revenue table", async () => {
    const t = await company("lb");
    const role = await t.client.rpc("create_custom_role", {
      p_organisation_id: t.orgId,
      p_name: "Projects only",
      p_packs: ["ops_manager"],
      p_areas: ["projects"],
    });
    expect(role.error).toBeNull();
    const member = await createTestUser("ap3-lb-member");
    const { data: token, error } = await t.client.rpc("create_membership_invite", {
      p_organisation_id: t.orgId,
      p_email: member.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(error).toBeNull();
    expect(
      (await member.client.rpc("accept_membership_invite", { p_token: token! })).error,
    ).toBeNull();
    const hidden = async (user: { id: string }) =>
      (
        await as<{ n: number }>(
          user,
          "select count(*)::int as n from private.hidden_all_area_org_ids(array['projects', 'revenue']) x where x = $1",
          [t.orgId],
        )
      ).rows[0]!.n === 1;
    expect(await hidden(member)).toBe(false);
    await as(ownerB, "select public.platform_admin_set_module($1, 'projects', false, $2)", [
      t.orgId,
      REASON,
    ]);
    // Neither the role (Projects only) nor the company (Projects off) leaves anything to see.
    expect(await hidden(member)).toBe(true);
    // The owner still sees Revenue.
    expect(await hidden(t)).toBe(false);
  });

  it("L-c: the suspend and lift cap never blocks a ban", async () => {
    const t = await company("lc");
    for (let i = 0; i < 3; i += 1) {
      await as(ownerB, "select public.platform_admin_suspend($1, $2)", [t.orgId, REASON]);
      await as(ownerB, "select public.platform_admin_lift_hold($1, $2)", [t.orgId, REASON]);
    }
    expect(
      await code(ownerB, "select public.platform_admin_suspend($1, $2)", [t.orgId, REASON]),
    ).toBe("MLPAW");
    await banAlone(t.orgId);
  });
});
