/**
 * Slice 14.5: phone alerts, quiet hours and Urgent (docs/PHASE_14.md "What 14.5 built").
 * - Nobody signed in and no API key reads a device; only the server's key claims alerts.
 * - A phone is one person's: someone else turning alerts on there takes it over.
 * - Who gets an alert is decided when it is claimed: every way of losing it is tried here, and two
 *   claims at once alert nobody twice.
 * - Hours: a worker's shifts, a manager's own, the company's for those with no rota.
 * - Urgent: managers only, limited, counted without names.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { pushAddressOk } from "@/lib/alerts/push-hosts";
import { URGENT_LIMITS } from "@/lib/chat";

import { pgClient } from "./helpers/supabase";

const KEY = "k".repeat(16);
let db: pg.Client;
let org: string;
let otherOrg: string;
let site: string;
const U: Record<string, string> = {};
const W: Record<string, string> = {};
/** Each person's sign-in. */
const S: Record<string, string> = {};

async function addUser(name: string): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'alerts-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'),
       jsonb_build_object('full_name', $2::text), now(), now())`,
    [id, `${name} Manager`],
  );
  U[name] = id;
  await signIn(name);
  return id;
}

async function signIn(name: string) {
  S[name] = randomUUID();
  await db.query(
    "insert into auth.sessions (id, user_id, created_at, updated_at) values ($1, $2, now(), now())",
    [S[name], U[name]],
  );
}

async function addManager(name: string, role: string, orgId = org) {
  await db.query(
    `insert into public.memberships (organisation_id, user_id, role)
     values ($1, $2, $3::public.membership_role)`,
    [orgId, U[name] ?? (await addUser(name)), role],
  );
}

async function addWorker(name: string) {
  const user = await addUser(name);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
     values ($1, $2, $3, 'Worker', 'permanent', '2025-01-06') returning id::text`,
    [org, `PA-${randomUUID().slice(0, 8)}`, name],
  );
  W[name] = rows[0]!.id;
  await db.query(
    "insert into public.memberships (organisation_id, user_id, role, worker_id) values ($1, $2, 'worker', $3)",
    [org, user, W[name]],
  );
}

type Extra = { channel?: string; orgId?: string };

async function as<T extends pg.QueryResultRow>(
  name: string,
  sql: string,
  params: unknown[] = [],
  extra: Extra = {},
  role = "authenticated",
): Promise<T[]> {
  await db.query("begin");
  try {
    if (role === "authenticated") {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({
          sub: U[name],
          role,
          session_id: S[name],
          amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) + 5 }],
        }),
      ]);
    }
    if (extra.channel) {
      await db.query("select set_config('metalira.audit_channel', $1, true)", [extra.channel]);
    }
    await db.query(`set local role ${role}`);
    const { rows } = await db.query<T>(sql, params);
    await db.query("commit");
    return rows;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}
const server = <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) =>
  as<T>("", sql, params, {}, "service_role");

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "none";
  } catch (error) {
    return (error as { code?: string }).code ?? "no code";
  }
}

