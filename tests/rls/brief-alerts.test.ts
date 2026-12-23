/**
 * Slice ML.2: a phone alert when the morning brief is ready (docs/PHASE_14.md "What ML.2 built").
 * - One a day each, at the later of the brief's time and 30 minutes before a shift, or a manager's
 *   own hours; never to someone who stopped or saw it, took off their tick, or has no phone for it.
 * - One person from each company in turn, and two runs at once tell nobody twice.
 * Whose brief is ready on a day (private.briefs_ready_on) is tested in morning-brief.test.ts.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { liveClaims, pgClient } from "./helpers/supabase";

/** A key of this test's own, so another file's devices are never claimed here. */
const KEY = randomBytes(12).toString("base64url");
let db: pg.Client;
let [big, small] = ["", ""];
const U: Record<string, string> = {};
const W: Record<string, string> = {};
let today: string;

async function addUser(name: string): Promise<string> {
  U[name] = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'brief-alert-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'), '{}', now(), now())`,
    [U[name]],
  );
  return U[name]!;
}

async function company(name: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.organisations (name, brief_mode, brief_time, default_work_days, alert_work_from, alert_work_to)
     values ($1, 'everyone', '07:00', '{1,2,3,4,5,6,7}', '08:00', '17:00') returning id::text`,
    [name],
  );
  return rows[0]!.id;
}

async function addManager(name: string, org: string) {
  await db.query(
    "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, 'ops_manager')",
    [org, U[name] ?? (await addUser(name))],
  );
}

async function addWorker(name: string, org: string) {
  const user = await addUser(name);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
     values ($1, $2, $3, 'Worker', 'permanent', '2025-01-06') returning id::text`,
    [org, `BA-${randomUUID().slice(0, 8)}`, name],
  );
  W[name] = rows[0]!.id;
  await db.query(
    "insert into public.memberships (organisation_id, user_id, role, worker_id) values ($1, $2, 'worker', $3)",
    [org, user, W[name]],
  );
}

async function as<T extends pg.QueryResultRow>(name: string, sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    const claims = await liveClaims(db, { sub: U[name], role: "authenticated" });
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    await db.query("set local role authenticated");
    const { rows } = await db.query<T>(sql, params);
    await db.query("commit");
    return rows;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

const turnOn = (name: string, org: string, key = KEY) =>
  as(name, "select public.phone_alert_save($1, $2, $3, $4, $5, $6)", [
    org,
    W[name] ? "m" : "app",
    `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
    Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString("base64url"),
    randomBytes(16).toString("base64url"),
    key,
  ]);

/** Names in the order they were claimed, at a Lagos time today. */
async function claim(time: string, people = 100, conn = db): Promise<string[]> {
  const { rows } = await conn.query<{ user_id: string; organisation_id: string }>(
    "select * from private.phone_alert_claim_briefs($1, $2, $3)",
    [KEY, people, `${today}T${time}:00+01:00`],
  );
  return rows.map((r) => Object.keys(U).find((k) => U[k] === r.user_id)!).sort();
}

/** A published shift today from an hour, for 8 hours. */
async function shift(name: string, org: string, from: string) {
  const [shiftId, assignment, site] = [randomUUID(), randomUUID(), randomUUID()];
  const starts = `${today}T${from}:00+01:00`;
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query(
    "insert into public.sites (id, organisation_id, name, kind) values ($1::uuid, $2, $1::text, 'office')",
    [site, org],
  );
  await db.query(
    `insert into public.shifts (id, organisation_id, post_id, site_id, shift_date, starts_at, ends_at, required_count)
     values ($1, $2, gen_random_uuid(), $3, $4, $5::timestamptz, $5::timestamptz + interval '8 hours', 1)`,
    [shiftId, org, site, today, starts],
  );
  await db.query(
    `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at)
     values ($1, $2, $3, $4, $5, $6, $7::timestamptz, $7::timestamptz + interval '8 hours')`,
    [assignment, org, shiftId, site, today, W[name], starts],
  );
  await db.query(
    `insert into public.roster_publications (organisation_id, site_id, week_start, version, snapshot)
     select $1, $2, $3::date - (extract(isodow from $3::date)::integer - 1), 1,
       jsonb_build_array(jsonb_build_object('a', $4::text))`,
    [org, site, today, assignment],
  );
  await db.query("commit");
}

