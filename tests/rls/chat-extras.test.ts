/**
 * Slice 14.4b: quoted replies, names and reactions in team chat (docs/PHASE_14.md "What 14.4b built").
 * - Nobody signed in and no API key reads or writes the tables.
 * - A reply holds a number in its own chat, never words: an edit or a removal of the original shows,
 *   and someone who joined later learns nothing of it.
 * - A name counts for people in the chat only; everyone is a manager's, 5 times a day.
 * - A reaction is one a person, limited, and tells the others once, not each time it is changed.
 * - A name or a reply gets through a mute in a group, never through anything else.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { CHAT_LIMITS } from "@/lib/chat";
import { readExtras } from "@/lib/chat-extras";
import type { ChatReactionKind } from "@/lib/chat-types";

import { everyoneHere } from "./helpers/chat-here";
import { pgClient } from "./helpers/supabase";

let db: pg.Client;
let org: string;
let otherOrg: string;
const U: Record<string, string> = {};
const S: Record<string, string> = {};
const KEY = "k".repeat(16);

async function addUser(name: string) {
  U[name] = randomUUID();
  S[name] = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'extras-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'),
       jsonb_build_object('full_name', $2::text), now(), now())`,
    [U[name], `${name} Manager`],
  );
  await db.query(
    "insert into auth.sessions (id, user_id, created_at, updated_at) values ($1, $2, now(), now())",
    [S[name], U[name]],
  );
}

async function addManager(name: string, role: string, orgId = org) {
  await addUser(name);
  await db.query(
    "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, $3::public.membership_role)",
    [orgId, U[name], role],
  );
}

async function addWorker(name: string, last = "Worker") {
  await addUser(name);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
     values ($1, $2, $3, $4, 'permanent', '2025-01-06') returning id::text`,
    [org, `EX-${randomUUID().slice(0, 8)}`, name, last],
  );
  await db.query(
    "insert into public.memberships (organisation_id, user_id, role, worker_id) values ($1, $2, 'worker', $3)",
    [org, U[name], rows[0]!.id],
  );
}

async function as<T extends pg.QueryResultRow>(
  name: string,
  sql: string,
  params: unknown[] = [],
  { channel, role = "authenticated" }: { channel?: string; role?: string } = {},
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
    if (channel) await db.query("select set_config('metalira.audit_channel', $1, true)", [channel]);
    await db.query(`set local role ${role}`);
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

interface Beside {
  replyTo?: number;
  names?: string[];
  everyone?: boolean;
  urgent?: boolean;
  key?: string;
  channel?: string;
}
type Sent = { id: string; seq: number; repeated: boolean; extras: unknown };
const send = async (
  from: string,
  chat: string,
  body = "Hello",
  { replyTo, names = [], everyone = false, urgent, key = randomUUID(), channel }: Beside = {},
) =>
  (
    await as<{ sent: Sent }>(
      from,
      `select public.${urgent ? "chat_send_urgent" : "chat_send"}($1, $2, $3, $4,
         p_reply_to => $5, p_mentions => $6, p_everyone => $7) as sent`,
      [org, chat, key, body, replyTo ?? null, names.map((n) => U[n]), everyone],
      { channel },
    )
  )[0]!.sent;
const extras = async (reader: string, chat: string, id: string) => {
  const rows = await as<{ id: string; extras: unknown }>(
    reader,
    "select id, extras from public.chat_messages_page($1, $2)",
    [org, chat],
  );
  return readExtras(rows.find((r) => r.id === id)?.extras);
};
const react = async (
  name: string,
  id: string,
  kind: ChatReactionKind | string | null,
  channel?: string,
) =>
  (
    await as<{ changed: boolean }>(
      name,
      "select public.chat_react($1, $2, $3) as changed",
      [org, id, kind],
      {
        channel,
      },
    )
  )[0]!.changed;
const edit = (name: string, id: string, body: string, names: string[] = [], everyone = false) =>
  as(name, "select public.chat_edit_message($1, $2, $3, $4, $5)", [
    org,
    id,
    body,
    names.map((n) => U[n]),
    everyone,
  ]);
const remove = (name: string, id: string) =>
  as(name, "select public.chat_remove_message($1, $2)", [org, id]);
const takeOut = (by: string, chat: string, who: string) =>
  as(by, "select public.chat_remove_member($1, $2, $3)", [org, chat, U[who]]);
const add = (by: string, chat: string, who: string) =>
  as(by, "select public.chat_add_members($1, $2, $3)", [org, chat, [U[who]]]);

/** How many live signals each person was sent since. */
async function signals(work: () => Promise<unknown>) {
  const count = async () =>
    new Map(
      (
        await db.query<{ topic: string; n: number }>(
          "select topic, count(*)::int as n from realtime.messages where topic = any ($1) group by 1",
          [Object.values(U).map((id) => `chat:${id}`)],
        )
      ).rows.map((r) => [r.topic, r.n]),
    );
  await everyoneHere(db);
  const before = await count();
  await work();
  const after = await count();
  return Object.keys(U)
    .filter((n) => (after.get(`chat:${U[n]}`) ?? 0) > (before.get(`chat:${U[n]}`) ?? 0))
    .sort();
}