const address = () => `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
const p256dh = Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString("base64url");
const auth = randomBytes(16).toString("base64url");

const turnOn = async (
  name: string,
  endpoint = address(),
  { app, key = KEY, orgId = org, ...extra }: Extra & { app?: string; key?: string } = {},
) =>
  (
    await as<{ mark: string }>(
      name,
      "select public.phone_alert_save($1, $2, $3, $4, $5, $6) as mark",
      [orgId, app ?? (W[name] ? "m" : "app"), endpoint, p256dh, auth, key],
      extra,
    )
  )[0]!.mark;

type State = { here: boolean; devices: number; manager: boolean; show_names: boolean };
const stateOf = async (name: string, endpoint: string | null = null, orgId = org) =>
  (
    await as<{ state: State }>(name, "select public.phone_alert_state($1, $2, $3) as state", [
      orgId,
      KEY,
      endpoint,
    ])
  )[0]!.state;

const group = async (from: string, people: string[]) =>
  (
    await as<{ id: string }>(from, "select public.chat_create_group($1, 'Night team', $2) as id", [
      org,
      people.map((p) => U[p]),
    ])
  )[0]!.id;
const direct = async (from: string, to: string) =>
  (
    await as<{ id: string }>(from, "select public.chat_start_direct($1, $2) as id", [org, U[to]])
  )[0]!.id;
type Sent = { id: string; seq: number; repeated: boolean };
const send = async (from: string, chat: string, { urgent = false, key = randomUUID() } = {}) =>
  (
    await as<{ sent: Sent }>(
      from,
      `select public.${urgent ? "chat_send_urgent" : "chat_send"}($1, $2, $3, 'secret words') as sent`,
      [org, chat, key],
    )
  )[0]!.sent;
const readTo = (name: string, chat: string, seq: number) =>
  as(name, "select public.chat_mark_read($1, $2, $3)", [org, chat, seq]);

interface Claim extends pg.QueryResultRow {
  user_id: string;
  device_id: string;
  owner_mark: string;
  direct: boolean;
  chat_title: string | null;
  sender_name: string;
  urgent: boolean;
  show_names: boolean;
  company_name: string | null;
}
const nameOf = (id: string) => Object.keys(U).find((k) => U[k] === id) ?? "someone else";
const claimRows = (message: string, people = 25, key = KEY) =>
  server<Claim>("select * from public.phone_alert_claim_chat($1, $2, $3)", [message, key, people]);
const claim = async (message: string) =>
  [...new Set((await claimRows(message)).map((r) => nameOf(r.user_id)))].sort();

/** Runs as the database owner, and undoes it. */
async function during<T>(
  steps: [string, unknown[]][],
  undo: [string, unknown[]][],
  work: () => Promise<T>,
) {
  for (const [sql, params] of steps) await db.query(sql, params);
  try {
    return await work();
  } finally {
    for (const [sql, params] of undo) await db.query(sql, params);
  }
}

beforeAll(async () => {
  db = await pgClient();
  org = randomUUID();
  otherOrg = randomUUID();
  await db.query(
    `insert into public.organisations (id, name, chat_mode, default_work_days, alert_work_from, alert_work_to)
     values ($1, 'Alerts Ltd', 'everyone', '{1,2,3,4,5,6,7}', '00:00', '23:59'),
       ($2, 'Second Ltd', 'everyone', '{1,2,3,4,5,6,7}', '00:00', '23:59')`,
    [org, otherOrg],
  );
  await db.query(
    "insert into public.sites (id, organisation_id, name, kind) values ($1, $2, 'Office', 'office')",
    [(site = randomUUID()), org],
  );
  await addManager("owner", "owner");
  await addManager("hr", "hr");
  await addManager("ops", "ops_manager");
  await addManager("two", "ops_manager");
  await addManager("two", "ops_manager", otherOrg);
  for (const name of ["ada", "bola", "chidi", "dayo", "efe"]) await addWorker(name);
  for (const [name, orgId] of [
    ["owner", org],
    ["hr", org],
    ["ops", org],
    ["two", org],
    ["two", otherOrg],
  ] as const) {
    await as(
      name,
      "select public.phone_alert_choose($1, true, '00:00', '00:00', '{1,2,3,4,5,6,7}')",
      [orgId],
    );
  }
});

beforeEach(async () => {
  await db.query("delete from private.phone_alert_devices where organisation_id in ($1, $2)", [
    org,
    otherOrg,
  ]);
  await db.query("delete from private.phone_alert_days where organisation_id in ($1, $2)", [
    org,
    otherOrg,
  ]);
  // Each test turns alerts on often; the hourly limit has its own.
  await db.query(
    "update private.phone_alert_settings set changes = 0 where organisation_id in ($1, $2)",
    [org, otherOrg],
  );
});

afterAll(async () => {
  await db.query("delete from private.phone_alert_devices where organisation_id in ($1, $2)", [
    org,
    otherOrg,
  ]);
  await db.end();
});

describe("a device's address is a secret", () => {
  const TABLES = [
    "phone_alert_devices",
    "phone_alert_settings",
    "chat_alerts",
    "phone_alert_days",
    "chat_urgent",
  ];

  it("no role an API key or a signed-in person uses reads or writes any of the tables", async () => {
    const { rows } = await db.query(
      `select r, t, p from unnest(array['anon','authenticated','service_role']) r,
         unnest($1::text[]) t, unnest(array['select','insert','update','delete']) p
       where has_table_privilege(r, 'private.' || t, p)`,
      [TABLES],
    );
    expect(rows).toEqual([]);
    const secured = await db.query(
      `select relname from pg_class where oid = any (select ('private.' || t)::regclass from unnest($1::text[]) t)
       and relrowsecurity`,
      [TABLES],
    );
    expect(secured.rowCount).toBe(TABLES.length);
  });

  it("only the server's key claims, and only people signed in change their own", async () => {
    const fn = async (role: string) =>
      (
        await db.query<{ proname: string }>(
          `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and (p.proname like 'phone_alert%' or p.proname in
             ('chat_send_urgent', 'chat_urgent_seqs', 'set_alert_work_hours'))
             and has_function_privilege($1, p.oid, 'execute') order by 1`,
          [role],
        )
      ).rows.map((r) => r.proname);
    expect(await fn("anon")).toEqual([]);
    expect(await fn("service_role")).toEqual([
      "phone_alert_claim_briefs",
      "phone_alert_claim_chat",
      "phone_alert_result",
      "phone_alert_tidy",
    ]);
    expect(await fn("authenticated")).toEqual([
      "chat_send_urgent",
      "chat_urgent_seqs",
      "phone_alert_choose",
      "phone_alert_forget",
      "phone_alert_save",
      "phone_alert_state",
      "set_alert_work_hours",
    ]);
  });

  it("the state, the refusals and the audit log never hold it", async () => {
    const endpoint = address();
    await turnOn("ada", endpoint);
    expect(JSON.stringify(await stateOf("ada", endpoint))).not.toContain("fcm");
    const { rows } = await db.query<{ row: string }>(
      "select row_to_json(a)::text as row from public.audit_log a where organisation_id = $1 and entity = 'phone_alerts'",
      [org],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => /fcm|googleapis/.test(r.row) || r.row.includes(auth))).toBe(false);
  });

  it("goes with the company when it is deleted", async () => {
    const { rows } = await db.query<{ table_name: string }>(
      "select table_name from private.company_tables() where schema_name = 'private' and table_name = any ($1)",
      [TABLES],
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual([...TABLES].sort());
  });
});

describe("where alerts may be sent", () => {
  it("only the four push services, the same in the database and the app", async () => {
    const good = [
      address(),
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAA-_=",
      "https://web.push.apple.com/QHk0?x=1",
      "https://wns2-db5p.notify.windows.com/w/?token=BQYAAA%2b%3d",
    ];
    const bad = [
      "http://fcm.googleapis.com/x",
      "https://fcm.googleapis.com",
      "https://fcm.googleapis.com/",
      "https://fcm.googleapis.com:8443/x",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evil.example/fcm.googleapis.com/x",
      "https://fcm.googleapis.com@evil.example/x",
      "https://user:pass@fcm.googleapis.com/x",
      "https://FCM.googleapis.com/x",
      "https://a.b.notify.windows.com/x",
      "https://.notify.windows.com/x",
      "https://notify.windows.com/x",
      "https://127.0.0.1/x",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/x",
      "https://localhost/x",
      "https://evil.example\\@fcm.googleapis.com/x",
      "https://fcm.googleapis.com/x#y",
      "https://fcm.googleapis.com/x y",
      "https://fcm.googleapis.com/x\nHost: evil",
      "https://fcm.googleapis.com/é",
      `https://fcm.googleapis.com/${"x".repeat(1_000)}`,
      "",
    ];
    for (const [list, expected] of [
      [good, true],
      [bad, false],
    ] as const) {
      const { rows } = await db.query<{ e: string; ok: boolean }>(
        "select e, private.push_endpoint_ok(e) as ok from unnest($1::text[]) e",
        [list],
      );
      expect(rows.filter((r) => r.ok !== expected).map((r) => r.e)).toEqual([]);
      expect(list.filter((e) => pushAddressOk(e) !== expected)).toEqual([]);
    }
    expect(await codeOf(turnOn("ada", "https://evil.example/x"))).toBe("MLAL1");
  });
});

