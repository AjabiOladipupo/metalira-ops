/**
 * Slice CR.1: role packs change nothing. private.has_role and private.role_org_ids now match a
 * member's packs instead of their kind; for every membership in the database they give the same
 * answers as the kind would (a built-in member's packs are their role), for every single role
 * and every pair of roles. A super admin or custom member (CR.2, CR.3) is checked against the
 * packs their kind gives.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  liveClaims,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const BUILT_IN: Role[] = ["admin", "hr", "finance", "ops_manager", "line_manager"];

let db: pg.Client;

/** Runs `sql` as `userId` with a trusted session, inside a rolled-back transaction. */
async function asUser<T>(userId: string, sql: string, params: unknown[]): Promise<T> {
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      // Past the two-step code, for the logins other suites left with it on (slice 2.6a).
      await liveClaims(db, {
        sub: userId,
        role: "authenticated",
        aal: "aal2",
        amr: [{ method: "otp" }, { method: "totp" }],
      }),
    ]);
    const { rows } = await db.query(sql, params);
    return rows[0]!.v as T;
  } finally {
    await db.query("rollback");
  }
}

/** The packs a membership's kind gives, written out independently of the trigger. */
const EXPECTED = `
  case
    when m.branch_limited
      then '{}'::text[] -- a limited branch manager holds no packs at all (4.3b)
    when m.role = 'super_admin'
      then array['super_admin', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager']
    when m.role = 'custom'
      then (select r.packs::text[] from public.custom_roles r
            where r.organisation_id = m.organisation_id and r.id = m.custom_role_id)
    else array[m.role::text]
  end`;

/** For one user: every answer of has_role and role_org_ids against the expected packs. */
const CHECK = `
  with mine as (
    select m.organisation_id as org, m.role::text as kind, ${EXPECTED} as expected
    from public.memberships m
    where m.user_id = $1
  ),
  roles as (select unnest(enum_range(null::public.membership_role))::text as r)
  select json_build_object(
    'single', coalesce((
      select json_agg(json_build_object('org', m.org, 'kind', m.kind, 'role', x.r))
      from mine m cross join roles x
      where private.has_role(m.org, array[x.r]) is distinct from (x.r = any (m.expected))
    ), '[]'::json),
    'pairs', coalesce((
      select json_agg(json_build_object('org', m.org, 'kind', m.kind, 'a', x.r, 'b', y.r))
      from mine m cross join roles x cross join roles y
      where x.r < y.r
        and private.has_role(m.org, array[x.r, y.r])
          is distinct from (m.expected && array[x.r, y.r])
    ), '[]'::json),
    'orgs', coalesce((
      select json_agg(x.r)
      from roles x
      where coalesce((select array_agg(o order by o) from private.role_org_ids(array[x.r]) o), '{}')
        is distinct from coalesce(
          (select array_agg(m.org order by m.org) from mine m where x.r = any (m.expected)), '{}')
    ), '[]'::json)
  ) as v`;

type Mismatches = { single: unknown[]; pairs: unknown[]; orgs: unknown[] };

beforeAll(async () => {
  db = await pgClient();
  // One company with a member of every built-in kind and a worker, so the check never runs on
  // an empty table.
  const owner = await createTenantUser("packs-owner", `Packs ${randomUUID().slice(0, 6)}`);
  const admin = adminClient();
  for (const role of [...BUILT_IN, "worker"] as Role[]) {
    const user = await createTestUser(`packs-${role}`);
    const { error } = await admin
      .from("memberships")
      .insert({ organisation_id: owner.orgId, user_id: user.id, role });
    expect(error).toBeNull();
  }
});

afterAll(async () => {
  await db?.end();
});

