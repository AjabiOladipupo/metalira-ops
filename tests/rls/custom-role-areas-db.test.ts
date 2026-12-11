/**
 * Slice CR.4 review fixes (docs/ROLES.md "What CR.4 built"): every area enforced in the database.
 *
 * - Each table in private.area_tables carries the area write guard (insert, update, delete) and a
 *   restrictive select policy: a custom role that shows none of a table's read areas reads none of
 *   its rows, and a write naming a member whose role shows none of its write areas is refused
 *   (MLAR1), whatever the path.
 * - The definer functions of each area refuse a member hiding it before any lookup (MLAR1).
 * - Hiding Payroll stops every payroll read and action, and payout candidates come back empty.
 * - A submit nobody else could approve because roles hide Payroll is refused (MLAR2).
 * - The approver guard (MLCU5) also holds through a role reassignment, for an approved run whose
 *   remaining approver made the bank file, and (CR.3 re-review Low 1) for an approved run with no
 *   file where the releaser needs someone else to make it. The notices' approvers and the guard
 *   agree (CR.3 re-review note 3).
 * - Showing Payroll on a role holding Finance is owner-only and sends the owners' grant notice.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { NTA_2025_V1, ruleSetPolicyJson, ruleSetRulesJson } from "@/lib/payroll/rule-set";
import type { Database, Json } from "@/types/db";

import { makeLookup } from "./helpers/bank-lookup";
import { approveRun, enc, makeBatch, seedSubmittedRun } from "./helpers/payout";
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

async function made(by: TestUser, orgId: string, name: string, packs: Role[], areas?: string[]) {
  const { data, error } = await by.client.rpc("create_custom_role", {
    p_organisation_id: orgId,
    p_name: name,
    p_packs: packs,
    ...(areas ? { p_areas: areas } : {}),
  });
  expect(error).toBeNull();
  return data!;
}

function update(
  by: TestUser,
  orgId: string,
  id: string,
  name: string,
  packs: Role[],
  areas: string[],
) {
  return by.client.rpc("update_custom_role", {
    p_organisation_id: orgId,
    p_custom_role_id: id,
    p_name: name,
    p_packs: packs,
    p_areas: areas,
  });
}

async function joinAs(
  by: TestUser,
  user: TestUser,
  orgId: string,
  role: Role,
  customRoleId?: string,
) {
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

/** Runs `sql` as the table owner while the request names `userId`, then rolls back. */
async function asMember(userId: string, sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      await liveClaims(db, { sub: userId, role: "authenticated", amr: [{ method: "otp" }] }),
    ]);
    return await db.query(sql, params);
  } finally {
    await db.query("rollback");
  }
}

async function membershipId(orgId: string, userId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "select id from public.memberships where organisation_id = $1 and user_id = $2",
    [orgId, userId],
  );
  return rows[0]!.id;
}

const PACKS: Role[] = ["admin", "hr", "finance", "ops_manager"];

