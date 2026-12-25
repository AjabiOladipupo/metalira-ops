/**
 * Slice 3.5: breaks and overtime rules (docs/PHASE_12_WAVE_3.md "What 3.5 built").
 * - A company with no version gets the same minutes as before: no break, no state.
 * - set_work_rules: owner, super admin or HR; from tomorrow; never Lira; history never changes.
 * - auto, asked and clocked breaks come off the day; a manager's record decides over them; paid
 *   breaks and hand-set minutes are left alone.
 * - A client is billed the time on site unless the company chose paid time.
 * - The pay run reads the rules; an over-cap shift is refused only when the company chose that.
 *
 * Versions in the past are written by the table owner: the screen can only start them tomorrow.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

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

const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const DAY = addDays(lagosToday(), -2);
const TOMORROW = addDays(lagosToday(), 1);
const at = (day: string, time: string) => new Date(`${day}T${time}:00+01:00`);

let admin: Client;
let db: pg.Client;
let other: TenantUser;
const orgs: TenantUser[] = [];

interface Company {
  owner: TenantUser;
  siteId: string;
}

async function seedRaw(sql: string, params: unknown[]) {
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

async function company(label: string): Promise<Company> {
  const owner = await createTenantUser(`br-${label}`, `Breaks ${label}`);
  orgs.push(owner);
  const client = await admin.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Breaks client",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@client.example",
  });
  expect(client.error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: client.data!,
      name: "Gate site",
      centre: CENTRE,
    } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  return { owner, siteId: site.data!.id };
}

/** A rule version from `from` (the past included), written as the table owner. */
async function rules(c: Company, over: Record<string, unknown>, from = "2020-01-01") {
  const row = { organisation_id: c.owner.orgId, effective_from: from, ...over };
  const keys = Object.keys(row);
  await db.query(
    `insert into public.work_rules (${keys.join(",")}) values (${keys.map((_, i) => `$${i + 1}`)})`,
    Object.values(row),
  );
}

async function addWorker(c: Company): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: c.owner.orgId,
      staff_id: `BR-${randomUUID().slice(0, 8)}`,
      first_name: "Musa",
      last_name: "Bello",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function rostered(c: Company, workerId: string, day = DAY, from = "07:00", to = "19:00") {
  const [contract, post, shift, assignment] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const org = c.owner.orgId;
  await seedRaw(
    `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
     values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
    [contract, org, randomUUID(), `BR-${contract.slice(0, 8)}`],
  );
  await seedRaw(
    `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
     values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'hour', $6)`,
    [post, org, contract, c.siteId, `Gate ${post.slice(0, 6)}`, day],
  );
  await seedRaw(
    `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
    [shift, org, post, contract, c.siteId, day, at(day, from), at(day, to)],
  );
  await seedRaw(
    `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
    [assignment, org, shift, c.siteId, day, workerId, at(day, from), at(day, to)],
  );
  return assignment;
}

async function punchAt(
  c: Company,
  workerId: string,
  assignment: string,
  kind: "in" | "out",
  when: Date,
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
       shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
       clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
     values (gen_random_uuid(), $1, $2, $3, 'self', $4, $5, $6, $7, $8, $8, $8, 'elapsed', 0,
       'inside', '{}', md5(gen_random_uuid()::text), $8) returning id`,
    [c.owner.orgId, workerId, kind, randomUUID(), randomUUID(), assignment, c.siteId, when],
  );
  return rows[0]!.id;
}

interface Line {
  id: string;
  worked_minutes: number;
  ot_minutes: number;
  break_minutes: number;
  break_state: string | null;
}

async function refresh(c: Company, day = DAY) {
  const { error } = await c.owner.client.rpc("refresh_timesheet_lines", {
    p_organisation_id: c.owner.orgId,
    p_from: day,
    p_to: day,
  });
  expect(error).toBeNull();
}

