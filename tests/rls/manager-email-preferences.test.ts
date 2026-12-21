/**
 * Slice 11.14 (docs/PHASE_11.md "11.14"), against the real database (migration
 * 20261224110000_manager_email_preferences):
 * - manager_email_preferences: a person reads only their own rows, nobody writes the table
 *   directly (only set_daily_email), the history is insert-only for everyone (the table owner
 *   included, MLEM2) and can't be truncated, and every row is audited.
 * - set_daily_email: any manager of the company sets their own switch; a worker, a stranger and
 *   another company's owner are refused (MLEM1); never through Lira (MLEM0); a call that changes
 *   nothing adds no row; no row means on; the latest row wins.
 * - daily_digest_facts: callable only with the secret key (not by a signed-in member or anon);
 *   `{}` for anyone who isn't a manager of that company; only the keys asked for; and its counts
 *   equal what the manager reads under their own session (timesheet days for an owner, who
 *   decides everyone's but their own, and for a line manager, who decides their reportees'; leave
 *   at step 1).
 * - Review fixes: a suspended company gets `{}` (M2); the probations count follows the old
 *   reminder's recipients, probation by probation, among the managers the server says can see
 *   People (M3); claim_daily_digest_email is the secret key's only, asks without writing, records
 *   once a reference, has its own ceilings (60 a company, a platform ceiling across companies, M-1) and is outside the shared caps (M1).
 * - The spec: a manager switches it through `mutate()`'s checks; a worker's role is refused.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { probationEndDate } from "@/lib/probation";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { setDailyEmailSpec } from "@/server/home/email-preference";
import type { Database } from "@/types/db";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;
let counter = 0;

const setEmail = (user: TestUser, orgId: string, on: boolean) =>
  user.client.rpc("set_daily_email", { p_organisation_id: orgId, p_on: on });

async function member(orgId: string, role: Role, workerId?: string): Promise<TestUser> {
  const user = await createTestUser(`mep-${role}-${++counter}`);
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
    worker_id: workerId ?? null,
  });
  expect(error).toBeNull();
  return user;
}

async function worker(orgId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `ME-${String(++counter).padStart(4, "0")}-${randomUUID().slice(0, 4)}`,
      first_name: "Ada",
      last_name: `Obi ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...extra,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function membershipId(orgId: string, userId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "select id from public.memberships where organisation_id = $1 and user_id = $2",
    [orgId, userId],
  );
  return rows[0]!.id;
}

async function rows(orgId: string, userId: string): Promise<boolean[]> {
  const { rows: found } = await db.query<{ daily_email: boolean }>(
    `select daily_email from public.manager_email_preferences
     where organisation_id = $1 and user_id = $2 order by set_at, id`,
    [orgId, userId],
  );
  return found.map((r) => r.daily_email);
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
}, 60_000);

afterAll(async () => {
  await db?.end();
});

describe("set_daily_email", () => {
  it("lets every manager kind switch their own, and starts as on", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Email Co");
    for (const role of ["admin", "hr", "finance", "ops_manager", "line_manager"] as Role[]) {
      const user = await member(owner.orgId, role);
      expect(await rows(owner.orgId, user.id), role).toEqual([]);
      // No row means on: asking for on changes nothing and adds no row.
      const same = await setEmail(user, owner.orgId, true);
      expect(same.error, role).toBeNull();
      expect(same.data).toEqual({ daily_email: true, changed: false });
      expect(await rows(owner.orgId, user.id), role).toEqual([]);
      const off = await setEmail(user, owner.orgId, false);
      expect(off.data).toEqual({ daily_email: false, changed: true });
      expect(await rows(owner.orgId, user.id), role).toEqual([false]);
    }
    const ownerOff = await setEmail(owner, owner.orgId, false);
    expect(ownerOff.data).toEqual({ daily_email: false, changed: true });
  });

  it("keeps the history and the latest row wins; asking for the same again adds no row", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "History Co");
    expect((await setEmail(owner, owner.orgId, false)).data).toMatchObject({ changed: true });
    expect((await setEmail(owner, owner.orgId, false)).data).toMatchObject({ changed: false });
    expect((await setEmail(owner, owner.orgId, true)).data).toMatchObject({ changed: true });
    expect((await setEmail(owner, owner.orgId, true)).data).toMatchObject({ changed: false });
    expect(await rows(owner.orgId, owner.id)).toEqual([false, true]);
  });

  it("is refused to a worker, a stranger and another company's owner", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Refuse Co");
    const other = await createTenantUser(`mep-other-${++counter}`, "Other Co");
    const workerLogin = await member(owner.orgId, "worker", await worker(owner.orgId));
    const stranger = await createTestUser(`mep-stranger-${++counter}`);
    for (const [who, user] of [
      ["worker", workerLogin],
      ["stranger", stranger],
      ["other owner", other],
    ] as const) {
      expect((await setEmail(user, owner.orgId, false)).error?.code, who).toBe("MLEM1");
    }
    expect(await rows(owner.orgId, workerLogin.id)).toEqual([]);
    expect(await rows(owner.orgId, other.id)).toEqual([]);
  });

  it("is never done through Lira (MLEM0)", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Lira Co");
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query("select public.set_daily_email($1, false)", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLEM0" });
    } finally {
      await db.query("rollback");
    }
    expect(await rows(owner.orgId, owner.id)).toEqual([]);
  });

  it("is audited as one row each time it changes", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Audit Co");
    await setEmail(owner, owner.orgId, false);
    const { rows: log } = await db.query<{ action: string; actor_id: string | null }>(
      `select action, actor_id from public.audit_log
       where organisation_id = $1 and entity = 'manager_email_preferences'`,
      [owner.orgId],
    );
    expect(log).toEqual([{ action: "manager_email_preferences.insert", actor_id: owner.id }]);
  });
});

describe("manager_email_preferences", () => {
  it("is read only by the person it belongs to, and never across companies", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Read Co");
    const hr = await member(owner.orgId, "hr");
    const stranger = await createTenantUser(`mep-stranger-${++counter}`, "Stranger Co");
    await setEmail(owner, owner.orgId, false);
    await setEmail(hr, owner.orgId, false);
    const mine = await owner.client.from("manager_email_preferences").select("user_id");
    expect(mine.data).toEqual([{ user_id: owner.id }]);
    const theirs = await hr.client.from("manager_email_preferences").select("user_id");
    expect(theirs.data).toEqual([{ user_id: hr.id }]);
    const nothing = await stranger.client
      .from("manager_email_preferences")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(nothing.data ?? []).toEqual([]);
    expect((await anonClient().from("manager_email_preferences").select("id")).data ?? []).toEqual(
      [],
    );
  });

  it("is kept: no member writes it, and even the table owner can't change it", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Kept Co");
    await setEmail(owner, owner.orgId, false);
    const insert = await owner.client
      .from("manager_email_preferences")
      .insert({ organisation_id: owner.orgId, user_id: owner.id, daily_email: true } as never);
    expect(insert.error).not.toBeNull();
    const update = await owner.client
      .from("manager_email_preferences")
      .update({ daily_email: true } as never)
      .eq("organisation_id", owner.orgId);
    expect(update.error).not.toBeNull();
    await expect(
      db.query(
        "update public.manager_email_preferences set daily_email = true where organisation_id = $1",
        [owner.orgId],
      ),
    ).rejects.toMatchObject({ code: "MLEM2" });
    await expect(
      db.query("delete from public.manager_email_preferences where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLEM2" });
    await expect(db.query("truncate public.manager_email_preferences")).rejects.toMatchObject({
      code: "MLTRN",
    });
    expect(await rows(owner.orgId, owner.id)).toEqual([false]);
  });
});

describe("the spec", () => {
  it("switches the manager's own setting through mutate()'s checks", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Spec Co");
    const ctx = {
      supabase: owner.client,
      userId: owner.id,
      organisationId: owner.orgId,
      role: "owner" as Role,
    };
    expect(await runMutation(ctx, setDailyEmailSpec, { on: "off" })).toEqual({
      dailyEmail: false,
      changed: true,
    });
    expect(await runMutation(ctx, setDailyEmailSpec, { on: "off" })).toEqual({
      dailyEmail: false,
      changed: false,
    });
    expect(await runMutation(ctx, setDailyEmailSpec, { on: "on" })).toMatchObject({
      dailyEmail: true,
    });
    await expect(runMutation(ctx, setDailyEmailSpec, { on: "maybe" })).rejects.toMatchObject({
      code: "invalid",
    });
  });

  it("refuses a worker's role before it reaches the database, and the database refuses a worker login", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Worker Co");
    const workerLogin = await member(owner.orgId, "worker", await worker(owner.orgId));
    await expect(
      runMutation(
        {
          supabase: workerLogin.client,
          userId: workerLogin.id,
          organisationId: owner.orgId,
          role: "worker",
        },
        setDailyEmailSpec,
        { on: "off" },
      ),
    ).rejects.toBeInstanceOf(MutationError);
    // A worker's login reaching the database directly (a manager role claimed in the app) is
    // refused by the function itself.
    await expect(
      runMutation(
        {
          supabase: workerLogin.client,
          userId: workerLogin.id,
          organisationId: owner.orgId,
          role: "owner",
        },
        setDailyEmailSpec,
        { on: "off" },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(await rows(owner.orgId, workerLogin.id)).toEqual([]);
  });
});

/** The keys a test asks for. */
const KEYS = ["timesheets", "leave", "manager_invites", "pay_runs", "probations"];