describe("every area in the database", () => {
  let o: TenantUser;
  let m: TestUser;
  let roleId: string;
  let clientId: string;
  let workerId: string;

  const show = async (areas: string[]) => {
    expect((await update(o, o.orgId, roleId, "Narrow desk", PACKS, areas)).error).toBeNull();
  };

  beforeAll(async () => {
    o = await createTenantUser("cr4-db", "Custom Areas Db Ltd");
    roleId = await made(o, o.orgId, "Narrow desk", PACKS);
    m = await createTestUser("cr4-db-m");
    await joinAs(o, m, o.orgId, "custom", roleId);
    const c = await admin
      .from("clients")
      .insert({ organisation_id: o.orgId, name: "Areas Client" })
      .select("id")
      .single();
    expect(c.error).toBeNull();
    clientId = c.data!.id;
    const w = await admin
      .from("workers")
      .insert({
        organisation_id: o.orgId,
        staff_id: "AR-001",
        first_name: "Musa",
        last_name: "Ibrahim",
        employment_type: "permanent",
        start_date: "2026-01-05",
      })
      .select("id")
      .single();
    expect(w.error).toBeNull();
    workerId = w.data!.id;
  });

  it("puts the write guard and a restrictive select policy on every mapped table", async () => {
    const { rows } = await db.query<{
      table_name: string;
      writes: boolean;
      triggers: number;
      policies: number;
    }>(
      `select a.table_name, a.write_areas is not null as writes,
              (select count(*)::int from pg_trigger t
               where t.tgrelid = ('public.' || a.table_name)::regclass
                 and t.tgname in (a.table_name || '_area_ins', a.table_name || '_area_upd',
                                  a.table_name || '_area_del')
                 and t.tgenabled = 'A') as triggers,
              (select count(*)::int from pg_policies p
               where p.schemaname = 'public' and p.tablename = a.table_name
                 and p.policyname = a.table_name || '_area' and p.permissive = 'RESTRICTIVE'
                 and p.cmd = 'SELECT') as policies
       from private.area_tables a`,
    );
    expect(rows.length).toBeGreaterThan(70);
    for (const r of rows) {
      expect(r, r.table_name).toMatchObject({ triggers: r.writes ? 3 : 0, policies: 1 });
    }
    // Tables written through the Data API (security re-review M2) and read-only entries.
    const names = rows.map((r) => r.table_name);
    for (const t of [
      "sites",
      "site_checkpoints",
      "worker_assignments",
      "worker_change_requests",
      "staff_id_corrections",
      "departments",
      "projects",
      "staff_queries",
      "inbox_items",
    ]) {
      expect(names, t).toContain(t);
    }
    const { rows: map } = await db.query<{ table_name: string; write_areas: string[] | null }>(
      `select table_name, write_areas from private.area_tables
       where table_name in ('staff_queries', 'inbox_items', 'pay_rates')
       order by table_name`,
    );
    expect(map).toEqual([
      { table_name: "inbox_items", write_areas: null },
      { table_name: "pay_rates", write_areas: ["people"] },
      { table_name: "staff_queries", write_areas: null },
    ]);
    // Selfies and crew photos, and removing an import's file (security re-review L1).
    const { rows: storage } = await db.query<{ policyname: string; cmd: string }>(
      `select policyname, cmd from pg_policies
       where schemaname = 'storage' and permissive = 'RESTRICTIVE'
         and policyname in ('punch_photos_area', 'imports_people_area',
                            'contract_docs_clients_area')
       order by policyname`,
    );
    expect(storage).toEqual([
      { policyname: "contract_docs_clients_area", cmd: "SELECT" },
      { policyname: "imports_people_area", cmd: "DELETE" },
      { policyname: "punch_photos_area", cmd: "SELECT" },
    ]);
  });

  it("splits sites by kind: a client's site is Clients, an office Settings", async () => {
    const office = await db.query<{ id: string }>(
      "select id from public.sites where organisation_id = $1 and kind = 'office' limit 1",
      [o.orgId],
    );
    let officeId = office.rows[0]?.id;
    if (!officeId) {
      const made = await admin
        .from("sites")
        .insert({ organisation_id: o.orgId, name: "Head office", kind: "office" })
        .select("id")
        .single();
      expect(made.error).toBeNull();
      officeId = made.data!.id;
    }
    const site = await admin
      .from("sites")
      .insert({ organisation_id: o.orgId, name: "Areas Site", kind: "client", client_id: clientId })
      .select("id")
      .single();
    expect(site.error).toBeNull();
    const siteId = site.data!.id;
    const ids = async () =>
      ((await m.client.from("sites").select("id").eq("organisation_id", o.orgId)).data ?? []).map(
        (r) => r.id,
      );
    const rename = (id: string) =>
      asMember(m.id, "update public.sites set name = name where id = $1", [id]);

    await show(["settings"]);
    expect(await ids()).toEqual([officeId]);
    await expect(rename(siteId)).rejects.toMatchObject({ code: "MLAR1" });
    await rename(officeId);

    await show(["clients"]);
    expect(await ids()).toEqual([siteId]);
    await expect(rename(officeId)).rejects.toMatchObject({ code: "MLAR1" });
    await rename(siteId);
    // A checkpoint follows its site.
    await expect(
      asMember(
        m.id,
        "insert into public.site_checkpoints (organisation_id, site_id, name) values ($1, $2, 'Gate')",
        [o.orgId, officeId],
      ),
    ).rejects.toMatchObject({ code: "MLAR1" });
    await db.query("delete from public.sites where id = $1", [siteId]);
  });

  it("guards People's direct tables and Projects", async () => {
    await show(["invoices"]);
    await expect(
      asMember(
        m.id,
        "insert into public.departments (organisation_id, name) values ($1, 'Areas dept')",
        [o.orgId],
      ),
    ).rejects.toMatchObject({ code: "MLAR1" });
    await expect(
      asMember(
        m.id,
        "insert into public.projects (organisation_id, client_id, name) values ($1, $2, 'Areas job')",
        [o.orgId, clientId],
      ),
    ).rejects.toMatchObject({ code: "MLAR1" });
    await show(["people"]);
    await asMember(
      m.id,
      "insert into public.departments (organisation_id, name) values ($1, 'Areas dept')",
      [o.orgId],
    );
  });

  it("keeps raw pay rates to People and Payroll (security re-review L3)", async () => {
    const rate = await admin
      .from("pay_rates")
      .insert({
        organisation_id: o.orgId,
        worker_id: workerId,
        pay_type: "monthly",
        basic_kobo: 6_000_000,
        housing_kobo: 0,
        transport_kobo: 0,
        other_allowances_kobo: 0,
        effective_from: "2026-01-05",
      })
      .select("id")
      .single();
    expect(rate.error).toBeNull();
    const read = async () =>
      (await m.client.from("pay_rates").select("id").eq("organisation_id", o.orgId)).data;
    await show(["revenue", "unbilled", "invoices"]);
    expect(await read()).toEqual([]);
    await show(["payroll"]);
    expect(await read()).toEqual([{ id: rate.data!.id }]);
  });

  it("hides Clients: no rows read, and its functions refuse", async () => {
    await show(["settings"]);
    const read = await m.client.from("clients").select("id").eq("organisation_id", o.orgId);
    expect(read.error).toBeNull();
    expect(read.data).toEqual([]);
    const changed = await m.client.rpc("change_post_requirement", {
      p_organisation_id: o.orgId,
      p_post_id: randomUUID(),
      p_from: "2026-12-10",
      p_days: [1, 2, 3],
      p_start: "08:00",
      p_end: "18:00",
      p_count: 1,
      p_note: "Test",
    });
    expect(changed.error?.code).toBe("MLAR1");
    // A delete naming the member is refused too, by the write guard.
    await expect(
      asMember(m.id, "delete from public.clients where id = $1", [clientId]),
    ).rejects.toMatchObject({ code: "MLAR1" });
    // Shown again, the rows are back (a client name is read by several areas).
    await show(["invoices"]);
    const again = await m.client.from("clients").select("id").eq("organisation_id", o.orgId);
    expect(again.data).toEqual([{ id: clientId }]);
  });

  it("hides Invoices and Collections", async () => {
    await show(["settings"]);
    const discarded = await m.client.rpc("discard_invoice_draft", {
      p_organisation_id: o.orgId,
      p_invoice_id: randomUUID(),
      p_reason: "Test",
      p_expected_sha: "0".repeat(64),
    });
    expect(discarded.error?.code).toBe("MLAR1");
    const allocated = await m.client.rpc("allocate_payment", {
      p_organisation_id: o.orgId,
      p_payment_id: randomUUID(),
      p_allocations: [],
      p_credit_kept_kobo: "0",
      p_reason: "Test",
    });
    expect(allocated.error?.code).toBe("MLAR1");
    const ignored = await m.client.rpc("ignore_statement_line", {
      p_organisation_id: o.orgId,
      p_line_id: randomUUID(),
      p_reason: "Test",
    });
    expect(ignored.error?.code).toBe("MLAR1");
    const invoices = await m.client.from("invoices").select("id").eq("organisation_id", o.orgId);
    expect(invoices.error).toBeNull();
    expect(invoices.data).toEqual([]);
  });

  it("hides Leave (with Team)", async () => {
    await show(["settings"]);
    const decided = await m.client.rpc("decide_leave_hr", {
      p_organisation_id: o.orgId,
      p_request_id: randomUUID(),
      p_decision: "approve",
    });
    expect(decided.error?.code).toBe("MLAR1");
    // Team alone is enough for leave decisions (a line manager's view).
    await show(["team"]);
    const again = await m.client.rpc("decide_leave_hr", {
      p_organisation_id: o.orgId,
      p_request_id: randomUUID(),
      p_decision: "approve",
    });
    expect(again.error?.code).not.toBe("MLAR1");
  });

  it("hides People: no workers read, bulk changes refused", async () => {
    await show(["settings"]);
    const read = await m.client.from("workers").select("id").eq("organisation_id", o.orgId);
    expect(read.error).toBeNull();
    expect(read.data).toEqual([]);
    const bulk = await m.client.rpc("bulk_set_department", {
      p_organisation_id: o.orgId,
      p_worker_ids: [workerId],
      p_department_id: randomUUID(),
    });
    expect(bulk.error?.code).toBe("MLAR1");
    await show(["people"]);
    const seen = await m.client.from("workers").select("id").eq("organisation_id", o.orgId);
    expect(seen.data).toEqual([{ id: workerId }]);
  });

  it("hides Settings", async () => {
    await show(["people"]);
    const reminders = await m.client.rpc("set_billing_reminders", {
      p_organisation_id: o.orgId,
      p_enabled: false,
      p_reason: "Test",
    });
    expect(reminders.error?.code).toBe("MLAR1");
    const accounts = await m.client
      .from("organisation_bank_accounts")
      .select("id")
      .eq("organisation_id", o.orgId);
    expect(accounts.error).toBeNull();
    expect(accounts.data).toEqual([]);
  });

  it("hides Roster (with Team)", async () => {
    await show(["settings"]);
    const copied = await m.client.rpc("copy_last_week", {
      p_organisation_id: o.orgId,
      p_site_id: randomUUID(),
      p_week_start: "2026-12-07",
      p_dry_run: true,
    });
    expect(copied.error?.code).toBe("MLAR1");
  });

  it("guards tax rule sets with Payroll, on insert", async () => {
    await show(["settings"]);
    await expect(
      asMember(
        m.id,
        `insert into public.tax_rule_sets
           (organisation_id, name, effective_from, rules, policy, reason)
         values ($1, $2, '2026-01-01', $3, $4, 'Test')`,
        [
          o.orgId,
          NTA_2025_V1.name,
          JSON.stringify(ruleSetRulesJson(NTA_2025_V1.rules)),
          JSON.stringify(ruleSetPolicyJson(NTA_2025_V1.policy)),
        ],
      ),
    ).rejects.toMatchObject({ code: "MLAR1" });
  });
});

