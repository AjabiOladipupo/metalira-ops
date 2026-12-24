/**
 * Slice 12.8d, the owner's two rules (docs/PHASE_12.md "Two rules (12.8d)"), against the real database:
 * 1. Whoever changes a rotation, or switches clocking in on or off, can't approve the pay runs it affects.
 *    A rotation counts only when it decided differently on a day that run's pay rests on; set back, it doesn't. Every kind of
 *    clocking-in setting counts, a move to another group doesn't. Nobody left to approve: said before saving.
 * 2. Managers can't add, move or remove their own shifts at a client's site, on any route, linked in the
 *    past included; a batch leaves theirs out and does the rest. Publishing stays allowed.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { runMutation } from "@/server/identity/mutate";
import {
  approveRunSpec,
  createRunSpec,
  recalculateRunSpec,
  submitRunSpec,
} from "@/server/payroll/runs";
import type { Database } from "@/types/db";

import { giveBankDetails } from "./helpers/payout";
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

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
const staff: Record<string, TestUser> = {};
let place: { site: string; day: string; night: string };
/** A finished pay cycle, the one after it, and the one after that. */
let A: { start: string; end: string };
let B: { start: string; end: string };
let C: { start: string; end: string };
const today = lagosToday();
const tomorrow = addDays(today, 1);

const month = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10);
};
const cycle = (start: string) => ({ start, end: addDays(month(start, 1), -1) });
const org = () => owner.orgId;
const ctx = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: org(),
  role,
});

async function raw(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** A live contract with two posts at an active client site, written with the secret key. */
async function livePosts(orgId: string): Promise<{ site: string; day: string; night: string }> {
  const client = await admin
    .from("clients")
    .insert({ organisation_id: orgId, name: "Greenfield Foods" })
    .select("id")
    .single();
  expect(client.error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({ organisation_id: orgId, client_id: client.data!.id, name: "Apapa Warehouse 1" })
    .select("id")
    .single();
  expect(site.error).toBeNull();
  const contract = await admin
    .from("contracts")
    .insert({
      organisation_id: orgId,
      client_id: client.data!.id,
      reference: "",
      name: "Guarding",
      type: "manned_post",
      start_date: "2025-01-01",
    } as never)
    .select("id")
    .single();
  expect(contract.error).toBeNull();
  const link = await admin.from("contract_sites").insert({
    organisation_id: orgId,
    contract_id: contract.data!.id,
    site_id: site.data!.id,
  });
  expect(link.error).toBeNull();
  const live = await admin
    .from("contracts")
    .update({ status: "active", go_live_date: "2025-01-01" } as never)
    .eq("id", contract.data!.id);
  expect(live.error).toBeNull();
  const ids: string[] = [];
  for (const band of ["Day", "Night"]) {
    const post = await admin
      .from("posts")
      .insert({
        organisation_id: orgId,
        contract_id: contract.data!.id,
        site_id: site.data!.id,
        name: `Gate A · ${band}`,
        role: "Guard",
        band,
        unit: "shift",
        opened_on: "2025-01-01",
      })
      .select("id")
      .single();
    expect(post.error).toBeNull();
    const req = await admin.from("roster_requirements").insert({
      organisation_id: orgId,
      post_id: post.data!.id,
      contract_id: contract.data!.id,
      site_id: site.data!.id,
      effective_from: "2025-01-01",
      days_of_week: [1, 2, 3, 4, 5, 6, 7],
      start_time: band === "Day" ? "06:00" : "18:00",
      end_time: band === "Day" ? "18:00" : "06:00",
      required_count: 5,
    });
    expect(req.error).toBeNull();
    ids.push(post.data!.id);
  }
  return { site: site.data!.id, day: ids[0]!, night: ids[1]! };
}

/** Everyone's days in a cycle: 15 shifts from its first day, then nothing planned. */
const dayOf = (c: { start: string }, n: number) => addDays(c.start, n);

async function person(
  firstName: string,
  o: { shiftsIn?: readonly { start: string }[]; department?: string } = {},
) {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org(),
      staff_id: `TR-${randomUUID().slice(0, 8)}`,
      first_name: firstName,
      last_name: "Ibrahim",
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
      ...(o.department ? { department_id: o.department } : {}),
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const id = data!.id;
  const rate = await admin.from("pay_rates").insert({
    organisation_id: org(),
    worker_id: id,
    pay_type: "monthly",
    basic_kobo: 10_000_000,
    housing_kobo: 6_000_000,
    transport_kobo: 4_000_000,
    other_allowances_kobo: 0,
    effective_from: "2025-01-06",
  });
  expect(rate.error).toBeNull();
  await giveBankDetails(admin, org(), id);
  await raw(
    `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
     values ($1, $2, $3, '2025-01-06')`,
    [org(), id, place.site],
  );
  const days = (o.shiftsIn ?? []).flatMap((c) => Array.from({ length: 15 }, (_, i) => dayOf(c, i)));
  if (days.length > 0) {
    await raw(
      `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id,
         starts_at, ends_at, status, assigned_at)
       select $1, gen_random_uuid(), $2, d, $3, d + time '08:00', d + time '17:00', 'assigned',
         $5::date - 30
       from unnest($4::date[]) d`,
      [org(), place.site, id, days, A.start],
    );
  }
  return id;
}

let unpaid: string;
/** Unpaid leave on five days with no shift, straight after the cycle's 15, unless said otherwise. */
async function leave(
  workerId: string,
  c: { start: string },
  o: { from?: string; to?: string; percent?: number; decided?: string } = {},
) {
  const id = randomUUID();
  const [from, to] = [o.from ?? dayOf(c, 15), o.to ?? dayOf(c, 19)];
  await raw(
    `insert into public.leave_requests (id, organisation_id, worker_id, leave_type_id, leave_year,
       start_date, end_date, days, status, decided_at)
     values ($1, $2, $3, $4, extract(year from $5::date), $5, $6, 5, 'approved',
       coalesce($8::timestamptz, $7::date - 20))`,
    [id, org(), workerId, unpaid, from, to, A.start, o.decided ?? null],
  );
  await raw(
    `insert into public.leave_request_pay (request_id, organisation_id, pay_percent, pay_below_service)
     values ($1, $2, $3, false)`,
    [id, org(), o.percent ?? 0],
  );
}

/** What the guard writes when someone brings a rotation's end earlier. */
const ended = (rotationId: string, by: string, was: string | null, now: string) =>
  raw(
    `insert into private.worker_rotation_changes (organisation_id, worker_id, rotation_id, effective_from,
       was_to, now_to, pattern_id, anchor_date, set_by, set_at, changed_by)
     select organisation_id, worker_id, id, effective_from, $3, $4, pattern_id, anchor_date, created_by,
       created_at, $2
     from public.worker_rotations where id = $1`,
    [rotationId, by, was, now],
  );

/** A rotation as someone set it, from any day. */
async function rotation(
  workerId: string,
  by: string,
  o: {
    cycle: string;
    from: string;
    anchor?: string;
    to?: string;
    closedBy?: string;
    known?: string;
  },
) {
  const pattern = randomUUID();
  await raw(
    "insert into public.rotation_patterns (id, organisation_id, name, cycle) values ($1, $2, $3, $4)",
    [pattern, org(), `Pattern ${pattern.slice(0, 8)}`, o.cycle],
  );
  const id = randomUUID();
  await raw(
    `insert into public.worker_rotations (id, organisation_id, worker_id, pattern_id, post_id, anchor_date,
       effective_from, effective_to, created_by, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::timestamptz, now()))`,
    [
      id,
      org(),
      workerId,
      pattern,
      place.day,
      o.anchor ?? o.from,
      o.from,
      o.to ?? null,
      by,
      o.known ?? null,
    ],
  );
  if (o.closedBy) await ended(id, o.closedBy, null, o.to!);
  return id;
}

const prepare = async (start: string) =>
  (await runMutation(ctx(staff.hr!, "hr"), createRunSpec, { periodStart: start })).runId;
const recalculate = (runId: string) =>
  runMutation(ctx(staff.hr!, "hr"), recalculateRunSpec, { runId });
async function submit(runId: string) {
  const { data } = await admin
    .from("payroll_anomalies")
    .select("id, severity")
    .eq("run_id", runId)
    .is("acknowledged_at", null);
  expect(data!.filter((a) => a.severity === "blocking")).toEqual([]);
  if (data!.length > 0) {
    const ack = await staff.hr!.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: org(),
      p_run_id: runId,
      p_anomaly_ids: data!.map((a) => a.id),
    });
    expect(ack.error).toBeNull();
  }
  await runMutation(ctx(staff.hr!, "hr"), submitRunSpec, { runId });
}
const approve = (runId: string, by: TestUser, role: Role) =>
  runMutation(ctx(by, role), approveRunSpec, { runId });
