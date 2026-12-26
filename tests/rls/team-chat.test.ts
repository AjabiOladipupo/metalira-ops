/**
 * Slice 14.0: team chat's foundations (docs/PHASE_14.md "14.0 design").
 * - The switch: an owner only, never through Lira, not on Services, not while paused.
 * - Who can message whom: managers anyone; workers their team, supervisor, line manager and HR.
 *   A change of team, the end of employment, a lost manager login or an unlink counts at once.
 * - Only the people in a chat read it: no owner, HR or admin branch, not through the audit log or
 *   the company export. The words before an edit are out of everyone's reach.
 * - A message is sent once per key, from two connections at once too. Limits. The 15 minutes.
 * - Signals: one private channel a person, no words, nobody can send. A removed member with an
 *   open channel fetches nothing.
 * - Speed with 500 people, 2,000 chats and 200,000 messages.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CHAT_LIMITS } from "@/lib/chat";
import { hasPersonalNumber } from "@/lib/personal-number";

import { everyoneHere } from "./helpers/chat-here";
import {
  adminClient,
  anonClient,
  createTestUser,
  liveClaims,
  pgClient,
  type TestUser,
} from "./helpers/supabase";

const SECRET = "the words nobody else may read";

let db: pg.Client;
let org: string;
let otherOrg: string;
let siteA: string;
let siteB: string;
let office: string;
let ops: string;
let cleaning: string;

/** Logins by name. */
const U: Record<string, string> = {};
/** Worker records by name. */
const W: Record<string, string> = {};

async function addUser(name: string): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'chat-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'),
       jsonb_build_object('full_name', $2::text), now(), now())`,
    [id, `${name} Manager`],
  );
  U[name] = id;
  return id;
}

async function addManager(name: string, role: string, orgId = org): Promise<string> {
  const id = await addUser(name);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.memberships (organisation_id, user_id, role)
     values ($1, $2, $3::public.membership_role) returning id::text`,
    [orgId, id, role],
  );
  return rows[0]!.id;
}

