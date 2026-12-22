/**
 * Slice 12.0 money review: Clients and billing, and Projects, never change anyone's pay. The same
 * three workers and approved days (rostered at a client's site with overtime, unrostered, daily
 * and hourly) go through the real payroll engine, approval, bank file and release in two
 * companies, one with both parts on and one with both off. Gross, PAYE, pension, net, employer
 * cost, every payslip line and labour_cost_lines are the same to the kobo.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import { approveRunSpec, createRunSpec } from "@/server/payroll/runs";
import type { Database } from "@/types/db";

import { download, giveBankDetails, makeBatch, payAll, release } from "./helpers/payout";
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

const START = "2026-09-20";
const END = "2026-10-19";
let admin: Client;
let db: pg.Client;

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

interface Company {
  owner: TenantUser;
  hr: TestUser;
  finance: TestUser;
  site: string;
  contract: string;
}

const ctxOf = (c: Company, user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: c.owner.orgId,
  role,
});

async function setUp(label: string): Promise<Company> {
  const owner = await createTenantUser(`cspe-${label}`, `Sections Payroll ${label} Org`);
  await giveRuleSetV1(admin, owner.orgId);
  const users: TestUser[] = [];
  for (const role of ["hr", "finance"] as const) {
    const user = await createTestUser(`cspe-${label}-${role}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
    users.push(user);
  }
  const c: Company = {
    owner,
    hr: users[0]!,
    finance: users[1]!,
    site: randomUUID(),
    contract: randomUUID(),
  };
  const client = randomUUID();
  await asReplica(async () => {
    await db.query(
      "insert into public.clients (id, organisation_id, name) values ($1, $2, 'Coastline')",
      [client, owner.orgId],
    );
    await db.query(
      `insert into public.sites (id, organisation_id, client_id, kind, name)
       values ($1, $2, $3, 'client', 'Coastline Yard')`,
      [c.site, owner.orgId, client],
    );
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
         start_date, vat_applies, status, end_date)
       values ($1, $2, $3, 'CSPE-1', 'Guarding', 'manned_post', '2025-01-01', false, 'ended', '2026-10-31')`,
      [c.contract, owner.orgId, client],
    );
  });
  const musa = await addWorker(c, "Musa", {
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 1_111_111,
  });
  const bisi = await addWorker(c, "Bisi", { pay_type: "daily", daily_rate_kobo: 1_000_033 });
  const kola = await addWorker(c, "Kola", { pay_type: "hourly", hourly_rate_kobo: 150_007 });
  await addDay(c, musa, "2026-10-08", 480, 120, true);
  await addDay(c, musa, "2026-10-06", 480, 0, false);
  for (const day of ["05", "07", "09", "12"])
    await addDay(c, bisi, `2026-10-${day}`, 480, 0, day !== "07");
  await addDay(c, kola, "2026-10-06", 305, 0, true);
  await addDay(c, kola, "2026-10-13", 465, 45, true);
  return c;
}

async function addWorker(c: Company, first: string, rate: object): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: c.owner.orgId,
      staff_id: `PE-${first}`,
      first_name: first,
      last_name: "Labour",
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const made = await admin.from("pay_rates").insert({
    organisation_id: c.owner.orgId,
    worker_id: data.id,
    effective_from: "2025-01-06",
    ...rate,
  } as never);
  if (made.error) throw new Error(made.error.message);
  // Fixed bytes: the helper's random ones hold a known key version by chance, and then the run warns
  // "not checked" in one company and "can't be read" in the other.
  await giveBankDetails(admin, c.owner.orgId, data.id, {
    bank_account_enc: `\\x${"ff".repeat(48)}`,
  });
  await asReplica(() =>
    db.query(
      `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, $4)`,
      [c.owner.orgId, data.id, START, END],
    ),
  );
  return data.id;
}

/** An approved day at the client's site, on a rostered shift with its billable Work Unit or not. */
async function addDay(
  c: Company,
  workerId: string,
  date: string,
  minutes: number,
  ot: number,
  rostered: boolean,
) {
  const org = c.owner.orgId;
  await asReplica(async () => {
    const line = randomUUID();
    const post = randomUUID();
    const shift = randomUUID();
    const assignment = randomUUID();
    const starts = `${date}T07:00:00+01:00`;
    const ends = `${date}T15:00:00+01:00`;
    if (rostered) {
      await db.query(
        `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band,
           unit, opened_on)
         values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
        [post, org, c.contract, c.site, `Gate ${post.slice(0, 6)}`, date],
      );
      await db.query(
        `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id,
           shift_date, starts_at, ends_at, required_count)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
        [shift, org, post, c.contract, c.site, date, starts, ends],
      );
      await db.query(
        `insert into public.shift_assignments (id, organisation_id, shift_id, site_id,
           shift_date, worker_id, starts_at, ends_at, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
        [assignment, org, shift, c.site, date, workerId, starts, ends],
      );
    }
    await db.query(
      `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id,
         work_date, no_shift_punch_id, shift_id, shift_assignment_id, post_id, site_id,
         scheduled_minutes, worked_minutes, ot_minutes, status, exceptions)
       select $1, $2, t.id, $3, $4, case when $5::uuid is null then gen_random_uuid() end, $5,
         $6, $7, $8, case when $5::uuid is null then 0 else $9 end, $9, $10, 'pending', '{}'
       from public.timesheets t where t.organisation_id = $2 and t.worker_id = $3`,
      [
        line,
        org,
        workerId,
        date,
        rostered ? shift : null,
        rostered ? assignment : null,
        rostered ? post : null,
        c.site,
        minutes,
        ot,
      ],
    );
    const decision = randomUUID();
    await db.query(
      `insert into public.timesheet_decisions (id, organisation_id, line_id, worker_id, decision,
         actor_id, scheduled_minutes, worked_minutes, late_minutes, early_minutes, ot_minutes,
         exceptions, needs_review)
       select $3, organisation_id, id, worker_id, 'approved', $2, scheduled_minutes, worked_minutes,
         late_minutes, early_minutes, ot_minutes, exceptions, needs_review
       from public.timesheet_lines where id = $1`,
      [line, c.owner.id, decision],
    );
    await db.query(
      "update public.timesheet_lines set status = 'approved', decided_at = now() where id = $1",
      [line],
    );
    if (rostered) {
      await db.query(
        `insert into public.work_units (organisation_id, contract_id, site_id, post_id, shift_id,
           timesheet_line_id, worker_id, kind, work_date, unit, quantity_minutes, ot_minutes,
           contract_type, billable, approved_decision_id)
         values ($1, $2, $3, $4, $5, $6, $7, 'shift_post', $8, 'shift', $9, $10, 'manned_post', true, $11)`,
        [org, c.contract, c.site, post, shift, line, workerId, date, minutes, ot, decision],
      );
    }
  });
}

/** The run from the engine to its release, then what everyone was paid and where the cost went. */
async function payOctober(c: Company) {
  const org = c.owner.orgId;
  const run = await runMutation(ctxOf(c, c.hr, "hr"), createRunSpec, { periodStart: START });
  expect(run.calculated).toBe(true);
  const { data: anomalies } = await admin
    .from("payroll_anomalies")
    .select("id, severity, code")
    .eq("run_id", run.runId)
    .order("code");
  expect(anomalies!.filter((a) => a.severity === "blocking")).toEqual([]);
  if (anomalies!.length > 0) {
    const ack = await c.hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: org,
      p_run_id: run.runId,
      p_anomaly_ids: anomalies!.map((a) => a.id),
    });
    expect(ack.error).toBeNull();
  }
  const sent = await c.hr.client.rpc("submit_payroll_run", {
    p_organisation_id: org,
    p_run_id: run.runId,
  });
  expect(sent.error).toBeNull();
  await runMutation(ctxOf(c, c.finance, "finance"), approveRunSpec, { runId: run.runId });
  const file = await makeBatch(admin, c.owner.client, org, run.runId, { items: payAll });
  expect(file.error).toBeNull();
  expect((await download(c.owner.client, org, file.batchId)).error).toBeNull();
  expect((await release(c.finance.client, org, run.runId, file.batchId)).error).toBeNull();

  const { rows: slips } = await db.query<Record<string, unknown>>(
    `select w.first_name, p.gross_kobo::text, p.paye_kobo::text, p.net_kobo::text,
       p.employer_cost_kobo::text,
       (select jsonb_agg(jsonb_build_array(l.kind, l.code, l.label, l.amount_kobo::text)
          order by l.kind, l.code, l.label, l.amount_kobo)
        from public.payslip_lines l where l.payslip_id = p.id) as lines
     from public.payslips p join public.workers w on w.id = p.worker_id
     where p.run_id = $1 order by w.first_name`,
    [run.runId],
  );
  const labour = await c.finance.client.rpc("labour_cost_lines", {
    p_organisation_id: org,
    p_from: "2026-09-01",
    p_to: "2026-10-31",
  });
  expect(labour.error).toBeNull();
  return {
    anomalies: anomalies!.map((a) => a.code),
    slips,
    labour: labour
      .data!.map((r) =>
        [r.month, r.bucket, r.site_id === c.site, r.approved_minutes, r.cost_kobo, r.basis].join(
          "|",
        ),
      )
      .sort(),
  };
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

it("pays the same to the kobo with both parts on and both off", async () => {
  const on = await setUp("on");
  const off = await setUp("off");
  await asReplica(() =>
    db.query(
      "update public.organisations set billing_enabled = false, projects_enabled = false where id = $1",
      [off.owner.orgId],
    ),
  );
  const withParts = await payOctober(on);
  const without = await payOctober(off);
  expect(withParts.slips).toHaveLength(3);
  for (const slip of withParts.slips) {
    expect(BigInt(slip.gross_kobo as string)).toBeGreaterThan(0n);
    expect(BigInt(slip.employer_cost_kobo as string)).toBeGreaterThan(0n);
  }
  expect(withParts.labour.length).toBeGreaterThanOrEqual(3);
  expect(without).toEqual(withParts);
}, 240_000);
