/**
 * Slice 14.3: groups that fill themselves (docs/PHASE_14.md "14.3 design").
 * - The switch: an owner only, never through Lira, all kinds off for every company.
 * - Who is in each kind, and that a move, a leaver, a date that passes, a closed site, department or
 *   project and a kind turned off end reading at once, in the functions and in the tables.
 * - Coming back is a new stay. Nobody is added, taken out or leaves by hand.
 * - Who writes. What people see of each other. Muting is one's own.
 * - The queue: one row a transaction, one company never holds up the others, no name in any log.
 * - Speed with 500 people.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { everyoneHere } from "./helpers/chat-here";
import { liveClaims, pgClient } from "./helpers/supabase";

let db: pg.Client;
let org: string;
const U: Record<string, string> = {};
const W: Record<string, string> = {};
/** Membership ids of the managers. */
const M: Record<string, string> = {};
const S: Record<string, string> = {};
const D: Record<string, string> = {};
const P: Record<string, string> = {};

const id = async (sql: string, params: unknown[], conn = db) =>
  (await conn.query<{ id: string }>(sql, params)).rows[0]!.id;

async function login(name: string): Promise<string> {
  U[name] = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'groups-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'),
       jsonb_build_object('full_name', $2::text), now(), now())`,
    [U[name], `${name} Manager`],
  );
  return U[name];
}

async function manager(name: string, role: string) {
  M[name] = await id(
    `insert into public.memberships (organisation_id, user_id, role)
     values ($1, $2, $3::public.membership_role) returning id::text`,
    [org, await login(name), role],
  );
}

async function worker(
  name: string,
  at: { boss?: string; bossMember?: string; department?: string; site?: string } = {},
  signsIn = true,
) {
  W[name] = await id(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type,
       start_date, line_manager_worker_id, line_manager_membership_id, department_id, job_title)
     values ($1, $2, $3, 'Worker', 'permanent', '2025-01-06', $4, $5, $6, 'Guard') returning id::text`,
    [
      org,
      `CG-${randomUUID().slice(0, 8)}`,
      name,
      at.boss ? W[at.boss] : null,
      at.bossMember ? M[at.bossMember] : null,
      at.department ? D[at.department] : null,
    ],
  );
  if (signsIn) {
    await db.query(
      `insert into public.memberships (organisation_id, user_id, role, worker_id)
       values ($1, $2, 'worker', $3)`,
      [org, await login(name), W[name]],
    );
  }
  if (at.site) await mapTo(name, at.site);
}

const mapTo = (name: string, site: string) =>
  db.query(
    `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
     values ($1, $2, $3, private.org_today($1))`,
    [org, W[name], S[site]],
  );
/** Posted there until yesterday. */
const unmap = (name: string) =>
  db.query(
    `update public.worker_assignments set effective_from = private.org_today($2) - 30,
       effective_to = private.org_today($2) - 1
     where worker_id = $1 and site_id is not null and effective_to is null`,
    [W[name], org],
  );