async function addWorker(
  name: string,
  extra: { department?: string; lineWorker?: string; lineMember?: string; site?: string } = {},
  orgId = org,
): Promise<string> {
  const user = await addUser(name);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type,
       start_date, department_id, line_manager_worker_id, line_manager_membership_id, job_title)
     values ($1, $2, $3, 'Worker', 'permanent', '2025-01-06', $4, $5, $6, 'Cleaner') returning id::text`,
    [
      orgId,
      `CH-${randomUUID().slice(0, 8)}`,
      name,
      extra.department ?? null,
      extra.lineWorker ?? null,
      extra.lineMember ?? null,
    ],
  );
  W[name] = rows[0]!.id;
  await db.query(
    `insert into public.memberships (organisation_id, user_id, role, worker_id)
     values ($1, $2, 'worker', $3)`,
    [orgId, user, W[name]],
  );
  if (extra.site) await mapTo(name, extra.site);
  return W[name];
}

async function mapTo(name: string, site: string): Promise<void> {
  await db.query(
    `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
     values ($1, $2, $3, private.org_today($1))`,
    [org, W[name], site],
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

type Extra = { channel?: string; headers?: string };

/** Runs one statement as a signed-in person and keeps what it wrote. */
async function as<T extends pg.QueryResultRow>(
  name: string,
  sql: string,
  params: unknown[] = [],
  extra: Extra = {},
  conn = db,
): Promise<T[]> {
  await conn.query("begin");
  try {
    const claims = await liveClaims(conn, { sub: U[name] ?? name, role: "authenticated" });
    await conn.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    if (extra.channel) {
      await conn.query("select set_config('metalira.audit_channel', $1, true)", [extra.channel]);
    }
    if (extra.headers) {
      await conn.query("select set_config('request.headers', $1, true)", [extra.headers]);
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

/** The refusal's code, or "none". */
async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "none";
  } catch (error) {
    return (error as { code?: string }).code ?? "no code";
  }
}

const setMode = (name: string, mode: string, extra?: Extra) =>
  as(name, "select public.set_company_chat($1, $2)", [org, mode], extra);
const start = async (from: string, to: string) =>
  (
    await as<{ id: string }>(from, "select public.chat_start_direct($1, $2) as id", [
      org,
      U[to] ?? to,
    ])
  )[0]!.id;
const group = async (from: string, people: string[], title = "Night team") =>
  (
    await as<{ id: string }>(from, "select public.chat_create_group($1, $2, $3) as id", [
      org,
      title,
      people.map((p) => U[p]),
    ])
  )[0]!.id;
type Sent = { id: string; seq: number; repeated: boolean };
const send = async (
  from: string,
  chat: string,
  body = "Hello",
  key: string = randomUUID(),
  conn = db,
) =>
  (
    await as<{ sent: Sent }>(
      from,
      "select public.chat_send($1, $2, $3, $4) as sent",
      [org, chat, key, body],
      {},
      conn,
    )
  )[0]!.sent;
const page = (name: string, chat: string, after: number | null = null) =>
  as<{ id: string; seq: string; body: string | null; sender_name: string; mine: boolean }>(
    name,
    "select * from public.chat_messages_page($1, $2, null, $3)",
    [org, chat, after],
  );
const contacts = async (name: string) =>
  (
    await as<{ user_id: string }>(
      name,
      "select * from public.chat_contacts($1, null, null, null, 100)",
      [org],
    )
  )
    .map((r) => Object.keys(U).find((k) => U[k] === r.user_id) ?? "someone else")
    .sort();

beforeAll(async () => {
  db = await pgClient();
  org = randomUUID();
  otherOrg = randomUUID();
  await db.query(
    "insert into public.organisations (id, name) values ($1, 'Chat Test Ltd'), ($2, 'Other Chat Ltd')",
    [org, otherOrg],
  );
  const departments = await db.query<{ id: string }>(
    `insert into public.departments (organisation_id, name) values ($1, 'Operations'), ($1, 'Cleaning')
     returning id::text`,
    [org],
  );
  ops = departments.rows[0]!.id;
  cleaning = departments.rows[1]!.id;
  const client = await db.query<{ id: string }>(
    "insert into public.clients (organisation_id, name) values ($1, 'Coastline') returning id::text",
    [org],
  );
  const site = async (name: string, kind: string, clientId: string | null) =>
    (
      await db.query<{ id: string }>(
        `insert into public.sites (organisation_id, name, kind, client_id)
         values ($1, $2, $3, $4) returning id::text`,
        [org, name, kind, clientId],
      )
    ).rows[0]!.id;
  siteA = await site("Site A", "client", client.rows[0]!.id);
  siteB = await site("Site B", "client", client.rows[0]!.id);
  office = await site("Second office", "office", null);

  await addManager("owner", "owner");
  await addManager("superadmin", "super_admin");
  await addManager("hr", "hr");
  await addManager("finance", "finance");
  const line = await addManager("line", "line_manager");
  await addManager("opsmanager", "ops_manager");
  // A crew: a supervisor on the phone app, with two people on two sites.
  await addWorker("supervisor", { site: siteB });
  await addWorker("ada", { lineWorker: W.supervisor, site: siteA });
  await addWorker("bola", { lineWorker: W.supervisor, site: siteB });
  // Under the line manager, on site A with ada.
  await addWorker("chidi", { lineMember: line, site: siteA, department: cleaning });
  // Office people in one department, and one of its people out at a client's site.
  await addWorker("dayo", { department: ops, site: office });
  await addWorker("efe", { department: ops });
  await addWorker("femi", { department: ops, site: siteB });
  // Nobody's: no team, no site.
  await addWorker("gozi", { lineMember: line });
  await addManager("stranger", "owner", otherOrg);
  await db.query("update public.organisations set chat_mode = 'everyone' where id = $1", [
    otherOrg,
  ]);
}, 60_000);

afterAll(async () => {
  await db?.end();
});

describe("the switch", () => {
  it("is off for a new company, and nobody can use chat", async () => {
    const { rows } = await db.query("select chat_mode from public.organisations where id = $1", [
      org,
    ]);
    expect(rows[0].chat_mode).toBe("off");
    expect(await codeOf(start("owner", "hr"))).toBe("MLCH1");
    const [state] = await as<{ s: Record<string, unknown> }>(
      "owner",
      "select public.chat_state($1) as s",
      [org],
    );
    expect(state!.s).toEqual({
      can_read: false,
      can_send: false,
      can_make_groups: false,
      state: "off",
      left_group: false,
    });
  });

  it("is an owner's only, and never through Lira", async () => {
    for (const who of ["superadmin", "hr", "finance", "line", "opsmanager", "ada", "stranger"]) {
      expect(await codeOf(setMode(who, "everyone")), who).toBe("42501");
    }
    expect(await codeOf(setMode("owner", "everyone", { channel: "lira" }))).toBe("MLCH0");
    expect(await codeOf(setMode("owner", "loud"))).toBe("22023");
    // Nor by writing the column.
    expect(
      await codeOf(
        as("owner", "update public.organisations set chat_mode = 'everyone' where id = $1", [org]),
      ),
    ).toBe("42501");
  });

  it("managers only: managers can, workers can't", async () => {
    await setMode("owner", "managers");
    expect(await codeOf(start("owner", "hr"))).toBe("none");
    expect(await codeOf(start("ada", "hr"))).toBe("MLCH1");
    expect(await codeOf(start("owner", "ada"))).toBe("MLCH3");
  });

  it("isn't on the Services plan, and can be turned off there", async () => {
    const plan = (sql: string) =>
      aside([`update public.company_subscriptions set ${sql} where organisation_id = $1`, [org]]);
    await plan("chosen_plan_code = 'services', chosen_cycle = 'monthly'");
    try {
      expect(await codeOf(setMode("owner", "everyone"))).toBe("MLCH2");
      expect(await codeOf(start("owner", "finance"))).toBe("MLCH2");
      expect(await codeOf(setMode("owner", "off"))).toBe("none");
      expect(await codeOf(setMode("owner", "managers"))).toBe("MLCH2");
    } finally {
      await plan("chosen_plan_code = null, chosen_cycle = null");
    }
    expect(await codeOf(setMode("owner", "everyone"))).toBe("none");
  });

  it("is audited, without anything else", async () => {
    const { rows } = await db.query(
      `select before, after, actor_id from public.audit_log
       where organisation_id = $1 and action = 'company.chat_changed' order by at limit 1`,
      [org],
    );
    expect(rows[0]).toMatchObject({
      before: { chat_mode: "off" },
      after: { chat_mode: "managers" },
      actor_id: U.owner,
    });
  });
});

describe("who can message whom", () => {
  it("a manager reaches everyone in chat, and nobody outside it", async () => {
    const all = Object.keys(U).filter((k) => k !== "stranger");
    for (const who of ["owner", "hr", "finance", "line", "opsmanager", "superadmin"]) {
      expect(await contacts(who), who).toEqual(all.filter((k) => k !== who).sort());
    }
  });

  it("a worker reaches their team, supervisor, line manager and HR only", async () => {
    // Crew mate bola, supervisor, and chidi on the same site.
    expect(await contacts("ada")).toEqual(["bola", "chidi", "hr", "supervisor"]);
    // A supervisor reaches the crew, and whoever shares their own site.
    expect(await contacts("supervisor")).toEqual(["ada", "bola", "femi", "hr"]);
    // Sharing a line manager who has a manager login doesn't make a team.
    expect(await contacts("chidi")).toEqual(["ada", "hr", "line"]);
    expect(await contacts("gozi")).toEqual(["hr", "line"]);
    // A department counts only for people not placed at a client's site.
    expect(await contacts("dayo")).toEqual(["efe", "hr"]);
    expect(await contacts("femi")).toEqual(["bola", "hr", "supervisor"]);
  });

  it("refuses with the same words whoever the person is", async () => {
    const tries = [U.owner!, U.gozi!, U.stranger!, U.ada!, randomUUID()];
    const messages = new Set<string>();
    for (const to of tries) {
      const error = await start("ada", to).catch((e: Error & { code: string }) => e);
      expect((error as { code: string }).code).toBe("MLCH3");
      messages.add((error as Error).message);
    }
    expect(messages.size).toBe(1);
  });

  it("returns no phone, email or address", async () => {
    const rows = await as("owner", "select * from public.chat_contacts($1)", [org]);
    expect(Object.keys(rows[0]!).sort()).toEqual(["is_manager", "job_title", "name", "user_id"]);
    expect(JSON.stringify(rows)).not.toContain("@");
  });

  it("a custom role with a manager's pack is a manager", async () => {
    const id = await addUser("custom");
    const role = randomUUID();
    await aside(
      [
        `insert into public.custom_roles (id, organisation_id, name, packs, areas)
         values ($1, $2, 'Night desk', array['line_manager']::public.membership_role[], array['people'])`,
        [role, org],
      ],
      [
        `insert into public.memberships (organisation_id, user_id, role, packs, custom_role_id)
         values ($1, $2, 'custom', array['line_manager']::public.membership_role[], $3)`,
        [org, id, role],
      ],
    );
    expect(await contacts("custom")).toContain("ada");
    await db.query("delete from public.memberships where user_id = $1", [id]);
    delete U.custom;
  });

  it("a linked manager is a manager, and is their own crew's line manager only while linked", async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
       values ($1, 'CH-LINK', 'Linked', 'Record', 'permanent', '2025-01-06') returning id::text`,
      [org],
    );
    const link = (worker: string | null) =>
      aside([
        "update public.memberships set worker_id = $2 where user_id = $1",
        [U.opsmanager, worker],
      ]);
    await db.query(
      "update public.workers set line_manager_worker_id = $2, line_manager_membership_id = null where id = $1",
      [W.gozi, rows[0]!.id],
    );
    expect(await contacts("gozi")).toEqual(["hr"]);
    await link(rows[0]!.id);
    expect(await contacts("gozi")).toEqual(["hr", "opsmanager"]);
    const chat = await start("gozi", "opsmanager");
    await link(null);
    expect(await contacts("gozi")).toEqual(["hr"]);
    // The manager still reaches the worker, so the chat stays open both ways.
    expect(await codeOf(send("gozi", chat))).toBe("none");
  });

  it("a change of team counts at once: the old chat is read, not sent in", async () => {
    const chat = await start("dayo", "efe");
    await send("dayo", chat, "Before");
    await db.query("update public.workers set department_id = $2 where id = $1", [W.efe, cleaning]);
    expect(await contacts("dayo")).toEqual(["hr"]);
    expect(await codeOf(send("dayo", chat))).toBe("MLCHF");
    expect(await codeOf(send("efe", chat))).toBe("MLCHF");
    expect((await page("efe", chat)).map((m) => m.body)).toEqual(["Before"]);
    await db.query("update public.workers set department_id = $2 where id = $1", [W.efe, ops]);
    expect(await codeOf(send("efe", chat, "Back"))).toBe("none");
  });

  it("one chat for a pair, whoever starts it, from two connections at once", async () => {
    const second = await pgClient();
    try {
      const open = (from: string, to: string, conn: pg.Client) =>
        as<{ id: string }>(
          from,
          "select public.chat_start_direct($1, $2) as id",
          [org, U[to]],
          {},
          conn,
        );
      const [a, b] = await Promise.all([open("ada", "bola", db), open("bola", "ada", second)]);
      expect(a[0]!.id).toBe(b[0]!.id);
      expect(await start("ada", "bola")).toBe(a[0]!.id);
      const { rows } = await db.query(
        "select count(*)::int as n from public.chat_members where conversation_id = $1",
        [a[0]!.id],
      );
      expect(rows[0].n).toBe(2);
    } finally {
      await second.end();
    }
  });
});