async function post(runId: string) {
  await submit(runId);
  await approve(runId, staff.finance!, "finance");
  return runId;
}

/** What a run pays someone before deductions, from the engine. */
const gross = async (runId: string, workerId: string) => {
  const { data, error } = await admin
    .from("payslips")
    .select("gross_kobo")
    .eq("run_id", runId)
    .eq("worker_id", workerId)
    .single();
  expect(error).toBeNull();
  return data!.gross_kobo;
};

const uuids = async (sql: string, params: unknown[]) =>
  [...new Set((await db.query<{ u: string }>(sql, params)).rows.map((r) => r.u))].sort();
const authors = (
  what: "rotation" | "attendance",
  runId: string,
  c: { start: string; end: string },
) =>
  uuids(`select u::text from private.${what}_change_authors($1, $2, 'regular', $3, $4, null) u`, [
    org(),
    runId,
    c.start,
    c.end,
  ]);
const touchers = (runId: string) =>
  uuids("select unnest(private.payroll_run_touchers($1, $2))::text as u", [org(), runId]);

async function company(tag: string, roles: Record<string, Role> = {}) {
  owner = await createTenantUser(`two-${tag}`, `Two Rules ${tag}`);
  for (const key of Object.keys(staff)) delete staff[key];
  for (const [key, role] of Object.entries({ hr: "hr", ops: "ops_manager", ...roles }) as [
    string,
    Role,
  ][]) {
    staff[key] = await createTestUser(`two-${tag}-${key}`);
    const made = await insertMembership(admin, {
      organisation_id: org(),
      user_id: staff[key].id,
      role,
    });
    expect(made.error).toBeNull();
  }
  place = await livePosts(org());
  unpaid = randomUUID();
  await raw(
    `insert into public.leave_types (id, organisation_id, code, name, counting, paid)
     values ($1, $2, 'custom_unpaid', 'Unpaid leave', 'working_days', false)`,
    [unpaid, org()],
  );
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  const { rows } = await db.query<{ s: string }>(
    "select private.timesheet_period_start((now() at time zone 'Africa/Lagos')::date, 20)::text as s",
  );
  A = cycle(month(rows[0]!.s, -2));
  B = cycle(month(rows[0]!.s, -1));
  C = cycle(rows[0]!.s);
});