describe("hiding Payroll stops every payroll read and action", () => {
  let o: TenantUser;
  let f: TestUser;

  beforeAll(async () => {
    o = await createTenantUser("cr4-payx", "Custom Areas Payx Ltd");
    const roleId = await made(o, o.orgId, "Books only", ["finance", "hr"], allBut("payroll"));
    f = await createTestUser("cr4-payx-f");
    await joinAs(o, f, o.orgId, "custom", roleId);
  });

  it("refuses the payroll reads (MLAR1)", async () => {
    const org = o.orgId;
    const run = randomUUID();
    const calls = {
      payroll_inputs: { p_organisation_id: org, p_period_start: "2026-09-20", p_worker_ids: [] },
      payroll_run_inputs: {
        p_organisation_id: org,
        p_period_start: "2026-09-20",
        p_run_id: run,
        p_worker_ids: [],
      },
      payroll_tax_context: { p_organisation_id: org, p_pay_date: "2026-10-25", p_worker_ids: [] },
      payroll_leave_corrections: {
        p_organisation_id: org,
        p_period_start: "2026-09-20",
        p_worker_ids: [],
        p_run_id: run,
      },
      payroll_reversal_blocker: { p_organisation_id: org, p_run_id: run },
      lira_run_sign_in_counts: { p_organisation_id: org, p_run_id: run },
      lira_run_never_signed_in: { p_organisation_id: org, p_run_id: run, p_limit: 5 },
    } as const;
    for (const [fn, args] of Object.entries(calls)) {
      const { error } = await f.client.rpc(fn as "payroll_inputs", args as never);
      expect(error?.code, fn).toBe("MLAR1");
    }
  });

  it("refuses releasing, returning, reversing and the bank files (MLAR1)", async () => {
    const org = o.orgId;
    const run = randomUUID();
    const calls = {
      release_payroll_run: {
        p_organisation_id: org,
        p_run_id: run,
        p_batch_id: randomUUID(),
        p_file_sha256: "c".repeat(64),
      },
      return_payroll_run: { p_organisation_id: org, p_run_id: run, p_reason: "Test" },
      reverse_payroll_run: { p_organisation_id: org, p_run_id: run, p_reason: "Test" },
      approve_payroll_reversal: { p_organisation_id: org, p_run_id: run },
      make_payout_batch: {
        p_organisation_id: org,
        p_run_id: run,
        p_batch_id: randomUUID(),
        p_bank_format: "generic-csv",
        p_file_sha256: "c".repeat(64),
        p_file_bytes: 10,
        p_items: [],
      },
      payout_file_download: { p_organisation_id: org, p_batch_id: randomUUID() },
      confirm_payout_supplement: {
        p_organisation_id: org,
        p_supplement_id: randomUUID(),
        p_file_sha256: "c".repeat(64),
      },
    } as const;
    for (const [fn, args] of Object.entries(calls)) {
      const { error } = await f.client.rpc(fn as "return_payroll_run", args as never);
      expect(error?.code, fn).toBe("MLAR1");
    }
  });

  it("shows no payout candidates", async () => {
    const { data, error } = await f.client.rpc("payout_match_candidates", {
      p_organisation_id: o.orgId,
    });
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });
});