beforeAll(async () => {
  db = await pgClient();
  big = await company("Big Brief Ltd");
  small = await company("Small Brief Ltd");
  today = (await db.query<{ d: string }>("select private.org_today($1)::text as d", [big])).rows[0]!
    .d;
  for (const name of ["ann", "ben", "cee"]) await addManager(name, big);
  await addManager("sue", small);
  // Ann works in both.
  await addManager("ann", small);
  await addWorker("ada", big);
  await addWorker("nite", big);
  await shift("nite", big, "18:00");
});

beforeEach(async () => {
  for (const table of [
    "phone_alert_devices",
    "phone_alert_days",
    "phone_alert_settings",
    "morning_brief_people",
  ]) {
    await db.query(`delete from private.${table} where organisation_id = any ($1)`, [[big, small]]);
  }
});

afterAll(async () => {
  await db.query("delete from private.phone_alert_devices where organisation_id = any ($1)", [
    [big, small],
  ]);
  await db.query("update public.organisations set brief_mode = 'off' where id = any ($1)", [
    [big, small],
  ]);
  await db.end();
});

describe("when the alert comes", () => {
  it("at the brief's time, or 30 minutes before a shift, or when a manager's hours begin; once a day", async () => {
    for (const name of ["ann", "ben", "ada", "nite"]) await turnOn(name, big);
    // Ben's hours begin at 9.
    await as(
      "ben",
      "select public.phone_alert_choose($1, true, '09:00', '20:00', '{1,2,3,4,5,6,7}')",
      [big],
    );
    expect(await claim("06:59")).toEqual([]);
    expect(await claim("07:00")).toEqual(["ann"]);
    // Ada has no rota: the company's hours, from 08:00, 30 minutes before.
    expect(await claim("07:30")).toEqual(["ada"]);
    expect(await claim("09:00")).toEqual(["ben"]);
    expect(await claim("17:29")).toEqual([]);
    expect(await claim("17:30")).toEqual(["nite"]);
    expect(await claim("18:00")).toEqual([]);
  });

  it("not to someone who stopped theirs, saw it, took off their tick, or has no phone that can be told", async () => {
    for (const name of ["ann", "ben", "cee"]) await turnOn(name, big);
    await turnOn("sue", small, "z".repeat(16));
    await db.query(
      `insert into private.morning_brief_people (organisation_id, user_id, stopped, seen_on)
       values ($1, $2, true, null), ($1, $3, false, $4)`,
      [big, U.ann, U.ben, today],
    );
    await as(
      "cee",
      "select public.phone_alert_choose($1, true, '07:00', '20:00', '{1,2,3,4,5,6,7}', false)",
      [big],
    );
    expect(await claim("10:00")).toEqual([]);
    // The tick is theirs to put back, and leaving it out of a change keeps it.
    await as(
      "cee",
      "select public.phone_alert_choose($1, false, '07:00', '20:00', '{1,2,3,4,5,6,7}')",
      [big],
    );
    expect(await claim("10:00")).toEqual([]);
    await as(
      "cee",
      "select public.phone_alert_choose($1, false, '07:00', '20:00', '{1,2,3,4,5,6,7}', true)",
      [big],
    );
    expect(await claim("10:00")).toEqual(["cee"]);
  });

  it("nobody while the brief is off, paused or the company is held", async () => {
    await turnOn("ann", big);
    await turnOn("ada", big);
    await db.query("update public.organisations set brief_mode = 'managers' where id = $1", [big]);
    expect(await claim("10:00")).toEqual(["ann"]);
    await db.query("delete from private.phone_alert_days where organisation_id = $1", [big]);
    await db.query("update public.organisations set brief_mode = 'off' where id = $1", [big]);
    expect(await claim("10:00")).toEqual([]);
    await db.query("update public.organisations set brief_mode = 'everyone' where id = $1", [big]);
    const kill = (on: boolean) =>
      db.query(
        `insert into private.platform_feature_kills (subject_organisation_id, feature, killed, reason, set_by)
         values ($1, 'lira', $2, 'Test pause', $3)`,
        [big, on, U.ann],
      );
    await kill(true);
    expect(await claim("10:00")).toEqual([]);
    await kill(false);
    await db.query(
      `insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by)
       values ($1, 'suspend', 'Test hold', $2)`,
      [big, U.ann],
    );
    expect(await claim("10:00")).toEqual([]);
    await db.query(
      `update private.platform_company_holds set lifted_at = now(), lifted_by = $2, lift_reason = 'Test clean-up'
       where subject_organisation_id = $1 and lifted_at is null`,
      [big, U.ann],
    );
    expect(await claim("10:00")).toEqual(["ada", "ann"]);
  });
});