const facts = (orgId: string, userId: string, over: Record<string, unknown> = {}) =>
  admin.rpc("daily_digest_facts", {
    p_organisation_id: orgId,
    p_user_id: userId,
    p_keys: KEYS,
    p_decides_all: false,
    p_prev_from: "2026-11-20",
    p_prev_to: "2026-12-19",
    p_cur_from: "2026-12-20",
    p_cur_to: "2026-12-20",
    ...over,
  } as never);

describe("daily_digest_facts: who may call it and for whom", () => {
  it("is for the secret key only", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Facts Co");
    const args = {
      p_organisation_id: owner.orgId,
      p_user_id: owner.id,
      p_keys: KEYS,
      p_decides_all: true,
      p_prev_from: "2026-11-20",
      p_prev_to: "2026-12-19",
      p_cur_from: "2026-12-20",
      p_cur_to: "2026-12-20",
    };
    expect((await owner.client.rpc("daily_digest_facts", args)).error).not.toBeNull();
    expect((await anonClient().rpc("daily_digest_facts", args)).error).not.toBeNull();
    const { rows: priv } = await db.query<{ authed: boolean; anon: boolean; service: boolean }>(
      `select has_function_privilege('authenticated', 'private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])', 'execute') as authed,
              has_function_privilege('anon', 'private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])', 'execute') as anon,
              has_function_privilege('service_role', 'private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])', 'execute') as service`,
    );
    expect(priv[0]).toEqual({ authed: false, anon: false, service: true });
    expect((await facts(owner.orgId, owner.id)).error).toBeNull();
  });

  it("answers nothing for a worker login, a stranger, another company's manager and an unknown company", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Nothing Co");
    const other = await createTenantUser(`mep-other-${++counter}`, "Elsewhere Co");
    const workerLogin = await member(owner.orgId, "worker", await worker(owner.orgId));
    const stranger = await createTestUser(`mep-stranger-${++counter}`);
    for (const [who, orgId, userId] of [
      ["worker", owner.orgId, workerLogin.id],
      ["stranger", owner.orgId, stranger.id],
      ["other company's owner", owner.orgId, other.id],
      ["unknown company", randomUUID(), owner.id],
    ] as const) {
      const got = await facts(orgId, userId);
      expect(got.error, who).toBeNull();
      expect(got.data, who).toEqual({});
    }
  });

  it("works out only the keys it is asked for", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Keys Co");
    const got = await facts(owner.orgId, owner.id, { p_keys: ["manager_invites"] });
    expect(Object.keys(got.data as object)).toEqual(["manager_invites"]);
    const none = await facts(owner.orgId, owner.id, { p_keys: [] });
    expect(none.data).toEqual({});
  });
});