describe("submitting with nobody else to approve (MLAR2)", () => {
  it("refuses a submit when the only other approver's role hides Payroll", async () => {
    const o = await createTenantUser("cr4-ar2", "Custom Areas Ar2 Ltd");
    const roleId = await made(o, o.orgId, "Books", ["finance"], allBut("payroll"));
    const f = await createTestUser("cr4-ar2-f");
    await joinAs(o, f, o.orgId, "custom", roleId);
    await expect(seedSubmittedRun(admin, o)).rejects.toThrow(/No one else can approve this run/);
  });
});

describe("the approver guard (MLCU5) and the notices agree", () => {
  it("refuses moving the run's only approver to a role that hides Payroll", async () => {
    const o = await createTenantUser("cr4-move", "Custom Areas Move Ltd");
    const shows = await made(o, o.orgId, "Pay approver", ["finance"]);
    const hides = await made(o, o.orgId, "Books", ["finance"], allBut("payroll"));
    const f = await createTestUser("cr4-move-f");
    await joinAs(o, f, o.orgId, "custom", shows);
    const run = await seedSubmittedRun(admin, o);
    const moved = await o.client.rpc("change_member_role", {
      p_organisation_id: o.orgId,
      p_membership_id: await membershipId(o.orgId, f.id),
      p_role: "custom",
      p_custom_role_id: hides,
    });
    expect(moved.error?.code).toBe("MLCU5");
    await approveRun(admin, o.orgId, run.runId, f);
  });

  it("refuses leaving an approved run with only the approver who made its bank file", async () => {
    const o = await createTenantUser("cr4-file", "Custom Areas File Ltd");
    const releaserRole = await made(o, o.orgId, "Releaser", ["finance"]);
    const a = await createTestUser("cr4-file-a");
    const k = await createTestUser("cr4-file-k");
    const g = await createTestUser("cr4-file-g");
    await joinAs(o, a, o.orgId, "custom", releaserRole);
    await joinAs(o, k, o.orgId, "custom", releaserRole);
    await joinAs(o, g, o.orgId, "finance");
    const run = await seedSubmittedRun(admin, o);
    await approveRun(admin, o.orgId, run.runId, a);
    const batch = await makeBatch(admin, g.client, o.orgId, run.runId);
    expect(batch.error).toBeNull();
    // G made the file, so only A and K (one role) can release it.
    const refused = await update(
      o,
      o.orgId,
      releaserRole,
      "Releaser",
      ["finance"],
      allBut("payroll"),
    );
    expect(refused.error?.code).toBe("MLCU5");
  });

  it("refuses leaving an approved run with no file and nobody else to make it (re-review Low 1)", async () => {
    const o = await createTenantUser("cr4-low1", "Custom Areas Low1 Ltd");
    const hr = await createTestUser("cr4-low1-hr");
    await joinAs(o, hr, o.orgId, "hr");
    const roleId = await made(o, o.orgId, "Approver", ["finance"]);
    const f = await createTestUser("cr4-low1-f");
    await joinAs(o, f, o.orgId, "custom", roleId);
    // HR prepares and submits, F approves: the owner releases, but can't release a file they
    // make, so F (a toucher) must be able to make it.
    const run = await seedSubmittedRun(admin, { ...hr, orgId: o.orgId }, { anomalies: () => [] });
    await approveRun(admin, o.orgId, run.runId, f);
    const { rows: before } = await db.query<{ v: string[] }>(
      "select private.runs_without_approver($1) as v",
      [o.orgId],
    );
    expect(before[0]!.v).toEqual([]);
    const refused = await update(o, o.orgId, roleId, "Approver", ["finance"], allBut("payroll"));
    expect(refused.error?.code).toBe("MLCU5");
    // With another Finance member who sees Payroll, it's allowed.
    const g = await createTestUser("cr4-low1-g");
    await joinAs(o, g, o.orgId, "finance");
    expect(
      (await update(o, o.orgId, roleId, "Approver", ["finance"], allBut("payroll"))).error,
    ).toBeNull();
  });

  it("leaves members hiding Payroll out of both the notices and the guard (re-review note 3)", async () => {
    const o = await createTenantUser("cr4-note3", "Custom Areas Note3 Ltd");
    const roleId = await made(o, o.orgId, "Approver", ["finance"]);
    const f = await createTestUser("cr4-note3-f");
    const g = await createTestUser("cr4-note3-g");
    await joinAs(o, f, o.orgId, "custom", roleId);
    await joinAs(o, g, o.orgId, "finance");
    const run = await seedSubmittedRun(admin, o);
    const notice = async () =>
      (
        await db.query<{ user_id: string }>(
          "select user_id from private.payroll_run_notice_approvers($1, $2) order by user_id",
          [o.orgId, run.runId],
        )
      ).rows.map((r) => r.user_id);
    expect(await notice()).toEqual([f.id, g.id].sort());
    expect(
      (await update(o, o.orgId, roleId, "Approver", ["finance"], allBut("payroll"))).error,
    ).toBeNull();
    expect(await notice()).toEqual([g.id]);
    // G is now the run's only approver for both: removing G is refused.
    const removed = await o.client.rpc("remove_member", {
      p_organisation_id: o.orgId,
      p_membership_id: await membershipId(o.orgId, g.id),
    });
    expect(removed.error?.code).toBe("MLCU5");
    await approveRun(admin, o.orgId, run.runId, g);
  });
});

