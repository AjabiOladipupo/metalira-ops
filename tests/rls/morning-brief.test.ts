/**
 * Slice ML.1: whose morning brief is on, on which days and when it is ready (docs/PHASE_14.md "What
 * ML.1 built"). The facts in a brief are the screens' own reads and are tested where they live.
 * - The switch: an owner only, never through Lira, not while paused or on hold.
 * - A person reads and changes only their own, in the company they name.
 * - Working days: published shifts by the day they start (a night shift too), days off after one,
 *   leave, holidays, usual days, and people who don't clock in.
 * - morning_briefs_ready: once a person, never someone who stopped or saw theirs; secret key only.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { BRIEF_TIMES } from "@/lib/brief";
import { addDays } from "@/lib/dates";

import { liveClaims, pgClient } from "./helpers/supabase";

let db: pg.Client;
const org = randomUUID();
const other = randomUUID();
const U: Record<string, string> = {};
const W: Record<string, string> = {};
let today: string;
/** The next Monday, so that a test knows each day's name. */
let mon: string;

type State = {
  state: string;
  manager?: boolean;
  today?: string;
  time?: string;
  working?: boolean;
  ready?: boolean;
  morning?: boolean;
  stopped?: boolean;
  seen?: boolean;
  since?: string;
  next_on?: string | null;
  next_day?: string | null;
};

async function addUser(name: string): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'brief-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'),
       jsonb_build_object('full_name', $2::text), now(), now())`,
    [id, `${name} Manager`],
  );
  U[name] = id;
  return id;
}

async function addManager(name: string, role: string, orgId = org): Promise<void> {
  const id = U[name] ?? (await addUser(name));
  await db.query(
    `insert into public.memberships (organisation_id, user_id, role)
     values ($1, $2, $3::public.membership_role)`,
    [orgId, id, role],
  );
}

async function addWorker(name: string, extra: { usual?: number[]; start?: string } = {}) {
  const user = await addUser(name);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type,
       start_date, usual_work_days, job_title)
     values ($1, $2, $3, 'Worker', 'permanent', $4, $5, 'Guard') returning id::text`,
    [org, `MB-${randomUUID().slice(0, 8)}`, name, extra.start ?? "2025-01-06", extra.usual ?? null],
  );
  W[name] = rows[0]!.id;
  await db.query(
    `insert into public.memberships (organisation_id, user_id, role, worker_id)
     values ($1, $2, 'worker', $3)`,
    [org, user, W[name]],
  );
}