describe("turning alerts on and off", () => {
  it("for oneself, in one's own app, never through Lira, never for someone with no login here", async () => {
    const endpoint = address();
    await turnOn("ada", endpoint);
    expect(await stateOf("ada", endpoint)).toMatchObject({
      here: true,
      devices: 1,
      manager: false,
    });
    expect(await stateOf("bola", endpoint)).toMatchObject({ here: false, devices: 0 });
    expect(await codeOf(turnOn("ada", address(), { app: "app" }))).toBe("MLAL1");
    expect(await codeOf(turnOn("owner", address(), { app: "m" }))).toBe("MLAL1");
    expect(await codeOf(turnOn("ada", address(), { channel: "lira" }))).toBe("MLAL0");
    expect(await codeOf(turnOn("ada", address(), { orgId: otherOrg }))).toBe("42501");
  });

  it("someone else on the same phone takes it over, with a new mark", async () => {
    const endpoint = address();
    const first = await turnOn("ada", endpoint);
    expect(await turnOn("ada", endpoint)).toBe(first);
    const second = await turnOn("bola", endpoint);
    expect(second).not.toBe(first);
    expect(await stateOf("ada", endpoint)).toMatchObject({ here: false, devices: 0 });
    const chat = await group("owner", ["ada", "bola"]);
    const rows = await claimRows((await send("owner", chat)).id);
    expect(rows.map((r) => [nameOf(r.user_id), r.owner_mark])).toEqual([["bola", second]]);
  });

  it("5 devices at most: the one used longest ago goes", async () => {
    const all = Array.from({ length: 6 }, address);
    for (const endpoint of all) await turnOn("ada", endpoint);
    expect((await stateOf("ada", all[0])).here).toBe(false);
    expect(await stateOf("ada", all[5])).toMatchObject({ here: true, devices: 5 });
  });

  it("off here, off everywhere, and off for someone else's leftovers on this phone", async () => {
    const [one, two] = [address(), address()];
    await turnOn("ada", one);
    await turnOn("ada", two);
    await turnOn("chidi", address());
    await as("bola", "select public.phone_alert_forget($1, $2)", [org, one]);
    expect((await stateOf("ada", two)).devices).toBe(1);
    await turnOn("ada", one);
    await as("ada", "select public.phone_alert_forget($1)", [org]);
    expect((await stateOf("ada")).devices).toBe(0);
    expect((await stateOf("chidi")).devices).toBe(1);
  });

  it("one mark for someone's phone in both their companies, and the alert says which", async () => {
    const endpoint = address();
    const mark = await turnOn("two", endpoint);
    expect(await turnOn("two", endpoint, { orgId: otherOrg })).toBe(mark);
    const [row] = await claimRows((await send("owner", await direct("owner", "two"))).id);
    expect(row).toMatchObject({ owner_mark: mark, company_name: "Alerts Ltd" });
  });
});