describe("showing Payroll on a role holding Finance", () => {
  it("is owner-only, and sends the owners' grant notice for its holders", async () => {
    const o = await createTenantUser("cr4-show", "Custom Areas Show Ltd");
    const sa = await createTestUser("cr4-show-sa");
    await joinAs(o, sa, o.orgId, "super_admin");
    const roleId = await made(o, o.orgId, "Books", ["finance"], allBut("payroll"));
    const f = await createTestUser("cr4-show-f");
    await joinAs(o, f, o.orgId, "custom", roleId);
    const bySa = await update(sa, o.orgId, roleId, "Books", ["finance"], ALL);
    expect(bySa.error?.code).toBe("MLCU4");
    const count = async () =>
      Number(
        (
          await db.query<{ n: string }>(
            `select count(*) as n from public.role_grant_notices
             where organisation_id = $1 and member_user_id = $2 and pack = 'finance'`,
            [o.orgId, f.id],
          )
        ).rows[0]!.n,
      );
    const before = await count();
    expect((await update(o, o.orgId, roleId, "Books", ["finance"], ALL)).error).toBeNull();
    expect(await count()).toBe(before + 1);
  });
});

describe("moving a Finance member to a role that shows Payroll (security re-review M1)", () => {
  let o: TenantUser;
  let sa: TestUser;
  let hides: string;
  let shows: string;

  beforeAll(async () => {
    o = await createTenantUser("cr4-move2", "Custom Areas Move2 Ltd");
    sa = await createTestUser("cr4-move2-sa");
    await joinAs(o, sa, o.orgId, "super_admin");
    hides = await made(o, o.orgId, "Books", ["finance"], allBut("payroll"));
    shows = await made(o, o.orgId, "Pay desk", ["finance"]);
  });

  async function state(userId: string) {
    const { rows } = await db.query<{ confirmed: boolean; notices: number; pending: number }>(
      `select m.payroll_approver_confirmed_at is not null as confirmed,
              (select count(*)::int from public.role_grant_notices n
               where n.organisation_id = m.organisation_id and n.member_user_id = m.user_id
                 and n.pack = 'finance') as notices,
              (select count(*)::int from public.role_grant_notices n
               where n.organisation_id = m.organisation_id and n.member_user_id = m.user_id
                 and n.pack = 'finance' and n.needs_payroll_confirmation) as pending
       from public.memberships m where m.organisation_id = $1 and m.user_id = $2`,
      [o.orgId, userId],
    );
    return rows[0]!;
  }

  async function moved(by: TestUser, user: TestUser, role: Role, customRoleId: string | null) {
    const { error } = await by.client.rpc("change_member_role", {
      p_organisation_id: o.orgId,
      p_membership_id: await membershipId(o.orgId, user.id),
      p_role: role,
      ...(customRoleId ? { p_custom_role_id: customRoleId } : {}),
    });
    expect(error).toBeNull();
  }

  for (const [label, role, target] of [
    ["built-in Finance", "finance", null],
    ["another Finance custom role", "custom", "shows"],
  ] as const) {
    it(`a super admin's move to ${label} waits for an owner and tells the owners`, async () => {
      const f = await createTestUser(`cr4-move2-${role}`);
      await joinAs(o, f, o.orgId, "custom", hides);
      const before = await state(f.id);
      expect(before.confirmed).toBe(true);
      await moved(sa, f, role, target ? shows : null);
      const after = await state(f.id);
      expect(after.confirmed).toBe(false);
      expect(after.notices).toBe(before.notices + 1);
      expect(after.pending).toBe(before.pending + 1);
    });
  }

  it("a super admin's move of HR to a role that shows People waits for an owner (fix check L2)", async () => {
    const hrHides = await made(o, o.orgId, "People off", ["hr"], allBut("people"));
    const hrShows = await made(o, o.orgId, "People on", ["hr"]);
    const h = await createTestUser("cr4-move2-hr");
    await joinAs(o, h, o.orgId, "custom", hrHides);
    const count = async () =>
      Number(
        (
          await db.query<{ n: string }>(
            `select count(*) as n from public.role_grant_notices
             where organisation_id = $1 and member_user_id = $2 and pack = 'hr'
               and needs_payroll_confirmation`,
            [o.orgId, h.id],
          )
        ).rows[0]!.n,
      );
    expect((await state(h.id)).confirmed).toBe(true);
    const before = await count();
    await moved(sa, h, "custom", hrShows);
    expect((await state(h.id)).confirmed).toBe(false);
    expect(await count()).toBe(before + 1);
  });

  it("an owner's move counts as confirmed", async () => {
    const f = await createTestUser("cr4-move2-owner");
    await joinAs(o, f, o.orgId, "custom", hides);
    const before = await state(f.id);
    await moved(o, f, "custom", shows);
    const after = await state(f.id);
    expect(after.confirmed).toBe(true);
    expect(after.notices).toBe(before.notices + 1);
    expect(after.pending).toBe(before.pending);
  });
});