/** Setup as the table owner, with triggers and foreign keys aside. */
async function aside(...steps: [sql: string, params: unknown[]][]): Promise<void> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    for (const [sql, params] of steps) await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** A shift on that day, published or not; a night shift ends at 06:00 the next day. */
async function shift(name: string, day: string, { night = false, published = true } = {}) {
  const [shiftId, assignment, site] = [randomUUID(), randomUUID(), randomUUID()];
  const from = `${day}T${night ? "18" : "07"}:00:00+01:00`;
  const to = night ? `${addDays(day, 1)}T06:00:00+01:00` : `${day}T19:00:00+01:00`;
  await aside(
    // Its own office, so the shift needs no contract.
    [
      "insert into public.sites (id, organisation_id, name, kind) values ($1::uuid, $2, $1::text, 'office')",
      [site, org],
    ],
    [
      `insert into public.shifts (id, organisation_id, post_id, site_id, shift_date, starts_at, ends_at, required_count)
       values ($1, $2, gen_random_uuid(), $3, $4, $5, $6, 1)`,
      [shiftId, org, site, day, from, to],
    ],
    [
      `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [assignment, org, shiftId, site, day, W[name], from, to],
    ],
    [
      `insert into public.roster_publications (organisation_id, site_id, week_start, version, snapshot)
       select $1, $2, $3::date - (extract(isodow from $3::date)::integer - 1), 1,
         case when $5 then jsonb_build_array(jsonb_build_object('a', $4::text)) else '[]'::jsonb end`,
      [org, site, day, assignment, published],
    ],
  );
}

type Extra = { channel?: string; headers?: string };

async function as<T extends pg.QueryResultRow>(
  name: string,
  sql: string,
  params: unknown[] = [],
  extra: Extra = {},
): Promise<T[]> {
  await db.query("begin");
  try {
    const claims = await liveClaims(db, { sub: U[name], role: "authenticated" });
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    if (extra.channel) {
      await db.query("select set_config('metalira.audit_channel', $1, true)", [extra.channel]);
    }
    if (extra.headers) {
      await db.query("select set_config('request.headers', $1, true)", [extra.headers]);
    }
    await db.query("set local role authenticated");
    const { rows } = await db.query<T>(sql, params);
    await db.query("commit");
    return rows;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "none";
  } catch (error) {
    return (error as { code?: string }).code ?? "no code";
  }
}

const mine = async (name: string, company = org) =>
  (await as<{ s: State }>(name, "select public.morning_brief_state($1) as s", [company]))[0]!.s;
/** The same at a chosen moment, Lagos time. */
const at = async (name: string, day: string, time = "08:00") =>
  (
    await db.query<{ s: State }>("select private.brief_state_at($1, $2, $3) as s", [
      org,
      U[name],
      `${day}T${time}:00+01:00`,
    ])
  ).rows[0]!.s;
const setBrief = (name: string, mode: string, time = "07:00", extra?: Extra) =>
  as(name, "select public.set_company_brief($1, $2, $3)", [org, mode, time], extra);
const setMine = (name: string, on: boolean, company = org, extra?: Extra) =>
  as(name, "select public.set_my_morning_brief($1, $2)", [company, on], extra);
const seen = async (name: string, on: string, company = org) =>
  (
    await as<{ ok: boolean }>(name, "select public.mark_morning_brief_seen($1, $2) as ok", [
      company,
      on,
    ])
  )[0]!.ok;
const readyBetween = async (from: string, to: string) => {
  const { rows } = await db.query<{ user_id: string; brief_on: string; is_manager: boolean }>(
    `select user_id::text, brief_on::text, is_manager
     from private.morning_briefs_ready($1, $2) where organisation_id = $3`,
    [from, to, org],
  );
  return rows.map((r) => Object.keys(U).find((k) => U[k] === r.user_id)).sort();
};
const mode = (value: string) =>
  db.query("update public.organisations set brief_mode = $2, brief_time = '07:00' where id = $1", [
    org,
    value,
  ]);

beforeAll(async () => {
  db = await pgClient();
  await db.query(
    "insert into public.organisations (id, name) values ($1, 'Brief Test Ltd'), ($2, 'Other Brief Ltd')",
    [org, other],
  );
  today = (await db.query<{ d: string }>("select private.org_today($1)::text as d", [org])).rows[0]!
    .d;
  const isoDay = new Date(`${today}T12:00:00Z`).getUTCDay() || 7;
  mon = addDays(today, 8 - isoDay);

  await addManager("owner", "owner");
  await addManager("superadmin", "super_admin");
  await addManager("hr", "hr");
  await addManager("stranger", "owner", other);
  // One person, two companies.
  await addManager("two", "finance");
  await addManager("two", "owner", other);

  await addWorker("office");
  await addWorker("weekend", { usual: [6, 7] });
  await addWorker("nights");
  await addWorker("draft");
  await addWorker("leaver");
  await addWorker("soon", { start: addDays(today, 40) });
  await addWorker("noclock");
  await addWorker("away");
  await db.query("update public.workers set status = 'ended', end_date = $2::date where id = $1", [
    W.leaver,
    addDays(today, -1),
  ]);
}, 120_000);

beforeEach(async () => {
  await mode("everyone");
  await db.query("delete from private.morning_brief_people where organisation_id = any ($1)", [
    [org, other],
  ]);
});

afterAll(async () => {
  await db.query("update public.organisations set brief_mode = 'off' where id = any ($1)", [
    [org, other],
  ]);
  await db.end();
});

describe("the company's switch", () => {
  it("is off for a new company, at 07:00", async () => {
    const id = randomUUID();
    await db.query("insert into public.organisations (id, name) values ($1, 'New Brief Ltd')", [
      id,
    ]);
    const { rows } = await db.query(
      "select brief_mode, brief_time::text as t from public.organisations where id = $1",
      [id],
    );
    expect(rows[0]).toEqual({ brief_mode: "off", t: "07:00:00" });
  });

  it("is an owner's only, on screen only, and writes one audit row a change", async () => {
    await mode("off");
    for (const who of ["superadmin", "hr", "office", "stranger"]) {
      expect(await codeOf(setBrief(who, "everyone")), who).toBe("42501");
    }
    expect(await codeOf(setBrief("owner", "everyone", "07:00", { channel: "lira" }))).toBe("MLMB0");
    const card = { headers: JSON.stringify({ "x-metalira-lira-card": "x" }) };
    expect(await codeOf(setBrief("owner", "everyone", "07:00", card))).toBe("MLMB0");
    expect(await codeOf(setMine("owner", false, org, card))).toBe("MLMB0");
    await setBrief("owner", "managers", "06:30");
    await setBrief("owner", "managers", "06:30");
    const { rows } = await db.query(
      `select before, after from public.audit_log
       where organisation_id = $1 and action = 'company.brief_changed'`,
      [org],
    );
    expect(rows).toEqual([
      {
        before: { brief_mode: "off", brief_time: "07:00" },
        after: { brief_mode: "managers", brief_time: "06:30" },
      },
    ]);
    expect(
      await codeOf(
        as("owner", "update public.organisations set brief_mode = 'everyone' where id = $1", [org]),
      ),
    ).toBe("42501");
  });

  it("takes the app's times and no others", async () => {
    for (const time of BRIEF_TIMES) {
      expect(await codeOf(setBrief("owner", "everyone", time)), time).toBe("none");
    }
    for (const time of ["04:30", "11:30", "07:15", "7:00", "", "07:00; drop"]) {
      expect(await codeOf(setBrief("owner", "everyone", time)), time).toBe("22023");
    }
  });

  it("managers only leaves the phone app out", async () => {
    await mode("managers");
    expect((await mine("hr")).state).toBe("on");
    expect((await mine("office")).state).toBe("off");
    await mode("everyone");
    expect(await mine("office")).toMatchObject({ state: "on", manager: false });
    // Left, or not started yet.
    expect((await mine("leaver")).state).toBe("off");
    expect((await mine("soon")).state).toBe("off");
  });

  it("stops while Metalira has paused Lira, or the company is on hold", async () => {
    const pause = (feature: string, killed: boolean) =>
      db.query(
        `insert into private.platform_feature_kills (subject_organisation_id, feature, killed, reason, set_by)
         values ($1, $2, $3, 'Test', $4)`,
        [org, feature, killed, U.owner],
      );
    await pause("worker_lira", true);
    expect([(await mine("hr")).state, (await mine("office")).state]).toEqual(["on", "paused"]);
    await pause("worker_lira", false);
    await pause("lira", true);
    expect([(await mine("hr")).state, (await mine("office")).state]).toEqual(["paused", "paused"]);
    expect(await codeOf(setBrief("owner", "everyone", "08:00"))).toBe("MLFK1");
    expect(await codeOf(setBrief("owner", "off"))).toBe("none");
    await pause("lira", false);
    await mode("everyone");
    await db.query("begin");
    await db.query(
      `insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by)
       values ($1, 'suspend', 'Test', $2)`,
      [org, U.owner],
    );
    const { rows } = await db.query<{ s: State }>(
      "select private.brief_state_at($1, $2, now()) as s",
      [org, U.hr],
    );
    const { rows: ready } = await db.query(
      "select 1 from private.morning_briefs_ready($1, $2) where organisation_id = $3",
      [`${mon}T05:00:00Z`, `${mon}T07:00:00Z`, org],
    );
    await db.query("rollback");
    expect(rows[0]!.s).toEqual({ state: "held" });
    expect(ready).toEqual([]);
  });

  it("doesn't ask for the company's Lira", async () => {
    const { rows } = await db.query("select lira_enabled from public.organisations where id = $1", [
      org,
    ]);
    expect(rows[0].lira_enabled).toBe(false);
    expect((await mine("owner")).state).toBe("on");
  });
});

describe("a person's own", () => {
  it("is stopped and started by them alone, in that company alone", async () => {
    await db.query("update public.organisations set brief_mode = 'everyone' where id = $1", [
      other,
    ]);
    await setMine("two", false);
    expect((await mine("two")).stopped).toBe(true);
    expect((await mine("two", other)).stopped).toBe(false);
    expect((await mine("hr")).stopped).toBe(false);
    await setMine("two", true);
    expect((await mine("two")).stopped).toBe(false);
    expect(await codeOf(setMine("stranger", false))).toBe("MLMB1");
    expect((await mine("stranger")).state).toBe("off");
  });

  it("is theirs to stop on the phone app too, and says so in the activity log", async () => {
    await setMine("office", false);
    await setMine("office", false);
    expect((await mine("office")).stopped).toBe(true);
    await setMine("office", true);
    expect((await mine("office")).stopped).toBe(false);
    const { rows } = await db.query(
      `select action, after from public.audit_log
       where organisation_id = $1 and actor_id = $2 order by at`,
      [org, U.office],
    );
    expect(rows).toEqual([
      { action: "morning_brief.stopped", after: { on: false } },
      { action: "morning_brief.started", after: { on: true } },
    ]);
  });

  it("can't be read by anyone, an owner and the secret key included", async () => {
    await setMine("hr", false);
    expect(await codeOf(as("owner", "select * from private.morning_brief_people"))).toBe("42501");
    await db.query("begin");
    await db.query("set local role service_role");
    expect(await codeOf(db.query("select * from private.morning_brief_people"))).toBe("42501");
    await db.query("rollback");
  });

  it("is kept, like every private table of Phase 14, under row-level security with no grant", async () => {
    const { rows } = await db.query<{ t: string; rls: boolean; open: boolean }>(
      `select c.relname as t, c.relrowsecurity as rls,
         exists (
           select 1 from unnest(array['anon', 'authenticated', 'service_role']) r
           where has_table_privilege(r, c.oid, 'select, insert, update, delete')
         ) as open
       from pg_class c
       where c.relnamespace = 'private'::regnamespace and c.relkind = 'r'
         and c.relname ~ '^(chat_|phone_alert|morning_brief)'
         and exists (
           select 1 from pg_attribute a
           where a.attrelid = c.oid and a.attname = 'organisation_id' and not a.attisdropped
         )`,
    );
    expect(rows.map((r) => r.t)).toEqual(
      expect.arrayContaining([
        "chat_message_history",
        "chat_group_work",
        "chat_group_problems",
        "morning_brief_people",
      ]),
    );
    expect(rows.filter((r) => !r.rls || r.open)).toEqual([]);
  });

  it("is seen only today, once it is ready, and leaves no trail", async () => {
    // Ready now whatever the hour and the day: every day is a working day for this one.
    await addWorker("daily", { usual: [1, 2, 3, 4, 5, 6, 7] });
    const now = await mine("daily");
    if (!now.ready) {
      // Before 07:00 in Lagos.
      expect(await seen("daily", today)).toBe(false);
      return;
    }
    expect(await seen("daily", addDays(today, 1))).toBe(false);
    expect(await seen("daily", addDays(today, -1))).toBe(false);
    expect((await mine("daily")).seen).toBe(false);
    expect(await seen("daily", today)).toBe(true);
    expect((await mine("daily")).seen).toBe(true);
    expect((await at("daily", addDays(today, 1))).seen).toBe(false);
    const { rows } = await db.query(
      `select count(*)::integer as n from public.audit_log
       where organisation_id = $1 and action like 'morning_brief%' and actor_id = $2`,
      [org, U.daily],
    );
    expect(rows[0].n).toBe(0);
  });
});

describe("working days", () => {
  it("the company's week, not a holiday, with the last and the next one said", async () => {
    const thu = addDays(mon, 3);
    const fri = addDays(mon, 4);
    expect(await at("hr", mon)).toMatchObject({
      working: true,
      ready: true,
      next_day: addDays(mon, 1),
    });
    expect(await at("hr", mon, "06:59")).toMatchObject({
      working: true,
      ready: false,
      next_on: mon,
    });
    expect(await at("hr", mon, "07:00")).toMatchObject({ ready: true, next_on: addDays(mon, 1) });
    expect(await at("hr", fri)).toMatchObject({ ready: true, next_day: addDays(mon, 7) });
    expect(await at("hr", addDays(mon, 5))).toMatchObject({ working: false, ready: false });
    // Monday's covers what was decided since Friday's.
    expect(Date.parse((await at("hr", addDays(mon, 7))).since!)).toBe(
      Date.parse(`${fri}T07:00:00+01:00`),
    );
    await db.query(
      "insert into public.public_holidays (organisation_id, holiday_date, name) values ($1, $2, 'Test day')",
      [org, thu],
    );
    for (const who of ["hr", "office"]) {
      expect((await at(who, thu)).working, who).toBe(false);
      expect((await at(who, addDays(mon, 2))).next_day, who).toBe(fri);
    }
  });

  it("someone's own usual days", async () => {
    expect((await at("weekend", mon)).working).toBe(false);
    expect((await at("weekend", addDays(mon, 5))).working).toBe(true);
  });

  it("a night shift is the day it starts; the morning it ends is a day off", async () => {
    const [night, dayOff, again] = [mon, addDays(mon, 1), addDays(mon, 2)];
    await shift("nights", night, { night: true });
    await shift("nights", again, { night: true });
    expect(await at("nights", night)).toMatchObject({
      working: true,
      ready: true,
      next_day: again,
    });
    // 08:00, two hours after the shift ended.
    expect(await at("nights", dayOff)).toMatchObject({ working: false, ready: false });
    expect(await at("nights", again)).toMatchObject({ working: true, morning: true });
    expect(await at("nights", again, "17:30")).toMatchObject({ ready: true, morning: false });
    // A weekday without a shift is a day off for someone on the rota, a Saturday with one isn't.
    expect((await at("nights", addDays(mon, 3))).working).toBe(false);
    await shift("nights", addDays(mon, 5));
    expect((await at("nights", addDays(mon, 5))).working).toBe(true);
    // Two nights in a row: this morning's end doesn't hide tonight's.
    await shift("nights", addDays(mon, 6), { night: true });
    await shift("nights", addDays(mon, 7), { night: true });
    expect((await at("nights", addDays(mon, 7))).working).toBe(true);
  });

  it("a shift not published yet says nothing", async () => {
    await shift("draft", addDays(mon, 5), { published: false });
    expect((await at("draft", addDays(mon, 5))).working).toBe(false);
    expect((await at("draft", mon)).working).toBe(true);
  });

  it("someone who doesn't clock in goes by their usual days, whatever shifts were around", async () => {
    await shift("noclock", mon);
    expect((await at("noclock", addDays(mon, 1))).working).toBe(false);
    await aside([
      `insert into public.attendance_settings (organisation_id, version, scope, worker_id, attendance, effective_from, created_by)
       values ($1, 1, 'worker', $2, 'off', $3, $4)`,
      [org, W.noclock, addDays(mon, 1), U.owner],
    ]);
    expect((await at("noclock", addDays(mon, 1))).working).toBe(true);
    expect((await at("noclock", addDays(mon, 5))).working).toBe(false);
  });

  it("no brief on approved leave, with or without a shift planned; a request waiting changes nothing", async () => {
    const leave = (from: string, to: string, status: string): [string, unknown[]] => [
      `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
         start_date, end_date, days, status)
       values ($1, $2, gen_random_uuid(), extract(year from $3::date), $3, $4, 1, $5)`,
      [org, W.away, from, to, status],
    ];
    await aside(
      leave(mon, addDays(mon, 1), "approved"),
      leave(addDays(mon, 2), addDays(mon, 2), "pending_line_manager"),
    );
    expect((await at("away", mon)).working).toBe(false);
    expect((await at("away", addDays(mon, 2))).working).toBe(true);
    expect(Date.parse((await at("away", addDays(mon, 2))).since!)).toBeLessThan(
      Date.parse(`${mon}T00:00:00+01:00`),
    );
  });
});

describe("leave_request_list", () => {
  it("gives a role whose Leave is hidden its own reportees only", async () => {
    const desk = async (name: string, hidden: string[]) => {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.custom_roles (organisation_id, name, packs, areas)
         values ($1, $2, '{hr}', array(select a from unnest(private.app_areas()) a where a <> all ($3)))
         returning id::text`,
        [org, name, hidden],
      );
      const user = await addUser(name);
      const { rows: joined } = await db.query<{ id: string }>(
        `insert into public.memberships (organisation_id, user_id, role, custom_role_id)
         values ($1, $2, 'custom', $3) returning id::text`,
        [org, user, rows[0]!.id],
      );
      return joined[0]!.id;
    };
    await desk("shows", []);
    const hides = await desk("hides", ["leave"]);
    const type = randomUUID();
    const leave = (worker: string): [string, unknown[]] => [
      `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
         start_date, end_date, days, status)
       values ($1, $2, $3, extract(year from $4::date), $4, $4, 1, 'approved')`,
      [org, worker, type, addDays(mon, 60)],
    ];
    await aside(
      [
        "insert into public.leave_types (id, organisation_id, code, name) values ($1, $2, 'mb', 'Test leave')",
        [type, org],
      ],
      leave(W.office!),
      leave(W.weekend!),
    );
    const listed = async (name: string) =>
      (
        await as<{ worker_id: string }>(
          name,
          "select worker_id::text from public.leave_request_list($1, null, $2, $2)",
          [org, addDays(mon, 60)],
        )
      )
        .map((r) => r.worker_id)
        .sort();
    const both = [W.office!, W.weekend!].sort();
    for (const who of ["owner", "hr", "shows"]) expect(await listed(who), who).toEqual(both);
    expect(await listed("hides")).toEqual([]);
    await db.query("update public.workers set line_manager_membership_id = $2 where id = $1", [
      W.weekend,
      hides,
    ]);
    expect(await listed("hides")).toEqual([W.weekend]);
  });
});

