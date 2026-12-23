/**
 * Slice 14.7, the whole-phase security review's fixes (docs/PHASE_14.md "14.7 review fixes"):
 * - One login can't fill the database with live signals, nor can everyone together.
 * - A block holds in small groups, and the refusal says nothing of it.
 * - The brief's switch and files opened have limits.
 * - What a report keeps ends sooner for the files around it, and has its own room.
 * - Trials share one room; what leavers leave goes.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { CHAT_LIMITS } from "@/lib/chat";

import { everyoneHere } from "./helpers/chat-here";
import { liveClaims, pgClient } from "./helpers/supabase";

let db: pg.Client;
let org: string;
let other: string;
const U: Record<string, string> = {};
const MB = 1024 * 1024;

async function person(name: string, role: string, company = org) {
  if (!U[name]) {
    U[name] = randomUUID();
    await db.query(
      `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
         raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
       values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'limits-' || $1::text || '@example.test', now(),
         jsonb_build_object('password_set_at', now() + interval '1 second'),
         jsonb_build_object('full_name', $2::text), now(), now())`,
      [U[name], `${name} Manager`],
    );
  }
  await db.query(
    "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, $3::public.membership_role)",
    [company, U[name], role],
  );
}

async function as<T extends pg.QueryResultRow>(
  name: string,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  await db.query("begin");
  try {
    const claims = await liveClaims(db, { sub: U[name]!, role: "authenticated" });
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
const one = async <T>(who: string, fn: string, ...args: unknown[]): Promise<T> =>
  (
    await as<{ r: T }>(
      who,
      `select public.${fn}(${["$1", ...args.map((_, i) => `$${i + 2}`)].join(", ")}) as r`,
      [org, ...args],
    )
  )[0]!.r;
async function refusal(work: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await work;
    return { code: "none", message: "" };
  } catch (error) {
    const { code, message } = error as { code?: string; message: string };
    return { code: code ?? "no code", message };
  }
}
const codeOf = async (work: Promise<unknown>) => (await refusal(work)).code;

const send = (who: string, chat: string, body = "Hello") =>
  one<{ id: string; seq: number }>(who, "chat_send", chat, randomUUID(), body);
const direct = (from: string, to: string) => one<string>(from, "chat_start_direct", U[to]);
const group = (from: string, people: string[]) =>
  one<string>(
    from,
    "chat_create_group",
    "Night team",
    people.map((p) => U[p]),
  );

/** As the database's owner, with a table's own guards aside. */
async function aside(table: string, sql: string, params: unknown[] = []) {
  await db.query("begin");
  try {
    const { rows } = await db.query<{ tgname: string }>(
      "select tgname from pg_trigger where tgrelid = $1::regclass and not tgisinternal and tgenabled = 'A'",
      [table],
    );
    await db.query(`alter table ${table} disable trigger user`);
    await db.query(sql, params);
    await db.query(`alter table ${table} enable trigger user`);
    for (const { tgname } of rows)
      await db.query(`alter table ${table} enable always trigger ${tgname}`);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** Live signals written to anyone here while `work` runs. */
async function signals(work: () => Promise<unknown>): Promise<number> {
  const count = async () =>
    (
      await db.query<{ n: number }>(
        "select count(*)::int as n from realtime.messages where topic = any ($1)",
        [Object.values(U).map((id) => `chat:${id}`)],
      )
    ).rows[0]!.n;
  await everyoneHere(db);
  const before = await count();
  await work();
  return (await count()) - before;
}
const setting = (key: string, value: number | null) =>
  value === null
    ? db.query("delete from private.settings where key = $1", [key])
    : db.query(
        "insert into private.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value",
        [key, String(value)],
      );
const unpause = () =>
  db.query("update private.chat_signal_pauses set told_at = now() - interval '11 seconds'");

beforeAll(async () => {
  db = await pgClient();
  org = randomUUID();
  other = randomUUID();
  await db.query(
    "insert into public.organisations (id, name, chat_mode, brief_mode) values ($1, 'Limits Ltd', 'everyone', 'everyone'), ($2, 'Second Trial Ltd', 'everyone', 'everyone')",
    [org, other],
  );
  // Past its trial; the other company is in one.
  await trial(org, "active");
  await person("owner", "owner");
  await person("hr", "hr");
  for (const name of ["ada", "bola", "chidi"]) await person(name, "ops_manager");
  await person("far", "owner", other);
});
beforeEach(async () => {
  // The pace of messages has its own tests (team-chat.test.ts).
  await aside(
    "public.chat_messages",
    "update public.chat_messages set created_at = created_at - interval '2 minutes' where organisation_id = $1",
    [org],
  );
  await db.query("delete from private.chat_signal_days where user_id = any ($1)", [
    Object.values(U),
  ]);
  await db.query("delete from private.chat_file_opens where user_id = any ($1)", [
    Object.values(U),
  ]);
  await db.query("delete from private.chat_word_days where user_id = any ($1)", [Object.values(U)]);
});
afterAll(async () => {
  // Other tests count every company's files and signals.
  await aside(
    "private.chat_files",
    "update private.chat_files set file_deleted_at = now(), holding_cleared_at = coalesce(holding_cleared_at, now()) where organisation_id = any ($1)",
    [[org, other]],
  );
  await db.query("delete from private.chat_signal_days where organisation_id = any ($1)", [
    [org, other],
  ]);
  for (const key of ["person", "company", "everyone"]) await setting(`chat_signals_${key}`, null);
  for (const key of ["held", "trials"]) await setting(`chat_files_${key}_mb`, null);
  await db.end();
});

describe("live signals", () => {
  it("nobody signed in, and no key, reads or changes the counts", async () => {
    const { rows } = await db.query(
      `select r, t, p from unnest(array['anon','authenticated','service_role']) r,
         unnest(array['chat_signal_days','chat_signal_pauses','chat_file_opens','chat_word_days']) t,
         unnest(array['select','insert','update','delete']) p
       where has_table_privilege(r, 'private.' || t, p)`,
    );
    expect(rows).toEqual([]);
    const callable = await db.query(
      `select p.proname, r from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
         unnest(array['anon','authenticated']) r
       where n.nspname = 'private' and p.proname in ('chat_may_tell', 'chat_count_words', 'chat_may_tell_change', 'chat_signal_change',
         'set_chat_signal_limits', 'chat_files_held', 'chat_trials_bytes', 'set_chat_file_limits', 'chat_assert_no_block')
         and has_function_privilege(r, p.oid, 'execute')`,
    );
    expect(callable.rows).toEqual([]);
  });

  it("a login's day has an end, in every chat together; the messages still go", async () => {
    const chats = [await group("ada", ["bola", "chidi"]), await group("ada", ["owner", "hr"])];
    await db.query("delete from private.chat_signal_days where user_id = $1", [U.ada]);
    await setting("chat_signals_person", 7);
    try {
      // 3 people each, the sender's own other screens too.
      expect(await signals(() => send("ada", chats[0]!))).toBe(3);
      expect(await signals(() => send("ada", chats[1]!))).toBe(3);
      expect(await signals(() => send("ada", chats[0]!))).toBe(0);
      expect(await signals(() => send("bola", chats[0]!))).toBe(3);
      const page = await as("chidi", "select id from public.chat_messages_page($1, $2)", [
        org,
        chats[0],
      ]);
      expect(page).toHaveLength(3);
      // The next day begins at nothing.
      await db.query("update private.chat_signal_days set day = day - 1 where user_id = $1", [
        U.ada,
      ]);
      expect(await signals(() => send("ada", chats[0]!))).toBe(3);
    } finally {
      await setting("chat_signals_person", null);
    }
  });

  it("everyone together has one too", async () => {
    const chat = await group("ada", ["bola"]);
    const { rows } = await db.query<{ n: number }>(
      "select coalesce(sum(sent), 0)::int as n from private.chat_signal_days where day = (now() at time zone 'UTC')::date",
    );
    await setting("chat_signals_everyone", rows[0]!.n + 3);
    try {
      expect(await signals(() => send("bola", chat))).toBe(2);
      expect(await signals(() => send("ada", chat))).toBe(0);
    } finally {
      await setting("chat_signals_everyone", null);
    }
    expect(await signals(() => send("ada", chat))).toBe(2);
  });

  it("so has a company, which leaves the others theirs; the app's own job counts to it", async () => {
    const chat = await group("ada", ["bola"]);
    await db.query("delete from private.chat_signal_days where organisation_id = $1", [org]);
    const may = async (company: string, rows: number) =>
      (await db.query("select private.chat_may_tell($1, $2) as ok", [company, rows])).rows[0].ok;
    await setting("chat_signals_company", 10);
    try {
      expect(await may(org, 7)).toBe(true);
      expect(await signals(() => send("ada", chat))).toBe(2);
      expect(await signals(() => send("bola", chat))).toBe(0);
      expect(await may(org, 2)).toBe(false);
      expect(await may(other, 10)).toBe(true);
      const { rows } = await db.query<{ h: Record<string, number> }>(
        "select private.chat_files_health() as h",
      );
      expect(rows[0]!.h).toMatchObject({ signals_company_most: 10 });
      expect(rows[0]!.h.signals_company_today).toBeGreaterThanOrEqual(9);
      expect(rows[0]!.h.signals_today).toBeGreaterThanOrEqual(19);
    } finally {
      await setting("chat_signals_company", null);
      await db.query("delete from private.chat_signal_days where organisation_id = any ($1)", [
        [org, other],
      ]);
    }
  });

  it("one line raises them all", async () => {
    await db.query("select private.set_chat_signal_limits(11, 22, 33)");
    try {
      const { rows } = await db.query(
        "select private.chat_signal_most('person') as p, private.chat_signal_most('company') as c, private.chat_signal_most('everyone') as e",
      );
      expect(rows[0]).toEqual({ p: 11, c: 22, e: 33 });
      expect(await codeOf(db.query("select private.set_chat_signal_limits(40, 1, 33)"))).toBe(
        "22023",
      );
    } finally {
      for (const key of ["person", "company", "everyone"])
        await setting(`chat_signals_${key}`, null);
    }
  });

  it("reactions, edits and removals tell a chat once in 10 seconds, whichever messages", async () => {
    const chat = await group("ada", ["bola", "chidi"]);
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push((await send("ada", chat)).id);
    const react = (id: string, kind: string | null) => one("bola", "chat_react", id, kind);
    expect(await signals(() => react(ids[0]!, "ok"))).toBe(2);
    expect(await signals(() => react(ids[1]!, "ok"))).toBe(0);
    expect(await signals(() => react(ids[0]!, null))).toBe(0);
    // Another person, and another chat, have their own.
    expect(await signals(() => one("ada", "chat_edit_message", ids[0], "Changed"))).toBe(3);
    expect(await signals(() => one("ada", "chat_edit_message", ids[1], "Changed"))).toBe(0);
    // A removal waits for no edit, only for another removal.
    expect(await signals(() => one("ada", "chat_remove_message", ids[2]))).toBe(3);
    const second = await group("bola", ["ada"]);
    const { id } = await send("ada", second);
    expect(await signals(() => react(id, "ok"))).toBe(1);
    expect(await signals(() => one("ada", "chat_remove_message", ids[3]))).toBe(0);
    await unpause();
    expect(await signals(() => one("ada", "chat_edit_message", ids[0], "Changed again"))).toBe(3);
    // Nothing is lost: the next reading has all of it.
    const rows = await as<{ body: string | null }>(
      "chidi",
      "select body from public.chat_messages_page($1, $2)",
      [org, chat],
    );
    expect(rows.map((r) => r.body)).toEqual(["Changed again", "Changed", null, null]);
  });

  it("300 reaction changes a day", async () => {
    const chat = await group("ada", ["bola"]);
    const { id } = await send("ada", chat);
    await one("bola", "chat_react", id, "ok");
    await db.query(
      "update private.chat_reaction_pace set day_changes = $2, changes = 1 where user_id = $1",
      [U.bola, CHAT_LIMITS.reactionsADay],
    );
    expect(await codeOf(one("bola", "chat_react", id, null))).toBe("MLCHV");
    await db.query("update private.chat_reaction_pace set day = day - 1 where user_id = $1", [
      U.bola,
    ]);
    expect(await codeOf(one("bola", "chat_react", id, null))).toBe("none");
  });
});

describe("someone whose access ended", () => {
  it("is told whatever the day's count, and it counts", async () => {
    await person("goes", "ops_manager");
    const chat = await group("ada", ["goes", "bola"]);
    const sentTo = async (name: string, work: () => Promise<unknown>) => {
      const count = async () =>
        (
          await db.query<{ n: number }>(
            "select count(*)::int as n from realtime.messages where topic = $1",
            [`chat:${U[name]}`],
          )
        ).rows[0]!.n;
      const before = await count();
      await work();
      return (await count()) - before;
    };
    await setting("chat_signals_everyone", 0);
    try {
      expect(await sentTo("goes", () => send("ada", chat))).toBe(0);
      expect(await sentTo("goes", () => one("ada", "chat_remove_member", chat, U.goes))).toBe(1);
      const { rows } = await db.query<{ n: number }>(
        "select sum(sent)::int as n from private.chat_signal_days where user_id = $1",
        [U.ada],
      );
      expect(rows[0]!.n).toBeGreaterThan(0);
      expect(
        await sentTo("goes", () =>
          db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
            org,
            U.goes,
          ]),
        ),
      ).toBe(1);
    } finally {
      await setting("chat_signals_everyone", null);
    }
  });

  it("so chat is switched at most 20 times a day", async () => {
    const mode = (to: string) => one("far2", "set_company_chat", to);
    const third = randomUUID();
    await db.query(
      "insert into public.organisations (id, name, chat_mode) values ($1, 'Switch Ltd', 'everyone')",
      [third],
    );
    await person("far2", "owner", third);
    const was = org;
    org = third;
    try {
      for (let i = 0; i < CHAT_LIMITS.chatSwitchesADay; i += 1)
        await mode(i % 2 ? "everyone" : "managers");
      expect(await codeOf(mode("managers"))).toBe("MLCHX");
      expect(await codeOf(mode("everyone"))).toBe("none");
    } finally {
      org = was;
    }
  });

  it("the note of when someone last changed something in a chat goes after a day", async () => {
    const chat = await group("ada", ["bola"]);
    await one("bola", "chat_react", (await send("ada", chat)).id, "ok");
    const notes = async () =>
      (
        await db.query("select 1 from private.chat_signal_pauses where conversation_id = $1", [
          chat,
        ])
      ).rowCount;
    await db.query("select private.chat_tidy_step('leavers', 1000)");
    expect(await notes()).toBe(1);
    await db.query(
      "update private.chat_signal_pauses set told_at = now() - interval '25 hours' where conversation_id = $1",
      [chat],
    );
    await db.query("select private.chat_tidy_step('leavers', 1000)");
    expect(await notes()).toBe(0);
  });
});

