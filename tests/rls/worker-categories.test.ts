/**
 * Slice 12.3: staff categories (docs/PHASE_12.md "12.3 Staff categories"). A label only.
 * - The same people change it as the job title (owner, super admin, admin, HR); nobody else, in
 *   this company or another. A line manager reads it for their own people through my_reportees.
 * - A value outside the list is refused by the database. Every change is in the audit log.
 * - Add employee, the people import's create_worker and invite approval all store it.
 * - Pay: one company's October run goes through the real engine, every person is given a category
 *   (an intern, a volunteer, a board member and a part-timer among them), and the run worked out
 *   again is the same to the kobo: payslips, lines, traces, warnings, totals and the fingerprint
 *   of the inputs. Categories changed while the run waits don't stop its approval either.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { WORKER_CATEGORIES, type WorkerCategory } from "@/lib/people";
import { runMutation } from "@/server/identity/mutate";
import { approveRunSpec, createRunSpec, recalculateRunSpec } from "@/server/payroll/runs";
import { createWorkerSpec, updateWorkerSpec } from "@/server/people/workers";
import type { Database } from "@/types/db";

import { giveRuleSetV1 } from "./helpers/payroll";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];
type EmploymentType = Database["public"]["Enums"]["employment_type"];

const START = "2026-09-20";
const END = "2026-10-19";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"admin" | "hr" | "finance" | "ops_manager" | "line_manager", TestUser>;
let lineManagerMembership: string;

const ctxOf = (user: TestUser, role: Role, orgId = owner.orgId) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

async function asReplica<T>(body: () => Promise<T>): Promise<T> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const out = await body();
    await db.query("commit");
    return out;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function addWorker(
  first: string,
  extra: Partial<Database["public"]["Tables"]["workers"]["Insert"]> = {},
  orgId = owner.orgId,
): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `WC-${randomUUID().slice(0, 8)}`,
      first_name: first,
      last_name: "Label",
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
      ...extra,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

async function categoryOf(id: string): Promise<WorkerCategory | null> {
  const { data, error } = await admin.from("workers").select("category").eq("id", id).single();
  if (error) throw new Error(error.message);
  return data.category;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("wcat-owner", "Staff Categories Org");
  other = await createTenantUser("wcat-other", "Other Categories Org");
  for (const role of ["admin", "hr", "finance", "ops_manager", "line_manager"] as const) {
    staff[role] = await createTestUser(`wcat-${role}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[role].id,
      role,
    });
    expect(error).toBeNull();
  }
  const { data } = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", staff.line_manager.id)
    .single();
  lineManagerMembership = data!.id;
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("who reads and changes a category", () => {
  it("lets the owner, an admin and HR set, change and clear it", async () => {
    const id = await addWorker("Ada");
    expect(await categoryOf(id)).toBeNull();
    for (const [user, value] of [
      [owner, "part_time"],
      [staff.admin, "intern"],
      [staff.hr, "consultant"],
      [staff.hr, null],
    ] as const) {
      const { data, error } = await user.client
        .from("workers")
        .update({ category: value })
        .eq("id", id)
        .select("category");
      expect(error).toBeNull();
      expect(data).toEqual([{ category: value }]);
    }
  });

  it("changes nothing for anyone else, here or in another company", async () => {
    const id = await addWorker("Bisi", { category: "volunteer" });
    for (const user of [staff.finance, staff.ops_manager, staff.line_manager, other]) {
      const { data } = await user.client
        .from("workers")
        .update({ category: "board" })
        .eq("id", id)
        .select("id");
      expect(data ?? []).toEqual([]);
    }
    const seen = await other.client.from("workers").select("category").eq("id", id);
    expect(seen.data).toEqual([]);
    expect(await categoryOf(id)).toBe("volunteer");
  });

  it("shows a line manager their own people's category only", async () => {
    const mine = await addWorker("Chidi", {
      category: "corps_member",
      line_manager_membership_id: lineManagerMembership,
    });
    const notMine = await addWorker("Dayo", { category: "intern" });
    const { data, error } = await staff.line_manager.client.rpc("my_reportees", {
      p_organisation_id: owner.orgId,
    });
    expect(error).toBeNull();
    expect(data!.find((r) => r.id === mine)?.category).toBe("corps_member");
    expect(data!.some((r) => r.id === notMine)).toBe(false);
  });

  it("refuses a value outside the list", async () => {
    const id = await addWorker("Efe");
    const { error } = await owner.client
      .from("workers")
      .update({ category: "contractor" as never })
      .eq("id", id);
    expect(error?.code).toBe("22P02");
    expect(await categoryOf(id)).toBeNull();
  });

  it("keeps before, after and the person who changed it in the audit log", async () => {
    const id = await addWorker("Femi", { category: "intern" });
    await runMutation(ctxOf(staff.hr, "hr"), updateWorkerSpec, {
      workerId: id,
      category: "full_time",
    });
    const { data, error } = await owner.client
      .from("audit_log")
      .select("actor_id, before, after")
      .eq("entity_id", id)
      .eq("action", "workers.update");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(data![0]!.actor_id).toBe(staff.hr.id);
    expect(data![0]!.before).toMatchObject({ category: "intern" });
    expect(data![0]!.after).toMatchObject({ category: "full_time" });
  });

  it("is touched by no database function that works out pay, leave or probation", async () => {
    // Every function that names both workers and a category. A later slice that adds one decides
    // here, on purpose, that it may read the label.
    const { rows } = await db.query<{ name: string }>(
      `select p.oid::regprocedure::text as name from pg_proc p
       where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
         and p.prosrc ~* '\\mworkers\\M|create_worker' and p.prosrc ~* '\\mcategory\\M|worker_category'
       order by 1`,
    );
    expect(rows.map((r) => r.name.replace(/\(.*/, ""))).toEqual([
      "create_worker", // stores it
      "private.approve_self_onboarding", // stores it
      "private.attendance_at", // whether they clock in, never what they are paid (12.9)
      "private.attendance_change_authors", // who switched their clocking in, so can't approve (12.8d)
      "private.branch_staff", // shows it on a limited manager's staff records (4.3b)
      "private.cost_entry_write", // a cost's category
      "private.end_employment_with_notice", // the reason someone leaves
      "private.extra_approvals_waiting", // an expense claim's own category, never workers.category (4.2a)
      "private.group_worker_ids", // who is in a saved group, for lists and letters only (4.3a)
      "private.letter_audience", // who a letter goes to (2.2a)
      "private.my_reportees", // shows it to the line manager
      "private.payroll_expense_claims", // an expense claim's own category, never workers.category (3.2)
      "private.set_attendance", // whether they clock in (12.9)
      "private.staff_documents_required", // who must have a type of paper (2.1)
      "private.staff_documents", // the lists of missing papers, filtered by it (2.1)
      "private.stand_in_candidates", // an expense claim's own category, never workers.category (4.2b)
      "private.start_checklist_now", // which list of tasks fits them (2.3)
      "private.submit_expense_claim", // the claim's category as sent; reads only the person's id and status (3.2)
    ]);
  });

  it("has a partial index a later slice can filter on", async () => {
    const { rows } = await db.query<{ indexdef: string }>(
      "select indexdef from pg_indexes where schemaname = 'public' and indexname = 'workers_category_idx'",
    );
    expect(rows[0]?.indexdef).toMatch(
      /\(organisation_id, category\) WHERE \(category IS NOT NULL\)/,
    );
  });
});