describe("whose brief became ready", () => {
  const [before, after] = [
    (day: string) => `${day}T05:59:00Z`,
    (day: string) => `${day}T06:00:00Z`,
  ];

  it("names each person once, on their working days, at the company's time", async () => {
    const sat = addDays(mon, 5);
    const names = await readyBetween(before(mon), after(mon));
    expect(names).toEqual(expect.arrayContaining(["owner", "superadmin", "hr", "two", "office"]));
    for (const not of ["weekend", "leaver", "soon", "stranger", "away"]) {
      expect(names, not).not.toContain(not);
    }
    expect(await readyBetween(after(mon), `${mon}T12:00:00Z`)).toEqual([]);
    expect(await readyBetween(before(sat), after(sat))).toContain("weekend");
    expect(await readyBetween(before(sat), after(sat))).not.toContain("office");
    // Asked again from where the last ask ended, across a midnight: nobody is missed.
    expect(await readyBetween(`${mon}T20:00:00Z`, after(addDays(mon, 1)))).toContain("hr");
  });

  it("leaves out who stopped theirs or has seen it, and everyone when it is off", async () => {
    await setMine("hr", false);
    await db.query(
      `insert into private.morning_brief_people (organisation_id, user_id, seen_on) values ($1, $2, $3)`,
      [org, U.superadmin, mon],
    );
    const names = await readyBetween(before(mon), after(mon));
    expect(names).toContain("owner");
    expect(names).not.toContain("hr");
    expect(names).not.toContain("superadmin");
    await mode("managers");
    expect(await readyBetween(before(mon), after(mon))).not.toContain("office");
    await mode("off");
    expect(await readyBetween(before(mon), after(mon))).toEqual([]);
  });

  it("answers quickly for a company of 1,000", async () => {
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `with made as (
           insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
           select $1, 'BIG-' || g, 'Big', 'Worker', 'permanent', '2025-01-06' from generate_series(1, 1000) g
           returning id
         )
         insert into public.memberships (organisation_id, user_id, role, worker_id, packs)
         select $1, gen_random_uuid(), 'worker', id, array['worker']::public.membership_role[] from made`,
        [org],
      );
      await db.query("analyze public.workers");
      const from = Date.now();
      const { rows } = await db.query(
        "select 1 from private.morning_briefs_ready($1, $2) where organisation_id = $3",
        [before(mon), after(mon), org],
      );
      expect(rows.length).toBeGreaterThan(1000);
      expect(Date.now() - from).toBeLessThan(3_000);
      const one = Date.now();
      await db.query("select private.brief_state_at($1, $2, now())", [org, U.office]);
      expect(Date.now() - one).toBeLessThan(300);
    } finally {
      await db.query("rollback");
    }
  });

  it("is the secret key's only, a day at most", async () => {
    const sql = "select * from public.morning_briefs_ready($1, $2)";
    expect(await codeOf(as("owner", sql, [before(mon), after(mon)]))).toBe("42501");
    await db.query("begin");
    await db.query("set local role service_role");
    expect(await codeOf(db.query(sql, [before(mon), after(mon)]))).toBe("none");
    expect(await codeOf(db.query(sql, [before(mon), after(addDays(mon, 2))]))).toBe("22023");
    await db.query("rollback");
  });
});