describe("daily_digest_facts: the same counts as the manager's own session", () => {
  let owner: TenantUser;
  let lm: TestUser;
  let hr: TestUser;
  let ops: TestUser;
  let opsWorker: string;
  let reportee: string;
  let stranger: string;
  let annual: string;

  async function line(workerId: string, workDate: string) {
    await db.query("begin");
    try {
      const punch = await db.query<{ id: string }>(
        `insert into public.punches (
           organisation_id, worker_id, kind, recorded_by_user, client_event_id, device_time,
           recorded_at, received_at, time_source, clock_drift_seconds, geofence_result, flags, payload_hash
         ) values ($1, $2, 'in', $3, $4::uuid, $5::timestamptz, $5::timestamptz, $5::timestamptz,
           'elapsed', 0, 'unknown', array['no_shift'], md5($4::uuid::text))
         returning id`,
        [owner.orgId, workerId, owner.id, randomUUID(), `${workDate}T07:00:00Z`],
      );
      const found = await db.query<{ id: string }>(
        "select id from public.timesheets where organisation_id = $1 and worker_id = $2 limit 1",
        [owner.orgId, workerId],
      );
      const sheetId =
        found.rows[0]?.id ??
        (
          await db.query<{ id: string }>(
            `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
             values ($1, $2, '2026-11-20', '2026-12-19') returning id`,
            [owner.orgId, workerId],
          )
        ).rows[0]!.id;
      await db.query(
        `insert into public.timesheet_lines (
           organisation_id, timesheet_id, worker_id, work_date, no_shift_punch_id, in_punch_id, exceptions
         ) values ($1, $2, $3, $4, $5, $5, array['no_shift', 'no_clock_out'])`,
        [owner.orgId, sheetId, workerId, workDate, punch.rows[0]!.id],
      );
      await db.query("commit");
    } catch (e) {
      await db.query("rollback");
      throw e;
    }
  }

  beforeAll(async () => {
    owner = await createTenantUser(`mep-owner-${++counter}`, "Parity Co");
    // An operations manager with a worker record of their own: they decide everyone's days but
    // their own.
    opsWorker = await worker(owner.orgId);
    ops = await member(owner.orgId, "ops_manager", opsWorker);
    lm = await member(owner.orgId, "line_manager");
    hr = await member(owner.orgId, "hr");
    const lmMembership = await membershipId(owner.orgId, lm.id);
    reportee = await worker(owner.orgId, { line_manager_membership_id: lmMembership });
    stranger = await worker(owner.orgId);

    // Open timesheet days: two for the reportee, one for the stranger, one for the ops manager.
    await line(reportee, "2026-12-01");
    await line(reportee, "2026-12-02");
    await line(stranger, "2026-12-01");
    await line(opsWorker, "2026-12-01");

    const preset = await owner.client.rpc("apply_leave_preset", {
      p_organisation_id: owner.orgId,
      p_preset: "B",
    });
    expect(preset.error).toBeNull();
    const types = await admin
      .from("leave_types")
      .select("id, code")
      .eq("organisation_id", owner.orgId);
    annual = types.data!.find((t) => t.code === "annual")!.id;
    // Leave at step 1: the reportee's (their line manager decides), a worker with no line manager
    // (an owner, admin or ops manager decides) and the ops manager's own (nobody decides their own).
    for (const w of [reportee, stranger, opsWorker]) {
      await db.query(
        `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
           start_date, end_date, days)
         values ($1, $2, $3, 2027, '2027-03-01', '2027-03-01', 1)`,
        [owner.orgId, w, annual],
      );
    }
  }, 120_000);

  const sessionTimesheetDays = async (user: TestUser, decidesAll: boolean, own?: string) => {
    let query = user.client
      .from("timesheet_lines")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", owner.orgId)
      .in("status", ["pending", "disputed"])
      .gte("work_date", "2026-11-20")
      .lte("work_date", "2026-12-19");
    if (decidesAll) {
      if (own) query = query.neq("worker_id", own);
    } else {
      const mine = await user.client.rpc("my_reportees", { p_organisation_id: owner.orgId });
      query = query.in(
        "worker_id",
        (mine.data ?? []).map((r) => r.id),
      );
    }
    const { count, error } = await query;
    expect(error).toBeNull();
    return count ?? 0;
  };

  const timesheetFacts = async (user: TestUser, decidesAll: boolean) =>
    (await facts(owner.orgId, user.id, { p_decides_all: decidesAll, p_keys: ["timesheets"] }))
      .data as Record<string, number>;

  it("counts timesheet days: everyone's for an owner, all but their own for an ops manager, reportees' for a line manager", async () => {
    const asOwner = await timesheetFacts(owner, true);
    expect(asOwner.timesheets_last).toBe(await sessionTimesheetDays(owner, true));
    expect(asOwner.timesheets_last).toBe(4);
    const asOps = await timesheetFacts(ops, true);
    expect(asOps.timesheets_last).toBe(await sessionTimesheetDays(ops, true, opsWorker));
    expect(asOps.timesheets_last).toBe(3);
    const asLm = await timesheetFacts(lm, false);
    expect(asLm.timesheets_last).toBe(await sessionTimesheetDays(lm, false));
    expect(asLm.timesheets_last).toBe(2);
    // The current period's range is separate.
    expect(asLm.timesheets_this).toBe(0);
  });

  it("counts leave at the step the person decides, as leave_request_list says", async () => {
    const counts: Record<string, number> = {};
    for (const [who, user] of [
      ["owner", owner],
      ["ops", ops],
      ["line manager", lm],
      ["hr", hr],
    ] as const) {
      const list = await user.client.rpc("leave_request_list", { p_organisation_id: owner.orgId });
      expect(list.error, who).toBeNull();
      const expected = (list.data ?? []).filter(
        (r) => r.can_decide_step1 || r.can_decide_step2,
      ).length;
      const got = (await facts(owner.orgId, user.id, { p_keys: ["leave"] })).data as Record<
        string,
        number
      >;
      expect(got.leave, who).toBe(expected);
      counts[who] = got.leave!;
    }
    // Spelled out: the line manager decides the reportee's; the owner the two with no line
    // manager; the ops manager the unmanaged worker's, never their own; HR decides step 2 only,
    // and none is waiting.
    expect(counts).toEqual({ owner: 2, ops: 1, "line manager": 1, hr: 0 });
  });
});