describe("what messages store", () => {
  const urgent = (who: string, chat: string, key: string) =>
    one<{ repeated: boolean }>(who, "chat_send_urgent", chat, key, "Come now");
  const stored = async (name: string) =>
    Number(
      (
        await db.query("select sum(bytes) as n from private.chat_word_days where user_id = $1", [
          U[name],
        ])
      ).rows[0].n ?? 0,
    );
  const fill = (name: string, bytes: number) =>
    db.query("update private.chat_word_days set bytes = $2 where user_id = $1", [U[name], bytes]);

  it("1 MB a login and 10 MB a company a day, each version of a message counted, urgent too", async () => {
    const chat = await group("ada", ["bola"]);
    const row = CHAT_LIMITS.messageRowBytes;
    // Bytes, not letters.
    const { id } = await send("ada", chat, "é".repeat(100));
    expect(await stored("ada")).toBe(200 + row);
    await one("ada", "chat_edit_message", id, "e".repeat(50));
    expect(await stored("ada")).toBe(250 + 2 * row);
    await fill("ada", CHAT_LIMITS.wordBytesADay - row - 8);
    expect(await codeOf(send("ada", chat, "e".repeat(9)))).toBe("MLCHW");
    expect(await codeOf(one("ada", "chat_edit_message", id, "e".repeat(9)))).toBe("MLCHW");
    expect(await codeOf(urgent("ada", chat, randomUUID()))).toBe("none");
    expect(await codeOf(urgent("ada", chat, randomUUID()))).toBe("MLCHW");
    // Others go on, until the company's own day ends.
    expect(await codeOf(send("bola", chat))).toBe("none");
    await fill("ada", CHAT_LIMITS.companyWordBytesADay);
    expect(await codeOf(send("bola", chat))).toBe("MLCHW");
    await db.query("update private.chat_word_days set day = day - 1 where user_id = $1", [U.ada]);
    expect(await codeOf(send("bola", chat))).toBe("none");
    expect(await codeOf(send("ada", chat))).toBe("none");
  });

  it("urgent is counted before anything is stored, and one sent already is only told of again", async () => {
    const chat = await group("hr", ["bola"]);
    const keys = [randomUUID(), randomUUID(), randomUUID()];
    for (const key of keys) await urgent("hr", chat, key);
    const before = await stored("hr");
    // Refused by the count of urgent ones, before the chat is even looked at.
    expect(await codeOf(urgent("hr", randomUUID(), randomUUID()))).toBe("MLAL4");
    expect(await stored("hr")).toBe(before);
    expect(await urgent("hr", chat, keys[0]!)).toMatchObject({ repeated: true });
  });

  it("the size of the database is shown beside its limit", async () => {
    const { rows } = await db.query<{ h: Record<string, number> }>(
      "select private.chat_files_health() as h",
    );
    expect(rows[0]!.h.database_bytes).toBeGreaterThan(1_000_000);
    expect(rows[0]!.h.database_most_bytes).toBe(500 * MB);
  });
});

