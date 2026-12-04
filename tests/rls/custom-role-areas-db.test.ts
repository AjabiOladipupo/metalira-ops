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
import type { Database } from "@/types/db";

import { approveRun, makeBatch, seedSubmittedRun } from "./helpers/payout";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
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
      JSON.stringify({ sub: userId, role: "authenticated" }),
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
    const { rows } = await db.query<{ table_name: string; triggers: number; policies: number }>(
      `select a.table_name,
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
    expect(rows.length).toBeGreaterThan(60);
    for (const r of rows) expect(r, r.table_name).toMatchObject({ triggers: 3, policies: 1 });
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