beforeAll(async () => {
  db = await pgClient();
  org = randomUUID();
  otherOrg = randomUUID();
  await db.query(
    `insert into public.organisations (id, name, chat_mode, default_work_days, alert_work_from, alert_work_to)
     values ($1, 'Extras Ltd', 'everyone', '{1,2,3,4,5,6,7}', '00:00', '23:59'),
       ($2, 'Other Ltd', 'everyone', '{1,2,3,4,5,6,7}', '00:00', '23:59')`,
    [org, otherOrg],
  );
  await addManager("owner", "owner");
  await addManager("hr", "hr");
  await addManager("ops", "ops_manager");
  await addManager("stranger", "owner", otherOrg);
  for (const name of ["ada", "bola", "chidi", "dayo", "efe"]) await addWorker(name);
});
beforeEach(async () => {
  // Each test sends much; the pace has its own tests (team-chat.test.ts).
  await db.query("delete from private.chat_reaction_pace where organisation_id = $1", [org]);
  await db.query("begin");
  for (const [table, column] of [
    ["public.chat_messages", "created_at"],
    ["private.chat_message_history", "changed_at"],
  ] as const) {
    await db.query(`alter table ${table} disable trigger user`);
    await db.query(
      `update ${table} set ${column} = ${column} - interval '2 minutes' where organisation_id = $1`,
      [org],
    );
    await db.query(`alter table ${table} enable trigger user`);
    // Back as the migrations left them.
    await db.query(
      `do $$ declare t record; begin
         for t in select tgname from pg_trigger where tgrelid = '${table}'::regclass and not tgisinternal
           and tgname ~ '_guard_(update|delete)$|_no_truncate$' loop
           execute format('alter table ${table} enable always trigger %I', t.tgname);
         end loop; end $$`,
    );
  }
  await db.query("commit");
});
afterAll(async () => {
  await db.query("delete from private.phone_alert_devices where organisation_id = $1", [org]);
  await db.end();
});

const TABLES = ["chat_mentions", "chat_reactions", "chat_reaction_pace"];

describe("the tables", () => {
  it("are read and written by the functions only, and go with the company", async () => {
    const { rows } = await db.query(
      `select r, t, p from unnest(array['anon','authenticated','service_role']) r,
         unnest($1::text[]) t, unnest(array['select','insert','update','delete']) p
       where has_table_privilege(r, 'private.' || t, p)`,
      [TABLES],
    );
    expect(rows).toEqual([]);
    const listed = await db.query(
      `select 1 from private.company_tables() t
       join pg_class c on c.oid = ('private.' || t.table_name)::regclass and c.relrowsecurity
       where t.schema_name = 'private' and t.table_name = any ($1)`,
      [TABLES],
    );
    expect(listed.rowCount).toBe(TABLES.length);
  });

  it("no key that isn't a person's calls them, and never Lira", async () => {
    const chat = await group("owner", ["ada"]);
    const { id } = await send("owner", chat);
    for (const role of ["anon", "service_role"]) {
      expect(
        await codeOf(as("ada", "select public.chat_react($1, $2, 'ok')", [org, id], { role })),
      ).toBe("42501");
    }
    expect(await codeOf(react("ada", id, "ok", "lira"))).toBe("MLCH0");
    expect(await codeOf(send("ada", chat, "x", { replyTo: 1, channel: "lira" }))).toBe("MLCH0");
  });
});

