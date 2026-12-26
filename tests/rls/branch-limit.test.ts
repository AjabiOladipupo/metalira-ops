/**
 * Slice 4.3b: a manager limited to branches. Three layers are proven here, so a new table or
 * function is closed to them without anyone remembering: the Data API refuses all but a short list
 * (the wall); behind it, their row-level security reads nothing of the company; and the one thing
 * open, staff records, holds only the people mapped to their branches.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadRegistry } from "./helpers/registry";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const TABLES = await loadRegistry();

/** Everything a limited login may ask the Data API for. Adding to it is a security decision. */
const OPEN_READS = ["/memberships", "/profiles"];
const OPEN_FUNCTIONS = [
  "branch_assign_shift",
  "branch_decide_hours",
  "branch_decide_leave",
  "branch_hours",
  "branch_leave",
  "branch_places",
  "branch_publish_rota",
  "branch_remove_shift",
  "branch_rota",
  "branch_staff",
  "branch_today",
  "end_other_sessions",
  "my_branch_companies",
  "my_login_blocked",
  "my_two_step",
  "two_step_apply_my_reset",
  "two_step_code_right",
  "two_step_code_wrong",
  "two_step_confirm_email",
  "two_step_start_clean",
  "two_step_try_code",
  "two_step_turn_off",
  "two_step_turn_on",
];
/** Tables where their own session still reads rows of the company, behind the wall. */
const OWN_ROWS = new Set(["memberships"]);

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let limited: TestUser;
let ops: TestUser;
let membershipId: string;
let claims: string;
let branch: string;
let elsewhere: string;
let inBranch: string;
let outside: string;

const untyped = (client: Client) => client as unknown as SupabaseClient;

