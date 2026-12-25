/**
 * Slice 4.2a, the extra approval step (docs/PHASE_12_WAVE_4.md "What 4.2a built"), on the real
 * database: off changes nothing; only an owner or super admin sets it, and only with enough people;
 * the last existing approval is refused without it on every route (screen functions, bulk, Lira's
 * channel, a direct update); each step is a different person; waiting requests keep their steps; an
 * owner steps in only when nobody chosen can.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  markPasswordTrusted,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const today = lagosToday();
let admin: Client;
let db: pg.Client;
let owner: TenantUser;
const staff = {} as Record<"manager" | "finance" | "hr", TestUser>;
const membershipOf = {} as Record<"manager" | "finance" | "hr", string>;
let annual: string;
let counter = 0;

async function addWorker() {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `XA-${String(counter).padStart(5, "0")}`,
      first_name: "Ada",
      last_name: `Number ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      line_manager_membership_id: membershipOf.manager,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function workerLogin(workerId: string) {
  const email = `rls-xa-${randomUUID()}@example.test`;
  const password = `${randomUUID()}a1`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(created.error).toBeNull();
  const membership = await admin.from("memberships").insert({
    organisation_id: owner.orgId,
    user_id: created.data.user!.id,
    role: "worker",
    worker_id: workerId,
  });
  expect(membership.error).toBeNull();
  await markPasswordTrusted(created.data.user!.id);
  const client = anonClient();
  expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
  return { client, userId: created.data.user!.id };
}

const code = async (p: PromiseLike<{ error: { code: string } | null }>) => (await p).error?.code;

const setStep = (
  client: Client,
  kind: "leave" | "expense",
  x: { role?: string; person?: string; days?: number; kobo?: number } | null,
) =>
  client.rpc("set_approval_extra_step", {
    p_organisation_id: owner.orgId,
    p_kind: kind,
    p_enabled: x !== null,
    p_role: x?.role,
    p_membership_id: x?.person,
    p_over_days: x?.days,
    p_over_kobo: x?.kobo,
  });

const extra = (client: Client, kind: "leave" | "expense", id: string, approve = true) =>
  client.rpc("decide_extra_approval", {
    p_organisation_id: owner.orgId,
    p_kind: kind,
    p_id: id,
    p_approve: approve,
    p_reason: approve ? undefined : "Not this month",
    p_business: true,
  });

const waiting = async (client: Client) => {
  const { data, error } = await client.rpc("extra_approvals_waiting", {
    p_organisation_id: owner.orgId,
  });
  expect(error).toBeNull();
  return (data as { id: string }[]).map((r) => r.id);
};

/**
 * One day of leave from today (every day is a working day here, so any date works), or half of it,
 * past the line manager.
 */
async function leave({ half = false, atHr = true } = {}) {
  const worker = await addWorker();
  const asker = await workerLogin(worker);
  const asked = await asker.client.rpc("request_leave", {
    p_organisation_id: owner.orgId,
    p_leave_type_id: annual,
    p_start_date: today,
    p_end_date: today,
    p_half: half ? "morning" : undefined,
  });
  expect(asked.error).toBeNull();
  const { rows } = await db.query<{ id: string }>(
    "select id from public.leave_requests where worker_id = $1",
    [worker],
  );
  const id = rows[0]!.id;
  if (atHr) {
    const first = await staff.manager.client.rpc("decide_leave_line_manager", {
      p_organisation_id: owner.orgId,
      p_request_id: id,
      p_decision: "approved",
    });
    expect(first.error).toBeNull();
  }
  return { id, worker };
}

const hrApprove = (client: Client, id: string) =>
  client.rpc("decide_leave_hr", {
    p_organisation_id: owner.orgId,
    p_request_id: id,
    p_decision: "approved",
  });