describe("only the people in a chat read it", () => {
  let chat: string;
  let message: string;

  beforeAll(async () => {
    chat = await start("ada", "chidi");
    message = (await send("ada", chat, SECRET)).id;
  });

  it("no owner, HR, manager or other company reads it, by any route", async () => {
    for (const who of [
      "owner",
      "superadmin",
      "hr",
      "line",
      "opsmanager",
      "supervisor",
      "stranger",
    ]) {
      for (const table of ["chat_conversations", "chat_members", "chat_messages", "chat_reads"]) {
        const column = table === "chat_conversations" ? "id" : "conversation_id";
        const rows = await as(who, `select * from public.${table} where ${column} = $1`, [chat]);
        expect(rows, `${who} ${table}`).toEqual([]);
      }
      const company = who === "stranger" ? otherOrg : org;
      for (const fn of ["chat_messages_page", "chat_conversation"]) {
        expect(
          await codeOf(as(who, `select * from public.${fn}($1, $2)`, [company, chat])),
          `${who} ${fn}`,
        ).toBe("MLCH4");
      }
      expect(
        await codeOf(as(who, "select public.chat_remove_message($1, $2)", [company, message])),
        who,
      ).toBe("MLCH4");
    }
    // The chat's own company named by someone who isn't in it.
    expect(
      await codeOf(as("stranger", "select * from public.chat_messages_page($1, $2)", [org, chat])),
    ).toBe("MLCH1");
    // The people in it do.
    const rows = await as(
      "chidi",
      "select body from public.chat_messages where conversation_id = $1",
      [chat],
    );
    expect(rows).toEqual([{ body: SECRET }]);
  });

  it("the activity log never says who chats with whom, with both people acting", async () => {
    const { rows: before } = await db.query<{ at: string }>("select clock_timestamp()::text as at");
    await as("ada", "select public.chat_edit_message($1, $2, $3)", [
      org,
      message,
      `${SECRET} twice`,
    ]);
    const direct = await start("finance", "superadmin");
    const sent = [await send("finance", direct), await send("superadmin", direct)];
    await as("finance", "select public.chat_edit_message($1, $2, 'Hi')", [org, sent[0]!.id]);
    await as("superadmin", "select public.chat_edit_message($1, $2, 'Hi')", [org, sent[1]!.id]);
    await as("superadmin", "select public.chat_remove_message($1, $2)", [org, sent[1]!.id]);
    const team = await group("finance", ["superadmin", "hr"]);
    const change = (who: string, fn: string, people: unknown) =>
      as(who, `select public.${fn}($1, $2, $3)`, [org, team, people]);
    await change("superadmin", "chat_add_members", [U.line]);
    await change("finance", "chat_remove_member", U.line);
    await change("superadmin", "chat_remove_member", U.superadmin);
    const { rows } = await db.query<{ action: string; actor_id: string; row: string }>(
      `select action, actor_id::text, to_jsonb(a)::text as row from public.audit_log a
       where organisation_id = $1 and action like 'chat.%' and at >= $2::timestamptz order by at, id`,
      [org, before[0]!.at],
    );
    expect(rows.map((r) => r.action)).toEqual([
      "chat.message_edited",
      "chat.direct_started",
      "chat.message_edited",
      "chat.message_edited",
      "chat.message_removed",
      "chat.group_created",
      "chat.people_added",
      "chat.person_removed",
      "chat.left",
    ]);
    // Each row names the person who acted, and nothing two rows could be joined on.
    const others = [chat, direct, team, message, ...sent.map((m) => m.id)];
    for (const r of rows) {
      expect(JSON.parse(r.row)).toMatchObject({ entity: "chat_conversations", entity_id: null });
      for (const id of others) expect(r.row, r.action).not.toContain(id);
      for (const id of Object.values(U)) {
        if (id !== r.actor_id) expect(r.row, r.action).not.toContain(id);
      }
    }
    const { rows: all } = await db.query<{ text: string }>(
      "select string_agg(to_jsonb(a)::text, ' ') as text from public.audit_log a where organisation_id = $1",
      [org],
    );
    expect(all[0]!.text).not.toContain(SECRET);
  });

  it("the words before an edit are kept, where nobody signed in and no server key reads them", async () => {
    const { rows } = await db.query(
      "select body, change, changed_by from private.chat_message_history where message_id = $1",
      [message],
    );
    expect(rows).toEqual([{ body: SECRET, change: "edited", changed_by: U.ada }]);
    for (const role of ["authenticated", "anon", "service_role"]) {
      await db.query("begin");
      await db.query(`set local role ${role}`);
      expect(await codeOf(db.query("select 1 from private.chat_message_history"))).toBe("42501");
      await db.query("rollback");
    }
  });

  it("the company export has no chat table", async () => {
    const { rows } = await db.query<{ t: string }>(
      "select to_jsonb(x)::text as t from private.data_export_tables() x",
    );
    expect(rows.length).toBeGreaterThan(50);
    expect(rows.filter((r) => r.t.includes("chat_"))).toEqual([]);
  });

  it("no chat function, table or trigger is open to anon or the secret key beyond reading", async () => {
    const { rows } = await db.query<{ fn: string }>(
      `select p.oid::regprocedure::text as fn from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and (p.proname like 'chat\\_%' or p.proname like '%my\\_chat%'
         or p.proname = 'set_company_chat')
         and (has_function_privilege('anon', p.oid, 'execute')
           or (n.nspname = 'public' and has_function_privilege('service_role', p.oid, 'execute')))`,
    );
    // Slice 14.4a: the bytes of a file, which are the server's to check. None reads or sends a message,
    // and each refuses a signed-in person by itself (chat-files.test.ts).
    expect(rows.map((r) => r.fn.split("(")[0]).sort()).toEqual([
      "chat_file_dropped",
      "chat_file_ready",
      "chat_files_swept",
      "chat_files_to_sweep",
    ]);
    // What a signed-in person may call in private: the wrappers' twins and the policy helpers.
    const { rows: open } = await db.query<{ name: string }>(
      `select p.proname as name from pg_proc p where p.pronamespace = 'private'::regnamespace
         and (p.proname like 'chat\\_%' or p.proname like '%my\\_chat%')
         and has_function_privilege('authenticated', p.oid, 'execute')
         and not exists (select 1 from pg_proc w where w.pronamespace = 'public'::regnamespace
           and w.proname = p.proname) order by 1`,
    );
    expect(open.map((r) => r.name)).toEqual([
      "my_chat_ids",
      "my_chat_ids_whole",
      "my_chat_org_ids",
      "my_chat_report_log_ids",
    ]);
  });

  it("nothing is used through Lira", async () => {
    for (const [sql, params] of [
      ["select public.chat_send($1, $2, gen_random_uuid(), 'x')", [org, chat]],
      ["select * from public.chat_messages_page($1, $2)", [org, chat]],
      ["select * from public.chat_list($1)", [org]],
      ["select * from public.chat_contacts($1)", [org]],
    ] as const) {
      expect(await codeOf(as("ada", sql, [...params], { channel: "lira" })), sql).toBe("MLCH0");
    }
    // Nor by reading the tables with a card's header on.
    const read = (extra: Extra) =>
      as("ada", "select 1 from public.chat_messages where conversation_id = $1", [chat], extra);
    expect(await read({})).not.toEqual([]);
    expect(await read({ headers: '{"x-metalira-lira-card":"1"}' })).toEqual([]);
  });

  it("the secret key can't read the words", async () => {
    const { error } = await adminClient().from("chat_messages").select("id").limit(1);
    expect(error?.code).toBe("42501");
  });
});