describe("daily_digest_facts: a company on hold gets nothing (review M2)", () => {
  it("answers {} while suspended and counts again when lifted", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Held Co");
    const placer = await createTestUser(`mep-placer-${++counter}`);
    const before = await facts(owner.orgId, owner.id, { p_keys: ["manager_invites"] });
    expect(before.data).toEqual({ manager_invites: 0 });
    const hold = await db.query<{ id: string }>(
      `insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by)
       values ($1, 'suspend', 'Test hold', $2) returning id`,
      [owner.orgId, placer.id],
    );
    try {
      expect((await facts(owner.orgId, owner.id, { p_keys: ["manager_invites"] })).data).toEqual(
        {},
      );
    } finally {
      await db.query(
        `update private.platform_company_holds set lifted_at = now(), lifted_by = $2, lift_reason = 'Test clean-up'
         where id = $1`,
        [hold.rows[0]!.id, placer.id],
      );
    }
    expect((await facts(owner.orgId, owner.id, { p_keys: ["manager_invites"] })).data).toEqual({
      manager_invites: 0,
    });
  });
});

describe("daily_digest_facts: probations follow the old reminder's recipients (review M3)", () => {
  let owner: TenantUser;
  let hr: TestUser;
  let hrWorker: string;
  let ordinary: string;

  const lapsedStart = addDays(lagosToday(), -95);

  async function probationFor(orgId: string, workerId: string) {
    const policy = await admin
      .from("probation_policies")
      .select("id")
      .eq("organisation_id", orgId)
      .eq("preset", "three_months")
      .single();
    const seeded = await admin.from("worker_probations").insert({
      organisation_id: orgId,
      worker_id: workerId,
      policy_id: policy.data!.id,
      months: 3,
      starts_on: lapsedStart,
      ends_on: probationEndDate(lapsedStart, 3),
    });
    expect(seeded.error).toBeNull();
  }

  const count = async (userId: string, viewers: string[]) =>
    (
      (
        await facts(owner.orgId, userId, {
          p_keys: ["probations"],
          p_people_viewers: viewers,
        })
      ).data as Record<string, number>
    ).probations;

  beforeAll(async () => {
    owner = await createTenantUser(`mep-owner-${++counter}`, "Probation Co");
    const set = await owner.client.rpc("set_probation_policy", {
      p_organisation_id: owner.orgId,
      p_preset: "three_months",
      p_effective_from: lagosToday(),
    });
    expect(set.error).toBeNull();
    hrWorker = await worker(owner.orgId, { start_date: lapsedStart });
    hr = await member(owner.orgId, "hr", hrWorker);
    ordinary = await worker(owner.orgId, { start_date: lapsedStart });
    await probationFor(owner.orgId, hrWorker);
    await probationFor(owner.orgId, ordinary);
  }, 120_000);

  it("counts a probation for HR, and for the owner only where HR is the employee", async () => {
    // Both can see People: HR gets the ordinary worker's probation (not their own); with the
    // only HR being the employee, the owner gets that one and not the ordinary worker's.
    expect(await count(hr.id, [owner.id, hr.id])).toBe(1);
    expect(await count(owner.id, [owner.id, hr.id])).toBe(1);
  });

  it("counts everything for the owner when the HR can't see People (their role hides it)", async () => {
    // The server leaves HR out of the viewers: the old pick went to the owners.
    expect(await count(hr.id, [owner.id])).toBe(0);
    expect(await count(owner.id, [owner.id])).toBe(2);
  });

  it("counts nothing for a manager the server didn't list, and nothing without a list", async () => {
    expect(await count(owner.id, [])).toBe(0);
    const none = await facts(owner.orgId, owner.id, { p_keys: ["probations"] });
    expect(none.data).toEqual({ probations: 0 });
  });
});