type Extra = { channel?: string; headers?: string };
async function as<T extends pg.QueryResultRow>(
  name: string,
  sql: string,
  params: unknown[] = [],
  extra: Extra = {},
  conn = db,
): Promise<T[]> {
  await conn.query("begin");
  try {
    const claims = await liveClaims(conn, { sub: U[name]!, role: "authenticated" });
    await conn.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    if (extra.channel) {
      await conn.query("select set_config('metalira.audit_channel', $1, true)", [extra.channel]);
    }
    await conn.query("set local role authenticated");
    const { rows } = await conn.query<T>(sql, params);
    await conn.query("commit");
    return rows;
  } catch (error) {
    await conn.query("rollback");
    throw error;
  }
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "none";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

const ALL = { team: "everyone", site: "everyone", department: "everyone", project: "everyone" };
const turnOn = (groups: Record<string, string>, who = "owner", extra: Extra = {}) =>
  as(who, "select public.set_company_chat_groups($1, $2)", [org, JSON.stringify(groups)], extra);
const mode = (value: string) => as("owner", "select public.set_company_chat($1, $2)", [org, value]);
/** The job, as pg_cron runs it. */
const job = () => db.query("call private.chat_catch_up_groups(1000)");

const groupOf = async (kind: string, source: string) =>
  (
    await db.query<{ id: string }>(
      "select id::text from public.chat_conversations where organisation_id = $1 and kind = $2 and source_id = $3",
      [org, kind, source],
    )
  ).rows[0]?.id;
const nameOf = (user: string) => Object.keys(U).find((k) => U[k] === user) ?? "someone else";
/** Who has an open stay, by name. */
const stays = async (kind: string, source: string) =>
  (
    await db.query<{ user_id: string }>(
      `select m.user_id::text from public.chat_members m
       join public.chat_conversations c on c.id = m.conversation_id
       where c.organisation_id = $1 and c.kind = $2 and c.source_id = $3 and m.left_at is null`,
      [org, kind, source],
    )
  ).rows
    .map((r) => nameOf(r.user_id))
    .sort();
const send = async (who: string, chat: string, body = "Hello", conn = db) =>
  (
    await as<{ s: { id: string; seq: number } }>(
      who,
      "select public.chat_send($1, $2, gen_random_uuid(), $3) as s",
      [org, chat, body],
      {},
      conn,
    )
  )[0]!.s;
const page = (who: string, chat: string) =>
  as<{ body: string; seq: string }>(who, "select * from public.chat_messages_page($1, $2)", [
    org,
    chat,
  ]);
type Row = { conversation_id: string; kind: string; title: string; unread: string; muted: boolean };
const list = (who: string) =>
  as<Row>(who, "select * from public.chat_list($1, null, null, 100)", [org]);
const titles = async (who: string) => (await list(who)).map((r) => r.title).sort();
interface Open {
  title: string;
  can_send: boolean;
  can_manage: boolean;
  closed: string | null;
  people_count: number;
  muted: boolean;
  people: { user_id: string; name: string; job_title: string | null; leads: boolean }[];
}
const open = async (who: string, chat: string) =>
  (await as<{ c: Open }>(who, "select public.chat_conversation($1, $2) as c", [org, chat]))[0]!.c;
/** Everything of one chat a person can read from the tables themselves. */
const fromTables = async (who: string, chat: string) =>
  (
    await as<{ n: number }>(
      who,
      `select (select count(*) from public.chat_messages where conversation_id = $1)::int
         + (select count(*) from public.chat_members where conversation_id = $1)::int
         + (select count(*) from public.chat_conversations where id = $1)::int as n`,
      [chat],
    )
  )[0]!.n;
/** Neither the functions nor the tables give this chat to them. */
async function shut(who: string, chat: string) {
  expect(await codeOf(page(who, chat)), `${who} page`).toBe("MLCH4");
  expect(await codeOf(open(who, chat)), `${who} open`).toBe("MLCH4");
  expect(await codeOf(send(who, chat)), `${who} send`).toBe("MLCH4");
  expect(await fromTables(who, chat), `${who} tables`).toBe(0);
  expect(
    (await list(who)).some((r) => r.conversation_id === chat),
    `${who} list`,
  ).toBe(false);
}

/** The minute's own job would take work out of these tests' hands. */
const schedule = (on: boolean) =>
  db.query(
    "select cron.alter_job(jobid, active := $1) from cron.job where jobname = 'chat-groups'",
    [on],
  );

beforeAll(async () => {
  db = await pgClient();
  await schedule(false);
  org = randomUUID();
  await db.query("insert into public.organisations (id, name) values ($1, 'Groups Test Ltd')", [
    org,
  ]);
  const department = (name: string, parent: string | null = null) =>
    id(
      `insert into public.departments (organisation_id, name, parent_id) values ($1, $2, $3) returning id::text`,
      [org, name, parent],
    );
  D.ops = await department("Operations");
  D.night = await department("Night shift", D.ops);
  D.stores = await department("Stores");
  const client = (name: string) =>
    id("insert into public.clients (organisation_id, name) values ($1, $2) returning id::text", [
      org,
      name,
    ]);
  const coast = await client("Coastline");
  await client("Delta Foods");
  const site = (name: string, kind: string, of: string | null) =>
    id(
      `insert into public.sites (organisation_id, name, kind, client_id) values ($1, $2, $3, $4) returning id::text`,
      [org, name, kind, of],
    );
  S.gate = await site("Main gate", "client", coast);
  S.wharf = await site("Wharf", "client", coast);
  S.annex = await site("Annex", "office", null);

  await manager("owner", "owner");
  await manager("hr", "hr");
  await manager("line", "line_manager");
  await manager("pm", "ops_manager");
  // A crew: supervisor Sule (who reports to line), Ada and Bola.
  await worker("sule", { bossMember: "line", department: "ops" });
  await worker("ada", { boss: "sule", department: "night", site: "gate" });
  await worker("bola", { boss: "sule", department: "night", site: "gate" });
  await worker("chidi", { bossMember: "line", department: "stores", site: "wharf" });
  await worker("dayo", { bossMember: "line", department: "stores", site: "wharf" });
  // Someone with no login at the gate, whose boss is HR: HR is their boss there all the same.
  await worker("efe", { bossMember: "hr", site: "gate" }, false);
  P.fence = await id(
    `insert into public.projects (organisation_id, name, project_type, manager_membership_id)
     values ($1, 'New fence', 'internal', $2) returning id::text`,
    [org, M.pm],
  );
  await db.query(
    `insert into public.worker_assignments (organisation_id, worker_id, project_id, effective_from)
     values ($1, $2, $3, private.org_today($1))`,
    [org, W.dayo, P.fence],
  );
  await mode("everyone");
}, 60_000);

afterAll(async () => {
  if (db) await schedule(true);
  await db?.end();
});

describe("the owner's switch", () => {
  it("is off for every kind, and nobody is in anything", async () => {
    await job();
    const { rows } = await db.query("select chat_groups from public.organisations where id = $1", [
      org,
    ]);
    expect(rows[0].chat_groups).toEqual({});
    expect(await titles("ada")).toEqual([]);
  });

  it("is an owner's only, never through Lira, with real choices only", async () => {
    for (const who of ["hr", "line", "pm", "ada"]) {
      expect(await codeOf(turnOn(ALL, who)), who).toBe("42501");
      expect(
        await codeOf(as(who, "select * from public.chat_groups_preview($1)", [org])),
        who,
      ).toBe("42501");
    }
    expect(await codeOf(turnOn(ALL, "owner", { channel: "lira" }))).toBe("MLCH0");
    expect(await codeOf(turnOn({ team: "nobody" }))).toBe("22023");
    expect(await codeOf(turnOn({ client: "everyone" }))).toBe("22023");
    expect(
      await codeOf(
        as("owner", "update public.organisations set chat_groups = '{}' where id = $1", [org]),
      ),
    ).toBe("42501");
  });

  it("says what each kind would hold before it is on, with no names", async () => {
    const rows = await as("owner", "select * from public.chat_groups_preview($1)", [org]);
    expect(rows).toEqual([
      { kind: "team", groups: "1", people: "4", biggest: "4", over_limit: "0" },
      { kind: "site", groups: "2", people: "7", biggest: "4", over_limit: "0" },
      { kind: "department", groups: "3", people: "6", biggest: "4", over_limit: "0" },
      { kind: "project", groups: "1", people: "2", biggest: "2", over_limit: "0" },
    ]);
  });

  it("isn't for a company with chat off", async () => {
    await mode("off");
    expect(await codeOf(turnOn(ALL))).toBe("MLCH1");
    await mode("everyone");
  });

  it("is in the activity log once, with the kinds and nobody's name", async () => {
    await turnOn(ALL);
    const { rows } = await db.query(
      `select action, before, after, entity_id from public.audit_log
       where organisation_id = $1 and action like '%chat_groups%'`,
      [org],
    );
    expect(rows).toEqual([
      {
        action: "company.chat_groups_changed",
        before: { chat_groups: {} },
        after: { chat_groups: ALL },
        entity_id: org,
      },
    ]);
  });
});

describe("who is in each", () => {
  it("a team is a supervisor, their people and the person the supervisor reports to", async () => {
    expect(await stays("team", W.sule!)).toEqual(["ada", "bola", "line", "sule"]);
  });

  it("a site is who is mapped there and who they report to, a boss of someone with no login too", async () => {
    expect(await stays("site", S.gate!)).toEqual(["ada", "bola", "hr", "sule"]);
    expect(await stays("site", S.wharf!)).toEqual(["chidi", "dayo", "line"]);
    // Nobody is mapped there: no group.
    expect(await groupOf("site", S.annex!)).toBeUndefined();
  });

  it("a department holds those under it; the one under it doesn't hold its own parent", async () => {
    expect(await stays("department", D.ops!)).toEqual(["ada", "bola", "line", "sule"]);
    expect(await stays("department", D.night!)).toEqual(["ada", "bola", "sule"]);
    expect(await stays("department", D.stores!)).toEqual(["chidi", "dayo", "line"]);
  });

  it("a project is its manager, members and mapped people", async () => {
    expect(await stays("project", P.fence!)).toEqual(["dayo", "pm"]);
    await db.query(
      "insert into public.project_members (organisation_id, project_id, membership_id) values ($1, $2, $3)",
      [org, P.fence, M.hr],
    );
    await job();
    expect(await stays("project", P.fence!)).toEqual(["dayo", "hr", "pm"]);
  });

  it("an owner isn't put in them, and reads none", async () => {
    expect(await titles("owner")).toEqual([]);
    for (const [kind, source] of [
      ["team", W.sule],
      ["site", S.gate],
      ["department", D.ops],
    ] as const) {
      await shut("owner", (await groupOf(kind, source!))!);
    }
  });

  it("each shows its real name today; two sites with one name say whose they are", async () => {
    expect(await titles("ada")).toEqual([
      "Main gate",
      "Night shift",
      "Operations",
      "sule Worker's team",
    ]);
    await db.query("update public.sites set name = 'Harbour gate' where id = $1", [S.gate]);
    expect(await titles("ada")).toContain("Harbour gate");
    const twin = await id(
      `insert into public.sites (organisation_id, name, kind, client_id)
       select $1, 'harbour gate', 'client', id from public.clients where organisation_id = $1 and name = 'Delta Foods'
       returning id::text`,
      [org],
    );
    // Whose it is only for a manager; a worker gets the state, when it is known.
    expect(await titles("sule")).toContain("Harbour gate");
    expect(await titles("hr")).toContain("Harbour gate (Coastline)");
    await db.query("update public.sites set state = 'Lagos' where id = $1", [S.gate]);
    expect(await titles("ada")).toContain("Harbour gate (Lagos)");
    await db.query("update public.sites set status = 'archived' where id = $1", [twin]);
    expect(await titles("ada")).toContain("Harbour gate");
  });

  it("nobody is added, taken out or leaves by hand", async () => {
    const team = (await groupOf("team", W.sule!))!;
    const member = (who: string, fn: string, arg: unknown) =>
      codeOf(as(who, `select public.${fn}($1, $2, $3)`, [org, team, arg]));
    expect(await member("line", "chat_add_members", [U.owner])).toBe("MLCHB");
    expect(await member("line", "chat_remove_member", U.ada)).toBe("MLCHB");
    expect(await member("ada", "chat_remove_member", U.ada)).toBe("MLCHG");
    expect((await open("line", team)).can_manage).toBe(false);
  });

  it("workers see each other's names and who leads, nothing else", async () => {
    const seen = await open("bola", (await groupOf("site", S.gate!))!);
    expect(seen.people.map((p) => [p.name, p.leads])).toEqual([
      ["ada Worker", false],
      ["bola Worker", false],
      ["hr Manager", true],
      ["sule Worker", true],
    ]);
    for (const person of seen.people) {
      expect(Object.keys(person).sort()).toEqual(
        ["active", "is_manager", "job_title", "leads", "name", "read_seq", "user_id"].sort(),
      );
      expect(person.job_title).toBeNull();
    }
    // And sharing a group opens no chat between two people.
    const wharf = await groupOf("site", S.wharf!);
    expect(wharf).toBeDefined();
    expect(await codeOf(as("ada", "select public.chat_start_direct($1, $2)", [org, U.chidi]))).toBe(
      "MLCH3",
    );
  });

  it("someone on leave, or with a query, looks no different", async () => {
    const team = (await groupOf("team", W.sule!))!;
    const before = await open("ada", team);
    // With the guards and keys aside: what the rows say is what matters here.
    const aside = async (...steps: [sql: string, params: unknown[]][]) => {
      await db.query("begin");
      await db.query("set local session_replication_role = replica");
      let rows = 0;
      for (const [sql, params] of steps) rows += (await db.query(sql, params)).rowCount ?? 0;
      await db.query("commit");
      return rows;
    };
    expect(
      await aside(
        [
          `insert into public.leave_requests
             (organisation_id, worker_id, leave_type_id, leave_year, start_date, end_date, days, status)
           select $1, $2, gen_random_uuid(), extract(year from d)::int, d, d, 1, 'approved'
           from private.org_today($1) d`,
          [org, W.bola],
        ],
        [
          `insert into public.staff_queries
             (organisation_id, worker_id, raised_by, raised_by_name, kind, subject, body, reply_by)
           values ($1, $2, $3, 'hr Manager', 'lateness', 'Late', 'Why were you late?', private.org_today($1) + 3)`,
          [org, W.bola, U.hr],
        ],
      ),
    ).toBe(2);
    try {
      expect(await open("ada", team)).toEqual(before);
      expect(await open("line", team)).toMatchObject({ people_count: 4 });
    } finally {
      await aside(
        ["delete from public.leave_requests where organisation_id = $1", [org]],
        ["delete from public.staff_queries where organisation_id = $1", [org]],
      );
    }
  });
});

describe("moving", () => {
  it("another site: the old one shuts at once, before the job; the new one is read from then on", async () => {
    const gate = (await groupOf("site", S.gate!))!;
    const wharf = (await groupOf("site", S.wharf!))!;
    await send("sule", gate, "At the gate");
    await send("line", wharf, "Said before bola came");
    expect((await page("bola", gate)).map((m) => m.body)).toEqual(["At the gate"]);

    await unmap("bola");
    await mapTo("bola", "wharf");
    // No job has run and bola hasn't opened a list: the stay is still open, and gives nothing.
    expect(await stays("site", S.gate!)).toContain("bola");
    expect(await codeOf(page("bola", gate))).toBe("MLCH4");
    expect(await fromTables("bola", gate)).toBe(0);
    expect(await codeOf(send("bola", gate))).toBe("MLCH4");
    // Nor does a message there tell them.
    await db.query("begin");
    await everyoneHere(db);
    await db.query("select private.chat_signal($1, $2)", [org, gate]);
    const told = await db.query<{ topic: string }>(
      "select topic from realtime.messages where payload ->> 'conversation_id' = $1 and inserted_at >= now()",
      [gate],
    );
    await db.query("rollback");
    expect(told.rows.map((r) => nameOf(r.topic.slice(5))).sort()).toEqual(["ada", "hr", "sule"]);
    await job();
    await shut("bola", gate);
    expect(await stays("site", S.gate!)).toEqual(["ada", "hr", "sule"]);
    expect(await stays("site", S.wharf!)).toEqual(["bola", "chidi", "dayo", "line", "sule"]);
    expect(await page("bola", wharf)).toEqual([]);
    await send("chidi", wharf, "Welcome");
    expect((await page("bola", wharf)).map((m) => m.body)).toEqual(["Welcome"]);
  });

  it("back again: a new stay, without what was said meanwhile", async () => {
    const gate = (await groupOf("site", S.gate!))!;
    await send("ada", gate, "While bola was away");
    await unmap("bola");
    await mapTo("bola", "gate");
    await job();
    expect(await page("bola", gate)).toEqual([]);
    expect(await fromTables("bola", gate)).toBeGreaterThan(0);
    const read = await as<{ body: string }>(
      "bola",
      "select body from public.chat_messages where conversation_id = $1",
      [gate],
    );
    expect(read).toEqual([]);
    await send("ada", gate, "Welcome back");
    expect((await page("bola", gate)).map((m) => m.body)).toEqual(["Welcome back"]);
  });

  it("the tables say who is in a group now, never who was there, when, or how far they read", async () => {
    const gate = (await groupOf("site", S.gate!))!;
    const wharf = (await groupOf("site", S.wharf!))!;
    await as("bola", "select public.chat_mark_read($1, $2, 99)", [org, gate]);
    const seen = async (who: string, chat: string, table: string) =>
      (
        await as<{ user_id: string }>(
          who,
          `select user_id::text from public.${table} where conversation_id = $1`,
          [chat],
        )
      )
        .map((r) => nameOf(r.user_id))
        .sort();
    // Bola was at the wharf and left; at the gate they have two stays.
    expect(await seen("dayo", wharf, "chat_members")).toEqual(["chidi", "dayo", "line"]);
    expect(await seen("dayo", wharf, "chat_reads")).not.toContain("bola");
    expect(await seen("ada", gate, "chat_members")).toEqual(["ada", "bola", "hr", "sule"]);
    expect(await seen("bola", gate, "chat_members")).toEqual(["ada", "bola", "bola", "hr", "sule"]);
  });

  it("opening the list joins one's own groups before the job runs, and ends the old ones", async () => {
    await unmap("ada");
    await mapTo("ada", "wharf");
    const now = await titles("ada");
    expect(now).toContain("Wharf");
    expect(now).not.toContain("Harbour gate");
    expect(await stays("site", S.gate!)).not.toContain("ada");
    await unmap("ada");
    await mapTo("ada", "gate");
    await job();
  });

  it("another department and another supervisor", async () => {
    await db.query("update public.workers set department_id = $2 where id = $1", [W.ada, D.stores]);
    const night = (await groupOf("department", D.night!))!;
    expect(await codeOf(page("ada", night))).toBe("MLCH4");
    await job();
    expect(await stays("department", D.night!)).toEqual(["bola", "sule"]);
    expect(await stays("department", D.ops!)).toEqual(["bola", "line", "sule"]);
    // Sule is ada's boss, so he is in her new department's group.
    expect(await stays("department", D.stores!)).toEqual(["ada", "chidi", "dayo", "line", "sule"]);
    await db.query(
      "update public.workers set line_manager_worker_id = null, line_manager_membership_id = $2 where id = $1",
      [W.ada, M.line],
    );
    await shut("ada", (await groupOf("team", W.sule!))!);
    await job();
    expect(await stays("team", W.sule!)).toEqual(["bola", "line", "sule"]);
    await db.query(
      `update public.workers set department_id = $2, line_manager_worker_id = $3, line_manager_membership_id = null
       where id = $1`,
      [W.ada, D.night, W.sule],
    );
    await job();
  });

  it("a manager whose own employment ended heads nothing, though they still sign in", async () => {
    await worker("hadiza", {}, false);
    await db.query("update public.memberships set worker_id = $2 where id = $1", [M.hr, W.hadiza]);
    await db.query("update public.departments set head_worker_id = $2 where id = $1", [
      D.stores,
      W.hadiza,
    ]);
    await job();
    expect(await stays("department", D.stores!)).toContain("hr");
    await db.query("update public.workers set end_date = private.org_today($2) - 1 where id = $1", [
      W.hadiza,
      org,
    ]);
    await shut("hr", (await groupOf("department", D.stores!))!);
    await job();
    expect(await stays("department", D.stores!)).not.toContain("hr");
    await db.query("update public.departments set head_worker_id = null where id = $1", [D.stores]);
    await db.query("update public.memberships set worker_id = null where id = $1", [M.hr]);
    await job();
  });

  it("a department moved under another", async () => {
    await db.query("update public.departments set parent_id = $2 where id = $1", [
      D.night,
      D.stores,
    ]);
    await job();
    expect(await stays("department", D.stores!)).toEqual([
      "ada",
      "bola",
      "chidi",
      "dayo",
      "line",
      "sule",
    ]);
    expect(await stays("department", D.ops!)).toEqual(["line", "sule"]);
    await db.query("update public.departments set parent_id = $2 where id = $1", [D.night, D.ops]);
    await job();
  });
});

describe("leaving and closing", () => {
  it("the end of employment, by hand and by a date that passed", async () => {
    const wharf = (await groupOf("site", S.wharf!))!;
    await db.query("update public.workers set end_date = private.org_today($2) - 1 where id = $1", [
      W.chidi,
      org,
    ]);
    expect(await codeOf(page("chidi", wharf))).toBe("MLCH1");
    expect(await stays("site", S.wharf!)).toEqual(["dayo", "line"]);
    await db.query("update public.workers set end_date = null where id = $1", [W.chidi]);
    await job();
    expect(await stays("site", S.wharf!)).toEqual(["chidi", "dayo", "line"]);
    expect(await page("chidi", wharf)).toEqual([]);

    // A posting whose last day passes, with nothing written: the hourly job sees it.
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `update public.worker_assignments set effective_from = private.org_today($2) - 9,
         effective_to = private.org_today($2) - 1 where worker_id = $1 and site_id is not null`,
      [W.chidi, org],
    );
    await db.query("commit");
    await shut("chidi", wharf);
    await db.query("select private.chat_ask_all_groups()");
    await job();
    expect(await stays("site", S.wharf!)).toEqual(["dayo", "line"]);
    await unmap("chidi");
    await mapTo("chidi", "wharf");
    await job();
  });

  it("someone who hasn't started isn't in yet", async () => {
    await worker("gozi", { boss: "sule" });
    await db.query(
      "update public.workers set start_date = private.org_today($2) + 3 where id = $1",
      [W.gozi, org],
    );
    await job();
    expect(await stays("team", W.sule!)).toEqual(["ada", "bola", "line", "sule"]);
    await db.query("update public.workers set start_date = private.org_today($2) where id = $1", [
      W.gozi,
      org,
    ]);
    await job();
    expect(await stays("team", W.sule!)).toContain("gozi");
    await db.query("update public.workers set line_manager_worker_id = null where id = $1", [
      W.gozi,
    ]);
    await job();
  });

  it("a site archived and opened again, a project done, a department deleted", async () => {
    const wharf = (await groupOf("site", S.wharf!))!;
    await db.query("update public.sites set status = 'archived' where id = $1", [S.wharf]);
    await shut("dayo", wharf);
    await job();
    expect(await stays("site", S.wharf!)).toEqual([]);
    await db.query("update public.sites set status = 'active' where id = $1", [S.wharf]);
    await job();
    // The same group, read from now on.
    expect(await groupOf("site", S.wharf!)).toBe(wharf);
    expect(await page("dayo", wharf)).toEqual([]);

    const fence = (await groupOf("project", P.fence!))!;
    await db.query("update public.projects set status = 'done' where id = $1", [P.fence]);
    await shut("pm", fence);
    await db.query("update public.projects set status = 'active' where id = $1", [P.fence]);

    const old = await id(
      "insert into public.departments (organisation_id, name) values ($1, 'Transport') returning id::text",
      [org],
    );
    await db.query("update public.workers set department_id = $1 where id = any ($2)", [
      old,
      [W.chidi, W.dayo],
    ]);
    await job();
    const transport = (await groupOf("department", old))!;
    await db.query("update public.workers set department_id = $1 where department_id = $2", [
      D.stores,
      old,
    ]);
    await db.query("delete from public.departments where id = $1", [old]);
    await shut("dayo", transport);
    await job();
    expect(await stays("department", old)).toEqual([]);
  });

  it("projects or billing switched off for the company", async () => {
    const fence = (await groupOf("project", P.fence!))!;
    await db.query(
      "update public.organisations set projects_enabled = false, billing_enabled = false where id = $1",
      [org],
    );
    await shut("pm", fence);
    await shut("dayo", (await groupOf("site", S.wharf!))!);
    await db.query(
      "update public.organisations set projects_enabled = true, billing_enabled = true where id = $1",
      [org],
    );
    await job();
    expect(await stays("project", P.fence!)).toEqual(["dayo", "hr", "pm"]);
  });

  it("managers only: workers go, and come back as new stays", async () => {
    const team = (await groupOf("team", W.sule!))!;
    await send("sule", team, "Before the switch");
    await mode("managers");
    expect(await stays("team", W.sule!)).toEqual(["line"]);
    expect(await codeOf(page("ada", team))).toBe("MLCH1");
    await send("line", team, "Only managers read this");
    await mode("everyone");
    expect(await stays("team", W.sule!)).toEqual(["ada", "bola", "line", "sule"]);
    expect(await page("ada", team)).toEqual([]);
  });

  it("a kind turned off shuts its groups; on again is a new stay", async () => {
    const team = (await groupOf("team", W.sule!))!;
    await send("ada", team, "Before");
    await turnOn({ site: "everyone", department: "everyone", project: "everyone" });
    await shut("ada", team);
    await shut("line", team);
    expect(await titles("ada")).toEqual(["Harbour gate", "Night shift", "Operations"]);
    await turnOn(ALL);
    expect(await page("ada", team)).toEqual([]);
  });

  it("off and on again for the whole company loses nobody anything", async () => {
    const team = (await groupOf("team", W.sule!))!;
    await send("ada", team, "Kept over the pause");
    await mode("off");
    await db.query("select private.chat_sync_groups($1)", [org]);
    await mode("everyone");
    expect((await page("bola", team)).map((m) => m.body)).toEqual(["Kept over the pause"]);
  });
});