describe("access ends at once", () => {
  it("someone taken out of a group reads nothing, and reads only new messages once back", async () => {
    const chat = await group("line", ["ada", "chidi"]);
    await send("line", chat, "First");
    expect(await page("ada", chat)).toHaveLength(1);
    await as("line", "select public.chat_remove_member($1, $2, $3)", [org, chat, U.ada]);
    expect(await codeOf(page("ada", chat))).toBe("MLCH4");
    expect(await codeOf(send("ada", chat))).toBe("MLCH4");
    expect(
      await as("ada", "select 1 from public.chat_messages where conversation_id = $1", [chat]),
    ).toEqual([]);
    await send("line", chat, "Second");
    await as("line", "select public.chat_add_members($1, $2, $3)", [org, chat, [U.ada]]);
    expect(await page("ada", chat)).toEqual([]);
    await send("line", chat, "Third");
    expect((await page("ada", chat)).map((m) => m.body)).toEqual(["Third"]);
    const direct = await as<{ body: string }>(
      "ada",
      "select body from public.chat_messages where conversation_id = $1",
      [chat],
    );
    expect(direct.map((m) => m.body)).toEqual(["Third"]);
    const list = await as<{ conversation_id: string; unread: string; last_body: string }>(
      "ada",
      "select * from public.chat_list($1)",
      [org],
    );
    expect(list.find((c) => c.conversation_id === chat)).toMatchObject({
      unread: "1",
      last_body: "Third",
    });
  });

  it("anyone leaves a group; nobody leaves a direct chat; only managers in it change it", async () => {
    const chat = await group("line", ["ada", "chidi"]);
    const change = (who: string, fn: string, person: unknown) =>
      codeOf(as(who, `select public.${fn}($1, $2, $3)`, [org, chat, person]));
    expect(await change("ada", "chat_remove_member", U.chidi)).toBe("MLCHB");
    expect(await change("ada", "chat_add_members", [U.bola])).toBe("MLCHB");
    expect(await change("owner", "chat_remove_member", U.chidi)).toBe("MLCH4");
    expect(await change("owner", "chat_add_members", [U.owner])).toBe("MLCH4");
    expect(await change("ada", "chat_remove_member", U.ada)).toBe("none");
    expect(await change("ada", "chat_remove_member", U.ada)).toBe("MLCH4");
    const direct = await start("ada", "bola");
    expect(
      await codeOf(as("ada", "select public.chat_remove_member($1, $2, $3)", [org, direct, U.ada])),
    ).toBe("MLCHG");
    expect(await codeOf(group("ada", ["bola"]))).toBe("MLCHB");
  });

  it("the end of employment, a removed manager login and a revoked session", async () => {
    const chat = await group("owner", ["femi", "finance"]);
    await send("owner", chat, "Hello both");
    await aside(
      [
        "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
        [W.femi],
      ],
      ["delete from public.memberships where user_id = $1", [U.finance]],
    );
    for (const who of ["femi", "finance"]) {
      expect(await codeOf(page(who, chat)), who).toBe("MLCH1");
      expect(await as(who, "select 1 from public.chat_messages"), who).toEqual([]);
      expect(await contacts("owner")).not.toContain(who);
    }
    // They are out of the group, which goes on.
    const [row] = await as<{ c: { people: { name: string; active: boolean }[] } }>(
      "owner",
      "select public.chat_conversation($1, $2) as c",
      [org, chat],
    );
    expect(row!.c.people).toEqual([
      expect.objectContaining({ name: "owner Manager", active: true }),
    ]);

    await db.query("begin");
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: U.owner, role: "authenticated", session_id: randomUUID() }),
    ]);
    await db.query("set local role authenticated");
    const { rows } = await db.query("select 1 from public.chat_messages");
    expect(rows).toEqual([]);
    expect(await codeOf(db.query("select * from public.chat_list($1)", [org]))).toBe("42501");
    await db.query("rollback");
  });

  it("a paused, suspended or read-only company", async () => {
    const chat = await start("owner", "hr");
    await send("owner", chat, "Before");
    const under = async (setup: string, work: () => Promise<void>, undo: string) => {
      await aside([setup, [org]]);
      try {
        await work();
      } finally {
        await aside([undo, [org]]);
      }
    };
    await under(
      "update public.company_subscriptions set status = 'read_only' where organisation_id = $1",
      async () => {
        expect(await page("hr", chat)).toHaveLength(1);
        expect(await codeOf(send("hr", chat))).toBe("MLSU1");
        expect(await codeOf(start("hr", "line"))).toBe("MLSU1");
      },
      "update public.company_subscriptions set status = 'trialing' where organisation_id = $1",
    );
    await under(
      `insert into private.platform_feature_kills (subject_organisation_id, feature, killed, reason, set_by)
       values ($1, 'chat', true, 'Test', gen_random_uuid())`,
      async () => {
        expect(await codeOf(page("hr", chat))).toBe("MLFK1");
        expect(await codeOf(send("hr", chat))).toBe("MLFK1");
        expect(await as("hr", "select 1 from public.chat_messages")).toEqual([]);
        await setMode("owner", "off");
        expect(await codeOf(setMode("owner", "everyone"))).toBe("MLFK1");
      },
      `insert into private.platform_feature_kills (subject_organisation_id, feature, killed, reason, set_by)
       values ($1, 'chat', false, 'Test', gen_random_uuid())`,
    );
    await setMode("owner", "everyone");
    await under(
      `insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by)
       values ($1, 'suspend', 'Test', gen_random_uuid())`,
      async () => {
        expect(await codeOf(page("hr", chat))).toBe("MLSU1");
        expect(await as("hr", "select 1 from public.chat_messages")).toEqual([]);
      },
      `update private.platform_company_holds set lifted_at = now(), lifted_by = placed_by, lift_reason = 'Test'
       where subject_organisation_id = $1`,
    );
    expect(await page("hr", chat)).toHaveLength(1);
  });
});

describe("coming back is a new stay", () => {
  let chat: string;
  const bodies = async (who: string) => (await page(who, chat)).map((m) => m.body);
  const add = (who: string) =>
    as("grace", "select public.chat_add_members($1, $2, $3)", [org, chat, [U[who]]]);
  /** What was said while they were out stays unread, back in the company and back in the group. */
  const missed = async (who: string, said: string) => {
    expect(await codeOf(page(who, chat)), who).toBe("MLCH4");
    const table = () =>
      as<{ body: string }>(
        who,
        "select body from public.chat_messages where conversation_id = $1",
        [chat],
      );
    expect(await table()).toEqual([]);
    await add(who);
    expect(await bodies(who)).toEqual([]);
    await send("grace", chat, `After ${said}`);
    expect(await bodies(who)).toEqual([`After ${said}`]);
    expect((await table()).map((m) => m.body)).toEqual([`After ${said}`]);
  };

  beforeAll(async () => {
    for (const name of ["grace", "henry"]) await addManager(name, "ops_manager");
    for (const name of ["ifeoma", "jide", "kemi"]) await addWorker(name);
    chat = await group("grace", ["henry", "ifeoma", "jide", "kemi"], "Coming back");
  });

  it("a login removed and added again", async () => {
    const direct = await start("grace", "henry");
    await send("grace", direct, "Between us");
    const away = async (setup?: () => Promise<unknown>) => {
      await db.query("delete from public.memberships where user_id = $1", [U.henry]);
      await setup?.();
      await send("grace", chat, "While henry was out");
      await db.query(
        "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, 'ops_manager')",
        [org, U.henry],
      );
    };
    await away();
    await missed("henry", "henry");
    // Added by someone at the very moment they were removed: the stay ends when they come back.
    await away(() =>
      db.query(
        `insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq)
         values ($1, $2, $3, 1)`,
        [org, chat, U.henry],
      ),
    );
    await missed("henry", "the second time");
    // The chat between two is theirs as it was: nobody else could write in it.
    expect(await codeOf(send("henry", direct, "I'm back"))).toBe("none");
    const rows = await as("henry", "select * from public.chat_messages_page($1, $2)", [
      org,
      direct,
    ]);
    expect(rows).toHaveLength(2);
  });

  it("employment ended and started again, by hand and by a date that passed", async () => {
    const set = (who: string, sql: string) =>
      db.query(`update public.workers set ${sql} where id = $1`, [W[who]]);
    await set("ifeoma", "status = 'ended', end_date = current_date - 1");
    await send("grace", chat, "While ifeoma was out");
    await set("ifeoma", "status = 'active', end_date = null");
    await missed("ifeoma", "ifeoma");
    // An end date still ahead changes nothing.
    await set("ifeoma", "end_date = current_date + 30");
    await set("ifeoma", "end_date = null");
    expect(await bodies("ifeoma")).toHaveLength(1);

    // As if the date had passed by itself: nothing is written on that day.
    await db.query("begin");
    await db.query("alter table public.workers disable trigger workers_end_chat_stays");
    await set("jide", "end_date = current_date - 2");
    await db.query("alter table public.workers enable always trigger workers_end_chat_stays");
    await db.query("commit");
    expect(await codeOf(page("jide", chat))).toBe("MLCH1");
    await send("grace", chat, "While jide was out");
    await set("jide", "end_date = null");
    await missed("jide", "jide");
  });

  it("a start date still ahead isn't in chat yet", async () => {
    await db.query("update public.workers set start_date = current_date + 7 where id = $1", [
      W.jide,
    ]);
    expect(await contacts("grace")).not.toContain("jide");
    expect(await codeOf(page("jide", chat))).toBe("MLCH1");
    expect(await codeOf(add("jide"))).toBe("MLCH3");
    await db.query("update public.workers set start_date = '2025-01-06' where id = $1", [W.jide]);
    await missed("jide", "the early start");
  });

  it("another manager role keeps the stay", async () => {
    const before = await bodies("henry");
    await db.query("update public.memberships set role = 'line_manager' where user_id = $1", [
      U.henry,
    ]);
    expect(await bodies("henry")).toEqual(before);
  });

  it("everyone to managers only ends the workers' group stays, and says how many first", async () => {
    const preview = async (who = "owner") =>
      (
        await as<{ p: { people: number; stays: number } }>(
          who,
          "select public.chat_switch_preview($1) as p",
          [org],
        )
      )[0]!.p;
    const open = async (role: string) =>
      (
        await db.query<{ people: number; stays: number }>(
          `select count(distinct s.user_id)::int as people, count(*)::int as stays
           from public.chat_members s join public.chat_conversations c on c.id = s.conversation_id
           join public.memberships m on m.organisation_id = s.organisation_id and m.user_id = s.user_id
           where s.organisation_id = $1 and s.left_at is null and c.kind <> 'direct'
             and (m.role = 'worker') = ($2 = 'worker')`,
          [org, role],
        )
      ).rows[0]!;
    for (const who of ["superadmin", "hr", "kemi", "stranger"]) {
      expect(await codeOf(preview(who)), who).toBe("42501");
    }
    const [workers, managers] = [await open("worker"), await open("manager")];
    expect(workers.people).toBeGreaterThanOrEqual(3);
    expect(await preview()).toEqual(workers);
    const direct = await start("grace", "kemi");
    await send("grace", direct, "Between us");

    // Off and on again: nobody could write meanwhile.
    const whole = await bodies("kemi");
    await setMode("owner", "off");
    await setMode("owner", "everyone");
    expect(await bodies("kemi")).toEqual(whole);

    const [changed] = await as<{ r: { people_out: number } }>(
      "owner",
      "select public.set_company_chat($1, 'managers') as r",
      [org],
    );
    expect(changed!.r.people_out).toBe(workers.people);
    expect(await open("worker")).toEqual({ people: 0, stays: 0 });
    expect(await open("manager")).toEqual(managers);
    await send("grace", chat, "Managers only");
    // By way of off, too.
    await setMode("owner", "off");
    await setMode("owner", "everyone");
    await missed("kemi", "kemi");
    expect(await codeOf(send("kemi", direct, "Hello again"))).toBe("none");
  });
});