const statusOf = async (id: string) =>
  (await db.query("select status from public.leave_requests where id = $1", [id])).rows[0]!.status;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("xa-owner", "Extra Step Org");
  for (const [key, role] of [
    ["manager", "line_manager"],
    ["finance", "finance"],
    ["hr", "hr"],
  ] as const) {
    staff[key] = await createTestUser(`xa-${key}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
    membershipOf[key] = (
      await db.query(
        "select id from public.memberships where organisation_id = $1 and user_id = $2",
        [owner.orgId, staff[key].id],
      )
    ).rows[0]!.id;
  }
  await db.query(
    "update public.memberships set payroll_approver_confirmed_at = now() where organisation_id = $1 and user_id = $2",
    [owner.orgId, staff.finance.id],
  );
  // Every day a working day, with half days: no weekend or year end changes what a request counts.
  // Leave starts today or later within this year, so today is the only date that is always open.
  const week = await owner.client.rpc("set_work_week", {
    p_organisation_id: owner.orgId,
    p_days: [1, 2, 3, 4, 5, 6, 7],
  });
  expect(week.error).toBeNull();
  const rules = await owner.client.rpc("set_leave_rules", {
    p_organisation_id: owner.orgId,
    p_half_days: true,
    p_accrual: "yearly",
  });
  expect(rules.error).toBeNull();
  const preset = await owner.client.rpc("apply_leave_preset", {
    p_organisation_id: owner.orgId,
    p_preset: "B",
  });
  expect(preset.error).toBeNull();
  annual = (
    await admin
      .from("leave_types")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("code", "annual")
      .single()
  ).data!.id;
});

afterAll(async () => {
  await db?.end();
});

describe("off", () => {
  it("leaves today's two steps exactly as they are", async () => {
    const { id } = await leave();
    expect(await code(hrApprove(staff.hr.client, id))).toBeUndefined();
    expect(await statusOf(id)).toBe("approved");
    expect(await waiting(owner.client)).toEqual([]);
  });
});

describe("setting it", () => {
  it("is for an owner or super admin, never Lira, and needs someone to give it", async () => {
    for (const user of [staff.hr, staff.finance, staff.manager]) {
      expect(await code(setStep(user.client, "leave", { role: "finance" }))).toBe("42501");
    }
    expect(await code(setStep(owner.client, "leave", { role: "ops_manager" }))).toBe("MLXA5");
    await db.query("begin");
    await db.query("select set_config('metalira.audit_channel', 'lira', true)");
    await expect(
      db.query("select public.set_approval_extra_step($1, 'leave', true, 'finance')", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLXA0" });
    await db.query("rollback");
  });

  it("needs three different approvers", async () => {
    const alone = await createTenantUser("xa-alone", "One Person Org");
    const out = await alone.client.rpc("set_approval_extra_step", {
      p_organisation_id: alone.orgId,
      p_kind: "leave",
      p_enabled: true,
      p_role: "owner",
    });
    expect(out.error?.code).toBe("MLXA3");
  });
});

describe("leave", () => {
  it("holds HR's approval, on every route, until the extra approval is given", async () => {
    expect(await code(setStep(owner.client, "leave", { role: "finance" }))).toBeUndefined();
    const early = await leave({ atHr: false });
    // Not before the line manager.
    expect(await code(extra(staff.finance.client, "leave", early.id))).toBe("MLXA4");

    const { id } = await leave();
    expect(await code(hrApprove(staff.hr.client, id))).toBe("MLXA1");
    expect(await code(hrApprove(owner.client, id))).toBe("MLXA1");
    const bulk = await staff.hr.client.rpc("bulk_approve_leave", {
      p_organisation_id: owner.orgId,
      p_request_ids: [id],
    });
    expect(bulk.data).toMatchObject({ approved: [], skipped: [{ id, code: "refused" }] });
    await expect(
      db.query("update public.leave_requests set status = 'approved' where id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLXA1" });
    await expect(
      db.query(
        "update public.leave_requests set status = 'approved', extra_step_id = null where id = $1",
        [id],
      ),
    ).rejects.toMatchObject({ code: "MLXA6" });

    expect(await waiting(staff.finance.client)).toContain(id);
    // Not the role chosen; an owner doesn't stand in while the chosen one can.
    expect(await waiting(staff.hr.client)).toEqual([]);
    expect(await code(extra(staff.hr.client, "leave", id))).toBe("42501");
    expect(await code(extra(owner.client, "leave", id))).toBe("42501");
    expect(await code(extra(staff.finance.client, "leave", id))).toBeUndefined();
    expect(await code(extra(staff.finance.client, "leave", id))).toBe("42501");
    expect(await statusOf(id)).toBe("pending_hr");
    expect(await code(hrApprove(staff.hr.client, id))).toBeUndefined();
    expect(await statusOf(id)).toBe("approved");
  });

  it("wants a different person at each step, and the extra approver can decline", async () => {
    expect(await code(setStep(owner.client, "leave", { person: membershipOf.hr }))).toBeUndefined();
    const { id } = await leave();
    expect(await code(extra(staff.hr.client, "leave", id))).toBeUndefined();
    expect(await code(hrApprove(staff.hr.client, id))).toBe("MLXA2");
    expect(await code(hrApprove(owner.client, id))).toBeUndefined();

    const second = await leave();
    expect(await code(extra(staff.hr.client, "leave", second.id, false))).toBeUndefined();
    expect(await statusOf(second.id)).toBe("declined");
  });

  it("asks only over the size set, and keeps a waiting request's own steps", async () => {
    expect(
      await code(setStep(owner.client, "leave", { role: "finance", days: 0.5 })),
    ).toBeUndefined();
    const short = await leave({ half: true });
    expect(await code(hrApprove(staff.hr.client, short.id))).toBeUndefined();
    const long = await leave();
    expect(await code(setStep(owner.client, "leave", null))).toBeUndefined();
    expect(await code(hrApprove(staff.hr.client, long.id))).toBe("MLXA1");
    const after = await leave();
    expect(await code(hrApprove(staff.hr.client, after.id))).toBeUndefined();
    expect(await code(extra(staff.finance.client, "leave", long.id))).toBeUndefined();
    expect(await code(hrApprove(staff.hr.client, long.id))).toBeUndefined();
  });

  it("goes to an owner only when the chosen person has gone", async () => {
    const temp = await createTestUser("xa-temp");
    const added = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: temp.id,
      role: "admin",
    });
    expect(added.error).toBeNull();
    const { rows } = await db.query<{ id: string }>(
      "select id from public.memberships where organisation_id = $1 and user_id = $2",
      [owner.orgId, temp.id],
    );
    expect(await code(setStep(owner.client, "leave", { person: rows[0]!.id }))).toBeUndefined();
    const { id } = await leave();
    expect(await code(extra(owner.client, "leave", id))).toBe("42501");
    await db.query("delete from public.memberships where id = $1", [rows[0]!.id]);
    expect(await code(extra(owner.client, "leave", id))).toBeUndefined();
    // The owner gave the extra step, so HR gives the last one, never the owner twice.
    expect(await code(hrApprove(owner.client, id))).toBe("MLXA2");
    expect(await code(hrApprove(staff.hr.client, id))).toBeUndefined();
    await setStep(owner.client, "leave", null);
  });
});

describe("with branch limits (slice 4.3b)", () => {
  it("passes a limited manager's extra approval to an owner", async () => {
    const boss = await createTestUser("xa-branch");
    const added = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: boss.id,
      role: "ops_manager",
    });
    expect(added.error).toBeNull();
    const { rows } = await db.query<{ id: string }>(
      "select id from public.memberships where organisation_id = $1 and user_id = $2",
      [owner.orgId, boss.id],
    );
    expect(await code(setStep(owner.client, "leave", { person: rows[0]!.id }))).toBeUndefined();
    const { id } = await leave();
    await db.query("select private.set_branch_limit($1, $2, true, '{}')", [
      owner.orgId,
      rows[0]!.id,
    ]);
    expect(await code(extra(boss.client, "leave", id))).toBe("MLBH1");
    expect(await code(extra(owner.client, "leave", id))).toBeUndefined();
    await setStep(owner.client, "leave", null);
  });
});

describe("a team with nobody left to finish", () => {
  it("refuses the extra approval until someone else can give the last one", async () => {
    const small = await createTenantUser("xa-small", "Small Team Org");
    const org = small.orgId;
    async function join(role: "hr" | "finance" | "admin") {
      const user = await createTestUser(`xa-small-${role}`);
      const added = await insertMembership(admin, {
        organisation_id: org,
        user_id: user.id,
        role,
      });
      expect(added.error).toBeNull();
      const { rows } = await db.query<{ id: string }>(
        "update public.memberships set payroll_approver_confirmed_at = now() where organisation_id = $1 and user_id = $2 returning id",
        [org, user.id],
      );
      return { user, membership: rows[0]!.id };
    }
    // A third approver while the steps are switched on (MLXA3); gone again before anything is asked.
    const third = await join("admin");
    const hr = await join("hr");
    const finance = await join("finance");
    const { rows: mine } = await db.query<{ id: string }>(
      "select id from public.memberships where organisation_id = $1 and user_id = $2",
      [org, small.id],
    );
    for (const call of [
      small.client.rpc("set_work_week", { p_organisation_id: org, p_days: [1, 2, 3, 4, 5, 6, 7] }),
      small.client.rpc("apply_leave_preset", { p_organisation_id: org, p_preset: "B" }),
      small.client.rpc("set_expense_settings", {
        p_organisation_id: org,
        p_enabled: true,
        p_finance_limit_kobo: 5_000_000,
      }),
      small.client.rpc("set_approval_extra_step", {
        p_organisation_id: org,
        p_kind: "leave",
        p_enabled: true,
        p_membership_id: hr.membership,
      }),
      small.client.rpc("set_approval_extra_step", {
        p_organisation_id: org,
        p_kind: "expense",
        p_enabled: true,
        p_membership_id: finance.membership,
      }),
    ]) {
      expect((await call).error).toBeNull();
    }
    await db.query("delete from public.memberships where id = $1", [third.membership]);
    const { data: worker, error } = await admin
      .from("workers")
      .insert({
        organisation_id: org,
        staff_id: "SM-0001",
        first_name: "Musa",
        last_name: "Bello",
        employment_type: "permanent",
        start_date: "2025-01-06",
        line_manager_membership_id: mine[0]!.id,
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    const email = `rls-xa-small-${randomUUID()}@example.test`;
    const password = `${randomUUID()}a1`;
    const login = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    await admin.from("memberships").insert({
      organisation_id: org,
      user_id: login.data.user!.id,
      role: "worker",
      worker_id: worker!.id,
    });
    await markPasswordTrusted(login.data.user!.id);
    const musa = anonClient();
    expect((await musa.auth.signInWithPassword({ email, password })).error).toBeNull();

    const type = await admin
      .from("leave_types")
      .select("id")
      .eq("organisation_id", org)
      .eq("code", "annual")
      .single();
    const asked = await musa.rpc("request_leave", {
      p_organisation_id: org,
      p_leave_type_id: type.data!.id,
      p_start_date: today,
      p_end_date: today,
    });
    expect(asked.error).toBeNull();
    const request = (
      await db.query<{ id: string }>("select id from public.leave_requests where worker_id = $1", [
        worker!.id,
      ])
    ).rows[0]!.id;
    const give = (client: Client, kind: "leave" | "expense", id: string) =>
      client.rpc("decide_extra_approval", {
        p_organisation_id: org,
        p_kind: kind,
        p_id: id,
        p_approve: true,
        p_business: true,
      });
    const lm = await small.client.rpc("decide_leave_line_manager", {
      p_organisation_id: org,
      p_request_id: request,
      p_decision: "approved",
    });
    expect(lm.error).toBeNull();
    // The owner was the line manager, so only HR is left, and HR is the extra approver.
    expect(await code(give(hr.user.client, "leave", request))).toBe("MLXA7");
    await join("hr");
    expect(await code(give(hr.user.client, "leave", request))).toBeUndefined();

    const receipt = randomUUID();
    await db.query(
      `insert into storage.objects (bucket_id, name, metadata)
       values ('expense-receipts', $1, '{"size": 100, "mimetype": "image/jpeg"}'::jsonb)`,
      [`${org}/${receipt}.jpg`],
    );
    const sent = await admin.rpc("submit_expense_claim", {
      p_actor: login.data.user!.id,
      p_organisation_id: org,
      p_category: "transport",
      p_amount_kobo: "9000000",
      p_spent_on: today,
      p_note: "Bus to the Ikeja outlet",
      p_receipt_id: receipt,
      p_mime_type: "image/jpeg",
      p_size_bytes: 100,
      p_sha256: randomBytes(32).toString("hex"),
    });
    expect(sent.error).toBeNull();
    const claimId = (sent.data as { id: string }).id;
    const manager = await small.client.rpc("decide_expense_claim", {
      p_organisation_id: org,
      p_claim_id: claimId,
      p_step: "manager",
      p_approve: true,
      p_business: true,
    });
    expect(manager.error).toBeNull();
    expect(await code(give(finance.user.client, "expense", claimId))).toBe("MLXA7");
    await join("finance");
    expect(await code(give(finance.user.client, "expense", claimId))).toBeUndefined();
  });
});

describe("expense claims", () => {
  async function claim(who: { userId: string }, amount: string) {
    const receipt = randomUUID();
    await db.query(
      `insert into storage.objects (bucket_id, name, metadata)
       values ('expense-receipts', $1, '{"size": 100, "mimetype": "image/jpeg"}'::jsonb)`,
      [`${owner.orgId}/${receipt}.jpg`],
    );
    const sent = await admin.rpc("submit_expense_claim", {
      p_actor: who.userId,
      p_organisation_id: owner.orgId,
      p_category: "transport",
      p_amount_kobo: amount,
      p_spent_on: today,
      p_note: "Bus to the Ikeja outlet",
      p_receipt_id: receipt,
      p_mime_type: "image/jpeg",
      p_size_bytes: 100,
      p_sha256: randomBytes(32).toString("hex"),
    });
    expect(sent.error).toBeNull();
    return (sent.data as { id: string }).id;
  }

  const decide = (client: Client, id: string, step: "manager" | "finance") =>
    client.rpc("decide_expense_claim", {
      p_organisation_id: owner.orgId,
      p_claim_id: id,
      p_step: step,
      p_approve: true,
      p_business: true,
    });

  const read = async (id: string) =>
    (
      (
        await owner.client.rpc("expense_claims_list", {
          p_organisation_id: owner.orgId,
          p_claim_id: id,
        })
      ).data as { rows: { status: string; extra_waiting: string | null }[] }
    ).rows[0]!;

  const costs = async (id: string) =>
    (
      await db.query(
        "select 1 from public.expense_claim_decisions where claim_id = $1 and cost_entry_id is not null",
        [id],
      )
    ).rowCount;

  it("holds the last approval, above and below the Finance limit", async () => {
    const on = await owner.client.rpc("set_expense_settings", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
      p_finance_limit_kobo: 5_000_000,
    });
    expect(on.error).toBeNull();
    expect(await code(setStep(owner.client, "expense", { role: "hr", kobo: 1_000_000 }))).toBe(
      undefined,
    );
    const musa = await workerLogin(await addWorker());

    // At the size or under: today's steps only.
    const small = await claim(musa, "1000000");
    expect((await decide(staff.manager.client, small, "manager")).data).toEqual({
      status: "approved",
    });

    // Under the Finance limit: the extra approval, then the line manager.
    const mid = await claim(musa, "2000000");
    expect((await read(mid)).extra_waiting).toBe("an HR approver");
    expect(await code(decide(staff.manager.client, mid, "manager"))).toBe("MLXA1");
    expect(await costs(mid)).toBe(0);
    expect(await waiting(staff.hr.client)).toContain(mid);
    expect(await code(extra(staff.hr.client, "expense", mid))).toBeUndefined();
    expect((await read(mid)).status).toBe("waiting_manager");
    expect((await decide(staff.manager.client, mid, "manager")).data).toEqual({
      status: "approved",
    });

    // Above it: line manager, extra, Finance.
    const big = await claim(musa, "9000000");
    expect(await code(extra(staff.hr.client, "expense", big))).toBe("MLXA4");
    expect(await code(decide(staff.manager.client, big, "manager"))).toBeUndefined();
    expect(await code(decide(staff.finance.client, big, "finance"))).toBe("MLXA1");
    expect(await code(decide(owner.client, big, "finance"))).toBe("MLXA1");
    const count = await staff.finance.client.rpc("expense_claims_to_decide", {
      p_organisation_id: owner.orgId,
    });
    expect(count.data).toBe(0);
    await expect(
      db.query(
        `insert into public.expense_claim_decisions
           (organisation_id, claim_id, worker_id, seq, step, decision, business_confirmed, decided_by)
         select organisation_id, id, worker_id, 9, 'finance', 'approved', true, $2
         from public.expense_claims where id = $1`,
        [big, staff.finance.id],
      ),
    ).rejects.toMatchObject({ code: "MLXA1" });
    expect(await code(extra(staff.hr.client, "expense", big))).toBeUndefined();
    expect((await decide(staff.finance.client, big, "finance")).data).toEqual({
      status: "approved",
    });
  });

  it("never lets one person give two steps, and a rejection ends it", async () => {
    expect(
      await code(setStep(owner.client, "expense", { person: membershipOf.finance })),
    ).toBeUndefined();
    const musa = await workerLogin(await addWorker());
    const big = await claim(musa, "9000000");
    expect(await code(decide(staff.manager.client, big, "manager"))).toBeUndefined();
    expect(await code(extra(staff.finance.client, "expense", big))).toBeUndefined();
    expect(await code(decide(staff.finance.client, big, "finance"))).toBe("MLXA2");
    expect(await code(decide(owner.client, big, "finance"))).toBeUndefined();

    const no = await claim(musa, "2000000");
    expect(await code(extra(staff.finance.client, "expense", no, false))).toBeUndefined();
    expect((await read(no)).status).toBe("rejected");
    expect(await code(decide(staff.manager.client, no, "manager"))).toBe("MLEX6");
  });
});
