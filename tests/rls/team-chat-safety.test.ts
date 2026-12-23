/**
 * Slice 14.6: team chat's safety and records (docs/PHASE_14.md "14.6 design").
 * - A report keeps its own copy, whatever happens to the message. Owners and HR see it, never the
 *   person it is about, whatever their role or login; nothing tells who made it. Each step is an event.
 * - Someone taken out of a group can still report it for 7 days, and is shown no words.
 * - Blocks are one to one, never HR or a boss, and tell nobody.
 * - One's own messages are one's own to download; nobody else's copy holds them.
 * - Messages go after 12 months in small steps, never under a hold, and without a hole or a false unread.
 * - The notice's reading, closing screens, group names.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { adminClient, liveClaims, pgClient } from "./helpers/supabase";

let db: pg.Client;
let org: string;
const U: Record<string, string> = {};
const W: Record<string, string> = {};
const M: Record<string, string> = {};

const id = async (sql: string, params: unknown[]) =>
  (await db.query<{ id: string }>(sql, params)).rows[0]!.id;

async function login(name: string): Promise<string> {
  U[name] = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'safety-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'),
       jsonb_build_object('full_name', $2::text), now(), now())`,
    [U[name], `${name} Manager`],
  );
  return U[name];
}

async function manager(name: string, role: string, company = org) {
  M[name] = await id(
    `insert into public.memberships (organisation_id, user_id, role)
     values ($1, $2, $3::public.membership_role) returning id::text`,
    [company, await login(name), role],
  );
}

async function worker(name: string, at: { boss?: string; bossMember?: string } = {}) {
  W[name] = await id(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type,
       start_date, line_manager_worker_id, line_manager_membership_id)
     values ($1, $2, $3, 'Worker', 'permanent', '2025-01-06', $4, $5) returning id::text`,
    [
      org,
      `CS-${randomUUID().slice(0, 8)}`,
      name,
      at.boss ? W[at.boss] : null,
      at.bossMember ? M[at.bossMember] : null,
    ],
  );
  await db.query(
    "insert into public.memberships (organisation_id, user_id, role, worker_id) values ($1, $2, 'worker', $3)",
    [org, await login(name), W[name]],
  );
}

type Extra = { channel?: string };
async function as<T extends pg.QueryResultRow>(
  name: string,
  sql: string,
  params: unknown[] = [],
  extra: Extra = {},
): Promise<T[]> {
  await db.query("begin");
  try {
    const claims = await liveClaims(db, { sub: U[name]!, role: "authenticated" });
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    if (extra.channel) {
      await db.query("select set_config('metalira.audit_channel', $1, true)", [extra.channel]);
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
    return (error as { code?: string }).code ?? String(error);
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
const send = (who: string, chat: string, body: string) =>
  one<{ id: string; seq: number }>(who, "chat_send", chat, randomUUID(), body);
const direct = (from: string, to: string) => one<string>(from, "chat_start_direct", U[to]);
const group = (from: string, people: string[], title = "Night team") =>
  one<string>(
    from,
    "chat_create_group",
    title,
    people.map((p) => U[p]),
  );
const report = (
  who: string,
  message: string,
  reason = "bullying",
  note: string | null = null,
  around = false,
) => one<string>(who, "chat_report", message, reason, note, around);
interface Report {
  about_name: string;
  reporter_name: string;
  can_close: boolean;
  can_remove: boolean;
  closed_at: string | null;
  messages: {
    sender_name: string;
    body: string;
    versions: { body: string }[];
    reported: boolean;
    removed_at: string | null;
  }[];
  events: { actor_name: string; action: string; note: string | null }[];
}
const openReport = (who: string, reportId: string) =>
  one<Report>(who, "chat_report_open", reportId);
const listed = async (who: string, closed = false) =>
  (
    await as<{ id: string }>(who, "select * from public.chat_reports_list($1, $2)", [org, closed])
  ).map((r) => r.id);
const act = (who: string, reportId: string, action: string, note: string | null = null) =>
  one<boolean>(who, "chat_report_act", reportId, action, note);

const GUARDED = [
  "public.chat_messages",
  "public.chat_members",
  "private.chat_reports",
  "public.manager_clock_links",
];

/** Setup with triggers and foreign keys aside: the guards that always fire too. */
async function aside(...steps: [sql: string, params: unknown[]][]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const always = await db.query<{ t: string; g: string }>(
      `select tgrelid::regclass::text as t, quote_ident(tgname) as g from pg_trigger
       where tgenabled = 'A' and tgrelid = any ($1::regclass[])`,
      [GUARDED],
    );
    for (const { t, g } of always.rows) await db.query(`alter table ${t} disable trigger ${g}`);
    for (const [sql, params] of steps) await db.query(sql, params);
    for (const { t, g } of always.rows)
      await db.query(`alter table ${t} enable always trigger ${g}`);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

beforeAll(async () => {
  db = await pgClient();
  org = randomUUID();
  await db.query(
    "insert into public.organisations (id, name, chat_mode) values ($1, 'Safety Test Ltd', 'everyone')",
    [org],
  );
  for (const [name, role] of [
    ["owner", "owner"],
    ["superadmin", "super_admin"],
    ["hr", "hr"],
    ["hr2", "hr"],
    ["finance", "finance"],
    ["ops", "ops_manager"],
    ["line", "line_manager"],
  ] as const) {
    await manager(name, role);
  }
  await worker("sule", { bossMember: "line" });
  for (const name of ["ada", "bola", "chidi"]) await worker(name, { boss: "sule" });
}, 60_000);

afterAll(async () => {
  await db?.end();
});

describe("a report", () => {
  it("keeps the words and every version before, of a message edited and then removed", async () => {
    const chat = await direct("ada", "bola");
    const bad = await send("bola", chat, "First words");
    await one("bola", "chat_edit_message", bad.id, "Second words");
    await one("bola", "chat_remove_message", bad.id);
    expect(await one("ada", "chat_report_check", bad.id)).toBe(true);
    const made = await report("ada", bad.id, "threat", "He says this every day");
    const seen = await openReport("hr", made);
    expect(seen).toMatchObject({
      about_name: "bola Worker",
      reporter_name: "ada Worker",
      can_close: true,
      can_remove: false,
    });
    expect(seen.messages).toHaveLength(1);
    expect(seen.messages[0]).toMatchObject({
      body: "Second words",
      versions: [{ body: "First words" }],
      reported: true,
    });
    expect(seen.messages[0]!.removed_at).not.toBeNull();
  });

  it("holds only that message, unless the reporter adds those around it that they can read", async () => {
    const chat = await group("ops", ["ada", "bola"]);
    for (let i = 1; i <= 4; i += 1) await send("ops", chat, `Before ${i}`);
    await one("ops", "chat_add_members", chat, [U.chidi]);
    await send("ops", chat, "Chidi reads from here");
    const bad = await send("bola", chat, "Bad words");
    await send("ada", chat, "After");
    const alone = await openReport("hr", await report("ada", bad.id));
    expect(alone.messages.map((m) => m.body)).toEqual(["Bad words"]);
    const around = await openReport("hr", await report("chidi", bad.id, "other", null, true));
    expect(around.messages.map((m) => [m.body, m.reported])).toEqual([
      ["Chidi reads from here", false],
      ["Bad words", true],
      ["After", false],
    ]);
  });

  it("is refused for one's own message, one not there for them, twice, and through Lira", async () => {
    const chat = await group("ops", ["ada", "bola"]);
    const early = await send("bola", chat, "Before chidi");
    await one("ops", "chat_add_members", chat, [U.chidi]);
    expect(await codeOf(report("bola", early.id))).toBe("MLCH4");
    expect(await codeOf(report("chidi", early.id))).toBe("MLCH4");
    expect(await codeOf(report("line", early.id))).toBe("MLCH4");
    expect(await codeOf(report("ada", early.id, "because"))).toBe("22023");
    expect(await codeOf(report("ada", early.id))).toBe("none");
    expect(await codeOf(report("ada", early.id))).toBe("MLCHL");
    expect(
      await codeOf(
        as("ada", "select public.chat_report($1, $2, 'other')", [org, early.id], {
          channel: "lira",
        }),
      ),
    ).toBe("MLCH0");
  });

  it("is for owners, super admins and HR; nobody else, and no table or export gives it", async () => {
    const chat = await direct("ada", "chidi");
    const bad = await send("chidi", chat, "Unkind");
    const made = await report("ada", bad.id);
    for (const who of ["owner", "superadmin", "hr", "hr2"]) {
      expect(await listed(who), who).toContain(made);
    }
    for (const who of ["finance", "ops", "line", "ada", "chidi"]) {
      expect(await codeOf(listed(who)), who).toBe("42501");
      expect(await codeOf(openReport(who, made)), who).toBe("42501");
      expect(await codeOf(one(who, "chat_reports_waiting")), who).toBe("42501");
    }
    for (const table of [
      "chat_reports",
      "chat_report_copies",
      "chat_report_events",
      "chat_blocks",
      "chat_notice_readings",
    ]) {
      expect(await codeOf(as("owner", `select * from private.${table}`)), table).toBe("42501");
    }
  });

  it("is never seen by the person it is about, whatever their role: not it, its number or its email", async () => {
    const chat = await direct("ops", "hr");
    const bad = await send("hr", chat, "Words of the only HR");
    const before = await one<number>("hr", "chat_reports_waiting");
    const made = await report("ops", bad.id);
    expect(await one<number>("hr", "chat_reports_waiting")).toBe(before);
    expect(await listed("hr")).not.toContain(made);
    // The same refusal as for one that isn't there.
    expect(await codeOf(openReport("hr", made))).toBe("MLCHM");
    expect(await codeOf(openReport("hr", randomUUID()))).toBe("MLCHM");
    expect(await codeOf(act("hr", made, "close", "Nothing in it"))).toBe("MLCHM");
    const told = await adminClient().rpc("claim_chat_report_email", { p_report_id: made });
    expect(told.data!.map((r) => r.user_id).sort()).toEqual([U.owner, U.superadmin, U.hr2].sort());
    // Once.
    expect(
      (await adminClient().rpc("claim_chat_report_email", { p_report_id: made })).data,
    ).toEqual([]);
    expect(
      await codeOf(as("owner", "select * from public.claim_chat_report_email($1)", [made])),
    ).toBe("42501");
  });

  it("two logins of one person are one person", async () => {
    // hr2's manager login holds the employee record that sule's phone login once did.
    const link = randomUUID();
    await aside([
      `insert into public.manager_clock_links (id, organisation_id, worker_id, manager_user_id, membership_id,
         status, requested_by, expires_at, accepted_at, closed_at, closed_by, close_reason)
       values ($1, $2, $3, $4, $5, 'unlinked', $4, now() + interval '1 day', now(), now(), $4, 'unlinked')`,
      [link, org, W.sule, U.hr2, M.hr2],
    ]);
    try {
      const chat = await direct("ada", "sule");
      const made = await report("ada", (await send("sule", chat, "From the phone app")).id);
      expect(await codeOf(openReport("hr2", made))).toBe("MLCHM");
      expect(await listed("hr2")).not.toContain(made);
      expect(await codeOf(openReport("hr", made))).toBe("none");
    } finally {
      await aside(["delete from public.manager_clock_links where id = $1", [link]]);
    }
  });

  it("says first when nobody could look at it, and waits", async () => {
    const chat = await direct("ops", "owner");
    const bad = await send("owner", chat, "From the owner");
    const others = [
      ["superadmin", "super_admin"],
      ["hr", "hr"],
      ["hr2", "hr"],
    ] as const;
    const setRole = (who: string, role: string) =>
      aside([
        `update public.memberships set role = $2::public.membership_role,
           packs = array[$2]::public.membership_role[] where id = $1`,
        [M[who], role],
      ]);
    for (const [who] of others) await setRole(who, "line_manager");
    try {
      expect(await one("ops", "chat_report_check", bad.id)).toBe(false);
      const made = await report("ops", bad.id);
      expect(await listed("owner")).not.toContain(made);
      expect(
        (await adminClient().rpc("claim_chat_report_email", { p_report_id: made })).data,
      ).toEqual([]);
    } finally {
      for (const [who, role] of others) await setRole(who, role);
    }
    expect(await one("ops", "chat_report_check", bad.id)).toBe(true);
  });

  it("is handled in steps nobody edits; the reporter is told only that someone looked", async () => {
    const chat = await direct("ada", "bola");
    const bad = await send("bola", chat, "Take this away");
    const made = await report("ada", bad.id);
    await openReport("hr", made);
    expect(await codeOf(act("hr", made, "close"))).toBe("22023");
    expect(await act("hr", made, "note", "Spoke to both")).toBe(true);
    expect(await act("hr", made, "remove")).toBe(true);
    const page = await as<{ id: string; body: string | null; removed_at: string | null }>(
      "ada",
      "select * from public.chat_messages_page($1, $2)",
      [org, chat],
    );
    expect(page.find((m) => m.id === bad.id)).toMatchObject({ body: null });
    expect(await act("hr", made, "remove")).toBe(false);
    const mine = async (who: string) =>
      (
        await one<{ my_reports: { message_id: string; closed: boolean }[] }>(
          who,
          "chat_conversation",
          chat,
        )
      ).my_reports.filter((r) => r.message_id === bad.id);
    expect(await mine("ada")).toEqual([{ message_id: bad.id, closed: false }]);
    expect(await act("hr", made, "close", "Warned")).toBe(true);
    expect(await mine("ada")).toEqual([{ message_id: bad.id, closed: true }]);
    // The person it is about learns nothing of it.
    expect(await mine("bola")).toEqual([]);
    const seen = await openReport("owner", made);
    expect(seen.events.map((e) => [e.actor_name, e.action, e.note])).toEqual([
      ["hr Manager", "opened", null],
      ["hr Manager", "note", "Spoke to both"],
      ["hr Manager", "message_removed", null],
      ["hr Manager", "closed", "Warned"],
      ["owner Manager", "opened", null],
    ]);
    // The words are still in the report.
    expect(seen.messages[0]!.body).toBe("Take this away");
    expect(await codeOf(act("hr", made, "note", "More"))).toBe("MLCHM");
    expect(await listed("hr")).not.toContain(made);
    expect(await listed("hr", true)).toContain(made);
    for (const sql of [
      "update private.chat_report_events set note = 'x' where report_id = $1",
      "delete from private.chat_report_events where report_id = $1",
      "update private.chat_report_copies set body = 'x' where report_id = $1",
      "update private.chat_reports set reason = 'other' where id = $1",
      "delete from private.chat_reports where id = $1",
    ]) {
      expect(await codeOf(db.query(sql, [made])), sql).toBe("MLCHD");
    }
  });

  it("one's own report is closed by someone else while there is someone", async () => {
    const chat = await direct("hr", "ada");
    const made = await report("hr", (await send("ada", chat, "Rude to HR")).id);
    expect((await openReport("hr", made)).can_close).toBe(false);
    expect(await codeOf(act("hr", made, "close", "Mine"))).toBe("MLCHN");
    expect(await codeOf(act("hr2", made, "close", "Looked at"))).toBe("none");
  });

  it("the activity log says that one was opened or closed, never made, whose or about whom", async () => {
    const { rows } = await db.query<{
      action: string;
      entity_id: string | null;
      before: unknown;
      after: unknown;
    }>(
      "select action, entity_id, before, after from public.audit_log where organisation_id = $1 and action like 'chat.report%'",
      [org],
    );
    expect(new Set(rows.map((r) => r.action))).toEqual(
      new Set([
        "chat.report_opened",
        "chat.report_note",
        "chat.report_message_removed",
        "chat.report_closed",
      ]),
    );
    for (const row of rows)
      expect([row.entity_id, row.before, row.after]).toEqual([null, null, null]);
  });

  it("10 a day", async () => {
    const chat = await direct("chidi", "bola");
    await aside([
      "update public.chat_messages set created_at = created_at - interval '2 minutes' where sender_user_id = $1",
      [U.bola],
    ]);
    let last = "none";
    for (let i = 0; i < 12 && last === "none"; i += 1) {
      last = await codeOf(report("chidi", (await send("bola", chat, `Again ${i}`)).id));
    }
    expect(last).toBe("MLCHL");
    const { rows } = await db.query(
      "select count(*)::int n from private.chat_reports where reporter_user_id = $1",
      [U.chidi],
    );
    expect(rows[0].n).toBe(10);
    await aside([
      "update private.chat_reports set created_at = created_at - interval '2 days' where reporter_user_id = $1",
      [U.chidi],
    ]);
  });
});

describe("someone taken out of a group", () => {
  it("can report who wrote there for 7 days, and sees none of the words", async () => {
    const chat = await group("ops", ["ada", "bola"], "Gate team");
    await send("bola", chat, "Cruel words");
    await send("ada", chat, "Please stop");
    await one("ops", "chat_remove_member", chat, U.ada);
    await send("bola", chat, "Said after ada left");
    const left = () =>
      as<{ conversation_id: string; title: string; writers: { user_id: string; name: string }[] }>(
        "ada",
        "select * from public.chat_left_groups($1)",
        [org],
      );
    const mine = (await left()).find((g) => g.conversation_id === chat)!;
    expect(mine).toMatchObject({
      title: "Gate team",
      writers: [{ user_id: U.bola, name: "bola Worker" }],
    });
    expect(JSON.stringify(mine)).not.toContain("Cruel");
    const reportLeft = (who: string, about: string, around = false) =>
      one<string>(who, "chat_report_left", chat, U[about], "bullying", null, around);
    expect(await codeOf(reportLeft("ada", "ops"))).toBe("MLCH4");
    expect(await codeOf(reportLeft("chidi", "bola"))).toBe("MLCH4");
    // Still in it: there the message itself is reported.
    expect(await codeOf(reportLeft("bola", "ada"))).toBe("MLCH4");
    // Other people's words only when the reporter adds them.
    const alone = await openReport("hr", await reportLeft("ada", "bola"));
    expect(alone.messages.map((m) => [m.sender_name, m.body, m.reported])).toEqual([
      ["bola Worker", "Cruel words", true],
      [null, null, false],
    ]);
    const seen = await openReport("hr", await reportLeft("ada", "bola", true));
    expect(seen.messages.map((m) => [m.body, m.reported])).toEqual([
      ["Cruel words", true],
      ["Please stop", false],
    ]);
    await aside([
      "update public.chat_members set left_at = now() - interval '8 days', joined_at = now() - interval '9 days' where conversation_id = $1 and user_id = $2",
      [chat, U.ada],
    ]);
    expect((await left()).some((g) => g.conversation_id === chat)).toBe(false);
    expect(await codeOf(reportLeft("ada", "bola"))).toBe("MLCH4");
  });
});

describe("blocking", () => {
  const block = (who: string, chat: string, on = true) =>
    one<boolean>(who, "chat_set_blocked", chat, on);
  interface Chat {
    can_send: boolean;
    closed: string | null;
    blocked: boolean;
    can_block: boolean;
    people: unknown[];
  }
  const open = (who: string, chat: string) => one<Chat>(who, "chat_conversation", chat);

  it("closes a one-to-one chat both ways, and tells the other person nothing", async () => {
    const chat = await direct("ada", "chidi");
    await send("chidi", chat, "Hello again");
    const before = await open("chidi", chat);
    expect(before).toMatchObject({ can_send: true, blocked: false, can_block: true });
    await block("ada", chat);
    for (const who of ["ada", "chidi"]) {
      expect(await codeOf(send(who, chat, "Hello?")), who).toBe("MLCHF");
    }
    expect(await open("ada", chat)).toMatchObject({ closed: "pair", blocked: true });
    // As any chat whose two people can't message now: nothing says that it is a block.
    expect(await open("chidi", chat)).toEqual({ ...before, can_send: false, closed: "pair" });
    // The picker is as it was, and choosing the person opens the chat they have.
    const picker = await as<{ user_id: string }>(
      "chidi",
      "select * from public.chat_contacts($1, null, null, null, 100)",
      [org],
    );
    expect(picker.map((p) => p.user_id)).toContain(U.ada);
    expect(await direct("chidi", "ada")).toBe(chat);
    // Read marks go on.
    expect(await codeOf(one("ada", "chat_mark_read", chat, 99))).toBe("none");
    // A group they share isn't touched.
    const both = await group("ops", ["ada", "chidi"]);
    expect(await codeOf(send("chidi", both, "In the group"))).toBe("none");
    await block("ada", chat, false);
    expect(await codeOf(send("chidi", chat, "Thank you"))).toBe("none");
  });

  it("is never of HR, by HR, or between someone and their boss", async () => {
    for (const [from, to] of [
      ["ada", "hr"],
      ["hr", "ada"],
      ["ada", "sule"],
      ["sule", "ada"],
      ["line", "sule"],
      ["sule", "line"],
    ] as const) {
      const chat = await direct(from, to);
      expect(await codeOf(block(from, chat)), `${from} ${to}`).toBe("MLCHK");
      expect((await open(from, chat)).can_block, `${from} ${to}`).toBe(false);
    }
    const shared = await group("ops", ["ada", "bola"]);
    expect(await codeOf(block("ada", shared))).toBe("MLCHK");
    expect(await codeOf(block("line", shared))).toBe("MLCH4");
    // Two managers can.
    const chat = await direct("ops", "finance");
    expect(await codeOf(block("finance", chat))).toBe("none");
    expect(await codeOf(send("ops", chat, "Hello?"))).toBe("MLCHF");
    await block("finance", chat, false);
  });

  it("someone who becomes one's boss gets through", async () => {
    const chat = await direct("ada", "bola");
    await block("ada", chat);
    expect(await codeOf(send("bola", chat, "Hello?"))).toBe("MLCHF");
    await db.query("update public.workers set line_manager_worker_id = $2 where id = $1", [
      W.ada,
      W.bola,
    ]);
    expect(await codeOf(send("bola", chat, "Your shift is at 6"))).toBe("none");
    await db.query("update public.workers set line_manager_worker_id = $2 where id = $1", [
      W.ada,
      W.sule,
    ]);
    expect(await codeOf(send("bola", chat, "Hello?"))).toBe("MLCHF");
    await block("ada", chat, false);
  });
});

describe("one's own messages, to keep", () => {
  it("are given to their writer alone, without who else was there, chat on or off", async () => {
    const chat = await direct("ada", "bola");
    await send("bola", chat, "Not ada's words");
    const own = await send("ada", chat, "Ada's words");
    const gone = await send("ada", chat, "Taken back");
    await one("ada", "chat_remove_message", gone.id);
    const mine = async () =>
      as<{ id: string; chat: string; body: string | null }>(
        "ada",
        "select * from public.chat_my_messages($1)",
        [org],
      );
    await as("owner", "select public.set_company_chat($1, 'off')", [org]);
    const rows = await mine().finally(() =>
      as("owner", "select public.set_company_chat($1, 'everyone')", [org]),
    );
    expect(rows.find((r) => r.id === own.id)).toMatchObject({
      chat: "One to one",
      body: "Ada's words",
    });
    expect(rows.find((r) => r.id === gone.id)!.body).toBeNull();
    expect(JSON.stringify(rows)).not.toContain("Not ada's words");
    expect(JSON.stringify(rows)).not.toContain("bola");
    const first = rows[0]!;
    const { rows: all } = await db.query(
      "select count(*)::int n from public.chat_messages where sender_user_id = $1",
      [U.ada],
    );
    expect(rows).toHaveLength(all[0].n);
    const at = (
      await db.query("select created_at::text a from public.chat_messages where id = $1", [
        first.id,
      ])
    ).rows[0].a;
    const rest = await as<{ id: string }>(
      "ada",
      "select * from public.chat_my_messages($1, $2, $3)",
      [org, at, first.id],
    );
    expect(rest).toHaveLength(rows.length - 1);
  });
});

describe("what is too old goes", () => {
  const count = async (sql: string, params: unknown[]) =>
    (await db.query<{ n: number }>(`select count(*)::int n from ${sql}`, params)).rows[0]!.n;
  const age = (chat: string, upTo: number, months = 13) =>
    aside([
      `update public.chat_messages set created_at = created_at - make_interval(months => $3) where conversation_id = $1 and seq <= $2`,
      [chat, upTo, months],
    ]);

  it("messages and the words before, after 12 months, in small steps; a report keeps its copy", async () => {
    const chat = await group("ops", ["ada", "bola", "chidi"], "Old and new");
    const old: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      old.push((await send(i % 2 ? "ops" : "bola", chat, `Old ${i}`)).id);
    }
    await one("bola", "chat_edit_message", old[3], "Old 4, edited");
    const made = await report("ada", old[3]!);
    for (let i = 1; i <= 3; i += 1) await send("ops", chat, `New ${i}`);
    await age(chat, 5);
    await db.query("call private.chat_tidy(2)");
    expect(
      (
        await as<{ body: string }>("ada", "select * from public.chat_messages_page($1, $2)", [
          org,
          chat,
        ])
      ).map((m) => m.body),
    ).toEqual(["New 1", "New 2", "New 3"]);
    expect(await count("private.chat_message_history where message_id = $1", [old[3]])).toBe(0);
    // chidi never opened it: the 3 left are unread, not all 8.
    const list = await as<{ conversation_id: string; unread: string }>(
      "chidi",
      "select * from public.chat_list($1, null, null, 100)",
      [org],
    );
    expect(list.find((c) => c.conversation_id === chat)!.unread).toBe("3");
    expect((await openReport("hr", made)).messages[0]).toMatchObject({
      body: "Old 4, edited",
      versions: [{ body: "Old 4" }],
    });
    // A new message still takes the next number.
    expect((await send("ops", chat, "Next")).seq).toBe(9);
  });

  it("nothing younger can be deleted, by the table's owner either", async () => {
    const chat = await group("ops", ["ada", "bola"]);
    const sent = await send("ops", chat, "Young");
    await one("ops", "chat_edit_message", sent.id, "Young, edited");
    for (const [sql, param] of [
      ["delete from public.chat_messages where id = $1", sent.id],
      ["delete from private.chat_message_history where message_id = $1", sent.id],
      ["delete from public.chat_members where conversation_id = $1", chat],
      ["delete from public.chat_reads where conversation_id = $1", chat],
      ["delete from public.chat_conversations where id = $1", chat],
    ] as const) {
      expect(await codeOf(db.query(sql, [param])), sql).toBe("MLCHD");
    }
  });

  it("not in a company on hold or closing", async () => {
    const chat = await group("ops", ["ada", "bola"]);
    await send("ops", chat, "Old, and kept");
    await age(chat, 1);
    const closure = randomUUID();
    await aside([
      `insert into public.company_closures (id, organisation_id, closed_by, closed_on, deletion_due_on)
       values ($1, $2, $3, current_date, current_date + 365)`,
      [closure, org, U.owner],
    ]);
    await db.query("call private.chat_tidy()");
    expect(await count("public.chat_messages where conversation_id = $1", [chat])).toBe(1);
    await db.query(
      "update public.company_closures set cancelled_at = now(), cancelled_by = $2 where id = $1",
      [closure, U.owner],
    );
    await db.query("call private.chat_tidy()");
    expect(await count("public.chat_messages where conversation_id = $1", [chat])).toBe(0);
  });

  it("stays, marks and empty chats that ended a year ago, and reports a year after closing", async () => {
    const chat = await group("ops", ["ada", "bola"], "Gone");
    await send("ops", chat, "Old");
    await age(chat, 1);
    await aside([
      `update public.chat_members set joined_at = now() - interval '20 months', left_at = now() - interval '13 months' where conversation_id = $1`,
      [chat],
    ]);
    // The tests above used up ada's day.
    await aside([
      "update private.chat_reports set created_at = created_at - interval '2 days' where organisation_id = $1",
      [org],
    ]);
    const open = await direct("ada", "bola");
    const kept = await report("ada", (await send("bola", open, "Open report")).id);
    const done = await report("ada", (await send("bola", open, "Closed report")).id);
    await act("hr", done, "close", "Done");
    await aside(
      [
        "update private.chat_reports set created_at = created_at - interval '30 months' where id = any ($1)",
        [[kept, done]],
      ],
      [
        "update private.chat_reports set closed_at = closed_at - interval '13 months' where id = $1",
        [done],
      ],
    );
    await db.query("call private.chat_tidy()");
    expect(await count("public.chat_conversations where id = $1", [chat])).toBe(0);
    expect(await count("private.chat_reports where id = $1", [done])).toBe(0);
    expect(await count("private.chat_report_copies where report_id = $1", [done])).toBe(0);
    // One still open is kept however old.
    expect(await count("private.chat_report_copies where report_id = $1", [kept])).toBe(1);
  });

  it("someone holding a chat's rows doesn't stop the night's work, and isn't waited for long", async () => {
    const a = await group("ops", ["ada", "bola"]);
    const b = await group("ops", ["ada", "bola"]);
    const held = await send("ops", a, "Held");
    await send("ops", b, "Free");
    await age(a, 1);
    await age(b, 1);
    const other = await pgClient();
    try {
      await other.query("begin");
      await other.query("select 1 from public.chat_messages where id = $1 for update", [held.id]);
      const begun = Date.now();
      await db.query("call private.chat_tidy()");
      expect(Date.now() - begun).toBeLessThan(5_000);
      expect(await count("public.chat_messages where conversation_id = $1", [b])).toBe(0);
      expect(await count("public.chat_messages where conversation_id = $1", [a])).toBe(1);
      await other.query("rollback");
      await db.query("call private.chat_tidy()");
      expect(await count("public.chat_messages where conversation_id = $1", [a])).toBe(0);
    } finally {
      await other.end();
    }
    const { rows } = await db.query(
      "select schedule, command from cron.job where jobname = 'chat-tidy'",
    );
    expect(rows).toEqual([{ schedule: "40 1 * * *", command: "call private.chat_tidy()" }]);
  });
});

