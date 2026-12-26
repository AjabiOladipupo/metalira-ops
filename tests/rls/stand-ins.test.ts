/**
 * Slice 4.2b, stand-ins (docs/PHASE_12_WAVE_4.md "What 4.2b built"), on the real database: nothing
 * changes with nobody named; a stand-in decides only what the absent manager could, never two steps
 * of one request, never the Finance step, and stops by date or when a role changes. Hours and shift
 * requests are tested in timesheet-approval.test.ts and shift-swaps.test.ts.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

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
const staff = {} as Record<"manager" | "finance" | "hr" | "cover", TestUser>;
const membershipOf = {} as Record<"manager" | "finance" | "hr" | "cover", string>;
let annual: string;
let counter = 0;

async function addWorker() {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `SI-${String(counter).padStart(5, "0")}`,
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
  const email = `rls-si-${randomUUID()}@example.test`;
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

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("si-owner", "Stand In Org");
  for (const [key, role] of [
    ["manager", "line_manager"],
    ["finance", "finance"],
    ["hr", "hr"],
    ["cover", "ops_manager"],
  ] as const) {
    staff[key] = await createTestUser(`si-${key}`);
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

type Who = "manager" | "finance" | "hr" | "cover";

const name = (client: Client, person: Who, days = 10, start = today) =>
  client.rpc("set_stand_in", {
    p_organisation_id: owner.orgId,
    p_membership_id: membershipOf[person],
    p_start: start,
    p_end: addDays(start, days - 1),
  });

async function named(client: Client, person: Who) {
  const { data, error } = await name(client, person);
  expect(error).toBeNull();
  return data as string;
}

const end = (client: Client, id: string) =>
  client.rpc("end_stand_in", { p_organisation_id: owner.orgId, p_id: id });

type Item = { id: string; kind: string; stand_in_id: string; for: string };

async function waitingFor(client: Client): Promise<Item[]> {
  const { data, error } = await client.rpc("stand_in_waiting", { p_organisation_id: owner.orgId });
  expect(error).toBeNull();
  return data as unknown as Item[];
}

const give = (client: Client, standIn: string, kind: string, id: string, approve = true) =>
  client.rpc("stand_in_decide", {
    p_organisation_id: owner.orgId,
    p_stand_in_id: standIn,
    p_kind: kind,
    p_id: id,
    p_approve: approve,
    p_reason: approve ? undefined : "Not this month",
    p_business: true,
  });

const hrNames = async (id: string) =>
  (
    await owner.client.rpc("leave_request_list", {
      p_organisation_id: owner.orgId,
      p_request_id: id,
    })
  ).data![0]!;

async function claim(amount: string) {
  const worker = await addWorker();
  const asker = await workerLogin(worker);
  const receipt = randomUUID();
  await db.query(
    `insert into storage.objects (bucket_id, name, metadata)
     values ('expense-receipts', $1, '{"size": 100, "mimetype": "image/jpeg"}'::jsonb)`,
    [`${owner.orgId}/${receipt}.jpg`],
  );
  const sent = await admin.rpc("submit_expense_claim", {
    p_actor: asker.userId,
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

describe("with nobody named", () => {
  it("changes nothing", async () => {
    const { id } = await leave();
    expect(await waitingFor(staff.cover.client)).toEqual([]);
    expect(await code(hrApprove(staff.cover.client, id))).toBe("42501");
    expect(await code(hrApprove(staff.hr.client, id))).toBeUndefined();
    expect((await hrNames(id)).hr_actor_name ?? "").not.toContain(", for ");
  });
});

describe("naming", () => {
  it("is a manager's own choice of another manager, for up to 30 days, never through Lira", async () => {
    expect(await code(name(staff.hr.client, "hr"))).toBe("MLSN1");
    expect(await code(name(staff.hr.client, "cover", 31))).toBe("MLSN2");
    expect(await code(name(staff.hr.client, "cover", 5, addDays(today, -1)))).toBe("MLSN2");
    const id = await named(staff.hr.client, "cover");
    expect(await code(name(staff.hr.client, "manager"))).toBe("MLSN3");
    expect(await code(end(staff.cover.client, id))).toBe("42501");
    await db.query("begin");
    await db.query("select set_config('metalira.audit_channel', 'lira', true)");
    await expect(
      db.query("select public.end_stand_in($1, $2)", [owner.orgId, id]),
    ).rejects.toMatchObject({ code: "MLSN0" });
    await db.query("rollback");
    expect(await code(end(owner.client, id))).toBeUndefined();
    // Nobody writes the tables directly.
    await expect(
      db.query("update public.stand_ins set end_date = end_date + 1 where id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLSN6" });
  });
});

describe("leave", () => {
  it("is decided for the line manager, shown as such, and one person takes one step", async () => {
    const id = await named(staff.manager.client, "cover");
    const request = await leave({ atHr: false });
    expect(
      await code(
        staff.cover.client.rpc("decide_leave_line_manager", {
          p_organisation_id: owner.orgId,
          p_request_id: request.id,
          p_decision: "approved",
        }),
      ),
    ).toBe("42501");
    expect(await waitingFor(staff.cover.client)).toMatchObject([
      { id: request.id, kind: "leave_line", stand_in_id: id },
    ]);
    // Only the person named.
    expect(await code(give(staff.hr.client, id, "leave_line", request.id))).toBe("42501");
    expect(await code(give(staff.cover.client, id, "leave_line", request.id))).toBeUndefined();
    const row = await hrNames(request.id);
    expect(row.lm_actor_name).toContain(", for ");
    expect(row.status).toBe("pending_hr");
    // The manager it was given for has no HR step to take, and the mark doesn't outlive the call.
    expect(await code(hrApprove(staff.manager.client, request.id))).toBe("42501");
    expect(await code(hrApprove(staff.cover.client, request.id))).toBe("42501");
    expect(await code(hrApprove(staff.hr.client, request.id))).toBeUndefined();
    await end(owner.client, id);
  });

  it("never lets one person take both steps, directly or as a stand-in", async () => {
    // The owner is the absent person: the stand-in has the owner's line and HR steps, one of them.
    const id = await named(owner.client, "cover");
    const worker = await addWorker();
    await db.query("update public.workers set line_manager_membership_id = null where id = $1", [
      worker,
    ]);
    const asker = await workerLogin(worker);
    const asked = await asker.client.rpc("request_leave", {
      p_organisation_id: owner.orgId,
      p_leave_type_id: annual,
      p_start_date: today,
      p_end_date: today,
    });
    expect(asked.error).toBeNull();
    const request = (
      await db.query("select id from public.leave_requests where worker_id = $1", [worker])
    ).rows[0]!.id as string;
    // The first step is the cover's own as an operations manager, so it goes on their own page.
    expect(await code(give(staff.cover.client, id, "leave_line", request))).toBe("MLSN4");
    expect(
      await code(
        staff.cover.client.rpc("decide_leave_line_manager", {
          p_organisation_id: owner.orgId,
          p_request_id: request,
          p_decision: "approved",
        }),
      ),
    ).toBeUndefined();
    expect(await code(give(staff.cover.client, id, "leave_hr", request))).toBe("42501");
    expect(await waitingFor(staff.cover.client)).not.toContainEqual(
      expect.objectContaining({ id: request }),
    );
    await end(owner.client, id);
  });

  it("stops the absent person taking the other step afterwards", async () => {
    const id = await named(owner.client, "cover");
    const worker = await addWorker();
    await db.query("update public.workers set line_manager_membership_id = null where id = $1", [
      worker,
    ]);
    const asker = await workerLogin(worker);
    await asker.client.rpc("request_leave", {
      p_organisation_id: owner.orgId,
      p_leave_type_id: annual,
      p_start_date: today,
      p_end_date: today,
    });
    const request = (
      await db.query("select id from public.leave_requests where worker_id = $1", [worker])
    ).rows[0]!.id as string;
    await owner.client.rpc("decide_leave_line_manager", {
      p_organisation_id: owner.orgId,
      p_request_id: request,
      p_decision: "approved",
    });
    // The owner took step one, so nobody gives HR's "for the owner".
    expect(await code(give(staff.cover.client, id, "leave_hr", request))).toBe("42501");
    await end(owner.client, id);

    const second = await named(owner.client, "cover");
    const other = await leave();
    expect(await code(give(staff.cover.client, second, "leave_hr", other.id))).toBeUndefined();
    expect((await hrNames(other.id)).hr_actor_name).toContain(", for ");
    await end(owner.client, second);
  });

  it("gives the extra approval for the person chosen, who then can't finish it", async () => {
    await owner.client.rpc("set_approval_extra_step", {
      p_organisation_id: owner.orgId,
      p_kind: "leave",
      p_enabled: true,
      p_membership_id: membershipOf.hr,
    });
    const id = await named(staff.hr.client, "cover");
    const request = await leave();
    expect(await code(give(staff.cover.client, id, "extra_leave", request.id))).toBeUndefined();
    expect(await code(hrApprove(staff.hr.client, request.id))).toBe("MLSN5");
    // Bulk approval leaves it out; it doesn't fail.
    const bulk = await staff.hr.client.rpc("bulk_approve_leave", {
      p_organisation_id: owner.orgId,
      p_request_ids: [request.id],
    });
    expect(bulk.error).toBeNull();
    expect((bulk.data as { approved: unknown[] }).approved).toEqual([]);
    expect(await code(hrApprove(owner.client, request.id))).toBeUndefined();
    await owner.client.rpc("set_approval_extra_step", {
      p_organisation_id: owner.orgId,
      p_kind: "leave",
      p_enabled: false,
    });
    await end(owner.client, id);
  });

  it("never takes a first step nobody else could finish", async () => {
    // The only chosen extra approver is the absent line manager, who may take no other step.
    await owner.client.rpc("set_approval_extra_step", {
      p_organisation_id: owner.orgId,
      p_kind: "leave",
      p_enabled: true,
      p_membership_id: membershipOf.manager,
    });
    const id = await named(staff.manager.client, "cover");
    const request = await leave({ atHr: false });
    expect(await code(give(staff.cover.client, id, "leave_line", request.id))).toBe("MLSN8");
    expect((await hrNames(request.id)).status).toBe("pending_line_manager");
    // Declining needs nobody after.
    const declined = await give(staff.cover.client, id, "leave_line", request.id, false);
    expect(declined.error).toBeNull();
    expect(declined.data).toMatchObject({ result: { status: "declined" } });
    await owner.client.rpc("set_approval_extra_step", {
      p_organisation_id: owner.orgId,
      p_kind: "leave",
      p_enabled: false,
    });
    await end(owner.client, id);
  });

  it("ends by date, and for good when either role changes or a branch limit is set", async () => {
    const request = await leave();
    // A record that ran last month.
    const past = (
      await db.query(
        `insert into public.stand_ins
           (organisation_id, principal_membership_id, principal_user_id, principal_name,
            stand_in_membership_id, stand_in_user_id, stand_in_name, start_date, end_date)
         values ($1, $2, $3, 'HR', $4, $5, 'Cover', $6, $7) returning id`,
        [
          owner.orgId,
          membershipOf.hr,
          staff.hr.id,
          membershipOf.cover,
          staff.cover.id,
          addDays(today, -20),
          addDays(today, -1),
        ],
      )
    ).rows[0]!.id as string;
    expect(await code(give(staff.cover.client, past, "leave_hr", request.id))).toBe("MLSN7");

    for (const person of ["hr", "cover"] as const) {
      const id = await named(staff.hr.client, "cover");
      await db.query(
        "update public.memberships set branch_limited = true where id = $1 and role = 'ops_manager'",
        [membershipOf.cover],
      );
      await db.query("update public.memberships set branch_limited = false where id = $1", [
        membershipOf.cover,
      ]);
      expect(await code(give(staff.cover.client, id, "leave_hr", request.id))).toBe("MLSN7");
      const again = await named(staff.hr.client, "cover");
      const role = person === "hr" ? "hr" : "ops_manager";
      await db.query("update public.memberships set role = 'admin' where id = $1", [
        membershipOf[person],
      ]);
      await db.query("update public.memberships set role = $2 where id = $1", [
        membershipOf[person],
        role,
      ]);
      // The role is back; the record stays ended.
      expect(await code(give(staff.cover.client, again, "leave_hr", request.id))).toBe("MLSN7");
    }
  });
});

describe("a step given through a stand-in", () => {
  const step = (role: string | null) =>
    owner.client.rpc("set_approval_extra_step", {
      p_organisation_id: owner.orgId,
      p_kind: "leave",
      p_enabled: role !== null,
      p_role: role ?? undefined,
    });
  const barred = async (client: Client, id: string) =>
    (
      await client.rpc("approvals_barred", {
        p_organisation_id: owner.orgId,
        p_kind: "leave",
        p_ids: [id],
      })
    ).data;

  it("counts for both people, so an owner steps in when the only chosen approver is one of them", async () => {
    const more = {} as Record<"ops" | "admin", TestUser>;
    for (const [key, role] of [
      ["ops", "ops_manager"],
      ["admin", "admin"],
    ] as const) {
      more[key] = await createTestUser(`si-more-${key}`);
      const { error } = await insertMembership(admin, {
        organisation_id: owner.orgId,
        user_id: more[key].id,
        role,
      });
      expect(error).toBeNull();
    }
    expect((await step("ops_manager")).error).toBeNull();
    const id = await named(staff.cover.client, "hr");
    const worker = await addWorker();
    await db.query("update public.workers set line_manager_membership_id = null where id = $1", [
      worker,
    ]);
    const asker = await workerLogin(worker);
    const asked = await asker.client.rpc("request_leave", {
      p_organisation_id: owner.orgId,
      p_leave_type_id: annual,
      p_start_date: today,
      p_end_date: today,
    });
    expect(asked.error).toBeNull();
    const request = (
      await db.query("select id from public.leave_requests where worker_id = $1", [worker])
    ).rows[0]!.id as string;
    expect(await code(give(staff.hr.client, id, "leave_line", request))).toBeUndefined();
    // Both are told they can't approve again; nobody else is.
    expect(await barred(staff.cover.client, request)).toEqual([request]);
    expect(await barred(staff.hr.client, request)).toEqual([request]);
    expect(await barred(owner.client, request)).toEqual([]);
    // The other operations manager leaves the role: only the absent person is left.
    await db.query(
      "update public.memberships set role = 'finance' where organisation_id = $1 and user_id = $2",
      [owner.orgId, more.ops.id],
    );
    const extra = (client: Client) =>
      client.rpc("decide_extra_approval", {
        p_organisation_id: owner.orgId,
        p_kind: "leave",
        p_id: request,
        p_approve: true,
      });
    expect(await code(extra(staff.cover.client))).toBeDefined();
    expect(await code(extra(owner.client))).toBeUndefined();
    await end(owner.client, id);
    await step(null);
    await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
      owner.orgId,
      more.admin.id,
    ]);
  });

  it("shows a stand-in who must approve first", async () => {
    await owner.client.rpc("set_approval_extra_step", {
      p_organisation_id: owner.orgId,
      p_kind: "leave",
      p_enabled: true,
      p_membership_id: membershipOf.manager,
    });
    const id = await named(staff.hr.client, "cover");
    const request = await leave({ atHr: false });
    await staff.manager.client.rpc("decide_leave_line_manager", {
      p_organisation_id: owner.orgId,
      p_request_id: request.id,
      p_decision: "approved",
    });
    const items = (await waitingFor(staff.cover.client)) as { id: string; waiting_for?: string }[];
    expect(items.find((i) => i.id === request.id)?.waiting_for).toBeTruthy();
    await owner.client.rpc("set_approval_extra_step", {
      p_organisation_id: owner.orgId,
      p_kind: "leave",
      p_enabled: false,
    });
    await end(owner.client, id);
  });
});

describe("expense claims", () => {
  const extraStep = (membershipId: string | null) =>
    owner.client.rpc("set_approval_extra_step", {
      p_organisation_id: owner.orgId,
      p_kind: "expense",
      p_enabled: membershipId !== null,
      p_membership_id: membershipId ?? undefined,
    });

  it("takes the line manager's step only, never Finance", async () => {
    const on = await owner.client.rpc("set_expense_settings", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
      p_finance_limit_kobo: 5_000_000,
    });
    expect(on.error).toBeNull();
    const small = await claim("200000");
    const big = await claim("9000000");

    const fromManager = await named(staff.manager.client, "cover");
    expect(
      (
        await staff.cover.client.rpc("stand_in_receipt_path", {
          p_organisation_id: owner.orgId,
          p_stand_in_id: fromManager,
          p_claim_id: small,
        })
      ).data,
    ).toContain(owner.orgId);
    expect(await code(give(staff.cover.client, fromManager, "claim", small))).toBeUndefined();
    expect(await code(give(staff.cover.client, fromManager, "claim", big))).toBeUndefined();
    const shown = await owner.client.rpc("expense_claims_list", {
      p_organisation_id: owner.orgId,
      p_claim_id: big,
    });
    expect((shown.data as { rows: { stand_in: string }[] }).rows[0]!.stand_in).toContain(", for ");
    await end(owner.client, fromManager);

    // A Finance person's stand-in gets no Finance step.
    const fromFinance = await named(staff.finance.client, "cover");
    expect(await code(give(staff.cover.client, fromFinance, "claim", big))).toBe("42501");
    expect(
      await code(
        staff.cover.client.rpc("decide_expense_claim", {
          p_organisation_id: owner.orgId,
          p_claim_id: big,
          p_step: "finance",
          p_approve: true,
          p_business: true,
        }),
      ),
    ).toBeDefined();
    await end(owner.client, fromFinance);
  });

  it("rejects a claim, gives the extra step, and shows nothing once it has moved on", async () => {
    const fromManager = await named(staff.manager.client, "cover");
    const no = await claim("100000");
    const rejected = await give(staff.cover.client, fromManager, "claim", no, false);
    expect(rejected.data).toMatchObject({ result: { status: "rejected" } });
    await end(owner.client, fromManager);

    expect((await extraStep(membershipOf.hr)).error).toBeNull();
    const fromHr = await named(staff.hr.client, "cover");
    const receipt = (id: string) =>
      staff.cover.client.rpc("stand_in_receipt_path", {
        p_organisation_id: owner.orgId,
        p_stand_in_id: fromHr,
        p_claim_id: id,
      });
    const yes = await claim("100000");
    expect((await receipt(yes)).data).toContain(owner.orgId);
    const extra = await give(staff.cover.client, fromHr, "extra_expense", yes);
    expect(extra.error).toBeNull();
    expect(extra.data).toMatchObject({ result: { status: "waiting_manager" } });
    // Given: the receipt closes with it.
    expect((await receipt(yes)).error?.code).toBe("P0002");

    // Rejected by someone else before the stand-in looked: closed too.
    const gone = await claim("100000");
    expect((await receipt(gone)).error).toBeNull();
    const by = await staff.manager.client.rpc("decide_expense_claim", {
      p_organisation_id: owner.orgId,
      p_claim_id: gone,
      p_step: "manager",
      p_approve: false,
      p_reason: "Not a work trip",
    });
    expect(by.error).toBeNull();
    expect((await receipt(gone)).error?.code).toBe("P0002");
    await end(owner.client, fromHr);
    await extraStep(null);
  });

  it("never takes the manager's step when nobody could give the rest", async () => {
    expect((await extraStep(membershipOf.manager)).error).toBeNull();
    const big = await claim("9000000");
    const fromManager = await named(staff.manager.client, "cover");
    expect(await code(give(staff.cover.client, fromManager, "claim", big))).toBe("MLSN8");
    await end(owner.client, fromManager);
    await extraStep(null);
  });
});