afterAll(async () => {
  await db?.end();
});

describe("whoever changes a rotation can't approve the pay it changed", () => {
  it("counts only a change that changed somebody's pay, and not one set back", async () => {
    await company("rotation", { finance: "finance" });
    const two = [A, B] as const;
    const [away, plain, back, moved] = [
      await person("Musa", { shiftsIn: two }),
      await person("Bola", { shiftsIn: two }),
      await person("Sade", { shiftsIn: two }),
      await person("Efe", { shiftsIn: two }),
    ];
    // Sade and Efe were on 15 days on, 15 off when the first run paid them.
    const before = `${addDays(A.start, -10)}T08:00:00Z`;
    for (const id of [back, moved]) {
      await rotation(id, staff.hr!.id, {
        cycle: "D".repeat(15) + "O".repeat(15),
        from: A.start,
        to: addDays(B.start, -1),
        known: before,
        closedBy: owner.id,
      });
    }
    for (const id of [away, back, moved]) await leave(id, B);
    await post(await prepare(A.start));
    // The owner puts Musa on every day; the ops manager Bola, who has no leave; Sade goes back on days
    // that say the same of her leave; Efe goes on every day.
    const every = { cycle: "D", from: B.start };
    await rotation(away, owner.id, every);
    await rotation(plain, staff.ops!.id, every);
    await rotation(back, staff.ops!.id, {
      cycle: "D".repeat(15) + "O".repeat(15),
      from: B.start,
      anchor: A.start,
    });
    const runB = await prepare(B.start);
    expect(await authors("rotation", runB, B)).toEqual([owner.id]);
    expect(await touchers(runB)).toContain(owner.id);
    expect(await touchers(runB)).not.toContain(staff.ops!.id);
    await submit(runB);
    await expect(approve(runB, owner, "owner")).rejects.toThrow();
    await approve(runB, staff.finance!, "finance");
    // Once a run has gone by it, it is how things are.
    for (const id of [away, back, moved]) await leave(id, C);
    expect(await authors("rotation", await prepare(C.start), C)).toEqual([]);
  });

  it("counts whoever stopped one, and the rostered days it took off or no longer does", async () => {
    await company("stopped", { finance: "finance", finance2: "finance" });
    const two = [A, B] as const;
    const [stopped, absent] = [
      await person("Musa", { shiftsIn: two }),
      await person("Bola", { shiftsIn: two }),
    ];
    const before = `${addDays(A.start, -10)}T08:00:00Z`;
    // Every day on while the first run was paid; stopped by a Finance user before Musa's leave.
    const theirs = await rotation(stopped, staff.hr!.id, {
      cycle: "D",
      from: A.start,
      to: addDays(B.start, 2),
      known: before,
    });
    await post(await prepare(A.start));
    await leave(stopped, B);
    // One Finance user ends it early; the owner then brings that end two days earlier still.
    await ended(theirs, staff.finance2!.id, null, addDays(B.start, 4));
    await ended(theirs, owner.id, addDays(B.start, 4), addDays(B.start, 2));
    const runB = await prepare(B.start);
    expect(await authors("rotation", runB, B)).toEqual([staff.finance2!.id]);

    // Bola didn't work a rostered day. With the clause it comes off once he has a rotation.
    await raw(
      `insert into public.payroll_rotation_clause (organisation_id, confirmed, effective_from, statement, created_by)
       values ($1, true, $2, 'Our contracts say unapproved days off aren''t paid', $3)`,
      [org(), A.start, owner.id],
    );
    const sheet = randomUUID();
    await raw(
      "insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end) values ($1, $2, $3, $4, $5)",
      [sheet, org(), absent, B.start, B.end],
    );
    await raw(
      `insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date,
         shift_assignment_id, shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes, status, exceptions)
       select $1, $2, $3, a.shift_date, a.id, a.shift_id, $5, 480, 0, 0, 'approved', '{}'
       from public.shift_assignments a where a.worker_id = $3 and a.shift_date = $4`,
      [org(), sheet, absent, dayOf(B, 3), place.day],
    );
    expect(await authors("rotation", runB, B)).toEqual([staff.finance2!.id]);
    await rotation(absent, owner.id, { cycle: "D", from: B.start });
    expect(await authors("rotation", runB, B)).toEqual([owner.id, staff.finance2!.id].sort());
    await recalculate(runB);
    expect(await touchers(runB)).toEqual(expect.arrayContaining([owner.id, staff.finance2!.id]));
  });

  it("counts a rotation that settles which leave days are working days, paid leave included", async () => {
    await company("leave-days", { finance: "finance" });
    const [whole, after] = [await person("Musa"), await person("Bola", { shiftsIn: [B] })];
    // Fully paid leave all cycle with nothing planned; unpaid leave straight after the last shift.
    await leave(whole, B, { from: B.start, to: B.end, percent: 100 });
    await leave(after, B);
    const runB = await prepare(B.start);
    expect(await authors("rotation", runB, B)).toEqual([]);
    const pay = async () => [await gross(runB, whole), await gross(runB, after)];
    const before = await pay();
    const turns = { cycle: "DDDDOOOO", from: B.start };
    await rotation(whole, owner.id, turns);
    expect(await authors("rotation", runB, B)).toEqual([owner.id]);
    await rotation(after, staff.finance!.id, turns);
    expect(await authors("rotation", runB, B)).toEqual([owner.id, staff.finance!.id].sort());
    await recalculate(runB);
    // Paid leave comes out at the same sum: days are compared, not naira. (The unpaid sums follow the
    // month the test runs in.)
    const now = await pay();
    expect([before[0], now[0]]).toEqual([20_000_000, 20_000_000]);
    expect(Math.max(before[1]!, now[1]!)).toBeLessThan(20_000_000);
  });

  it("counts a rotation that decides late leave of a cycle already paid", async () => {
    await company("late-leave", { finance: "finance" });
    const id = await person("Musa", { shiftsIn: [A, B] });
    await post(await prepare(A.start));
    const runB = await prepare(B.start);
    const before = await gross(runB, id);
    // After that run: a rotation from the day after the last shift, and unpaid leave on its first days.
    await leave(id, A, { from: dayOf(A, 16), to: dayOf(A, 19), decided: new Date().toISOString() });
    await recalculate(runB);
    const unsettled = await gross(runB, id);
    await rotation(id, owner.id, { cycle: "D", from: dayOf(A, 16) });
    expect(await authors("rotation", runB, B)).toEqual([owner.id]);
    await recalculate(runB);
    expect([before, unsettled]).toEqual([20_000_000, 20_000_000]);
    expect(await gross(runB, id)).toBeLessThan(20_000_000);
    expect(await touchers(runB)).toContain(owner.id);
  });

  it("still counts whoever set one that was taken off after the approval", async () => {
    await company("taken-off", { finance: "finance" });
    const id = await person("Musa", { shiftsIn: [B] });
    await leave(id, B);
    const theirs = await rotation(id, owner.id, { cycle: "D", from: B.start });
    const runB = await prepare(B.start);
    await post3(runB);
    expect(await touchers(runB)).toContain(owner.id);
    // As the guard does when a planned one is taken off.
    await raw(
      `with gone as (delete from public.worker_rotations where id = $1 returning *)
       insert into private.worker_rotation_changes (organisation_id, worker_id, rotation_id, effective_from,
         was_to, cancelled, pattern_id, anchor_date, set_by, set_at, changed_by)
       select organisation_id, worker_id, id, effective_from, effective_to, true, pattern_id, anchor_date,
         created_by, created_at, $2 from gone`,
      [theirs, staff.hr!.id],
    );
    expect(await touchers(runB)).toContain(owner.id);
    expect(await touchers(runB)).not.toContain(staff.ops!.id);
  });

  it("the guard keeps each end and each planned one taken off, with who did it", async () => {
    await company("stamp");
    const id = await person("Musa");
    const own = await rotation(id, owner.id, { cycle: "D", from: A.start });
    const stop = await staff.ops!.client.rpc("stop_worker_rotation", {
      p_organisation_id: org(),
      p_worker_id: id,
      p_last_day: tomorrow,
    });
    expect(stop.error).toBeNull();
    const { data: later } = await admin
      .from("rotation_patterns")
      .select("id")
      .eq("organisation_id", org())
      .single();
    const planned = await staff.ops!.client.rpc("set_worker_rotation", {
      p_organisation_id: org(),
      p_worker_id: id,
      p_pattern_id: later!.id,
      p_post_id: place.day,
      p_night_post_id: null as unknown as string,
      p_anchor_date: addDays(today, 9),
      p_effective_from: addDays(today, 9),
    });
    expect(planned.error).toBeNull();
    // Brought earlier by the owner, who also takes the planned one off.
    const again = await owner.client.rpc("stop_worker_rotation", {
      p_organisation_id: org(),
      p_worker_id: id,
      p_last_day: today,
      p_no_approver_known: true,
    });
    expect(again.error).toBeNull();
    const { rows } = await db.query(
      `select rotation_id::text, was_to::text, now_to::text, cancelled, changed_by::text
       from private.worker_rotation_changes where worker_id = $1 order by id`,
      [id],
    );
    expect(rows).toEqual([
      {
        rotation_id: own,
        was_to: null,
        now_to: tomorrow,
        cancelled: false,
        changed_by: staff.ops!.id,
      },
      {
        rotation_id: planned.data,
        was_to: null,
        now_to: null,
        cancelled: true,
        changed_by: owner.id,
      },
      { rotation_id: own, was_to: tomorrow, now_to: today, cancelled: false, changed_by: owner.id },
    ]);
    for (const by of [staff.ops!, owner]) {
      const read = await by.client.from("worker_rotation_changes" as never).select("*");
      expect(read.error).not.toBeNull();
    }
  });

  it("one owner and nobody else to approve: said before saving, and saved with a tick", async () => {
    await company("one");
    // This cycle's 15 days have a rota; next cycle too, with unpaid leave after it.
    const next = cycle(month(C.start, 1));
    const id = await person("Musa", { shiftsIn: [C, next] });
    await leave(id, next);
    const pattern = await owner.client
      .from("rotation_patterns")
      .insert({ organisation_id: org(), name: "Every day", cycle: "D" })
      .select("id")
      .single();
    expect(pattern.error).toBeNull();
    await post2(C);
    const set = (by: TestUser, known?: boolean) =>
      by.client.rpc("set_worker_rotation", {
        p_organisation_id: org(),
        p_worker_id: id,
        p_pattern_id: pattern.data!.id,
        p_post_id: place.day,
        p_night_post_id: null as unknown as string,
        p_anchor_date: next.start,
        p_effective_from: next.start,
        ...(known ? { p_no_approver_known: true } : {}),
      });
    const held = async () =>
      (await admin.from("worker_rotations").select("id").eq("worker_id", id)).data!.length;
    expect((await set(owner)).error?.code).toBe("MLRTA");
    expect(await held()).toBe(0);
    // Anyone who doesn't approve payroll may, with nothing to tick.
    expect((await set(staff.ops!)).error).toBeNull();
    expect((await set(owner, true)).error).toBeNull();
    expect(await held()).toBe(1);
    // That they went ahead is on the log; the ops manager's needed no tick.
    const log = await admin
      .from("audit_log")
      .select("actor_id, entity_id, after")
      .eq("organisation_id", org())
      .eq("action", "worker_rotation.no_approver_known");
    expect(log.data).toEqual([{ actor_id: owner.id, entity_id: id, after: { from: next.start } }]);
    // It is the owner's now. Taken off again, nothing is left to count.
    expect(
      (
        await owner.client.rpc("stop_worker_rotation", {
          p_organisation_id: org(),
          p_worker_id: id,
          p_last_day: today,
        })
      ).error,
    ).toBeNull();
    expect(await held()).toBe(0);
    expect((await set(owner)).error?.code).toBe("MLRTA");
  });
});