describe("a block", () => {
  it("holds in a new group and in one being added to, both ways, with the usual words", async () => {
    const pair = await direct("ada", "bola");
    const shared = await group("owner", ["ada", "bola"]);
    const run = await group("bola", ["chidi"]);
    await one("ada", "chat_set_blocked", pair, true);
    try {
      const usual = await refusal(group("bola", ["far"]));
      expect(usual.code).toBe("MLCH3");
      for (const work of [
        () => group("bola", ["ada"]),
        () => group("ada", ["bola"]),
        () => group("bola", ["chidi", "ada"]),
        () => one("bola", "chat_add_members", run, [U.ada]),
      ]) {
        expect(await refusal(work())).toEqual(usual);
      }
      // Someone else may still have both in a group, and the one they share goes on.
      expect(await codeOf(group("owner", ["ada", "bola"]))).toBe("none");
      expect(await codeOf(send("bola", shared))).toBe("none");
    } finally {
      await one("ada", "chat_set_blocked", pair, false);
    }
    expect(await codeOf(group("bola", ["ada"]))).toBe("none");
  });
});

describe("the morning brief's switch", () => {
  it("20 changes an hour; a press that changes nothing isn't one, and leaves no row in the log", async () => {
    const press = (on: boolean) => one("chidi", "set_my_morning_brief", on);
    const log = async () =>
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from public.audit_log where organisation_id = $1 and actor_id = $2 and action like 'morning_brief.%'",
          [org, U.chidi],
        )
      ).rows[0]!.n;
    for (let i = 0; i < 25; i += 1) await press(true);
    expect(await log()).toBe(0);
    for (let i = 0; i < 20; i += 1) await press(i % 2 === 1);
    expect(await log()).toBe(20);
    expect(await codeOf(press(false))).toBe("MLMB2");
    expect(await codeOf(press(true))).toBe("none");
    expect(await log()).toBe(20);
    await db.query(
      "update private.morning_brief_people set changes_since = now() - interval '61 minutes' where user_id = $1",
      [U.chidi],
    );
    expect(await codeOf(press(false))).toBe("none");
  });
});