describe("who writes", () => {
  it("everyone, or only managers and supervisors", async () => {
    const team = (await groupOf("team", W.sule!))!;
    expect((await open("ada", team)).can_send).toBe(true);
    const mine = await send("ada", team, "Mine");
    await turnOn({ ...ALL, team: "leaders" });
    expect(await codeOf(send("ada", team))).toBe("MLCHJ");
    expect(
      await codeOf(as("ada", "select public.chat_edit_message($1, $2, 'Changed')", [org, mine.id])),
    ).toBe("MLCHJ");
    expect(await open("ada", team)).toMatchObject({ can_send: false, closed: "leaders" });
    expect(await codeOf(send("sule", team, "From the supervisor"))).toBe("none");
    expect(await codeOf(send("line", team, "From the manager"))).toBe("none");
    expect((await page("ada", team)).at(-1)!.body).toBe("From the manager");
    // One's own words can always be taken back.
    expect(
      await codeOf(as("ada", "select public.chat_remove_message($1, $2)", [org, mine.id])),
    ).toBe("none");
    // The site's group is as it was.
    expect(await codeOf(send("ada", (await groupOf("site", S.gate!))!))).toBe("none");
    await turnOn(ALL);
  });
});

describe("muting", () => {
  it("is one's own, for a chat one is in, and nobody else sees it", async () => {
    const team = (await groupOf("team", W.sule!))!;
    const mute = (who: string, on: boolean) =>
      as(who, "select public.chat_set_muted($1, $2, $3)", [org, team, on]);
    await mute("ada", true);
    expect((await list("ada")).find((r) => r.conversation_id === team)!.muted).toBe(true);
    expect((await open("ada", team)).muted).toBe(true);
    expect((await open("bola", team)).muted).toBe(false);
    expect(await as("ada", "select user_id from public.chat_mutes")).toHaveLength(1);
    for (const who of ["bola", "line", "owner"]) {
      expect(await as(who, "select user_id from public.chat_mutes"), who).toEqual([]);
    }
    expect(await codeOf(mute("owner", true))).toBe("MLCH4");
    expect(
      await codeOf(
        as("bola", "insert into public.chat_mutes values ($1, $2, $3)", [org, team, U.ada]),
      ),
    ).toBe("42501");
    await mute("ada", false);
    expect((await open("ada", team)).muted).toBe(false);
  });
});