/** The cycle's regular run approved by the owner, in a company with no Finance. */
async function post2(c: { start: string }) {
  const runId = await prepare(c.start);
  await submit(runId);
  await approve(runId, owner, "owner");
}

const post3 = async (runId: string) => {
  await submit(runId);
  await approve(runId, staff.finance!, "finance");
};

describe("how much work it is to say who can approve", () => {
  /**
   * How often a function ran, by the database's own count. Always compare two of these: the count can still
   * hold an earlier transaction's calls, a rolled-back one's too, until the database puts them away (once a
   * second at most).
   */
  const calls = async (name: string) =>
    Number(
      (
        await db.query<{ n: string }>(
          `select coalesce(sum(calls), 0) as n from pg_stat_xact_user_functions
           where schemaname = 'private' and funcname = $1`,
          [name],
        )
      ).rows[0]!.n,
    );

  it("works the list out once, however many people might approve", async () => {
    await company("once", { finance: "finance", finance2: "finance", finance3: "finance" });
    const id = await person("Musa", { shiftsIn: [B] });
    await leave(id, B);
    const runB = await prepare(B.start);
    // Everyone who might approve has changed something, so each of them is looked at.
    for (const [n, by] of [owner, staff.finance!, staff.finance2!, staff.finance3!].entries()) {
      const one = await person(`Person ${"ABCD"[n]}`, { shiftsIn: [B] });
      await leave(one, B);
      await rotation(one, by.id, { cycle: "D", from: B.start });
    }
    await recalculate(runB);
    await db.query("begin");
    try {
      await db.query("set local track_functions = 'all'");
      const counted = async (sql: string, params: unknown[]) => {
        const was = await calls("rotation_change_authors");
        const { rows } = await db.query<{ v: unknown }>(sql, params);
        return { v: rows.map((row) => row.v), n: (await calls("rotation_change_authors")) - was };
      };
      expect(
        await counted("select private.payroll_run_finisher_left($1, $2, false) as v", [
          org(),
          runB,
        ]),
      ).toEqual({ v: [false], n: 1 });
      expect(
        await counted("select user_id as v from private.payroll_run_notice_approvers($1, $2)", [
          org(),
          runB,
        ]),
      ).toEqual({ v: [], n: 1 });
      expect(
        await counted("select private.pay_change_leaves_approver($1, $2, null) as v", [
          org(),
          B.start,
        ]),
      ).toEqual({ v: [false], n: 1 });
    } finally {
      await db.query("rollback");
    }
  });

  /** 600 people on a new rotation from B, 120 of them on leave, all switched off by the owner. */
  async function many(setBy: string) {
    await db.query("set local session_replication_role = replica");
    const [team, pattern] = [randomUUID(), randomUUID()];
    await db.query(
      "insert into public.departments (id, organisation_id, name) values ($1, $2, 'Guards')",
      [team, org()],
    );
    await db.query(
      "insert into public.rotation_patterns (id, organisation_id, name, cycle) values ($1, $2, 'Every day', 'D')",
      [pattern, org()],
    );
    await db.query(
      `with people as (
         insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type,
           start_date, department_id)
         select $1, 'MANY-' || n, 'Musa', 'Ibrahim', 'permanent', '2025-01-06', $2
         from generate_series(1, 600) n returning id, staff_id
       ),
       rates as (
         insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo, housing_kobo,
           transport_kobo, other_allowances_kobo, effective_from)
         select $1, id, 'monthly', 20000000, 0, 0, 0, '2025-01-06' from people
       ),
       mapped as (
         insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
         select $1, id, $3, '2025-01-06' from people
       ),
       turns as (
         insert into public.worker_rotations (organisation_id, worker_id, pattern_id, post_id, anchor_date,
           effective_from, created_by)
         select $1, id, $4, $5, $6, $6, ${setBy} from people
       ),
       shifts as (
         insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id,
           starts_at, ends_at, status, assigned_at)
         select $1, gen_random_uuid(), $3, d::date, id, d + time '08:00', d + time '17:00', 'assigned', $6::date - 30
         from people cross join generate_series($6::date, $6::date + 14, interval '1 day') d
       ),
       away as (
         insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year, start_date,
           end_date, days, status, decided_at)
         select $1, id, $8, extract(year from $6::date), $6::date + 15, $6::date + 19, 5, 'approved', now()
         from people where substr(staff_id, 6)::integer <= 120
       )
       insert into public.attendance_settings (organisation_id, version, scope, department_id, department_name,
         attendance, effective_from, created_by)
       values ($1, 1, 'department', $2, 'Guards', 'off', $6::date + 20, $7)`,
      [org(), team, place.site, pattern, place.day, B.start, owner.id, unpaid],
    );
    await db.query("set local session_replication_role = origin");
  }

  it("compares one person, not 600, when one person gave them all their rotation", async () => {
    await company("many", { finance: "finance" });
    await db.query("begin");
    try {
      await many("$7");
      // As for a company the database has no statistics for (20270110143000).
      await db.query("set local track_functions = 'all'");
      const was = await calls("rotations_known");
      const { rows } = await db.query<{ a: string }>(
        "select private.pay_change_authors($1, null, 'regular', $2, $3, null)::text as a",
        [org(), B.start, B.end],
      );
      expect(rows.map((r) => r.a)).toEqual([owner.id]);
      expect((await calls("rotations_known")) - was).toBeLessThanOrEqual(3);
    } finally {
      await db.query("rollback");
    }
  }, 60_000);

  it("reads a person's own shifts, not the company's, for each person it compares", async () => {
    await company("own-shifts", { finance: "finance" });
    // Rows of shifts read, by the database's own count: compare two, as for calls.
    const read = async () =>
      Number(
        (
          await db.query<{ n: string }>(
            `select coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0) as n
             from pg_stat_xact_all_tables
             where schemaname = 'public' and relname = 'shift_assignments'`,
          )
        ).rows[0]!.n,
      );
    await db.query("begin");
    try {
      // Everyone's rotation set by someone else, so each of the 120 on leave is compared.
      await many("gen_random_uuid()");
      const was = await read();
      const { rows } = await db.query<{ a: string }>(
        "select private.rotation_change_authors($1, null, 'regular', $2, $3, null)::text as a",
        [org(), B.start, B.end],
      );
      expect(rows).toHaveLength(120);
      // 15 shifts each, looked at twice; read by company it would be 9,000 for each of them.
      expect((await read()) - was).toBeLessThanOrEqual(120 * 15 * 3);
    } finally {
      await db.query("rollback");
    }
  }, 60_000);
});