describe("claim_daily_digest_email: the morning email's own claim (review M1)", () => {
  const claim = (orgId: string, ref: string, record: boolean, platformCap = 5000) =>
    admin.rpc("claim_daily_digest_email", {
      p_organisation_id: orgId,
      p_ref_id: ref,
      p_record: record,
      p_platform_cap: platformCap,
    });
  const recorded = async (ref: string) =>
    (
      await db.query<{ n: string }>(
        "select count(*)::text as n from public.manager_emails where kind = 'daily_digest' and ref_id = $1",
        [ref],
      )
    ).rows[0]!.n;

  it("is for the secret key only", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Claim Co");
    const args = {
      p_organisation_id: owner.orgId,
      p_ref_id: randomUUID(),
      p_record: false,
      p_platform_cap: 40,
    };
    expect((await owner.client.rpc("claim_daily_digest_email", args)).error).not.toBeNull();
    expect((await anonClient().rpc("claim_daily_digest_email", args)).error).not.toBeNull();
  });

  it("asks without writing, records once, and refuses a reference used already", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Claim Once Co");
    const ref = randomUUID();
    expect((await claim(owner.orgId, ref, false)).data).toBe(true);
    expect(await recorded(ref)).toBe("0");
    expect((await claim(owner.orgId, ref, true)).data).toBe(true);
    expect(await recorded(ref)).toBe("1");
    expect((await claim(owner.orgId, ref, false)).data).toBe(false);
    expect((await claim(owner.orgId, ref, true)).data).toBe(false);
    expect(await recorded(ref)).toBe("1");
  });

  it("refuses an unknown company and has a ceiling of 60 a company in 24 hours", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Claim Cap Co");
    const other = await createTenantUser(`mep-owner-${++counter}`, "Claim Cap Other Co");
    expect((await claim(randomUUID(), randomUUID(), false)).data).toBe(false);
    await db.query(
      `insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
       select $1, 'daily_digest', gen_random_uuid(), 1 from generate_series(1, 59)`,
      [owner.orgId],
    );
    expect((await claim(owner.orgId, randomUUID(), true)).data).toBe(true);
    // 60 recorded: the next is refused, another company's is not.
    expect((await claim(owner.orgId, randomUUID(), false)).data).toBe(false);
    expect((await claim(other.orgId, randomUUID(), false)).data).toBe(true);
  });

  it("has a platform ceiling across companies, clamped, and apart from the shared caps (re-review M-1)", async () => {
    const one = await createTenantUser(`mep-owner-${++counter}`, "Platform Cap One Co");
    const two = await createTenantUser(`mep-owner-${++counter}`, "Platform Cap Two Co");
    const total = async () =>
      Number(
        (
          await db.query<{ n: string }>(
            `select coalesce(sum(recipients), 0)::text as n from public.manager_emails
             where kind = 'daily_digest' and created_at > now() - interval '24 hours'`,
          )
        ).rows[0]!.n,
      );
    const before = await total();
    // A ceiling of exactly what exists now plus two: two companies share it.
    const cap = before + 2;
    expect((await claim(one.orgId, randomUUID(), true, cap)).data).toBe(true);
    expect((await claim(two.orgId, randomUUID(), true, cap)).data).toBe(true);
    // The ceiling is reached: neither company gets another, though each is far below its own 60.
    expect((await claim(one.orgId, randomUUID(), false, cap)).data).toBe(false);
    expect((await claim(two.orgId, randomUUID(), true, cap)).data).toBe(false);
    expect(await total()).toBe(cap);
    // A zero ceiling refuses everything; a huge one is accepted (and clamped, below).
    expect((await claim(one.orgId, randomUUID(), false, 0)).data).toBe(false);
    expect((await claim(one.orgId, randomUUID(), false, 2_000_000_000)).data).toBe(true);
    // The clamp: with 5000 digests recorded in 24 hours (rolled back after), even an enormous
    // ceiling refuses, so a mis-set value can't switch the limit off.
    await db.query("begin");
    try {
      await db.query(
        `insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
         select $1, 'daily_digest', gen_random_uuid(), 1 from generate_series(1, 5000)`,
        [two.orgId],
      );
      const clamped = await db.query<{ granted: boolean }>(
        "select private.claim_daily_digest_email($1, gen_random_uuid(), false, 2000000000) as granted",
        [one.orgId],
      );
      expect(clamped.rows[0]!.granted).toBe(false);
    } finally {
      await db.query("rollback");
    }
    // A null ceiling is refused outright.
    const nullCap = await admin.rpc("claim_daily_digest_email", {
      p_organisation_id: one.orgId,
      p_ref_id: randomUUID(),
      p_record: false,
      p_platform_cap: null as unknown as number,
    });
    expect(nullCap.error).not.toBeNull();
  });

  it("is outside the shared caps in both directions", async () => {
    const owner = await createTenantUser(`mep-owner-${++counter}`, "Claim Shared Co");
    // Everything here runs in one transaction that is rolled back: the shared caps are counted
    // across every company, so rows left behind would count against other test files' claims
    // (the inbox caps test measures only inbox rows and a 30-row leave batch would break it).
    await db.query("begin");
    try {
      const shared = async () =>
        (
          await db.query<{ company: number; overall: number }>(
            "select company, overall from private.emails_sent_24h($1::uuid)",
            [owner.orgId],
          )
        ).rows[0]!;
      const before = await shared();
      // Digest emails don't count against the shared caps...
      await db.query(
        `insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
         select $1::uuid, 'daily_digest', gen_random_uuid(), 1 from generate_series(1, 25)`,
        [owner.orgId],
      );
      expect(await shared()).toEqual(before);
      // ...and a company at the shared per-company cap still gets its morning email.
      await db.query(
        `insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
         select $1::uuid, 'leave_line_manager', gen_random_uuid(), 1 from generate_series(1, 30)`,
        [owner.orgId],
      );
      const sharedClaim = await db.query<{ granted: boolean }>(
        `select private.claim_manager_email($1::uuid, 'leave_hr', gen_random_uuid(), 1, 30, 100000)
           as granted`,
        [owner.orgId],
      );
      expect(sharedClaim.rows[0]!.granted).toBe(false);
      const digest = await db.query<{ granted: boolean }>(
        "select private.claim_daily_digest_email($1::uuid, gen_random_uuid(), true, 5000) as granted",
        [owner.orgId],
      );
      expect(digest.rows[0]!.granted).toBe(true);
    } finally {
      await db.query("rollback");
    }
  });
});