describe("a reply", () => {
  it("shows the original as it is now: edited, then removed", async () => {
    const chat = await group("owner", ["ada", "bola"]);
    const first = await send("ada", chat, "The gate is open");
    const reply = await send("bola", chat, "Closing it", { replyTo: first.seq });
    expect(readExtras(reply.extras).reply).toMatchObject({
      state: "shown",
      body: "The gate is open",
    });
    expect((await extras("ada", chat, reply.id)).reply).toEqual({
      state: "shown",
      seq: first.seq,
      mine: true,
      name: "ada Worker",
      body: "The gate is open",
      file: null,
    });
    await edit("ada", first.id, "The back gate is open");
    expect((await extras("owner", chat, reply.id)).reply).toMatchObject({
      body: "The back gate is open",
    });
    await remove("ada", first.id);
    expect((await extras("owner", chat, reply.id)).reply).toEqual({
      state: "removed",
      seq: first.seq,
    });
    // Only the number is kept with it.
    const { rows } = await db.query("select * from public.chat_messages where id = $1", [reply.id]);
    expect(JSON.stringify(rows[0])).not.toContain("gate");
    // Removed itself, it says nothing of what it answered.
    await remove("bola", reply.id);
    expect(await extras("owner", chat, reply.id)).toEqual({});
  });

  it("someone who joined after the original learns only that there was one, and can't answer it", async () => {
    const chat = await group("owner", ["ada"]);
    const first = await send("ada", chat, "Before you came");
    await add("owner", chat, "chidi");
    const reply = await send("ada", chat, "As I said", { replyTo: first.seq });
    expect((await extras("chidi", chat, reply.id)).reply).toEqual({ state: "earlier" });
    expect((await extras("owner", chat, reply.id)).reply).toMatchObject({ state: "shown" });
    expect(await codeOf(send("chidi", chat, "What?", { replyTo: first.seq }))).toBe("MLCHP");
    await takeOut("owner", chat, "chidi");
    await add("owner", chat, "chidi");
    expect(await codeOf(send("chidi", chat, "What?", { replyTo: reply.seq }))).toBe("MLCHP");
  });

  it("points nowhere else: a number past the newest, none, or below 1 is refused", async () => {
    const chat = await direct("owner", "ada");
    const { seq } = await send("owner", chat);
    for (const replyTo of [seq + 1, 0, -3, 9_000_000]) {
      expect(await codeOf(send("ada", chat, "x", { replyTo })), String(replyTo)).toBe("MLCHP");
    }
    const { rows } = await db.query(
      "select count(*)::int as n from public.chat_messages where conversation_id = $1",
      [chat],
    );
    expect(rows[0].n).toBe(1);
  });

  it("sent twice it is one message, with the same quote; and it stays as it was sent", async () => {
    const chat = await group("owner", ["ada"]);
    const first = await send("ada", chat, "One");
    const key = randomUUID();
    const sent = await send("owner", chat, "Two", { replyTo: first.seq, key });
    const again = await send("owner", chat, "Two", { key });
    expect(again).toMatchObject({ id: sent.id, repeated: true });
    expect(readExtras(again.extras).reply).toMatchObject({ body: "One" });
    expect(
      await codeOf(
        db.query("update public.chat_messages set reply_to_seq = null where id = $1", [sent.id]),
      ),
    ).toBe("MLCHD");
  });

  it("an original that is no longer kept is only an earlier message", async () => {
    const chat = await group("owner", ["ada"]);
    const first = await send("ada", chat, "Old words");
    const reply = await send("owner", chat, "Yes", { replyTo: first.seq });
    await react("owner", first.id, "ok");
    await db.query("begin");
    try {
      await db.query("alter table public.chat_messages disable trigger user");
      await db.query("delete from public.chat_messages where id = $1", [first.id]);
      const { rows } = await db.query(
        `select (select private.chat_message_extras(m, s, true) from public.chat_messages m where m.id = $1) as extras,
           (select count(*)::int from private.chat_reactions r where r.message_id = $2) as reactions
         from public.chat_members s where s.conversation_id = $3 and s.user_id = $4`,
        [reply.id, first.id, chat, U.ada],
      );
      expect(readExtras(rows[0].extras).reply).toEqual({ state: "earlier" });
      expect(rows[0].reactions).toBe(0);
    } finally {
      await db.query("rollback");
    }
  });
});