describe("the notice, closing screens and group names", () => {
  const state = (who: string) =>
    one<{ notice_read: string | null; left_group: boolean }>(who, "chat_state");

  it("records who read which version, once, and only one in use", async () => {
    expect((await state("finance")).notice_read).toBeNull();
    expect(await codeOf(one("finance", "chat_read_notice", "9.9"))).toBe("22023");
    await one("finance", "chat_read_notice", "0.3");
    const at = async () =>
      (
        await db.query(
          "select read_at::text a from private.chat_notice_readings where user_id = $1",
          [U.finance],
        )
      ).rows;
    const first = await at();
    await one("finance", "chat_read_notice", "0.3");
    expect(await at()).toEqual(first);
    expect((await state("finance")).notice_read).toBe("0.3");
    expect((await state("line")).notice_read).toBeNull();
  });

  /** Who is told "read everything again" by this work. */
  const told = async (work: () => Promise<unknown>) => {
    const { rows: before } = await db.query("select clock_timestamp()::text as t");
    await work();
    const { rows } = await db.query<{ topic: string; payload: Record<string, unknown> }>(
      "select topic, payload from realtime.messages where inserted_at >= $1::timestamptz::timestamp and payload ->> 'conversation_id' is null",
      [before[0].t],
    );
    for (const r of rows) expect(Object.keys(r.payload).sort()).toEqual(["conversation_id", "id"]);
    return rows.map((r) => Object.keys(U).find((k) => U[k] === r.topic.slice(5))).filter(Boolean);
  };

  it("losing chat tells one's open screens at once: employment, a login, the company's switch", async () => {
    await group("ops", ["ada", "bola", "chidi"]);
    expect(
      await told(() =>
        db.query("update public.workers set end_date = private.org_today($2) - 1 where id = $1", [
          W.chidi,
          org,
        ]),
      ),
    ).toEqual(["chidi"]);
    await db.query("update public.workers set end_date = null where id = $1", [W.chidi]);
    const off = await told(() =>
      as("owner", "select public.set_company_chat($1, 'managers')", [org]),
    );
    expect(off).toEqual(expect.arrayContaining(["ada", "bola", "chidi", "sule"]));
    expect(off).not.toContain("ops");
    expect(
      await told(() => as("owner", "select public.set_company_chat($1, 'off')", [org])),
    ).toEqual(expect.arrayContaining(["ops", "hr", "owner"]));
    await as("owner", "select public.set_company_chat($1, 'everyone')", [org]);
  });

  it("a group's name has no hidden character, and something to see", async () => {
    for (const title of [
      "Night\\u200bteam",
      "Night \\u202emaet",
      "\\u3164",
      "\\u2800\\u2800",
      "\\u00ad",
      "Te\\u2066am",
      "A\\u{e0041}",
      "<b>",
    ]) {
      const real = JSON.parse(`"${title.replace("\\u{e0041}", "\\udb40\\udc41")}"`) as string;
      expect(await codeOf(group("ops", ["ada"], real)), title).toBe("MLCHC");
    }
    for (const title of ["Night team", "Équipe de nuit", "ليلة", "Òṣogbo 2", "Team ❤️", "夜班"]) {
      expect(await codeOf(group("line", ["ada"], title)), title).toBe("none");
    }
  });
});