describe("where a category comes from", () => {
  it("is stored by Add employee, which the import commits through too", async () => {
    const made = await runMutation(ctxOf(staff.hr, "hr"), createWorkerSpec, {
      firstName: "Gbenga",
      lastName: "Label",
      phone: "08031240991",
      employmentType: "contract",
      category: "consultant",
      startDate: "2026-10-01",
    });
    expect(await categoryOf(made.id)).toBe("consultant");
    const plain = await runMutation(ctxOf(staff.hr, "hr"), createWorkerSpec, {
      firstName: "Hauwa",
      lastName: "Label",
      phone: "08031240992",
      employmentType: "contract",
      startDate: "2026-10-01",
    });
    expect(await categoryOf(plain.id)).toBeNull();
  });

  it("is stored by invite approval, and stays empty when it isn't chosen", async () => {
    for (const category of ["volunteer", null, ""] as const) {
      const inviteId = await inviteAndSubmit();
      const { data: sent } = await admin
        .from("onboarding_invites")
        .select("bank_account_digest")
        .eq("id", inviteId)
        .single();
      const workerId = randomUUID();
      const { error } = await owner.client.rpc("approve_self_onboarding", {
        p_organisation_id: owner.orgId,
        p_invite_id: inviteId,
        p_worker: {
          id: workerId,
          staff_id: `WC-${randomUUID().slice(0, 8)}`,
          employment_type: "permanent",
          category,
          start_date: "2026-11-30",
          nin_enc: fakeEnc(),
          bank_account_digest: sent!.bank_account_digest,
        },
        p_bank_account_enc: fakeEnc(),
      });
      expect(error).toBeNull();
      expect(await categoryOf(workerId)).toBe(category || null);
    }
  });
});