/** A sent file of this size, in a new message of `who`. */
async function sentFile(who: string, chat: string, bytes: number, { company = org } = {}) {
  const file = randomUUID();
  await aside(
    "private.chat_files",
    `insert into private.chat_files (id, organisation_id, conversation_id, uploader_user_id, kind, file_ext, declared_bytes,
       size_bytes, small_bytes, small_key, ready_at, sent_at, width, height, holding_cleared_at)
     values ($1, $2, $3, $4, 'photo', 'jpg', $5, $5, 1000, gen_random_uuid(), now(), now(), 1, 1, now())`,
    [file, company, chat, U[who], bytes],
  );
  const { rows } = await db.query<{ id: string }>(
    `with c as (update public.chat_conversations set last_seq = last_seq + 1 where id = $1 returning last_seq)
     insert into public.chat_messages (organisation_id, conversation_id, seq, sender_user_id, client_key, file_id)
     select $2, $1, c.last_seq, $3, $4, $4 from c returning id`,
    [chat, company, U[who], file],
  );
  return { file, message: rows[0]!.id };
}

describe("files opened", () => {
  it("300 MB a login a day, by the size of what is opened", async () => {
    const chat = await group("ada", ["bola"]);
    const { file } = await sentFile("ada", chat, 10 * MB);
    const open = (small = false) =>
      as("bola", "select * from public.chat_files_open($1, $2, $3)", [org, [file], small]);
    const opened = async () =>
      Number(
        (await db.query("select bytes from private.chat_file_opens where user_id = $1", [U.bola]))
          .rows[0]?.bytes ?? 0,
      );
    expect(await open()).toHaveLength(1);
    expect(await opened()).toBe(10 * MB);
    await open(true);
    expect(await opened()).toBe(10 * MB + 1000);
    // One that isn't theirs to open counts nothing.
    expect(
      await as("chidi", "select * from public.chat_files_open($1, $2)", [org, [file]]),
    ).toEqual([]);
    await db.query("update private.chat_file_opens set bytes = $2 where user_id = $1", [
      U.bola,
      CHAT_LIMITS.fileBytesOpenedADay - 10 * MB + 1,
    ]);
    expect(await codeOf(open())).toBe("MLFIB");
    expect(await codeOf(open(true))).toBe("none");
    expect(await codeOf(send("bola", chat))).toBe("none");
    await db.query("update private.chat_file_opens set day = day - 1 where user_id = $1", [U.bola]);
    expect(await codeOf(open())).toBe("none");
  });
});