async function lineFor(assignment: string): Promise<Line> {
  const { rows } = await db.query<Line>(
    "select id, worked_minutes, ot_minutes, break_minutes, break_state from public.timesheet_lines where shift_assignment_id = $1",
    [assignment],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/** A worked 07:00 to 19:00 day, refreshed. */
async function fullDay(c: Company, workerId?: string) {
  const worker = workerId ?? (await addWorker(c));
  const assignment = await rostered(c, worker);
  const inPunch = await punchAt(c, worker, assignment, "in", at(DAY, "07:00"));
  await punchAt(c, worker, assignment, "out", at(DAY, "19:00"));
  await refresh(c);
  return { worker, assignment, inPunch, line: await lineFor(assignment) };
}

const setRules = (c: Company, client: Client, over: Record<string, unknown> = {}) =>
  client.rpc("set_work_rules", {
    p_organisation_id: c.owner.orgId,
    p_effective_from: TOMORROW,
    ...over,
  } as never);

const codeOf = (r: { error: { code?: string } | null }) => r.error?.code ?? null;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  other = await createTenantUser("br-other", "Breaks Other Org");
});

afterAll(async () => {
  await db.end();
});

describe("a company that leaves it all off", () => {
  it("has the same minutes, no break and no state, and no new pay inputs", async () => {
    const c = await company("off");
    const day = await fullDay(c);
    expect(day.line).toMatchObject({
      worked_minutes: 720,
      ot_minutes: 0,
      break_minutes: 0,
      break_state: null,
    });
    const versions = await c.owner.client.rpc("work_rule_versions", {
      p_organisation_id: c.owner.orgId,
    });
    expect(versions.data).toEqual([]);
  });
});