describe("the job", () => {
  const waitingFor = async (company: string) =>
    (
      await db.query<{ n: number }>(
        "select count(*)::int n from private.chat_group_work where organisation_id = $1",
        [company],
      )
    ).rows[0]!.n;
  const waiting = () => waitingFor(org);
  const secondCompany = () =>
    id(
      `insert into public.organisations (id, name, chat_mode, chat_groups)
       values (gen_random_uuid(), 'Second Ltd', 'everyone', '{"site":"everyone"}') returning id::text`,
      [],
    );

  it("is asked for once a transaction, only where groups are on, and undone with it", async () => {
    await job();
    expect(await waiting()).toBe(0);
    await db.query("begin");
    await db.query(
      "update public.workers set department_id = department_id where organisation_id = $1",
      [org],
    );
    expect(await waiting()).toBe(0);
    await db.query("update public.workers set department_id = $2 where organisation_id = $1", [
      org,
      D.stores,
    ]);
    await db.query(
      "update public.worker_assignments set effective_to = effective_to where organisation_id = $1",
      [org],
    );
    expect(await waiting()).toBe(1);
    await db.query("rollback");
    expect(await waiting()).toBe(0);
    // A savepoint undone doesn't take a later change's row with it.
    await db.query("begin");
    await db.query("savepoint one");
    await db.query("update public.departments set head_worker_id = $2 where id = $1", [
      D.ops,
      W.ada,
    ]);
    await db.query("rollback to savepoint one");
    await db.query("update public.departments set head_worker_id = $2 where id = $1", [
      D.ops,
      W.sule,
    ]);
    expect(await waiting()).toBe(1);
    await db.query("rollback");
  });

  it("one company that is stuck is left for later and counted; nobody else waits for it", async () => {
    const other = await secondCompany();
    const stuck = await pgClient();
    const running = await pgClient();
    try {
      // The second company's groups are held by someone else.
      await stuck.query("begin");
      await stuck.query("select private.chat_lock_groups($1)", [other]);
      const team = (await groupOf("team", W.sule!))!;
      // Something to change in the first company, so its job takes every lock it can.
      await db.query("update public.workers set line_manager_worker_id = null where id = $1", [
        W.bola,
      ]);
      await db.query("delete from private.chat_group_work where organisation_id = $1", [org]);
      await db.query(
        `insert into private.chat_group_work (organisation_id, asked_at)
         values ($1, now() - interval '2 minutes'), ($2, now() - interval '1 minute')`,
        [org, other],
      );
      const job = running.query("call private.chat_catch_up_groups()");
      // The job is now waiting for the second company.
      await expect
        .poll(
          async () =>
            (
              await db.query(
                `select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like 'call private.chat_catch_up%'`,
              )
            ).rowCount,
          { interval: 20 },
        )
        .toBe(1);
      expect(await stays("team", W.sule!)).toEqual(["ada", "line", "sule"]);
      // The first company's people go on: a send, someone's last day, and the row itself.
      await db.query("set lock_timeout = '300ms'");
      expect(await codeOf(send("ada", team, "Nobody waits"))).toBe("none");
      await db.query(
        "update public.workers set end_date = private.org_today($2) - 1 where id = $1",
        [W.chidi, org],
      );
      await db.query("begin");
      await db.query("select 1 from public.organisations where id = $1 for update", [org]);
      await db.query("rollback");
      await db.query("reset lock_timeout");
      await job;
      const { rows } = await db.query(
        `select p.tries, p.code, p.next_try_at > now() + interval '1 minute' as later,
           (select count(*)::int from private.chat_group_work w where w.organisation_id = p.organisation_id) as waiting
         from private.chat_group_problems p where p.organisation_id = $1`,
        [other],
      );
      expect(rows).toEqual([{ tries: 1, code: "55P03", later: true, waiting: 1 }]);
      // Free again, but not tried before its time; then done, and no longer counted.
      await stuck.query("rollback");
      await db.query("call private.chat_catch_up_groups()");
      expect(await waitingFor(other)).toBe(1);
      await db.query(
        "update private.chat_group_problems set next_try_at = now() where organisation_id = $1",
        [other],
      );
      await db.query("call private.chat_catch_up_groups()");
      expect(await waitingFor(other)).toBe(0);
      expect(
        (
          await db.query("select 1 from private.chat_group_problems where organisation_id = $1", [
            other,
          ])
        ).rowCount,
      ).toBe(0);
    } finally {
      await db.query("reset lock_timeout");
      await db.query("update public.workers set end_date = null where id = $1", [W.chidi]);
      await stuck.query("rollback");
      await stuck.end();
      await running.end();
      await db.query("update public.workers set line_manager_worker_id = $2 where id = $1", [
        W.bola,
        W.sule,
      ]);
      await db.query("update public.organisations set chat_mode = 'off' where id = $1", [other]);
      await job();
    }
  });

  it("a company whose chat is paused keeps its place in the queue", async () => {
    const other = await secondCompany();
    for (let i = 0; i < 3; i += 1) {
      await db.query("insert into private.chat_group_work (organisation_id) values ($1)", [other]);
    }
    await db.query("update public.organisations set chat_mode = 'off' where id = $1", [other]);
    await job();
    expect(await waitingFor(other)).toBe(3);
    // Each hour what has gathered becomes one row.
    await db.query("select private.chat_ask_all_groups()");
    expect(await waitingFor(other)).toBe(1);
    await db.query("update public.organisations set chat_mode = 'everyone' where id = $1", [other]);
    await job();
    expect(await waitingFor(other)).toBe(0);
    await db.query("update public.organisations set chat_mode = 'off' where id = $1", [other]);
  });

  it("a message is for those who can read it now, in every kind of chat", async () => {
    const recipients = async (chat: string) =>
      (
        await db.query<{ u: string }>("select private.chat_recipients($1, $2)::text as u", [
          org,
          chat,
        ])
      ).rows
        .map((r) => nameOf(r.u))
        .sort();
    const [direct] = await as<{ id: string }>(
      "line",
      "select public.chat_start_direct($1, $2) as id",
      [org, U.gozi],
    );
    expect(await recipients(direct!.id)).toEqual(["gozi", "line"]);
    expect(await recipients((await groupOf("team", W.sule!))!)).toEqual([
      "ada",
      "bola",
      "line",
      "sule",
    ]);
    // With their employment over, gozi's side of a one-to-one chat stays open but reads nothing.
    await db.query(
      "update public.workers set status = 'ended', end_date = private.org_today($2) where id = $1",
      [W.gozi, org],
    );
    expect(await recipients(direct!.id)).toEqual(["line"]);
  });

  it("is scheduled, keeps three days of history, and only platform admins see its counts", async () => {
    const { rows } = await db.query(
      "select jobname, schedule, command from cron.job where jobname in ('chat-groups', 'chat-groups-hourly', 'prune-job-history') order by 1",
    );
    expect(rows).toEqual([
      {
        jobname: "chat-groups",
        schedule: "* * * * *",
        command: "call private.chat_catch_up_groups()",
      },
      {
        jobname: "chat-groups-hourly",
        schedule: "3 * * * *",
        command: "select private.chat_ask_all_groups()",
      },
      {
        jobname: "prune-job-history",
        schedule: "27 3 * * *",
        command: expect.stringContaining("status = 'succeeded'"),
      },
    ]);
    expect(await codeOf(as("owner", "select public.platform_admin_chat_groups_health()"))).not.toBe(
      "none",
    );
  });

  it("a message being sent and the owner's switch never block each other for good", async () => {
    const second = await pgClient();
    try {
      const team = (await groupOf("team", W.sule!))!;
      const codes: string[] = [];
      let over = false;
      const writing = (async () => {
        while (!over) codes.push(await codeOf(send("ada", team, "Busy", second)));
      })();
      for (let i = 0; i < 8; i += 1) {
        codes.push(await codeOf(turnOn(i % 2 ? ALL : { ...ALL, team: "leaders" })));
        codes.push(await codeOf(mode(i % 2 ? "everyone" : "managers")));
      }
      over = true;
      await writing;
      // Refusals by the rules (and the 20 a minute) are right; a deadlock or a timeout isn't.
      expect(new Set(codes).has("none")).toBe(true);
      expect(
        codes.filter((c) => !["none", "MLCHJ", "MLCH1", "MLCH4", "MLCH6"].includes(c)),
      ).toEqual([]);
      await turnOn(ALL);
    } finally {
      await second.end();
    }
  });

  it("nothing in the activity log says who is in a group", async () => {
    const { rows } = await db.query<{ row: string }>(
      `select a::text as row from public.audit_log a
       where a.organisation_id = $1 and a.action like '%chat%'`,
      [org],
    );
    const chats = await db.query<{ id: string }>(
      "select id::text from public.chat_conversations where organisation_id = $1",
      [org],
    );
    for (const { row } of rows)
      for (const { id: chat } of chats.rows) expect(row).not.toContain(chat);
  });
});