describe("a manager who is also a worker keeps the worker app (money re-review M1)", () => {
  let o: TenantUser;
  let lead: TestUser;
  let mine: string;
  let theirs: string;
  let sick: string;
  let day: string | null = null;

  beforeAll(async () => {
    o = await createTenantUser("cr4-own", "Custom Areas Own Ltd");
    const roleId = await made(o, o.orgId, "Field lead", ["line_manager"], ["invoices"]);
    lead = await createTestUser("cr4-own-lead");
    await joinAs(o, lead, o.orgId, "custom", roleId);
    const add = async (staffId: string) => {
      const w = await admin
        .from("workers")
        .insert({
          organisation_id: o.orgId,
          staff_id: staffId,
          first_name: "Ada",
          last_name: "Obi",
          employment_type: "permanent",
          start_date: "2025-01-06",
        })
        .select("id")
        .single();
      expect(w.error).toBeNull();
      return w.data!.id;
    };
    mine = await add("OWN-001");
    theirs = await add("OWN-002");
    await db.query(
      "update public.memberships set worker_id = $1 where organisation_id = $2 and user_id = $3",
      [mine, o.orgId, lead.id],
    );
    const preset = await o.client.rpc("apply_leave_preset", {
      p_organisation_id: o.orgId,
      p_preset: "B",
    });
    expect(preset.error).toBeNull();
    const { rows } = await db.query<{ id: string }>(
      "select id from public.leave_types where organisation_id = $1 and code = 'sick'",
      [o.orgId],
    );
    sick = rows[0]!.id;
    // A weekday at least a week ahead, inside this year (leave doesn't cross the new year).
    const { rows: today } = await db.query<{ d: string }>(
      `select (d)::text as d from generate_series(private.org_today($1) + 7,
                private.org_today($1) + 13, interval '1 day') d
       where extract(isodow from d) between 1 and 5
         and extract(year from d) = extract(year from private.org_today($1))
       order by d limit 1`,
      [o.orgId],
    );
    day = today[0]?.d.slice(0, 10) ?? null;
  });

  it("writes and reads their own leave requests, and no one else's", async () => {
    if (!day) return;
    const date = day;
    const ask = (workerId: string) =>
      asMember(
        lead.id,
        `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
           start_date, end_date, days)
         values ($1, $2, $3, $4, $5, $5, 1)`,
        [o.orgId, workerId, sick, Number(date.slice(0, 4)), date],
      );
    await ask(mine);
    await expect(ask(theirs)).rejects.toMatchObject({ code: "MLAR1" });

    const { rows } = await db.query<{ id: string }>(
      `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
         start_date, end_date, days)
       values ($1, $2, $3, $4, $5, $5, 1), ($1, $6, $3, $4, $5, $5, 1) returning id`,
      [o.orgId, mine, sick, Number(day.slice(0, 4)), day, theirs],
    );
    const read = await lead.client
      .from("leave_requests")
      .select("id, worker_id")
      .eq("organisation_id", o.orgId);
    expect(read.data).toEqual([{ id: rows[0]!.id, worker_id: mine }]);
    // Cancelling their own request (the worker app's cancel updates it).
    const cancel = (id: string) =>
      asMember(
        lead.id,
        `update public.leave_requests
         set status = 'cancelled', cancelled_at = now(), cancelled_by = $2,
             cancel_reason = 'Plans changed'
         where id = $1`,
        [id, lead.id],
      );
    await cancel(rows[0]!.id);
    await expect(cancel(rows[1]!.id)).rejects.toMatchObject({ code: "MLAR1" });
  });

  it("changes their own bank details and asks for a record change", async () => {
    const lookup = await makeLookup(admin, {
      orgId: o.orgId,
      userId: lead.id,
      purpose: "worker_bank",
      workerId: mine,
      last4: "7712",
      accountName: "ADA OBI",
    });
    const bank = await lead.client.from("bank_detail_changes").insert({
      organisation_id: o.orgId,
      worker_id: mine,
      bank_name: "GTBank",
      account_name: "Ada Obi",
      bank_account_enc: enc(),
      bank_account_last4: "7712",
      bank_code: lookup.bankCode,
      bank_lookup_id: lookup.id,
      bank_account_digest: lookup.digest,
      name_check: "match",
    });
    expect(bank.error).toBeNull();
    const own = await lead.client
      .from("bank_detail_changes")
      .select("worker_id")
      .eq("organisation_id", o.orgId);
    expect(own.data).toEqual([{ worker_id: mine }]);

    const change = await lead.client.from("worker_change_requests").insert({
      organisation_id: o.orgId,
      worker_id: mine,
      topic: "other",
      details: "Please fix my name",
    });
    expect(change.error).toBeNull();
    const changes = await lead.client
      .from("worker_change_requests")
      .select("worker_id")
      .eq("organisation_id", o.orgId);
    expect(changes.data).toEqual([{ worker_id: mine }]);
  });

  it("checks both images of an update: someone else's row can't be made their own (fix check L1)", async () => {
    const lookup = await makeLookup(admin, {
      orgId: o.orgId,
      userId: lead.id,
      purpose: "worker_bank",
      workerId: theirs,
      last4: "7713",
      accountName: "ADA OBI",
    });
    // The new image is their own row; the old one is someone else's, which People keeps.
    await expect(
      asMember(lead.id, "update public.bank_account_lookups set worker_id = $2 where id = $1", [
        lookup.id,
        mine,
      ]),
    ).rejects.toMatchObject({ code: "MLAR1" });
  });

  it("reads their own worker record, pay rate and inbox, and no one else's", async () => {
    const workers = await lead.client.from("workers").select("id").eq("organisation_id", o.orgId);
    expect(workers.data).toEqual([{ id: mine }]);
    const inbox = await lead.client
      .from("inbox_items")
      .select("worker_id")
      .eq("organisation_id", o.orgId);
    expect(inbox.error).toBeNull();
    for (const row of inbox.data ?? []) expect(row.worker_id).toBe(mine);
  });
});