describe("a group always has a manager to run it", () => {
  const leave = (who: string, chat: string) =>
    codeOf(as(who, "select public.chat_remove_member($1, $2, $3)", [org, chat, U[who]]));
  const opened = async (who: string, chat: string) =>
    (
      await as<{ c: Record<string, unknown> }>(
        who,
        "select public.chat_conversation($1, $2) as c",
        [org, chat],
      )
    )[0]!.c;

  beforeAll(async () => {
    for (const name of ["lola", "musa"]) await addManager(name, "ops_manager");
    await addWorker("ngozi");
  });

  it("the last manager can't leave until another is added", async () => {
    const chat = await group("lola", ["ngozi"]);
    expect(await opened("lola", chat)).toMatchObject({ last_manager: true, can_send: true });
    expect(await leave("lola", chat)).toBe("MLCHH");
    await as("lola", "select public.chat_add_members($1, $2, $3)", [org, chat, [U.musa]]);
    expect(await opened("lola", chat)).toMatchObject({ last_manager: false });
    expect(await leave("lola", chat)).toBe("none");
    expect(await leave("musa", chat)).toBe("MLCHH");
    // Anyone else leaves when they like, and a manager with nobody left in it.
    expect(await leave("ngozi", chat)).toBe("none");
    expect(await leave("musa", chat)).toBe("none");
  });

  it("two managers leaving at once: one stays", async () => {
    const chat = await group("lola", ["musa", "ngozi"]);
    const second = await pgClient();
    try {
      const go = (who: string, conn: pg.Client) =>
        codeOf(
          as(who, "select public.chat_remove_member($1, $2, $3)", [org, chat, U[who]], {}, conn),
        );
      const codes = await Promise.all([go("lola", db), go("musa", second)]);
      expect(codes.sort()).toEqual(["MLCHH", "none"]);
    } finally {
      await second.end();
    }
  });

  it("when the last one loses access: another in it takes over; with none it is only read", async () => {
    const chat = await group("lola", ["musa", "ngozi"]);
    const sent = await send("ngozi", chat, "Before");
    await db.query("delete from public.memberships where user_id = $1", [U.lola]);
    expect(await opened("musa", chat)).toMatchObject({ can_manage: true, last_manager: true });
    expect(await codeOf(send("ngozi", chat))).toBe("none");
    await db.query("delete from public.memberships where user_id = $1", [U.musa]);
    expect(await opened("ngozi", chat)).toMatchObject({ can_send: false, closed: "no_manager" });
    expect(await codeOf(send("ngozi", chat))).toBe("MLCHI");
    expect(
      await codeOf(as("ngozi", "select public.chat_edit_message($1, $2, 'New')", [org, sent.id])),
    ).toBe("MLCHI");
    expect(await page("ngozi", chat)).toHaveLength(2);
    expect(await leave("ngozi", chat)).toBe("none");
  });
});