describe("speed", () => {
  it("500 people: an import isn't slowed, the job and every read stay quick", async () => {
    await db.query("begin");
    try {
      const big = randomUUID();
      await db.query(
        `insert into public.organisations (id, name, chat_mode, chat_groups)
         values ($1, 'Busy Groups Ltd', 'everyone', '{"team":"everyone","site":"everyone","department":"everyone","project":"everyone"}')`,
        [big],
      );
      await db.query("set local session_replication_role = replica");
      await db.query(
        `create temp table p on commit drop as
           select gen_random_uuid() as id, gen_random_uuid() as worker, gen_random_uuid() as member, g from generate_series(1, 500) g`,
      );
      await db.query(
        `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, raw_app_meta_data, created_at, updated_at)
         select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'busy-' || id || '@example.test', now(), jsonb_build_object('password_set_at', now() + interval '1 second'), now(), now() from p`,
      );
      await db.query(
        `create temp table s on commit drop as select gen_random_uuid() as id, n from generate_series(0, 49) n`,
      );
      await db.query(
        `insert into public.sites (id, organisation_id, name, kind) select id, $1, 'Site ' || n, 'office' from s`,
        [big],
      );
      const dept = randomUUID();
      await db.query(
        "insert into public.departments (id, organisation_id, name) values ($1, $2, 'Guards')",
        [dept, big],
      );
      // 10 managers, 40 supervisors, 450 guards: one department of nearly everyone.
      await db.query(
        `insert into public.workers (id, organisation_id, staff_id, first_name, last_name, employment_type, start_date, status, department_id, line_manager_worker_id, line_manager_membership_id)
         select p.worker, $1, 'BG-' || p.g, 'Worker', 'No ' || p.g, 'permanent', '2025-01-06', 'active', $2,
           case when p.g > 50 then (select b.worker from p b where b.g = 11 + p.g % 40) end,
           case when p.g <= 50 then (select b.member from p b where b.g = 1 + p.g % 10) end
         from p where p.g > 10`,
        [big, dept],
      );
      await db.query(
        `insert into public.memberships (id, organisation_id, user_id, role, packs, worker_id)
         select member, $1, id, k::public.membership_role, array[k]::public.membership_role[], case when g > 10 then worker end
         from (select *, case when g > 10 then 'worker' else 'ops_manager' end as k from p) p`,
        [big],
      );
      await db.query("set local session_replication_role = origin");
      const map = async () => {
        const begun = performance.now();
        await db.query(
          `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
           select $1, p.worker, s.id, private.org_today($1) from p join s on s.n = p.g % 50 where p.g > 10`,
          [big],
        );
        return performance.now() - begun;
      };
      const times: Record<string, number> = {};
      await db.query("savepoint mapping");
      await db.query(
        "alter table public.worker_assignments disable trigger worker_assignments_chat_groups",
      );
      times["mapping 490, without chat"] = await map();
      await db.query("rollback to savepoint mapping");
      times["mapping 490, with chat"] = await map();
      expect(
        (
          await db.query(
            "select count(*)::int n from private.chat_group_work where organisation_id = $1",
            [big],
          )
        ).rows[0].n,
      ).toBe(1);

      let begun = performance.now();
      const changed = await db.query("select private.chat_sync_groups($1) n", [big]);
      times["the job, all new"] = performance.now() - begun;
      expect(changed.rows[0].n).toBeGreaterThan(1500);
      for (const t of [
        "chat_conversations",
        "chat_members",
        "memberships",
        "workers",
        "worker_assignments",
      ]) {
        await db.query(`analyze public.${t}`);
      }
      begun = performance.now();
      await db.query("select private.chat_sync_groups($1)", [big]);
      times["the job, nothing new"] = performance.now() - begun;

      const timed = async (sql: string, params: unknown[]) => {
        let best = Infinity;
        for (let i = 0; i < 3; i += 1) {
          const { rows } = await db.query(`explain (analyze, format json) ${sql}`, params);
          best = Math.min(best, rows[0]["QUERY PLAN"][0]["Execution Time"] as number);
        }
        return best;
      };
      const chat = async (kind: string, source: string) =>
        (
          await db.query<{ id: string }>(
            "select id::text from public.chat_conversations where organisation_id = $1 and kind = $2 and source_id = $3",
            [big, kind, source],
          )
        ).rows[0]!.id;
      const guards = await chat("department", dept);
      const site = await chat(
        "site",
        (await db.query<{ id: string }>("select id::text from s where n = 11")).rows[0]!.id,
      );
      for (const [who, g] of [
        ["supervisor", 11],
        ["guard", 61],
      ] as const) {
        const { rows } = await db.query("select id::text from p where g = $1", [g]);
        const claims = await liveClaims(db, { sub: rows[0].id, role: "authenticated" });
        await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
        await db.query("set local role authenticated");
        times[`${who} list`] = await timed("select * from public.chat_list($1)", [big]);
        times[`${who} opens 500`] = await timed("select public.chat_conversation($1, $2)", [
          big,
          guards,
        ]);
        times[`${who} opens a site`] = await timed("select public.chat_conversation($1, $2)", [
          big,
          site,
        ]);
        times[`${who} page`] = await timed("select * from public.chat_messages_page($1, $2)", [
          big,
          site,
        ]);
        times[`${who} sends to a site`] = await timed(
          "select public.chat_send($1, $2, gen_random_uuid(), 'Hello')",
          [big, site],
        );
        times[`${who} table`] = await timed(
          "select * from public.chat_messages where conversation_id = $1 order by seq desc limit 50",
          [site],
        );
        if (who === "supervisor") {
          times["supervisor sends to 500"] = await timed(
            "select public.chat_send($1, $2, gen_random_uuid(), 'Hello')",
            [big, guards],
          );
          const { rows: seen } = await db.query("select public.chat_conversation($1, $2) c", [
            big,
            guards,
          ]);
          expect(seen[0].c.people_count).toBe(500);
          expect(seen[0].c.people.length).toBeLessThan(60);
          const { rows: listed } = await db.query(
            "select user_id::text from public.chat_members where conversation_id = $1",
            [guards],
          );
          expect(listed).toHaveLength(1);
        } else {
          // Over 100 people: only those who lead write.
          await db.query("savepoint refused");
          expect(
            await codeOf(
              db.query("select public.chat_send($1, $2, gen_random_uuid(), 'Hi')", [big, guards]),
            ),
          ).toBe("MLCHJ");
          await db.query("rollback to savepoint refused");
        }
        await db.query("reset role");
      }
      console.info(
        "team chat groups, timings (ms)",
        JSON.stringify(times, (_, v) => (typeof v === "number" ? Math.round(v) : v)),
      );
      for (const [what, ms] of Object.entries(times)) {
        expect(ms, what).toBeLessThan(
          what.startsWith("the job") || what.startsWith("mapping") ? 5_000 : 300,
        );
      }
    } finally {
      await db.query("rollback");
    }
  }, 180_000);
});