describe("who gets an alert", () => {
  let chat: string;
  beforeEach(async () => {
    chat = await group("owner", ["hr", "ada", "bola", "chidi"]);
    for (const name of ["owner", "hr", "ada", "bola"]) await turnOn(name);
  });

  it("the people in the chat with alerts on, not the sender; and it says who, never what", async () => {
    const sent = await send("owner", chat);
    const rows = await claimRows(sent.id);
    expect(rows.map((r) => nameOf(r.user_id)).sort()).toEqual(["ada", "bola", "hr"]);
    expect(rows[0]).toMatchObject({
      direct: false,
      chat_title: "Night team",
      sender_name: "owner Manager",
      urgent: false,
      show_names: true,
      company_name: null,
    });
    expect(JSON.stringify(rows)).not.toContain("secret words");
  });

  it("one alert a chat until it is read, a few people at a time", async () => {
    const first = await send("owner", chat);
    expect((await claimRows(first.id, 2)).length).toBe(2);
    expect((await claimRows(first.id, 2)).length).toBe(1);
    expect(await claim(first.id)).toEqual([]);
    const second = await send("owner", chat);
    expect(await claim(second.id)).toEqual([]);
    await readTo("ada", chat, second.seq);
    expect(await claim(second.id)).toEqual([]);
    expect(await claim((await send("hr", chat)).id)).toEqual(["ada", "owner"]);
  });

  it("nobody who has read it already", async () => {
    const sent = await send("owner", chat);
    await readTo("ada", chat, sent.seq);
    expect(await claim(sent.id)).toEqual(["bola", "hr"]);
  });

  it("two claims at the same moment alert each person once", async () => {
    const one = await send("owner", chat);
    const two = await send("owner", chat);
    const other = await pgClient();
    try {
      await Promise.all([db.query("begin"), other.query("begin")]);
      const ask = (conn: pg.Client, id: string) =>
        conn.query<Claim>("select * from private.phone_alert_claim_chat($1, $2, 25)", [id, KEY]);
      const first = await ask(db, one.id);
      const waiting = ask(other, two.id);
      await new Promise((resolve) => setTimeout(resolve, 150));
      await db.query("commit");
      const second = await waiting;
      await other.query("commit");
      expect(first.rowCount).toBe(3);
      expect(second.rowCount).toBe(0);
    } finally {
      await other.end();
    }
  });

  it("not someone taken out of the chat, or who muted it, since", async () => {
    const sent = await send("owner", chat);
    await as("owner", "select public.chat_remove_member($1, $2, $3)", [org, chat, U.ada]);
    await db.query(
      "insert into public.chat_mutes (organisation_id, conversation_id, user_id) values ($1, $2, $3)",
      [org, chat, U.bola],
    );
    expect(await claim(sent.id)).toEqual(["hr"]);
    // Urgent comes through the mute, not back to someone who left.
    expect(await claim((await send("owner", chat, { urgent: true })).id)).toEqual(["bola", "hr"]);
  });

  it("not someone moved out of a group the app made, before its job has run; one rule for signals too", async () => {
    await db.query(
      'update public.organisations set chat_groups = \'{"site": "everyone"}\' where id = $1',
      [org],
    );
    await db.query(
      "update public.workers set line_manager_membership_id = (select id from public.memberships where user_id = $1 and organisation_id = $3) where id = $2",
      [U.two, W.ada, org],
    );
    for (const name of ["ada", "bola", "chidi"]) {
      await db.query(
        `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
         values ($1, $2, $3, private.org_today($1) - 7)`,
        [org, W[name], site],
      );
    }
    await db.query("select private.chat_sync_groups($1)", [org]);
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.chat_conversations where organisation_id = $1 and source_id = $2",
      [org, site],
    );
    const made = rows[0]!.id;
    const sent = await send("chidi", made);
    const first = await claimRows(sent.id);
    expect(first.map((r) => nameOf(r.user_id)).sort()).toEqual(["ada", "bola"]);
    expect(first[0]).toMatchObject({ chat_title: "Office", direct: false });
    await readTo("ada", made, sent.seq);
    await readTo("bola", made, sent.seq);
    // Bola works somewhere else from now on. The stay is still open: only the job ends it.
    const close = "update public.worker_assignments set effective_to = private.org_today($1) - 1";
    await db.query(`${close} where organisation_id = $1 and worker_id = $2`, [org, W.bola]);
    const stay = await db.query(
      "select 1 from public.chat_members where conversation_id = $1 and user_id = $2 and left_at is null",
      [made, U.bola],
    );
    expect(stay.rowCount).toBe(1);
    expect(await claim((await send("chidi", made)).id)).toEqual(["ada"]);
    const urgent = await send("two", made, { urgent: true });
    expect(await claim(urgent.id)).toEqual(["ada"]);
    const logged = await db.query(
      "select after from public.audit_log where organisation_id = $1 and action = 'chat.urgent_sent' and actor_id = $2",
      [org, U.two],
    );
    expect(logged.rows).toEqual([{ after: { people: 2 } }]);
    const body = await db.query<{ src: string }>(
      "select prosrc as src from pg_proc where oid = 'private.chat_signal(uuid, uuid, uuid[])'::regprocedure",
    );
    expect(body.rows[0]!.src).toContain("private.chat_recipients");
    await db.query("update public.organisations set chat_groups = '{}' where id = $1", [org]);
    await db.query(`${close} where organisation_id = $1 and effective_to is null`, [org]);
  });

  it("not once their sign-in ended, before any tidy; nor after its last moment", async () => {
    await db.query("delete from auth.sessions where id = $1", [S.ada]);
    await db.query(
      "update auth.sessions set not_after = now() - interval '1 second' where id = $1",
      [S.bola],
    );
    const sent = await send("owner", chat);
    expect(await claim(sent.id)).toEqual(["hr"]);
    const kept = () =>
      db.query("select 1 from private.phone_alert_devices where organisation_id = $1", [org]);
    expect((await kept()).rowCount).toBe(4);
    await server("select public.phone_alert_tidy()");
    expect((await kept()).rowCount).toBe(2);
    await signIn("ada");
    await signIn("bola");
  });

  it("not once their job or their login ended; the phone goes at once", async () => {
    const sent = await send("owner", chat);
    await during(
      [
        [
          "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
          [W.ada],
        ],
      ],
      [["update public.workers set status = 'active', end_date = null where id = $1", [W.ada]]],
      async () => {
        expect(await claim(sent.id)).toEqual(["bola", "hr"]);
      },
    );
    const left = await db.query("select 1 from private.phone_alert_devices where user_id = $1", [
      U.ada,
    ]);
    expect(left.rowCount).toBe(0);
    const about = await db.query(
      `select 1 from private.phone_alert_settings where user_id = $1
       union all select 1 from private.chat_alerts where user_id = $1`,
      [U.ada],
    );
    expect(about.rowCount).toBe(0);
    await db.query("delete from public.memberships where user_id = $1", [U.bola]);
    const gone = await db.query("select 1 from private.phone_alert_devices where user_id = $1", [
      U.bola,
    ]);
    expect(gone.rowCount).toBe(0);
    await db.query(
      "insert into public.memberships (organisation_id, user_id, role, worker_id) values ($1, $2, 'worker', $3)",
      [org, U.bola, W.bola],
    );
  });

  it("nobody while chat is off, paused, for managers only, or the company is held", async () => {
    const mode = (m: string): [string, unknown[]] => [
      "update public.organisations set chat_mode = $2 where id = $1",
      [org, m],
    ];
    let sent = await send("owner", chat);
    await during([mode("off")], [mode("everyone")], async () =>
      expect(await claim(sent.id)).toEqual([]),
    );
    await during(
      [
        [
          "insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by) values ($1, 'suspend', 'Test hold', $2)",
          [org, U.owner],
        ],
      ],
      [
        [
          "update private.platform_company_holds set lifted_at = now(), lifted_by = $2, lift_reason = 'Test clean-up' where subject_organisation_id = $1 and lifted_at is null",
          [org, U.owner],
        ],
      ],
      async () => expect(await claim(sent.id)).toEqual([]),
    );
    const kill = (on: boolean): [string, unknown[]] => [
      `insert into private.platform_feature_kills (subject_organisation_id, feature, killed, reason, set_by)
       values ($1, 'chat', $3, 'Test pause', $2)`,
      [org, U.owner, on],
    ];
    await during([kill(true)], [kill(false)], async () => expect(await claim(sent.id)).toEqual([]));
    await during([mode("managers")], [mode("everyone")], async () =>
      expect(await claim(sent.id)).toEqual(["hr"]),
    );
    sent = await send("owner", chat);
    expect(await claim(sent.id)).toEqual(["ada", "bola"]);
  });

  it("not for a removed or an old message, nor with another server key", async () => {
    const removed = await send("owner", chat);
    await as("owner", "select public.chat_remove_message($1, $2)", [org, removed.id]);
    expect(await claim(removed.id)).toEqual([]);
    const sent = await send("owner", chat);
    expect(await claimRows(sent.id, 25, "z".repeat(16))).toEqual([]);
    await db.query("begin");
    try {
      await db.query("alter table public.chat_messages disable trigger chat_messages_guard_update");
      await db.query(
        "update public.chat_messages set created_at = now() - interval '6 minutes' where id = $1",
        [sent.id],
      );
      const old = await db.query("select * from private.phone_alert_claim_chat($1, $2, 25)", [
        sent.id,
        KEY,
      ]);
      expect(old.rows).toEqual([]);
    } finally {
      await db.query("rollback");
    }
    expect((await claim(sent.id)).length).toBe(3);
  });

  it("not in a direct chat whose two people may no longer message each other", async () => {
    await db.query("update public.workers set line_manager_worker_id = $1 where id = any ($2)", [
      W.chidi,
      [W.dayo, W.efe],
    ]);
    await turnOn("efe");
    const pair = await direct("dayo", "efe");
    const sent = await send("dayo", pair);
    await db.query("update public.workers set line_manager_worker_id = null where id = $1", [
      W.dayo,
    ]);
    expect(await claim(sent.id)).toEqual([]);
    await db.query("update public.workers set line_manager_worker_id = $1 where id = $2", [
      W.chidi,
      W.dayo,
    ]);
    expect(await claim(sent.id)).toEqual(["efe"]);
  });

  it("saved again as it was isn't a change; 20 changes an hour are the most", async () => {
    const changed = async () =>
      (
        await db.query(
          "select 1 from public.audit_log where organisation_id = $1 and actor_id = $2 and action = 'phone_alerts.changed'",
          [org, U.dayo],
        )
      ).rowCount;
    const choose = (names: boolean) =>
      as("dayo", "select public.phone_alert_choose($1, $2)", [org, names]);
    await choose(true);
    expect(await changed()).toBe(0);
    for (let i = 0; i < 20; i += 1) await choose(i % 2 === 1);
    expect(await changed()).toBe(20);
    await choose(true);
    expect(await codeOf(choose(false))).toBe("MLAL5");
    expect(await codeOf(turnOn("dayo"))).toBe("MLAL5");
    await db.query(
      "update private.phone_alert_settings set changes_since = now() - interval '61 minutes' where user_id = $1",
      [U.dayo],
    );
    await choose(false);
    expect(await changed()).toBe(21);
  });

  it("never names a client: two sites with one name show no more than a worker sees in the app", async () => {
    await db.query("begin");
    try {
      const client = async (name: string) =>
        (
          await db.query<{ id: string }>(
            "insert into public.clients (organisation_id, name) values ($1, $2) returning id::text",
            [org, name],
          )
        ).rows[0]!.id;
      const place = async (of: string, state: string) =>
        (
          await db.query<{ id: string }>(
            `insert into public.sites (organisation_id, client_id, name, kind, state)
             values ($1, $2, 'Apapa Warehouse', 'client', $3) returning id::text`,
            [org, of, state],
          )
        ).rows[0]!.id;
      const one = await place(await client("Harbour Freight"), "Lagos");
      await place(await client("Coastline"), "Ogun");
      await db.query("alter table public.chat_conversations disable trigger user");
      await db.query(
        "update public.chat_conversations set kind = 'site', source_id = $2, title = null, created_by = null where id = $1",
        [chat, one],
      );
      await db.query(
        'update public.organisations set chat_groups = \'{"site": "everyone"}\' where id = $1',
        [org],
      );
      for (const name of ["ada", "bola", "chidi"]) {
        await db.query(
          `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
           values ($1, $2, $3, private.org_today($1))`,
          [org, W[name], one],
        );
      }
      const { rows: sent } = await db.query<{ id: string }>(
        `insert into public.chat_messages (organisation_id, conversation_id, seq, sender_user_id, client_key, body)
         values ($1, $2, 1, $3, gen_random_uuid(), 'x') returning id::text`,
        [org, chat, U.chidi],
      );
      const { rows } = await db.query<Claim>(
        "select * from private.phone_alert_claim_chat($1, $2, 25)",
        [sent[0]!.id, KEY],
      );
      expect(rows.map((r) => nameOf(r.user_id)).sort()).toEqual(["ada", "bola"]);
      for (const row of rows) {
        expect(row.chat_title).toMatch(/^Apapa Warehouse/);
        expect(row.chat_title).not.toMatch(/Harbour|Coastline/);
      }
    } finally {
      await db.query("rollback");
    }
  });

  it("names can be left out, for that person only", async () => {
    await as("ada", "select public.phone_alert_choose($1, false)", [org]);
    const rows = await claimRows((await send("owner", chat)).id);
    expect(rows.filter((r) => !r.show_names).map((r) => nameOf(r.user_id))).toEqual(["ada"]);
    await as("ada", "select public.phone_alert_choose($1, true)", [org]);
  });

  it("a dead device goes; someone nothing reached is told of the next message", async () => {
    const sent = await send("owner", chat);
    const rows = await claimRows(sent.id);
    const of = (name: string) => rows.find((r) => r.user_id === U[name])!;
    await server("select public.phone_alert_result($1, $3, $2)", [
      [of("ada").device_id],
      sent.id,
      [U.bola],
    ]);
    expect((await stateOf("ada")).devices).toBe(0);
    expect(await claim((await send("owner", chat)).id)).toEqual(["bola"]);
  });
});

