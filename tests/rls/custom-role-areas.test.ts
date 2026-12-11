/**
 * Slice CR.4 (docs/ROLES.md): a custom role's areas against the real database.
 *
 * - A role's areas are written by create_custom_role and update_custom_role (owners and super
 *   admins): every area when none are given, at least one, only known ones, in a fixed order,
 *   audited. Roles made before CR.4 show every area.
 * - Owner decision (3 Dec 2026): a Finance pack with the payroll area hidden can't approve
 *   payroll, but still counts for closing the solo bank path. Hiding payroll also stops
 *   preparing it, reading its rows and writing them by any path (MLAR1), and a role edit that
 *   would leave a run in review with no approver but its preparers is refused (MLCU5).
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/types/db";

import { approveRun, seedSubmittedRun } from "./helpers/payout";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  liveClaims,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const ALL = [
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
const allBut = (...hidden: string[]) => ALL.filter((a) => !hidden.includes(a));

let admin: Client;
let db: pg.Client;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

function create(by: TestUser, orgId: string, name: string, packs: Role[], areas?: string[]) {
  return by.client.rpc("create_custom_role", {
    p_organisation_id: orgId,
    p_name: name,
    p_packs: packs,
    ...(areas ? { p_areas: areas } : {}),
  });
}

function update(
  by: TestUser,
  orgId: string,
  id: string,
  name: string,
  packs: Role[],
  areas?: string[],
) {
  return by.client.rpc("update_custom_role", {
    p_organisation_id: orgId,
    p_custom_role_id: id,
    p_name: name,
    p_packs: packs,
    ...(areas ? { p_areas: areas } : {}),
  });
}

async function made(
  by: TestUser,
  orgId: string,
  name: string,
  packs: Role[],
  areas?: string[],
): Promise<string> {
  const { data, error } = await create(by, orgId, name, packs, areas);
  expect(error).toBeNull();
  return data!;
}

async function joinAs(
  by: TestUser,
  user: TestUser,
  orgId: string,
  role: Role,
  customRoleId?: string,
): Promise<void> {
  const { data: token, error } = await by.client.rpc("create_membership_invite", {
    p_organisation_id: orgId,
    p_email: user.email,
    p_role: role,
    ...(customRoleId ? { p_custom_role_id: customRoleId } : {}),
  });
  expect(error).toBeNull();
  const accepted = await user.client.rpc("accept_membership_invite", { p_token: token! });
  expect(accepted.error).toBeNull();
}

async function areasOf(id: string): Promise<string[]> {
  const { rows } = await db.query<{ areas: string[] }>(
    "select areas from public.custom_roles where id = $1",
    [id],
  );
  return rows[0]!.areas;
}

/** The server's input check naming `user`, then their approval attempt. */
async function tryApprove(orgId: string, runId: string, user: TestUser) {
  const clock = await admin.rpc("payroll_clock");
  await admin.rpc("record_payroll_approval_check", {
    p_organisation_id: orgId,
    p_run_id: runId,
    p_actor: user.id,
    p_inputs_sha256: "0".repeat(64),
    p_read_started_at: clock.data!,
  });
  return user.client.rpc("approve_payroll_run", { p_organisation_id: orgId, p_run_id: runId });
}

describe("writing a role's areas", () => {
  let o: TenantUser;
  let superAdmin: TestUser;

  beforeAll(async () => {
    o = await createTenantUser("cr4-write", "Custom Areas Write Ltd");
    superAdmin = await createTestUser("cr4-write-sa");
    await joinAs(o, superAdmin, o.orgId, "super_admin");
  });

  it("shows every area when none are given, and keeps them on an edit that names none", async () => {
    const id = await made(o, o.orgId, "Desk all", ["ops_manager"]);
    expect(await areasOf(id)).toEqual(ALL);
    expect((await update(o, o.orgId, id, "Desk all again", ["ops_manager"])).error).toBeNull();
    expect(await areasOf(id)).toEqual(ALL);
  });

  it("writes the areas given in a fixed order without repeats, and audits a change", async () => {
    const id = await made(
      o,
      o.orgId,
      "Desk some",
      ["ops_manager"],
      ["settings", "roster", "roster"],
    );
    expect(await areasOf(id)).toEqual(["roster", "settings"]);
    expect(
      (await update(o, o.orgId, id, "Desk some", ["ops_manager"], ["clients", "roster"])).error,
    ).toBeNull();
    expect(await areasOf(id)).toEqual(["roster", "clients"]);
    const { rows } = await db.query(
      `select before->'areas' as before, after->'areas' as after, actor_id
       from public.audit_log
       where entity_id = $1 and action = 'custom_roles.update'
       order by at desc limit 1`,
      [id],
    );
    expect(rows[0]).toMatchObject({
      before: ["roster", "settings"],
      after: ["roster", "clients"],
      actor_id: o.id,
    });
  });

  it("refuses no areas and unknown ones", async () => {
    expect((await create(o, o.orgId, "Desk none", ["ops_manager"], [])).error?.code).toBe("MLCU8");
    expect(
      (await create(o, o.orgId, "Desk odd", ["ops_manager"], ["roster", "lira"])).error?.code,
    ).toBe("MLCU8");
    const id = await made(o, o.orgId, "Desk keep", ["ops_manager"]);
    expect((await update(o, o.orgId, id, "Desk keep", ["ops_manager"], [])).error?.code).toBe(
      "MLCU8",
    );
    expect(await areasOf(id)).toEqual(ALL);
  });

  it("lets a super admin show and hide areas, even on a role holding Finance", async () => {
    const id = await made(o, o.orgId, "Pay team", ["finance"]);
    expect(
      (await update(superAdmin, o.orgId, id, "Pay team", ["finance"], allBut("revenue"))).error,
    ).toBeNull();
    expect(await areasOf(id)).toEqual(allBut("revenue"));
    expect((await update(superAdmin, o.orgId, id, "Pay team", ["finance"], ALL)).error).toBeNull();
  });

  it("has no direct write path to areas, not even the secret key", async () => {
    const id = await made(o, o.orgId, "Desk direct", ["ops_manager"]);
    const { error } = await admin
      .from("custom_roles")
      .update({ areas: ["roster"] })
      .eq("id", id);
    expect(error).not.toBeNull();
    expect(await areasOf(id)).toEqual(ALL);
  });
});