describe("names", () => {
  it("count for people in the chat, chosen, while the name is in the words", async () => {
    const chat = await group("owner", ["ada", "bola"]);
    const named = async (body: string, names: string[]) =>
      (readExtras((await send("owner", chat, body, { names })).extras).mentions ?? []).map(
        (m) => m.name,
      );
    expect(await named("@ada Worker please", ["ada", "bola"])).toEqual(["ada Worker"]);
    // Typed and not chosen, not in the chat, oneself, or in another company.
    expect(await named("@ada Worker please", [])).toEqual([]);
    expect(await named("@chidi Worker please", ["chidi"])).toEqual([]);
    expect(await named("@owner Manager", ["owner"])).toEqual([]);
    expect(await named("@stranger Manager", ["stranger"])).toEqual([]);
  });

  it("someone who left the chat, or the company, is plain words again", async () => {
    const chat = await group("owner", ["ada", "bola"]);
    const { id } = await send("owner", chat, "@ada Worker and @bola Worker", {
      names: ["ada", "bola"],
    });
    expect((await extras("bola", chat, id)).mentions).toHaveLength(2);
    await takeOut("owner", chat, "ada");
    expect((await extras("bola", chat, id)).mentions?.map((m) => m.name)).toEqual(["bola Worker"]);
  });

  it("an edit takes a name out and puts one in", async () => {
    const chat = await group("owner", ["ada", "bola"]);
    const { id } = await send("owner", chat, "@ada Worker go", { names: ["ada"] });
    await edit("owner", id, "@bola Worker go", ["bola"]);
    expect((await extras("ada", chat, id)).mentions?.map((m) => m.name)).toEqual(["bola Worker"]);
  });

  it("a worker names at most 5 people in a message, a manager 20, edits counted", async () => {
    const five = ["ada", "bola", "chidi", "dayo", "hr", "ops"];
    const chat = await group("owner", five);
    const nameOf = (n: string) => `@${n} ${n === "hr" || n === "ops" ? "Manager" : "Worker"}`;
    const body = (names: string[]) => names.map(nameOf).join(" ");
    const count = async (from: string, names: string[]) => {
      const { id } = await send(from, chat, body(names), { names });
      const shown = async () => (await extras("owner", chat, id)).mentions?.length ?? 0;
      return { id, shown };
    };
    expect(
      await (
        await count(
          "hr",
          five.filter((n) => n !== "hr"),
        )
      ).shown(),
    ).toBe(5);
    await add("owner", chat, "efe");
    const more = [...five.filter((n) => n !== "ada"), "efe"];
    const first = await send("ada", chat, body(more.slice(0, 5)), { names: more.slice(0, 5) });
    await edit("ada", first.id, body(more), more);
    expect((await extras("owner", chat, first.id)).mentions).toHaveLength(5);
    // One taken out makes room for another.
    await edit("ada", first.id, body(more.slice(1)), more.slice(1));
    expect((await extras("owner", chat, first.id)).mentions).toHaveLength(5);
    expect(await (await count("owner", [...five, "efe"])).shown()).toBe(7);
  });

  it("everyone: managers only, 5 a day in all their chats together, and never in a chat of two", async () => {
    const all = { everyone: true };
    const chats = [await group("hr", ["ada"]), await group("hr", ["bola"])];
    expect(await codeOf(send("ada", chats[0]!, "@everyone look", all))).toBe("MLCHQ");
    const pair = await direct("hr", "ada");
    expect(readExtras((await send("hr", pair, "@everyone", all)).extras)).toEqual({});
    // Asked for, but not in the words.
    expect(readExtras((await send("hr", chats[0]!, "Hello all", all)).extras)).toEqual({});
    for (let i = 0; i < CHAT_LIMITS.everyoneADay; i += 1) {
      const { extras: got } = await send("hr", chats[i % 2]!, "@everyone look", all);
      expect(readExtras(got).everyone).toBe(true);
    }
    expect(await codeOf(send("hr", chats[1]!, "@everyone look", all))).toBe("MLCHR");
    const { id } = await send("hr", chats[1]!, "Look");
    expect(await codeOf(edit("hr", id, "@everyone look", [], true))).toBe("MLCHR");
    expect(await codeOf(send("ops", await group("ops", ["ada"]), "@everyone", all))).toBe("none");
  });
});