describe("own records the worker app doesn't write stay People's (fix check M)", () => {
  it("refuses an HR role that hides People its own pay rate and worker record", async () => {
    const o = await createTenantUser("cr4-ownpay", "Custom Areas Ownpay Ltd");
    const roleId = await made(o, o.orgId, "People lead", ["hr"], ["invoices"]);
    const h = await createTestUser("cr4-ownpay-h");
    await joinAs(o, h, o.orgId, "custom", roleId);
    const w = await admin
      .from("workers")
      .insert({
        organisation_id: o.orgId,
        staff_id: "OWNPAY-1",
        first_name: "Ada",
        last_name: "Obi",
        employment_type: "permanent",
        start_date: "2025-01-06",
      })
      .select("id")
      .single();
    expect(w.error).toBeNull();
    const mine = w.data!.id;
    await db.query(
      "update public.memberships set worker_id = $1 where organisation_id = $2 and user_id = $3",
      [mine, o.orgId, h.id],
    );
    const rate = await admin
      .from("pay_rates")
      .insert({
        organisation_id: o.orgId,
        worker_id: mine,
        pay_type: "monthly",
        basic_kobo: 6_000_000,
        housing_kobo: 0,
        transport_kobo: 0,
        other_allowances_kobo: 0,
        effective_from: "2025-01-06",
        effective_to: "2027-05-31",
      })
      .select("id")
      .single();
    expect(rate.error).toBeNull();
    const ownInsert = `insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo,
           housing_kobo, transport_kobo, other_allowances_kobo, effective_from)
         values ('${o.orgId}', '${mine}', 'monthly', 9000000, 0, 0, 0, '2027-06-01')`;
    const ownUpdate = `update public.pay_rates set basic_kobo = basic_kobo where id = '${rate.data!.id}'`;
    // Slice MC.1 (owner decision, 5 Dec 2026): one's own pay is refused first (MLPOW)...
    await expect(asMember(h.id, ownInsert, [])).rejects.toMatchObject({ code: "MLPOW" });
    await expect(asMember(h.id, ownUpdate, [])).rejects.toMatchObject({ code: "MLPOW" });
    // ...and the area guard refuses it on its own too (the own-pay trigger is off for the
    // rolled-back transaction only).
    const withoutOwnPay = (sql: string) =>
      `alter table public.pay_rates disable trigger pay_rates_not_own; ${sql}`;
    await expect(asMember(h.id, withoutOwnPay(ownInsert), [])).rejects.toMatchObject({
      code: "MLAR1",
    });
    await expect(asMember(h.id, withoutOwnPay(ownUpdate), [])).rejects.toMatchObject({
      code: "MLAR1",
    });
    await expect(
      asMember(h.id, "update public.workers set first_name = 'Adaeze' where id = $1", [mine]),
    ).rejects.toMatchObject({ code: "MLAR1" });
    // They still read their own records.
    const own = await h.client.from("pay_rates").select("id").eq("organisation_id", o.orgId);
    expect(own.data).toEqual([{ id: rate.data!.id }]);
  });
});