describe("across companies", () => {
  it("one from each in turn, and someone in two gets one from each", async () => {
    for (const name of ["ann", "ben", "cee"]) await turnOn(name, big);
    await turnOn("sue", small);
    const first = await claim("10:00", 2);
    expect(first).toContain("sue");
    expect(await claim("10:00", 2)).toHaveLength(2);
    expect(await claim("10:00", 2)).toEqual([]);
    await turnOn("ann", small);
    expect(await claim("10:00")).toEqual(["ann"]);
  });

  it("the company where fewest were told today comes first, in the next call too", async () => {
    for (const name of ["ann", "ben", "cee"]) await turnOn(name, big);
    await turnOn("sue", small);
    const order: string[] = [];
    // One at a time: after its first, the big company waits for the small one's.
    for (let i = 0; i < 4; i += 1) order.push(...(await claim("10:00", 1)));
    expect(order.slice(0, 2)).toContain("sue");
    expect(order).toHaveLength(4);
  });

  it("two runs at the same moment tell nobody twice", async () => {
    for (const name of ["ann", "ben", "cee"]) await turnOn(name, big);
    const other = await pgClient();
    try {
      await Promise.all([db.query("begin"), other.query("begin")]);
      const first = await claim("10:00");
      const waiting = claim("10:00", 100, other);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await db.query("commit");
      expect(first).toEqual(["ann", "ben", "cee"]);
      expect(await waiting).toEqual([]);
      await other.query("commit");
    } finally {
      await other.end();
    }
  });

  it("someone nothing reached is asked for again, in that company only", async () => {
    await turnOn("ann", big);
    await turnOn("ann", small);
    expect(await claim("10:00")).toEqual(["ann", "ann"]);
    await db.query("begin");
    await db.query("set local role service_role");
    await db.query("select public.phone_alert_result('{}', $1, null, $2)", [[U.ann], [small]]);
    await db.query("commit");
    const { rows } = await db.query<{ organisation_id: string }>(
      "select organisation_id::text from private.phone_alert_claim_briefs($1, 100, $2)",
      [KEY, `${today}T10:00:00+01:00`],
    );
    expect(rows).toEqual([{ organisation_id: small }]);
  });
});

describe("what the person sees and who may ask", () => {
  it("their tick, and whether they have a brief at all", async () => {
    const state = async () =>
      (
        await as<{ s: { brief: boolean; has_brief: boolean } }>(
          "ann",
          "select public.phone_alert_state($1, $2) as s",
          [big, KEY],
        )
      )[0]!.s;
    expect(await state()).toMatchObject({ brief: true, has_brief: true });
    await db.query(
      "insert into private.morning_brief_people (organisation_id, user_id, stopped) values ($1, $2, true)",
      [big, U.ann],
    );
    expect((await state()).has_brief).toBe(false);
  });

  it("only the server's key claims, and the job is known to the system page", async () => {
    const { rows } = await db.query(
      `select r from unnest(array['anon', 'authenticated']) r
       where has_function_privilege(r, 'public.phone_alert_claim_briefs(text, integer)', 'execute')
         or has_function_privilege(r, 'public.phone_alert_result(uuid[], uuid[], uuid, uuid[])', 'execute')`,
    );
    expect(rows).toEqual([]);
    const job = await db.query(
      "select 'brief-alerts' = any (private.platform_job_names()) as known",
    );
    expect(job.rows).toEqual([{ known: true }]);
  });
});