describe("reactions", () => {
  it("one a person, changed and taken back, with who it was", async () => {
    const chat = await group("owner", ["ada", "bola"]);
    const { id } = await send("owner", chat);
    expect(await react("ada", id, "ok")).toBe(true);
    expect(await react("ada", id, "ok")).toBe(false);
    await react("bola", id, "ok");
    await react("owner", id, "done");
    expect((await extras("ada", chat, id)).reactions).toEqual([
      { kind: "ok", count: 2, mine: true, names: ["bola Worker"] },
      { kind: "done", count: 1, mine: false, names: ["owner Manager"] },
    ]);
    await react("ada", id, "sorry");
    await react("bola", id, null);
    expect((await extras("owner", chat, id)).reactions?.map((r) => [r.kind, r.count])).toEqual([
      ["done", 1],
      ["sorry", 1],
    ]);
  });

  it("only on a message one can read, that is there, with one of the five", async () => {
    const chat = await group("owner", ["ada"]);
    const early = await send("owner", chat, "Early");
    await add("owner", chat, "chidi");
    const { id } = await send("owner", chat);
    expect(await codeOf(react("chidi", early.id, "ok"))).toBe("MLCH4");
    expect(await codeOf(react("dayo", id, "ok"))).toBe("MLCH4");
    expect(await codeOf(react("ada", randomUUID(), "ok"))).toBe("MLCH4");
    expect(await codeOf(react("stranger", id, "ok"))).not.toBe("none");
    expect(await codeOf(react("ada", id, "👍"))).toBe("22023");
    await react("ada", id, "ok");
    await remove("owner", id);
    expect(await codeOf(react("ada", id, "done"))).toBe("MLCHT");
    expect(await extras("ada", chat, id)).toEqual({});
    await takeOut("owner", chat, "ada");
    expect(await codeOf(react("ada", early.id, "ok"))).toBe("MLCH4");
  });

  it("30 changes a minute, on and off counted", async () => {
    const chat = await group("owner", ["ada"]);
    const { id } = await send("owner", chat);
    for (let i = 0; i < CHAT_LIMITS.reactionsAMinute; i += 1) {
      await react("ada", id, i % 2 ? null : "ok");
    }
    expect(await codeOf(react("ada", id, "ok"))).toBe("MLCHS");
    expect(await codeOf(react("owner", id, "ok"))).toBe("none");
    await db.query(
      "update private.chat_reaction_pace set begun_at = now() - interval '61 seconds' where user_id = $1",
      [U.ada],
    );
    expect(await codeOf(react("ada", id, "ok"))).toBe("none");
  });

  it("the others are told once, however often it goes on and off", async () => {
    const chat = await group("owner", ["ada", "bola"]);
    const { id } = await send("owner", chat);
    expect(await signals(() => react("ada", id, "ok"))).toEqual(["bola", "owner"]);
    expect(await signals(() => react("ada", id, null))).toEqual([]);
    expect(await signals(() => react("ada", id, "ok"))).toEqual([]);
    await db.query(
      "update private.chat_signal_pauses set told_at = now() - interval '11 seconds' where conversation_id = (select conversation_id from public.chat_messages where id = $1)",
      [id],
    );
    expect(await signals(() => react("ada", id, "done"))).toEqual(["bola", "owner"]);
  });

  it("isn't a message: no unread number, no place in the list, no row in the activity log", async () => {
    const chat = await group("owner", ["ada"]);
    const { id } = await send("owner", chat);
    const state = async () =>
      (
        await db.query(
          `select c.last_seq, c.active_at, (select count(*)::int from public.audit_log a where a.organisation_id = c.organisation_id) as log
           from public.chat_conversations c where c.id = $1`,
          [chat],
        )
      ).rows[0];
    const before = await state();
    await react("ada", id, "ok");
    expect(await state()).toEqual(before);
  });
});