describe("Urgent", () => {
  it("rings a person at most 3 times a day outside their hours, from everyone together", async () => {
    await turnOn("hr");
    const day = ((new Date().getUTCDay() + 2) % 7) + 1;
    const hours = (from: string, to: string, days: number[]) =>
      as("hr", "select public.phone_alert_choose($1, true, $2, $3, $4)", [org, from, to, days]);
    await hours("10:00", "11:00", [day]);
    await addManager("ann", "ops_manager");
    await addManager("ben", "ops_manager");
    const [one, two] = [await direct("ann", "hr"), await direct("ben", "hr")];
    const rang: string[][] = [];
    for (const [from, chat] of [
      ["ann", one],
      ["ben", two],
      ["ann", one],
      ["ben", two],
    ] as const) {
      rang.push(await claim((await send(from, chat, { urgent: true })).id));
    }
    expect(rang).toEqual([["hr"], ["hr"], ["hr"], []]);
    // The fourth waits like any other message: it didn't count as an alert.
    const { rows } = await db.query<{ alerted_seq: string }>(
      "select alerted_seq from private.chat_alerts where conversation_id = $1 and user_id = $2",
      [two, U.hr],
    );
    expect(rows).toEqual([{ alerted_seq: "1" }]);
    // Inside their hours nothing is counted.
    await hours("00:00", "00:00", [1, 2, 3, 4, 5, 6, 7]);
    expect(await claim((await send("ann", one, { urgent: true })).id)).toEqual(["hr"]);
  });

  it("managers only, 3 an hour, shown to readers, counted without names", async () => {
    await turnOn("ada");
    const chat = await group("ops", ["ada", "hr"]);
    expect(await codeOf(send("ada", chat, { urgent: true }))).toBe("MLAL3");
    expect(await claim((await send("ops", chat)).id)).toEqual(["ada"]);
    const key = randomUUID();
    const urgent = await send("ops", chat, { urgent: true, key });
    expect((await claimRows(urgent.id)).map((r) => [nameOf(r.user_id), r.urgent])).toEqual([
      ["ada", true],
    ]);
    expect(await claim(urgent.id)).toEqual([]);
    // The same message sent again is the same one, and isn't counted.
    expect((await send("ops", chat, { urgent: true, key })).repeated).toBe(true);
    for (let i = 1; i < URGENT_LIMITS.anHour; i += 1) await send("ops", chat, { urgent: true });
    expect(await codeOf(send("ops", chat, { urgent: true }))).toBe("MLAL4");
    expect((await send("ops", chat)).repeated).toBe(false);

    const seqs = await as<{ seq: string }>(
      "ada",
      "select * from public.chat_urgent_seqs($1, $2) as seq",
      [org, chat],
    );
    expect(seqs.map((r) => Number(r.seq))).toContain(urgent.seq);
    expect(await codeOf(as("bola", "select public.chat_urgent_seqs($1, $2)", [org, chat]))).toBe(
      "MLCH4",
    );

    const { rows } = await db.query<{ after: unknown; entity_id: string | null }>(
      "select after, entity_id from public.audit_log where organisation_id = $1 and action = 'chat.urgent_sent' and actor_id = $2",
      [org, U.ops],
    );
    expect(rows).toEqual(
      Array.from({ length: URGENT_LIMITS.anHour }, () => ({
        after: { people: 2 },
        entity_id: null,
      })),
    );
    const limits = await db.query("select private.phone_alert_limits() as l");
    expect(limits.rows[0]).toMatchObject({
      l: { urgent_an_hour: URGENT_LIMITS.anHour, urgent_a_day: URGENT_LIMITS.aDay },
    });
  });

  it("is kept as written", async () => {
    expect(await codeOf(db.query("update private.chat_urgent set seq = 1"))).toBe("MLCHD");
    expect(await codeOf(db.query("delete from private.chat_urgent"))).toBe("MLCHD");
  });

  it("comes outside someone's hours; an ordinary message doesn't, and isn't sent later", async () => {
    await turnOn("hr");
    const chat = await direct("two", "hr");
    // Awake only on a day that isn't today or yesterday.
    const day = ((new Date().getUTCDay() + 2) % 7) + 1;
    await as("hr", "select public.phone_alert_choose($1, true, '10:00', '11:00', $2)", [
      org,
      [day],
    ]);
    const held = await send("two", chat);
    expect(await claim(held.id)).toEqual([]);
    expect(await claim((await send("two", chat, { urgent: true })).id)).toEqual(["hr"]);
    await readTo("hr", chat, 9);
    await as(
      "hr",
      "select public.phone_alert_choose($1, true, '00:00', '00:00', '{1,2,3,4,5,6,7}')",
      [org],
    );
    expect(await claim(held.id)).toEqual([]);
  });
});