const trial = (company: string, status: string) =>
  aside(
    "public.company_subscriptions",
    "update public.company_subscriptions set status = $2, plan_code = 'complete' where organisation_id = $1",
    [company, status],
  );

describe("files a report keeps", () => {
  const removeAll = (files: string[]) =>
    aside(
      "private.chat_files",
      "update private.chat_files set removed_at = now() - interval '8 days', file_name = null where id = any ($1)",
      [files],
    );
  const held = async (files: string[]) => {
    const { rows } = await db.query<{ id: string }>(
      "select f::text as id from unnest($1::uuid[]) f where private.chat_file_held(f)",
      [files],
    );
    return rows.length;
  };
  const when = (id: string, created: string, closed: string | null) =>
    aside(
      "private.chat_reports",
      `update private.chat_reports set created_at = now() - $2::interval, closed_at = now() - $3::interval,
         closed_by = case when $3::interval is not null then $4::uuid end where id = $1`,
      [id, created, closed, U.owner],
    );
  const kept = async () =>
    Number((await db.query("select private.chat_file_bytes($1) as b", [org])).rows[0].b);

  it("the reported message's as long as the report; those around it 30 days closed or 90 days open", async () => {
    const chat = await group("ada", ["bola"]);
    const around = await sentFile("ada", chat, 2 * MB);
    const reported = await sentFile("ada", chat, 1 * MB);
    const plain = await sentFile("ada", await group("ada", ["chidi"]), 1 * MB);
    const before = await kept();
    const id = await one<string>("bola", "chat_report", reported.message, "bullying", null, true);
    // Nobody removed them yet: nothing needs keeping, and they count as they did.
    expect(await held([around.file, reported.file])).toBe(0);
    expect(await kept()).toBe(before);

    await removeAll([around.file, reported.file, plain.file]);
    expect(await held([around.file])).toBe(1);
    expect(await held([reported.file])).toBe(1);
    expect(await held([plain.file])).toBe(0);
    // Kept for the report, they take none of the company's room.
    expect(before - (await kept())).toBe(3 * MB + 2000);
    for (const [created, closed, stays] of [
      ["89 days", null, 1],
      ["91 days", null, 0],
      ["200 days", "29 days", 1],
      ["200 days", "31 days", 0],
      ["500 days", "360 days", 0],
    ] as const) {
      await when(id, created, closed);
      expect(await held([around.file]), `${created}, closed ${closed}`).toBe(stays);
      expect(await held([reported.file]), `${created}, closed ${closed}`).toBe(1);
    }
  });

  it("past a company's room for them the files around go, the oldest reports' first, never the reported", async () => {
    const chat = await group("ada", ["bola"]);
    const make = async () => {
      const around = await sentFile("ada", chat, 4 * MB);
      const reported = await sentFile("ada", chat, 4 * MB);
      const id = await one<string>("bola", "chat_report", reported.message, "threat", null, false);
      // Only the file just before it, as if it had been added.
      await aside(
        "private.chat_report_copies",
        `insert into private.chat_report_copies (organisation_id, report_id, seq, message_id, sender_user_id, sent_at, file_id, reported)
         select $1, $2, m.seq, m.id, m.sender_user_id, m.created_at, m.file_id, false from public.chat_messages m where m.id = $3
         on conflict (report_id, seq) do update set file_id = excluded.file_id, sender_user_id = excluded.sender_user_id`,
        [org, id, around.message],
      );
      await removeAll([around.file, reported.file]);
      return { id, around: around.file, reported: reported.file };
    };
    const old = await make();
    const fresh = await make();
    await when(old.id, "10 days", null);
    const { rows } = await db.query<{ mb: number }>(
      "select ceil(sum(bytes) / 1048576.0)::int as mb from private.chat_files_held($1)",
      [org],
    );
    await setting("chat_files_held_mb", rows[0]!.mb - 1);
    try {
      expect(await held([fresh.around])).toBe(1);
      expect(await held([old.around])).toBe(0);
      await setting("chat_files_held_mb", 0);
      expect(await held([fresh.around, old.around])).toBe(0);
      expect(await held([fresh.reported, old.reported])).toBe(2);
      // Reported files past the room count to the company again, so reporting can't make room.
      await setting("chat_files_held_mb", 100);
      const roomy = await kept();
      await setting("chat_files_held_mb", 3);
      const total = Number(
        (await db.query("select sum(bytes) as n from private.chat_files_held($1)", [org])).rows[0]
          .n,
      );
      expect(total).toBeGreaterThan(3 * MB);
      expect((await kept()) - roomy).toBeGreaterThanOrEqual(total - 3 * MB);
      // In a trial nothing is taken off, for the company or for all trials.
      await trial(org, "active");
      const paying = await kept();
      await trial(org, "trialing");
      expect((await kept()) - paying).toBe(3 * MB);
      await trial(org, "active");
    } finally {
      await setting("chat_files_held_mb", null);
    }
  });
});