describe("a group over 25 where only managers and supervisors write", () => {
  let chat: string;
  const crowd = Array.from({ length: 26 }, (_, i) => `crowd${i}`);
  beforeAll(async () => {
    for (const name of crowd) await addWorker(name);
    const department = randomUUID();
    await db.query(
      `insert into public.departments (id, organisation_id, name, head_worker_id)
       select $1, $2, 'Yard', m.worker_id from public.memberships m where m.organisation_id = $2 and m.user_id = $3`,
      [department, org, U.dayo],
    );
    await db.query(
      `update public.workers w set department_id = $1 from public.memberships m
       where m.worker_id = w.id and m.organisation_id = $2 and m.user_id = any ($3)`,
      [department, org, [...crowd, "dayo"].map((n) => U[n])],
    );
    await db.query(
      `update public.organisations set chat_groups = '{"department": "leaders"}' where id = $1`,
      [org],
    );
    await db.query("select private.chat_sync_groups($1)", [org]);
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.chat_conversations where organisation_id = $1 and source_id = $2",
      [org, department],
    );
    chat = rows[0]!.id;
  });

  it("the others can't write but react, and only the writer is told at once", async () => {
    const { id } = await send("dayo", chat, "Meet at the gate at 5");
    expect(await codeOf(send("crowd1", chat, "OK"))).toBe("MLCHJ");
    expect(await signals(() => react("crowd1", id, "ok"))).toEqual(["dayo"]);
    expect(await signals(() => react("crowd2", id, "ok"))).toEqual(["dayo"]);
    expect((await extras("crowd3", chat, id)).reactions).toEqual([
      { kind: "ok", count: 2, mine: false, names: ["crowd1 Worker", "crowd2 Worker"] },
    ]);
    // A message still tells everyone in it.
    expect(await signals(() => send("dayo", chat, "Now"))).toHaveLength(crowd.length + 1);
  });
});