describe("role packs (CR.1)", () => {
  it("every membership's packs are what its kind gives", async () => {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.memberships m
       where m.packs::text[] is distinct from ${EXPECTED}`,
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("has_role and role_org_ids answer as the kind did, for every seeded membership", async () => {
    const { rows } = await db.query<{ user_id: string }>(
      `select m.user_id from public.memberships m
       group by m.user_id
       order by max(m.created_at) desc
       limit 400`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(BUILT_IN.length + 2);
    for (const { user_id } of rows) {
      const result = await asUser<Mismatches>(user_id, CHECK, [user_id]);
      expect({ user: user_id, ...result }).toEqual({
        user: user_id,
        single: [],
        pairs: [],
        orgs: [],
      });
    }
  });

  it("refuses a custom member with no custom role, and a custom role on a built-in kind", async () => {
    const owner = await createTenantUser("packs-check", `Packs ${randomUUID().slice(0, 6)}`);
    const user = await createTestUser("packs-custom");
    await expect(
      db.query(
        "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, 'custom')",
        [owner.orgId, user.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    const { rows } = await db.query<{ id: string }>(
      "insert into public.custom_roles (organisation_id, name, packs) values ($1, 'Payroll clerk', '{hr}') returning id",
      [owner.orgId],
    );
    await expect(
      db.query(
        "insert into public.memberships (organisation_id, user_id, role, custom_role_id) values ($1, $2, 'hr', $3)",
        [owner.orgId, user.id, rows[0]!.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("gives a custom member its role's packs, follows an edit, and refuses an archived role", async () => {
    const owner = await createTenantUser("packs-follow", `Packs ${randomUUID().slice(0, 6)}`);
    const user = await createTestUser("packs-follow");
    const late = await createTestUser("packs-late");
    const { rows } = await db.query<{ id: string }>(
      "insert into public.custom_roles (organisation_id, name, packs) values ($1, 'Site lead', '{line_manager}') returning id",
      [owner.orgId],
    );
    const roleId = rows[0]!.id;
    const packsOf = async (userId: string) =>
      (
        await db.query<{ packs: string }>(
          "select packs::text from public.memberships where organisation_id = $1 and user_id = $2",
          [owner.orgId, userId],
        )
      ).rows[0]!.packs;
    await db.query(
      "insert into public.memberships (organisation_id, user_id, role, custom_role_id, packs) values ($1, $2, 'custom', $3, '{owner}')",
      [owner.orgId, user.id, roleId],
    );
    // Whatever the writer sends, the trigger sets the role's packs.
    expect(await packsOf(user.id)).toBe("{line_manager}");
    await db.query("update public.custom_roles set packs = '{hr,finance}' where id = $1", [roleId]);
    expect(await packsOf(user.id)).toBe("{hr,finance}");
    await db.query("update public.custom_roles set archived_at = now() where id = $1", [roleId]);
    await expect(
      db.query(
        "insert into public.memberships (organisation_id, user_id, role, custom_role_id) values ($1, $2, 'custom', $3)",
        [owner.orgId, late.id, roleId],
      ),
    ).rejects.toMatchObject({ code: "MLCR9" });
  });

  it("keeps custom role names unique per company ignoring case, and packs within the list", async () => {
    const owner = await createTenantUser("packs-names", `Packs ${randomUUID().slice(0, 6)}`);
    await db.query(
      "insert into public.custom_roles (organisation_id, name, packs) values ($1, 'Supervisor', '{line_manager}')",
      [owner.orgId],
    );
    await expect(
      db.query(
        "insert into public.custom_roles (organisation_id, name, packs) values ($1, 'SUPERVISOR', '{hr}')",
        [owner.orgId],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    for (const packs of ["{}", "{owner}", "{super_admin}", "{worker}"]) {
      await expect(
        db.query(
          "insert into public.custom_roles (organisation_id, name, packs) values ($1, $2, $3)",
          [owner.orgId, `Bad ${packs}`, packs],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }
    await expect(
      db.query(
        "insert into public.custom_roles (organisation_id, name, packs, areas) values ($1, 'Areas', '{hr}', '{nowhere}')",
        [owner.orgId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("the approver triggers (CR.1 review)", () => {
  it("run ENABLE ALWAYS, so the secret key and replication can't skip them", async () => {
    const { rows } = await db.query<{ tgname: string; tgenabled: string }>(
      `select tgname, tgenabled from pg_trigger
       where tgrelid = 'public.memberships'::regclass
         and tgname in ('memberships_packs', 'memberships_set_approver_since',
                        'memberships_record_approver_departure', 'memberships_solo_bank_revert')
       order by tgname`,
    );
    expect(rows).toEqual([
      { tgname: "memberships_packs", tgenabled: "A" },
      { tgname: "memberships_record_approver_departure", tgenabled: "A" },
      { tgname: "memberships_set_approver_since", tgenabled: "A" },
      { tgname: "memberships_solo_bank_revert", tgenabled: "A" },
    ]);
  });

  it("follow a member moved between custom roles, with and without the finance pack", async () => {
    const owner = await createTenantUser("packs-move", `Packs ${randomUUID().slice(0, 6)}`);
    const user = await createTestUser("packs-move");
    const role = async (name: string, packs: string) =>
      (
        await db.query<{ id: string }>(
          "insert into public.custom_roles (organisation_id, name, packs) values ($1, $2, $3) returning id",
          [owner.orgId, name, packs],
        )
      ).rows[0]!.id;
    const withFinance = await role("Accounts lead", "{finance,hr}");
    const without = await role("People lead", "{hr}");
    const state = async () =>
      (
        await db.query<{ packs: string; approver: boolean; departures: number }>(
          `select m.packs::text as packs, m.approver_since is not null as approver,
             (select count(*)::int from private.company_bank_approver_departures d
              where d.organisation_id = m.organisation_id and d.user_id = m.user_id) as departures
           from public.memberships m where m.organisation_id = $1 and m.user_id = $2`,
          [owner.orgId, user.id],
        )
      ).rows[0]!;
    await db.query(
      "insert into public.memberships (organisation_id, user_id, role, custom_role_id) values ($1, $2, 'custom', $3)",
      [owner.orgId, user.id, withFinance],
    );
    expect(await state()).toEqual({ packs: "{finance,hr}", approver: true, departures: 0 });

    // Out of the finance pack by changing only custom_role_id: a departure, no approver clock.
    await db.query(
      "update public.memberships set custom_role_id = $3 where organisation_id = $1 and user_id = $2",
      [owner.orgId, user.id, without],
    );
    expect(await state()).toEqual({ packs: "{hr}", approver: false, departures: 1 });

    // Back in: the approver clock starts again.
    await db.query(
      "update public.memberships set custom_role_id = $3 where organisation_id = $1 and user_id = $2",
      [owner.orgId, user.id, withFinance],
    );
    expect(await state()).toEqual({ packs: "{finance,hr}", approver: true, departures: 1 });

    const { rows } = await db.query<{ def: string }>(
      `select pg_get_triggerdef(oid) as def from pg_trigger
       where tgrelid = 'public.memberships'::regclass
         and tgname in ('memberships_record_approver_departure', 'memberships_solo_bank_revert')`,
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.def).toContain("custom_role_id");
  });
});

describe("the secret key and super admins (CR.1 review, default pending the owner)", () => {
  it("can't add, make, change or remove a super admin", async () => {
    const admin = adminClient();
    const owner = await createTenantUser("packs-sk", `Packs ${randomUUID().slice(0, 6)}`);
    const user = await createTestUser("packs-sk");
    const added = await admin
      .from("memberships")
      .insert({ organisation_id: owner.orgId, user_id: user.id, role: "super_admin" });
    expect(added.error?.code).toBe("42501");

    expect(
      (
        await admin
          .from("memberships")
          .insert({ organisation_id: owner.orgId, user_id: user.id, role: "hr" })
      ).error,
    ).toBeNull();
    const made = await admin
      .from("memberships")
      .update({ role: "super_admin" })
      .eq("organisation_id", owner.orgId)
      .eq("user_id", user.id);
    expect(made.error?.code).toBe("42501");

    // One made by the table owner (as the definer paths are) can't be changed or removed with it.
    await db.query(
      "update public.memberships set role = 'super_admin' where organisation_id = $1 and user_id = $2",
      [owner.orgId, user.id],
    );
    const changed = await admin
      .from("memberships")
      .update({ role: "hr" })
      .eq("organisation_id", owner.orgId)
      .eq("user_id", user.id);
    expect(changed.error?.code).toBe("42501");
    const removed = await admin
      .from("memberships")
      .delete()
      .eq("organisation_id", owner.orgId)
      .eq("user_id", user.id);
    expect(removed.error?.code).toBe("42501");
    const { rows } = await db.query<{ role: string }>(
      "select role::text from public.memberships where organisation_id = $1 and user_id = $2",
      [owner.orgId, user.id],
    );
    expect(rows[0]?.role).toBe("super_admin");
  });
});