describe("set_work_rules", () => {
  let c: Company;
  let hr: TestUser;
  let ops: TestUser;
  beforeAll(async () => {
    c = await company("set");
    hr = await createTestUser("br-hr");
    ops = await createTestUser("br-ops");
    for (const [user, role] of [
      [hr, "hr"],
      [ops, "ops_manager"],
    ] as const) {
      const m = await insertMembership(admin, {
        organisation_id: c.owner.orgId,
        user_id: user.id,
        role,
      });
      expect(m.error).toBeNull();
    }
  });

  it("is for the owner, super admin or HR, from tomorrow, and audited", async () => {
    expect((await setRules(c, hr.client, { p_break_mode: "ask" })).error).toBeNull();
    expect(codeOf(await setRules(c, ops.client))).toBe("MLWR1");
    expect(codeOf(await setRules(c, other.client))).toBe("MLWR1");
    expect(codeOf(await setRules(c, c.owner.client, { p_effective_from: lagosToday() }))).toBe(
      "MLWR2",
    );
    expect(codeOf(await setRules(c, c.owner.client, { p_ot_weekday_bps: 9000 }))).toBe("MLWR3");
    expect(codeOf(await setRules(c, c.owner.client, { p_break_mode: "sometimes" }))).toBe("MLWR3");
    const { rows } = await db.query(
      "select 1 from public.audit_log where organisation_id = $1 and action = 'work_rules.set'",
      [c.owner.orgId],
    );
    expect(rows).toHaveLength(1);
  });

  it("refuses a Lira card", async () => {
    await db.query("begin");
    try {
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: c.owner.id, role: "authenticated" }),
      ]);
      await db.query("select set_config('request.headers', $1, true)", [
        JSON.stringify({ "x-metalira-lira-card": "1" }),
      ]);
      await expect(
        db.query("select public.set_work_rules($1, $2)", [c.owner.orgId, TOMORROW]),
      ).rejects.toMatchObject({ code: "MLWR0" });
    } finally {
      await db.query("rollback");
    }
  });

  it("never lets a version change", async () => {
    await expect(
      db.query("update public.work_rules set break_minutes = 30 where organisation_id = $1", [
        c.owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLWR4" });
    await expect(
      db.query("delete from public.work_rules where organisation_id = $1", [c.owner.orgId]),
    ).rejects.toMatchObject({ code: "MLWR4" });
  });

  it("can't be read by another company", async () => {
    const read = await other.client.rpc("work_rule_versions", { p_organisation_id: c.owner.orgId });
    expect(codeOf(read)).toBe("P0002");
    const rows = await other.client
      .from("work_rules")
      .select("id")
      .eq("organisation_id", c.owner.orgId);
    expect(rows.data).toEqual([]);
  });
});

describe("breaks on the day", () => {
  it("auto: comes off, unless a manager says no break was taken", async () => {
    const c = await company("auto");
    await rules(c, { break_mode: "auto" });
    const day = await fullDay(c);
    expect(day.line).toMatchObject({ worked_minutes: 660, break_minutes: 60, break_state: "auto" });

    const set = await c.owner.client.rpc("set_line_break", {
      p_organisation_id: c.owner.orgId,
      p_line_id: day.line.id,
      p_took: false,
      p_minutes: 0,
      p_reason: "Alone on post, no relief",
    });
    expect(set.error).toBeNull();
    expect(await lineFor(day.assignment)).toMatchObject({
      worked_minutes: 720,
      break_minutes: 0,
      break_state: "not_taken",
    });
    // A line with a manager's record survives a rebuild.
    await refresh(c);
    expect((await lineFor(day.assignment)).id).toBe(day.line.id);
  });

  it("is left alone on paid breaks and on minutes set by hand", async () => {
    const paid = await company("paid");
    await rules(paid, { break_mode: "auto", break_paid: true });
    expect((await fullDay(paid)).line).toMatchObject({
      worked_minutes: 720,
      break_minutes: 0,
      break_state: "auto",
    });

    const hand = await company("hand");
    await rules(hand, { break_mode: "auto" });
    const day = await fullDay(hand);
    const fixed = await hand.owner.client.rpc("add_timesheet_correction", {
      p_organisation_id: hand.owner.orgId,
      p_line_id: day.line.id,
      p_kind: "set_minutes",
      p_minutes: 700,
      p_ot_minutes: 0,
      p_reason: "Agreed with the site",
    } as never);
    expect(fixed.error).toBeNull();
    expect(await lineFor(day.assignment)).toMatchObject({
      worked_minutes: 700,
      break_minutes: 0,
    });
  });

  it("asked: nothing comes off without a yes, and a short day isn't asked about", async () => {
    const c = await company("ask");
    await rules(c, { break_mode: "ask" });
    const day = await fullDay(c);
    expect(day.line).toMatchObject({ worked_minutes: 720, break_state: "missing" });
    await db.query(
      `insert into public.break_records (organisation_id, worker_id, kind, in_punch_id, happened_at, took, client_event_id, actor_id)
       values ($1, $2, 'answer', $3, now(), true, gen_random_uuid(), gen_random_uuid())`,
      [c.owner.orgId, day.worker, day.inPunch],
    );
    await refresh(c);
    expect(await lineFor(day.assignment)).toMatchObject({
      worked_minutes: 660,
      break_minutes: 60,
      break_state: "said_yes",
    });

    const short = await addWorker(c);
    const a = await rostered(c, short, DAY, "08:00", "12:00");
    await punchAt(c, short, a, "in", at(DAY, "08:00"));
    await punchAt(c, short, a, "out", at(DAY, "12:00"));
    await refresh(c);
    expect(await lineFor(a)).toMatchObject({ worked_minutes: 240, break_state: null });
  });

  it("clocked: the worker's own start and end come off, idempotently", async () => {
    const c = await company("record");
    await rules(c, { break_mode: "record" });
    const worker = await addWorker(c);
    const user = await createTestUser("br-worker");
    await db.query(
      `insert into public.memberships (organisation_id, user_id, role, worker_id) values ($1, $2, 'worker', $3)`,
      [c.owner.orgId, user.id, worker],
    );
    // A clock-in two hours ago, still open.
    const now = Date.now();
    const day = lagosToday(new Date(now - 7 * 3_600_000));
    const assignment = await rostered(c, worker, day, "00:00", "23:59");
    await punchAt(c, worker, assignment, "in", new Date(now - 7 * 3_600_000));
    const event = randomUUID();
    const tap = (kind: "start" | "end", minutesAgo: number, id: string = randomUUID()) =>
      user.client.rpc("record_break", {
        p_expected_organisation_id: c.owner.orgId,
        p_expected_worker_id: worker,
        p_client_event_id: id,
        p_kind: kind,
        p_took: null as unknown as boolean,
        p_device_time: new Date(now).toISOString(),
        p_elapsed_ms: minutesAgo * 60_000,
      });
    expect(codeOf(await tap("end", 200))).toBe("MLBR6");
    expect((await tap("start", 190, event)).error).toBeNull();
    expect((await tap("start", 190, event)).data).toMatchObject({ duplicate: true });
    expect(codeOf(await tap("start", 180))).toBe("MLBR6");
    expect((await tap("end", 145)).error).toBeNull();
    await punchAt(c, worker, assignment, "out", new Date(now - 60_000));
    await refresh(c, day);
    const line = await lineFor(assignment);
    expect(line).toMatchObject({ break_minutes: 45, break_state: "clocked" });
    expect(line.worked_minutes + line.ot_minutes).toBeGreaterThan(300);

    // Another worker's phone never records for this one.
    const stranger = await other.client.rpc("record_break", {
      p_expected_organisation_id: c.owner.orgId,
      p_expected_worker_id: worker,
      p_client_event_id: randomUUID(),
      p_kind: "start",
      p_took: null as unknown as boolean,
      p_device_time: new Date(now).toISOString(),
    });
    expect(stranger.error).not.toBeNull();
  });
});

describe("billing", () => {
  it.each([
    ["on_site", 720],
    ["paid", 660],
  ] as const)("bills %s time", async (billing, quantity) => {
    const c = await company(`bill-${billing}`);
    await rules(c, { break_mode: "auto", break_billing: billing });
    const day = await fullDay(c);
    const approved = await c.owner.client.rpc("approve_timesheet_line", {
      p_organisation_id: c.owner.orgId,
      p_line_id: day.line.id,
    });
    expect(approved.error).toBeNull();
    const { rows } = await db.query<{ quantity_minutes: number }>(
      "select quantity_minutes from public.work_units where timesheet_line_id = $1",
      [day.line.id],
    );
    expect(rows[0]!.quantity_minutes).toBe(quantity);
  });
});

describe("shift length cap", () => {
  it("warns by default and refuses only when the company chose to", async () => {
    const c = await company("cap");
    await rules(c, { cap_day_minutes: 600 });
    const w = await addWorker(c);
    const a = await rostered(c, w, DAY, "07:00", "19:00");
    /** The same assignment written again, with only this slice's trigger on. */
    const assignAgain = async () => {
      await db.query("begin");
      try {
        await db.query("alter table public.shift_assignments disable trigger user");
        await db.query(
          "alter table public.shift_assignments enable trigger shift_assignments_over_cap",
        );
        await db.query(
          `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date,
             worker_id, starts_at, ends_at, status)
           select gen_random_uuid(), organisation_id, shift_id, site_id, shift_date, $2, starts_at,
             ends_at, status from public.shift_assignments where id = $1`,
          [a, await addWorker(c)],
        );
      } finally {
        await db.query("rollback");
      }
    };
    await expect(assignAgain()).resolves.toBeUndefined();
    await rules(c, { cap_day_minutes: 600, block_over_cap: true }, "2021-01-01");
    await expect(assignAgain()).rejects.toMatchObject({ code: "MLWR5" });
  });
});