describe("a Finance pack with the payroll area hidden (owner decision, 3 Dec 2026)", () => {
  let o: TenantUser;
  let fin: TestUser;
  let roleId: string;

  beforeAll(async () => {
    o = await createTenantUser("cr4-pay", "Custom Areas Pay Ltd");
    roleId = await made(o, o.orgId, "Books", ["finance"], allBut("payroll"));
    fin = await createTestUser("cr4-pay-fin");
    await joinAs(o, fin, o.orgId, "custom", roleId);
  });

  it("can't approve payroll, read its runs or payslips, or write them by any path", async () => {
    // A second approver who sees payroll, so the run has one (and the edits below pass MLCU5).
    const other = await createTestUser("cr4-pay-other");
    await joinAs(o, other, o.orgId, "finance");
    const run = await seedSubmittedRun(admin, o);

    expect((await tryApprove(o.orgId, run.runId, fin)).error?.code).toBe("MLAR1");
    const runs = await fin.client.from("payroll_runs").select("id").eq("organisation_id", o.orgId);
    expect(runs.error).toBeNull();
    expect(runs.data).toEqual([]);
    const slips = await fin.client.from("payslips").select("id").eq("organisation_id", o.orgId);
    expect(slips.data).toEqual([]);
    // The built-in Finance member reads them (the policy narrows custom roles only).
    const seen = await other.client
      .from("payroll_runs")
      .select("id")
      .eq("organisation_id", o.orgId);
    expect(seen.data).toEqual([{ id: run.runId }]);

    // The write guard fires whatever the path: here a write as the table owner while the request
    // names the member (a definer function that checks packs only would run the same way).
    await db.query("begin");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, { sub: fin.id, role: "authenticated" }),
      ]);
      await expect(
        db.query("update public.payroll_runs set status = status where id = $1", [run.runId]),
      ).rejects.toMatchObject({ code: "MLAR1" });
    } finally {
      await db.query("rollback");
    }
    // The same write naming the built-in Finance member passes the guard.
    await db.query("begin");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, { sub: other.id, role: "authenticated" }),
      ]);
      await db.query("update public.payroll_runs set status = status where id = $1", [run.runId]);
    } finally {
      await db.query("rollback");
    }

    // Shown again, they approve.
    expect((await update(o, o.orgId, roleId, "Books", ["finance"], ALL)).error).toBeNull();
    await approveRun(admin, o.orgId, run.runId, fin);
    // Hidden again for the tests below.
    expect(
      (await update(o, o.orgId, roleId, "Books", ["finance"], allBut("payroll"))).error,
    ).toBeNull();
  });

  it("still counts for closing the solo bank path", async () => {
    const { rows } = await db.query<{ v: number }>(
      "select private.company_bank_approver_count($1) as v",
      [o.orgId],
    );
    // The owner, the custom Finance member with payroll hidden, and the built-in Finance member.
    expect(Number(rows[0]!.v)).toBe(3);
  });

  it("can't prepare payroll when an HR pack hides it", async () => {
    const hrRole = await made(o, o.orgId, "People desk", ["hr"], allBut("payroll"));
    const hr = await createTestUser("cr4-pay-hr");
    await joinAs(o, hr, o.orgId, "custom", hrRole);
    const created = await hr.client.rpc("create_payroll_run", {
      p_organisation_id: o.orgId,
      p_period_start: "2026-08-20",
    });
    expect(created.error?.code).toBe("MLAR1");
  });
});

describe("hiding payroll keeps a run in review its approver (MLCU5)", () => {
  it("refuses hiding payroll from the run's only approver, and allows it once another approves", async () => {
    const o = await createTenantUser("cr4-guard", "Custom Areas Guard Ltd");
    const id = await made(o, o.orgId, "Pay approver", ["finance"]);
    const fin = await createTestUser("cr4-guard-fin");
    await joinAs(o, fin, o.orgId, "custom", id);
    // The owner prepared and submitted it: the custom Finance member is its only approver.
    const run = await seedSubmittedRun(admin, o);
    const refused = await update(o, o.orgId, id, "Pay approver", ["finance"], allBut("payroll"));
    expect(refused.error?.code).toBe("MLCU5");
    expect(await areasOf(id)).toEqual(ALL);
    // Hiding another area is fine.
    expect(
      (await update(o, o.orgId, id, "Pay approver", ["finance"], allBut("revenue"))).error,
    ).toBeNull();
    await approveRun(admin, o.orgId, run.runId, fin);
  });
});

describe("roles made before CR.4", () => {
  it("show every area (backfilled) and the column defaults to every area", async () => {
    const { rows } = await db.query<{ n: string }>(
      "select count(*) as n from public.custom_roles where cardinality(areas) = 0",
    );
    expect(Number(rows[0]!.n)).toBe(0);
    const { rows: def } = await db.query<{ d: string }>(
      `select pg_get_expr(adbin, adrelid) as d from pg_attrdef
       where adrelid = 'public.custom_roles'::regclass
         and adnum = (select attnum from pg_attribute
                      where attrelid = 'public.custom_roles'::regclass and attname = 'areas')`,
    );
    expect(def[0]!.d).toContain("app_areas()");
  });
});