describe("messages", () => {
  it("a first read mark doesn't wait for a send, so the two can't block each other", async () => {
    const chat = await start("hr", "opsmanager");
    await send("hr", chat, "First");
    const second = await pgClient();
    try {
      // A send that has done its work and not finished.
      await second.query("begin");
      await second.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(second, { sub: U.hr!, role: "authenticated" }),
      ]);
      await second.query("select public.chat_send($1, $2, gen_random_uuid(), 'Second')", [
        org,
        chat,
      ]);
      await db.query("set lock_timeout = '3s'");
      const [mark] = await as<{ n: string }>(
        "opsmanager",
        "select public.chat_mark_read($1, $2, 1) as n",
        [org, chat],
      );
      expect(Number(mark!.n)).toBe(1);
      await second.query("commit");
      expect(await page("opsmanager", chat)).toHaveLength(2);
    } finally {
      await db.query("reset lock_timeout");
      await second.end();
    }
  });

  it("one message a key, however often and from however many connections it is sent", async () => {
    const chat = await start("chidi", "line");
    const key = randomUUID();
    const second = await pgClient();
    try {
      const [a, b] = await Promise.all([
        send("chidi", chat, "Once", key),
        send("chidi", chat, "Once", key, second),
      ]);
      expect(a.id).toBe(b.id);
      expect([a.repeated, b.repeated].sort()).toEqual([false, true]);
    } finally {
      await second.end();
    }
    expect((await send("chidi", chat, "Once", key)).repeated).toBe(true);
    expect(await page("line", chat)).toHaveLength(1);
    expect(await codeOf(send("chidi", await start("chidi", "ada"), "Once", key))).toBe("MLCHE");
  });

  it("numbers two people's messages one after the other", async () => {
    const chat = await start("line", "gozi").catch(() => start("line", "chidi"));
    const second = await pgClient();
    try {
      const other = (
        await db.query<{ user_id: string }>(
          "select user_id::text from public.chat_members where conversation_id = $1 and user_id <> $2",
          [chat, U.line],
        )
      ).rows[0]!.user_id;
      const sent = await Promise.all([
        send("line", chat, "One"),
        send(other, chat, "Two", randomUUID(), second),
      ]);
      expect(Math.abs(Number(sent[0].seq) - Number(sent[1].seq))).toBe(1);
    } finally {
      await second.end();
    }
  });

  it("the length, the read mark and the unread count", async () => {
    const chat = await group("hr", ["line", "opsmanager"]);
    expect(await codeOf(send("hr", chat, "   "))).toBe("MLCH5");
    expect(await codeOf(send("hr", chat, "a".repeat(4001)))).toBe("MLCH5");
    expect(await codeOf(send("hr", chat, "👍".repeat(4000)))).toBe("none");
    await send("hr", chat, "Second");
    const unread = async () =>
      Number(
        (
          await as<{ conversation_id: string; unread: string }>(
            "line",
            "select * from public.chat_list($1)",
            [org],
          )
        ).find((c) => c.conversation_id === chat)!.unread,
      );
    const mark = async (seq: number) =>
      Number(
        (
          await as<{ n: string }>("line", "select public.chat_mark_read($1, $2, $3) as n", [
            org,
            chat,
            seq,
          ])
        )[0]!.n,
      );
    expect(await unread()).toBe(2);
    expect(await mark(1)).toBe(1);
    expect(await unread()).toBe(1);
    expect(await mark(99)).toBe(2);
    expect(await mark(0)).toBe(2);
    expect(await unread()).toBe(0);
  });

  it("an edit is one's own within 15 minutes; a removal is one's own at any time", async () => {
    const chat = await start("hr", "line");
    const sent = await send("hr", chat, "Draft");
    const edit = (who: string, body = "Final") =>
      codeOf(as(who, "select public.chat_edit_message($1, $2, $3)", [org, sent.id, body]));
    expect(await edit("line")).toBe("MLCH4");
    expect(await edit("hr")).toBe("none");
    expect((await page("line", chat))[0]).toMatchObject({ body: "Final" });
    const old = await send("hr", chat, "Old");
    await aside(
      ["alter table public.chat_messages disable trigger chat_messages_guard_update", []],
      [
        "update public.chat_messages set created_at = now() - interval '16 minutes' where id = $1",
        [old.id],
      ],
      ["alter table public.chat_messages enable always trigger chat_messages_guard_update", []],
    );
    const late = (body: string) =>
      as("hr", "select public.chat_edit_message($1, $2, $3)", [org, old.id, body]);
    expect(await codeOf(late("Newer"))).toBe("MLCHA");
    const remove = () => as("hr", "select public.chat_remove_message($1, $2)", [org, old.id]);
    expect(await codeOf(remove())).toBe("none");
    expect(await codeOf(remove())).toBe("none");
    expect(await codeOf(late("Back"))).toBe("MLCHA");
    expect((await page("line", chat)).at(-1)).toMatchObject({ body: null });
    const { rows } = await db.query(
      "select body, change from private.chat_message_history where message_id = $1",
      [old.id],
    );
    expect(rows).toEqual([{ body: "Old", change: "removed" }]);
  });

  it("nothing is rewritten, by the table owner either", async () => {
    for (const sql of [
      "update public.chat_messages set body = 'x' where organisation_id = $1",
      "update public.chat_messages set sender_user_id = gen_random_uuid() where organisation_id = $1",
      "delete from public.chat_messages where organisation_id = $1",
      "update public.chat_members set from_seq = 1, left_at = now() where organisation_id = $1 and from_seq > 1",
      "delete from public.chat_members where organisation_id = $1",
      "update public.chat_conversations set title = 'x' where organisation_id = $1",
      "delete from public.chat_conversations where organisation_id = $1",
      "update public.chat_reads set read_seq = 0 where organisation_id = $1 and read_seq > 0",
      "update private.chat_message_history set body = 'x' where organisation_id = $1",
      "delete from private.chat_message_history where organisation_id = $1",
    ]) {
      expect(await codeOf(db.query(sql, [org])), sql).toMatch(/^MLCH[AD]$/);
    }
    for (const table of ["public.chat_messages", "private.chat_message_history"]) {
      expect(await codeOf(db.query(`truncate ${table} cascade`)), table).not.toBe("none");
    }
  });
});

describe("limits", () => {
  it("are the same numbers on the screen and in the database", async () => {
    const { rows } = await db.query("select private.chat_limits() as l");
    expect(rows[0].l).toEqual({
      message_chars: CHAT_LIMITS.messageChars,
      messages_a_minute: CHAT_LIMITS.messagesAMinute,
      messages_a_day: CHAT_LIMITS.messagesADay,
      new_chats_an_hour: CHAT_LIMITS.newChatsAnHour,
      people_added_an_hour: CHAT_LIMITS.peopleAddedAnHour,
      group_people: CHAT_LIMITS.groupPeople,
      group_name_chars: CHAT_LIMITS.groupNameChars,
      edit_minutes: CHAT_LIMITS.editMinutes,
      file_bytes: CHAT_LIMITS.fileBytes,
      small_photo_bytes: CHAT_LIMITS.smallPhotoBytes,
      voice_seconds: CHAT_LIMITS.voiceSeconds,
      files_a_day: CHAT_LIMITS.filesADay,
      file_bytes_a_day: CHAT_LIMITS.fileBytesADay,
      files_unfinished: CHAT_LIMITS.filesUnfinished,
      company_files_unfinished: CHAT_LIMITS.companyFilesUnfinished,
      trial_files_unfinished: CHAT_LIMITS.trialFilesUnfinished,
      all_files_unfinished: CHAT_LIMITS.allFilesUnfinished,
      company_files_a_day: CHAT_LIMITS.companyFilesADay,
      removed_file_days: CHAT_LIMITS.removedFileDays,
      mentions_a_message: CHAT_LIMITS.mentionsAMessage,
      worker_mentions_a_message: CHAT_LIMITS.workerMentionsAMessage,
      everyone_a_day: CHAT_LIMITS.everyoneADay,
      reactions_a_minute: CHAT_LIMITS.reactionsAMinute,
      reaction_signal_people: CHAT_LIMITS.reactionSignalPeople,
      reactions_a_day: CHAT_LIMITS.reactionsADay,
      signal_pause_seconds: CHAT_LIMITS.signalPauseSeconds,
      file_bytes_opened_a_day: CHAT_LIMITS.fileBytesOpenedADay,
      word_bytes_a_day: CHAT_LIMITS.wordBytesADay,
      company_word_bytes_a_day: CHAT_LIMITS.companyWordBytesADay,
      message_row_bytes: CHAT_LIMITS.messageRowBytes,
      chat_switches_a_day: CHAT_LIMITS.chatSwitchesADay,
    });
  });

  it("messages a minute, edits counted, and a day", async () => {
    // Someone who sent nothing in the tests before, which may be less than a minute ago.
    await addManager("quick", "ops_manager");
    const chat = await start("quick", "opsmanager");
    const fill = (n: number, ago: string) =>
      db.query(
        `with c as (select last_seq from public.chat_conversations where id = $2), m as (
           insert into public.chat_messages
             (organisation_id, conversation_id, seq, sender_user_id, client_key, body, created_at)
           select $1, $2, c.last_seq + g, $3, gen_random_uuid(), 'x', now() - $5::interval
           from c, generate_series(1, $4::int) g returning 1)
         update public.chat_conversations set last_seq = last_seq + (select count(*) from m) where id = $2`,
        [org, chat, U.quick, n, ago],
      );
    await fill(18, "5 seconds");
    const last = await send("quick", chat, "Nineteen");
    await as("quick", "select public.chat_edit_message($1, $2, 'Twenty')", [org, last.id]);
    expect(await codeOf(send("quick", chat))).toBe("MLCH6");
    expect(
      await codeOf(as("quick", "select public.chat_edit_message($1, $2, 'More')", [org, last.id])),
    ).toBe("MLCH6");
    // A resend of what was sent still gets its answer.
    const day = await start("opsmanager", "line");
    await db.query(
      `insert into public.chat_messages
         (organisation_id, conversation_id, seq, sender_user_id, client_key, body, created_at)
       select $1, $2, g, $3, gen_random_uuid(), 'x', now() - interval '2 hours' from generate_series(1, 1000) g`,
      [org, day, U.opsmanager],
    );
    await db.query("update public.chat_conversations set last_seq = 1000 where id = $1", [day]);
    expect(await codeOf(send("opsmanager", day))).toBe("MLCH7");
  });

  it("new chats an hour, and people in a group", async () => {
    await addManager("busy", "ops_manager");
    await db.query(
      `insert into public.chat_conversations (organisation_id, kind, title, created_by)
       select $1, 'group', 'G', $2 from generate_series(1, 20)`,
      [org, U.busy],
    );
    expect(await codeOf(start("busy", "ada"))).toBe("MLCH8");
    expect(await codeOf(group("busy", ["ada"]))).toBe("MLCH8");
    const many = Array.from({ length: 100 }, () => randomUUID());
    const make = (people: (string | undefined)[], title = "Team") =>
      codeOf(as("line", "select public.chat_create_group($1, $2, $3)", [org, title, people]));
    expect(await make(many)).toBe("MLCH9");
    expect(await make([])).toBe("MLCH9");
    expect(await make([U.stranger])).toBe("MLCH3");
    for (const title of ["", "x".repeat(81), "<b>Hi</b>", "Acct 0123456789"]) {
      expect(await make([U.ada], title), title).toBe("MLCHC");
    }
    expect(hasPersonalNumber("Acct 0123456789")).toBe(true);
  });
});