describe("hours", () => {
  /** Of these people, who may be alerted at a Lagos time. */
  const awake = async (at: string, names: string[]) =>
    (
      await db.query<{ id: string }>(
        "select private.phone_alert_awake($1, $2, ($3::timestamp at time zone 'Africa/Lagos')) as id",
        [org, names.map((n) => U[n]), at],
      )
    ).rows
      .map((r) => nameOf(r.id))
      .sort();

  /** Everything inside is undone. */
  async function rolledBack(work: () => Promise<void>) {
    await db.query("begin");
    try {
      await work();
    } finally {
      await db.query("rollback");
    }
  }
  const aside = async (sql: string, params: unknown[]) => {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("set local session_replication_role = origin");
  };
  const shift = (worker: string, from: string, to: string, status = "assigned") =>
    aside(
      `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status, removed_at)
       values ($1, gen_random_uuid(), $2, $4::timestamp::date, $3, $4::timestamp at time zone 'Africa/Lagos',
         $5::timestamp at time zone 'Africa/Lagos', $6::text, case when $6::text = 'removed' then now() end)`,
      [org, site, W[worker], from, to, status],
    );

  it("a worker: from 30 minutes before a shift to 30 after, overnight too, and nothing on a day off", () =>
    rolledBack(async () => {
      await shift("ada", "2027-03-01 18:00", "2027-03-02 06:00");
      const at = async (time: string) => (await awake(time, ["ada"])).length === 1;
      expect(await at("2027-03-01 17:29")).toBe(false);
      expect(await at("2027-03-01 17:30")).toBe(true);
      expect(await at("2027-03-02 03:00")).toBe(true);
      expect(await at("2027-03-02 06:29")).toBe(true);
      expect(await at("2027-03-02 06:30")).toBe(false);
      expect(await at("2027-03-03 10:00")).toBe(false);
    }));

  it("a shift taken away isn't one, and someone clocked in is at work whatever the rota says", () =>
    rolledBack(async () => {
      await shift("ada", "2027-03-01 08:00", "2027-03-01 16:00", "removed");
      await shift("ada", "2027-03-05 08:00", "2027-03-05 16:00");
      expect(await awake("2027-03-01 10:00", ["ada"])).toEqual([]);
      const punch = (kind: string, at: string) =>
        aside(
          `insert into public.punches (organisation_id, worker_id, kind, recorded_by_user, client_event_id,
             device_time, received_at, recorded_at, time_source, clock_drift_seconds, geofence_result, payload_hash,
             site_id, checkpoint_id)
           select $1::uuid, $2::uuid, $3::text, $4::uuid, gen_random_uuid(), t, t, t, 'device', 0, 'inside', md5($3),
             $6::uuid, case when $3 = 'checkpoint' then gen_random_uuid() end
           from (select $5::timestamp at time zone 'Africa/Lagos' as t) x`,
          [org, W.ada, kind, U.ada, at, site],
        );
      await punch("in", "2027-03-01 09:00");
      await punch("checkpoint", "2027-03-01 09:30");
      expect(await awake("2027-03-01 10:00", ["ada"])).toEqual(["ada"]);
      await punch("out", "2027-03-01 11:00");
      expect(await awake("2027-03-01 11:05", ["ada"])).toEqual([]);
    }));

  it("a forgotten clock-out: 2 hours after the shift, or 16 with no shift", () =>
    rolledBack(async () => {
      const clockIn = (worker: string, at: string) =>
        aside(
          `insert into public.punches (organisation_id, worker_id, kind, recorded_by_user, client_event_id,
             device_time, received_at, recorded_at, time_source, clock_drift_seconds, geofence_result, payload_hash)
           select $1::uuid, $2::uuid, 'in', $3::uuid, gen_random_uuid(), t, t, t, 'device', 0, 'inside', md5('x')
           from (select $4::timestamp at time zone 'Africa/Lagos' as t) x`,
          [org, W[worker], U[worker], at],
        );
      await shift("ada", "2027-03-01 08:00", "2027-03-01 16:00");
      await clockIn("ada", "2027-03-01 07:50");
      expect(await awake("2027-03-01 17:59", ["ada"])).toEqual(["ada"]);
      expect(await awake("2027-03-01 18:00", ["ada"])).toEqual([]);
      // Called in on a day off: a shift another day has nothing to do with it.
      await shift("bola", "2027-03-05 08:00", "2027-03-05 16:00");
      await clockIn("bola", "2027-03-01 07:50");
      expect(await awake("2027-03-01 23:49", ["bola"])).toEqual(["bola"]);
      expect(await awake("2027-03-01 23:51", ["bola"])).toEqual([]);
    }));

  it("no rota: the company's hours on its working days, not a public holiday, not on leave", () =>
    rolledBack(async () => {
      await db.query(
        `update public.organisations set alert_work_from = '08:00', alert_work_to = '17:00',
           default_work_days = '{1,2,3,4,5}' where id = $1`,
        [org],
      );
      // Monday 1 March 2027.
      expect(await awake("2027-03-01 07:29", ["ada"])).toEqual([]);
      expect(await awake("2027-03-01 07:30", ["ada"])).toEqual(["ada"]);
      expect(await awake("2027-03-01 17:29", ["ada"])).toEqual(["ada"]);
      expect(await awake("2027-03-01 17:30", ["ada"])).toEqual([]);
      expect(await awake("2027-03-06 10:00", ["ada"])).toEqual([]);
      await db.query("update public.workers set usual_work_days = '{6}' where id = $1", [W.ada]);
      expect(await awake("2027-03-06 10:00", ["ada", "bola"])).toEqual(["ada"]);
      await aside(
        `insert into public.public_holidays (organisation_id, holiday_date, name) values ($1, '2027-03-01', 'A holiday')`,
        [org],
      );
      expect(await awake("2027-03-01 10:00", ["bola"])).toEqual([]);
      // Hours past midnight belong to the day they begin on.
      await db.query(
        "update public.organisations set alert_work_from = '20:00', alert_work_to = '04:00' where id = $1",
        [org],
      );
      expect(await awake("2027-03-06 03:00", ["bola"])).toEqual(["bola"]);
      expect(await awake("2027-03-07 03:00", ["bola"])).toEqual([]);
    }));

  it("a manager: the hours and days they chose, past midnight too", async () => {
    const choose = (from: string, to: string, days: number[]) =>
      as("ops", "select public.phone_alert_choose($1, true, $2, $3, $4)", [org, from, to, days]);
    await choose("09:00", "18:00", [1, 2]);
    expect(await awake("2027-03-01 09:00", ["ops"])).toEqual(["ops"]);
    expect(await awake("2027-03-01 18:00", ["ops"])).toEqual([]);
    expect(await awake("2027-03-03 10:00", ["ops"])).toEqual([]);
    await choose("22:00", "02:00", [5]);
    expect(await awake("2027-03-06 01:59", ["ops"])).toEqual(["ops"]);
    expect(await awake("2027-03-05 01:59", ["ops"])).toEqual([]);
    expect(await codeOf(choose("09:00", "18:00", []))).toBe("MLAL2");
    expect(await codeOf(choose("09:00", "18:00", [8]))).toBe("MLAL2");
    await choose("00:00", "00:00", [1, 2, 3, 4, 5, 6, 7]);
  });

  it("a manager linked to their own employee record keeps a manager's hours and device", async () => {
    await turnOn("ops");
    await rolledBack(async () => {
      // Dayo is this manager's own record, so has no worker-app login.
      await db.query("delete from public.memberships where user_id = $1", [U.dayo]);
      await aside("update public.memberships set worker_id = $1 where user_id = $2", [
        W.dayo,
        U.ops,
      ]);
      await shift("dayo", "2027-03-01 08:00", "2027-03-01 16:00");
      expect(await awake("2027-03-01 23:00", ["ops"])).toEqual(["ops"]);
      const { rows } = await db.query<{ app: string }>(
        "select app from private.phone_alert_devices_of($1, $2, $3)",
        [org, [U.ops], KEY],
      );
      expect(rows).toEqual([{ app: "app" }]);
    });
  });

  it("only an owner sets the company's, and it is logged", async () => {
    const set = (who: string, from = "06:00", to = "22:00") =>
      as(who, "select public.set_alert_work_hours($1, $2, $3)", [org, from, to]);
    expect(await codeOf(set("hr"))).toBe("42501");
    expect(await codeOf(set("owner", "08:00", "08:00"))).toBe("MLAL2");
    await set("owner");
    const { rows } = await db.query(
      "select before, after from public.audit_log where organisation_id = $1 and action = 'company.alert_hours_changed'",
      [org],
    );
    expect(rows).toEqual([
      { before: { from: "00:00", to: "23:59" }, after: { from: "06:00", to: "22:00" } },
    ]);
    await set("owner", "00:00", "23:59");
  });
});

describe("a person's own copy of their data (9.2)", () => {
  it("says whether they had alerts on and since when, never the address, and only in that copy", async () => {
    const endpoint = address();
    await turnOn("chidi", endpoint);
    const begun = await as<{ id: string }>(
      "hr",
      "select public.begin_data_export($1, 'worker', $2)::text as id",
      [org, W.chidi],
    );
    const read = (who: string) =>
      as<{ s: Record<string, unknown> }>(who, "select public.data_export_worker_alerts($1) as s", [
        begun[0]!.id,
      ]);
    const summary = (await read("hr"))[0]!.s;
    expect(summary).toMatchObject({ devices: 1, show_names: true });
    expect(JSON.stringify(summary)).not.toMatch(/fcm|p256dh/);
    expect(await codeOf(read("ops"))).toBe("MLDX6");
  });
});