describe("companies in their trial", () => {
  it("keep 100 MB of chat files together", async () => {
    await trial(org, "trialing");
    await trial(other, "trialing");
    const chat = await group("ada", ["bola"]);
    const begin = () => one("ada", "chat_file_start", chat, randomUUID(), "photo", "jpg", 1 * MB);
    const { rows } = await db.query<{ mb: number }>(
      "select ceil(private.chat_trials_bytes() / 1048576.0)::int as mb",
    );
    try {
      await setting("chat_files_trials_mb", rows[0]!.mb + 3);
      // Room enough for this company itself, whose reports count too in a trial.
      await setting("chat_files_trial_mb", 100);
      const far = randomUUID();
      await db.query(
        "insert into public.chat_conversations (id, organisation_id, kind, title, created_by) values ($1, $2, 'group', 'Far', $3)",
        [far, other, U.far],
      );
      await sentFile("far", far, 3 * MB, { company: other });
      expect(await codeOf(begin())).toBe("MLFI5");
      // A company that pays isn't one of them.
      await trial(org, "active");
      expect(await codeOf(begin())).toBe("none");
    } finally {
      await setting("chat_files_trials_mb", null);
      await setting("chat_files_trial_mb", null);
    }
  });
});

describe("what leavers leave", () => {
  const step = (what: string) => db.query("select private.chat_tidy_step($1, 1000)", [what]);
  const there = async (chat: string) =>
    (await db.query("select 1 from public.chat_conversations where id = $1", [chat])).rowCount;
  const leave = (name: string) =>
    db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
      org,
      U[name],
    ]);

  it("an empty chat of two goes 12 months on, once both have left; so do their blocks and readings", async () => {
    for (const name of ["left1", "left2", "left3", "stays"]) await person(name, "ops_manager");
    const both = await direct("left1", "left2");
    const half = await direct("left3", "stays");
    await one("left1", "chat_set_blocked", both, true);
    for (const name of ["left1", "stays"]) await one(name, "chat_read_notice", "0.4");
    for (const name of ["left1", "left2", "left3"]) await leave(name);
    const tidy = async () => {
      for (const what of ["pairs", "reads", "chats", "leavers"]) await step(what);
    };
    const age = async (interval: string) => {
      await aside(
        "public.chat_conversations",
        "update public.chat_conversations set active_at = now() - $2::interval where id = any ($1)",
        [[both, half], interval],
      );
      await db.query(
        "update private.chat_blocks set created_at = now() - $2::interval where blocker_user_id = $1",
        [U.left1, interval],
      );
      await db.query(
        "update private.chat_notice_readings set read_at = now() - $2::interval where user_id = any ($1)",
        [[U.left1, U.stays], interval],
      );
    };
    const readings = async () =>
      (
        await db.query<{ user_id: string }>(
          "select user_id::text from private.chat_notice_readings where user_id = any ($1)",
          [[U.left1, U.stays]],
        )
      ).rows.map((r) => r.user_id);
    const blocks = async () =>
      (await db.query("select 1 from private.chat_blocks where blocker_user_id = $1", [U.left1]))
        .rowCount;
    const drop = (chat: string) =>
      codeOf(db.query("delete from public.chat_members where conversation_id = $1", [chat]));

    await age("11 months");
    await tidy();
    expect([await there(both), await blocks(), (await readings()).length]).toEqual([1, 1, 2]);
    // Nobody removes it sooner, whoever asks.
    expect(await drop(both)).toBe("MLCHD");
    await age("13 months");
    await tidy();
    expect([await there(both), await there(half), await blocks()]).toEqual([0, 1, 0]);
    expect(await readings()).toEqual([U.stays]);
    expect(await drop(half)).toBe("MLCHD");
  });
});