describe("signals", () => {
  beforeAll(async () => {
    await setMode("owner", "everyone");
  });

  it("realtime.messages has one policy, to receive on one's own channel; nobody can send", async () => {
    const { rows } = await db.query(
      `select policyname, cmd, roles::text, qual from pg_policies
       where schemaname = 'realtime' and tablename = 'messages' and permissive = 'PERMISSIVE'`,
    );
    expect(rows).toHaveLength(1);
    // The only other one can't open anything: it shuts limited branch managers out (4.3c).
    const { rows: narrowing } = await db.query(
      `select policyname, cmd, qual, with_check from pg_policies
       where schemaname = 'realtime' and tablename = 'messages' and permissive = 'RESTRICTIVE'`,
    );
    expect(narrowing).toHaveLength(1);
    expect(narrowing[0]).toMatchObject({ policyname: "branch_limit_closed", cmd: "ALL" });
    for (const rule of [narrowing[0].qual, narrowing[0].with_check]) {
      expect(rule).toContain("branch_limited_login");
      expect(rule).toContain("NOT");
    }
    expect(rows[0]).toMatchObject({
      policyname: "chat_receive_own_signals",
      cmd: "SELECT",
      roles: "{authenticated}",
    });
    const { rows: rls } = await db.query(
      "select relrowsecurity as on from pg_class where oid = 'realtime.messages'::regclass",
    );
    expect(rls[0].on).toBe(true);
    for (const topic of [`chat:${U.ada}`, `chat:${U.bola}`]) {
      for (const isPrivate of [true, false]) {
        expect(
          await codeOf(
            as(
              "ada",
              "insert into realtime.messages (topic, extension, event, payload, private) values ($1, 'broadcast', 'chat', '{}', $2)",
              [topic, isPrivate],
            ),
          ),
        ).toBe("42501");
      }
    }
  });

  it("goes to each person who can read the chat, with no words and no name", async () => {
    const chat = await start("bola", "supervisor");
    await everyoneHere(db);
    await db.query("delete from realtime.messages where topic like 'chat:%'");
    await send("bola", chat, SECRET);
    const { rows } = await db.query<{
      topic: string;
      payload: Record<string, unknown>;
      private: boolean;
      event: string;
    }>("select topic, payload, private, event from realtime.messages where topic like 'chat:%'");
    expect(rows.map((r) => r.topic).sort()).toEqual(
      [`chat:${U.bola}`, `chat:${U.supervisor}`].sort(),
    );
    for (const r of rows) {
      expect(r.private).toBe(true);
      expect(r.event).toBe("chat");
      expect(r.payload).toEqual({ conversation_id: chat, id: expect.any(String) });
    }
  });

  it("goes only to people with chat open: who read their list in the last 10 minutes", async () => {
    const chat = await start("bola", "supervisor");
    const list = (who: string) =>
      as(who, "select * from public.chat_list($1, null, null, 30)", [org]);
    const told = async () => {
      await db.query("delete from realtime.messages where topic like 'chat:%'");
      await send("bola", chat, "Are you there?");
      const { rows } = await db.query<{ topic: string }>(
        "select topic from realtime.messages where topic like 'chat:%'",
      );
      return rows.map((r) => Object.keys(U).find((k) => `chat:${U[k]}` === r.topic));
    };
    const seen = async (who: string) =>
      (
        await db.query<{ ago: number }>(
          "select extract(epoch from clock_timestamp() - seen_at)::int as ago from private.chat_people_here where user_id = $1",
          [U[who]],
        )
      ).rows[0]?.ago;
    const back = (minutes: number) =>
      db.query(
        "update private.chat_people_here set seen_at = seen_at - make_interval(mins => $1)",
        [minutes],
      );
    await db.query("delete from private.chat_people_here");
    expect(await told()).toEqual([]);
    // The message is there all the same, for whoever opens chat.
    expect((await list("supervisor")).length).toBeGreaterThan(0);
    expect(await told()).toEqual(["supervisor"]);
    // Written again only after 5 minutes, and gone after 10 without a read.
    await back(4);
    await list("supervisor");
    expect(await seen("supervisor")).toBeGreaterThan(200);
    await back(2);
    await list("supervisor");
    expect(await seen("supervisor")).toBeLessThan(60);
    await back(11);
    expect(await told()).toEqual([]);
    // Someone taken out is told all the same, so that their screen closes, and so is one who lost chat.
    const alwaysTold = async (sql: string, params: unknown[]) => {
      await db.query("delete from realtime.messages where topic like 'chat:%'");
      await db.query(sql, params);
      const { rows } = await db.query<{ topic: string }>(
        "select topic from realtime.messages where topic like 'chat:%'",
      );
      return rows.map((r) => r.topic);
    };
    await db.query("delete from private.chat_people_here");
    expect(
      await alwaysTold("select private.chat_signal($1, $2, array[$3::uuid])", [org, chat, U.hr]),
    ).toEqual([`chat:${U.hr}`]);
    expect(
      await alwaysTold("select private.chat_signal_people($1, array[$2::uuid])", [org, U.bola]),
    ).toEqual([`chat:${U.bola}`]);
    // Opening chat gives everything, last read or not.
    expect((await list("supervisor"))[0]).toMatchObject({ last_body: "Are you there?" });
    // Nobody reads who was here.
    expect(await codeOf(as("owner", "select * from private.chat_people_here"))).toBe("42501");
  });

  it("a person receives on their own channel only, and one taken out with it open fetches nothing", async () => {
    const people: TestUser[] = [];
    for (const label of ["one", "two"]) {
      const user = await createTestUser(`chat-${label}`, `Channel ${label}`);
      people.push(user);
      await db.query(
        "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, 'ops_manager')",
        [org, user.id],
      );
    }
    const [one, two] = people as [TestUser, TestUser];
    const join = async (client: TestUser["client"], topic: string, isPrivate: boolean) => {
      const { data } = await client.auth.getSession();
      if (data.session) await client.realtime.setAuth(data.session.access_token);
      const got: unknown[] = [];
      const channel = client.channel(topic, { config: { private: isPrivate } });
      channel.on("broadcast", { event: "chat" }, (m) => got.push(m.payload));
      const status = await new Promise<string>((resolve) => {
        const timer = setTimeout(() => resolve("NO_ANSWER"), 30_000);
        channel.subscribe((s) => {
          if (s === "CLOSED") return;
          clearTimeout(timer);
          resolve(s);
        });
      });
      // A refused channel would keep trying to join.
      if (status !== "SUBSCRIBED") await client.removeChannel(channel);
      return { channel, got, status };
    };
    const { data: chat, error } = await one.client.rpc("chat_create_group", {
      p_organisation_id: org,
      p_title: "Channel test",
      p_user_ids: [two.id],
    });
    expect(error).toBeNull();
    const outsider = anonClient();
    // A client keeps one channel a name, so the public one gets a client of its own.
    const publicClient = anonClient();
    const clients = [one.client, two.client, outsider, publicClient];
    try {
      const mine = await join(two.client, `chat:${two.id}`, true);
      expect(mine.status).toBe("SUBSCRIBED");
      // Someone else's channel is refused, signed in or not.
      expect((await join(one.client, `chat:${two.id}`, true)).status).toBe("CHANNEL_ERROR");
      expect((await join(outsider, `chat:${two.id}`, true)).status).toBe("CHANNEL_ERROR");
      // With "public access" on, anyone may open a public channel of the same name. Nothing sent
      // from the database reaches it, and nothing sent on it reaches the private one.
      const open = await join(publicClient, `chat:${two.id}`, false);
      expect(open.status).toBe("SUBSCRIBED");
      const write = (body: string) =>
        one.client.rpc("chat_send", {
          p_organisation_id: org,
          p_conversation_id: chat!,
          p_client_key: randomUUID(),
          p_body: body,
        });
      // As the app does: the channel joins, then the list is read.
      await two.client.rpc("chat_list", { p_organisation_id: org });
      expect((await write("First")).error).toBeNull();
      await expect.poll(() => mine.got.length, { timeout: 30_000 }).toBe(1);
      expect(JSON.stringify(mine.got)).not.toContain("First");
      await open.channel.send({ type: "broadcast", event: "chat", payload: { fake: true } });
      // Nor may the person themselves send on their own private channel.
      await mine.channel.send({ type: "broadcast", event: "chat", payload: { fake: true } });

      const removed = await one.client.rpc("chat_remove_member", {
        p_organisation_id: org,
        p_conversation_id: chat!,
        p_user_id: two.id,
      });
      expect(removed.data).toBe(true);
      // One last signal tells their screen to let go; the next message sends them none.
      await expect.poll(() => mine.got.length, { timeout: 30_000 }).toBe(2);
      expect((await write("Second")).error).toBeNull();
      await new Promise((r) => setTimeout(r, 1500));
      expect(mine.got).toHaveLength(2);
      expect(JSON.stringify(mine.got)).not.toContain("fake");
      expect(open.got).toEqual([]);
      const read = await two.client.rpc("chat_messages_page", {
        p_organisation_id: org,
        p_conversation_id: chat!,
      });
      expect(read.error?.code).toBe("MLCH4");
      const rows = await two.client.from("chat_messages").select("id").eq("conversation_id", chat!);
      expect(rows.data).toEqual([]);
    } finally {
      for (const client of clients) await client.removeAllChannels();
    }
  }, 180_000);
});