describe("a group too big to list its people", () => {
  it("only managers see who reacted", async () => {
    const chat = randomUUID();
    const site = randomUUID();
    await db.query("begin");
    try {
      await db.query(
        "insert into public.sites (id, organisation_id, name, kind) values ($1, $2, 'Yard', 'office')",
        [site, org],
      );
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.chat_conversations (id, organisation_id, kind, source_id, last_seq) values ($1, $2, 'site', $3, 0)`,
        [chat, org, site],
      );
      await db.query(
        `insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq)
         select $1, $2, u, 1 from unnest($3::uuid[] || array(select gen_random_uuid() from generate_series(1, 100))) u`,
        [org, chat, [U.owner, U.ada, U.bola]],
      );
      const { rows } = await db.query(
        "select private.chat_names_shown($1, $2, $3) as ada, private.chat_names_shown($1, $2, $4) as owner",
        [org, chat, U.ada, U.owner],
      );
      expect(rows[0]).toEqual({ ada: false, owner: true });
    } finally {
      await db.query("rollback");
    }
  });
});

describe("phone alerts", () => {
  type Row = { user_id: string; about: string | null };
  const turnOn = (name: string) =>
    as(name, "select public.phone_alert_save($1, 'm', $2, $3, $4, $5)", [
      org,
      `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
      Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString("base64url"),
      randomBytes(16).toString("base64url"),
      KEY,
    ]);
  const told = async (id: string) =>
    Object.fromEntries(
      (
        await as<Row>(
          "",
          "select user_id, about from public.phone_alert_claim_chat($1, $2)",
          [id, KEY],
          {
            role: "service_role",
          },
        )
      ).map((r) => [Object.keys(U).find((n) => U[n] === r.user_id)!, r.about]),
    );
  const mute = (name: string, chat: string) =>
    as(name, "select public.chat_set_muted($1, $2, true)", [org, chat]);

  beforeAll(async () => {
    for (const name of ["ada", "bola", "chidi"]) await turnOn(name);
  });

  it("a name or a reply comes through a mute, with why; an ordinary message doesn't", async () => {
    const chat = await group("owner", ["ada", "bola", "chidi"]);
    const first = await send("ada", chat, "From Ada");
    for (const name of ["ada", "bola", "chidi"]) await mute(name, chat);
    expect(await told((await send("owner", chat, "Ordinary")).id)).toEqual({});
    const { id } = await send("owner", chat, "@bola Worker see this", {
      replyTo: first.seq,
      names: ["bola"],
    });
    expect(await told(id)).toEqual({ ada: "reply", bola: "mention" });
    // Once until it is read, however often someone is named.
    const again = await send("owner", chat, "@bola Worker", { names: ["bola"] });
    expect(await told(again.id)).toEqual({});
  });

  it("everyone named: each person once, muted or not", async () => {
    const chat = await group("owner", ["ada", "bola", "chidi"]);
    await mute("ada", chat);
    const { id } = await send("owner", chat, "@everyone meet at 5", { everyone: true });
    expect(await told(id)).toEqual({ ada: "everyone", bola: "everyone", chidi: "everyone" });
    expect(await told(id)).toEqual({});
  });

  it("a name taken out of the words before the alerts go names nobody", async () => {
    const chat = await group("owner", ["ada", "bola"]);
    for (const name of ["ada", "bola"]) await mute(name, chat);
    const one = await send("owner", chat, "@ada Worker go", { names: ["ada"] });
    await edit("owner", one.id, "@bola Worker go", ["bola"]);
    expect(await told(one.id)).toEqual({ bola: "mention" });
    const all = await send("ops", await group("ops", ["ada"]), "@everyone go", { everyone: true });
    await mute(
      "ada",
      (
        await db.query("select conversation_id as c from public.chat_messages where id = $1", [
          all.id,
        ])
      ).rows[0].c,
    );
    await edit("ops", all.id, "Never mind");
    expect(await told(all.id)).toEqual({});
  });

  it("in a chat of two, a mute stays a mute", async () => {
    const chat = await direct("owner", "ada");
    const first = await send("ada", chat, "Mine");
    await mute("ada", chat);
    expect(await told((await send("owner", chat, "Yes", { replyTo: first.seq })).id)).toEqual({});
  });

  it("nobody outside their hours, and a reaction never", async () => {
    const chat = await group("owner", ["ada", "bola"]);
    const mine = await send("ada", chat, "Mine");
    // Their only working day is 3 days away.
    await db.query(
      "update public.organisations set default_work_days = array[(extract(isodow from now())::int + 2) % 7 + 1] where id = $1",
      [org],
    );
    try {
      const { id } = await send("owner", chat, "@ada Worker", {
        names: ["ada"],
        replyTo: mine.seq,
      });
      expect(await told(id)).toEqual({});
    } finally {
      await db.query(
        "update public.organisations set default_work_days = '{1,2,3,4,5,6,7}' where id = $1",
        [org],
      );
    }
    const before = await db.query(
      "select count(*)::int as n from private.chat_alerts where organisation_id = $1",
      [org],
    );
    await react("owner", mine.id, "ok");
    const after = await db.query(
      "select count(*)::int as n from private.chat_alerts where organisation_id = $1",
      [org],
    );
    expect(after.rows).toEqual(before.rows);
  });
});