describe("whoever switches clocking in can't approve the pay it affects", () => {
  const setting = async (
    by: string,
    scope: "worker" | "category" | "department" | "site",
    target: string,
    attendance: "on" | "off" | "follow",
    from: string,
  ) => {
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.attendance_settings (organisation_id, version, scope, worker_id, category,
           department_id, department_name, site_id, attendance, effective_from, created_by)
         select $1, coalesce(max(version), 0) + 1, $2::text,
           case when $2::text = 'worker' then $3::text::uuid end,
           case when $2::text = 'category' then $3::text::public.worker_category end,
           case when $2::text = 'department' then $3::text::uuid end,
           case when $2::text = 'department' then 'A department' end,
           case when $2::text = 'site' then $3::text::uuid end, $4, $5, $6
         from public.attendance_settings where organisation_id = $1`,
        [org(), scope, target, attendance, from, by],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  };

  /** An approval within 10 seconds of a setting is refused as changed (12.9). */
  const settled = () => new Promise((done) => setTimeout(done, 11_000));

  it("counts every kind of setting, not one set back, not one already used, not a move", async () => {
    await company("switch", { finance: "finance", finance2: "finance", finance3: "finance" });
    const department = async (name: string, parent?: string) => {
      const { data, error } = await admin
        .from("departments")
        .insert({ organisation_id: org(), name, ...(parent ? { parent_id: parent } : {}) })
        .select("id")
        .single();
      expect(error).toBeNull();
      return data!.id;
    };
    const [top, other] = [await department("Operations"), await department("Accounts")];
    const under = await department("Night team", top);
    const [inTeam, byName, mover] = [
      await person("Musa", { department: under }),
      await person("Bola"),
      await person("Sade"),
    ];
    // Accounts has been off since long before anyone was paid.
    await setting(staff.finance3!.id, "department", other, "off", "2025-02-01");
    const runA = await prepare(A.start);
    // Nobody in Accounts yet, so the first run has nobody it switched.
    expect(await authors("attendance", runA, A)).toEqual([]);
    await settled();
    await post(runA);

    // The department above the team, then one person by name.
    await setting(owner.id, "department", top, "off", dayOf(B, 5));
    await setting(staff.finance2!.id, "worker", byName, "off", B.start);
    const runB = await prepare(B.start);
    expect(await authors("attendance", runB, B)).toEqual([owner.id, staff.finance2!.id].sort());
    expect(await touchers(runB)).toEqual(expect.arrayContaining([owner.id, staff.finance2!.id]));

    // Switched off by name too, by someone else: both count, whichever way one was set back.
    await setting(staff.finance!.id, "worker", inTeam, "off", dayOf(B, 5));
    expect(await authors("attendance", runB, B)).toEqual(
      [owner.id, staff.finance!.id, staff.finance2!.id].sort(),
    );
    // Said again by one more: it doesn't take the first one's name off.
    await setting(staff.finance3!.id, "worker", inTeam, "off", dayOf(B, 5));
    expect(await authors("attendance", runB, B)).toEqual(
      [owner.id, staff.finance!.id, staff.finance2!.id, staff.finance3!.id].sort(),
    );
    await setting(staff.hr!.id, "worker", inTeam, "follow", dayOf(B, 5));
    expect(await authors("attendance", runB, B)).toEqual([owner.id, staff.finance2!.id].sort());

    // Set back by anyone: nobody counts for that person.
    await setting(staff.hr!.id, "worker", byName, "follow", B.start);
    expect(await authors("attendance", runB, B)).toEqual([owner.id]);
    // Moved into Accounts, which was off all along: 12.9 records no author for a move.
    await db.query("update public.workers set department_id = $2 where id = $1", [mover, other]);
    expect(await authors("attendance", runB, B)).toEqual([owner.id]);

    await recalculate(runB);
    await submit(runB);
    await settled();
    await expect(approve(runB, owner, "owner")).rejects.toThrow();
    await approve(runB, staff.finance!, "finance");
    // The next run goes by the same settings: nobody.
    const runC = await prepare(C.start);
    expect(await authors("attendance", runC, C)).toEqual([]);
    // Someone new to a team that is already off was switched by nobody.
    await person("Ada", { department: under });
    await recalculate(runC);
    expect(await authors("attendance", runC, C)).toEqual([]);
    // Switched on again counts too, staff category and office included.
    await setting(staff.finance2!.id, "department", top, "on", C.start);
    expect(await authors("attendance", runC, C)).toEqual([staff.finance2!.id]);
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query("update public.workers set category = 'intern' where id = $1", [byName]);
    await db.query("commit");
    await setting(owner.id, "category", "intern", "off", C.start);
    expect(await authors("attendance", runC, C)).toEqual([owner.id, staff.finance2!.id].sort());
    const office = randomUUID();
    await raw(
      "insert into public.sites (id, organisation_id, kind, name) values ($1, $2, 'office', 'Ikeja office')",
      [office, org()],
    );
    const clerk = await person("Ngozi");
    await raw("update public.worker_assignments set site_id = $2 where worker_id = $1", [
      clerk,
      office,
    ]);
    await recalculate(runC);
    await setting(staff.finance3!.id, "site", office, "off", C.start);
    expect(await authors("attendance", runC, C)).toEqual(
      [owner.id, staff.finance2!.id, staff.finance3!.id].sort(),
    );
  }, 90_000);

  it("one owner and HR: the owner is told first, HR isn't in the way", async () => {
    await company("one-switch");
    const id = await person("Musa");
    const set = (by: TestUser, extra: Record<string, unknown> = {}) =>
      by.client.rpc("set_attendance", {
        p_organisation_id: org(),
        p_scope: "worker",
        p_target: id,
        p_attendance: "off",
        p_effective_from: tomorrow,
        ...extra,
      } as never);
    const asked = await set(owner, { p_dry_run: true });
    expect(asked.error).toBeNull();
    expect(asked.data).toMatchObject({ no_approver: true });
    expect((await set(owner)).error?.code).toBe("MLTGB");
    const { count } = await admin
      .from("attendance_settings")
      .select("id", { count: "exact", head: true })
      .eq("worker_id", id);
    expect(count).toBe(0);
    expect((await set(staff.hr!, { p_dry_run: true })).data).toMatchObject({ no_approver: false });
    expect((await set(owner, { p_no_approver_known: true })).error).toBeNull();
    const log = await admin
      .from("audit_log")
      .select("actor_id, after")
      .eq("organisation_id", org())
      .eq("action", "attendance.set");
    expect(log.data).toMatchObject([{ actor_id: owner.id, after: { no_approver: true } }]);
  });
});

describe("one's own shifts at a client's site", () => {
  const refused =
    "You can't change your own shifts at a client's site. An admin, another operations manager or your line manager does it.";
  /** A record held by someone's login now, or only linked to it in the past. */
  const own = async (user: TestUser, workerId: string, how: "now" | "past") => {
    const { rows } = await db.query<{ id: string }>(
      "select id from public.memberships where organisation_id = $1 and user_id = $2",
      [org(), user.id],
    );
    await raw(
      `insert into public.manager_clock_links (organisation_id, worker_id, membership_id, manager_user_id,
         requested_by, expires_at)
       values ($1, $2, $3, $4, $5, now() + interval '7 days')`,
      [org(), workerId, rows[0]!.id, user.id, staff.hr!.id],
    );
    await raw(
      "update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = $1",
      [workerId],
    );
    if (how === "now") {
      await raw("update public.memberships set worker_id = $2 where id = $1", [
        rows[0]!.id,
        workerId,
      ]);
    } else {
      await raw(
        `update public.manager_clock_links set status = 'unlinked', closed_at = now(), closed_by = $2,
           close_reason = 'unlinked' where worker_id = $1`,
        [workerId, staff.hr!.id],
      );
    }
  };
  const assign = (by: TestUser, workerId: string, date: string, postId = place.day) =>
    by.client.rpc("assign_worker_to_shift", {
      p_organisation_id: org(),
      p_post_id: postId,
      p_shift_date: date,
      p_worker_id: workerId,
    });
  const remove = (by: TestUser, assignment: string) =>
    by.client.rpc("remove_assignment", {
      p_organisation_id: org(),
      p_assignment_id: assignment,
      p_reason: "Off sick",
    });
  const held = async (workerId: string) =>
    (
      await admin
        .from("shift_assignments")
        .select("id, shift_date")
        .eq("worker_id", workerId)
        .eq("status", "assigned")
        .order("shift_date")
    ).data!;
  const monday = (d: string) => {
    const n = new Date(`${d}T00:00:00Z`).getUTCDay() || 7;
    return addDays(d, 8 - n);
  };

  it("on every route, now or linked in the past, by an owner, an admin or an ops manager", async () => {
    await company("own", { admin: "admin", ops2: "ops_manager" });
    const people: Record<string, string> = {};
    for (const [key, user, how] of [
      ["owner", owner, "now"],
      ["admin", staff.admin!, "now"],
      ["ops", staff.ops!, "now"],
      ["ops2", staff.ops2!, "past"],
    ] as const) {
      people[key] = await person(key);
      await own(user, people[key]!, how);
      const { error } = await assign(user, people[key]!, tomorrow);
      expect(error, key).toMatchObject({ code: "MLPOW", message: refused });
      expect(await held(people[key]!)).toEqual([]);
    }
    // Someone else does it, and they can't take it off, sick or not.
    const mate = await person("Musa");
    const week = monday(today);
    for (const id of [people.ops!, mate]) {
      expect((await assign(staff.admin!, id, week)).error).toBeNull();
    }
    const [mine] = await held(people.ops!);
    expect((await remove(staff.ops!, mine!.id)).error).toMatchObject({
      code: "MLPOW",
      message: refused,
    });

    // Copying the week leaves theirs out, says so, and does the rest.
    for (const dry of [true, false]) {
      const copied = await staff.ops!.client.rpc("copy_last_week", {
        p_organisation_id: org(),
        p_site_id: place.site,
        p_week_start: addDays(week, 7),
        p_dry_run: dry,
      });
      expect(copied.error).toBeNull();
      expect(copied.data).toMatchObject({
        copied: 1,
        skipped: [{ worker_id: people.ops, code: "MLPOW", reason: refused }],
      });
    }
    expect(await held(mate)).toHaveLength(2);
    expect(await held(people.ops!)).toHaveLength(1);

    // Publishing a week that holds their own shift stays theirs to do.
    const published = await staff.ops!.client.rpc("publish_roster", {
      p_organisation_id: org(),
      p_site_id: place.site,
      p_week_start: week,
      p_dry_run: false,
    });
    expect(published.error).toBeNull();
    // Another ops manager takes it off.
    expect((await remove(staff.ops2!, mine!.id)).error).toBeNull();
  });

  it("approved leave still takes them off, and mapping oneself to an office doesn't", async () => {
    await company("routes", { admin: "admin" });
    const mine = await person("Ngozi");
    await own(owner, mine, "now");
    const office = randomUUID();
    await raw(
      "insert into public.sites (id, organisation_id, kind, name) values ($1, $2, 'office', 'Ikeja office')",
      [office, org()],
    );
    const day = addDays(today, 5);
    expect((await assign(staff.ops!, mine, day)).error).toBeNull();
    const mate = await person("Musa");
    const bulk = await owner.client.rpc("bulk_map_workers", {
      p_organisation_id: org(),
      p_worker_ids: [mine, mate],
      p_site_id: office,
      p_dry_run: true,
    });
    expect(bulk.error).toBeNull();
    expect(bulk.data).toMatchObject({
      refusals: [{ worker_id: mine, reason: refused }],
      changed: 1,
    });
    // As leave does it: the shift's own mark, on a day of approved leave.
    const request = randomUUID();
    await raw(
      `insert into public.leave_requests (id, organisation_id, worker_id, leave_type_id, leave_year, start_date,
         end_date, days, status, decided_at)
       values ($1, $2, $3, $4, extract(year from $5::date), $5, $5, 1, 'approved', now())`,
      [request, org(), mine, unpaid, day],
    );
    const { data } = await owner.client.auth.getClaims();
    await db.query("begin");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify(data!.claims),
      ]);
      await db.query(
        "update public.shift_assignments set status = 'removed', removed_reason = 'on_leave' where worker_id = $1",
        [mine],
      );
    } finally {
      await db.query("rollback");
    }
  });

  it("at one's own office with no rota pay nothing changes", async () => {
    await company("office");
    const mine = await person("Ngozi");
    await own(staff.ops!, mine, "now");
    const [office, desk] = [randomUUID(), randomUUID()];
    await raw(
      "insert into public.sites (id, organisation_id, kind, name) values ($1, $2, 'office', 'Ikeja office')",
      [office, org()],
    );
    await raw(
      `insert into public.posts (id, organisation_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, $3, 'Front desk', 'Clerk', 'Day', 'shift', '2025-01-01')`,
      [desk, org(), office],
    );
    await raw(
      `insert into public.roster_requirements (organisation_id, post_id, site_id, effective_from, days_of_week,
         start_time, end_time, required_count)
       values ($1, $2, $3, '2025-01-01', '{1,2,3,4,5,6,7}', '08:00', '17:00', 2)`,
      [org(), desk, office],
    );
    await raw("update public.worker_assignments set site_id = $2 where worker_id = $1", [
      mine,
      office,
    ]);
    const put = await assign(staff.ops!, mine, tomorrow, desk);
    expect(put.error).toBeNull();
    const [shift] = await held(mine);
    expect((await remove(staff.ops!, shift!.id)).error).toBeNull();
  });
});