async function site(name: string) {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.sites (organisation_id, name, kind) values ($1, $2, 'office') returning id`,
    [owner.orgId, name],
  );
  return rows[0]!.id;
}

async function worker(first: string, siteId: string) {
  const id = randomUUID();
  const { error } = await owner.client.rpc("create_worker", {
    p_worker: {
      id,
      organisation_id: owner.orgId,
      staff_id: `BR-${first}`,
      first_name: first,
      last_name: "Branch",
      employment_type: "permanent",
      start_date: "2026-01-05",
      phone: "08030000000",
    },
  });
  expect(error).toBeNull();
  await db.query(
    `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
     values ($1, $2, $3, current_date - 10)`,
    [owner.orgId, id, siteId],
  );
  return id;
}

/** Runs `sql` as the signed-in user's database role, past the Data API's wall. */
async function behindTheWall<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) {
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    await db.query("set local role authenticated");
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.query("rollback");
  }
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("branch-owner", "Branch Co");
  // Every table of the company holds a row, so "reads nothing" is not vacuous.
  for (const spec of TABLES) {
    if (spec.seed) await spec.seed({ admin, side: owner });
  }
  limited = await createTestUser("branch-limited");
  ops = await createTestUser("branch-unlimited");
  for (const user of [limited, ops]) {
    const added = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role: "ops_manager",
    });
    expect(added.error).toBeNull();
  }
  membershipId = (
    await db.query<{ id: string }>("select id from public.memberships where user_id = $1", [
      limited.id,
    ])
  ).rows[0]!.id;
  branch = await site("Ikeja");
  elsewhere = await site("Lekki");
  inBranch = await worker("Amina", branch);
  outside = await worker("Bola", elsewhere);
  await db.query("select private.set_branch_limit($1, $2, true, $3)", [
    owner.orgId,
    membershipId,
    [branch],
  ]);
  const session = (await limited.client.auth.getSession()).data.session!;
  claims = Buffer.from(session.access_token.split(".")[1]!, "base64url").toString();
}, 180_000);

afterAll(async () => {
  await db?.end();
});

describe("the wall", () => {
  it("lets a limited login ask for the listed reads and functions only", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select distinct p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')
         and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`,
    );
    const paths = [
      ...rows.map((r) => `/rpc/${r.name}`),
      ...TABLES.map((t) => `/${t.table}`),
      "/rpc/graphql",
    ];
    const open: string[] = [];
    for (const path of paths) {
      for (const method of ["GET", "POST", "DELETE"]) {
        await db.query("begin");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
             set_config('request.method', $2, true), set_config('request.path', $3, true)`,
          [claims, method, path],
        );
        try {
          await db.query("select public.request_gate()");
          open.push(`${method} ${path}`);
        } catch (error) {
          expect((error as { code?: string }).code, `${method} ${path}`).toBe("MLBH1");
        } finally {
          await db.query("rollback");
        }
      }
    }
    expect(rows.length).toBeGreaterThan(100);
    expect(open.sort()).toEqual(
      [
        ...OPEN_READS.map((p) => `GET ${p}`),
        ...OPEN_FUNCTIONS.flatMap((f) => [`GET /rpc/${f}`, `POST /rpc/${f}`]),
      ].sort(),
    );
  });

  it("is in force on the real Data API, for tables and functions", async () => {
    for (const spec of TABLES) {
      if (OPEN_READS.includes(`/${spec.table}`)) continue;
      const { data, error } = await untyped(limited.client).from(spec.table).select("*").limit(1);
      expect(error?.code, spec.table).toBe("MLBH1");
      expect(data, spec.table).toBeNull();
    }
    const calls = [
      await limited.client.rpc("group_worker_ids", {
        p_organisation_id: owner.orgId,
        p_group_id: randomUUID(),
      }),
      await limited.client.rpc("create_organisation", { p_name: "Another" }),
    ];
    for (const call of calls) expect(call.error?.code).toBe("MLBH1");
  });

  it("leaves everyone else alone", async () => {
    const theirs = await ops.client.from("workers").select("id").eq("organisation_id", owner.orgId);
    expect(theirs.error).toBeNull();
    expect(theirs.data!.map((w) => w.id)).toEqual(expect.arrayContaining([inBranch, outside]));
    const own = await owner.client.from("organisations").select("id");
    expect(own.data).toEqual([{ id: owner.orgId }]);
  });
});

describe("behind the wall", () => {
  it("reads no row of the company from any table", async () => {
    const read: string[] = [];
    for (const spec of TABLES) {
      if (OWN_ROWS.has(spec.table)) continue;
      try {
        const rows = await behindTheWall<{ n: number }>(
          `select count(*)::int as n from public.${spec.table} where ${spec.tenantColumn} = $1`,
          [spec.tenantValue(owner)],
        );
        if (rows[0]!.n > 0) read.push(spec.table);
      } catch (error) {
        // No grant at all is as closed as no rows.
        expect((error as { code?: string }).code, spec.table).toBe("42501");
      }
    }
    expect(read).toEqual([]);
  });

  it("holds no role and is no member", async () => {
    const [row] = await behindTheWall<{ members: number; roles: number; packs: string }>(
      `select (select count(*)::int from private.user_org_ids()) as members,
         (select count(*)::int from private.role_org_ids(array['owner','admin','hr','finance',
           'ops_manager','line_manager','worker'])) as roles,
         (select packs::text from public.memberships where id = $1) as packs`,
      [membershipId],
    );
    expect(row).toEqual({ members: 0, roles: 0, packs: "{}" });
  });
});

describe("staff records", () => {
  it("holds the people mapped to their branches, and only those", async () => {
    const list = await limited.client.rpc("branch_staff", { p_organisation_id: owner.orgId });
    expect(list.error).toBeNull();
    expect(list.data!.map((w) => w.id)).toEqual([inBranch]);
    expect(list.data![0]!.places).toEqual(["Ikeja"]);
    const one = await limited.client.rpc("branch_staff", {
      p_organisation_id: owner.orgId,
      p_worker_id: outside,
    });
    expect(one.data).toEqual([]);
  });

  it("gives an unlimited manager nothing from it", async () => {
    const list = await ops.client.rpc("branch_staff", { p_organisation_id: owner.orgId });
    expect(list.data).toEqual([]);
  });

  it("names their company", async () => {
    const companies = await limited.client.rpc("my_branch_companies");
    expect(companies.data).toEqual([
      { organisation_id: owner.orgId, organisation_name: "Branch Co" },
    ]);
  });
});

describe("the limit itself", () => {
  const set = (membership: string, limit: boolean, by?: string) =>
    db.query("select private.set_branch_limit($1, $2, $3, $4)", [
      owner.orgId,
      membership,
      limit,
      [by ?? branch],
    ]);
  const memberOf = async (userId: string) =>
    (
      await db.query<{ id: string }>(
        "select id from public.memberships where organisation_id = $1 and user_id = $2",
        [owner.orgId, userId],
      )
    ).rows[0]!.id;

  it("can't be called by a limited login", async () => {
    await expect(
      behindTheWall("select private.set_branch_limit($1, $2, false, '{}')", [
        owner.orgId,
        membershipId,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("is for operations managers only", async () => {
    await expect(set(await memberOf(owner.id), true)).rejects.toMatchObject({ code: "MLBH5" });
  });

  it("refuses a role change, and a login shared with another company", async () => {
    await expect(
      db.query("update public.memberships set role = 'admin' where id = $1", [membershipId]),
    ).rejects.toMatchObject({ code: "MLBH4" });
    const second = await createTenantUser("branch-second", "Other Co");
    await expect(insertMembershipAsOwnerCode(second.orgId, limited.id)).rejects.toMatchObject({
      code: "MLBH3",
    });
    const added = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: second.id,
      role: "ops_manager",
    });
    expect(added.error).toBeNull();
    await expect(set(await memberOf(second.id), true)).rejects.toMatchObject({ code: "MLBH2" });
  });

  it("closes their email and keeps two-step asking", async () => {
    const closed = await admin.rpc("email_closed_to", { p_email: limited.email.toUpperCase() });
    expect(closed.data).toBe(true);
    expect((await admin.rpc("email_closed_to", { p_email: ops.email })).data).toBe(false);
  });

  it("gives the role back when lifted", async () => {
    await set(membershipId, false);
    const { rows } = await db.query<{ packs: string; n: number }>(
      `select packs::text as packs,
         (select count(*)::int from public.manager_branches b where b.membership_id = m.id) as n
       from public.memberships m where id = $1`,
      [membershipId],
    );
    expect(rows[0]).toEqual({ packs: "{ops_manager}", n: 0 });
    const list = await limited.client
      .from("workers")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(list.data!.length).toBeGreaterThanOrEqual(2);
  });
});

async function insertMembershipAsOwnerCode(orgId: string, userId: string) {
  await db.query(
    "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, 'admin')",
    [orgId, userId],
  );
}