/** Ciphertext stand-in: the database only stores bytes; the server encrypts in the app. */
function fakeEnc() {
  return `\\x${randomBytes(48).toString("hex")}`;
}

/** A guard invited by the owner who has sent their details; returns the invite to approve. */
async function inviteAndSubmit(): Promise<string> {
  const made = await owner.client.rpc("create_self_onboarding_invite", {
    p_organisation_id: owner.orgId,
    p_email: `wcat-${randomUUID()}@example.test`,
    p_role: "guard",
    p_on_payroll: false,
  });
  expect(made.error).toBeNull();
  const sent = await admin.rpc("submit_self_onboarding", {
    p_token: made.data![0]!.token,
    p_user_id: null as unknown as string,
    p_details: {
      first_name: "Musa",
      last_name: "Label",
      phone: `080${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
      date_of_birth: "1994-03-02",
      home_address: "12 Allen Avenue, Ikeja",
      next_of_kin_name: "Aisha Label",
      next_of_kin_phone: "08091234567",
      nin_enc: fakeEnc(),
      nin_last4: "8901",
      tax_state: "Lagos",
      bank_code: "058",
      bank_name: "GTBank (Guaranty Trust Bank)",
      account_name: "Musa Label",
      bank_account_enc: fakeEnc(),
      bank_account_last4: "6789",
      bank_account_digest: randomBytes(32).toString("hex"),
      location_consent_version: "1.0",
    },
  });
  expect(sent.error).toBeNull();
  return made.data![0]!.invite_id;
}

/** Everything the run holds that pay, tax or a screen reads, without the row ids and times. */
async function snapshot(runId: string) {
  const { rows: slips } = await db.query<Record<string, unknown>>(
    `select to_jsonb(p) - 'id' - 'created_at' - 'updated_at' as slip,
       (select jsonb_agg(to_jsonb(l) - 'id' - 'payslip_id' - 'created_at'
          order by l.kind, l.code, l.label, l.amount_kobo)
        from public.payslip_lines l where l.payslip_id = p.id) as lines
     from public.payslips p where p.run_id = $1 order by p.worker_id`,
    [runId],
  );
  const { rows: run } = await db.query<Record<string, unknown>>(
    `select to_jsonb(r) - 'calculated_at' - 'updated_at' as run
     from public.payroll_runs r where id = $1`,
    [runId],
  );
  const { rows: anomalies } = await db.query<Record<string, unknown>>(
    `select to_jsonb(a) - 'id' - 'created_at' - 'updated_at' as anomaly from public.payroll_anomalies a
     where run_id = $1 order by worker_id, code, (to_jsonb(a) - 'id' - 'created_at' - 'updated_at')::text`,
    [runId],
  );
  return { slips, run: run[0], anomalies };
}

describe("pay", () => {
  it("is the same to the kobo before and after everyone gets a category", async () => {
    const people: [string, EmploymentType, object, WorkerCategory, object?][] = [
      ["Musa", "permanent", monthly(12_000_000), "intern"],
      ["Bisi", "permanent", monthly(30_000_000), "board"],
      // Under the full minimum wage a month: a part-timer keeps the same warnings.
      ["Kola", "permanent", monthly(4_000_000), "part_time"],
      ["Ngozi", "contract", monthly(9_111_111), "volunteer"],
      ["Tunde", "contract", { pay_type: "hourly", hourly_rate_kobo: 150_007 }, "consultant"],
      ["Sade", "casual", { pay_type: "daily", daily_rate_kobo: 1_000_033 }, "corps_member"],
      ["Uche", "daily", { pay_type: "daily", daily_rate_kobo: 850_000 }, "full_time"],
      // Joined inside the cycle, so paid for part of it.
      ["Yemi", "permanent", monthly(15_000_000), "intern", { start_date: "2026-10-01" }],
    ];
    // A company of its own, so nobody from the tests above is on the run.
    const company = await createTenantUser("wcat-pay", "Categories Payroll Org");
    const org = company.orgId;
    await giveRuleSetV1(admin, org);
    for (const role of ["hr", "finance"] as const) {
      const { error } = await insertMembership(admin, {
        organisation_id: org,
        user_id: staff[role].id,
        role,
      });
      expect(error).toBeNull();
    }
    const hr = ctxOf(staff.hr, "hr", org);
    const ids: string[] = [];
    for (const [first, type, rate, , extra] of people) {
      const id = await addWorker(first, { employment_type: type, ...extra }, org);
      ids.push(id);
      const made = await admin.from("pay_rates").insert({
        organisation_id: org,
        worker_id: id,
        effective_from: (extra as { start_date?: string } | undefined)?.start_date ?? "2025-01-06",
        ...rate,
      } as never);
      expect(made.error).toBeNull();
      await addDays(org, id, ["2026-10-06", "2026-10-08", "2026-10-13"]);
    }
    expect(new Set(people.map((p) => p[3]))).toEqual(new Set(WORKER_CATEGORIES));

    const created = await runMutation(hr, createRunSpec, { periodStart: START });
    expect(created.calculated).toBe(true);
    // Worked out twice first, so the comparison below is about the categories alone.
    await runMutation(hr, recalculateRunSpec, { runId: created.runId });
    const before = await snapshot(created.runId);
    const paid = before.slips.filter(
      (s) => Number((s.slip as { gross_kobo: number }).gross_kobo) > 0,
    );
    expect(paid.length).toBeGreaterThanOrEqual(people.length);

    const setAll = async (pick: (index: number) => WorkerCategory) => {
      for (const [index, id] of ids.entries()) {
        await runMutation(hr, updateWorkerSpec, {
          workerId: id,
          category: pick(index),
        });
        expect(await categoryOf(id)).toBe(pick(index));
      }
    };
    await setAll((index) => people[index]![3]);
    await runMutation(hr, recalculateRunSpec, { runId: created.runId });
    expect(await snapshot(created.runId)).toEqual(before);

    // Changed again while the run waits for approval: the inputs' fingerprint is still the same,
    // so a second person approves it without a recalculation.
    const { rows: open } = await db.query<{ id: string; severity: string; code: string }>(
      "select id, severity, code from public.payroll_anomalies where run_id = $1",
      [created.runId],
    );
    const blocking = open.filter((a) => a.severity === "blocking").map((a) => a.code);
    expect(blocking).toEqual([]);
    if (open.length > 0) {
      const ack = await staff.hr.client.rpc("acknowledge_payroll_anomalies", {
        p_organisation_id: org,
        p_run_id: created.runId,
        p_anomaly_ids: open.map((a) => a.id),
      });
      expect(ack.error).toBeNull();
    }
    const sent = await staff.hr.client.rpc("submit_payroll_run", {
      p_organisation_id: org,
      p_run_id: created.runId,
    });
    expect(sent.error).toBeNull();
    await setAll((index) => WORKER_CATEGORIES[(index + 3) % WORKER_CATEGORIES.length]!);
    await runMutation(ctxOf(staff.finance, "finance", org), approveRunSpec, {
      runId: created.runId,
    });
    const after = await snapshot(created.runId);
    expect(after.slips.map((s) => s.lines)).toEqual(before.slips.map((s) => s.lines));
  }, 240_000);
});

/** Half basic, 30% housing, the rest transport. */
function monthly(gross: number) {
  const basic = Math.floor(gross / 2);
  const housing = Math.floor((gross * 3) / 10);
  return {
    pay_type: "monthly",
    basic_kobo: basic,
    housing_kobo: housing,
    transport_kobo: gross - basic - housing,
    other_allowances_kobo: 0,
  };
}

/** Approved days with no roster, eight hours each. */
async function addDays(org: string, workerId: string, dates: string[]) {
  await asReplica(async () => {
    await db.query(
      `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, $4)`,
      [org, workerId, START, END],
    );
    for (const date of dates) {
      await db.query(
        `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id,
           work_date, no_shift_punch_id, scheduled_minutes, worked_minutes, ot_minutes, status,
           exceptions)
         select $1, $2, t.id, $3, $4, gen_random_uuid(), 0, 480, 0, 'approved', '{}'
         from public.timesheets t where t.organisation_id = $2 and t.worker_id = $3`,
        [randomUUID(), org, workerId, date],
      );
    }
  });
}