describe("a worker's pay day", () => {
  it("is said within 3 days, for someone paid here", async () => {
    await addWorker("paid");
    // The company's own pay day is 5 days gone, so only the run's date can be near.
    await aside([
      "update public.organisations set pay_day = extract(day from $2::date - 5)::integer where id = $1",
      [org, today],
    ]);
    const payDay = async () =>
      (
        await as<{ d: string | null }>("paid", "select public.my_brief_pay_day($1)::text as d", [
          org,
        ])
      )[0]!.d;
    const { rows: cycle } = await db.query<{ s: string; e: string }>(
      "select period_start::text as s, period_end::text as e from private.payroll_period_for($1, $2)",
      [org, today],
    );
    const { s, e } = cycle[0]!;
    const run = (payDate: string): [string, unknown[]] => [
      `insert into public.payroll_runs (organisation_id, kind, status, period_start, period_end, pay_date, rule_set_id, prepared_by)
       values ($1, 'regular', 'draft', $2, $3, $4, gen_random_uuid(), $5)`,
      [org, s, e, payDate, U.owner],
    ];
    // The run's own guard asks for a rule set, which has nothing to do with its pay day.
    await aside(
      ["alter table public.payroll_runs disable trigger payroll_runs_guard", []],
      run(addDays(today, 2)),
      ["alter table public.payroll_runs enable always trigger payroll_runs_guard", []],
    );
    // No pay rate: not someone payroll pays.
    expect(await payDay()).toBeNull();
    await aside([
      `insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo, housing_kobo, transport_kobo,
         other_allowances_kobo, effective_from)
       values ($1, $2, 'monthly', 10000000, 0, 0, 0, '2025-01-06')`,
      [org, W.paid],
    ]);
    expect(await payDay()).toBe(addDays(today, 2));
    await aside([
      `insert into public.worker_pay_exclusions (organisation_id, worker_id, version, excluded, effective_from, reason, created_by)
       values ($1, $2, 1, true, $3, 'Paid by the agency', $4)`,
      [org, W.paid, s, U.owner],
    ]);
    expect(await payDay()).toBeNull();
    // A manager login with no record has none.
    expect(
      (
        await as<{ d: string | null }>("hr", "select public.my_brief_pay_day($1)::text as d", [org])
      )[0]!.d,
    ).toBeNull();
  });
});