describe("deleting a company", () => {
  it("removes its chats with everything else", async () => {
    await db.query("begin");
    const { rows } = await db.query<{ t: string }>(
      "select to_jsonb(x)::text as t from private.company_tables() x where to_jsonb(x)::text like '%chat%'",
    );
    await db.query("rollback");
    for (const table of [
      "chat_conversations",
      "chat_members",
      "chat_messages",
      "chat_reads",
      "chat_message_history",
    ]) {
      expect(
        rows.some((r) => r.t.includes(table)),
        table,
      ).toBe(true);
    }
  });
});

describe("speed", () => {
  it("500 people, 2,000 chats, 200,000 messages: list, open and send each under 200 ms", async () => {
    // Rolled back at the end; the guards are aside while the rows go in.
    await db.query("begin");
    try {
      const big = randomUUID();
      await db.query(
        "insert into public.organisations (id, name, chat_mode) values ($1, 'Busy Ltd', 'everyone')",
        [big],
      );
      await db.query("set local session_replication_role = replica");
      await db.query(
        `create temp table p on commit drop as
           select gen_random_uuid() as id, gen_random_uuid() as worker, g from generate_series(1, 500) g`,
      );
      await db.query(
        `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, raw_app_meta_data, created_at, updated_at)
         select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'busy-' || id || '@example.test', now(), jsonb_build_object('password_set_at', now() + interval '1 second'), now(), now() from p`,
      );
      await db.query(
        `insert into public.workers (id, organisation_id, staff_id, first_name, last_name, employment_type, start_date, status)
         select worker, $1, 'BZ-' || g, 'Worker', 'No ' || g, 'permanent', '2025-01-06', 'active' from p where g > 50`,
        [big],
      );
      await db.query(
        `insert into public.memberships (organisation_id, user_id, role, packs, worker_id)
         select $1, id, k::public.membership_role, array[k]::public.membership_role[], case when g > 50 then worker end
         from (select *, case when g > 50 then 'worker' else 'ops_manager' end as k from p) p`,
        [big],
      );
      await db.query(
        `create temp table c on commit drop as select gen_random_uuid() as id, n from generate_series(1, 2000) n`,
      );
      await db.query(
        `insert into public.chat_conversations (id, organisation_id, kind, title, last_seq, active_at)
         select id, $1, 'group', 'Group ' || n, 100, now() - n * interval '1 minute' from c`,
        [big],
      );
      // Two people in every chat; the rest in 40 each; one chat of 100.
      await db.query(
        `insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq)
         select $1, c.id, p.id, 1 from c, p
         where p.g in (1, 60) or (p.g + c.n) % 50 = 0 or (c.n = 1000 and p.g between 100 and 189)`,
        [big],
      );
      await db.query(
        `insert into public.chat_messages (organisation_id, conversation_id, seq, sender_user_id, client_key, body, created_at)
         select $1, c.id, m, (select id from p where g = 2), gen_random_uuid(), 'Message ' || m, now() - interval '2 days'
         from c, generate_series(1, 100) m`,
        [big],
      );
      for (const t of [
        "chat_conversations",
        "chat_members",
        "chat_messages",
        "memberships",
        "workers",
      ]) {
        await db.query(`analyze public.${t}`);
      }
      await db.query("set local session_replication_role = origin");
      const chat = (await db.query("select id::text from c where n = 1000")).rows[0].id as string;

      const timed = async (sql: string, params: unknown[]) => {
        // The best of three: other work on the machine isn't the query's.
        let best = Infinity;
        for (let i = 0; i < 3; i += 1) {
          const { rows } = await db.query(`explain (analyze, format json) ${sql}`, params);
          best = Math.min(best, rows[0]["QUERY PLAN"][0]["Execution Time"] as number);
        }
        return best;
      };
      const times: Record<string, number> = {};
      for (const [who, g] of [
        ["manager", 1],
        ["worker", 60],
      ] as const) {
        const { rows } = await db.query("select id::text from p where g = $1", [g]);
        const claims = await liveClaims(db, { sub: rows[0].id, role: "authenticated" });
        await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
        await db.query("set local role authenticated");
        times[`${who} list`] = await timed("select * from public.chat_list($1)", [big]);
        times[`${who} open`] = await timed("select public.chat_conversation($1, $2)", [big, chat]);
        times[`${who} page`] = await timed("select * from public.chat_messages_page($1, $2)", [
          big,
          chat,
        ]);
        times[`${who} send`] = await timed(
          "select public.chat_send($1, $2, gen_random_uuid(), 'Hello')",
          [big, chat],
        );
        times[`${who} people`] = await timed("select * from public.chat_contacts($1)", [big]);
        times[`${who} table`] = await timed(
          "select * from public.chat_messages where conversation_id = $1 order by seq desc limit 50",
          [chat],
        );
        // Someone in 2,000 chats reading the table with no filter: not a look-up per message.
        const all = await timed("select count(*) from public.chat_messages", []);
        console.info(`team chat, ${who}, every message in the table (ms)`, all);
        expect(all, `${who} every message`).toBeLessThan(1500);
        await db.query("reset role");
      }
      console.info("team chat timings (ms)", JSON.stringify(times));
      for (const [what, ms] of Object.entries(times)) expect(ms, what).toBeLessThan(200);
    } finally {
      await db.query("rollback");
    }
  }, 180_000);
});

it("the secret key reads no chat through a function, and the tables' rows only as the isolation test needs", async () => {
  const { error } = await adminClient().rpc("chat_list", { p_organisation_id: org });
  expect(error).not.toBeNull();
});