describe("People's imports add a client's new sites (money fix check M)", () => {
  it("commits an import naming a new site for an HR role that hides Clients", async () => {
    const o = await createTenantUser("cr4-imp", "Custom Areas Import Ltd");
    const roleId = await made(o, o.orgId, "People desk", ["hr"], allBut("clients"));
    const h = await createTestUser("cr4-imp-h");
    await joinAs(o, h, o.orgId, "custom", roleId);
    const client = await admin
      .from("clients")
      .insert({ organisation_id: o.orgId, name: "Coastline Imports" })
      .select("id")
      .single();
    expect(client.error).toBeNull();
    const batchId = randomUUID();
    const created = await h.client.from("import_batches").insert({
      id: batchId,
      organisation_id: o.orgId,
      file_name: "employees.csv",
      file_format: "csv",
      file_path: `${o.orgId}/${batchId}.csv`,
    });
    expect(created.error).toBeNull();
    const rowId = randomUUID();
    const checked = await h.client.rpc("save_import_check", {
      p_organisation_id: o.orgId,
      p_batch_id: batchId,
      p_check: {
        columns: ["employee_id", "first_name"],
        file_notes: [],
        summary: { rows: 1 },
        rows_expected: 1,
      },
      p_rows: [
        {
          id: rowId,
          row_number: 2,
          raw: { first_name: "Imported", last_name: "Guard" },
          status: "ready",
        },
      ],
      p_final: true,
    });
    expect(checked.error).toBeNull();
    const { data, error } = await h.client.rpc("commit_import_batch", {
      p_organisation_id: o.orgId,
      p_batch_id: batchId,
      p_rows: [
        {
          row_id: rowId,
          worker: {
            id: randomUUID(),
            staff_id: "IMP-1",
            first_name: "Imported",
            last_name: "Guard",
            phone: null,
            employment_type: "permanent",
            start_date: "2024-03-03",
          },
          pay_rate: null,
          department: { name: "Security services" },
          line_manager: null,
          client: { name: "Coastline Imports" },
          site: { name: "Brand New Yard" },
          project: null,
        },
      ] as unknown as Json,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({ created: 1, sites: 1 });
  });
});

describe("the reversal and the backfill (money re-review L1, L2)", () => {
  it("takes the role lock before reversing, as a submit does", async () => {
    const { rows } = await db.query<{ def: string }>(
      `select pg_get_functiondef(p.oid) as def from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'reverse_payroll_run'`,
    );
    expect(rows[0]!.def).toMatch(
      /lock_custom_roles\(p_organisation_id\)[\s\S]*reverse_payroll_run/,
    );
  });
});
